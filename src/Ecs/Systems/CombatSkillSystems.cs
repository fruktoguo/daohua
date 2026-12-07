using System.Text.Json;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

internal interface ICombatSkillStart : ISystemTag;
internal interface ICombatSkillThreat : ISystemTag;
internal interface ICombatSkillHeal : ISystemTag;
internal interface ICombatSkillSupport : ISystemTag;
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

internal sealed class CombatSkillInboxComponent : YuoComponent
{
    internal CombatSkillCast Cast;
    internal CombatActSystem.ActionDecisionPlan Start;
    internal bool Consumed;
}

internal static class CombatSkillTags
{
    internal static void Start(CombatEncounterState encounter, in CombatActSystem.ActionDecisionPlan plan)
    {
        if (FindOwner(encounter) is not { } owner)
        {
            CombatActSystem.ApplySkillStart(in plan);
            return;
        }
        var inbox = owner.GetOrAddComponent<CombatSkillInboxComponent>();
        var previous = (inbox.Start, inbox.Consumed);
        inbox.Start = plan;
        try { Dispatch<ICombatSkillStart>(owner, inbox); }
        finally { (inbox.Start, inbox.Consumed) = previous; }
    }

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
        if (encounter.Player.EntityId != -1) throw new InvalidOperationException("已挂接战斗缺少技能派发宿主。");
        return null;
    }

    private static void Dispatch<TTag>(YuoEntity owner, CombatSkillInboxComponent inbox) where TTag : ISystemTag
    {
        inbox.Consumed = false;
        YuoWorld.RunSystem<TTag>(owner);
        if (!inbox.Consumed) throw new InvalidOperationException($"战斗技能 Tag {typeof(TTag).Name} 未被消费。");
    }
}

[SystemOrder(100)]
internal sealed class CombatSkillStartSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillStart
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillStart(in inbox.Start);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatSkillThreatSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillThreat
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillThreat(in inbox.Cast);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatSkillHealSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillHeal
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillHeal(ref inbox.Cast);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatSkillSupportSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillSupport
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillSupport(ref inbox.Cast);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatSkillStrikeSystem : YuoSystem<CombatSkillInboxComponent>, ICombatSkillStrike
{
    public override void Run(CombatSkillInboxComponent inbox)
    {
        CombatActSystem.ApplySkillStrike(ref inbox.Cast);
        inbox.Consumed = true;
    }
}
