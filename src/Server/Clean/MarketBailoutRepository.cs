using System.Security.Cryptography;
using Domain.Market;
using Npgsql;
using NpgsqlTypes;

namespace Server.Clean;

/// <summary>持久化层中的云游散修传音议价单行投影。</summary>
public sealed record MarketNpcOfferRecord(
    Guid OrderId,
    Guid PlayerId,
    string Side,
    string AssetId,
    string Variant,
    double OriginalPrice,
    double QuotedPrice,
    double MaxQuantity,
    string Status,
    string Message,
    DateTimeOffset CreatedAt,
    DateTimeOffset ExpiresAt,
    DateTimeOffset? AcceptedAt,
    DateTimeOffset? SettleAt,
    DateTimeOffset UpdatedAt);

/// <summary>单人或全服当日云游散修托底限额累计。</summary>
public sealed record MarketBailoutDailyUsage(
    double BuyNotional,
    double SellNotional,
    int BuyEquipmentCount,
    int FillCount)
{
    /// <summary>全零当日托底限额累计单例。</summary>
    public static MarketBailoutDailyUsage Empty { get; } = new(0, 0, 0, 0);
    /// <summary>全服净灵石流出（收购发出的灵石 - 供货收回的灵石，下限 0）。</summary>
    public double NetOutflow => Math.Max(0, SellNotional - BuyNotional);
}

/// <summary>活跃玩家的境界等级与机器人标记摘要。</summary>
public sealed record PlayerBailoutProfile(int RealmLevel, bool IsBot);

/// <summary>云游散修虚拟中转仓单品种水位行（用于 Ops 观测）。</summary>
public sealed record MarketBailoutPoolRow(string AssetId, string Variant, double Quantity, DateTimeOffset UpdatedAt);

/// <summary>Ops 面板观测用的云游散修当日运行汇总快照。</summary>
public sealed record MarketBailoutOpsUsageSnapshot(
    DateOnly DayKey,
    MarketBailoutDailyUsage GlobalUsage,
    int PendingOfferCount,
    int AcceptingOfferCount,
    int DistinctPlayerCount,
    IReadOnlyList<MarketBailoutPoolRow> TopPoolItems);

/// <summary>
/// 坊市云游散修托底与传音议价 PostgreSQL 仓储。
/// 管理 market.npc_offers、market.npc_bailout_daily_usage 与 market.npc_virtual_pool 三张轻表，
/// 并提供全服活跃等级、24h 真实成交冷清度与云游散修保留身份的幂等初始化。
/// </summary>
public sealed class MarketBailoutRepository(NpgsqlDataSource dataSource)
{
    /// <summary>全服每日汇总行在 npc_bailout_daily_usage 中的固定主键。</summary>
    public static readonly Guid GlobalUsagePlayerId = Guid.Empty;

