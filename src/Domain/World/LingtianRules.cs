using Domain.Common;
using Domain.GameData;

namespace Domain.World;

/// <summary>
/// 灵田单个已开垦槽位的持久化状态（属于某一宗门驻地或个人洞府节点）。
/// Level 为当前已生效等级（开垦即 Lv.1）；TargetLevel 为升级投料目标（0 = 空闲，>0 = level + 1）；
/// Stock 保留浮点精度确保 72 小时（或加速后）离散整点恢复无舍入流失。
/// </summary>
public sealed record LingtianSlotState(
    int SlotIndex,
    string ItemId,
    string ActionId,
    int Level,
    int TargetLevel,
    double ContributedAmount,
    double Stock,
    double StockUpdatedAtUnixSeconds);

/// <summary>
/// 玩家在当前有效大地图锚点下可用的合并灵田采集池投影（写入 World 分段并持久化）。
/// 同锚点下若洞府与宗门均有同一种采集物，容量合并展示，采集时优先扣除洞府存量，耗尽后再扣宗门共享存量。
/// </summary>
public sealed record PlayerLingtianPoolState(
    string ActionId,
    string ItemId,
    string? DongfuNodeId,
    double DongfuStock,
    double DongfuCapacity,
    double DongfuHourlyRecovery,
    double DongfuStockUpdatedAtUnixSeconds,
    string? ZongmenNodeId,
    double ZongmenStock,
    double ZongmenCapacity,
    double ZongmenHourlyRecovery,
    double ZongmenStockUpdatedAtUnixSeconds)
{
    /// <summary>校验投影记录合法性（用于存档恢复边界防御）。</summary>
    public bool IsValid =>
        !string.IsNullOrWhiteSpace(ActionId) && ActionId.Length <= 128
        && !string.IsNullOrWhiteSpace(ItemId) && ItemId.Length <= 128
        && double.IsFinite(DongfuStock) && DongfuStock >= 0
        && double.IsFinite(DongfuCapacity) && DongfuCapacity >= 0
        && double.IsFinite(DongfuHourlyRecovery) && DongfuHourlyRecovery >= 0
        && double.IsFinite(DongfuStockUpdatedAtUnixSeconds) && DongfuStockUpdatedAtUnixSeconds >= 0
        && double.IsFinite(ZongmenStock) && ZongmenStock >= 0
        && double.IsFinite(ZongmenCapacity) && ZongmenCapacity >= 0
        && double.IsFinite(ZongmenHourlyRecovery) && ZongmenHourlyRecovery >= 0
        && double.IsFinite(ZongmenStockUpdatedAtUnixSeconds) && ZongmenStockUpdatedAtUnixSeconds >= 0;

    /// <summary>按给定时刻离散每小时推进洞府与宗门两池恢复并返回最新可用整数量。</summary>
    public (PlayerLingtianPoolState Advanced, double DongfuFloor, double ZongmenFloor, double TotalFloor) ResolveAt(double nowUnixSeconds)
    {
        var (dStock, dUpdated) = LingtianRules.AdvancePoolStock(
            DongfuStock, DongfuStockUpdatedAtUnixSeconds, DongfuCapacity, DongfuHourlyRecovery, nowUnixSeconds);
        var (zStock, zUpdated) = LingtianRules.AdvancePoolStock(
            ZongmenStock, ZongmenStockUpdatedAtUnixSeconds, ZongmenCapacity, ZongmenHourlyRecovery, nowUnixSeconds);
        var dFloor = LingtianRules.AvailableIntegerStock(dStock);
        var zFloor = LingtianRules.AvailableIntegerStock(zStock);
        var advanced = (dStock == DongfuStock && dUpdated == DongfuStockUpdatedAtUnixSeconds
            && zStock == ZongmenStock && zUpdated == ZongmenStockUpdatedAtUnixSeconds)
            ? this
            : this with
            {
                DongfuStock = dStock,
                DongfuStockUpdatedAtUnixSeconds = dUpdated,
                ZongmenStock = zStock,
                ZongmenStockUpdatedAtUnixSeconds = zUpdated
            };
        return (advanced, dFloor, zFloor, dFloor + zFloor);
    }

    /// <summary>
    /// 按「优先消耗洞府、再消耗宗门」口径扣减指定数量（按实际可用整数量封顶）。
    /// 当满池首次扣减跌破上限时，恢复锚点重锚至当前时刻，避免旧空闲时间瞬时白补恢复。
    /// </summary>
    public (PlayerLingtianPoolState Updated, double TotalConsumed, double DongfuConsumed, double ZongmenConsumed) Consume(
        double requestedAmount, double nowUnixSeconds)
    {
        var (advanced, dFloor, zFloor, totalFloor) = ResolveAt(nowUnixSeconds);
        if (requestedAmount <= 0 || totalFloor <= 0)
            return (advanced, 0, 0, 0);

        var toConsume = Math.Min(requestedAmount, totalFloor);
        var dConsumed = Math.Min(toConsume, dFloor);
        var zConsumed = Math.Min(toConsume - dConsumed, zFloor);

        var nextDStock = advanced.DongfuStock;
        var nextDUpdated = advanced.DongfuStockUpdatedAtUnixSeconds;
        if (dConsumed > 0)
        {
            var wasFull = advanced.DongfuCapacity > 0 && advanced.DongfuStock >= advanced.DongfuCapacity - LingtianRules.StockEpsilon;
            nextDStock = Math.Max(0.0, advanced.DongfuStock - dConsumed);
            if (wasFull && nextDStock < advanced.DongfuCapacity - LingtianRules.StockEpsilon)
                nextDUpdated = nowUnixSeconds;
        }

        var nextZStock = advanced.ZongmenStock;
        var nextZUpdated = advanced.ZongmenStockUpdatedAtUnixSeconds;
        if (zConsumed > 0)
        {
            var wasFull = advanced.ZongmenCapacity > 0 && advanced.ZongmenStock >= advanced.ZongmenCapacity - LingtianRules.StockEpsilon;
            nextZStock = Math.Max(0.0, advanced.ZongmenStock - zConsumed);
            if (wasFull && nextZStock < advanced.ZongmenCapacity - LingtianRules.StockEpsilon)
                nextZUpdated = nowUnixSeconds;
        }

        var updated = advanced with
        {
            DongfuStock = nextDStock,
            DongfuStockUpdatedAtUnixSeconds = nextDUpdated,
            ZongmenStock = nextZStock,
            ZongmenStockUpdatedAtUnixSeconds = nextZUpdated
        };
        return (updated, dConsumed + zConsumed, dConsumed, zConsumed);
    }
}

