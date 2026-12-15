using System.Data;
using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.World;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Npgsql;

namespace Server.Clean;

/// <summary>灵田槽位写事务结局类别。</summary>
public enum LingtianWriteStatus : byte
{
    Applied,
    SlotOccupied,
    DuplicateItem,
    SlotNotFound,
    NothingToContribute,
    DebitDenied
}

/// <summary>单次灵田写事务的结果。</summary>
public sealed record LingtianWriteOutcome(
    LingtianWriteStatus Status,
    LingtianSlotState? State = null,
    double AppliedAmount = 0,
    bool LeveledUp = false,
    EconomyTransactionResult? Economy = null);

/// <summary>灵田命令结局（供宿主映射回执与错误码）。</summary>
public sealed record LingtianMutationResult(
    bool Success,
    string? ErrorCode = null,
    string? Message = null,
    double AppliedAmount = 0,
    bool LeveledUp = false,
    EconomyTransactionResult? Economy = null)
{
    public static LingtianMutationResult Fail(string code, string message) => new(false, code, message);
    public static LingtianMutationResult Ok(double appliedAmount = 0, bool leveledUp = false, EconomyTransactionResult? economy = null)
        => new(true, AppliedAmount: appliedAmount, LeveledUp: leveledUp, Economy: economy);
}

/// <summary>灵田结构性写事务（开垦/升级投料）与资产、回执同事务提交上下文。</summary>
public sealed record LingtianContributionTransaction(
    Guid PlayerId,
    Guid RequestId,
    string IdempotencyKey,
    string TransactionType,
    DateTimeOffset OccurredAt,
    IReadOnlyList<CommandReceipt>? Receipts = null)
{
    public Guid? RequiredRuntimeOwner { get; init; }
}

/// <summary>
/// 灵田槽位 PostgreSQL 仓储：game.lingtian_slots 按 (node_id, slot_index) 主键与 (node_id, item_id) 唯一约束落库。
/// 开垦与升级投料与玩家背包扣减及命令回执在单一 Serializable 事务内提交；
/// 高频采集存量扣减由内存权威注册表串行扣除并按周期批量刷盘，严禁每次采集写库。
/// </summary>
public sealed class PostgresLingtianRepository(NpgsqlDataSource dataSource)
{
    /// <summary>启动装载全量灵田槽位。</summary>
    public async ValueTask<IReadOnlyList<(string NodeId, LingtianSlotState State)>> LoadAllAsync(CancellationToken ct)
    {
        var result = new List<(string, LingtianSlotState)>();
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = new NpgsqlCommand("""
            SELECT node_id, slot_index, item_id, action_id, level, target_level, contributed_amount, stock, stock_updated_at
            FROM game.lingtian_slots
            ORDER BY node_id, slot_index
            """, connection);
        await using var reader = await command.ExecuteReaderAsync(ct);
        while (await reader.ReadAsync(ct))
        {
            result.Add((
                reader.GetString(0),
                new LingtianSlotState(
                    reader.GetInt32(1),
                    reader.GetString(2),
                    reader.GetString(3),
                    reader.GetInt32(4),
                    reader.GetInt32(5),
                    reader.GetDouble(6),
                    reader.GetDouble(7),
                    reader.GetFieldValue<DateTimeOffset>(8).ToUnixTimeMilliseconds() / 1000d)));
        }
        return result;
    }

    /// <summary>开垦单个灵田槽位：扣减 10,000 对应采集物，插入 Lv.1 满存量槽位（stock = 10,000），与回执同事务提交。</summary>
    public async ValueTask<LingtianWriteOutcome> PlantOnceAsync(
        string nodeId,
        int slotIndex,
        string itemId,
        string actionId,
        LingtianContributionTransaction context,
        CancellationToken ct,
        bool confirmAfterUnknown,
        Guid transactionId,
        Action? onUnknownConfirmedUncommitted = null)
    {
        try
        {
            await using var connection = await dataSource.OpenConnectionAsync(ct);
            await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var existing = await PostgresEconomyRepository.TryLoadCommittedAsync(
                connection, transaction, context.IdempotencyKey, ct, lockRow: true);
            if (existing is not null)
            {
                var replayReq = CreateRequest(nodeId, slotIndex, itemId, LingtianRules.PlantCost, context, existing.TransactionId);
                var replay = PostgresEconomyRepository.ValidateReplay(replayReq, existing);
                var live = await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: false, ct);
                return new LingtianWriteOutcome(LingtianWriteStatus.Applied, live, LingtianRules.PlantCost, false, replay);
            }

            await PostgresEconomyRepository.CheckRuntimeOwnerAsync(connection, transaction, context.PlayerId, context.RequiredRuntimeOwner, ct);
            if (confirmAfterUnknown)
            {
                existing = await PostgresEconomyRepository.TryLoadCommittedAsync(
                    connection, transaction, context.IdempotencyKey, ct, lockRow: true);
                if (existing is not null)
                {
                    var replayReq = CreateRequest(nodeId, slotIndex, itemId, LingtianRules.PlantCost, context, existing.TransactionId);
                    var replay = PostgresEconomyRepository.ValidateReplay(replayReq, existing);
                    var live = await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: false, ct);
                    return new LingtianWriteOutcome(LingtianWriteStatus.Applied, live, LingtianRules.PlantCost, false, replay);
                }
                onUnknownConfirmedUncommitted?.Invoke();
                transactionId = Guid.NewGuid();
            }

