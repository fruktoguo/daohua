using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Npgsql;

namespace Server.Clean.AccountAbuse;

/// <summary>账号检测策略、脱敏关联与审计的 PostgreSQL 权威存储。</summary>
public sealed class PostgresAccountRiskRepository(
    NpgsqlDataSource dataSource,
    AccountRiskPolicyRegistry policyRegistry,
    AccountRiskHasher hasher)
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    // 各风控入口共享数据源内的等待门；跨进程仍以数据库事务锁为准。
    private static readonly ConditionalWeakTable<NpgsqlDataSource, RefCountedGateMap<string>> SignalGates = new();
    private readonly ConcurrentDictionary<(string Key, int Threshold), byte> _saturatedNetworks = new();
    // 共享锁恢复并行后，风控仍给装载、心跳等共池操作保留连接。
    private readonly SemaphoreSlim _observeIo = new(8, 8);
    private readonly object _policyStateGate = new();
    private DateTimeOffset? _appliedPolicyAt;
    /// <summary>最近一次从数据库读取的策略快照。</summary>
    public AccountRiskPolicy CurrentPolicy => policyRegistry.Current;

    /// <summary>读取数据库中的最新策略，使运维变更跨进程生效；数据库读取并行，本地提交按更新时间线性化。</summary>
    public async ValueTask<AccountRiskPolicy> LoadPolicyAsync(CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("SELECT payload, updated_at FROM platform.account_risk_policy WHERE policy_id = 1", connection);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        AccountRiskPolicy policy;
        DateTimeOffset? updatedAt;
        if (!await reader.ReadAsync(cancellationToken))
        {
            policy = AccountRiskPolicy.Default;
            updatedAt = null;
        }
        else
        {
            var raw = reader.GetString(0);
            policy = JsonSerializer.Deserialize<AccountRiskPolicy>(raw, JsonOptions)
                ?? throw new InvalidOperationException("账号检测策略载荷无效。");
            policy.Validate();
            updatedAt = reader.GetFieldValue<DateTimeOffset>(1);
        }

        lock (_policyStateGate)
        {
            // 读取可能在本进程 Replace 提交前开始，旧结果不得覆盖已应用的新策略。
            if (!_appliedPolicyAt.HasValue || (updatedAt.HasValue && updatedAt.Value > _appliedPolicyAt.Value))
            {
                policyRegistry.Replace(policy);
                _appliedPolicyAt = updatedAt;
            }
        }
        return policy;
    }

    /// <summary>原子保存策略并记录不含敏感值的管理审计。</summary>
    public async ValueTask ReplacePolicyAsync(AccountRiskPolicy policy, CancellationToken cancellationToken = default)
    {
        policy.Validate();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            INSERT INTO platform.account_risk_policy(policy_id, payload, updated_at)
            VALUES (1, $1::jsonb, clock_timestamp()) ON CONFLICT (policy_id)
            DO UPDATE SET payload = EXCLUDED.payload,
                          updated_at = GREATEST(clock_timestamp(), platform.account_risk_policy.updated_at + interval '1 microsecond')
            RETURNING updated_at
            """, connection, transaction);
        command.Parameters.AddWithValue(JsonSerializer.Serialize(policy, JsonOptions));
        DateTimeOffset updatedAt;
        await using (var updatedReader = await command.ExecuteReaderAsync(cancellationToken))
        {
            if (!await updatedReader.ReadAsync(cancellationToken))
                throw new InvalidOperationException("账号检测策略保存未返回更新时间。");
            updatedAt = updatedReader.GetFieldValue<DateTimeOffset>(0);
        }
        await using var audit = new NpgsqlCommand("""
            INSERT INTO identity.audit_events(event_id,event_type,payload,occurred_at)
            VALUES ($1,'account-risk.policy.updated',$2::jsonb,now())
            """, connection, transaction);
        audit.Parameters.AddWithValue(Guid.NewGuid());
        audit.Parameters.AddWithValue(JsonSerializer.Serialize(policy, JsonOptions));
        await audit.ExecuteNonQueryAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        lock (_policyStateGate)
        {
            if (!_appliedPolicyAt.HasValue || updatedAt > _appliedPolicyAt.Value)
            {
                policyRegistry.Replace(policy);
                _appliedPolicyAt = updatedAt;
            }
        }
    }

    /// <summary>供运维面板读取可编辑策略和持久化更新时间。</summary>
    public async ValueTask<object> GetOpsOverviewAsync(CancellationToken cancellationToken = default)
    {
        var policy = await LoadPolicyAsync(cancellationToken);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var summary = new NpgsqlCommand("""
            SELECT
              (SELECT count(*) FROM identity.accounts),
              (SELECT count(DISTINCT signal_hash) FROM identity.account_risk_signals WHERE signal_kind = 'person'),
              (SELECT count(DISTINCT signal_hash) FROM identity.account_risk_signals WHERE signal_kind = 'device_id'),
              (SELECT count(*) FROM identity.accounts WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
              count(*) FILTER (WHERE decision = 'allow'), count(*) FILTER (WHERE decision = 'review'),
              count(*) FILTER (WHERE decision = 'deny'), count(*) FILTER (WHERE risk_score >= $1), count(*)
            FROM identity.account_risk_events
            WHERE occurred_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
            """, connection);
        summary.Parameters.AddWithValue(policy.RiskThreshold);
        AccountRiskStats stats;
        await using (var reader = await summary.ExecuteReaderAsync(cancellationToken))
        {
            await reader.ReadAsync(cancellationToken);
            stats = new(reader.GetInt64(0), reader.GetInt64(1), reader.GetInt64(2), reader.GetInt64(3),
                reader.GetInt64(4), reader.GetInt64(5), reader.GetInt64(6), reader.GetInt64(7), reader.GetInt64(8));
        }
        var events = new List<AccountRiskEventSummary>();
        await using var eventCommand = new NpgsqlCommand("""
            SELECT event_id, occurred_at, decision, risk_score, account_id, signals, reasons, event_kind
            FROM identity.account_risk_events ORDER BY occurred_at DESC LIMIT 100
            """, connection);
        await using (var reader = await eventCommand.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
            {
                var signals = JsonSerializer.Deserialize<AccountRiskSignalHash[]>(reader.GetString(5), JsonOptions)!;
                var reasons = JsonSerializer.Deserialize<string[]>(reader.GetString(6), JsonOptions)!;
                events.Add(new(reader.GetGuid(0), reader.GetFieldValue<DateTimeOffset>(1), reader.GetString(7), reader.GetString(2),
                    reader.GetInt32(3), reader.IsDBNull(4) ? null : reader.GetGuid(4).ToString("N")[..12],
                    Prefix(signals, AccountRiskSignalKind.DeviceId) ?? Prefix(signals, AccountRiskSignalKind.DeviceConfig),
                    Prefix(signals, AccountRiskSignalKind.Network) ?? Prefix(signals, AccountRiskSignalKind.Ip), reasons));
            }
        }
        var associations = new List<AccountRiskAssociationSummary>();
        await using var associationCommand = new NpgsqlCommand("""
            SELECT s.signal_kind || ':' || left(s.signal_hash,12), count(DISTINCT s.account_id),
                   array_agg(DISTINCT left(replace(s.account_id::text,'-',''),12)), max(s.last_seen_at),
                   (SELECT count(DISTINCT x.signal_hash) FROM identity.account_risk_signals x
                    WHERE x.account_id IN (SELECT y.account_id FROM identity.account_risk_signals y WHERE y.signal_kind=s.signal_kind AND y.signal_hash=s.signal_hash)
                      AND x.signal_kind='device_id'),
                   (SELECT count(DISTINCT x.signal_hash) FROM identity.account_risk_signals x
                    WHERE x.account_id IN (SELECT y.account_id FROM identity.account_risk_signals y WHERE y.signal_kind=s.signal_kind AND y.signal_hash=s.signal_hash)
                      AND x.signal_kind='network'),
                   COALESCE((SELECT max(e.risk_score) FROM identity.account_risk_events e
                    WHERE e.account_id IN (SELECT y.account_id FROM identity.account_risk_signals y WHERE y.signal_kind=s.signal_kind AND y.signal_hash=s.signal_hash)),0)
            FROM identity.account_risk_signals s GROUP BY s.signal_kind,s.signal_hash
            HAVING count(DISTINCT s.account_id) > 1 ORDER BY max(s.last_seen_at) DESC LIMIT 100
            """, connection);
        await using (var reader = await associationCommand.ExecuteReaderAsync(cancellationToken))
        {
            while (await reader.ReadAsync(cancellationToken))
                associations.Add(new(reader.GetString(0), checked((int)reader.GetInt64(1)), reader.GetFieldValue<string[]>(2),
                    checked((int)reader.GetInt64(4)), checked((int)reader.GetInt64(5)), reader.GetInt32(6), reader.GetFieldValue<DateTimeOffset>(3)));
        }
        await using var updated = new NpgsqlCommand("SELECT updated_at FROM platform.account_risk_policy WHERE policy_id=1", connection);
        var updatedAt = await updated.ExecuteScalarAsync(cancellationToken);
        return new { policy = new { policy.Enabled, policy.RequireDeviceSignal, policy.RegistrationEnabled, policy.MaxAccountsPerPerson, policy.MaxAccountsPerDevice,
            policy.MaxActiveAccountsPerDevice, DeviceQuotaOverrides = policy.DeviceQuotaOverrides ?? [],
            policy.RiskThreshold, policy.HighRiskAction, policy.Modules, updatedAt }, stats, recentEvents = events, associations };
    }

    /// <summary>记录无法正规化的外部设备信息拒绝，不保存原始信号。</summary>
    public async ValueTask RecordInvalidSignalsAsync(string eventKind, Guid? accountId, CancellationToken cancellationToken = default)
    {
        var decision = new AccountRiskDecision(false, "INVALID_RISK_SIGNALS", "设备校验信息无效。", [], 100, "deny", ["设备信息无效"]);
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var transaction = await connection.BeginTransactionAsync(cancellationToken);
        await AppendEventAsync(connection, transaction, accountId, decision, DateTimeOffset.UtcNow, cancellationToken, eventKind);
        await transaction.CommitAsync(cancellationToken);
    }

    /// <summary>认证成功后关联设备主体；握手可传入已读取的策略，确保观测与准入使用同一快照。</summary>
    public async ValueTask<AccountRiskDecision> ObserveLoginAsync(Guid accountId, AccountRiskSignals signals,
        CancellationToken cancellationToken = default, AccountRiskPolicy? policySnapshot = null, string eventKind = "login")
    {
        var policy = policySnapshot ?? await LoadPolicyAsync(cancellationToken);
        var hashes = hasher.Hash(signals, policy);
        var plan = policy.Enabled ? new ObservationPlan(hashes, policy, _saturatedNetworks) : null;
        while (true)
        {
            plan?.SelectLockModes();
            using var signalLease = await AcquireSignalLeaseAsync(dataSource, hashes, policy, registration: false, cancellationToken, plan);
            if (plan?.HasNewSharedHint() == true) continue;
            await _observeIo.WaitAsync(cancellationToken);
            try
            {
                await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
                await using var transaction = await connection.BeginTransactionAsync(System.Data.IsolationLevel.ReadCommitted, cancellationToken);
                var decision = await EvaluateAsync(connection, transaction, accountId, hashes, policy, cancellationToken,
                    registration: false, observation: plan);
                if (plan?.NeedsExclusiveRetry == true) continue; // 先回滚释放共享锁，不在事务内升级成排他锁。

                await using var batch = new NpgsqlBatch(connection, transaction);
                var now = DateTimeOffset.UtcNow;
                if (decision.Allowed && hashes.Count > 0) batch.BatchCommands.Add(SignalWrite(accountId, hashes, now));
                batch.BatchCommands.Add(EventWrite(accountId, decision, now, eventKind));
                // 同一批次的错误会跳过后续语句，只有关联与审计均成功才提交。
                batch.BatchCommands.Add(new NpgsqlBatchCommand("COMMIT"));
                await batch.ExecuteNonQueryAsync(cancellationToken);
                plan?.PublishConfirmedHints();
                return decision;
            }
            finally { _observeIo.Release(); }
        }
    }

    /// <summary>提示只选锁模式。共享模式仍从数据库读该账号以外的关联，低于阈值时退回事务排他路径。</summary>
    internal sealed class ObservationPlan
    {
        private readonly ConcurrentDictionary<(string Key, int Threshold), byte> _hints;
        private readonly (AccountRiskSignalHash Signal, string Key, int Threshold)[] _networks;
        private readonly HashSet<string> _shared = new(StringComparer.Ordinal);
        private readonly List<(string Key, int Threshold)> _confirmed = [];
        public bool NeedsExclusiveRetry { get; private set; }
        public bool IsShared(string key) => _shared.Contains(key);

        public ObservationPlan(IReadOnlyList<AccountRiskSignalHash> signals, AccountRiskPolicy policy,
            ConcurrentDictionary<(string Key, int Threshold), byte> hints)
        {
            _hints = hints;
            var ip = policy.Modules.Single(item => item.Id == "ipAddress");
            var network = policy.Modules.Single(item => item.Id == "network");
            _networks = [.. signals.Where(signal => signal.Kind switch
            {
                AccountRiskSignalKind.Ip => ip.Enabled,
                AccountRiskSignalKind.Network => network.Enabled,
                _ => false
            }).Select(signal => (signal, LockKey(signal), signal.Kind == AccountRiskSignalKind.Ip ? ip.Threshold : network.Threshold))];
        }

        public void SelectLockModes()
        {
            _shared.Clear();
            _confirmed.Clear();
            if (!_retried)
                foreach (var (_, key, threshold) in _networks)
                    if (_hints.ContainsKey((key, threshold))) _shared.Add(key);
            NeedsExclusiveRetry = false;
        }

        public bool HasNewSharedHint() => !_retried
            && _networks.Any(item => !_shared.Contains(item.Key) && _hints.ContainsKey((item.Key, item.Threshold)));
        private bool _retried;

        public void CheckCounts(IReadOnlyDictionary<(string Kind, string Hash), int> counts)
        {
            foreach (var (signal, key, threshold) in _networks)
            {
                var count = GetCount(counts, signal);
                if (count < threshold && IsShared(key))
                {
                    _hints.TryRemove((key, threshold), out _);
                    NeedsExclusiveRetry = _retried = true;
                }
                // 多一个才能保证换任一账号后，排除自己仍达到阈值。
                if (count > threshold && !IsShared(key)) _confirmed.Add((key, threshold));
            }
        }

        public void PublishConfirmedHints()
        {
            if (_confirmed.Count == 0) return;
            if (_hints.Count > 4096) _hints.Clear();
            foreach (var proof in _confirmed) _hints.TryAdd(proof, 0);
        }
    }

    /// <summary>先在本进程等待相同的风险键；不得在取池连接之后调用。</summary>
    internal static async ValueTask<RefCountedGateMap<string>.MultiReleaser?> AcquireSignalLeaseAsync(
        NpgsqlDataSource source, IReadOnlyList<AccountRiskSignalHash> signals, AccountRiskPolicy policy,
        bool registration, CancellationToken cancellationToken, ObservationPlan? observation = null) =>
        !policy.Enabled || (registration && !policy.RegistrationEnabled) || signals.Count == 0
            ? null
            : await SignalGates.GetValue(source, static _ => new(StringComparer.Ordinal))
                .AcquireOrderedAsync(signals.Select(LockKey).Where(key => observation?.IsShared(key) != true), StringComparer.Ordinal, cancellationToken);

    private static string LockKey(AccountRiskSignalHash signal) => $"{signal.Kind}:{signal.Hash}";

    /// <summary>按固定顺序持有信号锁，等待后在 ReadCommitted 快照中检查已提交的额度。</summary>
    internal static async ValueTask<AccountRiskDecision> EvaluateAsync(NpgsqlConnection connection, NpgsqlTransaction transaction,
        Guid accountId, IReadOnlyList<AccountRiskSignalHash> signals, AccountRiskPolicy policy, CancellationToken cancellationToken,
        bool registration = true, bool requireDeviceSignal = true, ObservationPlan? observation = null)
    {
        if (!policy.Enabled || (registration && !policy.RegistrationEnabled)) return new(true, null, null, signals);
        var deviceSignals = signals.Where(item => item.Kind is AccountRiskSignalKind.DeviceConfig or AccountRiskSignalKind.DeviceId).ToArray();
        // 所有设备模块关闭时不会因为必填规则让运维无法主动停用检测。
        var idEnabled = policy.Modules.Single(item => item.Id == "deviceId").Enabled;
        var configEnabled = policy.Modules.Single(item => item.Id == "deviceConfigHash").Enabled;
        var hasRequiredDevice = deviceSignals.Any(item => item.Kind == (idEnabled ? AccountRiskSignalKind.DeviceId : AccountRiskSignalKind.DeviceConfig));
        if (requireDeviceSignal && policy.RequireDeviceSignal && (idEnabled || configEnabled) && !hasRequiredDevice)
            return Deny(AccountRiskErrorCodes.RiskSignalRequired, FormatRiskMessage("SEC-S01"), signals, "设备信号缺失");
        if (signals.Any(item => item.Kind == AccountRiskSignalKind.Headless))
            return Deny(AccountRiskErrorCodes.HeadlessBrowserBlocked, FormatRiskMessage("SEC-B01"), signals, "自动化运行环境");
        // 判定只和阈值比较；一个高频来源无需扫描该信号下的所有账号。
        var cap = Math.Max(Math.Max(policy.MaxAccountsPerDevice, policy.MaxAccountsPerPerson), policy.Modules.Max(module => module.Threshold));
        var counts = signals.Count == 0
            ? new Dictionary<(string Kind, string Hash), int>()
            : await ReadLockedCountsAsync(connection, transaction, signals, accountId,
                cap + (observation is null ? 0 : 1), cancellationToken, observation);
        observation?.CheckCounts(counts);
        if (registration)
        {
            foreach (var signal in deviceSignals.Where(item => item.Kind == AccountRiskSignalKind.DeviceId))
                if (GetCount(counts, signal) >= policy.MaxAccountsPerDevice)
                    return Deny(AccountRiskErrorCodes.DeviceAlreadyRegistered, FormatRiskMessage("SEC-D01"), signals, "设备注册上限");
        }
        var person = signals.FirstOrDefault(item => item.Kind == AccountRiskSignalKind.Person);
        if (person is not null && GetCount(counts, person) >= policy.MaxAccountsPerPerson)
            return Deny(AccountRiskErrorCodes.PersonAccountLimit, FormatRiskMessage("SEC-P01"), signals, "关联账号上限");
        if (!registration && policy.Modules.Single(item => item.Id == "accountAssociation").Enabled)
        {
            foreach (var device in deviceSignals.Where(item => item.Kind == AccountRiskSignalKind.DeviceId))
                if (GetCount(counts, device) >= policy.MaxAccountsPerPerson)
                    return Deny(AccountRiskErrorCodes.PersonAccountLimit, FormatRiskMessage("SEC-P01"), signals, "关联账号上限");
        }
        var score = 0;
        var reasons = new List<string>();
        foreach (var signal in signals.Where(item => item.Kind is AccountRiskSignalKind.DeviceConfig or AccountRiskSignalKind.Ip or AccountRiskSignalKind.Network or AccountRiskSignalKind.UserAgent))
        {
            var id = signal.Kind switch { AccountRiskSignalKind.DeviceConfig => "deviceConfigHash", AccountRiskSignalKind.Ip => "ipAddress", AccountRiskSignalKind.Network => "network", _ => "browserFingerprint" };
            var module = policy.Modules.Single(item => item.Id == id);
            var count = GetCount(counts, signal);
            if (module.Enabled && count >= module.Threshold)
            {
                score += module.Weight;
                reasons.Add($"{module.Name}关联过多");
            }
        }
        var velocity = policy.Modules.Single(item => item.Id == "registrationVelocity");
        var ip = signals.FirstOrDefault(item => item.Kind == AccountRiskSignalKind.Ip);
        if (registration && velocity.Enabled && ip is not null)
        {
            await using var command = new NpgsqlCommand("""
                SELECT count(*) FROM identity.account_risk_events WHERE occurred_at >= now()-interval '1 hour'
                AND event_kind='register' AND decision IN ('allow','review') AND signals @> $1::jsonb
                """, connection, transaction);
            command.Parameters.AddWithValue(JsonSerializer.Serialize(new[] { ip }, JsonOptions));
            if (Convert.ToInt64(await command.ExecuteScalarAsync(cancellationToken)) >= velocity.Threshold)
            {
                score += velocity.Weight;
                reasons.Add("注册过于频繁");
            }
        }
        score = Math.Min(100, score);
        var action = score >= policy.RiskThreshold ? policy.HighRiskAction : "allow";
        var softSecCode = action == "deny" ? BuildSoftRiskCode(score, reasons) : null;
        return new(action != "deny", action == "deny" ? "RISK_SCORE_TOO_HIGH" : null,
            action == "deny" ? FormatRiskMessage(softSecCode!) : null, signals, score, action, reasons);
    }

    internal static string FormatRiskMessage(string secCode) =>
        $"当前环境未能通过安全校验，如果是正常游玩，请在QQ群中联系管理解决（错误码：{secCode}）";

    internal static string BuildSoftRiskCode(int score, IReadOnlyList<string> reasons)
    {
        var tags = "";
        if (reasons.Any(r => r.Contains("IP") || r.Contains("网络")))
            tags += "N";
        if (reasons.Any(r => r.Contains("设备配置")))
            tags += "C";
        if (reasons.Any(r => r.Contains("指纹")))
            tags += "F";
        if (reasons.Any(r => r.Contains("频繁")))
            tags += "V";
        var suffix = tags.Length > 0 ? tags : "GEN";
        return $"SEC-{score}-{suffix}";
    }

    /// <summary>把账号关联与账号创建放在同一事务内。</summary>
    internal static async ValueTask PersistSignalsAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid accountId,
        IReadOnlyList<AccountRiskSignalHash> signals, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (signals.Count == 0) return;
        await using var batch = new NpgsqlBatch(connection, transaction);
        batch.BatchCommands.Add(SignalWrite(accountId, signals, now));
        await batch.ExecuteNonQueryAsync(cancellationToken);
    }

    private static NpgsqlBatchCommand SignalWrite(Guid accountId, IReadOnlyList<AccountRiskSignalHash> signals, DateTimeOffset now)
    {
        var command = new NpgsqlBatchCommand("""
            WITH incoming AS (
                SELECT input_row.signal_kind, input_row.signal_hash, count(*) AS hit_count
                FROM unnest($3::text[], $4::text[]) AS input_row(signal_kind, signal_hash)
                GROUP BY input_row.signal_kind, input_row.signal_hash
            )
            INSERT INTO identity.account_risk_signals(signal_id,account_id,signal_kind,signal_hash,first_seen_at,last_seen_at,hit_count)
            SELECT gen_random_uuid(), $1, incoming.signal_kind, incoming.signal_hash, $2, $2, incoming.hit_count
            FROM incoming
            ON CONFLICT (account_id,signal_kind,signal_hash)
            DO UPDATE SET last_seen_at=EXCLUDED.last_seen_at,hit_count=identity.account_risk_signals.hit_count+EXCLUDED.hit_count
            """);
        command.Parameters.AddWithValue(accountId);
        command.Parameters.AddWithValue(now);
        command.Parameters.Add(new NpgsqlParameter
        {
            NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Array | NpgsqlTypes.NpgsqlDbType.Text,
            Value = signals.Select(item => item.Kind).ToArray()
        });
        command.Parameters.Add(new NpgsqlParameter
        {
            NpgsqlDbType = NpgsqlTypes.NpgsqlDbType.Array | NpgsqlTypes.NpgsqlDbType.Text,
            Value = signals.Select(item => item.Hash).ToArray()
        });
        return command;
    }

    /// <summary>写入脱敏判定事件；与额度锁持有同一个事务。</summary>
    internal static async ValueTask AppendEventAsync(NpgsqlConnection connection, NpgsqlTransaction transaction, Guid? accountId,
        AccountRiskDecision decision, DateTimeOffset now, CancellationToken cancellationToken, string eventKind = "register")
    {
        await using var batch = new NpgsqlBatch(connection, transaction);
        batch.BatchCommands.Add(EventWrite(accountId, decision, now, eventKind));
        await batch.ExecuteNonQueryAsync(cancellationToken);
    }

    private static NpgsqlBatchCommand EventWrite(Guid? accountId, AccountRiskDecision decision, DateTimeOffset now, string eventKind)
    {
        var command = new NpgsqlBatchCommand("""
            INSERT INTO identity.account_risk_events(event_id,account_id,decision,error_code,signals,risk_score,reasons,occurred_at,event_kind)
            VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9)
            """);
        command.Parameters.AddWithValue(Guid.NewGuid());
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType=NpgsqlTypes.NpgsqlDbType.Uuid, Value=(object?)accountId ?? DBNull.Value });
        command.Parameters.AddWithValue(decision.Action);
        command.Parameters.Add(new NpgsqlParameter { NpgsqlDbType=NpgsqlTypes.NpgsqlDbType.Varchar, Value=(object?)decision.ErrorCode ?? DBNull.Value });
        command.Parameters.AddWithValue(JsonSerializer.Serialize(decision.Signals, JsonOptions));
        command.Parameters.AddWithValue(decision.RiskScore); command.Parameters.AddWithValue(JsonSerializer.Serialize(decision.Reasons ?? [], JsonOptions));
        command.Parameters.AddWithValue(now); command.Parameters.AddWithValue(eventKind);
        return command;
    }

    private static AccountRiskDecision Deny(string code, string message, IReadOnlyList<AccountRiskSignalHash> signals, string reason) =>
        new(false,code,message,signals,100,"deny",[reason]);
    private static string? Prefix(IReadOnlyList<AccountRiskSignalHash> signals, string kind) => signals.FirstOrDefault(item => item.Kind == kind)?.Hash[..12];
    private static int GetCount(IReadOnlyDictionary<(string Kind, string Hash), int> counts, AccountRiskSignalHash signal) =>
        counts.TryGetValue((signal.Kind, signal.Hash), out var count) ? count : 0;

    private static async ValueTask<Dictionary<(string Kind, string Hash), int>> ReadLockedCountsAsync(
        NpgsqlConnection connection, NpgsqlTransaction transaction, IReadOnlyList<AccountRiskSignalHash> signals,
        Guid accountId, int cap, CancellationToken cancellationToken, ObservationPlan? observation)
    {
        await using var batch = new NpgsqlBatch(connection, transaction);
        var keys = signals.Select(LockKey).Order(StringComparer.Ordinal).ToArray();
        var lockCommand = new NpgsqlBatchCommand("""
            SELECT CASE WHEN shared THEN pg_advisory_xact_lock_shared(hashtextextended(value, 0))
                        ELSE pg_advisory_xact_lock(hashtextextended(value, 0)) END
            FROM unnest($1::text[], $2::boolean[]) WITH ORDINALITY AS locks(value, shared, position)
            ORDER BY position
            """);
        lockCommand.Parameters.AddWithValue(keys);
        lockCommand.Parameters.AddWithValue(keys.Select(key => observation?.IsShared(key) == true).ToArray());
        batch.BatchCommands.Add(lockCommand);

        // 两条独立语句才能在锁等待后取得新的 ReadCommitted 快照；不能把锁折进查询的 CTE。
        // 唯一约束保证同一信号下每账号最多一行，排除本人后直接算到最大阈值即可。
        var command = new NpgsqlBatchCommand("""
            SELECT requested.kind, requested.hash,
                   (SELECT count(*) FROM (
                       SELECT 1 FROM identity.account_risk_signals stored
                       WHERE stored.signal_kind = requested.kind AND stored.signal_hash = requested.hash
                             AND stored.account_id <> $3
                       LIMIT $4
                   ) AS matching)
            FROM unnest($1::text[], $2::text[]) AS requested(kind, hash)
            """);
        command.Parameters.AddWithValue(signals.Select(item => item.Kind).ToArray());
        command.Parameters.AddWithValue(signals.Select(item => item.Hash).ToArray());
        command.Parameters.AddWithValue(accountId);
        command.Parameters.AddWithValue(cap);
        batch.BatchCommands.Add(command);
        var counts = new Dictionary<(string Kind, string Hash), int>();
        await using var reader = await batch.ExecuteReaderAsync(cancellationToken);
        if (!await reader.NextResultAsync(cancellationToken))
            throw new InvalidOperationException("风控批查询未返回信号计数。");
        while (await reader.ReadAsync(cancellationToken))
            counts[(reader.GetString(0), reader.GetString(1))] = checked((int)reader.GetInt64(2));
        return counts;
    }

    /// <summary>同设备活跃/挂机账号候选（附带最近活跃时刻，供超限时按最近活跃优先保留）。</summary>
    public sealed record ActiveDeviceAccountCandidate(
        Protocol.EvictedDeviceAccountDto Account,
        DateTimeOffset LastSeenAt);

    /// <summary>同设备活跃/挂机查询快照：含设备级哈希与该设备已关联账号名集合（供白名单匹配）。</summary>
    public sealed record ActiveDeviceAccountsSnapshot(
        IReadOnlyList<ActiveDeviceAccountCandidate> ActiveOthers,
        IReadOnlyList<string> DeviceHashes,
        IReadOnlyList<string> AssociatedAccountNames);

    /// <summary>
    /// 查询与当前设备信号关联、除指定账号外仍处于在线或离线挂机状态的账号与角色信息（按最近活跃降序）。
    /// 仅匹配设备级精确信号（受保护设备 Cookie 的 device_id 与非 Android 桌面端 fp: 稳定主体），
    /// 绝不匹配 IP/网段/粗粒度硬件配置哈希，避免误伤同网络或同型号设备的其他玩家。
    /// </summary>
    public async ValueTask<ActiveDeviceAccountsSnapshot> FindActiveDeviceAccountsAsync(
        Guid excludeAccountId,
        AccountRiskSignals? signals,
        DateTimeOffset now,
        CancellationToken cancellationToken = default,
        IReadOnlyCollection<Guid>? inMemoryActivePlayerIds = null)
    {
        var pairs = new List<(string Kind, string Hash)>(2);
        var deviceHashes = new List<string>(2);
        if (!string.IsNullOrWhiteSpace(signals?.DeviceId))
        {
            var normalized = signals.DeviceId.Trim().ToUpperInvariant();
            if (normalized.Length <= 256)
            {
                var hash = hasher.HashValue(AccountRiskSignalKind.DeviceId, normalized);
                pairs.Add((AccountRiskSignalKind.DeviceId, hash));
                deviceHashes.Add(hash);
            }
        }
        if (!string.IsNullOrWhiteSpace(signals?.PersonKey)
            && signals.PersonKey.StartsWith("fp:", StringComparison.OrdinalIgnoreCase))
        {
            var normalized = signals.PersonKey.Trim().ToUpperInvariant();
            if (normalized.Length <= 256)
            {
                var hash = hasher.HashValue(AccountRiskSignalKind.Person, normalized);
                pairs.Add((AccountRiskSignalKind.Person, hash));
                deviceHashes.Add(hash);
            }
        }
        if (pairs.Count == 0) return new([], [], []);

        var inMemoryIds = inMemoryActivePlayerIds is { Count: > 0 } ? inMemoryActivePlayerIds.ToArray() : Array.Empty<Guid>();
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT pl.player_id,
                   a.login_normalized,
                   pl.display_name,
                   max(s.last_seen_at) AS latest_seen_at,
                   (
                     pl.player_id = ANY($5)
                     OR p.presence = 'online'
                     OR (
                       p.presence = 'offline'
                       AND p.offline_since IS NOT NULL
                       AND p.offline_since >= $4 - CASE
                         WHEN p.monthly_card_expires_at IS NOT NULL AND p.monthly_card_expires_at > p.offline_since
                         THEN interval '72 hours'
                         ELSE interval '48 hours'
                       END
                     )
                   ) AS is_active,
                   (a.account_id <> $3) AS is_other
            FROM unnest($1::text[], $2::text[]) AS target(kind, hash)
            JOIN identity.account_risk_signals s
              ON s.signal_kind = target.kind AND s.signal_hash = target.hash
            JOIN identity.accounts a
              ON a.account_id = s.account_id
            JOIN identity.players pl
              ON pl.account_id = a.account_id
            LEFT JOIN game.player_projection p
              ON p.player_id = pl.player_id
            WHERE a.is_bot = false
            GROUP BY pl.player_id, a.account_id, a.login_normalized, pl.display_name, p.presence, p.offline_since, p.monthly_card_expires_at
            ORDER BY latest_seen_at DESC
            """, connection);
        command.Parameters.AddWithValue(pairs.Select(item => item.Kind).ToArray());
        command.Parameters.AddWithValue(pairs.Select(item => item.Hash).ToArray());
        command.Parameters.AddWithValue(excludeAccountId);
        command.Parameters.AddWithValue(now);
        command.Parameters.AddWithValue(inMemoryIds);

        var activeOthers = new List<ActiveDeviceAccountCandidate>();
        var associatedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        while (await reader.ReadAsync(cancellationToken))
        {
            var playerId = reader.GetGuid(0);
            var accountName = reader.GetString(1);
            var displayName = reader.GetString(2);
            var lastSeenAt = reader.GetFieldValue<DateTimeOffset>(3);
            var isActive = !reader.IsDBNull(4) && reader.GetBoolean(4);
            var isOther = reader.GetBoolean(5);
            associatedNames.Add(accountName);
            if (isOther && isActive)
                activeOthers.Add(new ActiveDeviceAccountCandidate(
                    new Protocol.EvictedDeviceAccountDto(playerId, accountName, displayName),
                    lastSeenAt));
        }
        return new ActiveDeviceAccountsSnapshot(activeOthers, deviceHashes, [.. associatedNames]);
    }

    /// <summary>按角色 ID 查询账号名与道号（用于补齐仅在内存会话表命中时的提示信息）。</summary>
    public async ValueTask<Protocol.EvictedDeviceAccountDto?> FindPlayerAccountInfoAsync(
        Guid playerId,
        CancellationToken cancellationToken = default)
    {
        await using var connection = await dataSource.OpenConnectionAsync(cancellationToken);
        await using var command = new NpgsqlCommand("""
            SELECT pl.player_id, a.login_normalized, pl.display_name
            FROM identity.players pl
            JOIN identity.accounts a ON a.account_id = pl.account_id
            WHERE pl.player_id = $1 AND a.is_bot = false
            """, connection);
        command.Parameters.AddWithValue(playerId);
        await using var reader = await command.ExecuteReaderAsync(cancellationToken);
        return await reader.ReadAsync(cancellationToken)
            ? new Protocol.EvictedDeviceAccountDto(reader.GetGuid(0), reader.GetString(1), reader.GetString(2))
            : null;
    }
}