/// <summary>ECS 模拟期间产出的灵田存量扣减增量（供宿主回写权威 LingtianRegistry 并做并发防超扣对账）。</summary>
public sealed record LingtianConsumptionDelta(string NodeId, string ItemId, double Quantity);

/// <summary>
/// 灵田专属建筑与槽位采集的纯领域规则：
/// - 建筑本身：仅宗门与洞府可建，目标等级 N 固定消耗 1000×N² 蕴灵石（不打折、无上限），每级 +1 槽位与 +10% 恢复速度（10 级 2× 速度即 36 小时回满）；
/// - 槽位开垦与升级：开垦（Lv.1）固定提交 10,000 对应采集物、容量 10,000 且直接满额；升级至 Lv.m（m≥2）容量 10,000×m、所需 20,000×m；
/// - 恢复机制：每 1 小时离散恢复一次，基准 72 小时回满，保留不足 1 小时的余数；
/// - 采集范围：全部非货币采集/挖掘物（自动排除灵石矿脉等 currency.* 产出）。
/// </summary>
public static class LingtianRules
{
    /// <summary>灵田建筑唯一配表 ID。</summary>
    public const string BuildingId = "building.lingtian";
    /// <summary>灵田建筑建造与升级固定消耗的蕴灵石物品 ID。</summary>
    public const string YunlingStoneItemId = "item.yunling-stone";
    /// <summary>灵田建筑 1 级基础蕴灵石消耗量（目标等级 N 为 1000 × N²）。</summary>
    public const double BuildingMaterialBase = 1_000.0;
    /// <summary>单槽开垦（Lv.1）所需对应采集物数量。</summary>
    public const double PlantCost = 10_000.0;
    /// <summary>灵田槽位每级线性容量基数（Lv.k 总容量 = 10,000 × k）。</summary>
    public const double CapacityPerSlotLevel = 10_000.0;
    /// <summary>灵田槽位升级材料相对目标容量的倍率（升至 Lv.m 需目标容量 × 2 = 20,000 × m）。</summary>
    public const double UpgradeCostMultiplierOfTargetCapacity = 2.0;
    /// <summary>基准回满时长（小时）：3 天 = 72 小时。</summary>
    public const double BaseFullRecoveryHours = 72.0;
    /// <summary>单次离散恢复间隔（秒）：1 小时 = 3600 秒。</summary>
    public const double RecoveryIntervalSeconds = 3600.0;
    /// <summary>灵田建筑每级提供的自动恢复速度加成（+10%/级；10 级 = +100% 即 2× 速度，36 小时回满）。</summary>
    public const double RecoverySpeedBonusPerBuildingLevel = 0.1;
    /// <summary>浮点贴整容差，防止 72 × (10000/72) 出现 9999.999999999998 丢 1 个整数存量。</summary>
    public const double StockEpsilon = 1e-6;