            if (await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: true, ct) is not null)
                return new LingtianWriteOutcome(LingtianWriteStatus.SlotOccupied);

            await using (var dupCmd = new NpgsqlCommand(
                "SELECT 1 FROM game.lingtian_slots WHERE node_id = $1 AND item_id = $2 FOR UPDATE", connection, transaction))
            {
                dupCmd.Parameters.Add(new NpgsqlParameter { Value = nodeId });
                dupCmd.Parameters.Add(new NpgsqlParameter { Value = itemId });
                if (await dupCmd.ExecuteScalarAsync(ct) is not null)
                    return new LingtianWriteOutcome(LingtianWriteStatus.DuplicateItem);
            }

            var request = CreateRequest(nodeId, slotIndex, itemId, LingtianRules.PlantCost, context, transactionId);
            var economy = await PostgresEconomyRepository.CommitCoreAsync(connection, transaction, request, ct);
            if (economy.AlreadyCommitted)
            {
                var live = await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: false, ct);
                return new LingtianWriteOutcome(LingtianWriteStatus.Applied, live, LingtianRules.PlantCost, false, economy);
            }

            var initialCapacity = LingtianRules.SlotCapacity(1);
            await using (var insertCmd = new NpgsqlCommand("""
                INSERT INTO game.lingtian_slots(
                    node_id, slot_index, item_id, action_id, level, target_level,
                    contributed_amount, stock, stock_updated_at, updated_at)
                VALUES($1, $2, $3, $4, 1, 0, 0, $5, $6, $6)
                """, connection, transaction))
            {
                insertCmd.Parameters.Add(new NpgsqlParameter { Value = nodeId });
                insertCmd.Parameters.Add(new NpgsqlParameter { Value = slotIndex });
                insertCmd.Parameters.Add(new NpgsqlParameter { Value = itemId });
                insertCmd.Parameters.Add(new NpgsqlParameter { Value = actionId });
                insertCmd.Parameters.Add(new NpgsqlParameter { Value = initialCapacity });
                insertCmd.Parameters.Add(new NpgsqlParameter { Value = context.OccurredAt });
                await insertCmd.ExecuteNonQueryAsync(ct);
            }

            await PostgresEconomyRepository.CommitTransactionAsync(transaction, transactionId, ct);
            var created = new LingtianSlotState(
                slotIndex, itemId, actionId, 1, 0, 0, initialCapacity,
                context.OccurredAt.ToUnixTimeMilliseconds() / 1000d);
            return new LingtianWriteOutcome(LingtianWriteStatus.Applied, created, LingtianRules.PlantCost, false, economy);
        }
        catch (EconomyInsufficientBalanceException)
        {
            return new LingtianWriteOutcome(LingtianWriteStatus.DebitDenied);
        }
        catch (PostgresException ex) when (ex.SqlState == "23505")
        {
            return ex.ConstraintName?.Contains("item_id", StringComparison.OrdinalIgnoreCase) == true
                ? new LingtianWriteOutcome(LingtianWriteStatus.DuplicateItem)
                : new LingtianWriteOutcome(LingtianWriteStatus.SlotOccupied);
        }
    }

    /// <summary>
    /// 灵田槽位升级投料：支持分批投料（宗门全员可参与），按活行剩余需求封顶；
    /// 投满目标等级所需（目标容量 × 2 = 20,000 × targetLevel）时瞬间升阶，存量平滑推进不丢失。
    /// </summary>
    public async ValueTask<LingtianWriteOutcome> ContributeUpgradeOnceAsync(
        string nodeId,
        int slotIndex,
        double requestedAmount,
        int lingtianBuildingLevel,
        LingtianSlotState? liveMemoryStockHint,
        LingtianContributionTransaction context,
        CancellationToken ct,
        bool confirmAfterUnknown,
        Guid transactionId,
        Action? onUnknownConfirmedUncommitted = null)
    {
        try
        {
            await using var connection = await dataSource.OpenConnectionAsync(ct);
            await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var existing = await PostgresEconomyRepository.TryLoadCommittedAsync(
                connection, transaction, context.IdempotencyKey, ct, lockRow: true);
            if (existing is not null)
            {
                var applied = ReadAppliedAmount(existing.ResultPayload);
                var live = await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: false, ct);
                var replayReq = CreateRequest(nodeId, slotIndex, live?.ItemId ?? string.Empty, applied, context, existing.TransactionId);
                var replay = PostgresEconomyRepository.ValidateReplay(replayReq, existing);
                return new LingtianWriteOutcome(LingtianWriteStatus.Applied, live, applied, false, replay);
            }

            await PostgresEconomyRepository.CheckRuntimeOwnerAsync(connection, transaction, context.PlayerId, context.RequiredRuntimeOwner, ct);
            var row = await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: true, ct);
            if (confirmAfterUnknown)
            {
                existing = await PostgresEconomyRepository.TryLoadCommittedAsync(
                    connection, transaction, context.IdempotencyKey, ct, lockRow: true);
                if (existing is not null)
                {
                    var applied = ReadAppliedAmount(existing.ResultPayload);
                    var replayReq = CreateRequest(nodeId, slotIndex, row?.ItemId ?? string.Empty, applied, context, existing.TransactionId);
                    var replay = PostgresEconomyRepository.ValidateReplay(replayReq, existing);
                    return new LingtianWriteOutcome(LingtianWriteStatus.Applied, row, applied, false, replay);
                }
                onUnknownConfirmedUncommitted?.Invoke();
                transactionId = Guid.NewGuid();
            }

            if (row is null)
                return new LingtianWriteOutcome(LingtianWriteStatus.SlotNotFound);

            // 若内存中有更近期的扣池快照，先同步到本次更新行中，避免回写旧存量。
            if (liveMemoryStockHint is not null
                && string.Equals(liveMemoryStockHint.ItemId, row.ItemId, StringComparison.Ordinal))
            {
                row = row with
                {
                    Stock = Math.Min(liveMemoryStockHint.Stock, LingtianRules.SlotCapacity(row.Level)),
                    StockUpdatedAtUnixSeconds = Math.Max(row.StockUpdatedAtUnixSeconds, liveMemoryStockHint.StockUpdatedAtUnixSeconds)
                };
            }

            var nowUnixSeconds = context.OccurredAt.ToUnixTimeMilliseconds() / 1000d;
            var (advanced, _, _, _) = LingtianRules.AdvanceSlot(row, lingtianBuildingLevel, nowUnixSeconds);
            var targetLevel = advanced.TargetLevel > advanced.Level ? advanced.TargetLevel : advanced.Level + 1;
            var requiredTotal = LingtianRules.SlotUpgradeCost(targetLevel);
            var remaining = Math.Max(0.0, requiredTotal - advanced.ContributedAmount);
            var accepted = Math.Floor(Math.Min(remaining, Math.Floor(requestedAmount)));
            if (accepted <= 0)
                return new LingtianWriteOutcome(LingtianWriteStatus.NothingToContribute, advanced);

            var request = CreateRequest(nodeId, slotIndex, advanced.ItemId, accepted, context, transactionId);
            var economy = await PostgresEconomyRepository.CommitCoreAsync(connection, transaction, request, ct);
            if (economy.AlreadyCommitted)
            {
                var live = await SelectSlotAsync(connection, transaction, nodeId, slotIndex, lockRow: false, ct);
                return new LingtianWriteOutcome(LingtianWriteStatus.Applied, live, ReadAppliedAmount(economy.ResultPayload), false, economy);
            }

            var nextContributed = advanced.ContributedAmount + accepted;
            var leveledUp = nextContributed >= requiredTotal - LingtianRules.StockEpsilon;
            var nextLevel = leveledUp ? targetLevel : advanced.Level;
            var nextTargetLevel = leveledUp ? 0 : targetLevel;
            var persistedContributed = leveledUp ? 0.0 : nextContributed;
            var nextStock = advanced.Stock;
            var nextStockUpdatedAt = advanced.StockUpdatedAtUnixSeconds;
            if (leveledUp)
            {
                // 升级前已满额时，扩容后将恢复锚点重锚至当前时刻，让新扩容空间按每小时节奏自然回满。
                var oldCapacity = LingtianRules.SlotCapacity(advanced.Level);
                if (nextStock >= oldCapacity - LingtianRules.StockEpsilon)
                    nextStockUpdatedAt = nowUnixSeconds;
            }

            await using (var updateCmd = new NpgsqlCommand("""
                UPDATE game.lingtian_slots
                SET level = $3,
                    target_level = $4,
                    contributed_amount = $5,
                    stock = $6,
                    stock_updated_at = $7,
                    updated_at = $8
                WHERE node_id = $1 AND slot_index = $2
                """, connection, transaction))
            {
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = nodeId });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = slotIndex });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = nextLevel });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = nextTargetLevel });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = persistedContributed });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = nextStock });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = DateTimeOffset.FromUnixTimeMilliseconds((long)Math.Round(nextStockUpdatedAt * 1000d)) });
                updateCmd.Parameters.Add(new NpgsqlParameter { Value = context.OccurredAt });
                await updateCmd.ExecuteNonQueryAsync(ct);
            }

            await PostgresEconomyRepository.CommitTransactionAsync(transaction, transactionId, ct);
            var updated = advanced with
            {
                Level = nextLevel,
                TargetLevel = nextTargetLevel,
                ContributedAmount = persistedContributed,
                Stock = nextStock,
                StockUpdatedAtUnixSeconds = nextStockUpdatedAt
            };
            return new LingtianWriteOutcome(LingtianWriteStatus.Applied, updated, accepted, leveledUp, economy);
        }
        catch (EconomyInsufficientBalanceException)
        {
            return new LingtianWriteOutcome(LingtianWriteStatus.DebitDenied);
        }
    }

    /// <summary>铲除单个灵田槽位（不退材料）。</summary>
    public async ValueTask<bool> DeleteSlotAsync(string nodeId, int slotIndex, CancellationToken ct)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var command = new NpgsqlCommand(
            "DELETE FROM game.lingtian_slots WHERE node_id = $1 AND slot_index = $2", connection);
        command.Parameters.Add(new NpgsqlParameter { Value = nodeId });
        command.Parameters.Add(new NpgsqlParameter { Value = slotIndex });
        return await command.ExecuteNonQueryAsync(ct) > 0;
    }

    /// <summary>批量落盘脏槽位存量与恢复锚点（由周期刷盘和停机刷盘调用）。</summary>
    public async ValueTask FlushStocksAsync(IReadOnlyList<(string NodeId, LingtianSlotState State)> dirty, CancellationToken ct)
    {
        if (dirty.Count == 0) return;
        await using var connection = await dataSource.OpenConnectionAsync(ct);
        await using var transaction = await connection.BeginTransactionAsync(ct);
        var now = DateTimeOffset.UtcNow;
        foreach (var (nodeId, state) in dirty)
        {
            await using var command = new NpgsqlCommand("""
                UPDATE game.lingtian_slots
                SET stock = $3,
                    stock_updated_at = $4,
                    updated_at = $5
                WHERE node_id = $1 AND slot_index = $2 AND item_id = $6
                """, connection, transaction);
            command.Parameters.Add(new NpgsqlParameter { Value = nodeId });
            command.Parameters.Add(new NpgsqlParameter { Value = state.SlotIndex });
            command.Parameters.Add(new NpgsqlParameter { Value = state.Stock });
            command.Parameters.Add(new NpgsqlParameter { Value = DateTimeOffset.FromUnixTimeMilliseconds((long)Math.Round(state.StockUpdatedAtUnixSeconds * 1000d)) });
            command.Parameters.Add(new NpgsqlParameter { Value = now });
            command.Parameters.Add(new NpgsqlParameter { Value = state.ItemId });
            await command.ExecuteNonQueryAsync(ct);
        }
        await transaction.CommitAsync(ct);
    }

    private static async ValueTask<LingtianSlotState?> SelectSlotAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, string nodeId, int slotIndex, bool lockRow, CancellationToken ct)
    {
        await using var command = new NpgsqlCommand($"""
            SELECT item_id, action_id, level, target_level, contributed_amount, stock, stock_updated_at
            FROM game.lingtian_slots
            WHERE node_id = $1 AND slot_index = $2{(lockRow ? " FOR UPDATE" : "")}
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = nodeId });
        command.Parameters.Add(new NpgsqlParameter { Value = slotIndex });
        await using var reader = await command.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) return null;
        return new LingtianSlotState(
            slotIndex,
            reader.GetString(0),
            reader.GetString(1),
            reader.GetInt32(2),
            reader.GetInt32(3),
            reader.GetDouble(4),
            reader.GetDouble(5),
            reader.GetFieldValue<DateTimeOffset>(6).ToUnixTimeMilliseconds() / 1000d);
    }

    private static EconomyTransactionRequest CreateRequest(
        string nodeId, int slotIndex, string itemId, double appliedAmount,
        LingtianContributionTransaction context, Guid? transactionId = null)
        => new(
            transactionId ?? context.RequestId,
            context.IdempotencyKey,
            context.TransactionType,
            context.PlayerId,
            string.IsNullOrEmpty(itemId) || appliedAmount <= 0
                ? []
                : [new AssetDelta(context.PlayerId, itemId, string.Empty, -appliedAmount)],
            context.OccurredAt,
            JsonSerializer.SerializeToUtf8Bytes(new { nodeId, slotIndex, itemId, applied = appliedAmount }),
            Receipts: context.Receipts);

    private static double ReadAppliedAmount(ReadOnlyMemory<byte> payload)
    {
        using var doc = JsonDocument.Parse(payload);
        return doc.RootElement.TryGetProperty("applied", out var el) && el.TryGetDouble(out var v) ? v : 0;
    }
}

/// <summary>
/// 灵田槽位与共享存量池权威注册表（进程内热缓存 + PostgreSQL 持久化）：
/// - 结构性变更（开垦/升级投料/铲除）直接走数据库 Serializable 事务后采纳回内存；
/// - 高频采集存量扣减在内存锁内微秒级完成并标记脏集合，按周期与停机异步批量刷盘，兼顾多成员并发防超扣与 2c4g/40g 零每拍写库要求。
/// </summary>
public sealed class LingtianRegistry(
    PostgresLingtianRepository repository,
    GameDataCatalog gameData,
    ILogger<LingtianRegistry> logger,
    Social.IParticipationAssetBoundary? participationAssets = null)
{
    private readonly SemaphoreSlim _gate = new(1, 1);
    private readonly object _stockLock = new();
    private readonly Dictionary<string, List<LingtianSlotState>> _nodes = new(StringComparer.Ordinal);
    private readonly HashSet<(string NodeId, int SlotIndex)> _dirty = [];
    private volatile bool _loaded;

    private async ValueTask EnsureLoadedAsync(CancellationToken ct)
    {
        if (_loaded) return;
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_loaded) return;
            var all = await repository.LoadAllAsync(ct).ConfigureAwait(false);
            lock (_stockLock)
            {
                foreach (var (nodeId, state) in all)
                {
                    if (!_nodes.TryGetValue(nodeId, out var list)) _nodes[nodeId] = list = [];
                    list.Add(state);
                }
            }
            _loaded = true;
        }
        finally { _gate.Release(); }
    }

    /// <summary>获取指定驻地节点的全部已开垦灵田槽位（按当前时刻推进每小时离散恢复，只读不落库）。</summary>
    public async ValueTask<IReadOnlyList<LingtianSlotState>> SlotsForAsync(
        string nodeId, int lingtianBuildingLevel, DateTimeOffset now, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(nodeId)) return [];
        await EnsureLoadedAsync(ct).ConfigureAwait(false);
        var nowUnix = now.ToUnixTimeMilliseconds() / 1000d;
        lock (_stockLock)
        {
            if (!_nodes.TryGetValue(nodeId, out var list) || list.Count == 0) return [];
            var result = new LingtianSlotState[list.Count];
            for (var i = 0; i < list.Count; i++)
            {
                var (advanced, _, _, _) = LingtianRules.AdvanceSlot(list[i], lingtianBuildingLevel, nowUnix);
                result[i] = advanced;
            }
            return result;
        }
    }

    /// <summary>
    /// 按同锚点规则构建当前玩家可用的灵田合并池列表（洞府 + 宗门同种采集物合并，保留各自存量、上限与每小时恢复速率）。
    /// </summary>
    public async ValueTask<IReadOnlyList<PlayerLingtianPoolState>> BuildMergedPoolsAsync(
        string? dongfuNodeId, int dongfuLingtianLevel,
        string? zongmenNodeId, int zongmenLingtianLevel,
        DateTimeOffset now, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(dongfuNodeId) && string.IsNullOrWhiteSpace(zongmenNodeId))
            return [];
        await EnsureLoadedAsync(ct).ConfigureAwait(false);
        var nowUnix = now.ToUnixTimeMilliseconds() / 1000d;
        var byAction = new Dictionary<string, PlayerLingtianPoolState>(StringComparer.Ordinal);
        lock (_stockLock)
        {
            if (!string.IsNullOrWhiteSpace(dongfuNodeId) && dongfuLingtianLevel > 0
                && _nodes.TryGetValue(dongfuNodeId, out var dongfuSlots))
            {
                foreach (var raw in dongfuSlots)
                {
                    if (raw.SlotIndex >= dongfuLingtianLevel) continue;
                    var (slot, cap, hourly, _) = LingtianRules.AdvanceSlot(raw, dongfuLingtianLevel, nowUnix);
                    byAction[slot.ActionId] = new PlayerLingtianPoolState(
                        slot.ActionId, slot.ItemId,
                        dongfuNodeId, slot.Stock, cap, hourly, slot.StockUpdatedAtUnixSeconds,
                        null, 0, 0, 0, 0);
                }
            }
            if (!string.IsNullOrWhiteSpace(zongmenNodeId) && zongmenLingtianLevel > 0
                && _nodes.TryGetValue(zongmenNodeId, out var zongmenSlots))
            {
                foreach (var raw in zongmenSlots)
                {
                    if (raw.SlotIndex >= zongmenLingtianLevel) continue;
                    var (slot, cap, hourly, _) = LingtianRules.AdvanceSlot(raw, zongmenLingtianLevel, nowUnix);
                    if (byAction.TryGetValue(slot.ActionId, out var existing))
                    {
                        byAction[slot.ActionId] = existing with
                        {
                            ZongmenNodeId = zongmenNodeId,
                            ZongmenStock = slot.Stock,
                            ZongmenCapacity = cap,
                            ZongmenHourlyRecovery = hourly,
                            ZongmenStockUpdatedAtUnixSeconds = slot.StockUpdatedAtUnixSeconds
                        };
                    }
                    else
                    {
                        byAction[slot.ActionId] = new PlayerLingtianPoolState(
                            slot.ActionId, slot.ItemId,
                            null, 0, 0, 0, 0,
                            zongmenNodeId, slot.Stock, cap, hourly, slot.StockUpdatedAtUnixSeconds);
                    }
                }
            }
        }
        return byAction.Values.OrderBy(p => p.ActionId, StringComparer.Ordinal).ToArray();
    }

    /// <summary>
    /// 权威内存扣减灵田存量（多宗门成员并发串行防超扣）；返回实际扣减量与缺口（缺口 &gt; 0 时宿主须扣回当次未提交物品增量）。
    /// </summary>
    public async ValueTask<(double Consumed, double Shortfall)> TryConsumeAsync(
        string nodeId, string itemId, double quantity, int lingtianBuildingLevel, DateTimeOffset now, CancellationToken ct)
    {
        if (quantity <= 0 || !double.IsFinite(quantity)) return (0, 0);
        await EnsureLoadedAsync(ct).ConfigureAwait(false);
        var nowUnix = now.ToUnixTimeMilliseconds() / 1000d;
        lock (_stockLock)
        {
            if (!_nodes.TryGetValue(nodeId, out var list))
                return (0, quantity);
            var index = list.FindIndex(s => string.Equals(s.ItemId, itemId, StringComparison.Ordinal));
            if (index < 0) return (0, quantity);

            var current = list[index];
            var (advanced, capacity, _, _) = LingtianRules.AdvanceSlot(current, lingtianBuildingLevel, nowUnix);
            var available = LingtianRules.AvailableIntegerStock(advanced.Stock);
            var consumed = Math.Min(quantity, available);
            var shortfall = Math.Max(0.0, quantity - consumed);
            if (consumed > 0)
            {
                var wasFull = advanced.Stock >= capacity - LingtianRules.StockEpsilon;
                var nextStock = Math.Max(0.0, advanced.Stock - consumed);
                var nextUpdated = wasFull && nextStock < capacity - LingtianRules.StockEpsilon
                    ? nowUnix
                    : advanced.StockUpdatedAtUnixSeconds;
                list[index] = advanced with { Stock = nextStock, StockUpdatedAtUnixSeconds = nextUpdated };
                _dirty.Add((nodeId, current.SlotIndex));
            }
            return (consumed, shortfall);
        }
    }

    /// <summary>开垦指定槽位并种下对应非货币采集物（提交 10,000 个对应物品，开垦即 Lv.1 满存量 10,000）。</summary>
    public async ValueTask<LingtianMutationResult> PlantAsync(
        string nodeId,
        int slotIndex,
        string itemId,
        int lingtianBuildingLevel,
        LingtianContributionTransaction context,
        CancellationToken ct)
    {
        await EnsureLoadedAsync(ct).ConfigureAwait(false);
        if (slotIndex < 0 || slotIndex >= lingtianBuildingLevel)
            return LingtianMutationResult.Fail("SLOT_LOCKED", "灵田等级不足，该槽位尚未解锁。");
        var eligible = LingtianRules.EligibleCropsByItemId(gameData);
        if (!eligible.TryGetValue(itemId, out var actionDef))
            return LingtianMutationResult.Fail("INVALID_CROP", "该物品不可种入灵田（仅支持非货币类采集/挖掘物）。");

        var assetKeys = new[] { new Social.ParticipationAssetKey(context.PlayerId, itemId, string.Empty) };
        using var participationScope = participationAssets is not null
            ? await participationAssets.AcquireAsync(assetKeys, ct).ConfigureAwait(false)
            : null;
        var stripes = PlayerCommitGates.StripesFor([context.PlayerId]);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct).ConfigureAwait(false);
        try
        {
            EconomyCommitOutcomeUnknownException? unknown = null;
            var txId = context.RequestId != Guid.Empty ? context.RequestId : Guid.NewGuid();
            for (var attempt = 0; ; attempt++)
            {
                try
                {
                    using var confirmation = unknown is null ? null : new CancellationTokenSource(TimeSpan.FromSeconds(10));
                    LingtianWriteOutcome outcome;
                    await _gate.WaitAsync(unknown is null ? ct : CancellationToken.None).ConfigureAwait(false);
                    try
                    {
                        outcome = await repository.PlantOnceAsync(
                            nodeId, slotIndex, itemId, actionDef.Id.Value, context,
                            confirmation?.Token ?? CancellationToken.None,
                            confirmAfterUnknown: unknown is not null,
                            transactionId: txId,
                            onUnknownConfirmedUncommitted: () => { unknown = null; txId = Guid.NewGuid(); }).ConfigureAwait(false);
                        if (outcome.State is { } live) AdoptSlot(nodeId, live);
                    }
                    finally { _gate.Release(); }

                    return outcome.Status switch
                    {
                        LingtianWriteStatus.Applied => LingtianMutationResult.Ok(outcome.AppliedAmount, false, outcome.Economy),
                        LingtianWriteStatus.SlotOccupied => LingtianMutationResult.Fail("SLOT_OCCUPIED", "该灵田槽位已种植作物。"),
                        LingtianWriteStatus.DuplicateItem => LingtianMutationResult.Fail("DUPLICATE_CROP", "此驻地已种植同一种采集物，每类仅限一槽。"),
                        LingtianWriteStatus.DebitDenied => LingtianMutationResult.Fail("INSUFFICIENT_MATERIALS", "背包对应物品不足，开垦灵田需提交 10,000 个对应物品。"),
                        _ => LingtianMutationResult.Fail("PLANT_FAILED", "灵田开垦失败。")
                    };
                }
                catch (PostgresException ex) when (ex.SqlState is "40001" or "40P01" && attempt < 5 && !ct.IsCancellationRequested)
                {
                    await Task.Delay(TimeSpan.FromMilliseconds(25 * (attempt + 1)), unknown is null ? ct : CancellationToken.None).ConfigureAwait(false);
                }
                catch (EconomyCommitOutcomeUnknownException ex) when (unknown is null) { unknown = ex; }
                catch (Exception ex) when (unknown is not null) { unknown.Data["ConfirmationError"] = ex; throw unknown; }
            }
        }
        finally { PlayerCommitGates.ReleaseAll(stripes); }
    }

    /// <summary>向已种灵田槽位投料升级（目标容量 = 10,000 × m，所需总量 = 20,000 × m，支持分批投料，满料即升）。</summary>
    public async ValueTask<LingtianMutationResult> ContributeUpgradeAsync(
        string nodeId,
        int slotIndex,
        double requestedAmount,
        int lingtianBuildingLevel,
        LingtianContributionTransaction context,
        CancellationToken ct)
    {
        await EnsureLoadedAsync(ct).ConfigureAwait(false);
        if (!double.IsFinite(requestedAmount) || Math.Floor(requestedAmount) <= 0)
            return LingtianMutationResult.Fail("INVALID_MATERIALS", "提交数量必须为正整数。");

        LingtianSlotState? cachedSlot = null;
        lock (_stockLock)
        {
            if (_nodes.TryGetValue(nodeId, out var list))
                cachedSlot = list.FirstOrDefault(s => s.SlotIndex == slotIndex);
        }
        if (cachedSlot is null)
            return LingtianMutationResult.Fail("SLOT_NOT_FOUND", "该灵田槽位尚未开垦。");

        var assetKeys = new[] { new Social.ParticipationAssetKey(context.PlayerId, cachedSlot.ItemId, string.Empty) };
        using var participationScope = participationAssets is not null
            ? await participationAssets.AcquireAsync(assetKeys, ct).ConfigureAwait(false)
            : null;
        var stripes = PlayerCommitGates.StripesFor([context.PlayerId]);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct).ConfigureAwait(false);
        try
        {
            EconomyCommitOutcomeUnknownException? unknown = null;
            var txId = context.RequestId != Guid.Empty ? context.RequestId : Guid.NewGuid();
            for (var attempt = 0; ; attempt++)
            {
                try
                {
                    using var confirmation = unknown is null ? null : new CancellationTokenSource(TimeSpan.FromSeconds(10));
                    LingtianWriteOutcome outcome;
                    await _gate.WaitAsync(unknown is null ? ct : CancellationToken.None).ConfigureAwait(false);
                    try
                    {
                        LingtianSlotState? latestHint = null;
                        lock (_stockLock)
                        {
                            if (_nodes.TryGetValue(nodeId, out var list))
                                latestHint = list.FirstOrDefault(s => s.SlotIndex == slotIndex);
                        }
                        outcome = await repository.ContributeUpgradeOnceAsync(
                            nodeId, slotIndex, requestedAmount, lingtianBuildingLevel, latestHint, context,
                            confirmation?.Token ?? CancellationToken.None,
                            confirmAfterUnknown: unknown is not null,
                            transactionId: txId,
                            onUnknownConfirmedUncommitted: () => { unknown = null; txId = Guid.NewGuid(); }).ConfigureAwait(false);
                        if (outcome.State is { } live) AdoptSlot(nodeId, live);
                    }
                    finally { _gate.Release(); }

                    return outcome.Status switch
                    {
                        LingtianWriteStatus.Applied => LingtianMutationResult.Ok(outcome.AppliedAmount, outcome.LeveledUp, outcome.Economy),
                        LingtianWriteStatus.SlotNotFound => LingtianMutationResult.Fail("SLOT_NOT_FOUND", "该灵田槽位尚未开垦。"),
                        LingtianWriteStatus.NothingToContribute => LingtianMutationResult.Fail("NOTHING_TO_CONTRIBUTE", "已满足本级升级所需数量。"),
                        LingtianWriteStatus.DebitDenied => LingtianMutationResult.Fail("INSUFFICIENT_MATERIALS", "背包对应材料不足。"),
                        _ => LingtianMutationResult.Fail("CONTRIBUTE_FAILED", "灵田升级投料失败。")
                    };
                }
                catch (PostgresException ex) when (ex.SqlState is "40001" or "40P01" && attempt < 5 && !ct.IsCancellationRequested)
                {
                    await Task.Delay(TimeSpan.FromMilliseconds(25 * (attempt + 1)), unknown is null ? ct : CancellationToken.None).ConfigureAwait(false);
                }
                catch (EconomyCommitOutcomeUnknownException ex) when (unknown is null) { unknown = ex; }
                catch (Exception ex) when (unknown is not null) { unknown.Data["ConfirmationError"] = ex; throw unknown; }
            }
        }
        finally { PlayerCommitGates.ReleaseAll(stripes); }
    }

    /// <summary>铲除指定灵田槽位（清空变回空槽，不退还任何材料）。</summary>
    public async ValueTask<LingtianMutationResult> UprootAsync(string nodeId, int slotIndex, CancellationToken ct)
    {
        await EnsureLoadedAsync(ct).ConfigureAwait(false);
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            var deleted = await repository.DeleteSlotAsync(nodeId, slotIndex, ct).ConfigureAwait(false);
            lock (_stockLock)
            {
                if (_nodes.TryGetValue(nodeId, out var list))
                    list.RemoveAll(s => s.SlotIndex == slotIndex);
                _dirty.Remove((nodeId, slotIndex));
            }
            return deleted
                ? LingtianMutationResult.Ok()
                : LingtianMutationResult.Fail("SLOT_NOT_FOUND", "该灵田槽位尚未开垦。");
        }
        finally { _gate.Release(); }
    }

    /// <summary>清除已解散宗门驻地的内存灵田槽位缓存。</summary>
    public async ValueTask RemoveNodeAsync(string nodeId, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(nodeId) || !_loaded) return;
        await _gate.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            lock (_stockLock)
            {
                _nodes.Remove(nodeId);
                _dirty.RemoveWhere(key => string.Equals(key.NodeId, nodeId, StringComparison.Ordinal));
            }
        }
        finally { _gate.Release(); }
    }

    /// <summary>将内存中已变动的灵田槽位存量批量落库（周期刷盘及停机前调用）。</summary>
    public async ValueTask FlushDirtyAsync(CancellationToken ct = default)
    {
        if (!_loaded) return;
        List<(string NodeId, LingtianSlotState State)> batch;
        lock (_stockLock)
        {
            if (_dirty.Count == 0) return;
            batch = new List<(string, LingtianSlotState)>(_dirty.Count);
            foreach (var (nodeId, slotIndex) in _dirty)
            {
                if (_nodes.TryGetValue(nodeId, out var list))
                {
                    var found = list.FirstOrDefault(s => s.SlotIndex == slotIndex);
                    if (found is not null) batch.Add((nodeId, found));
                }
            }
            _dirty.Clear();
        }
        if (batch.Count == 0) return;
        try
        {
            await repository.FlushStocksAsync(batch, ct).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // 落库失败时将键归还脏集，下轮自动重试。
            lock (_stockLock)
            {
                foreach (var (nodeId, state) in batch)
                    _dirty.Add((nodeId, state.SlotIndex));
            }
            logger.LogWarning(ex, "灵田存量批量落库失败，将在下轮重试 count={Count}", batch.Count);
        }
    }

    private void AdoptSlot(string nodeId, LingtianSlotState state)
    {
        lock (_stockLock)
        {
            if (!_nodes.TryGetValue(nodeId, out var list)) _nodes[nodeId] = list = [];
            var index = list.FindIndex(s => s.SlotIndex == state.SlotIndex);
            if (index >= 0) list[index] = state;
            else
            {
                list.Add(state);
                list.Sort(static (a, b) => a.SlotIndex.CompareTo(b.SlotIndex));
            }
            _dirty.Remove((nodeId, state.SlotIndex));
        }
    }
}

/// <summary>后台灵田存量定时刷盘工作者：每 60 秒将采集消耗后的脏灵田存量批量落库，停机时兜底全刷。</summary>
public sealed class LingtianFlushWorker(LingtianRegistry registry, ILogger<LingtianFlushWorker> logger) : BackgroundService
{
    private static readonly TimeSpan FlushInterval = TimeSpan.FromSeconds(60);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(FlushInterval);
        try
        {
            while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false))
                await registry.FlushDirtyAsync(stoppingToken).ConfigureAwait(false);
        }
        catch (OperationCanceledException) { }
        finally
        {
            try { await registry.FlushDirtyAsync(CancellationToken.None).ConfigureAwait(false); }
            catch (Exception ex) { logger.LogWarning(ex, "停机前灵田存量刷盘异常。"); }
        }
    }
}
