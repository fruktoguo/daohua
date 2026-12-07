using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>已提交的存活人数变化，只在存在定格检查器的遭遇上派发。</summary>
internal interface ICombatAliveCountsChanged : ISystemTag;
internal interface ICombatOutnumberedRefresh : ISystemTag;
internal interface ICombatDuelKingRefresh : ISystemTag;

/// <summary>一次敌对攻击行为已结算，仅点名仍存活且拥有吟唱反应的目标。</summary>
internal interface ICombatChannelingAttacked : ISystemTag;

/// <summary>实伤已落账；在受击单位写入已裁决的蓄意层数。</summary>
internal interface ICombatXuyiDamageTaken : ISystemTag;

/// <summary>燃魂来源与存活资格已确定；在承受单位消费燃烧。</summary>
internal interface ICombatRanhunApplied : ISystemTag;

/// <summary>遭遇人数事件的同步负载与回执，不保存成员或规则副本。</summary>
internal sealed class CombatAliveCountsInboxComponent : YuoComponent
{
    internal CombatEncounterState? Encounter;
    internal bool Consumed;
}

[SystemOrder(100)]
internal sealed class CombatAliveCountsChangedSystem : YuoSystem<CombatAliveCountsInboxComponent>, ICombatAliveCountsChanged
{
    public override void Run(CombatAliveCountsInboxComponent inbox)
    {
        Refresh(inbox.Entity, inbox.Encounter!);
        inbox.Consumed = true;
    }

    internal static void Refresh(YuoEntity owner, CombatEncounterState encounter)
    {
        var listeners = encounter.TraitListeners;
        listeners.RemoveUnboundBuffs();
        if (listeners.Bindings is not { Count: > 0 } entries) return;
        var (allies, enemies) = listeners.CountAlive();
        var inbox = owner.GetOrAddComponent<CombatAliveTraitInboxComponent>();
        foreach (var entry in entries)
        {
            var a = entry.Unit.Side == CombatSide.SideA;
            foreach (var checker in entry.Checkers)
            {
                var work = new CombatAliveTraitWork(encounter, entry.Unit, checker, a ? allies : enemies, a ? enemies : allies);
                if (checker.TraitId == CombatTraitRules.OutnumberedTraitId)
                    Dispatch<ICombatOutnumberedRefresh>(inbox, in work);
                else if (checker.TraitId == CombatTraitRules.DuelKingTraitId)
                    Dispatch<ICombatDuelKingRefresh>(inbox, in work);
                else throw new InvalidOperationException($"缺少存活人数特质消费者：{checker.TraitId}。");
            }
        }
    }

    private static void Dispatch<TTag>(CombatAliveTraitInboxComponent inbox, in CombatAliveTraitWork work) where TTag : ISystemTag
    {
        var previous = (inbox.Work, inbox.Consumed);
        inbox.Work = work;
        inbox.Consumed = false;
        try
        {
            YuoWorld.RunSystem<TTag>(inbox.Entity);
            if (!inbox.Consumed) throw new InvalidOperationException($"战斗人数特质 Tag {typeof(TTag).Name} 未被消费。");
        }
        finally { (inbox.Work, inbox.Consumed) = previous; }
    }
}

internal readonly record struct CombatAliveTraitWork(CombatEncounterState Encounter, CombatantState Unit,
    CombatAliveCountTraitChecker Checker, double Own, double Opponents)
{
    internal void Refresh() => Checker.Refresh(Encounter, Unit, Own, Opponents);
}

internal sealed class CombatAliveTraitInboxComponent : YuoComponent
{
    internal CombatAliveTraitWork Work;
    internal bool Consumed;
}

[SystemOrder(100)]
internal sealed class CombatOutnumberedRefreshSystem : YuoSystem<CombatAliveTraitInboxComponent>, ICombatOutnumberedRefresh
{
    public override void Run(CombatAliveTraitInboxComponent inbox)
    {
        inbox.Work.Refresh();
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatDuelKingRefreshSystem : YuoSystem<CombatAliveTraitInboxComponent>, ICombatDuelKingRefresh
{
    public override void Run(CombatAliveTraitInboxComponent inbox)
    {
        inbox.Work.Refresh();
        inbox.Consumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatChannelingAttackedSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatChannelingAttacked
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var reaction = inbox.ChannelingAttacked!.Value;
        CombatActSystem.ApplyChannelingAttacked(in reaction);
        inbox.ChannelingAttackedConsumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatXuyiDamageTakenSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatXuyiDamageTaken
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXuyiStacks(unit.State!, inbox.XuyiGain);
        inbox.XuyiDamageConsumed = true;
    }
}

[SystemOrder(100)]
internal sealed class CombatRanhunAppliedSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatRanhunApplied
{
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var work = inbox.RanhunApplication!.Value;
        CombatTraitReactions.ApplyRanhunStacks(work.Attacker, unit.State!, work.Stacks, work.AtSeconds, work.Encounter);
        inbox.RanhunConsumed = true;
    }
}
