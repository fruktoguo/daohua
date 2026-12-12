using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;

namespace DaoHua.Ecs;

public static partial class SimulationEngine
{
    /// <summary>初始化战斗行动的初始远征阶段（首轮搜寻、战报建档与入场准备）。</summary>
    public static void InitializeCombatAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog gameData, DateTimeOffset at, ActionMutationBatch mutations)
        => Systems.CombatActionRules.InitializeCombatAction(player, action, definition, gameData, at, mutations);

    /// <summary>推进搜寻或复活准备阶段，并在到点时装配本波战斗状态。</summary>
    public static CombatEntryPreparationStep AdvanceCombatPreparation(IPlayerResourceContext player,
        IPlayerActionState action, ActionDefinition definition, GameDataCatalog gameData, AssetWallet? wallet,
        DateTimeOffset from, DateTimeOffset target, double remainingSeconds, ActionMutationBatch mutations)
        => Systems.CombatActionRules.AdvanceCombatPreparation(player, action, definition, gameData, wallet,
            from, target, remainingSeconds, mutations);

    private static CombatEncounterState? AdvanceCombatPreparationCore(IPlayerResourceContext player,
        IPlayerActionState action, ActionDefinition definition, GameDataCatalog gameData, AssetWallet? assetBalances,
        DuelAdvanceOptions? duel, DateTimeOffset from, DateTimeOffset target, ref double remainingSeconds,
        ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events, ref bool idleSkillChanged)
        => Systems.CombatActionRules.AdvanceCombatPreparationCore(player, action, definition, gameData,
            assetBalances, duel, from, target, ref remainingSeconds, ref deltas, ref events, ref idleSkillChanged);

    /// <summary>完成单段战斗推进后的状态回写、持续消耗品折算、掉落与统计结算。</summary>
    public static double CompleteCombatAdvance(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, CombatEncounterDefinition encounter, GameDataCatalog gameData,
        CombatEncounterState battle, CombatAdvanceResult result, DateTimeOffset from, DateTimeOffset target,
        double remainingSeconds, ActionMutationBatch mutations, AssetWallet? assetBalances = null)
        => Systems.CombatActionRules.CompleteCombatAdvance(player, action, definition, encounter, gameData,
            battle, result, from, target, remainingSeconds, mutations, assetBalances);

    private static void CompleteCombatAdvanceCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, CombatEncounterDefinition encounter, GameDataCatalog gameData,
        CombatEncounterState battleState, CombatAdvanceResult combatResult, DateTimeOffset from, DateTimeOffset target,
        ref double remainingSeconds, ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events,
        ref double completedActions, ref double completedRepeats, AssetWallet? assetBalances = null,
        double? sustainedDrainedUntil = null)
        => Systems.CombatActionRules.CompleteCombatAdvanceCore(player, action, definition, encounter, gameData,
            battleState, combatResult, from, target, ref remainingSeconds, ref deltas, ref events,
            ref completedActions, ref completedRepeats, assetBalances, sustainedDrainedUntil);

    /// <summary>根据远征持久化文档重建运行中战斗状态及全员单位快照。</summary>
    public static CombatEncounterState RestoreCombatBattle(IPlayerResourceContext player, IPlayerActionState action,
        CombatEncounterDefinition encounter, GameDataCatalog gameData)
        => Systems.CombatActionRules.RestoreCombatBattle(player, action, encounter, gameData);
}

/// <summary>战斗准备阶段实际消费后的窗口余量与可选新战斗。</summary>
public readonly record struct CombatEntryPreparationStep(CombatEncounterState? Battle, double RemainingSeconds);
