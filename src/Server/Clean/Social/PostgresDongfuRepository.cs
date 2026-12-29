using System.Collections.Concurrent;
using System.Data;
using System.Diagnostics;
using System.Text.Json;
using Domain.Player;
using Domain.World;
using Domain.GameData;
using Protocol;

namespace Server.Clean.Social;

/// <summary>个人洞府权威行（独立持久化于 game.dongfu，不随玩家八分段覆盖）。</summary>
public sealed record DongfuRecord(
    Guid PlayerId,
    string Name,
    string AnchorNodeId,
    DateTimeOffset CreatedAt,
    DateTimeOffset? LastRelocatedAt)
{
    /// <summary>该洞府对应的动态节点 ID（<c>node.dongfu.{playerId:N}</c>）。</summary>
    public string NodeId => DongfuRules.ResidenceNodeId(PlayerId);
}

/// <summary>个人洞府持久化与命令事务；开辟/搬迁扣费与幂等回执在同一 Serializable 事务内提交。</summary>
public sealed class PostgresDongfuRepository(NpgsqlDataSource dataSource, GameDataCatalog catalog)
{
    private static readonly long CacheTtlTicks = (long)(5.0 * Stopwatch.Frequency);
    private readonly ConcurrentDictionary<Guid, CachedDongfu> _cache = new();

    private readonly record struct CachedDongfu(DongfuRecord? Record, long ExpiresAtTimestamp);

    /// <summary>失效指定玩家（或全表）的洞府查询短缓存。</summary>
    public void Invalidate(Guid? playerId = null)
    {
        if (playerId is null)
        {
            _cache.Clear();
            return;
        }
        _cache.TryRemove(playerId.Value, out _);
    }

    /// <summary>查询玩家个人洞府权威行（带 5s 短缓存）；未开辟返回 null。</summary>
    public async ValueTask<DongfuRecord?> FindForPlayerAsync(Guid playerId, CancellationToken ct = default)
    {
        var nowTs = Stopwatch.GetTimestamp();
        if (_cache.TryGetValue(playerId, out var cached))
        {
            if (nowTs < cached.ExpiresAtTimestamp)
                return cached.Record;
            _cache.TryRemove(playerId, out _);
        }

        await using var connection = await dataSource.OpenConnectionAsync(ct);
        var record = await ReadAsync(connection, null, playerId, lockRow: false, ct);
        if (_cache.Count > 8192)
        {
            foreach (var (k, v) in _cache)
                if (nowTs >= v.ExpiresAtTimestamp)
                    _cache.TryRemove(k, out _);
        }
        _cache[playerId] = new CachedDongfu(record, nowTs + CacheTtlTicks);
        return record;
    }

    /// <summary>读取玩家洞府界面 DTO，实时计算搬迁 24 小时剩余冷却秒数。</summary>
    public async ValueTask<DongfuStateDto> StateAsync(Guid playerId, DateTimeOffset now, CancellationToken ct = default)
    {
        return new DongfuStateDto(ToDto(await FindForPlayerAsync(playerId, ct), now));
    }

    internal static DongfuDto? ToDto(DongfuRecord? record, DateTimeOffset now)
        => record is null ? null : new DongfuDto(
            record.PlayerId.ToString("D"),
            record.Name,
            record.AnchorNodeId,
            record.NodeId,
            record.CreatedAt.ToUnixTimeMilliseconds(),
            record.LastRelocatedAt?.ToUnixTimeMilliseconds(),
            DongfuRules.RelocateCooldownRemainingSeconds(record.LastRelocatedAt, now));

