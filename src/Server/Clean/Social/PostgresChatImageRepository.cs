using Npgsql;

namespace Server.Clean.Social;

/// <summary>传音会员图床托管账本单条记录。</summary>
public sealed record ChatImageUploadRecord(
    string Sha256,
    long BeeImgPhotoId,
    string PublicUrl,
    int SizeBytes,
    string Mime,
    Guid UploaderPlayerId,
    DateTimeOffset UploadedAt);

/// <summary>单玩家传音会员上传三层频控裁决结果。</summary>
public sealed record ChatImageRateLimitDecision(
    bool Allowed,
    string? ExceededWindow = null,
    int Limit = 0,
    int RetryAfterSeconds = 0);

/// <summary>月卡会员传音图床配额账本与频控存储抽象。</summary>
public interface IChatImageUploadStore
{
    /// <summary>判定指定玩家在给定时刻是否处于有效月卡（太初月令）期内。</summary>
    Task<bool> IsMonthlyCardActiveAsync(Guid playerId, DateTimeOffset now, CancellationToken ct = default);

    /// <summary>在单玩家串行锁内校验 5/分、60/时、120/天 三层限流；全部放行时原子写入本次上传事件。</summary>
    Task<ChatImageRateLimitDecision> TryConsumeRateLimitAsync(
        Guid playerId,
        DateTimeOffset now,
        int maxPerMinute,
        int maxPerHour,
        int maxPerDay,
        CancellationToken ct = default);

    /// <summary>按图片二进制 SHA-256 检索全服已托管记录（用于去重复用）。</summary>
    Task<ChatImageUploadRecord?> FindBySha256Async(string sha256, CancellationToken ct = default);

    /// <summary>登记或刷新一条托管上传账本记录，返回被覆盖前的旧图床照片 ID（首次写入返回 null）。</summary>
    Task<long?> UpsertUploadAsync(ChatImageUploadRecord record, CancellationToken ct = default);

    /// <summary>按上传时间升序挑选超出 <paramref name="quotaBytes"/> 需要 FIFO 淘汰至 <paramref name="targetBytes"/> 的最早批次。</summary>
    Task<IReadOnlyList<ChatImageUploadRecord>> SelectEvictionBatchAsync(
        long quotaBytes,
        long targetBytes,
        string? excludeSha256,
        int maxBatchSize,
        CancellationToken ct = default);

    /// <summary>当图床侧意外报告空间不足时，按上传时间升序挑选至少可释放 <paramref name="minBytesToFree"/> 字节的最早批次。</summary>
    Task<IReadOnlyList<ChatImageUploadRecord>> SelectOldestBatchAsync(
        long minBytesToFree,
        string? excludeSha256,
        int maxBatchSize,
        CancellationToken ct = default);

    /// <summary>批量从账本删除已淘汰（或强制重传替换）的记录。</summary>
    Task DeleteBySha256sAsync(IReadOnlyCollection<string> sha256s, CancellationToken ct = default);

    /// <summary>统计当前传音相册账本总字节数与图片总数。</summary>
    Task<(long TotalBytes, int TotalCount)> GetUsageAsync(CancellationToken ct = default);
}

/// <summary>
/// 月卡会员传音表情包托管 PostgreSQL 仓储：
/// - 实时联查 <c>game.player_projection</c> 与 <c>game.player_monthly_cards</c> 裁决有效月卡，零八分段解码开销；
/// - 使用 <c>social.chat_image_upload_events</c> + 事务建议锁（域 31）持久化三层上传频控，避免重启绕过；
/// - 使用 <c>social.chat_image_uploads</c> 实现全服 <c>sha256</c> 去重与按 <c>uploaded_at ASC</c> 的 200 MB FIFO 淘汰。
/// </summary>
public sealed class PostgresChatImageRepository(NpgsqlDataSource dataSource) : IChatImageUploadStore
{
    private const int RateLimitAdvisoryLockDomain = 31;

