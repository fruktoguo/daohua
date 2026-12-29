using System.Data;
using Domain.Economy;
using Npgsql;
using NpgsqlTypes;
using Server.Clean.Social;

namespace Server.Clean.MonthlyCard;

/// <summary>月卡操作失败分类。</summary>
public enum MonthlyCardOperationFailure
{
    /// <summary>请求参数不合法（如发放天数越界）。</summary>
    InvalidArgument = 0,
    /// <summary>目标玩家角色不存在或已停用。</summary>
    NotFound = 1,
    /// <summary>系统机器人账号不允许激活或持有月卡。</summary>
    BotRestricted = 2
}

/// <summary>月卡业务异常（供 Ops/HTTP 边界映射明确状态码）。</summary>
public sealed class MonthlyCardOperationException(MonthlyCardOperationFailure failure, string message) : Exception(message)
{
    /// <summary>业务失败分类，供上层映射 HTTP 状态码与错误码。</summary>
    public MonthlyCardOperationFailure Failure { get; } = failure;
}

/// <summary>月卡激活/续期事务结果。</summary>
public sealed record MonthlyCardActivationResult(
    MonthlyCardStateSnapshot State,
    bool GrantedFreeAvatar,
    int NewlyAccruedDays);

/// <summary>Ops 运维面板月卡查询/发放视图。</summary>
public sealed record OpsMonthlyCardInfoDto(
    Guid PlayerId,
    string DisplayName,
    bool HasCard,
    bool IsActive,
    DateTimeOffset? ExpiresAt,
    DateTimeOffset? FirstActivatedAt,
    bool FreeAvatarUnlockAvailable,
    int UnclaimedMailDays,
    int UnclaimedMerit,
    long GrantEndDayIndex,
    int ClaimSeq);

/// <summary>
/// 月卡（「太初月令」）PostgreSQL 持久化仓储：
/// - 独立旁路表 <c>game.player_monthly_cards</c>（每名开通过的玩家至多 1 行，未开卡 0 行）；
/// - 叶依赖仅 <see cref="NpgsqlDataSource"/>，供经济事务、邮件、签到、玩家运行时与 Ops 共享而无循环依赖；
/// - 每次开通/续期同步维护 <c>game.player_projection.monthly_card_expires_at</c>，确保冷挂机与存在感判定零解码直读。
/// </summary>
public sealed class PostgresMonthlyCardRepository(NpgsqlDataSource dataSource)
{
    private const int SerializableRetryAttempts = 6;
    private static readonly TimeSpan[] SerializableRetryBackoff =
    [
        TimeSpan.FromMilliseconds(25),
        TimeSpan.FromMilliseconds(75),
        TimeSpan.FromMilliseconds(150),
        TimeSpan.FromMilliseconds(250),
        TimeSpan.FromMilliseconds(400)
    ];

    /// <summary>读取玩家当前月卡记录（不存在返回 null）。</summary>
    public async ValueTask<MonthlyCardStateSnapshot?> LoadAsync(Guid playerId, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        return await LoadInConnectionAsync(connection, null, playerId, forUpdate: false, ct).ConfigureAwait(false);
    }

