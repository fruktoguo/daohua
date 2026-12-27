using DaoHua.Ecs.Components;
using DaoHua.Ecs.Systems;
using Domain.Combat;
using YuoCore.Ecs;

namespace DaoHua.Ecs;

/// <summary>遭遇人数变更通知。特质监听仅决定是否需要计数和逐单位刷新。</summary>
internal interface ICombatAliveCountsChanged : ISystemTag;

/// <summary>人数统计完成后，按阵容顺序通知已绑定监听的单位。</summary>
internal interface ICombatUnitAliveCountsChanged : ISystemTag;

/// <summary>每次敌对攻击结束时，向仍存活且正在施法的目标派发一次。</summary>
internal interface ICombatChannelingAttacked : ISystemTag;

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
/// 并向每个有监听的单位派发一次人数变更事件。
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

    /// <summary>清理失效绑定 Buff 后，仅统计一次双方人数，入场播种与战中变化共用。</summary>
    internal static void Refresh(YuoEntity owner, CombatEncounterState encounter)
    {
        var listeners = encounter.TraitListeners;
        listeners.RemoveUnboundBuffs();
        if (listeners.Bindings is not { Count: > 0 } entries) return;
        var (allies, enemies) = listeners.CountAlive();
        foreach (var entry in entries)
        {
            // 首次播种时单位可能尚未绑定；正式遭遇必须让该单位自己的组件参与匹配。
            var entity = encounter.TriggerSink is EcsCombatTriggerSink sink
                ? sink.RequireReactionEntity(encounter, entry.Unit)
                : owner;
            var inbox = entity.GetOrAddComponent<CombatAliveTraitInboxComponent>();
            var previous = (inbox.Work, inbox.Consumed);
            var isSideA = entry.Unit.Side == CombatSide.SideA;
            inbox.Work = new CombatAliveTraitWork(encounter, entry,
                isSideA ? allies : enemies, isSideA ? enemies : allies);
            inbox.Consumed = false;
            try
            {
                YuoWorld.RunSystem<ICombatUnitAliveCountsChanged>(entity);
                if (!inbox.Consumed) throw new InvalidOperationException("单位存活人数反应 Tag 未被消费。");
            }
            finally { (inbox.Work, inbox.Consumed) = previous; }
        }
    }
}

/// <summary>单个单位的定格监听绑定和本次双方存活人数。</summary>
internal readonly record struct CombatAliveTraitWork(CombatEncounterState Encounter, CombatTraitListeners.Listener Listener,
    double Own, double Opponents);

/// <summary>单位存活人数事件的同步信箱。</summary>
internal sealed class CombatAliveTraitInboxComponent : YuoComponent
{
    internal CombatAliveTraitWork Work;
    internal bool Consumed;
}

/// <summary>人数条件特质共用同一刷新机制，沿用入战时绑定的检查器顺序，不按特质 ID 二次派发。</summary>
[SystemOrder(100)]
internal sealed class CombatAliveTraitRefreshSystem : YuoSystem<CombatAliveTraitInboxComponent>, ICombatUnitAliveCountsChanged
{
    public override void Run(CombatAliveTraitInboxComponent inbox)
    {
        var work = inbox.Work;
        foreach (var checker in work.Listener.Checkers)
            checker.Refresh(work.Encounter, work.Listener.Unit, work.Own, work.Opponents);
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