    /// <summary>计算灵田建筑升级至目标等级 <paramref name="targetLevel"/> 所需的蕴灵石数量（1000 × N²，不打折）。</summary>
    public static double RequiredYunlingStones(int targetLevel)
    {
        var n = Math.Max(1, targetLevel);
        return BuildingMaterialBase * n * n;
    }

    /// <summary>灵田槽位在等级 <paramref name="slotLevel"/> 下的总容量上限（10,000 × level）。</summary>
    public static double SlotCapacity(int slotLevel) => CapacityPerSlotLevel * Math.Max(1, slotLevel);

    /// <summary>灵田槽位升级至 <paramref name="targetLevel"/>（≥2）所需的对应采集物总量（目标容量 × 2）。</summary>
    public static double SlotUpgradeCost(int targetLevel)
    {
        var target = Math.Max(2, targetLevel);
        return SlotCapacity(target) * UpgradeCostMultiplierOfTargetCapacity;
    }

    /// <summary>给定灵田建筑有效等级下的自动恢复速度倍率（1 + 0.1 × L）。</summary>
    public static double RecoverySpeedMultiplier(int lingtianBuildingLevel)
        => 1.0 + RecoverySpeedBonusPerBuildingLevel * Math.Max(0, lingtianBuildingLevel);

    /// <summary>给定槽位等级与灵田建筑等级下的每小时恢复量。</summary>
    public static double HourlyRecovery(int slotLevel, int lingtianBuildingLevel)
        => SlotCapacity(slotLevel) / BaseFullRecoveryHours * RecoverySpeedMultiplier(lingtianBuildingLevel);

    /// <summary>从空池回满所需的总小时数（72 / (1 + 0.1 × L)；10 级恰好 36 小时）。</summary>
    public static double FullRecoveryHours(int lingtianBuildingLevel)
        => BaseFullRecoveryHours / RecoverySpeedMultiplier(lingtianBuildingLevel);

    /// <summary>向下取整换算当前可供采集扣除的整数存量（含浮点贴整容差）。</summary>
    public static double AvailableIntegerStock(double stock)
        => stock <= 0 || !double.IsFinite(stock) ? 0.0 : Math.Floor(stock + StockEpsilon);

    /// <summary>
    /// 离散每小时推进单个池子的存量恢复：
    /// - 已满池时钳制在容量上限并推进锚点至当前时刻；
    /// - 未满池时按整小时数累加每小时恢复量，不足 1 小时的余数保留在 <c>StockUpdatedAtUnixSeconds</c> 中不丢失。
    /// </summary>
    public static (double Stock, double StockUpdatedAtUnixSeconds) AdvancePoolStock(
        double stock, double stockUpdatedAtUnixSeconds, double capacity, double hourlyRecovery, double nowUnixSeconds)
    {
        if (capacity <= 0) return (0.0, nowUnixSeconds);
        var clampedStock = Math.Clamp(stock, 0.0, capacity);
        var anchor = stockUpdatedAtUnixSeconds > 0 ? stockUpdatedAtUnixSeconds : nowUnixSeconds;
        if (clampedStock >= capacity - StockEpsilon)
            return (capacity, Math.Max(anchor, nowUnixSeconds));
        if (nowUnixSeconds <= anchor || hourlyRecovery <= 0)
            return (clampedStock, anchor);

        var elapsedSeconds = nowUnixSeconds - anchor;
        var wholeHours = Math.Floor(elapsedSeconds / RecoveryIntervalSeconds);
        if (wholeHours < 1.0)
            return (clampedStock, anchor);

        var recovered = clampedStock + wholeHours * hourlyRecovery;
        if (recovered >= capacity - StockEpsilon)
            return (capacity, nowUnixSeconds);

        return (recovered, anchor + wholeHours * RecoveryIntervalSeconds);
    }