    /// <summary>执行洞府开辟、搬迁或改名命令：扣费、状态写回与幂等回执同事务原子提交。</summary>
    public async ValueTask<EconomyTransactionResult> ExecuteAsync(
        Guid playerId,
        Guid requestId,
        string action,
        JsonElement payload,
        string effectiveWorldNodeId,
        bool travelling,
        string displayName,
        CommandReceipt receipt,
        CancellationToken ct,
        Guid? requiredRuntimeOwner = null,
        DateTimeOffset? now = null)
    {
        Require(payload.ValueKind == JsonValueKind.Object, "洞府操作参数无效。");
        var effectiveNow = now ?? DateTimeOffset.UtcNow;
        AssetDelta[] deltas = action switch
        {
            "dongfu.create" =>
            [
                new AssetDelta(playerId, DongfuRules.SpiritStoneItemId, "", -DongfuRules.CreateSpiritStoneCost),
                new AssetDelta(playerId, DongfuRules.RefinedIronItemId, "", -DongfuRules.CreateRefinedIronCost)
            ],
            "dongfu.relocate" =>
            [
                new AssetDelta(playerId, DongfuRules.SpiritStoneItemId, "", -DongfuRules.RelocateSpiritStoneCost)
            ],
            "dongfu.rename" => [],
            _ => throw new DomainException(DomainErrorCode.InvalidArgument, "洞府操作无效。")
        };

        var txId = Guid.NewGuid();
        var request = new EconomyTransactionRequest(
            txId,
            $"dongfu:{playerId:D}:{requestId:D}",
            action,
            playerId,
            deltas,
            effectiveNow,
            JsonSerializer.SerializeToUtf8Bytes(new { action, payload }, ProtocolJson.Options),
            Receipts: [receipt]);

        var stripes = PlayerCommitGates.StripesFor([playerId]);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct);
        EconomyCommitOutcomeUnknownException? unknown = null;
        try
        {
            for (var attempt = 0; ; attempt++)
            {
                using var confirmation = unknown is null ? null : new CancellationTokenSource(TimeSpan.FromSeconds(10));
                var token = confirmation?.Token ?? ct;
                try
                {
                    await using var connection = await dataSource.OpenConnectionAsync(token);
                    await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.Serializable, token);
                    var previous = await PostgresEconomyRepository.TryLoadCommittedAsync(
                        connection, transaction, request.IdempotencyKey, token, lockRow: unknown is null);
                    if (previous is not null)
                    {
                        var replay = PostgresEconomyRepository.ValidateReplay(request, previous);
                        Invalidate(playerId);
                        return replay;
                    }
                    if (unknown is not null)
                    {
                        unknown = null;
                        request = request with { TransactionId = Guid.NewGuid() };
                    }
                    await PostgresEconomyRepository.CheckRuntimeOwnerAsync(connection, transaction, playerId, requiredRuntimeOwner, token);
                    await MutateAsync(connection, transaction, playerId, action, payload, effectiveWorldNodeId, travelling, displayName, effectiveNow, token);
                    var result = await PostgresEconomyRepository.CommitCoreAsync(connection, transaction, request, token);
                    await PostgresEconomyRepository.CommitTransactionAsync(transaction, request.TransactionId, token);
                    Invalidate(playerId);
                    return result;
                }
                catch (PostgresException error) when (error.SqlState is "40001" or "40P01" && attempt < 5 && unknown is null)
                {
                    await Task.Delay(25 * (attempt + 1), ct);
                }
                catch (PostgresException error) when (error.SqlState == "23505" && unknown is null)
                {
                    throw new DomainException(DomainErrorCode.Duplicate, "你已开辟个人洞府。");
                }
                catch (EconomyInsufficientBalanceException) when (unknown is null)
                {
                    throw new DomainException(DomainErrorCode.InvalidArgument,
                        action == "dongfu.create" ? "灵石或百炼铁不足，开辟洞府需 10,000 灵石与 1,000 百炼铁。" : "灵石不足，搬迁洞府需 5,000 灵石。");
                }
                catch (EconomyCommitOutcomeUnknownException error) when (unknown is null)
                {
                    unknown = error;
                }
                catch (Exception error) when (unknown is not null)
                {
                    unknown.Data["ConfirmationError"] = error;
                    throw unknown;
                }
            }
        }
        finally
        {
            if (unknown is not null) Invalidate(playerId);
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    private async ValueTask MutateAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        string action,
        JsonElement payload,
        string effectiveWorldNodeId,
        bool travelling,
        string displayName,
        DateTimeOffset now,
        CancellationToken ct)
    {
        await ScalarAsync(connection, transaction, "SELECT pg_advisory_xact_lock(hashtextextended($1, 26))", ct, playerId.ToString("D"));
        var existing = await ReadAsync(connection, transaction, playerId, lockRow: true, ct);

        if (action == "dongfu.create")
        {
            Require(existing is null, "你已开辟个人洞府。");
            var anchor = PublicAnchor(effectiveWorldNodeId, travelling);
            var requestedAnchor = Text(payload, "anchorNodeId");
            if (!string.IsNullOrEmpty(requestedAnchor))
                Require(requestedAnchor == anchor, "驻留地点已变化，请重新确认洞府位置。");
            var rawName = Text(payload, "name");
            var name = string.IsNullOrWhiteSpace(rawName)
                ? DongfuRules.DefaultName(displayName)
                : DongfuRules.NormalizeName(rawName);
            await RunAsync(connection, transaction, """
                INSERT INTO game.dongfu(player_id, name, anchor_node_id, created_at, last_relocated_at)
                VALUES($1, $2, $3, $4, NULL)
                """, ct, playerId, name, anchor, now);
            return;
        }

        Require(existing is not null, "尚未开辟个人洞府。");
        var current = existing!;

        if (action == "dongfu.relocate")
        {
            var anchor = PublicAnchor(effectiveWorldNodeId, travelling);
            var requestedAnchor = Text(payload, "anchorNodeId");
            if (!string.IsNullOrEmpty(requestedAnchor))
                Require(requestedAnchor == anchor, "驻留地点已变化，请重新确认搬迁位置。");
            Require(!string.Equals(anchor, current.AnchorNodeId, StringComparison.Ordinal), "洞府已挂靠在当前地点，无需搬迁。");
            var cooldown = DongfuRules.RelocateCooldownRemainingSeconds(current.LastRelocatedAt, now);
            if (cooldown > 0)
            {
                var hours = cooldown / 3600;
                var minutes = (cooldown % 3600 + 59) / 60;
                throw new DomainException(DomainErrorCode.Conflict, $"洞府搬迁冷却中，还需等待 {hours} 小时 {minutes} 分钟。");
            }
            await RunAsync(connection, transaction, """
                UPDATE game.dongfu SET anchor_node_id = $2, last_relocated_at = $3
                WHERE player_id = $1
                """, ct, playerId, anchor, now);
            return;
        }

        if (action == "dongfu.rename")
        {
            var name = DongfuRules.NormalizeName(Text(payload, "name"));
            await RunAsync(connection, transaction, "UPDATE game.dongfu SET name = $2 WHERE player_id = $1", ct, playerId, name);
            return;
        }

        throw new DomainException(DomainErrorCode.InvalidArgument, "洞府操作无效。");
    }

    private string PublicAnchor(string nodeId, bool travelling)
    {
        Require(!travelling && !DongfuRules.IsResidenceNodeId(nodeId)
            && catalog.WorldGraph.TryGetNode(nodeId, out var node) && !node.Hidden,
            "只能在普通公共地图节点开辟或搬迁洞府。");
        return nodeId;
    }

    private static async ValueTask<DongfuRecord?> ReadAsync(
        NpgsqlConnection connection, NpgsqlTransaction? transaction, Guid playerId, bool lockRow, CancellationToken ct)
    {
        await using var command = Command(connection, transaction, $"""
            SELECT player_id, name, anchor_node_id, created_at, last_relocated_at
            FROM game.dongfu
            WHERE player_id = $1{(lockRow ? " FOR UPDATE" : "")}
            """, playerId);
        await using var reader = await command.ExecuteReaderAsync(ct);
        if (!await reader.ReadAsync(ct)) return null;
        return new DongfuRecord(
            reader.GetGuid(0),
            reader.GetString(1),
            reader.GetString(2),
            reader.GetFieldValue<DateTimeOffset>(3),
            reader.IsDBNull(4) ? null : reader.GetFieldValue<DateTimeOffset>(4));
    }

    private static string Text(JsonElement payload, string name)
        => payload.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()?.Trim() ?? string.Empty
            : string.Empty;

    private static void Require(bool condition, string message)
    {
        if (!condition) throw new DomainException(DomainErrorCode.InvalidArgument, message);
    }

    private static NpgsqlCommand Command(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, params object[] values)
    {
        var command = new NpgsqlCommand(sql, connection, transaction);
        foreach (var value in values) command.Parameters.Add(new NpgsqlParameter { Value = value });
        return command;
    }

    private static async ValueTask<object?> ScalarAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, CancellationToken ct, params object[] values)
    {
        await using var command = Command(connection, transaction, sql, values);
        return await command.ExecuteScalarAsync(ct);
    }

    private static async ValueTask RunAsync(NpgsqlConnection connection, NpgsqlTransaction? transaction, string sql, CancellationToken ct, params object[] values)
    {
        await using var command = Command(connection, transaction, sql, values);
        await command.ExecuteNonQueryAsync(ct);
    }
}
