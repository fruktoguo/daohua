using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>阵容与携带状态就绪后，第零秒逐单位派发一次；不同于阵容播种。</summary>
internal interface ICombatUnitOpening : ISystemTag;

/// <summary>波次终局护盾清算命令。</summary>
internal interface ICombatWaveEndShields : ISystemTag;

[Flags]
internal enum CombatMomentConsumers : byte
{
    None = 0,
    Xueqihuadun = 1,
    Qingming = 2,
    Opening = Xueqihuadun | Qingming,
    EndShields = 4
}

/// <summary>仅在同步派发期间借用开场单位或终局事件列表，不进入快照。</summary>
internal sealed class CombatMomentInboxComponent : YuoComponent
{
    internal CombatEncounterState Encounter = null!;
    internal CombatantState? Unit;
    internal List<CombatEvent>? Events;
    internal CombatMomentConsumers Completed;
}

internal static class CombatMomentTags
{
    internal static void Opening(CombatEncounterState encounter, CombatantState unit)
    {
        if (unit.IsAlive)
            Dispatch<ICombatUnitOpening>(encounter, unit, null, CombatMomentConsumers.Opening);
    }

    internal static void EndShields(CombatEncounterState encounter, ref List<CombatEvent>? events)
    {
        if (encounter.WaveEndShieldsSettled || encounter.Outcome == CombatOutcome.Running) return;
        events = Dispatch<ICombatWaveEndShields>(encounter, null, events, CombatMomentConsumers.EndShields);
    }

    private static List<CombatEvent>? Dispatch<TTag>(CombatEncounterState encounter, CombatantState? unit,
        List<CombatEvent>? events, CombatMomentConsumers expected) where TTag : ISystemTag
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
            return Run<TTag>(sink.RequireHost(encounter).Entity, encounter, unit, events, expected);
        if (encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少效果派发宿主。");
        return RunIsolated<TTag>(encounter, unit, events, expected);
    }

    private static List<CombatEvent>? RunIsolated<TTag>(CombatEncounterState encounter, CombatantState? unit,
        List<CombatEvent>? events, CombatMomentConsumers expected) where TTag : ISystemTag
        => CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            host => Run<TTag>(host.Entity, encounter, unit, events, expected));

    private static List<CombatEvent>? Run<TTag>(YuoEntity owner, CombatEncounterState encounter, CombatantState? unit,
        List<CombatEvent>? events, CombatMomentConsumers expected) where TTag : ISystemTag
    {
        var inbox = owner.GetOrAddComponent<CombatMomentInboxComponent>();
        var previous = (inbox.Encounter, inbox.Unit, inbox.Events, inbox.Completed);
        (inbox.Encounter, inbox.Unit, inbox.Events, inbox.Completed) = (encounter, unit, events, CombatMomentConsumers.None);
        try
        {
            YuoWorld.RunSystem<TTag>(owner);
            var missing = expected & ~inbox.Completed;
            if (missing != 0) throw new InvalidOperationException($"战斗时机 {typeof(TTag).Name} 消费不全：{missing}。");
            return inbox.Events;
        }
        finally { (inbox.Encounter, inbox.Unit, inbox.Events, inbox.Completed) = previous; }
    }
}

/// <summary>先结算气血转换，后续开场系统读取转换后的存活状态。</summary>
[SystemOrder(100)]
internal sealed class CombatXueqihuadunOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatUnitOpening
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXueqihuadun(inbox.Encounter, inbox.Unit!, 0);
        inbox.Completed |= CombatMomentConsumers.Xueqihuadun;
    }
}

[SystemOrder(200)]
internal sealed class CombatQingmingOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatUnitOpening
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatEquipmentReactions.ApplyBattleStart(inbox.Encounter, inbox.Unit!);
        inbox.Completed |= CombatMomentConsumers.Qingming;
    }
}

[SystemOrder(100)]
internal sealed class CombatWaveEndShieldsSystem : YuoSystem<CombatMomentInboxComponent>, ICombatWaveEndShields
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.SettleWaveEndShields(inbox.Encounter, ref inbox.Events);
        inbox.Completed |= CombatMomentConsumers.EndShields;
    }
}
