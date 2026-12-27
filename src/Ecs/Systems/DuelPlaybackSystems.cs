using Domain.Combat;
using Domain.GameData;
using Domain.Simulation;
using YuoCore.Ecs;

namespace DaoHua.Ecs.Systems;

/// <summary>消费个人回放中本人的用品启用帧；镜像与后续伤害帧不扣件。</summary>
public interface IConsumeDuelPlaybackItem : ISystemTag;

/// <summary>在个人回放到期或已裁决时结算胜负与战利品，并退出回放。</summary>
public interface IFinishDuelPlayback : ISystemTag;

internal readonly record struct DuelPlaybackItemUse(Guid ActionId, ItemDefinition Item, ConsumableDefinition Consumable,
    double AtUnix, double WindowEndUnix, DuelScriptEvent Frame);
internal readonly record struct DuelPlaybackEnd(IPlayerActionState Action, CombatEncounterDefinition Encounter,
    long Seed, DuelPlaybackState Playback, double AtUnix, IReadOnlyList<CombatEvent>? RecentEvents);

/// <summary>在所属玩家实体消费一次真实扣件及相关状态，不投影日志。</summary>
[SystemOrder(100)]
public sealed class DuelPlaybackItemConsumptionSystem : YuoSystem<ActionSettlementInboxComponent>, IConsumeDuelPlaybackItem
{
    /// <summary>执行本次斗法回放物品帧的真实库存扣减与冷却写入，并返回是否使用成功。</summary>
    public override void Run(ActionSettlementInboxComponent inbox)
    {
        var ((player, catalog, wallet), use, batch) = inbox.PlaybackItem.Input;
        inbox.PlaybackItem.Complete(CombatActionRules.TryApplyDuelPlaybackItem(player, catalog, wallet, use, ref batch.Deltas));
    }
}

/// <summary>在所属玩家实体消费终局，沿用工作钱包、阶段切换与统计顺序。</summary>
[SystemOrder(100)]
public sealed class DuelPlaybackEndSystem : YuoSystem<ActionSettlementInboxComponent>, IFinishDuelPlayback
{
    /// <summary>结算斗法回放终局胜负、战利品暂存与阶段退出，并标记工作槽已完成。</summary>
    public override void Run(ActionSettlementInboxComponent inbox)
    {
        var (resources, finish, batch) = inbox.PlaybackEnd.Input;
        CombatActionRules.ApplyDuelPlaybackEnd(resources.Player, resources.Catalog, finish, ref batch.Deltas);
        inbox.PlaybackEnd.Complete(true);
    }
}
