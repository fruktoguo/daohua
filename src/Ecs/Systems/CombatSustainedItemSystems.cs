using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Simulation;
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

/// <summary>在所属玩家实体结算扣时、补能和战态注入，沿用调用点自己的资产与事件批次。</summary>
[SystemOrder(100)]
public sealed class CombatSustainedItemSystem : YuoSystem<EcsActionExecutionComponent>, IApplyCombatSustainedItems
{
    /// <summary>
    /// 统一入口：在存在行动执行实体时经 <see cref="IApplyCombatSustainedItems"/> 同步派发，
    /// 无执行实体时直接执行持续消耗品扣时、补能与战内 Buff 注入。
    /// </summary>
    internal static bool Apply(EcsActionExecutionComponent? execution, IPlayerResourceContext player,
        GameDataCatalog catalog, AssetWallet? wallet, CombatEncounterState battle, Guid actionInstanceId,
        ActionId actionId, DateTimeOffset at, ref Dictionary<AssetKey, double>? deltas,
        ref SimulationEventTail? events, double? windowCombatSeconds = null)
    {
        var input = new CombatSustainedItemInput(battle, actionInstanceId, actionId, at, windowCombatSeconds,
            new(deltas, events));
        var result = execution is null
            ? ApplyCore(player, catalog, wallet, input)
            : execution.CombatSustainedItemWork.Dispatch(execution, input);
        (deltas, events) = (result.Deltas, result.Events);
        return result.Recharged;
    }

    /// <summary>消费本次持续消耗品结算请求并把更新后的资产差量与事件尾窗写回工作槽。</summary>
    public override void Run(EcsActionExecutionComponent execution)
    {
        var result = ApplyCore(execution.Player, execution.Catalog, execution.WorkingWallet,
            execution.CombatSustainedItemWork.Input, execution.Entity);
        execution.CombatSustainedItemWork.Complete(result);
    }

    private static CombatSustainedItemChanges ApplyCore(IPlayerResourceContext player, GameDataCatalog catalog,
        AssetWallet? wallet, CombatSustainedItemInput input, YuoEntity? owner = null)
    {
        var (deltas, events, _) = input.Changes;
        if (input.WindowCombatSeconds is { } consumed)
            CombatActionRules.DrainCombatSustainedSlots(player, catalog, consumed, input.At, input.ActionId, ref events);

        var recharged = CombatActionRules.RechargeCombatSustainedSlots(player, catalog, wallet,
            input.At, input.ActionInstanceId, input.Battle, ref deltas, ref events);
        // 入场要装回尚未耗尽的用品；窗末只在实际补能后重新注入。
        if (input.WindowCombatSeconds is null || recharged)
            CombatActionRules.InjectSustainedCombatBuffs(player, catalog, input.Battle, owner);
        return new(deltas, events, recharged);
    }
}

/// <summary>资源边界内清除失效或注入已装配的耐用品 Buff，先于战斗面板取值。</summary>
internal interface IReconcilePlayerDurableBuffs : ISystemTag;

/// <summary>在玩家实体上同步对账可重复使用的耐用品（如耐久阵盘）常驻 Buff。</summary>
[SystemOrder(100)]
internal sealed class PlayerDurableBuffReconcileSystem : YuoSystem<EcsActionExecutionComponent>, IReconcilePlayerDurableBuffs
{
    /// <summary>按当前自动使用槽与工作钱包刷新玩家战外耐用品 Buff，并回写是否发生变更。</summary>
    public override void Run(EcsActionExecutionComponent e)
        => e.DurableBuffWork.Complete(ActionExecutionRules.SyncDurableConsumableBuffs(
            e.Player, e.Catalog, e.WorkingWallet, e.Core.Deltas));
}