    /// <summary>确保云游散修保留账号（is_bot = true）与角色行幂等存在。</summary>
    public async ValueTask EnsureWandererIdentityAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        await using (var account = new NpgsqlCommand("""
            INSERT INTO identity.accounts
                (account_id, login_normalized, password_hash, password_salt, password_iterations, status, is_bot, created_at, updated_at)
            VALUES ($1, $2, $3, $4, 100000, 1, true, now(), now())
            ON CONFLICT (account_id) DO UPDATE
                SET is_bot = true, updated_at = now()
            """, connection, transaction))
        {
            account.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.AccountId });
            account.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.LoginNormalized });
            account.Parameters.Add(new NpgsqlParameter { Value = RandomNumberGenerator.GetBytes(32) });
            account.Parameters.Add(new NpgsqlParameter { Value = RandomNumberGenerator.GetBytes(32) });
            await account.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await using (var player = new NpgsqlCommand("""
            INSERT INTO identity.players
                (player_id, account_id, display_name, display_name_normalized, created_at, last_seen_at, status)
            VALUES ($1, $2, $3, $4, now(), now(), 1)
            ON CONFLICT (player_id) DO UPDATE
                SET display_name = EXCLUDED.display_name,
                    display_name_normalized = EXCLUDED.display_name_normalized
            """, connection, transaction))
        {
            var normalizedName = MarketBailoutIdentity.DisplayName;
            await using (var checkConflict = new NpgsqlCommand("""
                SELECT 1 FROM identity.players
                WHERE display_name_normalized = $1 AND player_id <> $2
                LIMIT 1
                """, connection, transaction))
            {
                checkConflict.Parameters.Add(new NpgsqlParameter { Value = normalizedName });
                checkConflict.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.PlayerId });
                if (await checkConflict.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is not null)
                    normalizedName = $"{MarketBailoutIdentity.DisplayName}#npc";
            }

            player.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.PlayerId });
            player.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.AccountId });
            player.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.DisplayName });
            player.Parameters.Add(new NpgsqlParameter { Value = normalizedName });
            await player.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>
    /// 查询近 N 天活跃非机器人玩家的境界等级（降序），用于动态推导全服主流大境界。
    /// </summary>
    public async ValueTask<IReadOnlyList<int>> LoadActiveNonBotLevelsDescendingAsync(
        DateTimeOffset activeSince,
        int limit,
        CancellationToken cancellationToken = default)
    {
        var levels = new List<int>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT GREATEST(1, FLOOR(COALESCE(proj.realm_rank, 1))::integer) AS realm_level
            FROM game.player_projection proj
            JOIN identity.players p ON p.player_id = proj.player_id
            JOIN identity.accounts a ON a.account_id = p.account_id
            WHERE a.is_bot = false
              AND a.status = 1
              AND p.status = 1
              AND p.player_id <> $1
              AND p.player_id <> $2
              AND proj.last_active_at >= $3
            ORDER BY proj.realm_rank DESC, proj.player_id ASC
            LIMIT $4
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.PlayerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = Ops.OpsMarketActions.SystemPlayerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = activeSince });
        cmd.Parameters.Add(new NpgsqlParameter { Value = Math.Max(1, limit) });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            levels.Add(reader.GetInt32(0));
        return levels;
    }

    /// <summary>批量读取挂单属主的境界等级与 is_bot 标记。</summary>
    public async ValueTask<IReadOnlyDictionary<Guid, PlayerBailoutProfile>> LoadPlayerProfilesAsync(
        IReadOnlyCollection<Guid> playerIds,
        CancellationToken cancellationToken = default)
    {
        var map = new Dictionary<Guid, PlayerBailoutProfile>();
        if (playerIds.Count == 0) return map;

        var idArray = playerIds.ToArray();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT p.player_id,
                   GREATEST(1, FLOOR(COALESCE(proj.realm_rank, 1))::integer) AS realm_level,
                   (a.is_bot OR a.status <> 1 OR p.status <> 1) AS is_excluded
            FROM identity.players p
            JOIN identity.accounts a ON a.account_id = p.account_id
            LEFT JOIN game.player_projection proj ON proj.player_id = p.player_id
            WHERE p.player_id = ANY($1)
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = idArray });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            map[reader.GetGuid(0)] = new PlayerBailoutProfile(reader.GetInt32(1), reader.GetBoolean(2));
        }
        return map;
    }

    /// <summary>统计指定时间窗内剔除云游散修后的每品种（基础变体）真实成交笔数。</summary>
    public async ValueTask<IReadOnlyDictionary<string, int>> LoadRealTradeCountsAsync(
        DateTimeOffset since,
        CancellationToken cancellationToken = default)
    {
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT asset_id, COUNT(*)::integer AS trade_count
            FROM market.trades
            WHERE traded_at >= $1
              AND variant = ''
              AND buyer_id <> $2
              AND seller_id <> $2
            GROUP BY asset_id
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = since });
        cmd.Parameters.Add(new NpgsqlParameter { Value = MarketBailoutIdentity.PlayerId });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            counts[reader.GetString(0)] = reader.GetInt32(1);
        return counts;
    }

    /// <summary>查询玩家当前全部有效议价单（pending 且未过期，或 accepting 交割中）。</summary>
    public async ValueTask<IReadOnlyDictionary<Guid, MarketNpcOfferRecord>> LoadActiveOffersByPlayerAsync(
        Guid playerId,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        var result = new Dictionary<Guid, MarketNpcOfferRecord>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT order_id, player_id, side, asset_id, variant, original_price, quoted_price, max_quantity,
                   status, message, created_at, expires_at, accepted_at, settle_at, updated_at
            FROM market.npc_offers
            WHERE player_id = $1
              AND (
                  (status = 'pending' AND expires_at > $2)
                  OR status = 'accepting'
              )
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
        {
            var record = ReadOffer(reader);
            result[record.OrderId] = record;
        }
        return result;
    }

    /// <summary>统计玩家当前未处理的议价单数量（pending 与 accepting）。</summary>
    public async ValueTask<(int PendingCount, int AcceptingCount)> CountActiveOffersByPlayerAsync(
        Guid playerId,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT
                COUNT(*) FILTER (WHERE status = 'pending' AND expires_at > $2)::integer,
                COUNT(*) FILTER (WHERE status = 'accepting')::integer
            FROM market.npc_offers
            WHERE player_id = $1
              AND status IN ('pending', 'accepting')
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false)
            ? (reader.GetInt32(0), reader.GetInt32(1))
            : (0, 0);
    }

    /// <summary>按订单 ID 读取议价单（不论状态）。</summary>
    public async ValueTask<MarketNpcOfferRecord?> LoadOfferAsync(
        Guid orderId,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT order_id, player_id, side, asset_id, variant, original_price, quoted_price, max_quantity,
                   status, message, created_at, expires_at, accepted_at, settle_at, updated_at
            FROM market.npc_offers
            WHERE order_id = $1
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = orderId });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false) ? ReadOffer(reader) : null;
    }

    /// <summary>检查玩家在近期是否针对同品种同方向收到过云游散修报价（支持撤单改价后快速促成）。</summary>
    public async ValueTask<bool> HasRecentOfferForInstrumentAsync(
        Guid playerId,
        string assetId,
        string side,
        DateTimeOffset since,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT 1
            FROM market.npc_offers
            WHERE player_id = $1 AND asset_id = $2 AND side = $3
              AND updated_at >= $4
              AND status IN ('pending', 'declined', 'invalidated', 'expired')
            LIMIT 1
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = assetId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = side });
        cmd.Parameters.Add(new NpgsqlParameter { Value = since });
        return await cmd.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is not null;
    }

    /// <summary>仅当该订单尚无历史议价记录时写入一条新的 pending 传音议价单（避免婉拒后反复骚扰）。</summary>
    public async ValueTask<bool> TryInsertPendingOfferAsync(
        MarketNpcOfferRecord offer,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO market.npc_offers
                (order_id, player_id, side, asset_id, variant, original_price, quoted_price, max_quantity,
                 status, message, created_at, expires_at, accepted_at, settle_at, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'pending', $9, $10, $11, NULL, NULL, $12)
            ON CONFLICT (order_id) DO NOTHING
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.OrderId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.PlayerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.Side });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.AssetId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.Variant });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = offer.OriginalPrice });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = offer.QuotedPrice });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = offer.MaxQuantity });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.Message });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.CreatedAt });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.ExpiresAt });
        cmd.Parameters.Add(new NpgsqlParameter { Value = offer.UpdatedAt });
        return await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) == 1;
    }

    /// <summary>原子将 pending 且未过期的议价单置为 accepting，并锚定 5 秒交割时刻。</summary>
    public async ValueTask<MarketNpcOfferRecord?> TryMarkAcceptingAsync(
        Guid orderId,
        Guid playerId,
        DateTimeOffset acceptedAt,
        DateTimeOffset settleAt,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            UPDATE market.npc_offers
            SET status = 'accepting',
                accepted_at = $3,
                settle_at = $4,
                updated_at = $3
            WHERE order_id = $1
              AND player_id = $2
              AND status = 'pending'
              AND expires_at > $3
              AND EXISTS (
                  SELECT 1
                  FROM market.orders mo
                  WHERE mo.order_id = $1
                    AND mo.owner_player_id = $2
                    AND mo.status IN ('active', 'partially_filled')
                    AND mo.quantity - mo.filled_quantity >= 1
              )
            RETURNING order_id, player_id, side, asset_id, variant, original_price, quoted_price, max_quantity,
                      status, message, created_at, expires_at, accepted_at, settle_at, updated_at
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = orderId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = acceptedAt });
        cmd.Parameters.Add(new NpgsqlParameter { Value = settleAt });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false) ? ReadOffer(reader) : null;
    }

    /// <summary>将玩家指定订单的 pending 议价标记为 declined。</summary>
    public async ValueTask<bool> TryDeclineOfferAsync(
        Guid orderId,
        Guid playerId,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            UPDATE market.npc_offers
            SET status = 'declined', updated_at = $3
            WHERE order_id = $1 AND player_id = $2 AND status = 'pending'
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = orderId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        return await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false) == 1;
    }

    /// <summary>推进议价单至终态（settled / invalidated / expired）。</summary>
    public async ValueTask MarkOfferStatusAsync(
        Guid orderId,
        string newStatus,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            UPDATE market.npc_offers
            SET status = $2, updated_at = $3
            WHERE order_id = $1
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = orderId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = newStatus });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>标记议价交割完成，并回写真实成交数量与成交单价（保证幂等重放返回准确交割值）。</summary>
    public async ValueTask MarkOfferSettledAsync(
        Guid orderId,
        double filledQuantity,
        double executionPrice,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            UPDATE market.npc_offers
            SET status = 'settled',
                max_quantity = $2,
                quoted_price = $3,
                updated_at = $4
            WHERE order_id = $1
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = orderId });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = filledQuantity });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = executionPrice });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>在玩家撤单已确认完成后把未终结的议价单失效。</summary>
    public async ValueTask InvalidatePendingOfferForOrderAsync(
        Guid orderId,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            UPDATE market.npc_offers
            SET status = 'invalidated', updated_at = $2
            WHERE order_id = $1 AND status IN ('pending', 'accepting')
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = orderId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>过期超时 pending 议价单，并失效原挂单已不再活跃的残留议价单。</summary>
    public async ValueTask MaintainOfferLifecycleAsync(
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using (var expire = new NpgsqlCommand("""
            UPDATE market.npc_offers
            SET status = 'expired', updated_at = $1
            WHERE status = 'pending' AND expires_at <= $1
            """, connection))
        {
            expire.Parameters.Add(new NpgsqlParameter { Value = now });
            await expire.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await using (var orphan = new NpgsqlCommand("""
            UPDATE market.npc_offers o
            SET status = 'invalidated', updated_at = $1
            FROM market.orders mo
            WHERE o.order_id = mo.order_id
              AND o.status = 'pending'
              AND mo.status NOT IN ('active', 'partially_filled')
            """, connection))
        {
            orphan.Parameters.Add(new NpgsqlParameter { Value = now });
            await orphan.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
    }

    /// <summary>查询已到达 5 秒交割时刻的 accepting 议价单批次。</summary>
    public async ValueTask<IReadOnlyList<MarketNpcOfferRecord>> LoadDueAcceptingOffersAsync(
        DateTimeOffset now,
        int limit = 20,
        CancellationToken cancellationToken = default)
    {
        var list = new List<MarketNpcOfferRecord>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT order_id, player_id, side, asset_id, variant, original_price, quoted_price, max_quantity,
                   status, message, created_at, expires_at, accepted_at, settle_at, updated_at
            FROM market.npc_offers
            WHERE status = 'accepting'
              AND settle_at IS NOT NULL
              AND settle_at <= $1
            ORDER BY settle_at ASC
            LIMIT $2
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        cmd.Parameters.Add(new NpgsqlParameter { Value = Math.Max(1, limit) });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        while (await reader.ReadAsync(cancellationToken).ConfigureAwait(false))
            list.Add(ReadOffer(reader));
        return list;
    }

    /// <summary>读取指定自然日下某玩家（或 Guid.Empty 全服汇总行）的累计限额使用量。</summary>
    public async ValueTask<MarketBailoutDailyUsage> LoadDailyUsageAsync(
        DateOnly dayKey,
        Guid playerId,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT buy_notional, sell_notional, buy_equipment_count, fill_count
            FROM market.npc_bailout_daily_usage
            WHERE day_key = $1 AND player_id = $2
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = dayKey });
        cmd.Parameters.Add(new NpgsqlParameter { Value = playerId });
        await using var reader = await cmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
        return await reader.ReadAsync(cancellationToken).ConfigureAwait(false)
            ? new MarketBailoutDailyUsage(reader.GetDouble(0), reader.GetDouble(1), reader.GetInt32(2), reader.GetInt32(3))
            : MarketBailoutDailyUsage.Empty;
    }

    /// <summary>在同一事务内同时累加玩家当日限额行与全服当日汇总行。</summary>
    public async ValueTask RecordDailyUsageAsync(
        DateOnly dayKey,
        Guid playerId,
        MarketSide playerOrderSide,
        double notional,
        int equipmentCount,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        if (!double.IsFinite(notional) || notional <= 0) return;
        var buyDelta = playerOrderSide == MarketSide.Buy ? notional : 0d;
        var sellDelta = playerOrderSide == MarketSide.Sell ? notional : 0d;
        var equipDelta = playerOrderSide == MarketSide.Buy ? Math.Max(0, equipmentCount) : 0;

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken).ConfigureAwait(false);
        foreach (var targetId in new[] { playerId, GlobalUsagePlayerId })
        {
            await using var cmd = new NpgsqlCommand("""
                INSERT INTO market.npc_bailout_daily_usage
                    (day_key, player_id, buy_notional, sell_notional, buy_equipment_count, fill_count, updated_at)
                VALUES ($1, $2, $3, $4, $5, 1, $6)
                ON CONFLICT (day_key, player_id) DO UPDATE SET
                    buy_notional = market.npc_bailout_daily_usage.buy_notional + $3,
                    sell_notional = market.npc_bailout_daily_usage.sell_notional + $4,
                    buy_equipment_count = market.npc_bailout_daily_usage.buy_equipment_count + $5,
                    fill_count = market.npc_bailout_daily_usage.fill_count + 1,
                    updated_at = $6
                """, connection, transaction);
            cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = dayKey });
            cmd.Parameters.Add(new NpgsqlParameter { Value = targetId });
            cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = buyDelta });
            cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = sellDelta });
            cmd.Parameters.Add(new NpgsqlParameter { Value = equipDelta });
            cmd.Parameters.Add(new NpgsqlParameter { Value = now });
            await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
        }
        await transaction.CommitAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>读取指定品种当前虚拟中转仓库存。</summary>
    public async ValueTask<double> LoadVirtualPoolQuantityAsync(
        string assetId,
        string variant,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT quantity
            FROM market.npc_virtual_pool
            WHERE asset_id = $1 AND variant = $2
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = assetId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = variant });
        var result = await cmd.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false);
        return result is double qty && double.IsFinite(qty) && qty > 0 ? qty : 0d;
    }

    /// <summary>调整虚拟中转仓库存（收购入仓 delta &gt; 0，供货出仓 delta &lt; 0，自动钳制在 [0, maxCap]）。</summary>
    public async ValueTask AdjustVirtualPoolAsync(
        string assetId,
        string variant,
        double delta,
        double maxCap,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        if (!double.IsFinite(delta) || delta == 0) return;
        var cap = Math.Max(0, maxCap);
        var initial = Math.Clamp(delta, 0, cap > 0 ? cap : double.MaxValue);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            INSERT INTO market.npc_virtual_pool (asset_id, variant, quantity, updated_at)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (asset_id, variant) DO UPDATE SET
                quantity = LEAST($5, GREATEST(0, market.npc_virtual_pool.quantity + $6)),
                updated_at = $4
            """, connection);
        cmd.Parameters.Add(new NpgsqlParameter { Value = assetId });
        cmd.Parameters.Add(new NpgsqlParameter { Value = variant });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = initial });
        cmd.Parameters.Add(new NpgsqlParameter { Value = now });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = cap > 0 ? cap : 1_000_000_000d });
        cmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Double, Value = delta });
        await cmd.ExecuteNonQueryAsync(cancellationToken).ConfigureAwait(false);
    }

    /// <summary>查询 Ops 面板展示所需的云游散修当日汇总与中转仓 Top 品种。</summary>
    public async ValueTask<MarketBailoutOpsUsageSnapshot> LoadOpsSnapshotAsync(
        DateOnly dayKey,
        DateTimeOffset now,
        CancellationToken cancellationToken = default)
    {
        var globalUsage = await LoadDailyUsageAsync(dayKey, GlobalUsagePlayerId, cancellationToken).ConfigureAwait(false);
        int pendingCount = 0, acceptingCount = 0, distinctPlayers = 0;
        var poolRows = new List<MarketBailoutPoolRow>();

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken).ConfigureAwait(false);
        await using (var offerCmd = new NpgsqlCommand("""
            SELECT
                COUNT(*) FILTER (WHERE status = 'pending' AND expires_at > $1)::integer,
                COUNT(*) FILTER (WHERE status = 'accepting')::integer
            FROM market.npc_offers
            WHERE status IN ('pending', 'accepting')
            """, connection))
        {
            offerCmd.Parameters.Add(new NpgsqlParameter { Value = now });
            await using var r = await offerCmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            if (await r.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                pendingCount = r.GetInt32(0);
                acceptingCount = r.GetInt32(1);
            }
        }
        await using (var playerCountCmd = new NpgsqlCommand("""
            SELECT COUNT(*)::integer
            FROM market.npc_bailout_daily_usage
            WHERE day_key = $1 AND player_id <> $2
            """, connection))
        {
            playerCountCmd.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Date, Value = dayKey });
            playerCountCmd.Parameters.Add(new NpgsqlParameter { Value = GlobalUsagePlayerId });
            if (await playerCountCmd.ExecuteScalarAsync(cancellationToken).ConfigureAwait(false) is int cnt)
                distinctPlayers = cnt;
        }
        await using (var poolCmd = new NpgsqlCommand("""
            SELECT asset_id, variant, quantity, updated_at
            FROM market.npc_virtual_pool
            WHERE quantity > 0
            ORDER BY quantity DESC, asset_id ASC
            LIMIT 20
            """, connection))
        {
            await using var r = await poolCmd.ExecuteReaderAsync(cancellationToken).ConfigureAwait(false);
            while (await r.ReadAsync(cancellationToken).ConfigureAwait(false))
            {
                poolRows.Add(new MarketBailoutPoolRow(r.GetString(0), r.GetString(1), r.GetDouble(2), r.GetFieldValue<DateTimeOffset>(3)));
            }
        }

        return new MarketBailoutOpsUsageSnapshot(dayKey, globalUsage, pendingCount, acceptingCount, distinctPlayers, poolRows);
    }

    private static MarketNpcOfferRecord ReadOffer(NpgsqlDataReader reader) => new(
        reader.GetGuid(0),
        reader.GetGuid(1),
        reader.GetString(2),
        reader.GetString(3),
        reader.GetString(4),
        reader.GetDouble(5),
        reader.GetDouble(6),
        reader.GetDouble(7),
        reader.GetString(8),
        reader.GetString(9),
        reader.GetFieldValue<DateTimeOffset>(10),
        reader.GetFieldValue<DateTimeOffset>(11),
        reader.IsDBNull(12) ? null : reader.GetFieldValue<DateTimeOffset>(12),
        reader.IsDBNull(13) ? null : reader.GetFieldValue<DateTimeOffset>(13),
        reader.GetFieldValue<DateTimeOffset>(14));
}
