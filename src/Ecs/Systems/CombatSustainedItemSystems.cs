using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Simulation;
using Domain.Player;
using YuoCore.Ecs;
using static DaoHua.Ecs.SimulationEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>个人战斗入场或窗口收尾时同步结算持续消耗品；不承担即时消耗品复查。</summary>
public interface IApplyCombatSustainedItems : ISystemTag;

internal readonly record struct CombatSustainedItemChanges(
    Dictionary<AssetKey, double>? Deltas,
    SimulationEventTail? Events,
    bool Recharged = false);

/// <summary>窗口秒数为空表示尚未挂接的真实入场；零秒仍是合法的窗口结算。</summary>
internal readonly record struct CombatSustainedItemInput(CombatEncounterState Battle, Guid ActionInstanceId,
    ActionId ActionId, DateTimeOffset At, double? WindowCombatSeconds, CombatSustainedItemChanges Changes);

/// <summary>行动窗口、独立模拟和挂接中的战斗共用同一份资源视图，不能拿工作钱包替换调用方的临时差量。</summary>
internal readonly record struct ActionResources(IPlayerResourceContext Player, GameDataCatalog Catalog, AssetWallet? Wallet);

/// <summary>
/// 无常驻执行窗口也可以借用的结算信箱。真实玩家复用本实体，独立模拟只租用临时实体，不伪造请求组件。
/// </summary>
public sealed class ActionSettlementInboxComponent : YuoComponent
{
    internal TagCommand<IApplyCombatSustainedItems, (ActionResources Resources, CombatSustainedItemInput Work),
        CombatSustainedItemChanges> Sustained;
    internal TagCommand<IReconcilePlayerDurableBuffs, (ActionResources Resources,
        IReadOnlyDictionary<AssetKey, double>? Deltas), bool> Durable;
    internal TagCommand<IConsumeDuelPlaybackItem, (ActionResources Resources, DuelPlaybackItemUse Work,
        ActionMutationBatch Batch), bool> PlaybackItem;
    internal TagCommand<IFinishDuelPlayback, (ActionResources Resources, DuelPlaybackEnd Work,
        ActionMutationBatch Batch), bool> PlaybackEnd;

    internal static TResult Dispatch<TInput, TResult>(YuoEntity? owner, TInput input,
        Func<ActionSettlementInboxComponent, TInput, TResult> send) where TInput : struct
        => owner is null ? Isolated(input, send) : send(owner.GetOrAddComponent<ActionSettlementInboxComponent>(), input);

    // 只有脱离运行时的调用需要跨入隔离 Fiber。常驻实体使用静态委托，不捕获玩家或钱包。
    private static TResult Isolated<TInput, TResult>(TInput input, Func<ActionSettlementInboxComponent, TInput, TResult> send)
        => CombatEventAdvanceSystem.RunOnIsolatedEntity(owner => send(owner.GetOrAddComponent<ActionSettlementInboxComponent>(), input));
}

/// <summary>在所属玩家实体结算扣时、补能和战态注入，沿用调用点自己的资产与事件批次。</summary>
[SystemOrder(100)]
public sealed class CombatSustainedItemSystem : YuoSystem<ActionSettlementInboxComponent>, IApplyCombatSustainedItems
{
    internal static bool Apply(EcsActionExecutionComponent? execution, IPlayerResourceContext player,
        GameDataCatalog catalog, AssetWallet? wallet, CombatEncounterState battle, Guid actionInstanceId,
        ActionId actionId, DateTimeOffset at, ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events, double? windowCombatSeconds = null)
    {
        var input = new CombatSustainedItemInput(battle, actionInstanceId, actionId, at, windowCombatSeconds,
            new(deltas, events));
        var owner = execution?.Entity;
        if (owner is null && battle.TriggerSink is EcsCombatTriggerSink sink)
            owner = sink.RequireReactionEntity(battle, battle.Player);
        var result = ActionSettlementInboxComponent.Dispatch(owner, (new ActionResources(player, catalog, wallet), input),
            static (inbox, work) => inbox.Sustained.Dispatch(inbox, work));
        (deltas, events) = (result.Deltas, result.Events);
        return result.Recharged;
    }

    /// <summary>消费持续槽扣时与补能，更新调用方的差量和事件尾窗。</summary>
    public override void Run(ActionSettlementInboxComponent inbox)
    {
        var ((player, catalog, wallet), input) = inbox.Sustained.Input;
        var (deltas, events, _) = input.Changes;
        if (input.WindowCombatSeconds is { } consumed)
            CombatActionRules.DrainCombatSustainedSlots(player, catalog, consumed, input.At, input.ActionId, ref events);

        var recharged = CombatActionRules.RechargeCombatSustainedSlots(player, catalog, wallet,
            input.At, input.ActionInstanceId, input.Battle, ref deltas, ref events);
        // 入场与每个窗口收尾统一双向对账：无有效槽且无在场持续 Buff 时 O(1) 早退，停用/卸空/耗尽/替换即刻同步摘除或刷新。
        CombatActionRules.ReconcileSustainedCombatBuffs(player, catalog, input.Battle, inbox.Entity);
        inbox.Sustained.Complete(new(deltas, events, recharged));
    }
}

/// <summary>资源边界内清除失效或注入已装配的耐用品 Buff，先于战斗面板取值。</summary>
internal interface IReconcilePlayerDurableBuffs : ISystemTag;

/// <summary>在玩家实体上同步对账可重复使用的耐用品（如耐久阵盘）常驻 Buff。</summary>
[SystemOrder(100)]
internal sealed class PlayerDurableBuffReconcileSystem : YuoSystem<ActionSettlementInboxComponent>, IReconcilePlayerDurableBuffs
{
    internal static bool Dispatch(YuoEntity? owner, ActionResources resources, IReadOnlyDictionary<AssetKey, double>? deltas)
        => ActionSettlementInboxComponent.Dispatch(owner, (resources, deltas),
            static (inbox, work) => inbox.Durable.Dispatch(inbox, work));

    public override void Run(ActionSettlementInboxComponent inbox)
    {
        var ((player, catalog, wallet), deltas) = inbox.Durable.Input;
        inbox.Durable.Complete(ActionExecutionRules.SyncDurableConsumableBuffs(player, catalog, wallet, deltas));
    }
}
