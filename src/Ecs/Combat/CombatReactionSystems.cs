using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>存活人数变更通知 Tag：仅在存在条件特质监听绑定的遭遇宿主实体上派发。</summary>
internal interface ICombatAliveCountsChanged : ISystemTag;

/// <summary>「我要打十个」存活人数条件特质刷新 Tag。</summary>
internal interface ICombatOutnumberedRefresh : ISystemTag;

/// <summary>「单挑王」存活人数条件特质刷新 Tag。</summary>
internal interface ICombatDuelKingRefresh : ISystemTag;

/// <summary>敌对攻击行为结算后的吟唱受袭反应 Tag，仅对存活且正吟唱受袭响应技能的目标实体派发。</summary>
internal interface ICombatChannelingAttacked : ISystemTag;

/// <summary>受击实际扣血落账后的「蓄意」叠层反应 Tag。</summary>
internal interface ICombatXuyiDamageTaken : ISystemTag;

/// <summary>「燃魂」燃烧层数已裁决后的目标施加反应 Tag。</summary>
internal interface ICombatRanhunApplied : ISystemTag;

/// <summary>遭遇存活人数变更事件的同步信箱组件，承载瞬时遭遇引用与消费回执，不缓存成员副本。</summary>
internal sealed class CombatAliveCountsInboxComponent : YuoComponent
{
    /// <summary>当前需要刷新存活人数条件特质的遭遇战状态。</summary>
    internal CombatEncounterState? Encounter;

    /// <summary>本次存活人数事件消费回执标记。</summary>
    internal bool Consumed;
}

/// <summary>
/// 消费 <see cref="ICombatAliveCountsChanged"/>：清理未绑定特质残留 Buff，统计双方存活人数，
/// 并为每条活跃的条件特质绑定派发对应的细分刷新 Tag。
/// </summary>
[SystemOrder(100)]
internal sealed class CombatAliveCountsChangedSystem : YuoSystem<CombatAliveCountsInboxComponent>, ICombatAliveCountsChanged
{
    /// <summary>在遭遇实体上执行存活人数条件特质全量刷新并回执完成。</summary>
    public override void Run(CombatAliveCountsInboxComponent inbox)
    {
        Refresh(inbox.Entity, inbox.Encounter!);
        inbox.Consumed = true;
    }

    /// <summary>清理失效绑定 Buff 后，逐条向拥有者实体派发具体人数特质刷新 Tag。</summary>
    internal static void Refresh(YuoEntity owner, CombatEncounterState encounter)
    {
        var listeners = encounter.TraitListeners;
        listeners.RemoveUnboundBuffs();
        if (listeners.Bindings is not { Count: > 0 } entries) return;
        var (allies, enemies) = listeners.CountAlive();
        var inbox = owner.GetOrAddComponent<CombatAliveTraitInboxComponent>();
        foreach (var entry in entries)
        {
            var isSideA = entry.Unit.Side == CombatSide.SideA;
            foreach (var checker in entry.Checkers)
            {
                var work = new CombatAliveTraitWork(encounter, entry.Unit, checker,
                    isSideA ? allies : enemies,
                    isSideA ? enemies : allies);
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

/// <summary>单条存活人数条件特质刷新任务参数包。</summary>
internal readonly record struct CombatAliveTraitWork(CombatEncounterState Encounter, CombatantState Unit,
    CombatAliveCountTraitChecker Checker, double Own, double Opponents)
{
    /// <summary>根据最新己方与敌方存活数重算该单位的条件特质 Buff。</summary>
    internal void Refresh() => Checker.Refresh(Encounter, Unit, Own, Opponents);
}

/// <summary>单条存活人数条件特质刷新的同步信箱组件。</summary>
internal sealed class CombatAliveTraitInboxComponent : YuoComponent
{
    /// <summary>当前待刷新的特质检查任务。</summary>
    internal CombatAliveTraitWork Work;

    /// <summary>细分特质刷新系统的消费回执标记。</summary>
    internal bool Consumed;
}

/// <summary>消费 <see cref="ICombatOutnumberedRefresh"/>，刷新「我要打十个」层数。</summary>
[SystemOrder(100)]
internal sealed class CombatOutnumberedRefreshSystem : YuoSystem<CombatAliveTraitInboxComponent>, ICombatOutnumberedRefresh
{
    /// <summary>执行我要打十个条件重算并回执完成。</summary>
    public override void Run(CombatAliveTraitInboxComponent inbox)
    {
        inbox.Work.Refresh();
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatDuelKingRefresh"/>，刷新「单挑王」状态。</summary>
[SystemOrder(100)]
internal sealed class CombatDuelKingRefreshSystem : YuoSystem<CombatAliveTraitInboxComponent>, ICombatDuelKingRefresh
{
    /// <summary>执行单挑王条件重算并回执完成。</summary>
    public override void Run(CombatAliveTraitInboxComponent inbox)
    {
        inbox.Work.Refresh();
        inbox.Consumed = true;
    }
}

/// <summary>消费 <see cref="ICombatChannelingAttacked"/>，在吟唱受袭目标实体上叠加对应受击增益。</summary>
[SystemOrder(100)]
internal sealed class CombatChannelingAttackedSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatChannelingAttacked
{
    /// <summary>结算吟唱受袭 Buff 授予并回执完成。</summary>
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var reaction = inbox.ChannelingAttacked!.Value;
        CombatActSystem.ApplyChannelingAttacked(in reaction);
        inbox.ChannelingAttackedConsumed = true;
    }
}

/// <summary>消费 <see cref="ICombatXuyiDamageTaken"/>，在受击单位实体上写入「蓄意」层数。</summary>
[SystemOrder(100)]
internal sealed class CombatXuyiDamageTakenSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatXuyiDamageTaken
{
    /// <summary>执行蓄意叠层并回执完成。</summary>
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        CombatTraitReactions.ApplyXuyiStacks(unit.State!, inbox.XuyiGain);
        inbox.XuyiDamageConsumed = true;
    }
}

/// <summary>消费 <see cref="ICombatRanhunApplied"/>，在承受单位实体上写入燃烧（燃魂）层数与持续时间。</summary>
[SystemOrder(100)]
internal sealed class CombatRanhunAppliedSystem : YuoSystem<CombatantComponent, CombatTriggerInboxComponent>, ICombatRanhunApplied
{
    /// <summary>执行燃烧提交与战报记录并回执完成。</summary>
    public override void Run(CombatantComponent unit, CombatTriggerInboxComponent inbox)
    {
        var work = inbox.RanhunApplication!.Value;
        CombatTraitReactions.ApplyRanhunStacks(work.Attacker, unit.State!, work.Stacks, work.AtSeconds, work.Encounter);
        inbox.RanhunConsumed = true;
    }
}
