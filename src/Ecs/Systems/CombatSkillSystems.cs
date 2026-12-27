using System.Text.Json;
using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>技能起手与资源预扣相位。</summary>
internal interface ICombatSkillStart : ISystemTag;
/// <summary>技能威胁增幅与固定威胁结算相位。</summary>
internal interface ICombatSkillThreat : ISystemTag;
/// <summary>技能治疗输出结算相位。</summary>
internal interface ICombatSkillHeal : ISystemTag;
/// <summary>技能自身与友方增益/护盾辅助相位。</summary>
internal interface ICombatSkillSupport : ISystemTag;
/// <summary>技能直接打击与命中附加效果相位。</summary>
internal interface ICombatSkillStrike : ISystemTag;

/// <summary>施放一刻的固定目标、随机侧位与配表求值；同刻的写入仍由波次控制。</summary>
internal struct CombatSkillCast(CombatEncounterState encounter, CombatantState caster,
    IReadOnlyList<CombatantState> allies, IReadOnlyList<CombatantState> opponents, CombatantState? target,
    JsonElement ability, int slotIndex, ulong side, List<CombatEvent>? events)
{
    internal readonly CombatEncounterState Encounter = encounter;
    internal readonly CombatantState Caster = caster;
    internal readonly IReadOnlyList<CombatantState> Allies = allies;
    internal readonly IReadOnlyList<CombatantState> Opponents = opponents;
    internal readonly CombatantState? Target = target;
    internal readonly JsonElement Ability = ability;
    internal readonly int SlotIndex = slotIndex;
    internal readonly ulong Side = side;
    internal readonly int FirstEvent = events?.Count ?? 0;
    internal List<CombatEvent>? Events = events;
    internal required string Id;
    internal string? TargetType;
    internal bool Spell;
    internal bool UsesConvertedAttack;
    internal double AttackBase;
    internal double LevelGrowth;
    internal double SkillBonusMult;
    internal double ThreatGain;
    internal double ThreatPoints;
    internal double HealOutput;
    internal double MaxHpDamageRatio;
    internal double ShieldDamageRatio;
    internal bool HasDamage;
    internal double RanhunBase;
    internal double RanhunRatio;
    internal IReadOnlyList<JsonElement> OnHitBuffSpecs = [];
    internal IReadOnlyList<JsonElement> SelfBuffSpecs = [];
    internal readonly SimultaneousCombatWave? Wave => Encounter.ActiveWave as SimultaneousCombatWave;
}

/// <summary>战斗技能同步派发信箱：只在单次起手或施放调用期间借用工作负载，不进入存档。</summary>
internal sealed class CombatSkillInboxComponent : YuoComponent
{
    internal CombatSkillCast Cast;
    internal CombatActSystem.ActionDecisionPlan Start;
    internal CombatEncounterState? StartEncounter;
    internal TagProgress Progress;
}

/// <summary>战斗技能 Tag 派发门面：已挂接实体的遭遇经 ECS System 消费，未挂接遭遇经隔离宿主消费相同 Tag。</summary>
internal static class CombatSkillTags
{
    /// <summary>派发技能起手规划（预扣资源与排定吟唱/出手时刻）。</summary>
    internal static void Start(CombatEncounterState encounter, in CombatActSystem.ActionDecisionPlan plan)
    {
        if (FindOwner(encounter, plan.Unit) is not { } owner)
        {
            StartIsolated(encounter, plan);
            return;
        }
        var inbox = owner.GetOrAddComponent<CombatSkillInboxComponent>();
        var previous = (inbox.Start, inbox.StartEncounter, inbox.Progress);
        inbox.Start = plan;
        inbox.StartEncounter = encounter;
        try { Dispatch<ICombatSkillStart>(owner, inbox); }
        finally { (inbox.Start, inbox.StartEncounter, inbox.Progress) = previous; }
    }

    private static void StartIsolated(CombatEncounterState encounter, CombatActSystem.ActionDecisionPlan plan)
        => CombatEventAdvanceSystem.RunInIsolatedHost(encounter, _ => Start(encounter, in plan));

