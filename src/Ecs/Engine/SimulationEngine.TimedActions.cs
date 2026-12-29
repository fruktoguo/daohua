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

/// <summary>同一资源窗口内的行动收益累加器；不拥有玩家或钱包。</summary>
public sealed class ActionMutationBatch
{
    internal Dictionary<AssetKey, double>? Deltas;
    internal Dictionary<(string NodeId, string ItemId), double>? LingtianConsumptions;
    internal SimulationEngine.SimulationEventTail? EventTail;
    internal double ActionCount;
    internal double RepeatCount;
    internal List<DuelStagedItem>? StagedItems;
    internal bool IdleSkillChanged;

    /// <summary>窗口内资产增量（AssetKey → 净变化量）；未产生增量时为空字典。</summary>
    public IReadOnlyDictionary<AssetKey, double> ItemDeltas => Deltas is { } deltas ? deltas : EmptyDeltas;
    /// <summary>窗口内产生的领域事件（产出原序，事件尾窗有界保留）。</summary>
    public IReadOnlyList<SimulationEvent> Events => EventTail?.View ?? [];
    /// <summary>事件尾窗折叠丢弃的旧事件数（长跨度离线补算下有界内存的代价计数）。</summary>
    public long DroppedEventCount => EventTail?.Dropped ?? 0;
    /// <summary>窗口内完成的行动次数。</summary>
    public double CompletedActions => ActionCount;
    /// <summary>窗口内完成的轮次数。</summary>
    public double CompletedRepeats => RepeatCount;

    /// <summary>上一资源窗口已经并入请求批，复用当前请求独占的工作区，不触碰已发布的数据。</summary>
    internal void ResetWindow()
    {
        Deltas?.Clear();
        LingtianConsumptions?.Clear();
        EventTail?.Reset();
        StagedItems?.Clear();
        ActionCount = RepeatCount = 0;
        IdleSkillChanged = false;
    }

    /// <summary>窗口资产按 Core 口径过滤浮点残差后排序；请求汇总保持首次入账顺序。</summary>
    public IReadOnlyList<AssetDelta> ToAssetDeltas(PlayerId playerId, bool sortByItem = true)
    {
        if (Deltas is null || Deltas.Count == 0) return [];
        // 两种过滤口径：排序路径（窗口/提交汇总）过滤 ±1e-12 内的浮点残差；
        // 请求汇总路径保留全部非零增量，保证账本与协议侧逐位一致。
        static bool Keep(double value, bool sorted) => sorted ? Math.Abs(value) > 1e-12 : value != 0;
        var count = 0;
        foreach (var (_, value) in Deltas)
            if (Keep(value, sortByItem)) count++;
        if (count == 0) return [];
        var rows = new AssetDelta[count];
        var index = 0;
        foreach (var (asset, value) in Deltas)
            if (Keep(value, sortByItem)) rows[index++] = new(playerId, asset, value, "simulation");
        if (sortByItem && count > 1) Array.Sort(rows, static (a, b) =>
        {
            var order = string.CompareOrdinal(a.Asset.ItemId.Value, b.Asset.ItemId.Value);
            return order != 0 ? order : string.CompareOrdinal(a.Asset.Variant, b.Asset.Variant);
        });
        return rows;
    }

    /// <summary>记录队列事件；时间与实例准入顺序由状态所有者确定。</summary>
    public void AddEvent(SimulationEvent entry) => (EventTail ??= new()).Add(entry);

    internal void AddAsset(AssetDelta delta)
    {
        Deltas ??= new();
        Deltas[delta.Asset] = Deltas.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
    }

    internal void AddLingtianConsumption(string nodeId, string itemId, double quantity)
    {
        if (string.IsNullOrWhiteSpace(nodeId) || string.IsNullOrWhiteSpace(itemId) || quantity <= 0 || !double.IsFinite(quantity))
            return;
        LingtianConsumptions ??= new();
        var key = (nodeId, itemId);
        LingtianConsumptions[key] = LingtianConsumptions.GetValueOrDefault(key) + quantity;
    }