    /// <summary>推进单个灵田槽位的存量恢复，返回更新后的槽位快照、当前容量、每小时恢复量及下次整点恢复时刻。</summary>
    public static (LingtianSlotState Advanced, double Capacity, double HourlyRecovery, double NextRecoveryUnixSeconds) AdvanceSlot(
        LingtianSlotState slot, int lingtianBuildingLevel, double nowUnixSeconds)
    {
        var capacity = SlotCapacity(slot.Level);
        var hourly = HourlyRecovery(slot.Level, lingtianBuildingLevel);
        var (nextStock, nextUpdated) = AdvancePoolStock(slot.Stock, slot.StockUpdatedAtUnixSeconds, capacity, hourly, nowUnixSeconds);
        var nextRecovery = nextStock >= capacity - StockEpsilon
            ? 0.0
            : nextUpdated + RecoveryIntervalSeconds;
        var advanced = (nextStock == slot.Stock && nextUpdated == slot.StockUpdatedAtUnixSeconds)
            ? slot
            : slot with { Stock = nextStock, StockUpdatedAtUnixSeconds = nextUpdated };
        return (advanced, capacity, hourly, nextRecovery);
    }

    /// <summary>
    /// 判定给定行动是否允许种入灵田，并返回其唯一对应的非货币采集物品 ID。
    /// 自动涵盖全部采集（gathering）与挖掘（mining）非货币行动，明确排除灵石矿脉（currency.*）。
    /// </summary>
    public static bool TryResolveEligibleCrop(ActionDefinition action, out ItemId itemId)
    {
        itemId = default;
        if (action.Kind != ActionKind.Exploration || action.ExecutionKind != ActionExecutionKind.Timed)
            return false;
        if (!string.Equals(action.Technique, "gathering", StringComparison.Ordinal)
            && !string.Equals(action.Technique, "mining", StringComparison.Ordinal))
            return false;

        ItemId? matched = null;
        foreach (var yield in action.Yields)
        {
            if (yield.Period != ActionYieldPeriod.PerRepeat || yield.Kind != ActionYieldKind.Item || yield.Item is null)
                continue;
            if (matched is not null)
                return false;
            matched = yield.Item.Value;
        }
        if (matched is null) return false;
        // 货币类矿脉（如灵石矿脉 currency.spirit-stone）严禁进入灵田。
        if (matched.Value.Value.StartsWith("currency.", StringComparison.Ordinal))
            return false;

        itemId = matched.Value;
        return true;
    }

    /// <summary>从全量配表构建可种入灵田的采集物品 → 行动定义映射。</summary>
    public static IReadOnlyDictionary<string, ActionDefinition> EligibleCropsByItemId(GameDataCatalog catalog)
    {
        var map = new Dictionary<string, ActionDefinition>(StringComparer.Ordinal);
        foreach (var action in catalog.Actions.All)
        {
            if (TryResolveEligibleCrop(action, out var itemId))
                map.TryAdd(itemId.Value, action);
        }
        return map;
    }

    /// <summary>判定给定行动在大地图锚点节点上是否原生可执行（原生可执行时优先走大地图无限采，不扣灵田）。</summary>
    public static bool IsNativeAtWorldNode(ActionDefinition action, string worldNodeId)
    {
        if (string.IsNullOrWhiteSpace(worldNodeId)) return false;
        if (action.AllowedNodeIds is { Count: > 0 } allowed)
            return allowed.Contains(worldNodeId);
        if (action.ExcludedNodeIds is { Count: > 0 } excluded)
            return !excluded.Contains(worldNodeId);
        return true;
    }
}
