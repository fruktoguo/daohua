using System.Collections.ObjectModel;
using Domain.Common;
using Domain.Combat;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
namespace DaoHua.Ecs;

/// <summary>非交战搜寻/复活期激活中的回复类持续消耗品（如聚灵阵盘）在窗口起点定格的 5 秒自然回复加成。</summary>
public readonly record struct SustainedRegenBonus(
    double HpRegenFlat = 0,
    double MpRegenFlat = 0,
    double HpRegenPostRatio = 0,
    double MpRegenPostRatio = 0)
{
    /// <summary>是否存在任意非零回复加成。</summary>
    public bool HasAny => HpRegenFlat != 0 || MpRegenFlat != 0 || HpRegenPostRatio != 0 || MpRegenPostRatio != 0;
}

/// <summary>资源系统选出的一个自然窗口，普通行动可在该窗口内继续切分单轮边界。</summary>
public readonly record struct ResourceBoundaryPlan(
    double StepSeconds,
    bool ReachesNaturalBoundary,
    bool Changed,
    SustainedRegenBonus SearchSustainedRegen = default);

public static partial class SimulationEngine
{
    /// <summary>只推进一次搜寻读条，不创建战斗实体；返回实际消耗的秒数。</summary>
    public static double AdvanceCombatSearchPhase(IPlayerActionState action, double availableSeconds)
        => Systems.CombatActionRules.AdvanceCombatSearchPhase(action, availableSeconds);

    /// <summary>清理到期增益并激活即时用品，选择回复、Buff、用品冷却与请求末端的最近窗口。</summary>
    public static ResourceBoundaryPlan PrepareResourceBoundary(IPlayerResourceContext player,
        GameDataCatalog gameData, AssetWallet wallet, DateTimeOffset computeTarget, ActionMutationBatch request)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PrepareResourceBoundary(player, gameData, wallet, computeTarget, request);

    private static ResourceBoundaryPlan PrepareResourceBoundaryCore(IPlayerResourceContext player,
        GameDataCatalog gameData, AssetWallet wallet, DateTimeOffset computeTarget,
        SimulationEventTail events, LiveCombatBattle? live, out IReadOnlyList<AssetDelta> instantDeltas,
        ConsumableScheduleMode consumableSchedule = ConsumableScheduleMode.EventDriven)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PrepareResourceBoundaryCore(player, gameData, wallet, computeTarget, events, live, out instantDeltas, consumableSchedule);

    /// <summary>资源窗口收尾按暂存入账、技能时钟、行动资产、事件、回复的既有顺序执行。</summary>
    public static bool CompleteResourceBoundary(IPlayerResourceContext player, GameDataCatalog gameData,
        AssetWallet wallet, DateTimeOffset windowStart, double stepSeconds,
        ActionMutationBatch core, ActionMutationBatch request)
        => DaoHua.Ecs.Systems.ActionExecutionRules.CompleteResourceBoundary(player, gameData, wallet, windowStart, stepSeconds, core, request);

    /// <summary>应用属性解析结果；分段由调用方直接持有，面板夹取顺序与聚合入口一致。</summary>
    public static PlayerAttributes ApplyResourceAttributes(IPlayerResourceContext player, GameDataCatalog gameData)
        => DaoHua.Ecs.Systems.ActionExecutionRules.ApplyResourceAttributes(player, gameData);

    private static DuelStagedItem[] SettleResourceItems(IPlayerResourceContext player,
        double nowUnixSeconds, double settleSeconds)
        => DaoHua.Ecs.Systems.ActionExecutionRules.SettleResourceItems(player, nowUnixSeconds, settleSeconds);

    private static bool PruneOrphanDuelReservation(IPlayerResourceContext player)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PruneOrphanDuelReservation(player);

    private static bool AdvanceIdleSkillResources(IPlayerResourceContext player, double stepSeconds)
        => DaoHua.Ecs.Systems.ActionExecutionRules.AdvanceIdleSkillResources(player, stepSeconds);

    private static bool CompleteResourceRegeneration(IPlayerResourceContext player, GameDataCatalog gameData,
        double stepSeconds, SustainedRegenBonus? searchSustainedRegen = null)
        => DaoHua.Ecs.Systems.ActionExecutionRules.CompleteResourceRegeneration(player, gameData, stepSeconds,
            searchSustainedRegen: searchSustainedRegen);

    /// <summary>超过离线收益上限后只清理过期状态与推进时钟，不推进任何行动；
    /// emitEvent 仅在本请求实际跨越封顶边界时为 true。</summary>
    public static bool ApplyOfflineCap(IPlayerResourceContext player, DateTimeOffset target, ActionMutationBatch request,
        bool emitEvent = true)
        => Systems.ActionExecutionRules.ApplyOfflineCap(player, target, request,
            Systems.ActionExecutionRules.ResolveIncomeCap(player, player.LastSimulatedAt).Limit, emitEvent);
}
