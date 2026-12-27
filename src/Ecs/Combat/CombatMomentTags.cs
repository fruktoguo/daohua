using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>双方阵容与携带状态就绪。每场一次，先结算整场反应，再逐个通知存活单位。</summary>
internal interface ICombatRosterOpening : ISystemTag;

/// <summary>阵容与携带状态就绪后，第零秒逐单位派发一次；不同于阵容播种。</summary>
internal interface ICombatUnitOpening : ISystemTag;

/// <summary>波次终局护盾清算命令。</summary>
internal interface ICombatWaveEndShields : ISystemTag;

/// <summary>仅在同步派发期间借用开场单位或终局事件列表，不进入快照。</summary>
internal sealed class CombatMomentInboxComponent : YuoComponent
{
    internal CombatEncounterState Encounter = null!;
    internal CombatantState? Unit;
    internal List<CombatEvent>? Events;
    internal TagProgress Progress;
}

internal static class CombatMomentTags
{
    internal static void OpenRoster(CombatEncounterState encounter)
    {
        if (encounter.BattleStartReactionsApplied || encounter.ElapsedSeconds > 1e-12) return;
        encounter.BattleStartReactionsApplied = true;
        Dispatch<ICombatRosterOpening>(encounter, null, null);
    }

    internal static void Opening(CombatEncounterState encounter, CombatantState unit)
    {
        if (unit.IsAlive)
            Dispatch<ICombatUnitOpening>(encounter, unit, null);
    }

    internal static void EndShields(CombatEncounterState encounter, ref List<CombatEvent>? events)
    {
        if (encounter.WaveEndShieldsSettled || encounter.Outcome == CombatOutcome.Running) return;
        events = Dispatch<ICombatWaveEndShields>(encounter, null, events);
    }

    private static List<CombatEvent>? Dispatch<TTag>(CombatEncounterState encounter, CombatantState? unit,
        List<CombatEvent>? events) where TTag : ISystemTag
    {
        if (encounter.TriggerSink is EcsCombatTriggerSink sink)
            return Run<TTag>(sink, encounter, unit, events);
        if (encounter.HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少效果派发宿主。");
        return RunIsolated<TTag>(encounter, unit, events);
    }

    private static List<CombatEvent>? RunIsolated<TTag>(CombatEncounterState encounter, CombatantState? unit,
        List<CombatEvent>? events) where TTag : ISystemTag
        => CombatEventAdvanceSystem.RunInIsolatedHost(encounter,
            _ => Run<TTag>((EcsCombatTriggerSink)encounter.TriggerSink!, encounter, unit, events));

    private static List<CombatEvent>? Run<TTag>(EcsCombatTriggerSink sink, CombatEncounterState encounter, CombatantState? unit,
        List<CombatEvent>? events) where TTag : ISystemTag
    {
        var owner = unit is null ? sink.RequireHost(encounter).Entity : sink.RequireReactionEntity(encounter, unit);
        var inbox = owner.GetOrAddComponent<CombatMomentInboxComponent>();
        var previous = (inbox.Encounter, inbox.Unit, inbox.Events, inbox.Progress);
        (inbox.Encounter, inbox.Unit, inbox.Events, inbox.Progress) = (encounter, unit, events, RequiredTagSteps<TTag>.Begin(owner));
        try
        {
            YuoWorld.RunSystem<TTag>(owner);
            if (inbox.Progress.Missing is { } missing) throw new InvalidOperationException($"战斗时机 {typeof(TTag).Name} 消费不全：{missing}。");
            return inbox.Events;
        }
        finally { (inbox.Encounter, inbox.Unit, inbox.Events, inbox.Progress) = previous; }
    }
}

/// <summary>窃影固定两侧人数后一次写入净变化，不能在逐人开场时依次窃取。</summary>
[SystemOrder(100)]
internal sealed class CombatQieyingOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatRosterOpening, IRequiredTagStep
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        JindanReactions.Qieying(inbox.Encounter);
        inbox.Progress.Complete(this);
    }
}

/// <summary>在全场开战反应完成之后，按原阵容顺序逐人执行第零秒效果。</summary>
[SystemOrder(200)]
internal sealed class CombatRosterUnitsOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatRosterOpening, IRequiredTagStep
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        var encounter = inbox.Encounter;
        for (var i = 0; i < encounter.PlayerAllies.Count; i++) CombatMomentTags.Opening(encounter, encounter.PlayerAllies[i]);
        for (var i = 0; i < encounter.Enemies.Count; i++) CombatMomentTags.Opening(encounter, encounter.Enemies[i]);
        inbox.Progress.Complete(this);
    }
}

/// <summary>先结算气血转换，后续开场系统读取转换后的存活状态。</summary>
[SystemOrder(100)]
internal sealed class CombatXueqihuadunOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatUnitOpening, IRequiredTagStep
{
    string IRequiredTagStep.StepName => "Xueqihuadun";

    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXueqihuadun(inbox.Encounter, inbox.Unit!, 0);
        inbox.Progress.Complete(this);
    }
}

[SystemOrder(200)]
internal sealed class CombatQingmingOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatUnitOpening, IRequiredTagStep
{
    string IRequiredTagStep.StepName => "Qingming";

    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatEquipmentReactions.ApplyBattleStart(inbox.Encounter, inbox.Unit!);
        inbox.Progress.Complete(this);
    }
}

[SystemOrder(100)]
internal sealed class CombatWaveEndShieldsSystem : YuoSystem<CombatMomentInboxComponent>, ICombatWaveEndShields, IRequiredTagStep
{
    string IRequiredTagStep.StepName => "EndShields";

    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.SettleWaveEndShields(inbox.Encounter, ref inbox.Events);
        inbox.Progress.Complete(this);
    }
}