    /// <summary>按指定技能结算子相位 Tag（威胁/治疗/辅助/打击）派发施放工作区并回传新产生的事件列表引用。</summary>
    internal static void Cast<TTag>(ref CombatSkillCast work) where TTag : ISystemTag
    {
        if (FindOwner(work.Encounter, work.Caster) is not { } owner)
        {
            var copy = work;
            CombatEventAdvanceSystem.RunInIsolatedHost(work.Encounter, _ => Cast<TTag>(ref copy));
            work.Events = copy.Events;
            return;
        }
        var inbox = owner.GetOrAddComponent<CombatSkillInboxComponent>();
        var previous = (inbox.Cast, inbox.Progress);
        inbox.Cast = work;
        try
        {
            Dispatch<TTag>(owner, inbox);
            work.Events = inbox.Cast.Events;
        }
        finally { (inbox.Cast, inbox.Progress) = previous; }
    }

    private static YuoEntity? FindOwner(CombatEncounterState encounter, CombatantState caster)
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink sink) return sink.RequireReactionEntity(encounter, caster);
        if (encounter.HasAnyAttachedEntity) throw new InvalidOperationException("已挂接战斗缺少技能派发宿主。");
        return null;
    }

    private static void Dispatch<TTag>(YuoEntity owner, CombatSkillInboxComponent inbox) where TTag : ISystemTag
    {
        inbox.Progress = RequiredTagSteps<TTag>.Begin(owner);
        YuoWorld.RunSystem<TTag>(owner);
        if (inbox.Progress.Missing is { } missing)
        {
            if (!inbox.Progress.Started) throw new InvalidOperationException($"战斗技能 Tag {typeof(TTag).Name} 未被消费。");
            throw new InvalidOperationException($"战斗技能 Tag {typeof(TTag).Name} 缺少消费回执：{missing}。");
        }
    }
}

/// <summary>消费技能起手决策与资源预扣。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillStartSystem : YuoSystem<CombatSkillInboxComponent>, IRequiredTagStep, ICombatSkillStart
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillStart(in inbox.Start, inbox.StartEncounter);
        inbox.Progress.Complete(this);
    }
}

/// <summary>消费技能威胁增值与嘲讽点数结算。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillThreatSystem : YuoSystem<CombatSkillInboxComponent>, IRequiredTagStep, ICombatSkillThreat
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillThreat(in inbox.Cast);
        inbox.Progress.Complete(this);
    }
}

/// <summary>消费技能治疗目标选取与回血结算。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillHealSystem : YuoSystem<CombatSkillInboxComponent>, IRequiredTagStep, ICombatSkillHeal
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillHeal(ref inbox.Cast);
        inbox.Progress.Complete(this);
    }
}

/// <summary>消费技能自身与友方增益、护盾等辅助效果。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillSupportSystem : YuoSystem<CombatSkillInboxComponent>, IRequiredTagStep, ICombatSkillSupport
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillSupport(ref inbox.Cast);
        inbox.Progress.Complete(this);
    }
}

/// <summary>消费技能伤害命中、暴击与附加减益打击结算。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillStrikeSystem : YuoSystem<CombatSkillInboxComponent>, IRequiredTagStep, ICombatSkillStrike
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillStrike(ref inbox.Cast);
        inbox.Progress.Complete(this);
    }
}

/// <summary>明灭在技能战报关闭前释放。引导技能只看首跳，三种施放分支共享一次响应。</summary>
[SystemOrder(200)]
internal sealed class CombatMingmieReleaseSystem
    : YuoHybridSystem2C1S<CombatantComponent, CombatSkillInboxComponent, MingmieDamageComponent>,
        IMatchedTagStep, ICombatSkillHeal, ICombatSkillSupport, ICombatSkillStrike
{
    public override void Run(CombatantComponent actor, CombatSkillInboxComponent inbox, ref MingmieDamageComponent marker)
    {
        ref var work = ref inbox.Cast;
        if (inbox.Progress.Started && work.Events is { } events && events.Count > work.FirstEvent
            && (CombatBuffSpec.ReadChannel(work.Ability) is not { } channel || actor.State.BuffStacks(channel.BuffId) == channel.Ticks))
            CombatEquipmentReactions.ReleaseMingmie(work.Encounter, actor.State, work.Opponents, events, work.FirstEvent, work.Id);
        inbox.Progress.Complete(this);
    }
}
