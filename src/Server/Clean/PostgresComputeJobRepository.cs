namespace Server.Clean;

/// <summary>冷挂机任务入队结果。</summary>
public enum ComputeEnqueueResult : byte
{
    /// <summary>新任务行已插入。</summary>
    Inserted,
    /// <summary>已存在 pending 行，目标时间与输入载荷已就地刷新。</summary>
    Refreshed,
    /// <summary>已存在 leased/终态同键行，本次入队被跳过。</summary>
    SkippedExisting,
    /// <summary>玩家由会话推进或仍有待消费份额，不允许个人冷算。</summary>
    SkippedParticipation,
    /// <summary>同名 dead 终态行已原地复活：job_id 由（玩家,目标时刻）派生无法换号，
    /// 死行不复活会让真实欠债玩家永久卡死。</summary>
    Resurrected
}

/// <summary>派发器领取到的一条冷挂机任务。</summary>
/// <param name="JobId">任务唯一标识。</param>
/// <param name="PlayerId">玩家唯一标识。</param>
/// <param name="TargetTime">目标模拟时刻。</param>
/// <param name="InputPayload">序列化的 compute.v1 任务请求。</param>
/// <param name="Attempts">已领取次数（含本次）。</param>
/// <param name="LeaseToken">本批租约令牌。</param>
public sealed record ComputeJobClaim(
    Guid JobId,
    Guid PlayerId,
    DateTimeOffset TargetTime,
    byte[] InputPayload,
    int Attempts,
    Guid LeaseToken);

/// <summary>离线挂机批算扫描选中的玩家候选。</summary>
/// <param name="PlayerId">玩家唯一标识。</param>
/// <param name="OfflineSince">投影中的离线锚点；收益封顶边界取该值 + OfflineIdleLimit。</param>
/// <param name="LastSimulatedAt">提交头中的已结算模拟时刻；批算欠债的判定口径。</param>
public sealed record ColdPlayerCandidate(Guid PlayerId, DateTimeOffset OfflineSince, DateTimeOffset LastSimulatedAt, DateTimeOffset? MonthlyCardExpiresAt = null);

/// <summary>
/// compute_jobs.output_payload 的持久化口径：完结任务的摘要证据。
/// 不再整存节点 result JSON（其中 sections 含全量 base64 载荷，单任务存储放大 ~2.3 倍）；
/// 只保留 jobId/玩家/版本对/应用结局/推进指标与错误信息，诊断口径不变。
/// </summary>
/// <param name="JobId">任务唯一标识。</param>
/// <param name="PlayerId">玩家唯一标识。</param>
/// <param name="SourceStateVersion">任务发起时的提交头版本。</param>
/// <param name="TargetStateVersion">推进后的目标版本。</param>
/// <param name="Outcome">结果落库结局（Applied/StaleVersion/MissingPlayer）。</param>
/// <param name="AssetDeltaCount">随结果入账的资产增量行数（compute.v2；空推进或被丢弃时为 0）。</param>
/// <param name="Metrics">节点回传的推进计算指标。</param>
/// <param name="ErrorCode">节点回传的错误码（成功结果通常为 null）。</param>
/// <param name="ErrorMessage">节点回传的错误消息（成功结果通常为 null）。</param>
public sealed record ComputeJobOutputSummary(
    Guid JobId,
    Guid PlayerId,
    long SourceStateVersion,
    long TargetStateVersion,
    string Outcome,
    int AssetDeltaCount,
    ComputeAdvanceMetrics? Metrics,
    string? ErrorCode,
    string? ErrorMessage);

/// <summary>
/// platform.compute_jobs 的 PostgreSQL 实现：冷挂机任务的生产、租约领取与终态回写。
/// 单开任务约束由部分唯一索引 ux_compute_jobs_open 保证；终态行不参与唯一约束，
/// 保留诊断窗口后由 retention worker 按 status+updated_at 清理。
/// </summary>
public sealed class PostgresComputeJobRepository(NpgsqlDataSource dataSource)
{
    private volatile TaskCompletionSource _jobAvailable = new(TaskCreationOptions.RunContinuationsAsynchronously);

