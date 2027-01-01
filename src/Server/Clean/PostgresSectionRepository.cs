using System.Diagnostics;

namespace Server.Clean;

/// <summary>玩家 section 与追加式刷盘收件箱队列的 PostgreSQL 实现。</summary>
public sealed class PostgresSectionRepository(
    NpgsqlDataSource dataSource,
    ILogger<PostgresSectionRepository> logger) : IPlayerStateRepository
{
    /// <summary>刷盘队列行连续失败最大次数；超限后转入 dead 死信态，停止阻塞活跃队列。</summary>
    public const int MaxFlushAttempts = 12;

    // 每种分段只需保留最高死信的水位；同一 MVCC 快照中，用实际读到的生效载荷证明替代，不能只相信版本号。
    private const string DeadSectionWatermarkSql = """
        SELECT DISTINCT ON (q.player_id, q.section_kind) q.player_id, q.section_kind, q.state_version, q.queue_id
        FROM platform.section_flush_queue q
        WHERE q.player_id = ANY($1) AND q.status = 'dead'
          AND ($2::text IS NULL OR q.section_kind = $2)
        ORDER BY q.player_id, q.section_kind, q.state_version DESC, q.queue_id DESC
        """;

    private sealed record DeadSectionWatermark(Guid PlayerId, string Kind, long Version, long QueueId);

    private static void BindDeadSectionWatermark(NpgsqlParameterCollection parameters, Guid[] playerIds, string? sectionKind)
    {
        parameters.Add(new NpgsqlParameter { Value = playerIds });
        parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Text, Value = (object?)sectionKind ?? DBNull.Value });
    }

    private static async ValueTask<List<DeadSectionWatermark>> ReadDeadSectionWatermarksAsync(
        NpgsqlDataReader reader, CancellationToken cancellationToken)
    {
        var rows = new List<DeadSectionWatermark>();
        while (await reader.ReadAsync(cancellationToken))
            rows.Add(new(reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt64(3)));
        return rows;
    }

    private static async ValueTask<List<DeadSectionWatermark>> ReadDeadSectionWatermarksAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, Guid[] playerIds, string sectionKind,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand(DeadSectionWatermarkSql, connection, transaction);
        BindDeadSectionWatermark(command.Parameters, playerIds, sectionKind);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await ReadDeadSectionWatermarksAsync(reader, cancellationToken);
    }

    private static void VerifyDeadReplacement(DeadSectionWatermark dead, StoredSection? replacement)
    {
        var description = $"玩家分段存在未被有效替代的刷盘死信 player={dead.PlayerId:D} section={dead.Kind} version={dead.Version} queueId={dead.QueueId}。";
        if (replacement is null || replacement.StateVersion <= dead.Version)
            throw new InvalidDataException(description);
        try { VerifySectionPayload(replacement); }
        catch (InvalidDataException ex) { throw new InvalidDataException(description, ex); }
    }

    // 用既有编解码验证 schema、原始哈希以及 JSON；死信的替代证据不得依赖元数据自愈。
    internal static void VerifySectionPayload(StoredSection section)
    {
        try
        {
            var json = SectionCodec.Decode<JsonElement>(section);
            var expected = section.SectionKind is PlayerSectionKinds.ActionQueue or PlayerSectionKinds.Buffs
                ? JsonValueKind.Array : JsonValueKind.Object;
            if (json.ValueKind != expected)
                throw new InvalidDataException($"玩家分段 {section.SectionKind} JSON 形状无效。");
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException or IOException)
        {
            throw new InvalidDataException($"玩家分段 {section.SectionKind} 无法解压或反序列化。", ex);
        }
    }

    private static StoredSection ValidateAndRepairReadableSection(StoredSection section)
    {
        if (section.SchemaVersion != SectionCodec.CurrentSchemaVersion
            || !SectionCodec.TryRepairSection(section, out var corrected))
            throw new InvalidDataException($"玩家分段 {section.SectionKind} schema 或载荷无效。");
        return corrected ?? section;
    }

    private readonly LogThrottle _flushErrorLog = new(TimeSpan.FromMinutes(1));
    private readonly LogThrottle _derivedSectionIsolationLog = new(TimeSpan.FromMinutes(1));
    /// <summary>
    /// 加载玩家完整持久化状态：identity + 提交头 + 已落盘 section + 尚未落盘的 flush 队列行
    /// 在 RepeatableRead 快照内合并，队列中的较新版本覆盖旧快照；玩家不存在返回 null，
    /// 完整性/校验和不过抛 InvalidDataException。
    /// </summary>
    public async ValueTask<PlayerStateBundle?> LoadAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 头、section、action queue 和刷盘收件箱必须来自同一快照；
        // 否则 worker 恰好在读取中间提交会把旧 section 与新 head 拼成假状态。
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, cancellationToken);
        var bundle = await LoadInTransactionAsync(connection, transaction, playerId, cancellationToken, logger: logger);
        await transaction.CommitAsync(cancellationToken);
        return bundle;
    }

    /// <summary>在调用方的一致事务快照中加载有效头、全集分段与耐久队列；可按调用方需要跳过派生的行动队列读取。</summary>
    /// <param name="includeActionQueue">是否读取关系型行动队列并填充 Actions；冷提交只需持久化分段时可跳过。</param>
    /// <param name="logger">可选日志器：分段校验元数据自愈回写时记录 Warn。</param>
    internal static async ValueTask<PlayerStateBundle?> LoadInTransactionAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, Guid playerId, CancellationToken cancellationToken,
        bool includeActionQueue = true,
        List<AssetBalanceRecord>? balances = null,
        ILogger? logger = null)
    {
        // 必需数据与可选行动队列仍读取同一 RepeatableRead 快照；所需查询合并为一次批次往返。
        await using var batch = new NpgsqlBatch(connection) { Transaction = transaction };
        static NpgsqlBatchCommand ReadCommand(string sql, Guid id)
        {
            var command = new NpgsqlBatchCommand(sql);
            command.Parameters.Add(new NpgsqlParameter { Value = id });
            return command;
        }

        batch.BatchCommands.Add(ReadCommand("""
            SELECT player_id, account_id, display_name, created_at
            FROM identity.players WHERE player_id = $1 AND status = 1
            """, playerId));
        var deadWatermark = new NpgsqlBatchCommand(DeadSectionWatermarkSql);
        BindDeadSectionWatermark(deadWatermark.Parameters, [playerId], null);
        batch.BatchCommands.Add(deadWatermark);
        batch.BatchCommands.Add(ReadCommand("""
            SELECT player_id, state_version, schema_version, last_simulated_at,
                   game_data_fingerprint, checksum, updated_at
            FROM game.player_state_heads
            WHERE player_id = $1
            """, playerId));
        batch.BatchCommands.Add(ReadCommand("""
            SELECT player_id, section_kind, section_version, schema_version, codec,
                   payload, raw_bytes, checksum, updated_at
            FROM game.player_state_sections
            WHERE player_id = $1
            """, playerId));
        batch.BatchCommands.Add(ReadCommand("""
            SELECT queue_id, player_id, section_kind, state_version, schema_version, codec,
                   payload, raw_bytes, checksum, attempts, next_attempt_at,
                   updated_at, game_data_fingerprint, last_simulated_at, lease_token
            FROM platform.section_flush_queue
            WHERE player_id = $1 AND status = 'pending'
            ORDER BY state_version, section_kind
            """, playerId));
        if (includeActionQueue)
        {
            batch.BatchCommands.Add(ReadCommand("""
                SELECT player_id, slot, action_id, action_payload, action_version, status,
                       next_due_at, idempotency_key
                FROM game.player_action_queue
                WHERE player_id = $1 ORDER BY slot
                """, playerId));
        }
        if (balances is not null)
        {
            batch.BatchCommands.Add(ReadCommand("""
                SELECT player_id, asset_id, variant, quantity, version
                FROM economy.player_asset_balances
                WHERE player_id = $1 AND quantity > 0
                ORDER BY asset_id, variant
                """, playerId));
        }

        PlayerIdentity? identity = null;
        PlayerStateHead? head = null;
        var sections = new Dictionary<string, StoredSection>(StringComparer.Ordinal);
        var pendingSections = new List<FlushQueueItem>();
        var storedActions = new List<StoredAction>();
        List<DeadSectionWatermark> deadWatermarks;
        await using (var reader = await batch.ExecuteReaderAsync(cancellationToken))
        {
            if (await reader.ReadAsync(cancellationToken))
                identity = new PlayerIdentity(reader.GetGuid(0), reader.GetGuid(1), reader.GetString(2), reader.GetFieldValue<DateTimeOffset>(3));
            if (identity is null) return null;

            await reader.NextResultAsync(cancellationToken);
            deadWatermarks = await ReadDeadSectionWatermarksAsync(reader, cancellationToken);
            await reader.NextResultAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                head = new PlayerStateHead(
                    reader.GetGuid(0), reader.GetInt64(1), reader.GetInt32(2), reader.GetFieldValue<DateTimeOffset>(3),
                    reader.GetString(4), reader.GetString(5), reader.GetFieldValue<DateTimeOffset>(6));
            }

            await reader.NextResultAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                var section = new StoredSection(
                    reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt32(3), reader.GetString(4),
                    reader.GetFieldValue<byte[]>(5), reader.GetInt32(6), reader.GetString(7), reader.GetFieldValue<DateTimeOffset>(8));
                sections.Add(section.SectionKind, section);
            }

            await reader.NextResultAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                pendingSections.Add(new FlushQueueItem(
                    reader.GetInt64(0), reader.GetGuid(1), reader.GetString(2), reader.GetInt64(3), reader.GetInt32(4), reader.GetString(5),
                    reader.GetFieldValue<byte[]>(6), reader.GetInt32(7), reader.GetString(8), reader.GetFieldValue<DateTimeOffset>(11),
                    reader.GetInt32(9), reader.GetFieldValue<DateTimeOffset>(10), reader.IsDBNull(14) ? Guid.Empty : reader.GetGuid(14),
                    reader.GetString(12), reader.IsDBNull(13) ? null : reader.GetFieldValue<DateTimeOffset>(13)));
            }

            if (includeActionQueue)
            {
                await reader.NextResultAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    storedActions.Add(new StoredAction(
                        reader.GetGuid(0), reader.GetInt16(1), reader.GetString(2), reader.GetFieldValue<byte[]>(3),
                        reader.GetInt64(4), reader.GetString(5), reader.IsDBNull(6) ? null : reader.GetFieldValue<DateTimeOffset>(6),
                        reader.GetString(7)));
                }
            }
            if (balances is not null)
            {
                await reader.NextResultAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    balances.Add(new AssetBalanceRecord(
                        reader.GetGuid(0), reader.GetString(1), reader.GetString(2), reader.GetDouble(3), reader.GetInt64(4)));
                }
            }
        }

        if (head is null)
        {
            // 注册成功但尚未首次刷盘的玩家：用身份信息返回一个空 bundle，由运行时创建默认聚合。
            head = new PlayerStateHead(playerId, 0, SectionCodec.CurrentSchemaVersion, identity.CreatedAt, string.Empty, string.Empty, identity.CreatedAt);
        }

        foreach (var dead in deadWatermarks)
        {
            var persisted = sections.GetValueOrDefault(dead.Kind);
            var pending = pendingSections.Where(row => row.SectionKind == dead.Kind).MaxBy(row => (row.StateVersion, row.QueueId));
            VerifyDeadReplacement(dead, pending is not null && (persisted is null || pending.StateVersion > persisted.StateVersion)
                ? ToStoredSection(pending)
                : persisted);
        }

        // 先按已持久化提交头与已持久化 sections 验真：不能被后续待刷盘队列覆盖掩盖篡改的持久化头/分段。
        if (head.StateVersion > 0)
        {
            if (head.SchemaVersion != SectionCodec.CurrentSchemaVersion
                || sections.Count != PlayerSectionKinds.All.Count
                || PlayerSectionKinds.All.Any(kind => !sections.ContainsKey(kind))
                || sections.Values.Any(section => section.PlayerId != playerId || section.StateVersion > head.StateVersion))
                throw new InvalidDataException("玩家持久化 section 不完整或版本越界。");

            // 持久化分段校验元数据漂移自愈（仅针对载荷完好、校验元数据脱节的持久化行）：先修复元数据再核对持久化 head.Checksum。
            var persistedCorrections = new List<(StoredSection Section, long QueueId)>();
            foreach (var kind in sections.Keys.ToArray())
            {
                var section = sections[kind];
                var corrected = ValidateAndRepairReadableSection(section);
                if (ReferenceEquals(section, corrected)) continue;
                sections[kind] = corrected;
                persistedCorrections.Add((corrected, 0L));
            }

            var persistedChecksum = SectionCodec.ComputeHeadChecksum(sections.Values);
            if (!CryptographicOperations.FixedTimeEquals(
                    Encoding.ASCII.GetBytes(persistedChecksum),
                    Encoding.ASCII.GetBytes(head.Checksum)))
                throw new InvalidDataException("玩家持久化头校验和不匹配。");

            if (persistedCorrections.Count > 0)
            {
                await ApplyChecksumRepairsAsync(connection, transaction, playerId, persistedCorrections,
                    persistedChecksum, cancellationToken);
                logger?.LogWarning("玩家 {PlayerId} 的 {Count} 个持久化存档分段校验元数据漂移，已自愈回写：{Kinds}",
                    playerId, persistedCorrections.Count,
                    string.Join(',', persistedCorrections.Select(item => item.Section.SectionKind)));
                RuntimeInstrumentation.Count("persistence.section_checksum_repaired");
            }
        }

        // section 进入 durable 刷盘收件箱后，worker 可能尚未完成落库。
        // 加载必须把队列中的更新叠加到 game 表，否则进程在这段窗口崩溃会回退到旧快照。
        var pendingSources = new Dictionary<string, long>(StringComparer.Ordinal);
        foreach (var pending in pendingSections)
        {
            if (!sections.TryGetValue(pending.SectionKind, out var persisted)
                || pending.StateVersion > persisted.StateVersion)
            {
                sections[pending.SectionKind] = new StoredSection(
                    pending.PlayerId,
                    pending.SectionKind,
                    pending.StateVersion,
                    pending.SchemaVersion,
                    pending.Codec,
                    pending.Payload,
                    pending.RawBytes,
                    pending.Checksum,
                    pending.UpdatedAt);
                pendingSources[pending.SectionKind] = pending.QueueId;
            }
            else if (pending.StateVersion == persisted.StateVersion
                     && !string.Equals(pending.Checksum, persisted.Checksum, StringComparison.Ordinal))
            {
                // 同一状态版本出现两份不同载荷意味着 durable 边界已损坏，不能静默选择其一。
                throw new InvalidDataException("玩家 section 同一版本载荷冲突。");
            }
        }

        head = BuildEffectiveHead(identity, head, sections, pendingSections);

        if (head.StateVersion > 0 && pendingSources.Count > 0)
        {
            if (head.SchemaVersion != SectionCodec.CurrentSchemaVersion
                || sections.Count != PlayerSectionKinds.All.Count
                || PlayerSectionKinds.All.Any(kind => !sections.ContainsKey(kind))
                || sections.Values.Any(section => section.PlayerId != playerId || section.StateVersion > head.StateVersion))
                throw new InvalidDataException("玩家持久化 section 不完整或版本越界。");

            var pendingCorrections = new List<(StoredSection Section, long QueueId)>();
            foreach (var (kind, queueId) in pendingSources)
            {
                var section = sections[kind];
                var corrected = ValidateAndRepairReadableSection(section);
                if (ReferenceEquals(section, corrected)) continue;
                sections[kind] = corrected;
                pendingCorrections.Add((corrected, queueId));
            }
            if (pendingCorrections.Count > 0)
            {
                head = head with { Checksum = SectionCodec.ComputeHeadChecksum(sections.Values) };
                // 仅队列行自愈时禁止回写 game.player_state_heads.checksum（headChecksum: null），防止未刷盘队列污染持久化头校验和。
                await ApplyChecksumRepairsAsync(connection, transaction, playerId, pendingCorrections,
                    headChecksum: null, cancellationToken);
                logger?.LogWarning("玩家 {PlayerId} 的 {Count} 个待刷盘队列分段校验元数据漂移，已自愈回写：{Kinds}",
                    playerId, pendingCorrections.Count,
                    string.Join(',', pendingCorrections.Select(item => item.Section.SectionKind)));
                RuntimeInstrumentation.Count("persistence.section_checksum_repaired");
            }
        }

        var actions = includeActionQueue && pendingSources.ContainsKey(PlayerSectionKinds.ActionQueue)
            ? DecodeQueuedActions(sections[PlayerSectionKinds.ActionQueue])
            : storedActions;

        var bundle = new PlayerStateBundle(identity, head, sections, actions);
        // 只有存在死信证据时额外按完整领域形状验证，避免把语法正确但不可恢复的替代者冻结给冷算。
        if (deadWatermarks.Count > 0)
            try { SectionCodec.DecodeAggregate(bundle); }
            catch (JsonException ex) { throw new InvalidDataException("玩家死信替代后的存档不可解码。", ex); }
        return bundle;
    }

    /// <summary>
    /// 读取 Compute 任务所需的完整玩家状态与余额版本快照；两者在同一 RepeatableRead 事务内冻结。
    /// </summary>
    public async ValueTask<ComputeFrozenInput?> LoadComputeInputAsync(
        Guid playerId, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, cancellationToken);
        var balances = new List<AssetBalanceRecord>();
        var bundle = await LoadInTransactionAsync(connection, transaction, playerId, cancellationToken,
            includeActionQueue: false, balances: balances, logger: logger);
        if (bundle is null)
        {
            await transaction.CommitAsync(cancellationToken);
            return null;
        }
        await transaction.CommitAsync(cancellationToken);
        return new ComputeFrozenInput(bundle, balances);
    }

    /// <summary>
    /// 读取玩家单个分段的生效载荷：已落盘行 + 刷盘队列中较新版本叠加（与 <see cref="LoadAsync"/> 同一口径）。
    /// 供身家估值等轻量场景只取目标分段，不必加载全部八段与整包校验。
    /// </summary>
    /// <param name="playerId">玩家 ID。</param>
    /// <param name="sectionKind">分段键（见 <see cref="PlayerSectionKinds"/>）。</param>
    /// <param name="cancellationToken">取消标记。</param>
    /// <returns>生效分段；未落盘且队列无挂起时为 null。</returns>
    public async ValueTask<StoredSection?> LoadSectionAsync(Guid playerId, string sectionKind, CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        // 持久化分段与刷盘收件箱须处于同一 RepeatableRead 快照，防止刷盘并发删除队列行引发错读回退。
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, cancellationToken);
        var deadWatermarks = await ReadDeadSectionWatermarksAsync(connection, transaction, [playerId], sectionKind, cancellationToken);
        StoredSection? persisted = null;
        await using (var command = new NpgsqlCommand("""
            SELECT player_id, section_kind, section_version, schema_version, codec,
                   payload, raw_bytes, checksum, updated_at
            FROM game.player_state_sections
            WHERE player_id = $1 AND section_kind = $2
            """, connection, transaction))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = playerId });
            command.Parameters.Add(new NpgsqlParameter { Value = sectionKind });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            if (await reader.ReadAsync(cancellationToken))
            {
                persisted = new StoredSection(
                    reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt32(3), reader.GetString(4),
                    reader.GetFieldValue<byte[]>(5), reader.GetInt32(6), reader.GetString(7), reader.GetFieldValue<DateTimeOffset>(8));
            }
        }
        await using (var command = new NpgsqlCommand("""
            SELECT player_id, section_kind, state_version, schema_version, codec,
                   payload, raw_bytes, checksum, updated_at
            FROM platform.section_flush_queue
            WHERE player_id = $1 AND section_kind = $2 AND status = 'pending'
            ORDER BY state_version DESC, queue_id DESC
            """, connection, transaction))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = playerId });
            command.Parameters.Add(new NpgsqlParameter { Value = sectionKind });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            // 收件箱允许同 kind 多行：首个（最新版本）行即候选；比已落盘版本新则采用，同版本校验不一致载荷。
            if (await reader.ReadAsync(cancellationToken))
            {
                var pending = new StoredSection(
                    reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt32(3), reader.GetString(4),
                    reader.GetFieldValue<byte[]>(5), reader.GetInt32(6), reader.GetString(7), reader.GetFieldValue<DateTimeOffset>(8));
                if (persisted is null || pending.StateVersion > persisted.StateVersion) persisted = pending;
                else if (pending.StateVersion == persisted.StateVersion
                         && !string.Equals(pending.Checksum, persisted.Checksum, StringComparison.Ordinal))
                {
                    throw new InvalidDataException("玩家 section 同一版本载荷冲突。");
                }
            }
        }
        foreach (var dead in deadWatermarks) VerifyDeadReplacement(dead, persisted);
        if (persisted is not null) persisted = ValidateAndRepairReadableSection(persisted);
        await transaction.CommitAsync(cancellationToken);
        return persisted;
    }

    /// <summary>
    /// 批量读取多名玩家同一分段的生效载荷：已落盘行 + 刷盘队列中较新版本叠加（与 <see cref="LoadAsync"/> 同一口径）。
    /// 仅供排行榜、组队估值等派生读模型：逐玩家隔离损坏分段，不回退旧版本、不阻断其他玩家。
    /// 权威装载和补算必须使用 <see cref="LoadAsync"/> 或 <see cref="LoadComputeInputAsync"/>。
    /// </summary>
    /// <param name="playerIds">玩家 ID 集合。</param>
    /// <param name="sectionKind">分段键（见 <see cref="PlayerSectionKinds"/>）。</param>
    /// <param name="cancellationToken">取消标记。</param>
    /// <returns>playerId → 生效分段；没有可用权威分段的玩家缺席。</returns>
    public async ValueTask<IReadOnlyDictionary<Guid, StoredSection>> LoadSectionsAsync(
        IReadOnlyCollection<Guid> playerIds, string sectionKind, CancellationToken cancellationToken = default)
    {
        if (playerIds.Count == 0) return new Dictionary<Guid, StoredSection>();
        var ids = playerIds.ToArray();
        var result = new Dictionary<Guid, StoredSection>(ids.Length);
        var conflicts = new HashSet<Guid>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, cancellationToken);
        var deadWatermarks = await ReadDeadSectionWatermarksAsync(connection, transaction, ids, sectionKind, cancellationToken);
        await using (var command = new NpgsqlCommand("""
            SELECT player_id, section_kind, section_version, schema_version, codec,
                   payload, raw_bytes, checksum, updated_at
            FROM game.player_state_sections
            WHERE player_id = ANY($1) AND section_kind = $2
            """, connection, transaction))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = ids });
            command.Parameters.Add(new NpgsqlParameter { Value = sectionKind });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                result[reader.GetGuid(0)] = new StoredSection(
                    reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt32(3), reader.GetString(4),
                    reader.GetFieldValue<byte[]>(5), reader.GetInt32(6), reader.GetString(7), reader.GetFieldValue<DateTimeOffset>(8));
            }
        }
        await using (var command = new NpgsqlCommand("""
            SELECT player_id, section_kind, state_version, schema_version, codec,
                   payload, raw_bytes, checksum, updated_at
            FROM platform.section_flush_queue
            WHERE player_id = ANY($1) AND section_kind = $2 AND status = 'pending'
            """, connection, transaction))
        {
            command.Parameters.Add(new NpgsqlParameter { Value = ids });
            command.Parameters.Add(new NpgsqlParameter { Value = sectionKind });
            await using var reader = await command.ExecuteReaderAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                if (conflicts.Contains(reader.GetGuid(0))) continue;
                var pending = new StoredSection(
                    reader.GetGuid(0), reader.GetString(1), reader.GetInt64(2), reader.GetInt32(3), reader.GetString(4),
                    reader.GetFieldValue<byte[]>(5), reader.GetInt32(6), reader.GetString(7), reader.GetFieldValue<DateTimeOffset>(8));
                if (!result.TryGetValue(pending.PlayerId, out var persisted)
                    || pending.StateVersion > persisted.StateVersion) result[pending.PlayerId] = pending;
                else if (pending.StateVersion == persisted.StateVersion
                         && !string.Equals(pending.Checksum, persisted.Checksum, StringComparison.Ordinal))
                {
                    conflicts.Add(pending.PlayerId);
                    result.Remove(pending.PlayerId);
                    LogDerivedSectionIsolation(pending.PlayerId, sectionKind,
                        new InvalidDataException($"玩家 section 同一版本载荷冲突 version={pending.StateVersion}。"));
                }
            }
        }
        foreach (var dead in deadWatermarks)
        {
            if (conflicts.Contains(dead.PlayerId)) continue;
            try { VerifyDeadReplacement(dead, result.GetValueOrDefault(dead.PlayerId)); }
            catch (InvalidDataException ex)
            {
                result.Remove(dead.PlayerId);
                LogDerivedSectionIsolation(dead.PlayerId, sectionKind, ex);
            }
        }
        foreach (var (id, section) in result)
        {
            try { result[id] = ValidateAndRepairReadableSection(section); }
            catch (InvalidDataException ex)
            {
                result.Remove(id);
                LogDerivedSectionIsolation(id, sectionKind, ex);
            }
        }
        await transaction.CommitAsync(cancellationToken);
        return result;
    }


    private void LogDerivedSectionIsolation(Guid playerId, string sectionKind, InvalidDataException exception)
    {
        RuntimeInstrumentation.Count("persistence.derived_section_quarantined");
        if (_derivedSectionIsolationLog.TryAcquire())
            logger.LogError(exception, "批量派生读取已隔离损坏分段 player={PlayerId} section={SectionKind}", playerId, sectionKind);
    }

    private static PlayerStateHead BuildEffectiveHead(
        PlayerIdentity identity,
        PlayerStateHead? persistedHead,
        IReadOnlyDictionary<string, StoredSection> sections,
        IReadOnlyList<FlushQueueItem> pending)
    {
        var fallback = persistedHead ?? new PlayerStateHead(
            identity.PlayerId,
            0,
            SectionCodec.CurrentSchemaVersion,
            identity.CreatedAt,
            string.Empty,
            string.Empty,
            identity.CreatedAt);
        if (sections.Count == 0 && pending.Count == 0) return fallback;

        var maxSectionVersion = sections.Count == 0 ? 0 : sections.Values.Max(section => section.StateVersion);
        var stateVersion = Math.Max(fallback.StateVersion, maxSectionVersion);
        if (stateVersion <= 0) return fallback;

        // 只有真正携带当前最高版本的 queue 行才有资格推进 head 的模拟时间/指纹；
        // 否则保留已提交 head，避免旧 worker 覆盖新元数据。
        var metadata = pending
            .Where(item => item.StateVersion == stateVersion)
            .OrderByDescending(item => item.UpdatedAt)
            .ToArray();
        var fingerprints = metadata
            .Select(item => item.GameDataFingerprint)
            .Where(value => !string.IsNullOrWhiteSpace(value))
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        if (fingerprints.Length > 1)
            throw new InvalidDataException("同一玩家状态版本携带了冲突的游戏数据指纹。");
        var fingerprint = metadata
            .Select(item => item.GameDataFingerprint)
            .FirstOrDefault(value => !string.IsNullOrWhiteSpace(value))
            ?? fallback.GameDataFingerprint;
        var lastSimulatedAt = metadata
            .Select(item => item.LastSimulatedAt)
            .Where(value => value is not null)
            .Select(value => value!.Value)
            .DefaultIfEmpty(fallback.LastSimulatedAt)
            .Max();
        var checksum = SectionCodec.ComputeHeadChecksum(sections.Values);
        return new PlayerStateHead(
            identity.PlayerId,
            stateVersion,
            SectionCodec.CurrentSchemaVersion,
            lastSimulatedAt < identity.CreatedAt ? identity.CreatedAt : lastSimulatedAt,
            fingerprint,
            checksum,
            metadata.Select(item => item.UpdatedAt).DefaultIfEmpty(fallback.UpdatedAt).Max());
    }

    /// <summary>
    /// 校验元数据自愈回写：把修正后的 checksum/rawBytes 落到来源表（持久化 section 行或 flush 队列行），
    /// 并重算提交头 checksum。WHERE 只接受旧值漂移行，已被并发修正的行不重复写。
    /// </summary>
    private static async Task ApplyChecksumRepairsAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction,
        Guid playerId, IReadOnlyList<(StoredSection Section, long QueueId)> corrections,
        string? headChecksum, CancellationToken cancellationToken)
    {
        foreach (var (section, queueId) in corrections)
        {
            await using var command = new NpgsqlCommand(queueId > 0
                ? """
                  UPDATE platform.section_flush_queue
                  SET checksum = $2, raw_bytes = $3
                  WHERE queue_id = $1 AND checksum <> $2
                  """
                : """
                  UPDATE game.player_state_sections
                  SET checksum = $3, raw_bytes = $4
                  WHERE player_id = $1 AND section_kind = $2 AND checksum <> $3
                  """, connection, transaction);
            command.Parameters.Add(new NpgsqlParameter { Value = queueId > 0 ? queueId : playerId });
            if (queueId == 0) command.Parameters.Add(new NpgsqlParameter { Value = section.SectionKind });
            command.Parameters.Add(new NpgsqlParameter { Value = section.Checksum });
            command.Parameters.Add(new NpgsqlParameter { Value = section.RawBytes });
            await command.ExecuteNonQueryAsync(cancellationToken);
        }
        if (headChecksum is null) return;
        await using var headUpdate = new NpgsqlCommand("""
            UPDATE game.player_state_heads
            SET checksum = $2
            WHERE player_id = $1 AND checksum <> $2
            """, connection, transaction);
        headUpdate.Parameters.Add(new NpgsqlParameter { Value = playerId });
        headUpdate.Parameters.Add(new NpgsqlParameter { Value = headChecksum });
        await headUpdate.ExecuteNonQueryAsync(cancellationToken);
    }

    private static IReadOnlyList<StoredAction> DecodeQueuedActions(StoredSection section)
    {
        var values = SectionCodec.Decode<List<QueuedActionState>>(section);
        return values.Select((action, slot) => new StoredAction(
            section.PlayerId,
            slot,
            action.Intent.ActionId.Value,
            JsonSerializer.SerializeToUtf8Bytes(action.Intent, ServerJson.Options),
            section.StateVersion,
            action.Status.ToString().ToLowerInvariant(),
            null,
            $"action:{action.Id:D}")).ToArray();
    }

    /// <summary>把脏 section 追加写入刷盘收件箱队列（无回执场景）。</summary>
    public async ValueTask EnqueueSectionsAsync(
        IReadOnlyCollection<SectionWrite> sections,
        CancellationToken cancellationToken = default)
        => await EnqueueSectionsAsync(sections, [], cancellationToken);

    /// <summary>同事务入队 section 与命令回执；写回失败整体回滚，保证回执不会先于状态生效。</summary>
    public async ValueTask EnqueueSectionsAsync(
        IReadOnlyCollection<SectionWrite> sections,
        IReadOnlyCollection<CommandReceipt> receipts,
        CancellationToken cancellationToken = default)
    {
        if (sections.Count == 0 && receipts.Count == 0) return;
        foreach (var section in sections) section.VerifyIntegrity();
        foreach (var receipt in receipts) ValidateReceipt(receipt);

        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await EnqueueInTransactionAsync(connection, transaction, sections, receipts, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>
    /// 同步直写 section、提交头、行动队列投影与 <c>game.player_projection</c> 读模型（同事务落库命令回执）：
    /// 用于同设备单活切号 <c>ForceCompletelyOfflineAsync</c> 等要求方法返回前数据库投影已立即翻为彻底离线的路径。
    /// </summary>
    public async ValueTask SaveSectionsAsync(
        IReadOnlyCollection<SectionWrite> sections,
        IReadOnlyCollection<CommandReceipt> receipts,
        CancellationToken cancellationToken = default)
    {
        if (sections.Count == 0 && receipts.Count == 0) return;
        foreach (var section in sections) section.VerifyIntegrity();
        foreach (var receipt in receipts) ValidateReceipt(receipt);

        var now = DateTimeOffset.UtcNow;
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        if (sections.Count > 0)
        {
            var uniqueKinds = new HashSet<(Guid PlayerId, string SectionKind)>();
            foreach (var section in sections)
                if (!uniqueKinds.Add((section.PlayerId, section.SectionKind)))
                    throw new InvalidDataException("section 同步写入包含重复分段。");
            foreach (var group in sections
                .GroupBy(section => (section.PlayerId, section.StateVersion))
                .OrderBy(group => group.Key.PlayerId)
                .ThenBy(group => group.Key.StateVersion))
            {
                var items = group.Select(section => new FlushQueueItem(
                    0L, section.PlayerId, section.SectionKind, section.StateVersion, section.SchemaVersion,
                    section.Codec, section.Payload.ToArray(), section.RawBytes, section.Checksum, section.UpdatedAt,
                    0, now, Guid.Empty, section.GameDataFingerprint ?? string.Empty,
                    section.LastSimulatedAt ?? section.UpdatedAt)).ToArray();
                HeadMetadata? head;
                await using (var locks = CreateFlushLockBatch(connection, transaction, group.Key.PlayerId))
                await using (var reader = await locks.ExecuteReaderAsync(cancellationToken))
                    head = await ReadLockedHeadAsync(reader, cancellationToken);
                await ApplyLockedBatchAsync(connection, transaction, items, [], head, now, cancellationToken);
            }
        }
        await InsertReceiptsInTransactionAsync(connection, transaction, receipts, cancellationToken);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>
    /// 在调用方事务内写入 flush 队列与命令回执；供经济事务等需要「结算 + 状态写回」
    /// 原子提交的路径复用。队列纯 INSERT 追加，同 kind 旧版本行由应用侧版本守卫在落盘时收敛。
    /// </summary>
    internal static async ValueTask EnqueueInTransactionAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        IReadOnlyCollection<SectionWrite> sections, IReadOnlyCollection<CommandReceipt> receipts, CancellationToken cancellationToken)
    {
        foreach (var section in sections) section.VerifyIntegrity();
        foreach (var receipt in receipts) ValidateReceipt(receipt);
        if (sections.Count > 0)
        {
            var uniqueKinds = new HashSet<(Guid PlayerId, string SectionKind)>();
            foreach (var section in sections)
                if (!uniqueKinds.Add((section.PlayerId, section.SectionKind)))
                    throw new InvalidDataException("section 队列包含重复分段。");
            // 队列是追加式收件箱：纯 INSERT 不触碰既有行，与资产事务/刷盘 worker 的并发
            // lease/delete 不再共享元组，从根上消除该路径的 40001/40P01；同 kind 旧版本
            // 收件箱行由应用侧 state_version 守卫在落盘时收敛。
            var orderedSections = sections
                .OrderBy(section => section.PlayerId)
                .ThenBy(section => section.SectionKind, StringComparer.Ordinal)
                .ToArray();
            await using var batch = connection.CreateBatch();
            batch.Transaction = transaction;
            foreach (var section in orderedSections)
            {
                var batchCommand = new NpgsqlBatchCommand("""
                    INSERT INTO platform.section_flush_queue
                        (player_id, section_kind, state_version, schema_version, codec, payload,
                         raw_bytes, checksum, game_data_fingerprint, last_simulated_at,
                         attempts, next_attempt_at, lease_until, lease_token, last_error, updated_at)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, NULL, NULL, NULL, $11)
                    """);
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.PlayerId });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.SectionKind });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.StateVersion });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.SchemaVersion });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.Codec });
                batchCommand.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = section.Payload });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.RawBytes });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.Checksum });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.GameDataFingerprint ?? string.Empty });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.LastSimulatedAt ?? section.UpdatedAt });
                batchCommand.Parameters.Add(new NpgsqlParameter { Value = section.UpdatedAt });
                batch.BatchCommands.Add(batchCommand);
            }
            await batch.ExecuteNonQueryAsync(cancellationToken);
        }

        await InsertReceiptsInTransactionAsync(connection, transaction, receipts, cancellationToken);
    }

    private static async ValueTask InsertReceiptsInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        IReadOnlyCollection<CommandReceipt> receipts,
        CancellationToken cancellationToken)
    {
        foreach (var receipt in receipts)
        {
            await using var command = new NpgsqlCommand("""
                INSERT INTO platform.command_receipts
                    (player_id, request_id, command, payload_hash, result_payload, state_version, created_at, expires_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
                ON CONFLICT (player_id, request_id) DO NOTHING
                """, connection, transaction);
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.PlayerId });
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.RequestId });
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.Command });
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.PayloadHash });
            command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Bytea, Value = Array.Empty<byte>() });
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.StateVersion });
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.CreatedAt });
            command.Parameters.Add(new NpgsqlParameter { Value = receipt.ExpiresAt });
            if (await command.ExecuteNonQueryAsync(cancellationToken) == 0)
            {
                await using var existing = new NpgsqlCommand("""
                    SELECT command, payload_hash
                    FROM platform.command_receipts
                    WHERE player_id = $1 AND request_id = $2
                    FOR SHARE
                    """, connection, transaction);
                existing.Parameters.Add(new NpgsqlParameter { Value = receipt.PlayerId });
                existing.Parameters.Add(new NpgsqlParameter { Value = receipt.RequestId });
                await using var reader = await existing.ExecuteReaderAsync(cancellationToken);
                if (!await reader.ReadAsync(cancellationToken)
                    || !string.Equals(reader.GetString(0), receipt.Command, StringComparison.Ordinal)
                    || !string.Equals(reader.GetString(1), receipt.PayloadHash, StringComparison.Ordinal))
                    throw new InvalidOperationException("命令回执幂等键已绑定其他请求。");
            }
        }
    }

    private static void ValidateReceipt(CommandReceipt receipt)
    {
        if (receipt.PlayerId == Guid.Empty || receipt.RequestId == Guid.Empty || string.IsNullOrWhiteSpace(receipt.Command)
            || receipt.Command.Length > 96 || receipt.PayloadHash.Length != 64
            || receipt.PayloadHash.Any(character => !Uri.IsHexDigit(character)) || receipt.StateVersion < 0
            || receipt.ExpiresAt <= receipt.CreatedAt || receipt.ExpiresAt - receipt.CreatedAt > TimeSpan.FromDays(2))
            throw new ArgumentException("命令回执参数无效。", nameof(receipt));
    }

    /// <summary>
    /// 租约认领一批到期队列行并落盘：先 UPDATE...FROM CTE 原子打租约，再按（玩家, 版本）分组
    /// 逐组开事务应用；单组失败回滚该组并退避重试，不阻塞其他玩家。认领行中的较旧版本
    /// 靠 section_version 谓词自然丢弃，不会让旧快照覆盖新状态。
    /// </summary>
    public ValueTask<FlushBatchResult> FlushPendingAsync(
        int maxRows,
        TimeSpan lease,
        CancellationToken cancellationToken = default)
        => FlushPendingCoreAsync(maxRows, lease, ignoreSchedule: false, cancellationToken);

    /// <summary>
    /// 基准收尾专用刷盘：立即领取队列中的行，忽略模拟时钟产生的 next_attempt_at。
    /// 正常后台 worker 仍使用 FlushPendingAsync 的退避调度，避免改变生产重试语义。
    /// </summary>
    public ValueTask<FlushBatchResult> FlushPendingNowAsync(
        int maxRows,
        TimeSpan lease,
        CancellationToken cancellationToken = default)
        => FlushPendingCoreAsync(maxRows, lease, ignoreSchedule: true, cancellationToken);

    /// <summary>同一玩家同一分段的认领结果。版本相同时取最后入队的行，落选行随胜者提交或重试。</summary>
    private sealed class FlushClaim(Guid playerId, string sectionKind, long queueId, long stateVersion)
    {
        public Guid PlayerId { get; } = playerId;
        public string SectionKind { get; } = sectionKind;
        public long QueueId { get; private set; } = queueId;
        public long StateVersion { get; private set; } = stateVersion;
        public List<long>? Superseded { get; private set; }

        public void Include(long id, long version)
        {
            Superseded ??= [];
            if (version > StateVersion || (version == StateVersion && id > QueueId))
            {
                Superseded.Add(QueueId);
                QueueId = id;
                StateVersion = version;
            }
            else
            {
                Superseded.Add(id);
            }
        }
    }

    private async ValueTask<FlushBatchResult> FlushPendingCoreAsync(
        int maxRows,
        TimeSpan lease,
        bool ignoreSchedule,
        CancellationToken cancellationToken)
    {
        if (maxRows <= 0) return new FlushBatchResult(0, 0, 0, TimeSpan.Zero);
        var startedAt = Stopwatch.GetTimestamp();
        var now = DateTimeOffset.UtcNow;
        var leaseUntil = now.Add(lease);
        var leaseToken = Guid.NewGuid();
        // 8192 是批次上限。空队列不为每秒轮询分配整批引用数组，首个玩家按一套分段起步。
        Dictionary<(Guid PlayerId, string Kind), FlushClaim>? claims = null;
        var claimedRows = 0;

        var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        try
        {
            // UPDATE ... FROM CTE 已在单语句事务内完成锁行和认领。后续逐组落盘仍单独开事务。
            // 这里只认领并读取排序键。落盘前核对整组租约时才读取胜者载荷，避免传输失效的旧存档。
            await using (var command = new NpgsqlCommand("""
                WITH candidates AS (
                    SELECT queue_id
                    FROM platform.section_flush_queue
                    WHERE status = 'pending'
                      AND ($5 OR next_attempt_at <= $1)
                      AND (lease_until IS NULL OR lease_until < $1)
                    ORDER BY updated_at, queue_id
                    FOR UPDATE SKIP LOCKED
                    LIMIT $2
                )
                UPDATE platform.section_flush_queue AS q
                SET lease_until = $3, lease_token = $4
                FROM candidates AS c
                WHERE q.queue_id = c.queue_id
                RETURNING q.queue_id, q.player_id, q.section_kind, q.state_version
                """, connection))
            {
                command.Parameters.Add(new NpgsqlParameter { Value = now });
                command.Parameters.Add(new NpgsqlParameter { Value = maxRows });
                command.Parameters.Add(new NpgsqlParameter { Value = leaseUntil });
                command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
                command.Parameters.Add(new NpgsqlParameter { Value = ignoreSchedule });
                await using var reader = await command.ExecuteReaderAsync(cancellationToken);
                while (await reader.ReadAsync(cancellationToken))
                {
                    claimedRows++;
                    var queueId = reader.GetInt64(0);
                    var playerId = reader.GetGuid(1);
                    var kind = reader.GetString(2);
                    var version = reader.GetInt64(3);
                    claims ??= new(PlayerSectionKinds.All.Count);
                    if (claims.TryGetValue((playerId, kind), out var claim))
                        claim.Include(queueId, version);
                    else
                        claims.Add((playerId, kind), new(playerId, kind, queueId, version));
                }
            }
            if (claims is null)
                return new FlushBatchResult(0, 0, 0, Stopwatch.GetElapsedTime(startedAt));

            var applied = 0;
            var failed = 0;
            var winners = claims.Values.ToArray();
            Array.Sort(winners, static (a, b) =>
            {
                var player = a.PlayerId.CompareTo(b.PlayerId);
                if (player != 0) return player;
                var version = a.StateVersion.CompareTo(b.StateVersion);
                return version != 0 ? version : a.QueueId.CompareTo(b.QueueId);
            });
            // 一个玩家的一个版本一笔事务。胜者排在编号数组前段，锁定、删除和失败退回共用整组编号。
            for (var start = 0; start < winners.Length;)
            {
                var first = winners[start];
                var end = start;
                var count = 0;
                while (end < winners.Length && winners[end].PlayerId == first.PlayerId
                       && winners[end].StateVersion == first.StateVersion)
                {
                    count += 1 + (winners[end].Superseded?.Count ?? 0);
                    end++;
                }
                var group = new ArraySegment<FlushClaim>(winners, start, end - start);
                var queueIds = new long[count];
                var index = group.Count;
                for (var i = 0; i < group.Count; i++)
                {
                    queueIds[i] = group[i].QueueId;
                    if (group[i].Superseded is not { } ids) continue;
                    ids.CopyTo(queueIds, index);
                    index += ids.Count;
                }
                start = end;
                NpgsqlTransaction? transaction = null;
                try
                {
                    if (connection.FullState != System.Data.ConnectionState.Open)
                    {
                        await connection.DisposeAsync();
                        connection = await dataSource.OpenConnectionAsync(cancellationToken);
                    }
                    transaction = await connection.BeginTransactionAsync(cancellationToken);
                    var (head, items) = await LockAndReadClaimsAsync(connection, transaction, group, queueIds, leaseToken, cancellationToken);
                    if (head is null && items.Length < PlayerSectionKinds.All.Count
                        && await DeferOutOfOrderFirstFlushAsync(connection, transaction, items[0], queueIds, cancellationToken))
                    {
                        // 主动归还不是刷盘失败，也不能让排空循环把等待中的行当作有效进展。
                        await transaction.CommitAsync(cancellationToken);
                        claimedRows -= queueIds.Length;
                        continue;
                    }
                    await ApplyLockedBatchAsync(connection, transaction, items, queueIds, head, now, cancellationToken);
                    await transaction.CommitAsync(cancellationToken);
                    applied += queueIds.Length;
                }
                catch (Exception ex) when (ex is not OperationCanceledException)
                {
                    if (transaction is not null)
                    {
                        try { await transaction.RollbackAsync(CancellationToken.None); }
                        catch (Exception rollbackEx) { logger.LogDebug(rollbackEx, "分段刷盘异常回滚原事务失败，准备切新连接释放租约"); }
                        await transaction.DisposeAsync();
                        transaction = null;
                    }
                    failed += queueIds.Length;
                    if (_flushErrorLog.TryAcquire())
                        logger.LogError(ex, "写入玩家 section 批次失败 player={PlayerId} version={Version} sections={Sections}",
                            first.PlayerId, first.StateVersion, string.Join(',', group.Select(item => item.SectionKind)));
                    try
                    {
                        // 先把原连接归还池，再借新连接释放租约，避免池满时所有失败批次互等。
                        await connection.CloseAsync();
                        await using var releaseConnection = await dataSource.OpenConnectionAsync(CancellationToken.None);
                        await using var releaseTransaction = await releaseConnection.BeginTransactionAsync(CancellationToken.None);
                        var deadCount = await ReleaseClaimsAsync(releaseConnection, releaseTransaction, queueIds, leaseToken, ex.Message, CancellationToken.None);
                        await releaseTransaction.CommitAsync(CancellationToken.None);
                        if (deadCount > 0)
                            logger.LogError("玩家 section 队列达到最大重试次数转入死信 player={PlayerId} version={Version} deadCount={DeadCount}",
                                first.PlayerId, first.StateVersion, deadCount);
                    }
                    catch (Exception releaseEx)
                    {
                        logger.LogWarning(releaseEx, "释放失败分段批次租约失败（等待租约自然到期） player={PlayerId} version={Version}",
                            first.PlayerId, first.StateVersion);
                    }
                }
                finally
                {
                    if (transaction is not null)
                        await transaction.DisposeAsync();
                }
            }

            return new FlushBatchResult(claimedRows, applied, failed, Stopwatch.GetElapsedTime(startedAt));
        }
        finally
        {
            await connection.DisposeAsync();
        }
    }

    /// <summary>
    /// 冷挂机计算结果落库：仅当提交头仍是任务发起时的 sourceStateVersion 才写入，
    /// 在线写者或其他补算已推进提交头时整体丢弃，保证远端结果绝不覆盖较新状态。
    /// 与分段刷盘遵循同一加锁顺序（先身份行、提交头，再锁 section 行）。
    /// </summary>
    /// <param name="playerId">玩家唯一标识。</param>
    /// <param name="sourceStateVersion">任务发起时的提交头版本。</param>
    /// <param name="targetStateVersion">推进后的目标版本。</param>
    /// <param name="writes">节点回传并已完成线侧校验的 section 写入集。</param>
    /// <param name="lastSimulatedAt">推进后的模拟时刻。</param>
    /// <param name="gameDataFingerprint">本批使用的游戏数据指纹。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    public async ValueTask<ComputeApplyOutcome> ApplyComputeResultAsync(
        Guid playerId,
        long sourceStateVersion,
        long targetStateVersion,
        IReadOnlyList<SectionWrite> writes,
        DateTimeOffset lastSimulatedAt,
        string gameDataFingerprint,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.RepeatableRead, cancellationToken);
        var outcome = await ApplyComputeResultInTransactionAsync(
            connection, transaction, playerId, sourceStateVersion, targetStateVersion,
            writes, lastSimulatedAt, gameDataFingerprint, null, cancellationToken);
        if (outcome == ComputeApplyOutcome.Applied)
        {
            await transaction.CommitAsync(cancellationToken);
        }
        else
        {
            // 未应用时事务内只有提交头行锁读，回滚释放即可；合并事务路径由调用方自行提交。
            await transaction.RollbackAsync(cancellationToken);
        }
        return outcome;
    }

    /// <summary>
    /// 在调用方事务内执行冷挂机结果落库：提交头行锁 + 版本 CAS + section 合批 upsert + 提交头更新。
    /// 供 <see cref="ComputeDispatcherWorker"/> 把「section 写回 + compute_jobs 完结」并入同一事务；
    /// 调用方负责提交或回滚，本方法只返回结局不触碰事务边界。
    /// compute.v2 口径允许两类空写：
    /// 1. <paramref name="targetStateVersion"/> 等于源版本（空推进，无 section 变更）——只前移提交头
    ///    的 last_simulated_at/指纹，防止无变化玩家在扫描窗口内被无限重派且每次重算整个欠债窗口；
    /// 2. 目标版本前进但 <paramref name="writes"/> 为空（48 小时封顶尾段只推时钟）——提交头照常升级。
    /// 同版本携带 section 写回属于契约违反（脏段必然伴随版本递增），调用方先行拒绝。
    /// </summary>
    internal async ValueTask<ComputeApplyOutcome> ApplyComputeResultInTransactionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        long sourceStateVersion,
        long targetStateVersion,
        IReadOnlyList<SectionWrite> writes,
        DateTimeOffset lastSimulatedAt,
        string gameDataFingerprint,
        IReadOnlyDictionary<(string AssetId, string Variant), ComputeAssetBalance>? walletReadSet,
        CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(writes);
        if (targetStateVersion < sourceStateVersion
            || (targetStateVersion == sourceStateVersion && writes.Count > 0))
            throw new ArgumentException("计算结果版本与载荷无效。");
        // 重复 (player, kind) 是跨边界载荷歧义，必须 fail-closed，不能用 DistinctBy 静默吞掉。
        var uniqueKinds = new HashSet<(Guid PlayerId, string SectionKind)>();
        foreach (var write in writes)
        {
            write.Validate();
            if (!uniqueKinds.Add((write.PlayerId, write.SectionKind)))
                throw new InvalidDataException("计算结果包含重复 section。");
        }
        var deduped = writes.ToArray();

        var now = DateTimeOffset.UtcNow;
        long? lockedHeadVersion;
        var walletReadSetMatches = true;
        List<DeadSectionWatermark> deadWatermarks;
        var pendingItems = new List<FlushQueueItem>();
        // 统一全局玩家行锁顺序：identity.players -> player_asset_balances -> player_state_heads -> section_flush_queue；
        // 单批一次往返完成身份锁定、钱包读集复核、提交头版本锁定及待刷盘收件箱锁定。
        await using (var readBatch = new NpgsqlBatch(connection) { Transaction = transaction })
        {
            var identityCommand = new NpgsqlBatchCommand("""
                SELECT 1 FROM identity.players WHERE player_id = $1 FOR UPDATE
                """);
            identityCommand.Parameters.Add(new NpgsqlParameter { Value = playerId });
            readBatch.BatchCommands.Add(identityCommand);

            if (walletReadSet is not null)
            {
                var walletCommand = new NpgsqlBatchCommand("""
                    SELECT asset_id, variant, quantity, version
                    FROM economy.player_asset_balances
                    WHERE player_id = $1 AND quantity > 0
                    ORDER BY asset_id, variant
                    FOR UPDATE
                    """);
                walletCommand.Parameters.Add(new NpgsqlParameter { Value = playerId });
                readBatch.BatchCommands.Add(walletCommand);
            }

            var headCommand = new NpgsqlBatchCommand("""
                SELECT state_version FROM game.player_state_heads WHERE player_id = $1 FOR UPDATE
                """);
            headCommand.Parameters.Add(new NpgsqlParameter { Value = playerId });
            readBatch.BatchCommands.Add(headCommand);

            var deadWatermark = new NpgsqlBatchCommand(DeadSectionWatermarkSql);
            BindDeadSectionWatermark(deadWatermark.Parameters, [playerId], null);
            readBatch.BatchCommands.Add(deadWatermark);

            var pendingCommand = new NpgsqlBatchCommand("""
                SELECT queue_id, player_id, section_kind, state_version, schema_version, codec,
                       payload, raw_bytes, checksum, attempts, next_attempt_at,
                       updated_at, game_data_fingerprint, last_simulated_at, lease_token
                FROM platform.section_flush_queue
                WHERE player_id = $1 AND status = 'pending'
                ORDER BY state_version, queue_id
                FOR UPDATE
                """);
            pendingCommand.Parameters.Add(new NpgsqlParameter { Value = playerId });
            readBatch.BatchCommands.Add(pendingCommand);

            await using var reader = await readBatch.ExecuteReaderAsync(cancellationToken);
            // identity.players 锁定位元读出
            await reader.ReadAsync(cancellationToken);
            await reader.NextResultAsync(cancellationToken);

            if (walletReadSet is not null)
            {
                var walletRowCount = 0;
                while (await reader.ReadAsync(cancellationToken))
                {
                    walletRowCount++;
                    if (!walletReadSet.TryGetValue((reader.GetString(0), reader.GetString(1)), out var expectedBalance)
                        || reader.GetDouble(2) != expectedBalance.Quantity
                        || reader.GetInt64(3) != expectedBalance.Version)
                        walletReadSetMatches = false;
                }
                if (walletRowCount != walletReadSet.Count)
                    walletReadSetMatches = false;
                await reader.NextResultAsync(cancellationToken);
            }
            lockedHeadVersion = await reader.ReadAsync(cancellationToken)
                ? reader.GetInt64(0)
                : null;
            await reader.NextResultAsync(cancellationToken);
            deadWatermarks = await ReadDeadSectionWatermarksAsync(reader, cancellationToken);
            await reader.NextResultAsync(cancellationToken);
            while (await reader.ReadAsync(cancellationToken))
            {
                pendingItems.Add(new FlushQueueItem(
                    reader.GetInt64(0), reader.GetGuid(1), reader.GetString(2), reader.GetInt64(3), reader.GetInt32(4),
                    reader.GetString(5), reader.GetFieldValue<byte[]>(6), reader.GetInt32(7), reader.GetString(8),
                    reader.GetFieldValue<DateTimeOffset>(11), reader.GetInt32(9), reader.GetFieldValue<DateTimeOffset>(10),
                    reader.IsDBNull(14) ? Guid.Empty : reader.GetGuid(14),
                    reader.GetString(12),
                    reader.IsDBNull(13) ? null : reader.GetFieldValue<DateTimeOffset>(13)));
            }
        }
        // 冻结与写回共用生效载荷校验。先锁住 pending：快照里的替代行若已转 dead，RR 将拒绝陈旧写回。
        // 正式提交者已执行完整源基线加载；独立仓储入口也必须核实，不得用目标写入修补旧基线。
        if (deadWatermarks.Count > 0 && walletReadSet is null
            && await LoadInTransactionAsync(connection, transaction, playerId, cancellationToken, includeActionQueue: false) is null)
            return ComputeApplyOutcome.MissingPlayer;
        if (!walletReadSetMatches)
            return ComputeApplyOutcome.StaleVersion;
        if (lockedHeadVersion is not long initialHeadVersion)
            return ComputeApplyOutcome.MissingPlayer;

        // 刷盘队列存在高于发起版本的待落盘状态，说明在线侧已领先，拒绝覆写。
        if (pendingItems.Any(item => item.StateVersion > sourceStateVersion))
            return ComputeApplyOutcome.StaleVersion;

        var bridgedPending = false;
        if (initialHeadVersion != sourceStateVersion)
        {
            // 提交头尚落后于队列叠算出的 sourceStateVersion 时，同事务顺带排空队列中的 pending 分段，
            // 避免因 SectionFlushWorker 尚未刷盘而对合法计算结果误判 StaleVersion。
            if (initialHeadVersion > sourceStateVersion
                || pendingItems.Count == 0
                || pendingItems.Max(item => item.StateVersion) != sourceStateVersion)
                return ComputeApplyOutcome.StaleVersion;
            bridgedPending = true;
        }

        if (pendingItems.Count > 0)
        {
            var pendingWinners = pendingItems
                .GroupBy(item => item.SectionKind, StringComparer.Ordinal)
                .Select(group => group.OrderByDescending(i => i.StateVersion).ThenByDescending(i => i.QueueId).First())
                .ToArray();
            foreach (var winner in pendingWinners)
            {
                if (winner.SchemaVersion != SectionCodec.CurrentSchemaVersion)
                    throw new InvalidDataException("section 队列 schema 版本不受支持。");
            }
            var appliedPending = await UpsertSectionsAsync(connection, transaction, pendingWinners, cancellationToken);
            var appliedPendingList = new List<StoredSection>(appliedPending.Count);
            foreach (var winner in pendingWinners)
            {
                if (!appliedPending.Contains((winner.PlayerId, winner.SectionKind))) continue;
                var stored = ToStoredSection(winner);
                appliedPendingList.Add(stored);
                if (winner.SectionKind == PlayerSectionKinds.ActionQueue)
                    await ApplyActionQueueAsync(connection, transaction, stored, cancellationToken);
            }
            var pendingProjectable = appliedPendingList
                .Where(section => section.SectionKind is PlayerSectionKinds.Progression
                    or PlayerSectionKinds.World
                    or PlayerSectionKinds.Settings)
                .ToArray();
            if (pendingProjectable.Length > 0)
                await UpsertProjectionAsync(connection, transaction, playerId, pendingProjectable, now, markActive: false, cancellationToken);

            await using var deletePending = new NpgsqlCommand("""
                DELETE FROM platform.section_flush_queue
                WHERE queue_id = ANY($1)
                """, connection, transaction);
            deletePending.Parameters.Add(new NpgsqlParameter { Value = pendingItems.Select(item => item.QueueId).ToArray() });
            await deletePending.ExecuteNonQueryAsync(cancellationToken);
        }

        if (targetStateVersion == sourceStateVersion)
        {
            if (bridgedPending)
            {
                var bridgedCheckpoints = await ReadSectionChecksumsAsync(connection, transaction, playerId, cancellationToken);
                var bridgedChecksum = ComputeHeadChecksum(bridgedCheckpoints, out _);
                await using var headBridgeUpdate = new NpgsqlCommand("""
                    UPDATE game.player_state_heads
                    SET state_version = $2, last_simulated_at = $3, game_data_fingerprint = $4,
                        checksum = $5, updated_at = $6
                    WHERE player_id = $1 AND state_version = $7
                    """, connection, transaction);
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = playerId });
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = targetStateVersion });
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = lastSimulatedAt });
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = gameDataFingerprint });
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = bridgedChecksum });
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = now });
                headBridgeUpdate.Parameters.Add(new NpgsqlParameter { Value = initialHeadVersion });
                if (await headBridgeUpdate.ExecuteNonQueryAsync(cancellationToken) == 0)
                    throw new InvalidOperationException("计算结果落库时提交头发生并发漂移。");
                return ComputeApplyOutcome.Applied;
            }

            // 空推进：版本与 section 集不变，仅前移模拟时钟与配表指纹（checksum 覆盖 section，无需重算）。
            // 行锁已保证串行，版本谓词仍是最后防线；漂移时与下方全量更新一致抛错回滚。
            await using (var headUpdate = new NpgsqlCommand("""
                UPDATE game.player_state_heads
                SET last_simulated_at = $2, game_data_fingerprint = $3, updated_at = $4
                WHERE player_id = $1 AND state_version = $5
                """, connection, transaction))
            {
                headUpdate.Parameters.Add(new NpgsqlParameter { Value = playerId });
                headUpdate.Parameters.Add(new NpgsqlParameter { Value = lastSimulatedAt });
                headUpdate.Parameters.Add(new NpgsqlParameter { Value = gameDataFingerprint });
                headUpdate.Parameters.Add(new NpgsqlParameter { Value = now });
                headUpdate.Parameters.Add(new NpgsqlParameter { Value = initialHeadVersion });
                if (await headUpdate.ExecuteNonQueryAsync(cancellationToken) == 0)
                    throw new InvalidOperationException("计算结果落库时提交头发生并发漂移。");
            }
            return ComputeApplyOutcome.Applied;
        }

        // 封顶尾段「只推时钟」会让目标版本前进而本节集合为空：跳过 upsert 直接更新提交头。
        var applied = deduped.Length == 0
            ? []
            : await UpsertSectionsAsync(connection, transaction, deduped, cancellationToken);
        // 仅当这次 UPSERT 真正写入了更新版本时才重建关系型行动队列（RETURNING 集合判定）。
        foreach (var write in deduped)
        {
            if (write.SectionKind == PlayerSectionKinds.ActionQueue
                && applied.Contains((write.PlayerId, write.SectionKind)))
            {
                await ApplyActionQueueAsync(connection, transaction,
                    new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion, write.SchemaVersion,
                        write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt),
                    cancellationToken);
            }
        }

        // 冷挂机回写同样维护读模型投影（建筑拥挤计数依赖 current_node_id）：补算迁地/上下线
        // 状态变化经本路径落库时必须同步投影，否则节点使用人数会按滞留旧节点聚合。
        // 不算玩家活跃——last_active_at 不推进，避免扭曲冷扫描窗口口径。
        var projectable = deduped
            .Where(write => applied.Contains((write.PlayerId, write.SectionKind))
                && write.SectionKind is PlayerSectionKinds.Progression
                    or PlayerSectionKinds.World
                    or PlayerSectionKinds.Settings)
            .Select(write => new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion, write.SchemaVersion,
                write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt))
            .ToArray();
        if (projectable.Length > 0)
            await UpsertProjectionAsync(connection, transaction, playerId, projectable, now, markActive: false, cancellationToken);

        var checkpoints = await ReadSectionChecksumsAsync(connection, transaction, playerId, cancellationToken);
        var headChecksum = ComputeHeadChecksum(checkpoints, out _);
        // 提交头条件更新兜底：行锁已保证串行，此处仍带版本谓词作为最后防线。
        await using (var headUpdate = new NpgsqlCommand("""
            UPDATE game.player_state_heads
            SET state_version = $2, last_simulated_at = $3, game_data_fingerprint = $4,
                checksum = $5, updated_at = $6
            WHERE player_id = $1 AND state_version = $7
            """, connection, transaction))
        {
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = playerId });
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = targetStateVersion });
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = lastSimulatedAt });
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = gameDataFingerprint });
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = headChecksum });
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = now });
            headUpdate.Parameters.Add(new NpgsqlParameter { Value = initialHeadVersion });
            if (await headUpdate.ExecuteNonQueryAsync(cancellationToken) == 0)
                throw new InvalidOperationException("计算结果落库时提交头发生并发漂移。");
        }
        return ComputeApplyOutcome.Applied;
    }

    /// <summary>
    /// section 合批 upsert：unnest 数组单语句写入，ON CONFLICT 只接受更高版本；
    /// RETURNING 精确回传真实写入的 (player_id, section_kind) 集合，保持逐 section applied 判定语义。
    /// SELECT 内按 section_kind 固定行序，调用方必须先持提交头行锁（死锁约定）。
    /// </summary>
    private static async Task<HashSet<(Guid PlayerId, string SectionKind)>> UpsertSectionsAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        IReadOnlyList<SectionWrite> writes,
        CancellationToken cancellationToken)
    {
        var count = writes.Count;
        var playerIds = new Guid[count];
        var sectionKinds = new string[count];
        var stateVersions = new long[count];
        var schemaVersions = new int[count];
        var codecs = new string[count];
        var payloads = new byte[count][];
        var rawBytes = new int[count];
        var storedBytes = new int[count];
        var checksums = new string[count];
        var updatedAts = new DateTimeOffset[count];
        for (var i = 0; i < count; i++)
        {
            var write = writes[i];
            write.Validate();
            VerifySectionPayload(new StoredSection(write.PlayerId, write.SectionKind, write.StateVersion,
                write.SchemaVersion, write.Codec, write.Payload.ToArray(), write.RawBytes, write.Checksum, write.UpdatedAt));
            playerIds[i] = write.PlayerId;
            sectionKinds[i] = write.SectionKind;
            stateVersions[i] = write.StateVersion;
            schemaVersions[i] = write.SchemaVersion;
            codecs[i] = write.Codec;
            payloads[i] = write.Payload.ToArray();
            rawBytes[i] = write.RawBytes;
            storedBytes[i] = write.Payload.Length;
            checksums[i] = write.Checksum;
            updatedAts[i] = write.UpdatedAt;
        }
        return await UpsertSectionsAsync(connection, transaction,
            playerIds, sectionKinds, stateVersions, schemaVersions, codecs, payloads,
            rawBytes, storedBytes, checksums, updatedAts, cancellationToken);
    }

    /// <inheritdoc cref="UpsertSectionsAsync(NpgsqlConnection, NpgsqlTransaction, IReadOnlyList{SectionWrite}, CancellationToken)"/>
    private static async Task<HashSet<(Guid PlayerId, string SectionKind)>> UpsertSectionsAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        IReadOnlyList<FlushQueueItem> items,
        CancellationToken cancellationToken)
    {
        var count = items.Count;
        var playerIds = new Guid[count];
        var sectionKinds = new string[count];
        var stateVersions = new long[count];
        var schemaVersions = new int[count];
        var codecs = new string[count];
        var payloads = new byte[count][];
        var rawBytes = new int[count];
        var storedBytes = new int[count];
        var checksums = new string[count];
        var updatedAts = new DateTimeOffset[count];
        for (var i = 0; i < count; i++)
        {
            var item = items[i];
            item.Validate();
            VerifySectionPayload(ToStoredSection(item));
            playerIds[i] = item.PlayerId;
            sectionKinds[i] = item.SectionKind;
            stateVersions[i] = item.StateVersion;
            schemaVersions[i] = item.SchemaVersion;
            codecs[i] = item.Codec;
            payloads[i] = item.Payload;
            rawBytes[i] = item.RawBytes;
            storedBytes[i] = item.Payload.Length;
            checksums[i] = item.Checksum;
            updatedAts[i] = item.UpdatedAt;
        }
        return await UpsertSectionsAsync(connection, transaction,
            playerIds, sectionKinds, stateVersions, schemaVersions, codecs, payloads,
            rawBytes, storedBytes, checksums, updatedAts, cancellationToken);
    }

    private static async Task<HashSet<(Guid PlayerId, string SectionKind)>> UpsertSectionsAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid[] playerIds,
        string[] sectionKinds,
        long[] stateVersions,
        int[] schemaVersions,
        string[] codecs,
        byte[][] payloads,
        int[] rawBytes,
        int[] storedBytes,
        string[] checksums,
        DateTimeOffset[] updatedAts,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            INSERT INTO game.player_state_sections
                (player_id, section_kind, section_version, schema_version, codec, payload,
                 raw_bytes, stored_bytes, checksum, updated_at)
            SELECT t.player_id, t.section_kind, t.section_version, t.schema_version, t.codec, t.payload,
                   t.raw_bytes, t.stored_bytes, t.checksum, t.updated_at
            FROM unnest($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                AS t(player_id, section_kind, section_version, schema_version, codec, payload,
                     raw_bytes, stored_bytes, checksum, updated_at)
            ORDER BY t.section_kind
            ON CONFLICT (player_id, section_kind) DO UPDATE SET
                section_version = EXCLUDED.section_version,
                schema_version = EXCLUDED.schema_version,
                codec = EXCLUDED.codec,
                payload = EXCLUDED.payload,
                raw_bytes = EXCLUDED.raw_bytes,
                stored_bytes = EXCLUDED.stored_bytes,
                checksum = EXCLUDED.checksum,
                updated_at = EXCLUDED.updated_at
            WHERE EXCLUDED.section_version > game.player_state_sections.section_version
            RETURNING player_id, section_kind
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerIds });
        command.Parameters.Add(new NpgsqlParameter { Value = sectionKinds });
        command.Parameters.Add(new NpgsqlParameter { Value = stateVersions });
        command.Parameters.Add(new NpgsqlParameter { Value = schemaVersions });
        command.Parameters.Add(new NpgsqlParameter { Value = codecs });
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Bytea, Value = payloads });
        command.Parameters.Add(new NpgsqlParameter { Value = rawBytes });
        command.Parameters.Add(new NpgsqlParameter { Value = storedBytes });
        command.Parameters.Add(new NpgsqlParameter { Value = checksums });
        command.Parameters.Add(new NpgsqlParameter { Value = updatedAts });
        var applied = new HashSet<(Guid, string)>(playerIds.Length);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            applied.Add((reader.GetGuid(0), reader.GetString(1)));
        }
        return applied;
    }

    private static NpgsqlBatch CreateFlushLockBatch(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid playerId)
    {
        // 同一批按语句顺序先通过专用函数锁身份行，再锁提交头。事务结束前头元数据不会被其他写者修改。
        var batch = connection.CreateBatch();
        batch.Transaction = transaction;
        var identityLock = new NpgsqlBatchCommand("SELECT game.lock_player_for_section_flush($1)");
        identityLock.Parameters.Add(new NpgsqlParameter { Value = playerId });
        batch.BatchCommands.Add(identityLock);
        var headLock = new NpgsqlBatchCommand("""
            SELECT state_version, last_simulated_at, game_data_fingerprint
            FROM game.player_state_heads WHERE player_id = $1 FOR UPDATE
            """);
        headLock.Parameters.Add(new NpgsqlParameter { Value = playerId });
        batch.BatchCommands.Add(headLock);
        return batch;
    }

    private static async ValueTask<HeadMetadata?> ReadLockedHeadAsync(NpgsqlDataReader reader, CancellationToken cancellationToken)
    {
        if (!await reader.ReadAsync(cancellationToken) || reader.IsDBNull(0) || !reader.GetBoolean(0))
            throw new InvalidDataException("刷盘目标玩家身份不存在。");
        await reader.NextResultAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new HeadMetadata(reader.GetInt64(0), reader.GetFieldValue<DateTimeOffset>(1), reader.GetString(2))
            : null;
    }

    private static async Task<(HeadMetadata? Head, FlushQueueItem[] Items)> LockAndReadClaimsAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, ArraySegment<FlushClaim> group,
        long[] queueIds, Guid leaseToken, CancellationToken cancellationToken)
    {
        const string projection = """
            SELECT section_kind, schema_version, codec, payload, raw_bytes, checksum, attempts,
                   next_attempt_at, updated_at, game_data_fingerprint, last_simulated_at
            FROM platform.section_flush_queue
            """;
        // 没有落选行时，取回存档的同时锁定全部编号，读取后核对行数即可。
        const string direct = $"""
            {projection}
            WHERE queue_id = ANY($1) AND status = 'pending' AND lease_token = $2
              AND player_id = $3 AND state_version = $4
            ORDER BY queue_id FOR UPDATE
            """;
        // 含旧版时锁定并核对整组，仅读取数组前段的胜者载荷。两个路径均按主键顺序加锁。
        const string grouped = $"""
            WITH locked AS (
                SELECT queue_id FROM platform.section_flush_queue
                WHERE queue_id = ANY($1) AND status = 'pending' AND lease_token = $2
                ORDER BY queue_id FOR UPDATE
            )
            {projection}
            WHERE queue_id = ANY(($1)[1:$5]) AND player_id = $3 AND state_version = $4
              AND (SELECT count(*) FROM locked) = cardinality($1)
            ORDER BY queue_id
            """;
        await using var batch = CreateFlushLockBatch(connection, transaction, group[0].PlayerId);
        var hasSuperseded = queueIds.Length != group.Count;
        var command = new NpgsqlBatchCommand(hasSuperseded ? grouped : direct);
        command.Parameters.Add(new NpgsqlParameter { Value = queueIds });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { Value = group[0].PlayerId });
        command.Parameters.Add(new NpgsqlParameter { Value = group[0].StateVersion });
        if (hasSuperseded) command.Parameters.Add(new NpgsqlParameter { Value = group.Count });
        batch.BatchCommands.Add(command);
        await using var reader = await batch.ExecuteReaderAsync(cancellationToken);
        var head = await ReadLockedHeadAsync(reader, cancellationToken);
        await reader.NextResultAsync(cancellationToken);
        var items = new FlushQueueItem[group.Count];
        var index = 0;
        var kindsMatch = true;
        while (await reader.ReadAsync(cancellationToken))
        {
            var claim = group[index];
            kindsMatch &= reader.GetString(0) == claim.SectionKind;
            items[index++] = new FlushQueueItem(
                claim.QueueId, claim.PlayerId, claim.SectionKind, claim.StateVersion, reader.GetInt32(1),
                reader.GetString(2), reader.GetFieldValue<byte[]>(3), reader.GetInt32(4), reader.GetString(5),
                reader.GetFieldValue<DateTimeOffset>(8), reader.GetInt32(6), reader.GetFieldValue<DateTimeOffset>(7),
                leaseToken, reader.GetString(9),
                reader.IsDBNull(10) ? null : reader.GetFieldValue<DateTimeOffset>(10));
        }
        if (index != group.Count)
            throw new InvalidOperationException("刷盘队列认领已失效，不可应用旧认领载荷。");
        if (!kindsMatch)
            throw new InvalidOperationException("刷盘队列认领行发生变更。");
        return (head, items);
    }

    /// <summary>
    /// 首次建头前，正式分段不保存指纹与模拟时钟。缺段各取最高待刷版本，先落其中最低一档，
    /// 让最后补齐的分段仍能提供最高版本的元数据。同版可分批累计，旧行不会阻塞彼此的胜者。
    /// </summary>
    private static async ValueTask<bool> DeferOutOfOrderFirstFlushAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction,
        FlushQueueItem first, long[] queueIds, CancellationToken cancellationToken)
    {
        // 持有身份锁与本组认领锁；其余行只读，不等被跳过的锁。退回队尾，让未认领的缺段先行。
        await using var defer = new NpgsqlCommand("""
            UPDATE platform.section_flush_queue
            SET lease_until = NULL, lease_token = NULL, updated_at = now()
            WHERE queue_id = ANY($1) AND lease_token = $2
              AND $4 <> (
                  SELECT min(latest) FROM (
                      SELECT max(q.state_version) AS latest FROM platform.section_flush_queue q
                      WHERE q.player_id = $3 AND q.status = 'pending'
                        AND NOT EXISTS (
                            SELECT 1 FROM game.player_state_sections s
                            WHERE s.player_id = q.player_id AND s.section_kind = q.section_kind)
                      GROUP BY q.section_kind
                  ) missing)
            """, connection, transaction);
        defer.Parameters.AddWithValue(queueIds);
        defer.Parameters.AddWithValue(first.LeaseToken);
        defer.Parameters.AddWithValue(first.PlayerId);
        defer.Parameters.AddWithValue(first.StateVersion);
        return await defer.ExecuteNonQueryAsync(cancellationToken) > 0;
    }

    private static async Task ApplyLockedBatchAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction,
        FlushQueueItem[] items, long[] queueIds,
        HeadMetadata? existingHead, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var first = items[0];
        foreach (var item in items)
        {
            if (item.PlayerId != first.PlayerId || item.StateVersion != first.StateVersion)
                throw new InvalidDataException("section 批次必须属于同一玩家和状态版本。");
            ValidateQueueItem(item, requireLease: queueIds.Length > 0);
        }

        // 合批 upsert 单语句落库；RETURNING 精确给出真正写入的 (player, kind) 集合，
        // 保持「逐 section affected-rows → applied」判定语义不变。
        var appliedKeys = await UpsertSectionsAsync(connection, transaction, items, cancellationToken);
        List<StoredSection>? appliedProjectable = null;
        foreach (var item in items)
        {
            if (!appliedKeys.Contains((item.PlayerId, item.SectionKind))) continue;
            // 仅当这次 UPSERT 真正写入了更新版本时才重建关系型行动队列。
            // PostgreSQL 的 ON CONFLICT ... WHERE 对旧版本不回行，不能让旧载荷删除新队列。
            if (item.SectionKind == PlayerSectionKinds.ActionQueue)
            {
                await ApplyActionQueueAsync(connection, transaction, ToStoredSection(item), cancellationToken);
            }
            else if (item.SectionKind is PlayerSectionKinds.Progression or PlayerSectionKinds.World or PlayerSectionKinds.Settings)
            {
                (appliedProjectable ??= new(3)).Add(ToStoredSection(item));
            }
        }

        var checkpoints = await ReadSectionChecksumsAsync(connection, transaction, first.PlayerId, cancellationToken);
        var hasCompleteState = true;
        foreach (var kind in PlayerSectionKinds.All)
        {
            var found = false;
            for (var j = 0; j < checkpoints.Count; j++)
            {
                if (checkpoints[j].SectionKind == kind)
                {
                    found = true;
                    break;
                }
            }
            if (!found)
            {
                hasCompleteState = false;
                break;
            }
        }

        if (hasCompleteState)
        {
            var headChecksum = ComputeHeadChecksum(checkpoints, out var maxSectionVersion);

            string? firstFingerprint = null;
            DateTimeOffset? maxSimulatedAt = null;
            // 同组已经校验过版本一致，只有本组仍是最高版本时才能推进时钟和指纹。
            if (first.StateVersion == maxSectionVersion)
            {
                foreach (var item in items)
                {
                    if (!string.IsNullOrWhiteSpace(item.GameDataFingerprint))
                    {
                        if (firstFingerprint is null)
                        {
                            firstFingerprint = item.GameDataFingerprint;
                        }
                        else if (!string.Equals(firstFingerprint, item.GameDataFingerprint, StringComparison.Ordinal))
                        {
                            throw new InvalidDataException("同一玩家状态版本携带了冲突的游戏数据指纹。");
                        }
                    }
                    if (item.LastSimulatedAt is not null)
                    {
                        if (maxSimulatedAt is null || item.LastSimulatedAt.Value > maxSimulatedAt.Value)
                            maxSimulatedAt = item.LastSimulatedAt.Value;
                    }
                }
            }

            // 旧 worker 可能只提交了较低版本 section；没有当前最高版本的元数据时，
            // 保留数据库已有 head，避免把 last_simulated_at/指纹回拨。
            var fingerprint = firstFingerprint ?? existingHead?.GameDataFingerprint;
            var lastSimulatedAt = maxSimulatedAt ?? existingHead?.LastSimulatedAt ?? first.UpdatedAt;
            if (existingHead is not null && existingHead.LastSimulatedAt > lastSimulatedAt)
                lastSimulatedAt = existingHead.LastSimulatedAt;
            if (string.IsNullOrWhiteSpace(fingerprint) && existingHead is null)
                throw new InvalidDataException("完整 section 缺少游戏数据指纹，无法建立提交头。");
            if (first.StateVersion != maxSectionVersion && existingHead is null)
                throw new InvalidDataException("完整 section 缺少当前版本元数据，无法建立提交头。");
            var headVersion = Math.Max(maxSectionVersion, existingHead?.StateVersion ?? 0);
            await using (var command = new NpgsqlCommand("""
                INSERT INTO game.player_state_heads
                    (player_id, state_version, schema_version, last_simulated_at,
                     game_data_fingerprint, checksum, updated_at)
                VALUES ($1, $2, $3, $4, $5, $6, $7)
                ON CONFLICT (player_id) DO UPDATE SET
                    state_version = EXCLUDED.state_version,
                    schema_version = EXCLUDED.schema_version,
                    last_simulated_at = GREATEST(game.player_state_heads.last_simulated_at, EXCLUDED.last_simulated_at),
                    game_data_fingerprint = EXCLUDED.game_data_fingerprint,
                    checksum = EXCLUDED.checksum,
                    updated_at = EXCLUDED.updated_at
                WHERE EXCLUDED.state_version > game.player_state_heads.state_version
                   OR (EXCLUDED.state_version = game.player_state_heads.state_version
                       AND EXCLUDED.checksum <> game.player_state_heads.checksum)
                """, connection, transaction))
            {
                command.Parameters.Add(new NpgsqlParameter { Value = first.PlayerId });
                command.Parameters.Add(new NpgsqlParameter { Value = headVersion });
                command.Parameters.Add(new NpgsqlParameter { Value = first.SchemaVersion });
                command.Parameters.Add(new NpgsqlParameter { Value = lastSimulatedAt });
                command.Parameters.Add(new NpgsqlParameter { Value = fingerprint });
                command.Parameters.Add(new NpgsqlParameter { Value = headChecksum });
                command.Parameters.Add(new NpgsqlParameter { Value = now });
                await command.ExecuteNonQueryAsync(cancellationToken);
            }
        }

        // 读模型投影与真源提交同事务顺带维护：仅含实质投影字段或投影行缺失时写入，减少非投影段刷盘对投影表的行锁与写放大。
        if (appliedProjectable is not null)
            await UpsertProjectionAsync(connection, transaction, first.PlayerId,
                appliedProjectable, now, markActive: true, cancellationToken);
        else
            await EnsureProjectionRowExistsAsync(connection, transaction, first.PlayerId, now, cancellationToken);

        // 已落盘收件箱行按 queue_id 主键删除（含被新版本取代的落选行）；租约令牌双确认，
        // 绝不误删本批之外或其他 worker 认领的行。写入方为纯 INSERT，与本删除不共享元组。
        if (queueIds.Length > 0)
        {
            await using var delete = new NpgsqlCommand("""
                DELETE FROM platform.section_flush_queue
                WHERE queue_id = ANY($1) AND lease_token = $2
                """, connection, transaction);
            delete.Parameters.Add(new NpgsqlParameter { Value = queueIds });
            delete.Parameters.Add(new NpgsqlParameter { Value = items[0].LeaseToken });
            await delete.ExecuteNonQueryAsync(cancellationToken);
        }
        else
        {
            // 同步直写路径顺带清理尚未被 worker 认领的同版本或更旧版本队列行，减少后台冗余空刷。
            await using var prune = new NpgsqlCommand("""
                DELETE FROM platform.section_flush_queue
                WHERE player_id = $1
                  AND section_kind = ANY($2)
                  AND state_version <= $3
                  AND status = 'pending'
                  AND lease_token IS NULL
                """, connection, transaction);
            prune.Parameters.Add(new NpgsqlParameter { Value = first.PlayerId });
            prune.Parameters.Add(new NpgsqlParameter { Value = Array.ConvertAll(items, static item => item.SectionKind) });
            prune.Parameters.Add(new NpgsqlParameter { Value = first.StateVersion });
            await prune.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    private static void ValidateQueueItem(FlushQueueItem item, bool requireLease = true)
    {
        item.Validate(requireLease);
        if (item.SchemaVersion != SectionCodec.CurrentSchemaVersion)
            throw new InvalidDataException("section 队列 schema 版本不受支持。");
    }

    /// <summary>section 行的轻量检查点，用于重算提交头校验和而不必取回完整载荷。</summary>
    private sealed record SectionCheckpoint(string SectionKind, long SectionVersion, string Checksum);

    /// <summary>既有提交头的元数据子集，用于保留 last_simulated_at/指纹不回拨。</summary>
    private sealed record HeadMetadata(long StateVersion, DateTimeOffset LastSimulatedAt, string GameDataFingerprint);

    private static async Task<IReadOnlyList<SectionCheckpoint>> ReadSectionChecksumsAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            SELECT section_kind, section_version, checksum
            FROM game.player_state_sections
            WHERE player_id = $1
            ORDER BY section_kind
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        var checksums = new List<SectionCheckpoint>(PlayerSectionKinds.All.Count);
        while (await reader.ReadAsync(cancellationToken))
        {
            checksums.Add(new SectionCheckpoint(reader.GetString(0), reader.GetInt64(1), reader.GetString(2)));
        }

        return checksums;
    }

    private static async Task ApplyActionQueueAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        StoredSection stored,
        CancellationToken cancellationToken)
    {
        var actions = SectionCodec.Decode<List<QueuedActionState>>(stored);
        await using (var delete = new NpgsqlCommand("DELETE FROM game.player_action_queue WHERE player_id = $1", connection, transaction))
        {
            delete.Parameters.Add(new NpgsqlParameter { Value = stored.PlayerId });
            await delete.ExecuteNonQueryAsync(cancellationToken);
        }
        if (actions.Count == 0) return;

        // 关系型行动队列整批重建：DELETE 之后一条 unnest INSERT 落齐全部槽位。
        var count = actions.Count;
        var slots = new short[count];
        var actionIds = new string[count];
        var actionPayloads = new byte[count][];
        var statuses = new string[count];
        var idempotencyKeys = new string[count];
        for (var slot = 0; slot < count; slot++)
        {
            var action = actions[slot];
            slots[slot] = (short)slot;
            actionIds[slot] = action.Intent.ActionId.Value;
            actionPayloads[slot] = JsonSerializer.SerializeToUtf8Bytes(action.Intent, ServerJson.Options);
            statuses[slot] = action.Status.ToString().ToLowerInvariant();
            idempotencyKeys[slot] = $"action:{action.Id:D}";
        }
        await using (var insert = new NpgsqlCommand("""
            INSERT INTO game.player_action_queue
                (player_id, slot, action_id, action_payload, action_version, status, next_due_at, idempotency_key, updated_at)
            SELECT $1, t.slot, t.action_id, t.action_payload, $2, t.status, NULL, t.idempotency_key, $3
            FROM unnest($4, $5, $6, $7, $8)
                AS t(slot, action_id, action_payload, status, idempotency_key)
            """, connection, transaction))
        {
            insert.Parameters.Add(new NpgsqlParameter { Value = stored.PlayerId });
            insert.Parameters.Add(new NpgsqlParameter { Value = stored.StateVersion });
            insert.Parameters.Add(new NpgsqlParameter { Value = stored.UpdatedAt });
            insert.Parameters.Add(new NpgsqlParameter { Value = slots });
            insert.Parameters.Add(new NpgsqlParameter { Value = actionIds });
            insert.Parameters.Add(new NpgsqlParameter { NpgsqlDbType = NpgsqlDbType.Array | NpgsqlDbType.Bytea, Value = actionPayloads });
            insert.Parameters.Add(new NpgsqlParameter { Value = statuses });
            insert.Parameters.Add(new NpgsqlParameter { Value = idempotencyKeys });
            await insert.ExecuteNonQueryAsync(cancellationToken);
        }
    }

    private static StoredSection ToStoredSection(FlushQueueItem item) =>
        new(item.PlayerId, item.SectionKind, item.StateVersion, item.SchemaVersion, item.Codec,
            item.Payload, item.RawBytes, item.Checksum, item.UpdatedAt);

    /// <summary>
    /// 由 section 检查点重建提交头校验和；格式必须与 SectionCodec.ComputeHeadChecksum 完全一致。
    /// </summary>
    private static string ComputeHeadChecksum(IReadOnlyList<SectionCheckpoint> checkpoints, out long maxSectionVersion)
    {
        var builder = new StringBuilder(checkpoints.Count * 96);
        maxSectionVersion = 0;
        for (var i = 0; i < checkpoints.Count; i++)
        {
            var cp = checkpoints[i];
            if (cp.SectionVersion > maxSectionVersion) maxSectionVersion = cp.SectionVersion;
            if (i > 0) builder.Append('|');
            builder.Append(cp.SectionKind).Append(':').Append(cp.SectionVersion).Append(':').Append(cp.Checksum);
        }
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(builder.ToString())));
    }

    /// <summary>
    /// 顺带维护 game.player_projection 读模型：只取本批真实写入的 section 中可投影的字段，
    /// 未涉及的字段保留既有值；markActive 时 last_active_at 随真源提交刷新
    /// （ComputeNode 冷挂机回写不算玩家活跃，不推进该字段，避免扭曲冷扫描窗口口径）。
    /// </summary>
    private static async Task UpsertProjectionAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        IReadOnlyList<StoredSection> applied,
        DateTimeOffset now,
        bool markActive,
        CancellationToken cancellationToken)
    {
        double? realmRank = null;
        double? experience = null;
        double? lifetimeExperience = null;
        double? duelWins = null;
        double? duelLosses = null;
        string? nodeId = null;
        string? presence = null;
        string? avatar = null;
        DateTimeOffset? offlineSince = null;
        DateTimeOffset? monthlyCardExpiresAt = null;
        var hasSettings = false;
        foreach (var item in applied)
        {
            switch (item.SectionKind)
            {
                case PlayerSectionKinds.Progression:
                    (realmRank, experience, lifetimeExperience, duelWins, duelLosses) = ReadProgressionProjection(item);
                    break;
                case PlayerSectionKinds.World:
                    nodeId = ReadProjectionString(item, "nodeId");
                    break;
                case PlayerSectionKinds.Settings:
                    hasSettings = true;
                    (presence, offlineSince, avatar, monthlyCardExpiresAt) = ReadSettingsProjection(item);
                    break;
            }
        }

        await using var command = new NpgsqlCommand("""
            INSERT INTO game.player_projection
                (player_id, realm_rank, experience, lifetime_experience, duel_wins, duel_losses, avatar,
                 current_node_id, presence, offline_since, monthly_card_expires_at, last_active_at, projection_version, updated_at)
            VALUES ($1, COALESCE($2, 0), COALESCE($3, 0), COALESCE($4, 0), COALESCE($5, 0), COALESCE($6, 0), COALESCE($9, 'player'),
                    $7, COALESCE($8, 'offline'), CASE WHEN $12 THEN $13 ELSE NULL END, $14, $10, 1, $10)
            ON CONFLICT (player_id) DO UPDATE SET
                realm_rank = COALESCE($2, game.player_projection.realm_rank),
                experience = COALESCE($3, game.player_projection.experience),
                lifetime_experience = COALESCE($4, game.player_projection.lifetime_experience),
                duel_wins = COALESCE($5, game.player_projection.duel_wins),
                duel_losses = COALESCE($6, game.player_projection.duel_losses),
                avatar = COALESCE($9, game.player_projection.avatar),
                current_node_id = COALESCE($7, game.player_projection.current_node_id),
                presence = COALESCE($8, game.player_projection.presence),
                offline_since = CASE WHEN $12 THEN $13 ELSE game.player_projection.offline_since END,
                monthly_card_expires_at = CASE
                    WHEN $14 IS NOT NULL AND (game.player_projection.monthly_card_expires_at IS NULL OR $14 > game.player_projection.monthly_card_expires_at)
                        THEN $14
                    ELSE game.player_projection.monthly_card_expires_at
                END,
                last_active_at = CASE WHEN $11 THEN $10 ELSE game.player_projection.last_active_at END,
                projection_version = game.player_projection.projection_version + 1,
                updated_at = $10
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)realmRank ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)experience ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)lifetimeExperience ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)duelWins ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)duelLosses ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)nodeId ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)presence ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = (object?)avatar ?? DBNull.Value });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        command.Parameters.Add(new NpgsqlParameter { Value = markActive });
        // 离线锚点允许写回 NULL（转在线清空）：以「本批是否含 settings」判定是否权威覆写，不能用 COALESCE。
        command.Parameters.Add(new NpgsqlParameter { Value = hasSettings });
        command.Parameters.Add(new NpgsqlParameter
        {
            Value = (object?)offlineSince ?? DBNull.Value,
            NpgsqlDbType = NpgsqlDbType.TimestampTz
        });
        command.Parameters.Add(new NpgsqlParameter
        {
            Value = (object?)monthlyCardExpiresAt ?? DBNull.Value,
            NpgsqlDbType = NpgsqlDbType.TimestampTz
        });
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    private static async Task EnsureProjectionRowExistsAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        Guid playerId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            INSERT INTO game.player_projection (player_id, last_active_at, updated_at)
            VALUES ($1, $2, $2)
            ON CONFLICT (player_id) DO NOTHING
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = playerId });
        command.Parameters.Add(new NpgsqlParameter { Value = now });
        await command.ExecuteNonQueryAsync(cancellationToken);
    }

    internal static (double? RealmRank, double? Experience, double? LifetimeExperience, double? DuelWins, double? DuelLosses)
        ReadProgressionProjection(StoredSection item)
    {
        using var document = JsonDocument.Parse(SectionCodec.DecodeRaw(item.Codec, item.Payload));
        var root = document.RootElement;
        return (
            TryReadFiniteDouble(root, "realmLevel"),
            TryReadFiniteDouble(root, "experience"),
            TryReadFiniteDouble(root, "lifetimeExperience"),
            TryReadFiniteDouble(root, "duelWins"),
            TryReadFiniteDouble(root, "duelLosses"));
    }

    internal static (string? Presence, DateTimeOffset? OfflineSince, string? Avatar, DateTimeOffset? MonthlyCardExpiresAt) ReadSettingsProjection(StoredSection item)
    {
        using var document = JsonDocument.Parse(SectionCodec.DecodeRaw(item.Codec, item.Payload));
        var root = document.RootElement;
        string? presence = null;
        if (root.TryGetProperty("presence", out var presenceProp)
            && presenceProp.ValueKind == JsonValueKind.Number
            && presenceProp.TryGetInt32(out var code))
        {
            presence = code switch
            {
                (int)PresenceState.Offline => "offline",
                (int)PresenceState.Online => "online",
                (int)PresenceState.Suspended => "suspended",
                _ => null
            };
        }

        var offlineSince = root.TryGetProperty("offlineSinceAt", out var offlineProp)
            && offlineProp.ValueKind == JsonValueKind.String
            && offlineProp.TryGetDateTimeOffset(out var parsed)
                ? parsed.ToUniversalTime()
                : (DateTimeOffset?)null;

        string? avatar = null;
        if (root.TryGetProperty("avatar", out var avatarProp)
            && avatarProp.ValueKind == JsonValueKind.String)
        {
            var raw = avatarProp.GetString();
            if (!string.IsNullOrWhiteSpace(raw))
                avatar = raw.Length <= 64 ? raw : raw[..64];
        }

        DateTimeOffset? monthlyCardExpiresAt = null;
        if (root.TryGetProperty("monthlyCardExpiresAtUnixSeconds", out var mcProp)
            && mcProp.ValueKind == JsonValueKind.Number
            && mcProp.TryGetDouble(out var mcUnixSeconds)
            && double.IsFinite(mcUnixSeconds)
            && mcUnixSeconds > 0d)
        {
            monthlyCardExpiresAt = DateTimeOffset.FromUnixTimeMilliseconds((long)Math.Round(mcUnixSeconds * 1000d));
        }

        return (presence, offlineSince, avatar, monthlyCardExpiresAt);
    }

    private static double? TryReadFiniteDouble(JsonElement root, string property)
        => root.TryGetProperty(property, out var value)
            && value.ValueKind == JsonValueKind.Number
            && value.TryGetDouble(out var number)
            && double.IsFinite(number)
                ? number
                : null;

    private static string? ReadProjectionString(StoredSection item, string property)
    {
        using var document = JsonDocument.Parse(SectionCodec.DecodeRaw(item.Codec, item.Payload));
        return document.RootElement.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()
            : null;
    }

    /// <summary>整组释放 flush 队列租约：按 queue_id 定位本批认领行，attempts+1；超限转入 dead 死信态，否则按指数退避延后。</summary>
    private static async Task<int> ReleaseClaimsAsync(
        NpgsqlConnection connection,
        NpgsqlTransaction transaction,
        long[] queueIds,
        Guid leaseToken,
        string error,
        CancellationToken cancellationToken)
    {
        await using var command = new NpgsqlCommand("""
            UPDATE platform.section_flush_queue AS q
            SET attempts = q.attempts + 1,
                status = CASE WHEN q.attempts + 1 >= $4 THEN 'dead' ELSE 'pending' END,
                next_attempt_at = CASE WHEN q.attempts + 1 >= $4 THEN q.next_attempt_at
                    ELSE now() + LEAST((2 ^ LEAST(q.attempts + 1, 8)) * interval '1 second', interval '5 minutes') END,
                lease_until = NULL,
                lease_token = NULL,
                last_error = left($1, 512),
                updated_at = now()
            WHERE q.queue_id = ANY($2) AND q.lease_token = $3 AND q.status = 'pending'
            RETURNING (q.status = 'dead')
            """, connection, transaction);
        command.Parameters.Add(new NpgsqlParameter { Value = error });
        command.Parameters.Add(new NpgsqlParameter { Value = queueIds });
        command.Parameters.Add(new NpgsqlParameter { Value = leaseToken });
        command.Parameters.Add(new NpgsqlParameter { Value = MaxFlushAttempts });
        var deadCount = 0;
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
            if (reader.GetBoolean(0)) deadCount++;
        return deadCount;
    }
}

/// <summary>section 刷盘收件箱后台任务；队列故障不被静默吞掉。</summary>
public sealed class SectionFlushWorker(
    IPlayerStateRepository repository,
    ServerOptions options,
    ILogger<SectionFlushWorker> logger) : BackgroundService
{
    private readonly LogThrottle _loopErrorLog = new(TimeSpan.FromMinutes(1));

    /// <summary>
    /// 刷盘主循环：按 SectionFlushInterval 轮询 durable 刷盘队列，把到期分段按批落库
    /// （认领/应用/失败计数见 Debug 日志）；循环异常经节流记录后 2 秒退避重试，停机令牌取消即退出。
    /// </summary>
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        logger.LogInformation("SectionFlushWorker started batch={Batch} interval={Interval}.", options.SectionFlushBatchSize, options.SectionFlushInterval);
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                var result = await repository.FlushPendingAsync(options.SectionFlushBatchSize, options.SectionFlushLease, stoppingToken);
                if (result.Claimed > 0)
                {
                    logger.LogDebug("section flush claimed={Claimed} applied={Applied} failed={Failed} durationMs={DurationMs}",
                        result.Claimed, result.Applied, result.Failed, result.Duration.TotalMilliseconds);
                }
                if (!await HostedLoopSupport.DelayQuietlyAsync(options.SectionFlushInterval, stoppingToken)) break;
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                break;
            }
            catch (Exception ex)
            {
                if (_loopErrorLog.TryAcquire())
                    logger.LogError(ex, "SectionFlushWorker 循环失败，将在下个周期重试。");
                if (!await HostedLoopSupport.DelayQuietlyAsync(TimeSpan.FromSeconds(2), stoppingToken)) break;
            }
        }
    }
}