    internal void MergeLingtianConsumptions(ActionMutationBatch other)
    {
        if (other.LingtianConsumptions is not { Count: > 0 } otherMap) return;
        LingtianConsumptions ??= new();
        foreach (var (key, qty) in otherMap)
            LingtianConsumptions[key] = LingtianConsumptions.GetValueOrDefault(key) + qty;
    }

    public IReadOnlyList<LingtianConsumptionDelta>? ToLingtianConsumptions()
    {
        if (LingtianConsumptions is not { Count: > 0 } map) return null;
        var count = 0;
        foreach (var (_, quantity) in map)
            if (quantity > 1e-12) count++;
        if (count == 0) return [];
        var rows = new LingtianConsumptionDelta[count];
        var index = 0;
        foreach (var (key, quantity) in map)
            if (quantity > 1e-12) rows[index++] = new(key.NodeId, key.ItemId, quantity);
        return rows;
    }

    internal void MergeEvents(ActionMutationBatch other)
    {
        if (other.EventTail is not { } tail) return;
        EventTail ??= new();
        EventTail.Fold(tail.Dropped);
        var events = tail.View;
        for (var i = 0; i < events.Count; i++) EventTail.Add(events[i]);
    }

    private static readonly IReadOnlyDictionary<AssetKey, double> EmptyDeltas = ReadOnlyDictionary<AssetKey, double>.Empty;
}

public static partial class SimulationEngine
{
    /// <summary>受阻队首先复核准入（含濒死复苏），仍受阻才出队或轮转；false 表示保持停泊。</summary>
    public static bool AdvanceBlockedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ActionMutationBatch mutations)
        => DaoHua.Ecs.Systems.ActionAdmissionSystem.RecheckBlocked(player, action, definition,
            gameData, assets, at, mutations.Deltas, ref mutations.EventTail);

    /// <summary>按窗口工作钱包与尚未提交的材料增量检查地点和库存，再建账并激活队首。</summary>
    public static bool TryStartAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ActionMutationBatch mutations)
        => DaoHua.Ecs.Systems.ActionAdmissionSystem.TryStart(player, action, definition,
            gameData, assets, at, mutations.Deltas, ref mutations.EventTail);

    private static bool TryStartActionCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events)
        => DaoHua.Ecs.Systems.ActionAdmissionSystem.TryStart(player, action, definition, gameData, assets, at, deltas, ref events);


    /// <summary>计时行动的建筑与技艺加速修正本轮时长；持续用品按本轮实际经过时长扣减。</summary>
    public static double TimedActionDuration(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        IReadOnlyDictionary<AssetKey, double>? deltas)
        => DaoHua.Ecs.Systems.ActionExecutionRules.TimedActionDuration(player, action, definition, gameData, assets, deltas);

    /// <summary>本轮开始前补充持续用品并解析收益倍率；调用方已完成地点和材料准入。</summary>
    public static double PrepareTimedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ActionMutationBatch mutations)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PrepareTimedAction(player, action, definition, gameData, assets, at, mutations);

    private static double PrepareTimedActionCore(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, bool isActionStart, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ref Dictionary<AssetKey, double>? deltas, ref SimulationEventTail? events)
        => DaoHua.Ecs.Systems.ActionExecutionRules.PrepareTimedActionCore(player, action, definition, isActionStart, gameData, assets, at, ref deltas, ref events);

    /// <summary>推进已由时钟裁剪的本轮片段，按整秒量化序列写入进度与连续收益。</summary>
    public static void AdvanceTimedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, double multiplier, GameDataCatalog? gameData,
        double stepSeconds, DateTimeOffset at)
        => DaoHua.Ecs.Systems.ActionExecutionRules.AdvanceTimedAction(player, action, definition, multiplier, gameData, stepSeconds, at);

    /// <summary>单轮完成结算：按物品、材料、消耗品、统计与队列变更的固定顺序执行。</summary>
    public static void CompleteTimedAction(IPlayerResourceContext player, IPlayerActionState action,
        ActionDefinition definition, double multiplier, GameDataCatalog? gameData, AssetWallet? assets,
        DateTimeOffset at, ActionMutationBatch mutations)
        => DaoHua.Ecs.Systems.ActionExecutionRules.CompleteTimedAction(player, action, definition, multiplier, gameData, assets, at, mutations);
}
