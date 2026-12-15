using System.Text.Json;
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
    internal bool Consumed;
}

/// <summary>战斗技能 Tag 派发门面：已挂接实体的遭遇经 ECS System 消费，纯内存遭遇直接回退至同一规则实现。</summary>
internal static class CombatSkillTags
{
    /// <summary>派发技能起手规划（预扣资源与排定吟唱/出手时刻）。</summary>
    internal static void Start(CombatEncounterState encounter, in CombatActSystem.ActionDecisionPlan plan)
    {
        if (FindOwner(encounter) is not { } owner)
        {
            CombatActSystem.ApplySkillStart(in plan, encounter);
            return;
        }
        var inbox = owner.GetOrAddComponent<CombatSkillInboxComponent>();
        var previous = (inbox.Start, inbox.StartEncounter, inbox.Consumed);
        inbox.Start = plan;
        inbox.StartEncounter = encounter;
        try { Dispatch<ICombatSkillStart>(owner, inbox); }
        finally { (inbox.Start, inbox.StartEncounter, inbox.Consumed) = previous; }
    }

    /// <summary>按指定技能结算子相位 Tag（威胁/治疗/辅助/打击）派发施放工作区并回传新产生的事件列表引用。</summary>
    internal static void Cast<TTag>(ref CombatSkillCast work) where TTag : ISystemTag
    {
        if (FindOwner(work.Encounter) is not { } owner)
        {
            if (typeof(TTag) == typeof(ICombatSkillThreat)) CombatActSystem.ApplySkillThreat(in work);
            else if (typeof(TTag) == typeof(ICombatSkillHeal)) CombatActSystem.ApplySkillHeal(ref work);
            else if (typeof(TTag) == typeof(ICombatSkillSupport)) CombatActSystem.ApplySkillSupport(ref work);
            else if (typeof(TTag) == typeof(ICombatSkillStrike)) CombatActSystem.ApplySkillStrike(ref work);
            else throw new InvalidOperationException($"未知技能 Tag {typeof(TTag).Name}。");
            return;
        }
        var inbox = owner.GetOrAddComponent<CombatSkillInboxComponent>();
        var previous = (inbox.Cast, inbox.Consumed);
        inbox.Cast = work;
        try
        {
            Dispatch<TTag>(owner, inbox);
            work.Events = inbox.Cast.Events;
        }
        finally { (inbox.Cast, inbox.Consumed) = previous; }
    }

    private static YuoEntity? FindOwner(CombatEncounterState encounter)
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink sink) return sink.RequireHost(encounter).Entity;
        if (encounter.HasAnyAttachedEntity) throw new InvalidOperationException("已挂接战斗缺少技能派发宿主。");
        return null;
    }

    private static void Dispatch<TTag>(YuoEntity owner, CombatSkillInboxComponent inbox) where TTag : ISystemTag
    {
        inbox.Consumed = false;
        YuoWorld.RunSystem<TTag>(owner);
        if (!inbox.Consumed) throw new InvalidOperationException($"战斗技能 Tag {typeof(TTag).Name} 未被消费。");
    }
}

/// <summary>消费技能起手决策与资源预扣。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillStartSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillStart
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillStart(in inbox.Start, inbox.StartEncounter);
        inbox.Consumed = true;
    }
}

/// <summary>消费技能威胁增值与嘲讽点数结算。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillThreatSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillThreat
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillThreat(in inbox.Cast);
        inbox.Consumed = true;
    }
}

/// <summary>消费技能治疗目标选取与回血结算。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillHealSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillHeal
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillHeal(ref inbox.Cast);
        inbox.Consumed = true;
    }
}

/// <summary>消费技能自身与友方增益、护盾等辅助效果。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillSupportSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillSupport
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillSupport(ref inbox.Cast);
        inbox.Consumed = true;
    }
}

/// <summary>消费技能伤害命中、暴击与附加减益打击结算。</summary>
[SystemOrder(100)]
internal sealed class CombatSkillStrikeSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillStrike
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillStrike(ref inbox.Cast);
        inbox.Consumed = true;
    }
}