    /// <summary>新任务入队信号：供派发器/本地执行器在无任务时免等待轮询间隔立即唤醒。</summary>
    public Task JobAvailableSignal => _jobAvailable.Task;

    private void NotifyJobAvailable()
    {
        var current = _jobAvailable;
        if (!current.Task.IsCompleted)
        {
            current.TrySetResult();
            _jobAvailable = new(TaskCreationOptions.RunContinuationsAsynchronously);
        }
    }
    /// <summary>
    /// 由玩家与目标时刻派生确定性 job_id。
    /// 同一玩家同一目标时刻的重复入队在主键上自然去重；目标时刻变化后派生新 id，不与历史终态行冲突。
    /// </summary>
    public static Guid DeriveJobId(Guid playerId, long targetUnixMilliseconds)
    {
        Span<byte> buffer = stackalloc byte[24];
        playerId.TryWriteBytes(buffer);
        BitConverter.TryWriteBytes(buffer[16..], targetUnixMilliseconds);
        var bytes = SHA256.HashData(buffer).AsSpan(0, 16).ToArray();
        // 打上 v5 风格 version/variant 位，仅作语义标识，不影响唯一性。
        bytes[6] = (byte)((bytes[6] & 0x0F) | 0x50);
        bytes[8] = (byte)((bytes[8] & 0x3F) | 0x80);
        return new Guid(bytes);
    }