    /// <inheritdoc />
    public async Task<bool> IsMonthlyCardActiveAsync(Guid playerId, DateTimeOffset now, CancellationToken ct = default)
    {
        if (playerId == Guid.Empty) return false;
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT GREATEST(
                COALESCE((SELECT monthly_card_expires_at FROM game.player_projection WHERE player_id = $1), '-infinity'::timestamptz),
                COALESCE((SELECT expires_at FROM game.player_monthly_cards WHERE player_id = $1), '-infinity'::timestamptz)
            ) > $2;
            """, conn);
        cmd.Parameters.AddWithValue(playerId);
        cmd.Parameters.AddWithValue(now);
        var result = await cmd.ExecuteScalarAsync(ct).ConfigureAwait(false);
        return result is true;
    }

    /// <inheritdoc />
    public async Task<ChatImageRateLimitDecision> TryConsumeRateLimitAsync(
        Guid playerId,
        DateTimeOffset now,
        int maxPerMinute,
        int maxPerHour,
        int maxPerDay,
        CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var tx = await conn.BeginTransactionAsync(ct).ConfigureAwait(false);

        await using (var lockCmd = new NpgsqlCommand(
            "SELECT pg_advisory_xact_lock($1, hashtext($2));", conn, tx))
        {
            lockCmd.Parameters.AddWithValue(RateLimitAdvisoryLockDomain);
            lockCmd.Parameters.AddWithValue(playerId.ToString("N"));
            await lockCmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        var dayCutoff = now - TimeSpan.FromDays(1);
        await using (var pruneCmd = new NpgsqlCommand("""
            DELETE FROM social.chat_image_upload_events
            WHERE player_id = $1 AND uploaded_at < $2;
            """, conn, tx))
        {
            pruneCmd.Parameters.AddWithValue(playerId);
            pruneCmd.Parameters.AddWithValue(dayCutoff);
            await pruneCmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        var recentTimestamps = new List<DateTimeOffset>();
        await using (var selectCmd = new NpgsqlCommand("""
            SELECT uploaded_at
            FROM social.chat_image_upload_events
            WHERE player_id = $1 AND uploaded_at >= $2
            ORDER BY uploaded_at ASC;
            """, conn, tx))
        {
            selectCmd.Parameters.AddWithValue(playerId);
            selectCmd.Parameters.AddWithValue(dayCutoff);
            await using var reader = await selectCmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
            while (await reader.ReadAsync(ct).ConfigureAwait(false))
            {
                recentTimestamps.Add(reader.GetFieldValue<DateTimeOffset>(0));
            }
        }

        var decision = EvaluateRateLimit(recentTimestamps, now, maxPerMinute, maxPerHour, maxPerDay);
        if (!decision.Allowed)
        {
            await tx.CommitAsync(ct).ConfigureAwait(false);
            return decision;
        }

        await using (var insertCmd = new NpgsqlCommand("""
            INSERT INTO social.chat_image_upload_events (player_id, uploaded_at)
            VALUES ($1, $2);
            """, conn, tx))
        {
            insertCmd.Parameters.AddWithValue(playerId);
            insertCmd.Parameters.AddWithValue(now);
            await insertCmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
        }

        await tx.CommitAsync(ct).ConfigureAwait(false);
        return decision;
    }

    /// <summary>基于升序排列的近 24 小时事件时间戳评估分钟/小时/日三层滑动窗口限流。</summary>
    internal static ChatImageRateLimitDecision EvaluateRateLimit(
        IReadOnlyList<DateTimeOffset> ascendingTimestamps,
        DateTimeOffset now,
        int maxPerMinute,
        int maxPerHour,
        int maxPerDay)
    {
        var minuteCutoff = now - TimeSpan.FromMinutes(1);
        var hourCutoff = now - TimeSpan.FromHours(1);
        var dayCutoff = now - TimeSpan.FromDays(1);

        int minuteCount = 0, hourCount = 0, dayCount = 0;
        DateTimeOffset? oldestMinute = null, oldestHour = null, oldestDay = null;

        for (var i = 0; i < ascendingTimestamps.Count; i++)
        {
            var ts = ascendingTimestamps[i];
            if (ts >= dayCutoff)
            {
                dayCount++;
                oldestDay ??= ts;
            }
            if (ts >= hourCutoff)
            {
                hourCount++;
                oldestHour ??= ts;
            }
            if (ts >= minuteCutoff)
            {
                minuteCount++;
                oldestMinute ??= ts;
            }
        }

        if (minuteCount >= maxPerMinute)
        {
            var retry = ComputeRetrySeconds(oldestMinute ?? now, TimeSpan.FromMinutes(1), now);
            return new ChatImageRateLimitDecision(false, "minute", maxPerMinute, retry);
        }
        if (hourCount >= maxPerHour)
        {
            var retry = ComputeRetrySeconds(oldestHour ?? now, TimeSpan.FromHours(1), now);
            return new ChatImageRateLimitDecision(false, "hour", maxPerHour, retry);
        }
        if (dayCount >= maxPerDay)
        {
            var retry = ComputeRetrySeconds(oldestDay ?? now, TimeSpan.FromDays(1), now);
            return new ChatImageRateLimitDecision(false, "day", maxPerDay, retry);
        }

        return new ChatImageRateLimitDecision(true);
    }

    private static int ComputeRetrySeconds(DateTimeOffset oldestInWindow, TimeSpan window, DateTimeOffset now)
    {
        var remaining = (oldestInWindow + window - now).TotalSeconds;
        return Math.Max(1, (int)Math.Ceiling(remaining));
    }

    /// <inheritdoc />
    public async Task<ChatImageUploadRecord?> FindBySha256Async(string sha256, CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT sha256, beeimg_photo_id, public_url, size_bytes, mime, uploader_player_id, uploaded_at
            FROM social.chat_image_uploads
            WHERE sha256 = $1;
            """, conn);
        cmd.Parameters.AddWithValue(sha256);
        await using var reader = await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        if (!await reader.ReadAsync(ct).ConfigureAwait(false)) return null;
        return ReadUploadRecord(reader);
    }

    /// <inheritdoc />
    public async Task<long?> UpsertUploadAsync(ChatImageUploadRecord record, CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            WITH prev AS (
                SELECT beeimg_photo_id
                FROM social.chat_image_uploads
                WHERE sha256 = $1
                FOR UPDATE
            ),
            upserted AS (
                INSERT INTO social.chat_image_uploads
                    (sha256, beeimg_photo_id, public_url, size_bytes, mime, uploader_player_id, uploaded_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (sha256) DO UPDATE SET
                    beeimg_photo_id = EXCLUDED.beeimg_photo_id,
                    public_url = EXCLUDED.public_url,
                    size_bytes = EXCLUDED.size_bytes,
                    mime = EXCLUDED.mime,
                    uploader_player_id = EXCLUDED.uploader_player_id,
                    uploaded_at = EXCLUDED.uploaded_at
                RETURNING beeimg_photo_id
            )
            SELECT prev.beeimg_photo_id
            FROM upserted
            LEFT JOIN prev ON true;
            """, conn);
        cmd.Parameters.AddWithValue(record.Sha256);
        cmd.Parameters.AddWithValue(record.BeeImgPhotoId);
        cmd.Parameters.AddWithValue(record.PublicUrl);
        cmd.Parameters.AddWithValue(record.SizeBytes);
        cmd.Parameters.AddWithValue(record.Mime);
        cmd.Parameters.AddWithValue(record.UploaderPlayerId);
        cmd.Parameters.AddWithValue(record.UploadedAt);
        var scalar = await cmd.ExecuteScalarAsync(ct).ConfigureAwait(false);
        return scalar is long oldPhotoId ? oldPhotoId : null;
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<ChatImageUploadRecord>> SelectEvictionBatchAsync(
        long quotaBytes,
        long targetBytes,
        string? excludeSha256,
        int maxBatchSize,
        CancellationToken ct = default)
    {
        var (totalBytes, _) = await GetUsageAsync(ct).ConfigureAwait(false);
        if (totalBytes <= quotaBytes)
            return [];

        var effectiveTarget = Math.Min(targetBytes, quotaBytes);
        var minBytesToFree = Math.Max(1L, totalBytes - effectiveTarget);
        return await SelectOldestBatchAsync(minBytesToFree, excludeSha256, maxBatchSize, ct).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<ChatImageUploadRecord>> SelectOldestBatchAsync(
        long minBytesToFree,
        string? excludeSha256,
        int maxBatchSize,
        CancellationToken ct = default)
    {
        if (minBytesToFree <= 0 || maxBatchSize <= 0) return [];

        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT sha256, beeimg_photo_id, public_url, size_bytes, mime, uploader_player_id, uploaded_at
            FROM social.chat_image_uploads
            WHERE ($1::text IS NULL OR sha256 <> $1)
            ORDER BY uploaded_at ASC, sha256 ASC
            LIMIT $2;
            """, conn);
        cmd.Parameters.AddWithValue((object?)excludeSha256 ?? DBNull.Value);
        cmd.Parameters.AddWithValue(maxBatchSize);

        var selected = new List<ChatImageUploadRecord>();
        long freed = 0;
        await using var reader = await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        while (await reader.ReadAsync(ct).ConfigureAwait(false))
        {
            var row = ReadUploadRecord(reader);
            selected.Add(row);
            freed += row.SizeBytes;
            if (freed >= minBytesToFree) break;
        }
        return selected;
    }

    /// <inheritdoc />
    public async Task DeleteBySha256sAsync(IReadOnlyCollection<string> sha256s, CancellationToken ct = default)
    {
        if (sha256s.Count == 0) return;
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            DELETE FROM social.chat_image_uploads
            WHERE sha256 = ANY($1);
            """, conn);
        cmd.Parameters.AddWithValue(sha256s.ToArray());
        await cmd.ExecuteNonQueryAsync(ct).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public async Task<(long TotalBytes, int TotalCount)> GetUsageAsync(CancellationToken ct = default)
    {
        await using var conn = await dataSource.OpenConnectionAsync(ct).ConfigureAwait(false);
        await using var cmd = new NpgsqlCommand("""
            SELECT COALESCE(SUM(size_bytes)::bigint, 0), COUNT(*)::integer
            FROM social.chat_image_uploads;
            """, conn);
        await using var reader = await cmd.ExecuteReaderAsync(ct).ConfigureAwait(false);
        if (!await reader.ReadAsync(ct).ConfigureAwait(false)) return (0, 0);
        return (reader.GetInt64(0), reader.GetInt32(1));
    }

    private static ChatImageUploadRecord ReadUploadRecord(NpgsqlDataReader reader) => new(
        Sha256: reader.GetString(0).Trim(),
        BeeImgPhotoId: reader.GetInt64(1),
        PublicUrl: reader.GetString(2),
        SizeBytes: reader.GetInt32(3),
        Mime: reader.GetString(4),
        UploaderPlayerId: reader.GetGuid(5),
        UploadedAt: reader.GetFieldValue<DateTimeOffset>(6));
}