    /// <summary>判断玩家在指定时刻是否持有有效月卡。</summary>
    public async ValueTask<bool> IsActiveAsync(Guid playerId, DateTimeOffset now, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var command = new NpgsqlCommand("""
            SELECT expires_at > $2
            FROM game.player_monthly_cards
            WHERE player_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = now.ToUniversalTime() });
        return await command.ExecuteScalarAsync(ct).ConfigureAwait(false) is true;
    }

    /// <summary>判断玩家是否拥有尚未使用的「首次月卡免费解锁皮肤」机会。</summary>
    public async ValueTask<bool> HasFreeAvatarUnlockAsync(Guid playerId, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var command = new NpgsqlCommand("""
            SELECT free_avatar_unlock_available
            FROM game.player_monthly_cards
            WHERE player_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        return await command.ExecuteScalarAsync(ct).ConfigureAwait(false) is true;
    }

    /// <summary>查询指定角色的月卡摘要（供签到接口与 WS 握手使用）。</summary>
    public async ValueTask<(long? ExpiresAtUnixSeconds, bool FreeAvatarAvailable)> LoadSummaryFieldsAsync(
        Guid playerId, DateTimeOffset now, CancellationToken ct = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var command = new NpgsqlCommand("""
            SELECT expires_at, free_avatar_unlock_available
            FROM game.player_monthly_cards
            WHERE player_id = $1
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            return (null, false);
        var expiresAt = reader.GetFieldValue<DateTimeOffset>(0);
        var freeAvatar = reader.GetBoolean(1);
        long? activeUnix = expiresAt > now.ToUniversalTime() ? expiresAt.ToUnixTimeSeconds() : null;
        return (activeUnix, freeAvatar);
    }

    internal const string LoadSnapshotSql = """
        SELECT expires_at, first_activated_at, free_avatar_unlock_available,
               daily_mail_grant_end_day_index, daily_mail_last_accrued_day_index,
               daily_mail_unclaimed_days, daily_mail_first_unclaimed_day_index,
               daily_mail_last_accrued_at, daily_mail_is_read, daily_mail_claim_seq
        FROM game.player_monthly_cards
        WHERE player_id = $1
        """;

    /// <summary>在已有数据库连接与事务内读取月卡行（可选加 FOR UPDATE 行锁）。</summary>
    internal static async ValueTask<MonthlyCardStateSnapshot?> LoadInConnectionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction? transaction,
        Guid playerId,
        bool forUpdate,
        CancellationToken ct)
    {
        var sql = forUpdate && transaction is not null ? LoadSnapshotSql + " FOR UPDATE" : LoadSnapshotSql;
        await using var command = new NpgsqlCommand(sql, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        return await reader.ReadAsync(ct).ConfigureAwait(false) ? ReadSnapshot(reader) : null;
    }

    internal static MonthlyCardStateSnapshot ReadSnapshot(NpgsqlDataReader reader)
    {
        return new MonthlyCardStateSnapshot(
            ExpiresAt: reader.GetFieldValue<DateTimeOffset>(0),
            FirstActivatedAt: reader.GetFieldValue<DateTimeOffset>(1),
            FreeAvatarUnlockAvailable: reader.GetBoolean(2),
            DailyMailGrantEndDayIndex: reader.GetInt64(3),
            DailyMailLastAccruedDayIndex: reader.GetInt64(4),
            DailyMailUnclaimedDays: reader.GetInt32(5),
            DailyMailFirstUnclaimedDayIndex: reader.IsDBNull(6) ? null : reader.GetInt64(6),
            DailyMailLastAccruedAt: reader.GetFieldValue<DateTimeOffset>(7),
            DailyMailIsRead: reader.GetBoolean(8),
            DailyMailClaimSeq: reader.GetInt32(9));
    }

    /// <summary>在已有数据库事务内应用月卡开通/续期并同步投影到期时刻。</summary>
    internal static async ValueTask<MonthlyCardActivationResult> ApplyActivationInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        int addDays,
        DateTimeOffset now,
        CancellationToken ct)
    {
        var current = await LoadInConnectionAsync(connection, transaction, playerId, forUpdate: true, ct).ConfigureAwait(false);
        var beforePending = MonthlyCardRules.ProjectPendingMail(current, now)?.UnclaimedDays ?? 0;
        var next = MonthlyCardRules.ApplyActivation(current, now, addDays);
        var newlyAccruedDays = Math.Max(0, next.DailyMailUnclaimedDays - beforePending);
        var grantedFreeAvatar = current is null && next.FreeAvatarUnlockAvailable;

        await UpsertSnapshotInTransactionAsync(connection, transaction, playerId, next, now, ct).ConfigureAwait(false);
        await UpdateProjectionExpiryInTransactionAsync(connection, transaction, playerId, next.ExpiresAt, now, ct).ConfigureAwait(false);
        return new MonthlyCardActivationResult(next, grantedFreeAvatar, newlyAccruedDays);
    }

    /// <summary>在已有数据库事务内消费首次月卡免费皮肤解锁机会；不可用时抛异常。</summary>
    internal static async ValueTask ConsumeFreeAvatarUnlockInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        DateTimeOffset now,
        CancellationToken ct)
    {
        await using var command = new NpgsqlCommand("""
            UPDATE game.player_monthly_cards
               SET free_avatar_unlock_available = false,
                   updated_at = $2
             WHERE player_id = $1 AND free_avatar_unlock_available = true
            RETURNING player_id
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        if (await command.ExecuteScalarAsync(ct).ConfigureAwait(false) is not Guid)
            throw new MonthlyCardFreeAvatarUnavailableException(playerId);
    }

    /// <summary>在已有数据库事务内写入/更新月卡单行状态。</summary>
    internal static async ValueTask UpsertSnapshotInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        MonthlyCardStateSnapshot next,
        DateTimeOffset now,
        CancellationToken ct)
    {
        await using var upsert = new NpgsqlCommand("""
            INSERT INTO game.player_monthly_cards
                (player_id, expires_at, first_activated_at, free_avatar_unlock_available,
                 daily_mail_grant_end_day_index, daily_mail_last_accrued_day_index,
                 daily_mail_unclaimed_days, daily_mail_first_unclaimed_day_index,
                 daily_mail_last_accrued_at, daily_mail_is_read, daily_mail_claim_seq, updated_at)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
            ON CONFLICT (player_id) DO UPDATE SET
                expires_at = EXCLUDED.expires_at,
                free_avatar_unlock_available = EXCLUDED.free_avatar_unlock_available,
                daily_mail_grant_end_day_index = EXCLUDED.daily_mail_grant_end_day_index,
                daily_mail_last_accrued_day_index = EXCLUDED.daily_mail_last_accrued_day_index,
                daily_mail_unclaimed_days = EXCLUDED.daily_mail_unclaimed_days,
                daily_mail_first_unclaimed_day_index = EXCLUDED.daily_mail_first_unclaimed_day_index,
                daily_mail_last_accrued_at = EXCLUDED.daily_mail_last_accrued_at,
                daily_mail_is_read = EXCLUDED.daily_mail_is_read,
                daily_mail_claim_seq = EXCLUDED.daily_mail_claim_seq,
                updated_at = EXCLUDED.updated_at
            """, connection, transaction);
        upsert.Parameters.Add(new NpgsqlParameter { Value = playerId });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.ExpiresAt });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.FirstActivatedAt });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.FreeAvatarUnlockAvailable });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.DailyMailGrantEndDayIndex });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.DailyMailLastAccruedDayIndex });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.DailyMailUnclaimedDays });
        upsert.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bigint, Value = (object?)next.DailyMailFirstUnclaimedDayIndex ?? DBNull.Value });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.DailyMailLastAccruedAt });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.DailyMailIsRead });
        upsert.Parameters.Add(new NpgsqlParameter { Value = next.DailyMailClaimSeq });
        upsert.Parameters.Add(new NpgsqlParameter { Value = now });
        await upsert.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }

    private static async ValueTask UpdateProjectionExpiryInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        DateTimeOffset expiresAt,
        DateTimeOffset now,
        CancellationToken ct)
    {
        await using var update = new NpgsqlCommand("""
            UPDATE game.player_projection
               SET monthly_card_expires_at = CASE
                       WHEN monthly_card_expires_at IS NULL OR monthly_card_expires_at < $2 THEN $2
                       ELSE monthly_card_expires_at
                   END,
                   updated_at = $3
             WHERE player_id = $1
            """, connection, transaction);
        update.Parameters.Add(new NpgsqlParameter { Value = playerId });
        update.Parameters.Add(new NpgsqlParameter { Value = expiresAt });
        update.Parameters.Add(new NpgsqlParameter { Value = now });
        await update.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }

    /// <summary>Ops 运维面板按 UUID 或道号查询玩家月卡详情。</summary>
    public async ValueTask<OpsMonthlyCardInfoDto> GetOpsInfoAsync(
        Guid? targetPlayerId,
        string? targetDisplayName,
        DateTimeOffset now,
        CancellationToken ct = default)
    {
        var (playerId, displayName, isBot) = await ResolveTargetPlayerAsync(targetPlayerId, targetDisplayName, ct).ConfigureAwait(false);
        if (isBot)
            throw new MonthlyCardOperationException(MonthlyCardOperationFailure.BotRestricted, "系统或机器人账号不支持月卡。");
        var state = await LoadAsync(playerId, ct).ConfigureAwait(false);
        return ToOpsDto(playerId, displayName, state, now);
    }

    /// <summary>Ops 运维面板直接给玩家发放或续期指定天数月卡。</summary>
    public async ValueTask<(OpsMonthlyCardInfoDto Info, MonthlyCardActivationResult Outcome)> GrantDaysByOpsAsync(
        Guid? targetPlayerId,
        string? targetDisplayName,
        int days,
        DateTimeOffset now,
        CancellationToken ct = default)
    {
        if (days is < 1 or > MonthlyCardRules.MaxGrantDaysPerOpsRequest)
            throw new MonthlyCardOperationException(MonthlyCardOperationFailure.InvalidArgument,
                $"月卡发放天数必须在 1 至 {MonthlyCardRules.MaxGrantDaysPerOpsRequest} 之间。");

        var (playerId, displayName, isBot) = await ResolveTargetPlayerAsync(targetPlayerId, targetDisplayName, ct).ConfigureAwait(false);
        if (isBot)
            throw new MonthlyCardOperationException(MonthlyCardOperationFailure.BotRestricted, "系统或机器人账号禁止开通月卡。");

        now = now.ToUniversalTime();
        var stripes = PlayerCommitGates.StripesFor([playerId]);
        await PlayerCommitGates.AcquireAllAsync(stripes, ct).ConfigureAwait(false);
        try
        {
            for (var attempt = 1; ; attempt++)
            {
                try
                {
                    await using var connection = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
                    await using var transaction = await connection.BeginTransactionAsync(IsolationLevel.Serializable, ct).ConfigureAwait(false);
                    var result = await ApplyActivationInTransactionAsync(connection, transaction, playerId, days, now, ct).ConfigureAwait(false);
                    await transaction.CommitAsync(ct).ConfigureAwait(false);
                    return (ToOpsDto(playerId, displayName, result.State, now), result);
                }
                catch (PostgresException ex) when (ex.SqlState is "40001" or "40P01" && attempt < SerializableRetryAttempts && !ct.IsCancellationRequested)
                {
                    var jitter = TimeSpan.FromMilliseconds(Random.Shared.Next(0, 25));
                    await Task.Delay(SerializableRetryBackoff[attempt - 1] + jitter, ct).ConfigureAwait(false);
                }
            }
        }
        finally
        {
            PlayerCommitGates.ReleaseAll(stripes);
        }
    }

    private async ValueTask<(Guid PlayerId, string DisplayName, bool IsBot)> ResolveTargetPlayerAsync(
        Guid? targetPlayerId,
        string? targetDisplayName,
        CancellationToken ct)
    {
        if ((targetPlayerId is null || targetPlayerId == Guid.Empty) && string.IsNullOrWhiteSpace(targetDisplayName))
            throw new MonthlyCardOperationException(MonthlyCardOperationFailure.InvalidArgument, "请指定目标玩家 UUID 或道号。");

        await using var connection = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var command = targetPlayerId is { } explicitId && explicitId != Guid.Empty
            ? new NpgsqlCommand("""
                SELECT p.player_id, p.display_name, a.is_bot
                FROM identity.players p
                JOIN identity.accounts a ON a.account_id = p.account_id
                WHERE p.player_id = $1 AND p.status = 1 AND a.status = 1
                LIMIT 1
                """, connection)
            {
                Parameters = { new NpgsqlParameter { Value = explicitId } }
            }
            : new NpgsqlCommand("""
                SELECT p.player_id, p.display_name, a.is_bot
                FROM identity.players p
                JOIN identity.accounts a ON a.account_id = p.account_id
                WHERE p.display_name_normalized = $1 AND p.status = 1 AND a.status = 1
                LIMIT 1
                """, connection)
            {
                Parameters = { new NpgsqlParameter { Value = PostgresAccountRepository.NormalizeNameForLookup(targetDisplayName ?? string.Empty) } }
            };

        await using var reader = await command.ExecuteReaderAsync(ct).ConfigureAwait(false);
        if (!await reader.ReadAsync(ct).ConfigureAwait(false))
            throw new MonthlyCardOperationException(MonthlyCardOperationFailure.NotFound, "目标角色不存在或已停用。");
        return (reader.GetGuid(0), reader.GetString(1), reader.GetBoolean(2));
    }

    private static OpsMonthlyCardInfoDto ToOpsDto(
        Guid playerId,
        string displayName,
        MonthlyCardStateSnapshot? state,
        DateTimeOffset now)
    {
        var pending = MonthlyCardRules.ProjectPendingMail(state, now);
        return new OpsMonthlyCardInfoDto(
            PlayerId: playerId,
            DisplayName: displayName,
            HasCard: state is not null,
            IsActive: state is not null && MonthlyCardRules.IsActive(state.ExpiresAt, now),
            ExpiresAt: state?.ExpiresAt,
            FirstActivatedAt: state?.FirstActivatedAt,
            FreeAvatarUnlockAvailable: state?.FreeAvatarUnlockAvailable ?? false,
            UnclaimedMailDays: pending?.UnclaimedDays ?? 0,
            UnclaimedMerit: pending?.TotalMerit ?? 0,
            GrantEndDayIndex: state?.DailyMailGrantEndDayIndex ?? 0,
            ClaimSeq: state?.DailyMailClaimSeq ?? 0);
    }
}