    /// <summary>
    /// 入队一个冷挂机任务。同一玩家已有 pending 行时就地刷新目标时间与载荷；
    /// 已有 leased（在飞或失联租约）行时不打扰，等待派发器重租或完成；
    /// job_id 撞上终态历史行时：succeeded 视为等价任务已登记直接跳过，
    /// dead 行原地复活为 pending（attempts 清零、按 deadRetryDelay 设重试闸门）——
    /// job_id 由（玩家,目标时刻）确定性派生无法换号，死行不复活会让真实欠债玩家永久卡死。
    /// </summary>
    public async ValueTask<ComputeEnqueueResult> EnqueueAsync(
        Guid playerId,
        DateTimeOffset targetTime,
        ReadOnlyMemory<byte> inputPayload,
        TimeSpan deadRetryDelay = default,
        CancellationToken cancellationToken = default)
    {
        if (playerId == Guid.Empty || inputPayload.IsEmpty || inputPayload.Length > 4 * 1024 * 1024)
            throw new ArgumentException("冷挂机任务入队参数无效。");
        var jobId = DeriveJobId(playerId, targetTime.ToUnixTimeMilliseconds());
        var now = DateTimeOffset.UtcNow;

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        // 扫描与入队之间可能开场：先与会话交付共用身份行锁，再在当前快照复核。
        await using (var identity = new NpgsqlCommand("SELECT player_id FROM identity.players WHERE player_id = $1 FOR UPDATE", connection, transaction))
        {
            identity.Parameters.AddWithValue(playerId);
            await identity.ExecuteScalarAsync(cancellationToken);
        }
        await using (var participation = new NpgsqlCommand("""
            SELECT EXISTS (
                SELECT 1 FROM social.party_sessions s
                WHERE s.ended_at IS NULL AND s.spec @> jsonb_build_object(
                    'members', jsonb_build_array(jsonb_build_object('playerId', $1::uuid::text))))
                OR EXISTS (
                    SELECT 1 FROM social.party_session_inbox i
                    WHERE i.player_id = $1 AND i.consumed_at IS NULL)
            """, connection, transaction))
        {
            participation.Parameters.AddWithValue(playerId);
            if (await participation.ExecuteScalarAsync(cancellationToken) is true)
                return ComputeEnqueueResult.SkippedParticipation;
        }

        // 同一确定性 job_id 若已存在（终态历史行或他人并发插入）：succeeded/进行中行直接跳过；
        // dead 终态行原地复活——载荷随本次冻结输入刷新，重试闸门防毒任务每轮空转。
        // 必须先于 pending 刷新检查，否则刷新 job_id 时会与终态行撞主键。
        await using (var exists = new NpgsqlCommand("""
            SELECT status FROM platform.compute_jobs WHERE job_id = $1
            """, connection, transaction))
        {
            exists.Parameters.Add(new NpgsqlParameter { Value = jobId });
            if (await exists.ExecuteScalarAsync(cancellationToken) is string existingStatus)
            {
                if (!string.Equals(existingStatus, "dead", StringComparison.Ordinal)
                    || !await TryResurrectDeadJobAsync(connection, transaction, jobId, playerId,
                        targetTime, inputPayload, now.Add(deadRetryDelay), now, cancellationToken))
                {
                    await transaction.CommitAsync(cancellationToken);
                    return ComputeEnqueueResult.SkippedExisting;
                }
                await transaction.CommitAsync(cancellationToken);
                NotifyJobAvailable();
                return ComputeEnqueueResult.Resurrected;
            }
        }

        // 已存在的 pending 行直接刷新为最新输入，并重置重试计数与退避窗口使新任务立即恢复可领状态。
        await using (var refresh = new NpgsqlCommand("""
            UPDATE platform.compute_jobs
            SET job_id = $2, target_time = $3, input_payload = $4, updated_at = $5,
                attempts = 0, next_attempt_at = NULL, last_error = NULL
            WHERE player_id = $1 AND status = 'pending'
            """, connection, transaction))
        {
            refresh.Parameters.Add(new NpgsqlParameter { Value = playerId });
            refresh.Parameters.Add(new NpgsqlParameter { Value = jobId });
            refresh.Parameters.Add(new NpgsqlParameter { Value = targetTime });
            refresh.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = inputPayload });
            refresh.Parameters.Add(new NpgsqlParameter { Value = now });
            if (await refresh.ExecuteNonQueryAsync(cancellationToken) > 0)
            {
                await transaction.CommitAsync(cancellationToken);
                NotifyJobAvailable();
                return ComputeEnqueueResult.Refreshed;
            }
        }

        // 目标时刻推进使 job_id 变化时，按玩家维度原地复用/复活已有 dead 终态行：
        // 避免毒丸或批量失败玩家在每次新目标时刻到来时无限堆积 dead 行；
        // 若连续判死次数达到 5 次，则强制进入 24 小时冷却门控，阻止坏存档无限死复循环。
        Guid? existingDeadJobId = null;
        DateTimeOffset deadUpdatedAt = default;
        var deadCount = 0;
        await using (var findDead = new NpgsqlCommand("""
            SELECT job_id, updated_at, dead_count
            FROM platform.compute_jobs
            WHERE player_id = $1 AND status = 'dead'
            ORDER BY updated_at DESC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
            """, connection, transaction))
        {
            findDead.Parameters.Add(new NpgsqlParameter { Value = playerId });
            await using var reader = await findDead.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                existingDeadJobId = reader.GetGuid(0);
                deadUpdatedAt = reader.GetFieldValue<DateTimeOffset>(1);
                deadCount = reader.GetInt32(2);
            }
        }
        if (existingDeadJobId is { } deadJobId)
        {
            var effectiveDelay = deadCount >= 5 && deadRetryDelay < TimeSpan.FromHours(24)
                ? TimeSpan.FromHours(24)
                : deadRetryDelay;
            var retryAt = effectiveDelay > TimeSpan.Zero ? deadUpdatedAt.Add(effectiveDelay) : DateTimeOffset.MinValue;
            DateTimeOffset? nextAttemptAt = retryAt > now ? retryAt : null;
            await using var reuseDead = new NpgsqlCommand("""
                UPDATE platform.compute_jobs
                SET job_id = $2,
                    status = 'pending',
                    attempts = 0,
                    lease_until = NULL,
                    lease_token = NULL,
                    next_attempt_at = $3,
                    input_payload = $4,
                    output_payload = NULL,
                    target_time = $5,
                    updated_at = $6
                WHERE job_id = $1 AND status = 'dead'
                """, connection, transaction);
            reuseDead.Parameters.Add(new NpgsqlParameter { Value = deadJobId });
            reuseDead.Parameters.Add(new NpgsqlParameter { Value = jobId });
            reuseDead.Parameters.Add(new NpgsqlParameter
            {
                NpgsqlDbType = NpgsqlDbType.TimestampTz,
                Value = (object?)nextAttemptAt ?? DBNull.Value
            });
            reuseDead.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = inputPayload });
            reuseDead.Parameters.Add(new NpgsqlParameter { Value = targetTime });
            reuseDead.Parameters.Add(new NpgsqlParameter { Value = now });
            int reused;
            try
            {
                reused = await reuseDead.ExecuteNonQueryAsync(cancellationToken);
            }
            catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UniqueViolation)
            {
                await transaction.RollbackAsync(CancellationToken.None);
                return ComputeEnqueueResult.SkippedExisting;
            }
            if (reused > 0)
            {
                await transaction.CommitAsync(cancellationToken);
                if (nextAttemptAt is null) NotifyJobAvailable();
                return ComputeEnqueueResult.Resurrected;
            }
        }
        await using (var insert = new NpgsqlCommand("""
            INSERT INTO platform.compute_jobs
                (job_id, player_id, target_time, status, input_payload, output_payload,
                 lease_until, lease_token, next_attempt_at, last_error, attempts, updated_at, created_at)
            VALUES ($1, $2, $3, 'pending', $4, NULL, NULL, NULL, NULL, NULL, 0, $5, $5)
            ON CONFLICT (player_id) WHERE status IN ('pending', 'leased') DO NOTHING
            """, connection, transaction))
        {
            insert.Parameters.Add(new NpgsqlParameter { Value = jobId });
            insert.Parameters.Add(new NpgsqlParameter { Value = playerId });
            insert.Parameters.Add(new NpgsqlParameter { Value = targetTime });
            insert.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = inputPayload });
            insert.Parameters.Add(new NpgsqlParameter { Value = now });
            int inserted;
            try
            {
                inserted = await insert.ExecuteNonQueryAsync(cancellationToken);
            }
            catch (PostgresException exception) when (exception.SqlState == PostgresErrorCodes.UniqueViolation)
            {
                // 并发事务在同一快照检查后插入了相同 job_id/玩家未完结行：按已存在处理。
                await transaction.RollbackAsync(CancellationToken.None);
                return ComputeEnqueueResult.SkippedExisting;
            }
            await transaction.CommitAsync(cancellationToken);
            if (inserted > 0)
            {
                NotifyJobAvailable();
                return ComputeEnqueueResult.Inserted;
            }
            return ComputeEnqueueResult.SkippedExisting;
        }
    }

    /// <summary>
    /// dead 终态行原地复活：保留 job_id 与 last_error 诊断，载荷刷新为本次冻结输入，
    /// attempts 清零、租约字段清空、next_attempt_at 设为 nextAttemptAt 重试闸门。
    /// 仅当行仍是 dead 时生效（并发下其他写者已接管则不打扰）。
    /// </summary>
    private static async ValueTask<bool> TryResurrectDeadJobAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction,
        Guid jobId, Guid playerId, DateTimeOffset targetTime,
        ReadOnlyMemory<byte> inputPayload, DateTimeOffset nextAttemptAt, DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            UPDATE platform.compute_jobs
            SET status = 'pending', attempts = 0,
                lease_until = NULL, lease_token = NULL,
                next_attempt_at = CASE WHEN dead_count >= 5 THEN GREATEST($3, updated_at + interval '24 hours') ELSE $3 END,
                input_payload = $4, output_payload = NULL,
                target_time = $5, updated_at = $6
            WHERE job_id = $1 AND player_id = $2 AND status = 'dead'
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = jobId });
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = nextAttemptAt });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = inputPayload });
        command.Parameters.Add(new NpgsqlParameter { Value = targetTime });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }
    /// <summary>
    /// 原子领取到期任务：pending 行须到点且 pending 时长超过 minPendingAge（节点溢出阈值；
    /// 本地执行器传 TimeSpan.Zero 即领），过重试闸门；租约已过期的 leased 孤儿行不受影响。
    /// </summary>
    public async ValueTask<IReadOnlyList<ComputeJobClaim>> ClaimDueAsync(
        int maxRows,
        TimeSpan lease,
        TimeSpan minPendingAge,
        CancellationToken cancellationToken = default)
    {
        if (maxRows <= 0) return [];
        var now = DateTimeOffset.UtcNow;
        var pendingCutoff = now.Subtract(minPendingAge);
        var leaseUntil = now.Add(lease);
        var leaseToken = Guid.NewGuid();
        var claimed = new List<ComputeJobClaim>(maxRows);

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            WITH candidates AS (
                SELECT job_id
                FROM platform.compute_jobs
                WHERE (status = 'pending' AND target_time <= $5
                       AND (next_attempt_at IS NULL OR next_attempt_at <= $1))
                   OR (status = 'leased' AND lease_until < $1)
                ORDER BY target_time
                FOR UPDATE SKIP LOCKED
                LIMIT $2
            )
            UPDATE platform.compute_jobs AS j
            SET status = 'leased', lease_until = $3, lease_token = $4,
                attempts = j.attempts + 1, updated_at = $1
            FROM candidates AS c
            WHERE j.job_id = c.job_id
            RETURNING j.job_id, j.player_id, j.target_time, j.input_payload, j.attempts
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        command.Parameters.Add(new NpgsqlParameter { Value = maxRows });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseUntil });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { Value = pendingCutoff });
        await using (var reader = await command.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                claimed.Add(new ComputeJobClaim(
                    reader.GetGuid(0),
                    reader.GetGuid(1),
                    reader.GetFieldValue<DateTimeOffset>(2),
                    reader.GetFieldValue<byte[]>(3),
                    reader.GetInt32(4),
                    leaseToken));
            }
        }
        await transaction.CommitAsync(cancellationToken);
        return claimed;
    }

    /// <summary>任务完结 UPDATE 的唯一口径：自动提交与并入调用方事务两条路径共用。</summary>
    private const string CompleteSql = """
        UPDATE platform.compute_jobs
        SET status = 'succeeded', output_payload = $3,
            lease_until = NULL, lease_token = NULL, last_error = NULL, updated_at = now()
        WHERE job_id = $1 AND lease_token = $2 AND status = 'leased'
        """;

    /// <summary>标记任务成功并保存节点输出摘要；租约令牌不匹配时返回 false。</summary>
    public async ValueTask<bool> CompleteAsync(
        Guid jobId,
        Guid leaseToken,
        ReadOnlyMemory<byte> outputPayload,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand(CompleteSql, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = jobId });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = outputPayload });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>
    /// 在调用方事务内标记任务成功；供 <see cref="ComputeDispatcherWorker"/> 把
    /// 「section 落库 + 任务完结」并入同一事务提交。租约令牌不匹配返回 false。
    /// </summary>
    internal static async ValueTask<bool> CompleteInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid jobId,
        Guid leaseToken,
        ReadOnlyMemory<byte> outputPayload,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(CompleteSql, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = jobId });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = outputPayload });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>
    /// 标记任务失败。可重试时退回 pending 并按 retryAfter 设置重试闸门；
    /// 不可重试或领取次数已达上限时进入 dead 终态保留诊断窗口。
    /// </summary>
    public async ValueTask<bool> FailAsync(
        Guid jobId,
        Guid leaseToken,
        string error,
        bool retryable,
        TimeSpan retryAfter,
        int maxAttempts,
        CancellationToken cancellationToken = default)
    {
        var nextAttempt = DateTimeOffset.UtcNow.Add(retryAfter);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            UPDATE platform.compute_jobs
            SET status = CASE WHEN $4 OR attempts >= $5 THEN 'dead' ELSE 'pending' END,
                dead_count = CASE WHEN $4 OR attempts >= $5 THEN dead_count + 1 ELSE dead_count END,
                next_attempt_at = CASE WHEN $4 OR attempts >= $5 THEN next_attempt_at ELSE $6 END,
                lease_until = NULL, lease_token = NULL,
                last_error = left($3, 512), updated_at = now()
            WHERE job_id = $1 AND lease_token = $2 AND status = 'leased'
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = jobId });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { Value = error ?? "unknown" });
        command.Parameters.Add(new NpgsqlParameter { Value = !retryable });
        command.Parameters.Add(new NpgsqlParameter { Value = maxAttempts });
        command.Parameters.Add(new NpgsqlParameter { Value = nextAttempt });
        return await command.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    /// <summary>
    /// 按租约令牌释放一批指定任务：链路层失败时令牌下这些 leased 行退回 pending；
    /// 领取次数已达上限的行直接进 dead，避免坏任务被无限重取。
    /// </summary>
    /// <param name="leaseToken">本批租约令牌。</param>
    /// <param name="jobIds">待释放的任务集合；谓词仍带 lease_token 约束，防止误放他人行。</param>
    /// <param name="error">诊断错误信息。</param>
    /// <param name="retryAfter">本组任务的统一退避时长；不同 attempts 的任务由调用方分组后分别调用。</param>
    /// <param name="maxAttempts">最大领取次数。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    public async ValueTask<int> ReleaseLeaseAsync(
        Guid leaseToken,
        IReadOnlyCollection<Guid> jobIds,
        string error,
        TimeSpan retryAfter,
        int maxAttempts,
        CancellationToken cancellationToken = default)
    {
        var nextAttempt = DateTimeOffset.UtcNow.Add(retryAfter);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            UPDATE platform.compute_jobs
            SET status = CASE WHEN attempts >= $3 THEN 'dead' ELSE 'pending' END,
                dead_count = CASE WHEN attempts >= $3 THEN dead_count + 1 ELSE dead_count END,
                next_attempt_at = CASE WHEN attempts >= $3 THEN next_attempt_at ELSE $4 END,
                lease_until = NULL, lease_token = NULL,
                last_error = left($2, 512), updated_at = now()
            WHERE lease_token = $1 AND status = 'leased' AND job_id = ANY($5)
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { Value = error ?? "unknown" });
        command.Parameters.Add(new NpgsqlParameter { Value = maxAttempts });
        command.Parameters.Add(new NpgsqlParameter { Value = nextAttempt });
        command.Parameters.Add(new NpgsqlParameter { Value = jobIds.ToArray() });
        return await command.ExecuteNonQueryAsync(cancellationToken);
    }

    /// <summary>
    /// 将本地装批预算截断未实际下发的 leased 任务无损退回 pending：
    /// 回退本次领取递增的 attempts、不写错误诊断；按 retryDelay 可选设置短暂退避窗口
    /// 防止单节点装批全部溢出时 0ms 紧循环空转，并在无退避时唤醒其他可用节点。
    /// </summary>
    public async ValueTask<int> ReturnOverflowAsync(
        Guid leaseToken,
        IReadOnlyCollection<Guid> jobIds,
        TimeSpan retryDelay = default,
        CancellationToken cancellationToken = default)
    {
        if (jobIds.Count == 0) return 0;
        DateTimeOffset? nextAttemptAt = retryDelay > TimeSpan.Zero ? DateTimeOffset.UtcNow.Add(retryDelay) : null;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            UPDATE platform.compute_jobs
            SET status = 'pending',
                attempts = GREATEST(0, attempts - 1),
                lease_until = NULL,
                lease_token = NULL,
                next_attempt_at = COALESCE($3, next_attempt_at),
                updated_at = now()
            WHERE lease_token = $1 AND status = 'leased' AND job_id = ANY($2)
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { Value = jobIds.ToArray() });
        command.Parameters.Add(new NpgsqlParameter
        {
            NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.TimestampTz,
            Value = (object?)nextAttemptAt ?? DBNull.Value
        });
        var returned = await command.ExecuteNonQueryAsync(cancellationToken);
        if (returned > 0 && retryDelay <= TimeSpan.Zero) NotifyJobAvailable();
        return returned;
    }

    /// <summary>
    /// 采集 compute_jobs 队列积压快照：按状态聚合计数 + 立即可领取的到期积压 +
    /// 最老 pending 行积压年龄。单次往返，供运维面板/诊断端点使用。
    /// </summary>
    public async ValueTask<ComputeJobBacklog> GetBacklogAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT
                count(*) FILTER (WHERE status = 'pending'),
                count(*) FILTER (WHERE status = 'pending' AND target_time <= now()
                                 AND (next_attempt_at IS NULL OR next_attempt_at <= now())),
                count(*) FILTER (WHERE status = 'leased'),
                count(*) FILTER (WHERE status = 'succeeded'),
                count(*) FILTER (WHERE status = 'dead'),
                EXTRACT(EPOCH FROM (now() - min(target_time) FILTER (WHERE status = 'pending')))
            FROM platform.compute_jobs
            """, connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        if (!await reader.ReadAsync(cancellationToken))
            return new ComputeJobBacklog(0, 0, 0, 0, 0, null);
        return new ComputeJobBacklog(
            reader.GetInt64(0),
            reader.GetInt64(1),
            reader.GetInt64(2),
            reader.GetInt64(3),
            reader.GetInt64(4),
            await reader.IsDBNullAsync(5, cancellationToken) ? null : reader.GetDouble(5));
    }

    /// <summary>
    /// 从读模型投影筛选离线挂机批算候选：投影离线且携带离线锚点、提交头模拟欠债未到
    /// 收益边界（offline_since + OfflineIdleLimit）、距上次结算已满批算间隔或已到边界
    /// 仍有欠债（终末批）、未被运行时实例持有、无未完结任务、无活跃会话与待消费结算。
    /// 批目标 = min(now, offline_since + 48h)：欠债推进只补到边界，不再越过。
    /// 欠债判定两侧统一压到毫秒：提交头 last_simulated_at 由节点毫秒时钟写回，
    /// 与微秒精度边界差 &lt;1ms 属已结清，否则终末批玩家会被幻影欠债永久占住扫描窗口。
    /// 月卡尾段按离线锚点排除；灵田还需匹配含待刷盘写入的有效版本，行动变更后立即恢复复核。
    /// </summary>
    public async ValueTask<IReadOnlyList<ColdPlayerCandidate>> ScanColdPlayersAsync(
        TimeSpan batchInterval,
        int maxRows,
        CancellationToken cancellationToken = default,
        IReadOnlyCollection<KeyValuePair<Guid, DateTimeOffset>>? deferredOfflineAnchors = null,
        IReadOnlyCollection<(Guid PlayerId, DateTimeOffset OfflineSince, long StateVersion)>? deferredLingtian = null)
    {
        if (maxRows <= 0) return [];
        var now = DateTimeOffset.UtcNow;
        var result = new List<ColdPlayerCandidate>(maxRows);
        var hasDeferred = deferredOfflineAnchors is { Count: > 0 } || deferredLingtian is { Count: > 0 };
        var deferredExcludeSql = hasDeferred
            ? """
              AND NOT EXISTS (
                  SELECT 1 FROM unnest($4::uuid[], $5::timestamptz[], $6::bigint[]) AS def(pid, off_since, version)
                  WHERE def.pid = p.player_id AND def.off_since = p.offline_since
                    AND (def.version = 0 OR def.version = GREATEST(h.state_version, (
                        SELECT MAX(q.state_version) FROM platform.section_flush_queue q
                        WHERE q.player_id = def.pid AND q.status = 'pending'))))
              """
            : string.Empty;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand($"""
            SELECT p.player_id, p.offline_since, h.last_simulated_at, p.monthly_card_expires_at
            FROM game.player_projection p
            JOIN game.player_state_heads h ON h.player_id = p.player_id
            WHERE p.presence = 'offline'
              AND p.offline_since IS NOT NULL
              AND h.state_version > 0
              AND COALESCE(p.current_node_id, '') NOT LIKE 'node.zongmen.%'
              AND COALESCE(p.current_node_id, '') NOT LIKE 'node.dongfu.%'
              AND date_trunc('milliseconds', h.last_simulated_at) < LEAST(
                    date_trunc('milliseconds', $1),
                    date_trunc('milliseconds', p.offline_since + CASE WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since THEN interval '72 hours' ELSE interval '48 hours' END))
              AND (h.last_simulated_at <= $1 - $2
                    OR date_trunc('milliseconds', p.offline_since + CASE WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since THEN interval '72 hours' ELSE interval '48 hours' END) <= $1)
              AND NOT EXISTS (
                  SELECT 1 FROM game.player_runtime_leases l
                  WHERE l.player_id = p.player_id AND l.lease_until > $1)
              AND NOT EXISTS (
                  SELECT 1 FROM platform.compute_jobs j
                  WHERE j.player_id = p.player_id AND j.status IN ('pending', 'leased'))
              AND NOT EXISTS (
                  SELECT 1 FROM platform.compute_jobs s
                  WHERE s.player_id = p.player_id
                    AND s.status = 'succeeded'
                    AND date_trunc('milliseconds', s.target_time) >= date_trunc('milliseconds', LEAST($1, p.offline_since + CASE WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since THEN interval '72 hours' ELSE interval '48 hours' END))
                    AND p.offline_since + CASE WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since THEN interval '72 hours' ELSE interval '48 hours' END <= $1)
              AND NOT EXISTS (
                  SELECT 1 FROM platform.compute_jobs d
                  WHERE d.player_id = p.player_id
                    AND d.status = 'dead'
                    AND (d.updated_at > $1 - $2
                         OR (d.dead_count >= 5 AND d.updated_at > $1 - interval '24 hours')))
              AND NOT EXISTS (
                  SELECT 1 FROM social.party_sessions s
                  WHERE s.ended_at IS NULL AND s.spec @> jsonb_build_object(
                      'members', jsonb_build_array(jsonb_build_object('playerId', p.player_id::text))))
              AND NOT EXISTS (
                  SELECT 1 FROM social.party_session_inbox i
                  WHERE i.player_id = p.player_id AND i.consumed_at IS NULL)
            {deferredExcludeSql}
            ORDER BY h.last_simulated_at
            LIMIT $3
            """, connection);
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Interval, Value = batchInterval });
        command.Parameters.Add(new NpgsqlParameter { Value = maxRows });
        if (hasDeferred)
        {
            // 月卡尾段无需比较版本，0 不与已建档候选的正版本重合。
            var pairs = (deferredOfflineAnchors ?? [])
                .Select(p => (PlayerId: p.Key, OfflineSince: p.Value, StateVersion: 0L))
                .Concat(deferredLingtian ?? []).ToArray();
            command.Parameters.Add(new NpgsqlParameter
            {
                NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Uuid,
                Value = pairs.Select(p => p.PlayerId).ToArray()
            });
            command.Parameters.Add(new NpgsqlParameter
            {
                NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.TimestampTz,
                Value = pairs.Select(p => p.OfflineSince).ToArray()
            });
            command.Parameters.Add(new NpgsqlParameter
            {
                NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Bigint,
                Value = pairs.Select(p => p.StateVersion).ToArray()
            });
        }
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            result.Add(new ColdPlayerCandidate(
                reader.GetGuid(0),
                reader.GetFieldValue<DateTimeOffset>(1),
                reader.GetFieldValue<DateTimeOffset>(2),
                reader.IsDBNull(3) ? null : reader.GetFieldValue<DateTimeOffset>(3)));
        }
        return result;
    }
}
