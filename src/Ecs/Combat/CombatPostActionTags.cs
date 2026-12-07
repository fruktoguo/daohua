using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>持有参天决意的出手者已完成一次普攻或技能吟唱。</summary>
internal interface ICombatCantianJueyiCompleted : ISystemTag;

/// <summary>受击方已成功闪避且闪身步冷却就绪；在命中信箱排空后消费。</summary>
internal interface ICombatShanshenbuDodged : ISystemTag;

internal struct CantianJueyiCompletion(CombatEncounterState encounter, IReadOnlyList<CombatantState> opponents,
    List<CombatEvent>? events)
{
    internal readonly CombatEncounterState Encounter = encounter;
    internal readonly IReadOnlyList<CombatantState> Opponents = opponents;
    internal List<CombatEvent>? Events = events;
    internal bool Consumed;
}

internal struct ShanshenbuDodge(CombatEncounterState encounter, double atSeconds)
{
    internal readonly CombatEncounterState Encounter = encounter;
    internal readonly double AtSeconds = atSeconds;
    internal bool Consumed;
}

/// <summary>仅在有反应的单位上按需装配；同步派发期间借用负载，分别保留各反应的回执。</summary>
internal sealed class CombatPostActionInboxComponent : YuoComponent
{
    internal CantianJueyiCompletion? CantianJueyi;
    internal ShanshenbuDodge? Shanshenbu;
}

[SystemOrder(100)]
internal sealed class CombatCantianJueyiCompletedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatCantianJueyiCompleted
{
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.CantianJueyi!.Value;
        CombatEquipmentReactions.TriggerCantianJueyi(work.Encounter, unit.State, work.Opponents, ref work.Events);
        work.Consumed = true;
        inbox.CantianJueyi = work;
    }
}

[SystemOrder(100)]
internal sealed class CombatShanshenbuDodgedSystem
    : YuoSystem<CombatantComponent, CombatPostActionInboxComponent>, ICombatShanshenbuDodged
{
    public override void Run(CombatantComponent unit, CombatPostActionInboxComponent inbox)
    {
        var work = inbox.Shanshenbu!.Value;
        CombatPostActionTags.ApplyShanshenbu(unit.State, in work);
        work.Consumed = true;
        inbox.Shanshenbu = work;
    }
}

/// <summary>与逐击 OnHit 分开的两个出手后反应；实体消费和无 World 对照共用结算本体。</summary>
internal static class CombatPostActionTags
{
    internal static void CantianJueyiCompleted(CombatEncounterState encounter, CombatantState caster,
        IReadOnlyList<CombatantState> opponents, ref List<CombatEvent>? events)
    {
        if (!caster.IsAlive || caster.BuffStacks(CombatEquipmentRules.CantianJueyiBuffId) <= 0) return;
        if (ResolveUnitEntity(encounter, caster) is not { } entity)
        {
            CombatEquipmentReactions.TriggerCantianJueyi(encounter, caster, opponents, ref events);
            return;
        }

        var inbox = entity.GetOrAddComponent<CombatPostActionInboxComponent>();
        var previous = inbox.CantianJueyi;
        inbox.CantianJueyi = new CantianJueyiCompletion(encounter, opponents, events);
        try
        {
            YuoWorld.RunSystem<ICombatCantianJueyiCompleted>(entity);
            var result = inbox.CantianJueyi.Value;
            if (!result.Consumed) throw new InvalidOperationException("参天决意出手完成 Tag 未被消费。");
            events = result.Events;
        }
        finally
        {
            inbox.CantianJueyi = previous;
        }
    }

    internal static void ShanshenbuAfterDodge(CombatEncounterState encounter, CombatantState target, double at)
    {
        if (!CombatDamageSettlement.IsTargetAlive(encounter, target)
            || !CombatTraitRules.ContainsTrait(target.Stats.Traits, CombatTraitRules.ShanshenbuTraitId)) return;
        var cooldown = CombatTraitRules.ShanshenbuCooldownSeconds(target.Stats.Traits, target.Stats.TraitLevels);
        var last = target.LastShanshenbuTriggerAtSeconds;
        if (!(last < 0 || at - last >= cooldown - 1e-9)) return;

        var work = new ShanshenbuDodge(encounter, at);
        if (ResolveUnitEntity(encounter, target) is not { } entity)
        {
            ApplyShanshenbu(target, in work);
            return;
        }

        var inbox = entity.GetOrAddComponent<CombatPostActionInboxComponent>();
        var previous = inbox.Shanshenbu;
        inbox.Shanshenbu = work;
        try
        {
            YuoWorld.RunSystem<ICombatShanshenbuDodged>(entity);
            if (!inbox.Shanshenbu.Value.Consumed) throw new InvalidOperationException("闪身步闪避 Tag 未被消费。");
        }
        finally
        {
            inbox.Shanshenbu = previous;
        }
    }

    private static YuoEntity? ResolveUnitEntity(CombatEncounterState encounter, CombatantState unit)
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
            return sink.RequireReactionEntity(encounter, unit);
        if (unit.EntityId != -1) throw new InvalidOperationException("已挂接战斗缺少出手后反应派发器。");
        return null;
    }

    internal static void ApplyShanshenbu(CombatantState target, in ShanshenbuDodge work)
    {
        var at = work.AtSeconds;
        // 同刻的后续闪避立即受冷却约束，但移形在波末存活确认后才影响面板。
        target.LastShanshenbuTriggerAtSeconds = at;
        var stacks = CombatBuffTags.Yixing(work.Encounter, target, at);
        if (stacks > 0)
        {
            work.Encounter.ActionRecorder?.RecordBuff(target, target, CombatTraitRules.YixingBuffId, stacks,
                DuelRecordActionKind.Trait, at, CombatTraitRules.ShanshenbuTraitId);
        }
    }
}
