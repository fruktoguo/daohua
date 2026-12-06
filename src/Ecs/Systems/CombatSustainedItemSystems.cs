using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Simulation;
using YuoCore.Ecs;
using static DaoHua.Ecs.SimulationEngine;

namespace DaoHua.Ecs.Systems;

/// <summary>个人战斗入场或原窗口结尾同步结算持续用品；不承担即时用品复查。</summary>
public interface IApplyCombatSustainedItems : ISystemTag;

internal readonly record struct CombatSustainedItemChanges(Dictionary<AssetKey, double>? Deltas, SimulationEventTail? Events);

/// <summary>窗口秒数为空表示尚未挂接的真实入场；零秒仍是合法的窗口结算。</summary>
internal readonly record struct CombatSustainedItemInput(CombatEncounterState Battle, Guid ActionInstanceId,
    ActionId ActionId, DateTimeOffset At, double? WindowCombatSeconds, CombatSustainedItemChanges Changes);

/// <summary>在所属玩家实体结算扣时、补能和战态注入，沿用调用点自己的资产与事件批次。</summary>
[SystemOrder(100)]
public sealed class CombatSustainedItemSystem : YuoSystem<EcsActionExecutionComponent>, IApplyCombatSustainedItems
{
    internal static void Apply(EcsActionExecutionComponent? execution, IPlayerResourceContext player,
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
    }

    public override void Run(EcsActionExecutionComponent execution)
    {
        var result = ApplyCore(execution.Player, execution.Catalog, execution.WorkingWallet,
            execution.CombatSustainedItemWork.Input, execution.Entity);
        execution.CombatSustainedItemWork.Complete(result);
    }

    private static CombatSustainedItemChanges ApplyCore(IPlayerResourceContext player, GameDataCatalog catalog,
        AssetWallet? wallet, CombatSustainedItemInput input, YuoEntity? owner = null)
    {
        var (deltas, events) = input.Changes;
        if (input.WindowCombatSeconds is { } consumed)
            CombatActionRules.DrainCombatSustainedSlots(player, catalog, consumed, input.At, input.ActionId, ref events);

        var recharged = CombatActionRules.RechargeCombatSustainedSlots(player, catalog, wallet,
            input.At.ToUnixTimeMilliseconds() / 1000d, input.ActionInstanceId, input.Battle, ref deltas, ref events);
        // 入场要装回尚未耗尽的用品；窗末只在实际补能后重新注入。
        if (input.WindowCombatSeconds is null || recharged)
            CombatActionRules.InjectSustainedCombatBuffs(player, catalog, input.Battle, owner);
        return new(deltas, events);
    }
}

/// <summary>资源边界内清除失效或注入已装配的耐用品 Buff，先于战斗面板取值。</summary>
internal interface IReconcilePlayerDurableBuffs : ISystemTag;

[SystemOrder(100)]
internal sealed class PlayerDurableBuffReconcileSystem : YuoSystem<EcsActionExecutionComponent>, IReconcilePlayerDurableBuffs
{
    public override void Run(EcsActionExecutionComponent e)
        => e.DurableBuffWork.Complete(ActionExecutionRules.SyncDurableConsumableBuffs(e.Player, e.Catalog, e.WorkingWallet));
}
