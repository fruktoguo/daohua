using DaoHua.Ecs.Components;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

internal interface ICombatXueqihuadunOpening : ISystemTag;
internal interface ICombatQingmingOpening : ISystemTag;
internal interface ICombatWaveEndShields : ISystemTag;
internal interface ICombatXuyiRelease : ISystemTag;
internal interface ICombatTianleiCounterstrike : ISystemTag;
internal interface ICombatXueshaCounterstrike : ISystemTag;
internal interface ICombatZhenyueCounterstrike : ISystemTag;

internal readonly record struct CombatMoment(CombatEncounterState Encounter, CombatantState? Unit,
    CombatHitContext? Hit, List<CombatEvent>? Events, double Stacks = 0);

internal sealed class CombatMomentInboxComponent : YuoComponent
{
    internal CombatMoment Work;
    internal bool Consumed;
}

/// <summary>零秒、逐击与终局发给其各自消费者，交错顺序由原战斗时点决定。</summary>
internal static class CombatMomentTags
{
    internal static void Opening(CombatEncounterState encounter, CombatantState unit)
    {
        if (unit.IsAlive && CombatTraitRules.ContainsTrait(unit.Stats.Traits, CombatTraitRules.XueqihuadunTraitId))
            Dispatch<ICombatXueqihuadunOpening>(new(encounter, unit, null, null));
        if (unit.IsAlive && (unit.Stats.EquipmentPassives & EquipmentPassives.QingmingJianyi) != 0)
            Dispatch<ICombatQingmingOpening>(new(encounter, unit, null, null));
    }

    internal static void EndShields(CombatEncounterState encounter, ref List<CombatEvent>? events)
    {
        if (encounter.WaveEndShieldsSettled || encounter.Outcome == CombatOutcome.Running) return;
        events = Dispatch<ICombatWaveEndShields>(new(encounter, null, null, events));
    }

    internal static void ReleaseXuyi(CombatHitContext context, double stacks)
        => Dispatch<ICombatXuyiRelease>(new(context.Encounter, context.Attacker, context, null, stacks));

    internal static void TianleiCounterstrike(CombatHitContext hit, CombatantState source)
        => Dispatch<ICombatTianleiCounterstrike>(new(hit.Encounter, source, hit, null));

    internal static void XueshaCounterstrike(CombatHitContext hit, CombatantState source)
        => Dispatch<ICombatXueshaCounterstrike>(new(hit.Encounter, source, hit, null));

    internal static void ZhenyueCounterstrike(CombatHitContext hit)
        => Dispatch<ICombatZhenyueCounterstrike>(new(hit.Encounter, hit.Target, hit, null));

    private static List<CombatEvent>? Dispatch<TTag>(in CombatMoment work) where TTag : ISystemTag
    {
        if (work.Encounter.TriggerSink is not EcsCombatTriggerSink sink)
        {
            if (work.Encounter.Player.EntityId != -1) throw new InvalidOperationException("已挂接战斗缺少效果派发宿主。");
            if (typeof(TTag) == typeof(ICombatXueqihuadunOpening)) CombatTraitReactions.ApplyXueqihuadun(work.Encounter, work.Unit!, 0);
            else if (typeof(TTag) == typeof(ICombatQingmingOpening)) CombatEquipmentReactions.ApplyBattleStart(work.Encounter, work.Unit!);
            else if (typeof(TTag) == typeof(ICombatXuyiRelease)) CombatTraitReactions.ApplyXuyiRelease(work.Hit!, work.Stacks);
            else if (typeof(TTag) == typeof(ICombatTianleiCounterstrike)) CombatTriggerMath.ApplyTianleiCounterstrike(work.Hit!, work.Unit!);
            else if (typeof(TTag) == typeof(ICombatXueshaCounterstrike)) CombatTriggerMath.ApplyXueshaCounterstrike(work.Hit!, work.Unit!);
            else if (typeof(TTag) == typeof(ICombatZhenyueCounterstrike)) CombatTriggerMath.ApplyZhenyueCounterstrike(work.Hit!);
            else if (typeof(TTag) == typeof(ICombatWaveEndShields))
            {
                var events = work.Events;
                CombatTraitReactions.SettleWaveEndShields(work.Encounter, ref events);
                return events;
            }
            else throw new InvalidOperationException($"未知战斗时机 {typeof(TTag).Name}。");
            return work.Events;
        }
        var owner = sink.RequireHost(work.Encounter).Entity;
        var inbox = owner.GetOrAddComponent<CombatMomentInboxComponent>();
        var previous = (inbox.Work, inbox.Consumed);
        inbox.Work = work;
        inbox.Consumed = false;
        try
        {
            YuoWorld.RunSystem<TTag>(owner);
            if (!inbox.Consumed) throw new InvalidOperationException($"战斗效果 Tag {typeof(TTag).Name} 未被消费。");
            return inbox.Work.Events;
        }
        finally { (inbox.Work, inbox.Consumed) = previous; }
    }
}

[SystemOrder(100)]
internal sealed class CombatXueqihuadunOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatXueqihuadunOpening
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXueqihuadun(inbox.Work.Encounter, inbox.Work.Unit!, 0);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatQingmingOpeningSystem : YuoSystem<CombatMomentInboxComponent>, ICombatQingmingOpening
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatEquipmentReactions.ApplyBattleStart(inbox.Work.Encounter, inbox.Work.Unit!);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatWaveEndShieldsSystem : YuoSystem<CombatMomentInboxComponent>, ICombatWaveEndShields
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        var work = inbox.Work;
        var events = work.Events;
        CombatTraitReactions.SettleWaveEndShields(work.Encounter, ref events);
        inbox.Work = work with { Events = events };
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatXuyiReleaseSystem : YuoSystem<CombatMomentInboxComponent>, ICombatXuyiRelease
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXuyiRelease(inbox.Work.Hit!, inbox.Work.Stacks);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatTianleiCounterstrikeSystem : YuoSystem<CombatMomentInboxComponent>, ICombatTianleiCounterstrike
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTriggerMath.ApplyTianleiCounterstrike(inbox.Work.Hit!, inbox.Work.Unit!);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatXueshaCounterstrikeSystem : YuoSystem<CombatMomentInboxComponent>, ICombatXueshaCounterstrike
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTriggerMath.ApplyXueshaCounterstrike(inbox.Work.Hit!, inbox.Work.Unit!);
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatZhenyueCounterstrikeSystem : YuoSystem<CombatMomentInboxComponent>, ICombatZhenyueCounterstrike
{
    public override void Run(CombatMomentInboxComponent inbox)
    {
        CombatTriggerMath.ApplyZhenyueCounterstrike(inbox.Work.Hit!);
        inbox.Consumed = true;
    }
}
