using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>提交全场可传播的气血损失。含自损和致死失血，与存活受击者的承伤反应作用域不同。</summary>
internal interface ICombatHealthLossBatch : ISystemTag;

internal readonly record struct CombatLossResult(List<CombatEvent>? Events);

/// <summary>全场按逐笔整点数结算。单笔携带失血者，同刻批次不虚构一个来源。</summary>
internal readonly record struct CombatHealthLossBatch(CombatantState? Victim, double Points, double At, List<CombatEvent>? Events)
{
    internal static void Record(CombatEncounterState encounter, CombatantState victim, double actual, double at,
        List<CombatEvent>? directEvents = null)
    {
        var points = CombatBuffState.NormalizeStacks(actual);
        if (points <= 0) return;
        if (encounter.ActiveWave is SimultaneousCombatWave wave)
        {
            wave.AddExternalHealthLoss(points);
            return;
        }
        Commit(encounter, new(victim, points, at, directEvents));
    }

    internal static void CommitWave(CombatEncounterState encounter, double points, ref List<CombatEvent>? events)
    {
        if (points > 0) events = Commit(encounter, new(null, points, encounter.ElapsedSeconds, events)).Events;
    }

    private static CombatLossResult Commit(CombatEncounterState encounter, CombatHealthLossBatch batch)
    {
        if (encounter.TriggerSink is not EcsCombatTriggerSink sink) return Isolated(encounter, batch);
        var host = sink.RequireHost(encounter);
        return host.HealthLoss.Dispatch(host, batch, "全场失血 Tag");
    }

    private static CombatLossResult Isolated(CombatEncounterState encounter, CombatHealthLossBatch batch)
        => CombatEventAdvanceSystem.RunInIsolatedHost(encounter, host => host.HealthLoss.Dispatch(host, batch, "全场失血 Tag"));
}

/// <summary>血祭的目标选择涉及全场，同刻多名持有者必须共同锁定计划后再逐笔落账。</summary>
[SystemOrder(100)]
internal sealed class CombatXuejiChargeSystem : YuoSystem<CombatEncounterComponent>, ICombatHealthLossBatch
{
    public override void Run(CombatEncounterComponent host)
    {
        var loss = host.HealthLoss.Input;
        var events = loss.Events;
        if (loss.Victim is null)
            CombatFormationReactions.CommitWaveXueji(host.State, loss.Points, loss.At, ref events);
        else
            CombatFormationReactions.ApplyXueji(host.State, loss.Points, loss.At, events);
        host.HealthLoss.Complete(new(events));
    }
}
