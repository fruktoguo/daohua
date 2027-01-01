using System.Collections.Concurrent;
using System.Globalization;
using System.Runtime.ExceptionServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DaoHua.Ecs;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Market;
using Domain.Persistence;
using Domain.Player;
using Domain.Simulation;
using Domain.World;
using Protocol;
using Server.Clean;
using Server.Clean.Social;

namespace Server;

/// <summary>
/// Clean 宿主到 ECS 世界的单写者适配边界。鉴权、协议、SectionCodec、资产事务和
/// durable outbox 仍由宿主提供；Entity 只保存长期领域状态，所有请求都经玩家锁串行进入 Fiber。
/// </summary>
public sealed partial class EcsPlayerRuntimeAdapter(
    EcsGameRuntime ecs,
    IPlayerStateRepository sections,
    IAssetBalanceRepository assets,
    IEconomyTransactionStore economy,
    GameDataCatalog gameData,
    ILogger<EcsPlayerRuntimeAdapter> logger,
    IPlayerSimulationClock? simulationClock = null,
    ICommandReceiptStore? commandReceipts = null,
    ISimulationTransactionIdentity? simulationTransactionIdentity = null,
    NodeBuildingRegistry? nodeBuildings = null,
    MarketRuntime? marketRuntime = null,
    IAccountRepository? accounts = null,
    IPlayerOwnershipStore? ownership = null,
    Server.Clean.Social.IInvitationRepository? invitations = null,
    Server.Clean.Social.ISocialRepository? socialRepository = null,
    IActionParticipationRuntime? participationRuntime = null,
    IParticipationSessionStore? participationSessions = null,
    Server.Clean.Social.OnlinePresenceRegistry? presence = null,
    Server.Clean.Social.PostgresZongmenRepository? zongmen = null,
    ServerOptions? serverOptions = null,
    IPlayerLifecycleAuditStore? lifecycleAudit = null,
    IDuelLogRepository? duelLogs = null,
    Server.Clean.MonthlyCard.PostgresMonthlyCardRepository? monthlyCards = null,
    Server.Clean.Social.PostgresDongfuRepository? dongfu = null,
    LingtianRegistry? lingtian = null) : IPlayerRuntime, IMarketPlayerOrderGateway, IAuctionPlayerGateway
{
    private readonly ConcurrentDictionary<Guid, PlayerRuntimeSnapshot> _loaded = new();
    // 只跟踪断线时为个人斗法保留的实体；重连或卸载后摘除，不接管组队常驻和临时装载。
    private readonly ConcurrentDictionary<Guid, byte> _offlineDuelResidents = new();
    // 钱包以存储余额为权威：ECS 库存组件由它同步重建，市场等外部入账经失效标记触发重读。
    private readonly ConcurrentDictionary<Guid, Dictionary<AssetKey, AssetBalanceRecord>> _wallets = new();
    // 每分段首次置脏时刻：FlushOwnedAsync 按 _onlineCheckpointInterval（默认 10 分钟）安全检查点触发刷盘。
    private readonly ConcurrentDictionary<Guid, Dictionary<PlayerSectionKind, DateTimeOffset>> _dirtyAt = new();
    // 已提交命令待落库的回执：随下一次 section 入队同事务写入，保证回执不先于状态生效。
    private readonly ConcurrentDictionary<Guid, List<CommandReceipt>> _pendingReceipts = new();
    // 在线推演期间仅在内存累积、尚未提交持久化钱包的资产差量（严禁未落盘前单独推进持久化 LastSimulatedAt）。
    private readonly ConcurrentDictionary<Guid, Dictionary<AssetKey, double>> _pendingSimulationDeltas = new();
    // 当前未落盘在线模拟增量的起始时间，用于生成稳定检查点幂等键。
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _pendingSimulationFromAt = new();
    // 上一次将玩家状态刷入持久化队列时的模拟时钟时刻，用于按游戏推进跨度触发 10 分钟检查点。
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _lastCheckpointSimAt = new();
    // 上一次将玩家状态刷入持久化队列时的墙钟时刻，用于后台 flush loop 的 10 分钟兜底检查点。
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _lastCheckpointWallAt = new();
    // 最近一次提交或入队给持久化存储的状态版本号，防止同版本写穿或 CAS 冲突。
    private readonly ConcurrentDictionary<Guid, long> _lastPersistedStateVersion = new();
    // 新建角色或刚由存储装载但尚未产生本次在线连接审计的待记录标记。
    private readonly ConcurrentDictionary<Guid, byte> _needsInitialOnlineAudit = new();
    // 本进程内撮合生成的斗法上下文（双方战力、节点与暂存清单），用于结算写入 game.duel_logs。
    private readonly ConcurrentDictionary<string, ActiveDuelMetadata> _activeDuels = new(StringComparer.Ordinal);
    // 已提交斗法日志的 duelId 去重集合，防止主从双方先后完成回放时重复落库。
    private readonly ConcurrentDictionary<string, DateTimeOffset> _recordedDuels = new(StringComparer.Ordinal);
    private readonly TimeSpan _onlineCheckpointInterval =
        serverOptions?.OnlineCheckpointInterval > TimeSpan.Zero
            ? serverOptions.OnlineCheckpointInterval
            : TimeSpan.FromMinutes(10);
    // 钱包失效标记（值无意义，键存在即需重读）：市场外部入账 NotifyMarketWalletCredited 只负责打标。
    private readonly ConcurrentDictionary<Guid, byte> _walletReloadRequired = new();
    // COMMIT 无法精确重放确认时保留租约与错误证据，拒绝装载、推进和刷盘，防止不确定终态覆盖 durable 状态。
    private readonly ConcurrentDictionary<Guid, EconomyCommitOutcomeUnknownException> _fencedCommits = new();
    // 栅栏对应的只读核实入口。查不到不等于原事务回滚，绝不能触发旧请求补写。
    private readonly ConcurrentDictionary<Guid, CommitFenceResolver> _fenceResolvers = new();
    // 提交结局未知时保留卸载责任：值为断线锚点，null 表示临时装载收尾。
    private readonly ConcurrentDictionary<Guid, DateTimeOffset?> _deferredPlayerUnloads = new();
    private readonly ConcurrentDictionary<Guid, PlayerLogBuffer> _logs = new();
    // 玩家级单写者门：按需分配并在无引用后回收释放，避免长运行会话键表无限增长。
    private readonly RefCountedGateMap<Guid> _playerGates = new();
    // 实例生命周期停机取消源：命令权威提交后的钱包同步、斗法弃战落库等收敛步骤与客户端断连解耦，仅随宿主卸载取消。
    private readonly CancellationTokenSource _shutdownCts = new();
    // 进程内请求幂等窗（上限 1024/玩家）：跨重连去重由持久化 command_receipts 兜底。
    private readonly ConcurrentDictionary<Guid, RecentRequests> _recentRequests = new();
    // 上次推送时的属性流水号：命令后用差值判定 WireAttributesChanged，驱动网络层是否发属性增量。
    private readonly ConcurrentDictionary<Guid, long> _attributeRevisions = new();
    // 近期已发布版本滑窗（上限 RecentPublished.Keep）：乐观并发校验在命令收包瞬间取样，
    // 客户端 expected 命中窗口内任一已发布版本即放行——玩家门等待与门内对账期间的服务端推进
    // 都不构成过期证据；只有声称从未发布的更晚版本、或落后滑窗的真正过期请求才判冲突。
    private readonly ConcurrentDictionary<Guid, RecentPublished> _publishedVersions = new();
    // 单玩家模拟推进连续失败退避：第 1 次失败仍允许下拍立即自愈重读，第 2 次起按指数退避隔离并从边界剔除，
    // 防止单名异常玩家把全服推进循环卡死在 50ms 空转（命令成功或推演成功立即清零）。
    private readonly ConcurrentDictionary<Guid, SimulationFailureBackoff> _simulationBackoffs = new();
    // 组队参与者会话规格复查节流时间戳：避免 50ms 轮询重复读取 17KB spec::text。
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _lastParticipationBindingCheckAt = new();

    private readonly record struct SimulationFailureBackoff(int ConsecutiveFailures, DateTimeOffset BackoffUntilUtc);

    private sealed class RollbackFailedException(Exception originalException, Exception rollbackException)
        : Exception(rollbackException.Message, rollbackException)
    {
        public Exception OriginalException { get; } = originalException;
        public Exception RollbackException { get; } = rollbackException;
    }

    /// <summary>单玩家近期已发布版本集合：单调记录 Latest，滑窗保留最近 Keep 条供命中判断。</summary>
    private sealed class RecentPublished
    {
        public const int Keep = 4;
        public long Latest;
        private readonly Queue<long> _order = new();
        private readonly HashSet<long> _set = new();

        /// <summary>登记一条已发布版本；可对同版本幂等，可容忍乱序（Latest 永不回退）。</summary>
        public void Record(long version)
        {
            lock (_order)
            {
                Latest = Math.Max(Latest, version);
                if (_set.Add(version)) _order.Enqueue(version);
                while (_order.Count > Keep) _set.Remove(_order.Dequeue());
            }
        }

        /// <summary>判断期望版本是否为仍在滑窗内的已发布版本。</summary>
        public bool Contains(long version)
        {
            lock (_order) return _set.Contains(version);
        }
    }
    // 本实例在 player_runtime_leases 上的持有者标识：租约获取/续租/归还都以它 fence 防误删他实例租约。
    private readonly Guid _ownerInstanceId = Guid.NewGuid();
    private static readonly TimeSpan OwnershipLease = TimeSpan.FromSeconds(45);
    /// <summary>本实例已获取租约玩家的上次成功续租时间；键存在即表示持有租约。</summary>
    private readonly ConcurrentDictionary<Guid, DateTimeOffset> _leaseRenewedAt = new();
    // 不设全局加载门：玩家级 gate 与 shard owner gate 已提供单写者隔离。
    private readonly IPlayerSimulationClock _simulationClock = simulationClock ?? PlayerSimulationClock.FromEnvironment();
    private readonly ILogger<EcsPlayerRuntimeAdapter> _logger = logger;
    private const int LogBufferCapacity = PlayerLogBuffer.DefaultChannelCapacity;
    /// <summary>
    /// 单次批量研读的本数硬上限（同时受当前持有量约束）：仅作数域护栏，
    /// 结算按总量一次完成，本数不再影响执行代价，此处不承担性能意义。
    /// </summary>
    private const double MaxLearnQuantity = 1e12;
    private bool _disposed;

    private sealed record RuntimeNotification(Guid PlayerId, IReadOnlyList<LogEventDto>? Logs,
        PlayerRuntimeSnapshot? Snapshot = null);

    private sealed record CommitFenceResolver(Func<CancellationToken, ValueTask<bool>> IsCommitted,
        bool RestoreResidentPlayer);

    private sealed class RecentRequests
    {
        public Dictionary<Guid, (string Command, string PayloadHash)> Entries { get; } = [];
        public Queue<Guid> Order { get; } = new();

        public void Remember(Guid requestId, string command, string payloadHash)
        {
            Entries[requestId] = (command, payloadHash);
            Order.Enqueue(requestId);
            while (Order.Count > 1024) Entries.Remove(Order.Dequeue());
        }
    }

    /// <inheritdoc />
    public int LoadedCount => _loaded.Count;
    /// <inheritdoc />
    public int CountNodeDuelCombatTeams(string? nodeId)
    {
        var brackets = CountNodeDuelCombatTeamsByBracket(nodeId);
        return brackets[0] + brackets[1] + brackets[2];
    }

    /// <inheritdoc />
    public int[] CountNodeDuelCombatTeamsByBracket(string? nodeId)
    {
        var anchor = ResolveEffectiveAnchorFromLoadedOrInput(nodeId);
        if (string.IsNullOrEmpty(anchor)) return [0, 0, 0];
        var counts = new int[3];
        var accountedSessions = new HashSet<string>(StringComparer.Ordinal);
        foreach (var snapshot in _loaded.Values)
        {
            var state = snapshot.State;
            if (state.World.EdgeId is not null
                || !string.Equals(state.World.EffectiveWorldNodeId, anchor, StringComparison.Ordinal))
                continue;
            if (state.Actions.Count == 0)
                continue;
            var head = state.Actions[0];
            if (head.Status != ActionQueueStatus.Running || !head.Intent.PvpEnabled)
                continue;
            var difficulty = head.Participation?.Spec?.Difficulty ?? head.Intent.Difficulty;
            var bracket = CombatDifficultyRules.GetBracket(difficulty);
            if (head.Participation is { Reference.SessionId: { Length: > 0 } sessionId } participation)
            {
                if (participation.EndsAtUnixSeconds > snapshot.LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d)
                {
                    if (accountedSessions.Add(sessionId))
                        counts[bracket]++;
                }
            }
            else if (head.Expedition is not null)
            {
                counts[bracket]++;
            }
        }
        return counts;
    }
    /// <inheritdoc />
    public event Func<PlayerRuntimeSnapshot, ValueTask>? SnapshotUpdated;
    /// <inheritdoc />
    public event Func<Guid, IReadOnlyList<LogEventDto>, ValueTask>? LogBatchEmitted;
    /// <summary>月卡激活/续期或免费皮肤资格消耗后触发（供宿主向在线玩家推送最新邮件与签到摘要）。</summary>
    public event Action<Guid>? MonthlyCardStateChanged;
    /// <summary>领域模拟产出全服世界传音事件（如首次凝成九品金丹贺道）后在锁外异步触发。</summary>
    public event Func<Guid, string, ValueTask>? WorldAnnouncementEmitted;
    private readonly ConcurrentQueue<(Guid PlayerId, string Message)> _pendingWorldAnnouncements = new();
    /// <inheritdoc />
    public DateTimeOffset? NextAdvanceBoundaryUtc
    {
        get
        {
            var playerBoundary = (_simulationBackoffs.IsEmpty && _fencedCommits.IsEmpty)
                ? ecs.NextAdvanceBoundaryUtc
                : ComputeEffectivePlayerBoundaryUtc();
            var sessionBoundary = participationRuntime?.NextAdvanceBoundaryUtc;
            return playerBoundary is null ? sessionBoundary : sessionBoundary is null ? playerBoundary
                : playerBoundary < sessionBoundary ? playerBoundary : sessionBoundary;
        }
    }

    private DateTimeOffset? ComputeEffectivePlayerBoundaryUtc()
    {
        HashSet<Guid>? excluded = null;
        if (!_fencedCommits.IsEmpty)
        {
            excluded = [];
            foreach (var id in _fencedCommits.Keys) excluded.Add(id);
        }
        Dictionary<Guid, DateTimeOffset>? overrides = null;
        foreach (var (playerId, backoff) in _simulationBackoffs)
        {
            if (backoff.ConsecutiveFailures < 2) continue;
            overrides ??= new Dictionary<Guid, DateTimeOffset>();
            overrides[playerId] = backoff.BackoffUntilUtc;
        }
        if (excluded is null && overrides is null)
            return ecs.NextAdvanceBoundaryUtc;
        return ecs.NextAdvanceBoundaryUtcWithOverrides(excluded, overrides);
    }

    /// <summary>
    /// 装载玩家到内存：经玩家 gate 串行，先获取所有权租约（被他实例持有则 fail-closed），
    /// 再读取持久化分段与余额重建 ECS 实体、补算离线欠债后才转在线；玩家不存在抛 <see cref="KeyNotFoundException"/>。
    /// </summary>
    public async ValueTask<PlayerRuntimeSnapshot> LoadAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        var notifications = new List<RuntimeNotification>();
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try { return await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false); }
        finally
        {
            gateLease.Dispose();
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// 真实连接建立（WebSocket 握手）：玩家门内装载（含离线补算）后把在线状态置为 Online
    /// 并清空离线锚点，刷新驻留快照与已发布版本滑窗；与 LoadAsync 同样经玩家 gate 串行。
    /// </summary>
    public async ValueTask<PlayerRuntimeSnapshot> AttachConnectionAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        var notifications = new List<RuntimeNotification>();
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            var snapshot = await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false);
            if (_walletReloadRequired.ContainsKey(playerId))
            {
                await ReloadWalletAsync(playerId, cancellationToken).ConfigureAwait(false);
                snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                _loaded[playerId] = snapshot;
            }
            var attachAt = _simulationClock.UtcNow;
            if (snapshot.State.Presence == PresenceState.Offline && _offlineDuelResidents.ContainsKey(playerId)
                && attachAt > snapshot.LastSimulatedAt)
                snapshot = await AdvanceDuelResidentBeforeReconnectOwnedAsync(snapshot, attachAt, notifications, cancellationToken).ConfigureAwait(false);
            if (snapshot.State.Presence != PresenceState.Online)
            {
                ecs.SetPresence(playerId, PresenceState.Online, attachAt);
                TrackDirty(playerId);
                snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                _loaded[playerId] = snapshot;
                _publishedVersions.GetOrAdd(playerId, static _ => new RecentPublished()).Record(snapshot.StateVersion);
                _needsInitialOnlineAudit.TryRemove(playerId, out _);
                await TryRecordLifecycleAuditAsync(playerId, snapshot, isOnline: true, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
            }
            else if (_needsInitialOnlineAudit.TryRemove(playerId, out _))
            {
                await TryRecordLifecycleAuditAsync(playerId, snapshot, isOnline: true, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
            }
            _offlineDuelResidents.TryRemove(playerId, out _);
            _deferredPlayerUnloads.TryRemove(playerId, out _);
            return snapshot;
        }
        finally
        {
            gateLease.Dispose();
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <summary>读取已加载玩家的最新快照；未加载返回 null（不触发装载）。</summary>
    public PlayerRuntimeSnapshot? TryGetLoaded(Guid playerId) =>
        _loaded.TryGetValue(playerId, out var snapshot) ? snapshot : null;

    private async ValueTask<PlayerRuntimeSnapshot> LoadOwnedAsync(Guid playerId,
        List<RuntimeNotification> notifications, CancellationToken cancellationToken)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        if (playerId == Guid.Empty) throw new ArgumentException("PlayerId 不能为空。", nameof(playerId));
        // 结局未知的栅栏先做一次性幂等核实：确认已提交即解除并继续，仍无法确认才 fail-closed。
        if (await TryResolveFencedCommitAsync(playerId, notifications).ConfigureAwait(false) is { } fenced) throw fenced;
        if (_loaded.TryGetValue(playerId, out var cached)) return cached;

        // 多实例写保护闸门：未抢到 player_runtime_leases 租约即 fail-closed，不进入加载。
        if (ownership is not null
            && !await ownership.AcquireAsync(playerId, _ownerInstanceId, OwnershipLease, cancellationToken).ConfigureAwait(false))
            throw new PlayerOwnershipLostException(playerId);
        _leaseRenewedAt[playerId] = DateTimeOffset.UtcNow;
        using var loadMeasurement = RuntimeInstrumentation.Measure("lifecycle.player_load");
        try
        {
            // 租约取得后的读取、解码与实体装配都属于加载边界，任何一步失败都必须清理部分状态。
            var bundle = await sections.LoadAsync(playerId, cancellationToken).ConfigureAwait(false)
                ?? throw new KeyNotFoundException($"玩家不存在：{playerId:D}");
            var state = bundle.Head.StateVersion > 0 || bundle.Sections.Count > 0
                ? SectionCodec.DecodeAggregate(bundle)
                : PlayerAggregate.Create(new PlayerId(playerId), new AccountId(bundle.Identity.AccountId),
                    bundle.Identity.DisplayName, bundle.Identity.CreatedAt, gameData.Fingerprint).ExportState();
            var balanceRows = await assets.LoadBalancesAsync(playerId, cancellationToken).ConfigureAwait(false);
            var balances = balanceRows.Select(row => new AssetBalance(
                new PlayerId(playerId), new AssetKey(new ItemId(row.AssetId), row.Variant), row.Quantity, row.Version)).ToArray();
            ecs.CreatePlayer(state, balances);
            if (bundle.Sections.Count == 0)
            {
                foreach (var section in Enum.GetValues<PlayerSectionKind>()) ecs.MarkDirty(playerId, section);
                _needsInitialOnlineAudit[playerId] = 0;
            }
            _wallets[playerId] = balanceRows.ToDictionary(row => new AssetKey(new ItemId(row.AssetId), row.Variant));
            _dirtyAt[playerId] = [];
            _pendingReceipts[playerId] = [];
            _pendingSimulationDeltas[playerId] = [];
            _lastPersistedStateVersion[playerId] = bundle.Sections.Count == 0 ? 0 : bundle.Head.StateVersion;
            var before = ToSnapshot(ecs.ExportSnapshot(playerId));
            _lastCheckpointSimAt[playerId] = before.LastSimulatedAt;
            _lastCheckpointWallAt[playerId] = DateTimeOffset.UtcNow;
            IReadOnlyList<LogEventDto>? logs = null;
            var target = _simulationClock.UtcNow;
            // 先消费会话权威结算，再推进个人行动；成员从不恢复同场战斗。
            await ReconcileParticipationOwnedAsync(playerId, target, notifications, cancellationToken, initialLoad: true).ConfigureAwait(false);
            before = ToSnapshot(ecs.ExportSnapshot(playerId));
            // 若离线前驻留在宗门驻地或个人洞府，先按资格撤销/搬迁对账，防止离线继续享用旧驻地建筑或漂移锚点。
            if (ZongmenRules.TryResidenceId(before.State.World.NodeId, out _))
            {
                await ReconcileZongmenResidenceAsync(playerId, target, notifications, cancellationToken).ConfigureAwait(false);
                before = ToSnapshot(ecs.ExportSnapshot(playerId));
                if (!ZongmenRules.TryResidenceId(before.State.World.NodeId, out _))
                {
                    await RefreshNodeBuildingsAsync(playerId, before.State.World, before.State.LastSimulatedAt, cancellationToken).ConfigureAwait(false);
                    before = ToSnapshot(ecs.ExportSnapshot(playerId));
                }
            }
            else if (DongfuRules.TryResidenceId(before.State.World.NodeId, out _))
            {
                await ReconcileDongfuResidenceAsync(playerId, target, cancellationToken).ConfigureAwait(false);
                before = ToSnapshot(ecs.ExportSnapshot(playerId));
            }
            TrackDirty(playerId);
            if (monthlyCards is not null && await monthlyCards.LoadAsync(playerId, cancellationToken).ConfigureAwait(false) is { } loadedCard)
            {
                var currentExpiry = PlayerAggregate.Restore(before.State).MonthlyCardExpiresAt;
                if (currentExpiry is null || loadedCard.ExpiresAt > currentExpiry.Value)
                {
                    ecs.MutatePlayer(playerId, aggregate => aggregate.SetMonthlyCardExpiresAt(loadedCard.ExpiresAt));
                    TrackDirty(playerId);
                    before = ToSnapshot(ecs.ExportSnapshot(playerId));
                }
            }
            // 守卫必须用对账后的实体时刻：收件箱消费或宗门退驻结算可能已推进 LastSimulatedAt。
            // 离线补算沿用持久化快照中的 World.NodeBuildings 最近已知投影（与冷挂机补算同口径），
            // 补算完成后再按当前所在节点（含离线旅行抵达的新节点）刷新 target 时刻最新建筑投影并随本次提交一并落盘。
            if (target > before.State.LastSimulatedAt)
            {
                var loadDirtyBefore = ecs.CaptureDirtyCheckpoint(playerId);
                var duelBeforeLoad = GetActiveDuelPlayback(before);
                await ecs.RunPlayerOnceAsync(playerId, target, cancellationToken).ConfigureAwait(false);
                await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, target, cancellationToken).ConfigureAwait(false);
                var advanced = ToSnapshot(ecs.ExportSnapshot(playerId));
                logs = (await CommitSimulationAsync(playerId, before, advanced, null, loadDirtyBefore, cancellationToken).ConfigureAwait(false)).Logs;
                if (duelBeforeLoad is not null && advanced.State.Duel.ActiveDuelId is null)
                    await TryRecordDuelCompletionAsync(playerId, before, duelBeforeLoad, forfeited: false, advanced.LastSimulatedAt, _shutdownCts.Token).ConfigureAwait(false);
            }
            else
            {
                await RefreshNodeBuildingsAsync(playerId, before.State.World, target, cancellationToken).ConfigureAwait(false);
            }
            // 离线收益先完成事务；装载本身不改变在线状态，上线由 AttachConnectionAsync 驱动。
            TrackDirty(playerId);
            var snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
            _loaded[playerId] = snapshot;
            // 装载快照经握手回执即对外可见：记入已发布滑窗，避免重连后首条命令撞上批推进窗口。
            _publishedVersions.GetOrAdd(playerId, static _ => new RecentPublished()).Record(snapshot.StateVersion);
            _attributeRevisions[playerId] = ecs.AttributeRevision(playerId);
            RuntimeInstrumentation.Count("lifecycle.player_loaded");
            notifications.Add(new RuntimeNotification(playerId, logs));
            return snapshot;
        }
        catch (Exception loadError)
        {
            // 未知结局栅栏必须在 LoadOwnedAsync 失败时保留实体与租约等待只读核实；
            // 非栅栏原因的加载失败才清理半成品实体与派生缓存并释放租约。
            if (_fencedCommits.ContainsKey(playerId)) throw;
            ClearLoadedPlayerStateOwned(playerId);
            if (ownership is not null)
            {
                try { await ownership.ReleaseAsync(playerId, _ownerInstanceId, CancellationToken.None).ConfigureAwait(false); }
                catch (Exception releaseError) { throw new AggregateException("玩家装载失败且租约归还失败。", loadError, releaseError); }
            }
            _leaseRenewedAt.TryRemove(playerId, out _);
            throw;
        }
    }

    /// <summary>
    /// 执行一条玩家领域命令：经玩家 gate 串行进入 Fiber，依次做幂等去重（进程内窗口 + 持久化回执）、
    /// 乐观版本校验、命令分发与持久化提交；失败不抛异常而以错误码返回（领域违例、所有权丢失等）。
    /// </summary>
    /// <param name="playerId">目标玩家。</param>
    /// <param name="command">领域命令名（如 action.enqueue、market.place、player.presence）。</param>
    /// <param name="payload">命令载荷；含 requestId 字段时必须与 <paramref name="requestId"/> 一致。</param>
    /// <param name="expectedStateVersion">调用方期望的状态版本；大于 0 且与当前不符时返回 STATE_VERSION_CONFLICT。</param>
    /// <param name="requestId">请求幂等标识；空 GUID 直接返回 INVALID_REQUEST_ID。</param>
    /// <param name="cancellationToken">取消令牌。</param>
    public async ValueTask<PlayerCommandResult> ExecuteAsync(Guid playerId, string command, JsonElement payload,
        long expectedStateVersion, Guid requestId, CancellationToken cancellationToken = default)
    {
        // 收包瞬间的已发布版本滑窗是客户端视野上限：玩家门等待与门内对账期间的一切推进
        // 都发生在命令到达之后，不能把进门时刻的最新版本当作客户端本应看到的基线。
        var publishedAtReceipt = _publishedVersions.TryGetValue(playerId, out var published)
            ? published : null;
        var notifications = new List<RuntimeNotification>();
        try
        {
            var result = await ExecuteOwnedAsync(playerId, command, payload, expectedStateVersion, requestId,
                publishedAtReceipt, notifications, cancellationToken).ConfigureAwait(false);
            // 所有权失效的清理必须在命令返回后、锁外执行，避免同链路的下一条命令撞上已释放的 gate。
            if (result.Code == "PLAYER_OWNERSHIP_LOST") await EvictOwnershipLostAsync(playerId).ConfigureAwait(false);
            return result;
        }
        finally { await EmitNotificationsAsync(notifications).ConfigureAwait(false); }
    }

    private async ValueTask<PlayerCommandResult> ExecuteOwnedAsync(Guid playerId, string command, JsonElement payload,
        long expectedStateVersion, Guid requestId, RecentPublished? publishedAtReceipt,
        List<RuntimeNotification> notifications, CancellationToken cancellationToken)
    {
        if (requestId == Guid.Empty)
        {
            var emptyRequestSnapshot = await LoadAsync(playerId, cancellationToken).ConfigureAwait(false);
            return new PlayerCommandResult(false, "INVALID_REQUEST_ID", "请求标识不能为空。", emptyRequestSnapshot);
        }
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        (Guid DuelId, Guid PeerId)? pendingPeerForfeit = null;
        string? pendingWorldAnnouncement = null;
        PlayerCommandResult commandResult;
        long? preReconcileVersionForFallback = null;
        IReadOnlyDictionary<PlayerSectionKind, long>? preReconcileMarksForFallback = null;
        try
        {
            var before = await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false);
            try
            {
                await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is PlayerOwnershipLostException or InvalidDataException)
            {
                // 所有权已转移给其他实例（或身份已停用）：返回明确错误；实体逐出在锁外由 ExecuteAsync 执行。
                return new PlayerCommandResult(false, "PLAYER_OWNERSHIP_LOST", "玩家当前由其他服务实例持有，请稍后重试。", before);
            }
            await EnsureWalletFreshAsync(playerId, cancellationToken).ConfigureAwait(false);
            // 乐观并发基线取收包瞬间的已发布版本滑窗：随后的会话对账与批推进可能继续推高
            // StateVersion——那属于本命令管线之后的合法推进与在途推送；只有期望版本落在
            // 滑窗外的（声称未发布版本或落后整个窗口）才判定客户端真正过期。
            var entryStateVersion = before.StateVersion;
            var preReconcileVersion = before.StateVersion;
            // 操作前分段脏流水号快照：置于前置对账之前，确保宗门驻地退回等前置变更也纳入增量触及集合。
            var dirtyMarksBefore = ecs.GetDirtyMarks(playerId);
            preReconcileVersionForFallback = preReconcileVersion;
            preReconcileMarksForFallback = dirtyMarksBefore;
            if (ZongmenRules.TryResidenceId(before.State.World.NodeId, out _))
                await ReconcileZongmenResidenceAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
            else if (DongfuRules.TryResidenceId(before.State.World.NodeId, out _))
                await ReconcileDongfuResidenceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
            await ReconcileParticipationOwnedAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
            before = ToSnapshot(ecs.ExportSnapshot(playerId));
            if (payload.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null)
                payload = EmptyJsonObject;
            else if (payload.ValueKind != JsonValueKind.Object)
                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "命令载荷必须为 JSON 对象。", before);
            if (payload.TryGetProperty("requestId", out var requestElement)
                && (requestElement.ValueKind != JsonValueKind.String
                    || !Guid.TryParse(requestElement.GetString(), out var payloadRequestId)
                    || payloadRequestId != requestId))
                return new PlayerCommandResult(false, "REQUEST_ID_MISMATCH", "命令载荷中的请求 ID 无效或不一致。", before);
            var isAwakening = command is TraitAwakeningCatalog.Command or TraitAwakeningCatalog.ChoiceCommand;
            var isChoiceAwakening = command == TraitAwakeningCatalog.ChoiceCommand;
            var awakeningRequest = command == TraitAwakeningCatalog.Command ? TraitAwakeningCatalog.ReadRequest(payload) : null;
            var choiceAwakeningRequest = isChoiceAwakening ? TraitAwakeningCatalog.ReadChoiceRequest(payload) : null;
            if (isAwakening && (awakeningRequest is null && choiceAwakeningRequest is null))
                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "觉醒参数或数量无效。", before);
            var payloadHash = Convert.ToHexStringLower(SHA256.HashData(
                JsonSerializer.SerializeToUtf8Bytes(payload, ServerJson.Options)));
            var recent = _recentRequests.GetOrAdd(playerId, static _ => new RecentRequests());
            if (recent.Entries.TryGetValue(requestId, out var remembered))
                return remembered.Command == command && remembered.PayloadHash == payloadHash
                    ? new PlayerCommandResult(true, "IDEMPOTENT_REPLAY", SuccessNotice(command), before)
                    : new PlayerCommandResult(false, "REQUEST_ID_CONFLICT", "请求 ID 已用于其他命令。", before);
            if (commandReceipts is not null && ShouldPersistReceipt(command))
            {
                var persisted = await commandReceipts.FindAsync(playerId, requestId, cancellationToken).ConfigureAwait(false);
                if (persisted is not null)
                {
                    if (persisted.Command != command || persisted.PayloadHash != payloadHash)
                        return new PlayerCommandResult(false, "REQUEST_ID_CONFLICT", "请求 ID 已用于其他命令。", before);
                    recent.Remember(requestId, command, payloadHash);
                    return new PlayerCommandResult(true, "IDEMPOTENT_REPLAY", SuccessNotice(command), before);
                }
            }
            // 回执先于短键过期。持玩家门、尚未推演时识别历史消费，保留当前未刷盘的分段和回执。
            // 不能在提交后按 AlreadyCommitted 回滚：本次提交丢失回包再核实成功也会返回同一标志。
            var transientKey = command switch
            {
                "ability.learn" => $"ability-learn:{playerId:D}:{requestId:D}",
                "item.use" => $"item-use:{playerId:D}:{requestId:D}",
                "progression.heaven_gate" => $"heaven-gate:{playerId:D}:{requestId:D}",
                "progression.genji" => $"genji-zhuji-pill:{playerId:D}:{requestId:D}",
                "tutorial.skip" => $"tutorial-skip:{playerId:D}:{requestId:D}",
                _ => null
            };
            if (transientKey is not null)
            {
                var lookup = new EconomyTransactionRequest(requestId, transientKey, command, playerId, [], PersistLedger: false);
                if (await economy.FindCommittedAsync(lookup, cancellationToken).ConfigureAwait(false) is { Applied: true })
                    return new PlayerCommandResult(true, "IDEMPOTENT_REPLAY", SuccessNotice(command), before);
            }
            EconomyTransactionRequest? awakeningTransaction = null;
            IReadOnlyList<string>? awakeningPool = null;
            if (awakeningRequest is not null || choiceAwakeningRequest is not null)
            {
                // 回执可能早于短期幂等键过期，先按历史请求认领，不能提示已结算的请求重新确认消费。
                awakeningTransaction = isChoiceAwakening
                    ? TraitAwakeningCatalog.CreateChoiceTransaction(playerId, requestId)
                    : TraitAwakeningCatalog.CreateTransaction(playerId, requestId);
                if (await economy.FindCommittedAsync(awakeningTransaction, cancellationToken).ConfigureAwait(false) is { Applied: true })
                    return new PlayerCommandResult(true, "IDEMPOTENT_REPLAY", SuccessNotice(command), before);
                var catalogRevision = awakeningRequest?.CatalogRevision ?? choiceAwakeningRequest!.CatalogRevision;
                if (!string.Equals(catalogRevision, TraitAwakeningCatalog.Value.Revision, StringComparison.Ordinal))
                    return new PlayerCommandResult(false, TraitAwakeningCatalog.CatalogChanged, "觉醒候选已更新，请重新确认。", before);
                if (awakeningRequest is not null)
                {
                    awakeningPool = CombatTraitRules.ResolveAwakeningPool(awakeningRequest.MainTagIds ?? []);
                    if (awakeningPool is null)
                        return new PlayerCommandResult(false, "INVALID_PAYLOAD", "主标签重复、无效或没有候选。", before);
                }
                else if (!CombatTraitRules.AllTraits.ContainsKey(choiceAwakeningRequest!.TraitId))
                {
                    return new PlayerCommandResult(false, "INVALID_PAYLOAD", "请选择有效的觉醒特质。", before);
                }
            }
            if (expectedStateVersion > 0 && (publishedAtReceipt is { } published
                    ? !published.Contains(expectedStateVersion)
                    : entryStateVersion != expectedStateVersion))
                return new PlayerCommandResult(false, "STATE_VERSION_CONFLICT", "玩家状态版本已变化。", before);

            // 任何显式玩家命令进入前，先把在线推进缓冲的未落盘资产与脏分段原子提交到持久层，
            // 确保后续扣费/交易/推演与数据库权威余额严格一致。
            if (HasPendingSimulationDeltas(playerId)
                || (isAwakening && (ecs.GetDirtySections(playerId).Length > 0 || _pendingReceipts[playerId].Count > 0)))
            {
                await FlushOwnedAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);
                // 已有事务的迟到重放会重载权威状态，必须先确认此前合法的进度已保存。
                if (isAwakening && (!_loaded.ContainsKey(playerId) || ecs.GetDirtySections(playerId).Length > 0
                    || _pendingReceipts[playerId].Count > 0 || HasPendingSimulationDeltas(playerId)))
                    return new PlayerCommandResult(false, "PLAYER_OWNERSHIP_LOST", "觉醒前状态未能保存，请稍后重试。", before);
                before = ToSnapshot(ecs.ExportSnapshot(playerId));
            }
            var duelBeforeCommand = GetActiveDuelPlayback(before);
            var dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
            var receiptAlreadyCommitted = false;

            try
            {
                IReadOnlySet<PlayerSectionKind>? touched = null;
                (Guid DuelId, Guid PeerId)? forfeit = null;
                IReadOnlyList<Server.Clean.Social.InvitationMilestoneGrant>? invitationGrants = null;
                List<LogEventDto>? tutorialSkipLogs = null;
                object? customData = null;
                string? customNotice = null;
                var wallet = WalletOf(playerId);
                if (before.State.Actions.Any(a => a.Intent.ActionId.Value == PoJingTrial.ActionId)
                    && (isAwakening || command.StartsWith("progression.", StringComparison.Ordinal)
                        || command.StartsWith("loadout.", StringComparison.Ordinal)
                        || command is "queue.auto_use.configure" or "queue.configure" or "fabao.configure" or "equipment.stat_order" or "trait.set"
                            or "ability.learn" or "item.use" or "world.travel" or "tutorial.restart" or "tutorial.skip"))
                    return new PlayerCommandResult(false, "CONFLICT", "破境期间不能更换配置，请先放弃挑战。", before);
                var hasUnitFlag = payload.TryGetProperty("yuanshen", out var secondFlag);
                if (hasUnitFlag && secondFlag.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                    throw new DomainException(DomainErrorCode.InvalidArgument, "行动单位参数无效。");
                var secondary = hasUnitFlag && secondFlag.GetBoolean()
                    || command == "action.remove" && TryReadGuid(payload, "actionInstanceId", out var removed)
                        && before.State.World.Yuanshen?.Actions.Any(a => a.Id == removed) == true;
                if (secondary && before.State.Actions.Any(a => a.Participation?.BringYuanshen == true))
                    throw new DomainException(DomainErrorCode.Conflict, "元神已随队出战。");
                if (secondary && command is not ("action.enqueue" or "world.travel"))
                {
                    var now = _simulationClock.UtcNow;
                    if (now > before.LastSimulatedAt)
                        await ecs.RunPlayerOnceAsync(playerId, now, cancellationToken).ConfigureAwait(false);
                    var currentWallet = LiveEcsWalletOf(playerId);
                    touched = ecs.MutateYuanshen(playerId, unit => ApplyYuanshenCommand(unit, command, payload, currentWallet));
                }
                else switch (command)
                {
                    case "world.travel" when secondary:
                    case "action.enqueue":
                    {
                        var request = command == "world.travel"
                            ? new ActionIntentRequest(requestId.ToString(), "world.travel", TargetNodeId:
                                payload.TryGetProperty("targetNodeId", out var destination) && destination.ValueKind == JsonValueKind.String
                                    ? destination.GetString() : null, Priority: true, Yuanshen: true)
                            : JsonSerializer.Deserialize<ActionIntentRequest>(payload, ProtocolJson.Options)
                            ?? throw new JsonException("行动载荷为空。");
                        if (!Guid.TryParse(request.RequestId, out var actionRequestId) || actionRequestId != requestId)
                            throw new DomainException(DomainErrorCode.InvalidArgument, "请求标识不一致。");
                        var actionId = new ActionId(request.ActionId);
                        var hasActionDefinition = gameData.Actions.TryGet(actionId, out var actionDefinition);
                        if (hasActionDefinition && actionDefinition!.ExecutionKind == ActionExecutionKind.Tribulation)
                            return new PlayerCommandResult(false, "TRIBULATION_DEDICATED_ENTRY_ONLY", "渡劫与破境须通过专属入口发起。", before);
                        var isDungeonAction = hasActionDefinition && actionDefinition!.ExecutionKind == ActionExecutionKind.Dungeon;
                        var clampedDifficulty = isDungeonAction
                            ? DungeonDifficultyRules.Clamp(request.Difficulty)
                            : CombatDifficultyRules.Clamp(request.Difficulty);
                        var effectivePvpEnabled = isDungeonAction ? false : request.PvpEnabled;
                        var intent = new ActionIntent(actionId, request.RepeatCount,
                            request.TargetNodeId, request.Parameters, effectivePvpEnabled, Difficulty: clampedDifficulty)
                            with { TargetItemId = request.TargetItemId, AuxItemId = request.AuxItemId };
                        var now = _simulationClock.UtcNow;
                        var currentState = before.State;
                        var advancedBeforeEnqueue = false;
                        if ((secondary || before.State.Actions.Count > 0 || before.State.World.Yuanshen?.Actions.Count > 0) && now > before.State.LastSimulatedAt)
                        {
                            await ecs.RunPlayerOnceAsync(playerId, now, cancellationToken).ConfigureAwait(false);
                            currentState = ecs.ExportSnapshot(playerId).State;
                            advancedBeforeEnqueue = true;
                        }
                        async ValueTask<PlayerCommandResult> RejectEnqueueAsync(string errorCode, string errorMessage)
                        {
                            if (!advancedBeforeEnqueue)
                                return new PlayerCommandResult(false, errorCode, errorMessage, before);
                            var settled = ToSnapshot(ecs.ExportSnapshot(playerId));
                            if (!string.Equals(settled.State.World.NodeId, before.State.World.NodeId, StringComparison.Ordinal)
                                || !string.Equals(settled.State.World.EdgeId, before.State.World.EdgeId, StringComparison.Ordinal))
                            {
                                await RefreshNodeBuildingsAsync(
                                    playerId, settled.State.World, settled.LastSimulatedAt, cancellationToken, notifications).ConfigureAwait(false);
                                settled = ToSnapshot(ecs.ExportSnapshot(playerId));
                            }
                            if (settled.LastSimulatedAt != before.LastSimulatedAt
                                || ecs.GetDirtySections(playerId).Length > dirtySectionsBefore.Sections.Length
                                || HasPendingSimulationDeltas(playerId))
                            {
                                var settleOutcome = await CommitSimulationAsync(
                                    playerId, before, settled, null, dirtySectionsBefore, cancellationToken).ConfigureAwait(false);
                                if (settleOutcome.Logs is { Count: > 0 })
                                    notifications.Add(new RuntimeNotification(playerId, settleOutcome.Logs));
                                settled = ToSnapshot(ecs.ExportSnapshot(playerId));
                                _loaded[playerId] = settled;
                            }
                            return new PlayerCommandResult(false, errorCode, errorMessage, settled);
                        }
                        if (secondary)
                        {
                            if (isDungeonAction && currentState.Actions.Any(a => a.Participation != null
                                && gameData.Actions.TryGet(a.Intent.ActionId, out var active) && active.ExecutionKind == ActionExecutionKind.Dungeon))
                                return await RejectEnqueueAsync("IN_PARTY_EXPEDITION", "组队秘境期间元神不能另开秘境。").ConfigureAwait(false);
                            currentState = YuanshenRules.Project(currentState);
                            if (actionDefinition is null || !YuanshenRules.CanPerform(currentState.Progression.RealmLevel, actionDefinition)
                                || request.PvpEnabled || request.PresetId != null || request.BossPresetId != null || request.DuelPresetId != null)
                                return await RejectEnqueueAsync("INVALID_ACTION_TYPE", "当前元婴或元神无法执行该行动或使用该配置。").ConfigureAwait(false);
                        }
                        // 行动参与会话由组织适配器投递，客户端只能入队普通行动。
                        // 参与期间仍禁止手动进入斗法撮合。
                        // 会话进行中禁止斗法撮合（总纲 §21.13：阵容冻结期间不可进入斗法）。
                        if (effectivePvpEnabled && IsActionParticipationActive(currentState))
                            return await RejectEnqueueAsync("IN_PARTY_EXPEDITION", "组队讨伐进行中，无法参与斗法撮合。").ConfigureAwait(false);
                        if (request.Priority && HasActiveTribulation(currentState, gameData))
                            return await RejectEnqueueAsync("IN_TRIBULATION", "金丹渡劫进行中，不可插队抢占；如需放弃请先取消渡劫行动。").ConfigureAwait(false);
                        if (hasActionDefinition)
                        {
                            // 秘境入队前置体力检查：若体力不足以开启 1 把，立刻拦截返回清晰提示。
                            if (isDungeonAction)
                            {
                                var requiredTili = DungeonDifficultyRules.EnergyCost(clampedDifficulty);
                                var tiliNowUnix = now.ToUnixTimeMilliseconds() / 1000d;
                                var currentTili = DungeonEnergyRules.Compute(
                                    currentState.Progression.TiliValue,
                                    currentState.Progression.TiliUpdatedAtUnixSeconds,
                                    tiliNowUnix).Current;
                                if (currentTili < requiredTili)
                                    return await RejectEnqueueAsync("INSUFFICIENT_TILI",
                                        $"体力不足（当前 {currentTili} 点，挑战该难度追忆副本需要 {requiredTili} 点）。").ConfigureAwait(false);
                            }
                            // 行动/配方须满足对应 T 级解锁等级要求（如 T2 需 18 级；境界与技艺等级二者满足其一即放行）
                            var techniqueId = actionDefinition.Technique;
                            var techniqueLevel = !string.IsNullOrEmpty(techniqueId)
                                && currentState.Loadout is { TechniqueExperiences: { } techExperiences }
                                && techExperiences.TryGetValue(techniqueId, out var exp)
                                    ? TechniqueCatalog.LevelFor(exp, gameData.RealmProgression)
                                    : 0;
                            var currentRealmLevel = currentState.Progression?.RealmLevel ?? 1;
                            if (!CraftingRecipeRules.IsActionUnlocked(actionDefinition, currentRealmLevel, techniqueLevel, gameData, out var requiredLevel))
                            {
                                var isRecipe = actionDefinition.Kind == ActionKind.Alchemy
                                    || actionDefinition.Technique is "alchemy" or "forging" or "talisman" or "formation";
                                var errorCode = isRecipe ? "RECIPE_LOCKED" : "ACTION_LOCKED";
                                var techniqueName = techniqueId switch
                                {
                                    "alchemy" => "炼丹",
                                    "forging" => "炼器",
                                    "talisman" => "符箓",
                                    "formation" => "阵法",
                                    "gathering" => "采集",
                                    "mining" => "采矿",
                                    _ => null
                                };
                                var techHint = techniqueName is not null && !actionDefinition.IsGanwuCostRecipe
                                    ? $"或{techniqueName}达到 {requiredLevel} 级"
                                    : string.Empty;
                                var errorMessage = isRecipe
                                    ? $"尚未解锁该制造图鉴（需境界达到 {requiredLevel} 级{techHint}）。"
                                    : $"尚未达到该行动所需等级（需境界达到 {requiredLevel} 级{techHint}）。";
                                return await RejectEnqueueAsync(errorCode, errorMessage).ConfigureAwait(false);
                            }
                            if (actionDefinition.Id.Value == SecretArtRules.ConvertActionId)
                            {
                                if (!SecretArtRules.TryResolveFragmentTome(gameData, request.TargetItemId ?? string.Empty, out _))
                                    return await RejectEnqueueAsync("INVALID_PAYLOAD", "转化目标必须是有对应秘籍的功法残卷。").ConfigureAwait(false);
                                if (request.Parameters?.TryGetValue(EnhancementRules.InitialLevelParameter, out var level) == true && level != 0)
                                    return await RejectEnqueueAsync("INVALID_PAYLOAD", "残卷不能指定强化等级。").ConfigureAwait(false);
                            }
                            // 强化行动必须指定目标装备；缺 targetItemId 载荷无效，不入队。
                            if (actionDefinition.Kind == ActionKind.Enhancement && string.IsNullOrWhiteSpace(request.TargetItemId))
                                return await RejectEnqueueAsync("INVALID_PAYLOAD", "强化行动必须指定目标装备。").ConfigureAwait(false);
                            if (actionDefinition.ExecutionKind == ActionExecutionKind.Travel || actionDefinition.Id.Value == "world.travel")
                            {
                                var travelTargetId = request.TargetNodeId?.Trim();
                                if (string.IsNullOrWhiteSpace(travelTargetId))
                                    return await RejectEnqueueAsync("INVALID_TARGET", "目标世界节点无效。").ConfigureAwait(false);
                                if (ZongmenRules.TryResidenceId(travelTargetId, out _))
                                    return await RejectEnqueueAsync("INVALID_TARGET", "宗门驻地请通过宗门入口前往。").ConfigureAwait(false);
                                if (DongfuRules.TryResidenceId(travelTargetId, out _))
                                    return await RejectEnqueueAsync("INVALID_TARGET", "个人洞府请通过洞府或地图入口前往。").ConfigureAwait(false);
                                if (!gameData.WorldGraph.TryGetNode(travelTargetId, out var travelTargetNode))
                                    return await RejectEnqueueAsync("NODE_NOT_FOUND", $"目标世界节点不存在：{travelTargetId}。").ConfigureAwait(false);
                                if (travelTargetNode.Hidden && travelTargetNode.RequiredConsciousness > 0)
                                {
                                    string? precedingTravelTarget = null;
                                    if (!request.Priority)
                                    {
                                        var existingActions = currentState.Actions;
                                        for (var i = existingActions.Count - 1; i >= 0; i--)
                                        {
                                            var prev = existingActions[i];
                                            if (prev.Travel is { TargetNodeId.Length: > 0 } prevTravel)
                                            {
                                                precedingTravelTarget = prevTravel.TargetNodeId;
                                                break;
                                            }
                                            if (prev.Intent.ActionId.Value == "world.travel"
                                                && !string.IsNullOrWhiteSpace(prev.Intent.TargetNodeId))
                                            {
                                                precedingTravelTarget = prev.Intent.TargetNodeId;
                                                break;
                                            }
                                        }
                                    }
                                    var effectiveTravelOriginEdgeId = precedingTravelTarget is not null ? null : currentState.World.EdgeId;
                                    var effectiveTravelOriginNodeId = precedingTravelTarget ?? currentState.World.NodeId;
                                    var alreadyAtHiddenTarget = effectiveTravelOriginEdgeId is null
                                        && string.Equals(effectiveTravelOriginNodeId, travelTargetId, StringComparison.Ordinal);
                                    var levels = currentState.Loadout.CoreAttributes.Levels(gameData.RealmProgression)
                                        .WithGenjiBonus(currentState.Progression?.GenjiPoints ?? 0);
                                    if (levels.Consciousness <= travelTargetNode.RequiredConsciousness && !alreadyAtHiddenTarget)
                                    {
                                        return await RejectEnqueueAsync("CONSCIOUSNESS_TOO_LOW",
                                            $"神识不足，无法感应并前往该地点（需神识大于 {travelTargetNode.RequiredConsciousness:0} 点）。").ConfigureAwait(false);
                                    }
                                }
                                intent = intent with { TargetNodeId = travelTargetId };
                            }
                            string? explicitAnchorNodeId = null;
                            if (request.AnchorNodeId is not null)
                            {
                                explicitAnchorNodeId = request.AnchorNodeId.Trim();
                                if (string.IsNullOrWhiteSpace(explicitAnchorNodeId) || explicitAnchorNodeId.Length > 128)
                                    return await RejectEnqueueAsync("INVALID_TARGET", "目标地图节点无效。").ConfigureAwait(false);
                                if (actionDefinition.ExecutionKind == ActionExecutionKind.Travel || actionDefinition.Id.Value == "world.travel")
                                    return await RejectEnqueueAsync("INVALID_ACTION_TYPE", "赶路行动不可指定开始地点。").ConfigureAwait(false);
                                if (ZongmenRules.TryResidenceId(explicitAnchorNodeId, out _))
                                    return await RejectEnqueueAsync("INVALID_TARGET", "宗门驻地不可作为行动预约地点，请通过宗门入口前往。").ConfigureAwait(false);
                                if (DongfuRules.TryResidenceId(explicitAnchorNodeId, out _))
                                    return await RejectEnqueueAsync("INVALID_TARGET", "个人洞府不可作为行动预约地点，请通过洞府或地图入口前往。").ConfigureAwait(false);
                                if (!gameData.WorldGraph.TryGetNode(explicitAnchorNodeId, out var explicitAnchorNode))
                                    return await RejectEnqueueAsync("NODE_NOT_FOUND", $"目标世界节点不存在：{explicitAnchorNodeId}。").ConfigureAwait(false);
                                var standingAtExplicitAnchor = currentState.World.EdgeId is null
                                    && string.Equals(currentState.World.EffectiveWorldNodeId, explicitAnchorNodeId, StringComparison.Ordinal);
                                // 异地预约只允许常规入队，禁止直接优先插队抢占当前进行中队列。
                                if (request.Priority && !standingAtExplicitAnchor)
                                    return await RejectEnqueueAsync("INVALID_PAYLOAD", "异地预约行动不支持优先插队。").ConfigureAwait(false);
                                var anchorAllowed = actionDefinition.AllowedNodeIds is { Count: > 0 } allowedAnchorNodes
                                    ? allowedAnchorNodes.Contains(explicitAnchorNodeId)
                                    : actionDefinition.ExcludedNodeIds is not { Count: > 0 } excludedAnchorNodes
                                        || !excludedAnchorNodes.Contains(explicitAnchorNodeId);
                                if (!anchorAllowed && standingAtExplicitAnchor
                                    && LingtianRules.TryResolveEligibleCrop(actionDefinition, out _)
                                    && string.Equals(currentState.World.LingtianPoolAnchorNodeId, explicitAnchorNodeId, StringComparison.Ordinal)
                                    && (currentState.World.LingtianPools?.Any(pool => string.Equals(pool.ActionId, actionDefinition.Id.Value, StringComparison.Ordinal)) ?? false))
                                    anchorAllowed = true;
                                if (!anchorAllowed)
                                    return await RejectEnqueueAsync("NODE_ACTION_UNAVAILABLE", "该地点无法执行此行动。").ConfigureAwait(false);
                                if (explicitAnchorNode.Hidden && explicitAnchorNode.RequiredConsciousness > 0 && !standingAtExplicitAnchor)
                                {
                                    // 隐藏节点神识门槛按含根基加成的有效神识判定（总纲 §8.3.1，与 queue.set_anchor 同源）。
                                    var levels = currentState.Loadout.CoreAttributes.Levels(gameData.RealmProgression)
                                        .WithGenjiBonus(currentState.Progression?.GenjiPoints ?? 0);
                                    if (levels.Consciousness <= explicitAnchorNode.RequiredConsciousness)
                                    {
                                        return await RejectEnqueueAsync("CONSCIOUSNESS_TOO_LOW",
                                            $"神识不足，无法预约该隐藏地点（需神识大于 {explicitAnchorNode.RequiredConsciousness:0} 点）。").ConfigureAwait(false);
                                    }
                                }
                                intent = intent with { AnchorNodeId = explicitAnchorNodeId };
                            }
                            if (explicitAnchorNodeId is null)
                            {
                                string? plannedTravelTargetNodeId = null;
                                if (!request.Priority
                                    && actionDefinition.ExecutionKind != ActionExecutionKind.Travel
                                    && actionDefinition.Id.Value != "world.travel")
                                {
                                    var queuedActions = currentState.Actions;
                                    for (var i = queuedActions.Count - 1; i >= 0; i--)
                                    {
                                        var preceding = queuedActions[i];
                                        if (preceding.Travel is { TargetNodeId.Length: > 0 } travelState)
                                        {
                                            plannedTravelTargetNodeId = travelState.TargetNodeId;
                                            break;
                                        }
                                        if (preceding.Intent.ActionId.Value == "world.travel"
                                            && !string.IsNullOrWhiteSpace(preceding.Intent.TargetNodeId))
                                        {
                                            plannedTravelTargetNodeId = preceding.Intent.TargetNodeId;
                                            break;
                                        }
                                    }
                                }
                                var effectiveEdgeId = plannedTravelTargetNodeId is not null ? null : currentState.World.EdgeId;
                                var effectiveNodeId = plannedTravelTargetNodeId ?? currentState.World.EffectiveWorldNodeId;
                                var allowedByWorld = (actionDefinition.AllowedNodeIds is null || actionDefinition.AllowedNodeIds.Count == 0
                                    || (effectiveEdgeId is null && actionDefinition.AllowedNodeIds.Contains(effectiveNodeId)))
                                    && (actionDefinition.ExcludedNodeIds is not { Count: > 0 } excludedAtEnqueue
                                        || effectiveEdgeId is not null
                                        || !excludedAtEnqueue.Contains(effectiveNodeId));
                                var allowedByLingtian = !allowedByWorld
                                    && plannedTravelTargetNodeId is null
                                    && effectiveEdgeId is null
                                    && LingtianRules.TryResolveEligibleCrop(actionDefinition, out _)
                                    && string.Equals(currentState.World.LingtianPoolAnchorNodeId, effectiveNodeId, StringComparison.Ordinal)
                                    && (currentState.World.LingtianPools?.Any(pool => string.Equals(pool.ActionId, actionDefinition.Id.Value, StringComparison.Ordinal)) ?? false);
                                if (!allowedByWorld && !allowedByLingtian)
                                    return await RejectEnqueueAsync("WRONG_LOCATION", "当前位置不允许执行该行动。").ConfigureAwait(false);
                            }
                        }
                        ActionIntent FreezeIntent(PlayerLoadoutState loadout)
                        {
                            var normal = PlayerLoadoutPresets.Find(loadout, request.PresetId);
                            if (actionDefinition?.ExecutionKind != ActionExecutionKind.CombatEncounter)
                                return intent with { LoadoutPreset = normal };

                            var boss = PlayerLoadoutPresets.Find(loadout, request.BossPresetId);
                            var duel = effectivePvpEnabled ? PlayerLoadoutPresets.Find(loadout, request.DuelPresetId) : null;
                            if (boss is null && duel is null)
                                return intent with { LoadoutPreset = normal };

                            // 仅固定特殊场次时，普通装配仍以实际开场为准。
                            var preset = normal ?? PlayerLoadoutPresets.Empty with { UseCurrent = true };
                            return intent with { LoadoutPreset = preset with { BossPreset = boss, DuelPreset = duel } };
                        }

                        if (secondary)
                        {
                            touched = ecs.MutateYuanshen(playerId, unit =>
                            {
                                if (!request.Priority) unit.Enqueue(intent, now, gameData.Actions);
                                else
                                {
                                    TravelActionState? travel = null;
                                    if (actionDefinition!.ExecutionKind == ActionExecutionKind.Travel)
                                    {
                                        var destinationId = request.TargetNodeId!.Trim();
                                        var plan = gameData.WorldGraph.PlanFromPosition(unit.World.EdgeId, unit.World.EdgeProgress,
                                            unit.World.NodeId, destinationId, WorldTravelRules.SpeedMultiplier(unit, gameData));
                                        travel = new(destinationId, plan.TotalTravelSeconds, plan.EdgeIds, plan.Segments);
                                    }
                                    unit.EnqueuePriority(intent, now, gameData.Actions, travel);
                                }
                            });
                        }
                        else if (request.Priority)
                        {
                            touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                            {
                                var frozenIntent = FreezeIntent(aggregate.Loadout);
                                if (aggregate.Actions.Count > 0)
                                    forfeit = tryForfeit(now);
                                aggregate.EnqueuePriority(frozenIntent, now, gameData.Actions);
                            }, destroyEncounters: true).ConfigureAwait(false);
                        }
                        else
                        {
                            touched = ecs.MutatePlayer(playerId, aggregate =>
                                aggregate.Enqueue(FreezeIntent(aggregate.Loadout), now, gameData.Actions));
                        }
                        break;
                    }
                    case "action.remove":
                    {
                        if (!TryReadGuid(payload, "actionInstanceId", out var actionId))
                            throw new DomainException(DomainErrorCode.InvalidArgument, "行动实例标识无效。");
                        var wasHead = before.State.Actions.Count > 0 && before.State.Actions[0].Id == actionId;
                        if (!wasHead && before.State.Actions.All(action => action.Id != actionId))
                            return new PlayerCommandResult(false, "ACTION_NOT_FOUND", "行动不存在。", before);
                        // 进行中的讨伐会话行动只能由社交仲裁写散场时刻收尾，客户端不得摘除（总纲 §21.13）。
                        if (wasHead && IsActionParticipationActive(before.State))
                            return new PlayerCommandResult(false, "IN_PARTY_EXPEDITION", "组队讨伐进行中，不能取消会话行动。", before);
                        // 沿袭历史 OOP 运行时的次序基线：移除队首先把已流逝模拟结算掉，再进行弃战判定与移除。
                        if (wasHead && _simulationClock.UtcNow > before.State.LastSimulatedAt)
                            await ecs.RunPlayerOnceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                        touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                        {
                            if (aggregate.Actions.Count > 0 && aggregate.Actions[0].Id == actionId)
                                forfeit = tryForfeit(_simulationClock.UtcNow);
                            aggregate.RemoveAction(actionId);
                        }, destroyEncounters: wasHead).ConfigureAwait(false);
                        break;
                    }
                    case "queue.configure":
                    {
                        var hasLoop = payload.TryGetProperty("loopEnabled", out var loopEnabled);
                        var hasAutoTravel = payload.TryGetProperty("autoTravelEnabled", out var autoTravelEnabled);
                        var hasPaused = payload.TryGetProperty("paused", out var paused);
                        if ((hasLoop && loopEnabled.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                            || (hasAutoTravel && autoTravelEnabled.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                            || (hasPaused && paused.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                            || (!hasLoop && !hasAutoTravel && !hasPaused))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "队列设置无效。", before);
                        var wantsPause = hasPaused && paused.GetBoolean();
                        if (hasPaused
                            && (paused.GetBoolean() != before.State.Settings.QueuePaused
                                || (wantsPause && before.State.Duel.ActiveDuelId is not null))
                            && _simulationClock.UtcNow > before.State.LastSimulatedAt)
                            await ecs.RunPlayerOnceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                        if (wantsPause)
                        {
                            var currentSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                            if (currentSnapshot.State.Duel.ActiveDuelId is not null
                                && GetActiveDuelPlayback(currentSnapshot) is { } activeDuel
                                && HasOfflineDuelParticipant(playerId, activeDuel))
                            {
                                if (currentSnapshot.LastSimulatedAt != before.LastSimulatedAt
                                    || ecs.GetDirtySections(playerId).Length > dirtySectionsBefore.Sections.Length
                                    || HasPendingSimulationDeltas(playerId))
                                {
                                    var preOutcome = await CommitSimulationAsync(
                                        playerId, before, currentSnapshot, null, dirtySectionsBefore, cancellationToken).ConfigureAwait(false);
                                    if (preOutcome.Logs is { Count: > 0 })
                                        notifications.Add(new RuntimeNotification(playerId, preOutcome.Logs));
                                    currentSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                                    _loaded[playerId] = currentSnapshot;
                                }
                                return new PlayerCommandResult(false, "DUEL_IN_PROGRESS", "斗法结束后可暂停队列。", currentSnapshot);
                            }
                        }
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            if (hasLoop) aggregate.SetLoopEnabled(loopEnabled.GetBoolean());
                            if (hasAutoTravel) aggregate.SetAutoTravelEnabled(autoTravelEnabled.GetBoolean());
                            if (hasPaused) aggregate.SetQueuePaused(paused.GetBoolean());
                        });
                        break;
                    }
                    case "enhancement.ack_records":
                    {
                        var actionIds = new List<Guid>();
                        if (payload.TryGetProperty("actionIds", out var idsElem) && idsElem.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var idElem in idsElem.EnumerateArray())
                            {
                                if (idElem.ValueKind == JsonValueKind.String && Guid.TryParse(idElem.GetString(), out var parsedId))
                                {
                                    actionIds.Add(parsedId);
                                }
                            }
                        }
                        if (actionIds.Count > 0)
                        {
                            touched = ecs.MutatePlayer(playerId, aggregate => aggregate.RemoveCompletedEnhancementRecords(actionIds));
                        }
                        break;
                    }
                    case "queue.move":
                    {
                        if (!TryReadGuid(payload, "actionInstanceId", out var actionInstanceId)
                            || !payload.TryGetProperty("direction", out var directionElement)
                            || !directionElement.TryGetInt32(out var direction))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "行动移动参数无效。", before);
                        // 会话进行中不得把队首会话行动挤下/移走（会话行动必须在队首才有推进语义）。
                        if (IsActionParticipationActive(before.State)
                            && (before.State.Actions[0].Id == actionInstanceId
                                || (direction < 0 && before.State.Actions.Count > 1
                                    && before.State.Actions[1].Id == actionInstanceId)))
                            return new PlayerCommandResult(false, "IN_PARTY_EXPEDITION", "组队讨伐进行中，不能调整会话行动次序。", before);
                        // 沿袭历史 OOP 运行时的次序基线：先推进到当前，再按是否挪动队首做弃战判定。
                        if (_simulationClock.UtcNow > before.State.LastSimulatedAt)
                            await ecs.RunPlayerOnceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                        var moveCheckState = ecs.ExportSnapshot(playerId).State;
                        var moveTouchesHead = moveCheckState.Actions.Count > 0
                            && (moveCheckState.Actions[0].Id == actionInstanceId
                                || (direction < 0 && moveCheckState.Actions.Count > 1 && moveCheckState.Actions[1].Id == actionInstanceId));
                        if (HasActiveTribulation(moveCheckState, gameData) && moveTouchesHead)
                        {
                            RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                            return new PlayerCommandResult(false, "IN_TRIBULATION", "金丹渡劫进行中，不可调整队首行动次序。", before);
                        }
                        var affectsSlotZero = before.State.Actions.Count > 0
                            && (before.State.Actions[0].Id == actionInstanceId
                                || (direction < 0 && before.State.Actions.Count > 1 && before.State.Actions[1].Id == actionInstanceId));
                        var moved = false;
                        touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                        {
                            if (affectsSlotZero && aggregate.Actions.Count > 0
                                && (aggregate.Actions[0].Id == actionInstanceId
                                    || (direction < 0 && aggregate.Actions.Count > 1 && aggregate.Actions[1].Id == actionInstanceId)))
                                forfeit = tryForfeit(_simulationClock.UtcNow);
                            moved = aggregate.MoveAction(actionInstanceId, direction);
                        }, destroyEncounters: affectsSlotZero).ConfigureAwait(false);
                        if (!moved)
                        {
                            forfeit = null;
                            // 若前置 RunPlayerOnceAsync 或 ApplyDuelForfeit 已改动内存态，拒绝移动时必须完整还原未提交状态。
                            RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                            return new PlayerCommandResult(false, "ACTION_NOT_FOUND", "行动不存在或已在边界位置。", before);
                        }
                        break;
                    }
                    case "queue.set_anchor":
                    {
                        if (!TryReadGuid(payload, "actionInstanceId", out var actionInstanceId)
                            || !payload.TryGetProperty("anchorNodeId", out var anchorNodeElement)
                            || anchorNodeElement.ValueKind != JsonValueKind.String)
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "修改行动地点参数无效。", before);
                        var anchorNodeId = anchorNodeElement.GetString()?.Trim();
                        if (string.IsNullOrWhiteSpace(anchorNodeId) || anchorNodeId.Length > 128)
                            return new PlayerCommandResult(false, "INVALID_TARGET", "目标地图节点无效。", before);
                        var targetAction = before.State.Actions.FirstOrDefault(a => a.Id == actionInstanceId);
                        if (targetAction is null)
                            return new PlayerCommandResult(false, "ACTION_NOT_FOUND", "行动不存在。", before);
                        if (HasActiveTribulation(before.State, gameData))
                            return new PlayerCommandResult(false, "IN_TRIBULATION", "金丹渡劫进行中，不可修改行动地点。", before);
                        if (targetAction.Participation is not null)
                            return new PlayerCommandResult(false, "IN_PARTY_EXPEDITION", "组队讨伐会话不可修改地点。", before);
                        if (!gameData.Actions.TryGet(targetAction.Intent.ActionId, out var anchorActionDef))
                            return new PlayerCommandResult(false, "ACTION_NOT_FOUND", "行动配置不存在。", before);
                        if (anchorActionDef.ExecutionKind == ActionExecutionKind.Travel)
                            return new PlayerCommandResult(false, "INVALID_ACTION_TYPE", "赶路行动不可修改开始地点。", before);
                        if (!gameData.WorldGraph.TryGetNode(anchorNodeId, out var anchorNodeObj))
                            return new PlayerCommandResult(false, "NODE_NOT_FOUND", $"目标世界节点不存在：{anchorNodeId}。", before);
                        var nodeAllowed = anchorActionDef.AllowedNodeIds is { Count: > 0 } allowedNodeIds
                            ? allowedNodeIds.Contains(anchorNodeId)
                            : anchorActionDef.ExcludedNodeIds is not { Count: > 0 } excludedNodeIds
                                || !excludedNodeIds.Contains(anchorNodeId);
                        if (!nodeAllowed)
                            return new PlayerCommandResult(false, "NODE_ACTION_UNAVAILABLE", "该地点无法执行此行动。", before);
                        var wasHead = before.State.Actions.Count > 0 && before.State.Actions[0].Id == actionInstanceId;
                        var needsAnchorPreAdvance = (wasHead || (anchorNodeObj.Hidden && anchorNodeObj.RequiredConsciousness > 0))
                            && before.State.Actions.Count > 0
                            && !IsActionParticipationActive(before.State)
                            && _simulationClock.UtcNow > before.State.LastSimulatedAt;
                        var anchorCheckState = before.State;
                        if (needsAnchorPreAdvance)
                        {
                            await ecs.RunPlayerOnceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                            anchorCheckState = ecs.ExportSnapshot(playerId).State;
                        }
                        if (anchorNodeObj.Hidden && anchorNodeObj.RequiredConsciousness > 0)
                        {
                            // 隐藏节点神识门槛按推进后的含根基有效神识判定（总纲 §8.3.1，与内视面板所见即所得）。
                            var levels = anchorCheckState.Loadout.CoreAttributes.Levels(gameData.RealmProgression)
                                .WithGenjiBonus(anchorCheckState.Progression.GenjiPoints);
                            var alreadyStandingOnAnchor = anchorCheckState.World.EdgeId is null
                                && string.Equals(anchorCheckState.World.NodeId, anchorNodeId, StringComparison.Ordinal);
                            if (levels.Consciousness <= anchorNodeObj.RequiredConsciousness && !alreadyStandingOnAnchor)
                            {
                                if (needsAnchorPreAdvance)
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "CONSCIOUSNESS_TOO_LOW",
                                    $"神识不足，无法选择该隐藏地点（需神识大于 {anchorNodeObj.RequiredConsciousness:0} 点）。", before);
                            }
                        }
                        var stillExists = false;
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            if (aggregate.Actions.All(a => a.Id != actionInstanceId)) return;
                            stillExists = true;
                            aggregate.SetActionAnchor(actionInstanceId, anchorNodeId);
                        });
                        if (!stillExists)
                        {
                            RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                            return new PlayerCommandResult(false, "ACTION_NOT_FOUND", "行动已结束或不存在。", before);
                        }
                        break;
                    }
                    case "queue.clear":
                    {
                        if (before.State.Actions.Count == 0)
                            return new PlayerCommandResult(false, "QUEUE_EMPTY", "队列已为空。", before);
                        // 会话进行中清空等于摘除会话行动：与 action.remove 同口径拒绝。
                        if (IsActionParticipationActive(before.State))
                            return new PlayerCommandResult(false, "IN_PARTY_EXPEDITION", "组队讨伐进行中，不能清空行动队列。", before);
                        // 与 action.remove 同序：先把已流逝模拟结算掉，再对队首斗法做弃战判定并整队清空。
                        if (_simulationClock.UtcNow > before.State.LastSimulatedAt)
                            await ecs.RunPlayerOnceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                        touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                        {
                            forfeit = tryForfeit(_simulationClock.UtcNow);
                            aggregate.ClearActions();
                        }, destroyEncounters: true).ConfigureAwait(false);
                        break;
                    }
                    case "queue.auto_use.configure":
                    {
                        var actionType = payload.TryGetProperty("actionType", out var actionTypeElement) ? actionTypeElement.GetString() : null;
                        var slotIndex = payload.TryGetProperty("slotIndex", out var slotIndexElement) && slotIndexElement.TryGetInt32(out var parsedSlot) ? parsedSlot : -1;
                        var itemId = payload.TryGetProperty("itemId", out var itemElement) && itemElement.ValueKind != JsonValueKind.Null ? itemElement.GetString() : null;
                        var quantity = payload.TryGetProperty("quantity", out var quantityElement) && quantityElement.TryGetDouble(out var parsedQuantity) ? parsedQuantity : 1d;
                        var enabled = payload.TryGetProperty("enabled", out var enabledElement) && enabledElement.ValueKind == JsonValueKind.True;
                        var group = payload.TryGetProperty("group", out var groupElement) ? groupElement.GetString() : null;
                        var barId = actionType?.Trim().ToLowerInvariant();
                        if (!Domain.GameData.AutoUseBar.IsKnown(barId))
                            return new PlayerCommandResult(false, "INVALID_ACTION_TYPE", "物品栏类型无效。", before);
                        ItemDefinition? slotItem = null;
                        // 自动使用槽仅收自动消耗品（category=consumable）：手动消耗品（秘籍/宝箱/礼包等）
                        // 即使误配 usableInActionTypes 也一律拒绝，防止永不触发的死槽位配置。
                        if (itemId is not null && (!gameData.Items.TryGetValue(new ItemId(itemId), out slotItem)
                            || slotItem.Category != ItemDefinition.CategoryConsumable
                            || slotItem.Consumable is null || !slotItem.Consumable.UsableInBars.Contains(barId!)))
                            return new PlayerCommandResult(false, "INVALID_CONSUMABLE", "物品不适用于该自动使用槽。", before);
                        if (group == AutoUseSlotState.SlotGroupPotion
                            && (barId != Domain.GameData.AutoUseBar.Combat
                                || itemId is not null && (slotItem!.DisplaySubCategory != ConsumableDefinition.CategoryPill
                                    || slotItem.Consumable!.IsContinuous)))
                            return new PlayerCommandResult(false, "INVALID_CONSUMABLE", "药品栏只能装配药品类即时消耗品。", before);
                        var autoActionType = barId!;
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                            aggregate.ConfigureAutoUse(autoActionType, slotIndex, itemId, quantity, enabled, group,
                                slotItem?.Consumable?.StackableSlotCount ?? 0,
                                slotItem?.Consumable?.UniqueEffect ?? ConsumableUniqueEffect.None,
                                gameData));
                        break;
                    }
                    case "loadout.preset.save":
                    {
                        touched = ecs.MutatePlayer(playerId, aggregate => LoadoutPresetCommand.Save(payload, aggregate, wallet, gameData));
                        break;
                    }
                    case "loadout.preset.apply":
                    {
                        if (await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false))
                            wallet = LiveEcsWalletOf(playerId);
                        IReadOnlyList<string> rawSkipped = [];
                        string[] skipped = [];
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            (rawSkipped, skipped) = LoadoutPresetCommand.Apply(payload, aggregate, wallet, gameData, includeRawSkipped: true);
                        });
                        if (skipped.Length > 0)
                        {
                            customNotice = $"已应用配装，以下条目已跳过：{string.Join("、", skipped)}。";
                            customData = new { loadoutPresetSkipped = rawSkipped };
                        }
                        break;
                    }
                    case "loadout.preset.delete":
                    {
                        touched = ecs.MutatePlayer(playerId, aggregate => LoadoutPresetCommand.Delete(payload, aggregate));
                        break;
                    }
                    case "equipment.stat_order":
                    {
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        touched = ecs.MutatePlayer(playerId, aggregate => LoadoutCommand.ConfigureEquipmentStatOrder(payload, aggregate, gameData));
                        break;
                    }
                    case "fabao.configure":
                    {
                        if (await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false))
                            wallet = LiveEcsWalletOf(playerId);
                        touched = ecs.MutatePlayer(playerId, aggregate => LoadoutCommand.ConfigureFabao(payload, aggregate, wallet, gameData));
                        break;
                    }
                    case "loadout.replace":
                    {
                        if (await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false))
                            wallet = LiveEcsWalletOf(playerId);
                        touched = ecs.MutatePlayer(playerId, aggregate => LoadoutCommand.Apply(payload, aggregate, wallet, gameData));
                        break;
                    }
                    case "ability.learn":
                    {
                        var itemId = payload.TryGetProperty("itemId", out var manualElement) && manualElement.ValueKind == JsonValueKind.String
                            ? manualElement.GetString() : null;
                        var isTome = itemId?.StartsWith("item.tome.", StringComparison.Ordinal) == true;
                        var isFragment = itemId?.StartsWith("item.fragment.", StringComparison.Ordinal) == true;
                        var isUniversal = itemId == SecretArtRules.UniversalFragmentId;
                        if (itemId is null || (!isTome && !isFragment && !isUniversal) || !gameData.RawItems.ContainsKey(itemId))
                            return new PlayerCommandResult(false, "INVALID_MANUAL", "请选择完整功法秘籍或残卷。", before);
                        // 批量研读：quantity 缺省 1，语义与逐本点击等价（同一笔事务内按总量一次结算）。
                        var learnQuantity = 1d;
                        if (payload.TryGetProperty("quantity", out var learnQuantityElement)
                            && (learnQuantityElement.ValueKind != JsonValueKind.Number || !learnQuantityElement.TryGetDouble(out learnQuantity)
                                || !double.IsFinite(learnQuantity) || learnQuantity < 1 || learnQuantity != Math.Floor(learnQuantity)
                                || learnQuantity > MaxLearnQuantity))
                            return new PlayerCommandResult(false, "INVALID_QUANTITY", "研读数量无效。", before);
                        AbilityId abilityId;
                        if (isUniversal)
                        {
                            if (!payload.TryGetProperty("abilityId", out var selected) || selected.ValueKind != JsonValueKind.String
                                || string.IsNullOrWhiteSpace(selected.GetString()))
                                return new PlayerCommandResult(false, "INVALID_ABILITY", "请选择要参悟的功法。", before);
                            abilityId = new AbilityId(selected.GetString()!);
                        }
                        else
                        {
                            // 专属书卷始终由物品决定功法，不能通过附带参数改投其他功法。
                            var prefix = isTome ? "item.tome." : "item.fragment.";
                            abilityId = new AbilityId("ability." + itemId[prefix.Length..]);
                        }
                        if (!gameData.Abilities.ContainsKey(abilityId.Value))
                            return new PlayerCommandResult(false, "INVALID_ABILITY", "秘籍对应功法不存在。", before);
                        (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                            playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                        var alreadyLearned = before.State.LearnedAbilities.Contains(abilityId);
                        if (!isTome && !alreadyLearned)
                            return new PlayerCommandResult(false, "ABILITY_NOT_LEARNED", "必须先习得对应功法才能研读残卷。", before);
                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                        // 重载后重建钱包视图：持有量校验必须读取刚同步的权威余额，不能用命令入口的旧快照。
                        wallet = WalletOf(playerId);
                        // 持有量前置校验：必须先于任何内存变更拒绝，否则会先跑完整批结算、再在事务提交时才发现余额不足。
                        if (wallet.Get(new AssetKey(new ItemId(itemId))) + 1e-9 < learnQuantity)
                            return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "秘籍或残卷数量不足。", before);
                        var experiencePerBook = isTome ? 10_000d : 500d;
                        var learnAt = _simulationClock.UtcNow;
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            if (!alreadyLearned) aggregate.LearnAbility(abilityId);
                            // 与逐本等价的总量注入：等级只由累计经验派生，N 本一次结算与 N 次单本注入同值。
                            // 执行代价恒为 O(1)——quantity 来自客户端，绝不能决定分片所有权门闩内的循环次数。
                            var experienceBooks = alreadyLearned ? learnQuantity : learnQuantity - 1;
                            if (experienceBooks > 0)
                                aggregate.GrantAbilityExperienceTotal(abilityId, experienceBooks * experiencePerBook, learnAt);
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });
                        var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                        var learnReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                        try
                        {
                            await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                new EconomyTransactionRequest(
                                    requestId, transientKey!, command, playerId,
                                    [new Server.Clean.AssetDelta(playerId, itemId, string.Empty, -learnQuantity)], DateTimeOffset.UtcNow,
                                    JsonSerializer.SerializeToUtf8Bytes(new { abilityId = abilityId.Value, quantity = learnQuantity }),
                                    PersistLedger: false),
                                learnReceipt, cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "秘籍或残卷数量不足。", before);
                        }
                        receiptAlreadyCommitted = true;
                        break;
                    }
                    case "trait.set":
                    {
                        var traitIds = new List<string>();
                        if (payload.TryGetProperty("traitIds", out var traitIdsElem) && traitIdsElem.ValueKind == JsonValueKind.Array)
                        {
                            foreach (var elem in traitIdsElem.EnumerateArray())
                            {
                                if (elem.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(elem.GetString()))
                                    traitIds.Add(elem.GetString()!.Trim());
                            }
                        }
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            aggregate.Progression.SetTraits(traitIds);
                            if (aggregate.ReconcileTalismanAbilitySlots())
                                aggregate.Touch(PlayerSectionKind.Progression, PlayerSectionKind.Loadout);
                            else
                                aggregate.Touch(PlayerSectionKind.Progression);
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });
                        break;
                    }
                    case TraitAwakeningCatalog.Command:
                    case TraitAwakeningCatalog.ChoiceCommand:
                    {
                        var quantity = awakeningRequest?.Quantity ?? choiceAwakeningRequest!.Quantity;
                        var stoneKey = isChoiceAwakening
                            ? StorageBagOpenRules.ChoiceAwakeningStoneItemId
                            : StorageBagOpenRules.AwakeningStoneItemId;
                        (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                            playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                        if (ecs.GetDirtySections(playerId).Length > 0
                            || _pendingReceipts[playerId].Count > 0
                            || HasPendingSimulationDeltas(playerId))
                        {
                            await FlushOwnedAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);
                            if (!_loaded.ContainsKey(playerId)
                                || ecs.GetDirtySections(playerId).Length > 0
                                || _pendingReceipts[playerId].Count > 0
                                || HasPendingSimulationDeltas(playerId))
                            {
                                return new PlayerCommandResult(false, "PLAYER_OWNERSHIP_LOST", "觉醒前状态未能保存，请稍后重试。", before);
                            }
                            before = ToSnapshot(ecs.ExportSnapshot(playerId));
                        }
                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                        wallet = WalletOf(playerId);
                        if (wallet.Get(new AssetKey(stoneKey)) + 1e-9 < quantity)
                            return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "觉醒石数量不足。", before);

                        var candidates = awakeningPool ?? [choiceAwakeningRequest!.TraitId];
                        var awakenedList = new List<AwakenedTraitResultDto>(quantity);
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            for (var i = 0; i < quantity; i++)
                            {
                                var (traitId, level, exp, leveledUp, isNew) =
                                    aggregate.Progression.AwakenTrait(isChoiceAwakening
                                        ? choiceAwakeningRequest!.TraitId
                                        : candidates[Random.Shared.Next(candidates.Count)]);
                                awakenedList.Add(new AwakenedTraitResultDto(traitId, level, exp, leveledUp, isNew));
                            }
                            aggregate.Touch(PlayerSectionKind.Progression);
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });

                        var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                        var awakenReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                        EconomyTransactionResult committed;
                        try
                        {
                            committed = await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                awakeningTransaction! with { Deltas = [new Server.Clean.AssetDelta(playerId, stoneKey.Value, string.Empty, -quantity)] },
                                awakenReceipt, cancellationToken, mutated, requireFreshCommit: true).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "觉醒石数量不足。", before);
                        }
                        if (!committed.Applied)
                            return new PlayerCommandResult(false, "AWAKENING_NOT_APPLIED", "觉醒未完成，未消耗觉醒石。", before);
                        if (committed.AlreadyCommitted)
                        {
                            // 键的存在只能证明已处理，不能证明此次内存抽样与库内结果相同。
                            PlayerRuntimeSnapshot restored;
                            try
                            {
                                restored = await RestoreCommittedResidentOwnedAsync(playerId, _shutdownCts.Token).ConfigureAwait(false);
                            }
                            catch (Exception reloadError)
                            {
                                var unknown = new EconomyCommitOutcomeUnknownException(committed.TransactionId, reloadError);
                                FenceUnknownCommit(playerId, unknown, static _ => ValueTask.FromResult(true), restoreResidentPlayer: true);
                                throw unknown;
                            }
                            notifications.Add(new RuntimeNotification(playerId, null, restored));
                            return new PlayerCommandResult(true, "IDEMPOTENT_REPLAY", SuccessNotice(command), restored);
                        }
                        receiptAlreadyCommitted = true;
                        customNotice = "觉醒完成。";
                        customData = new { awakenedTraits = awakenedList };
                        break;
                    }
                    case "item.use":
                    {
                        var useItemId = payload.TryGetProperty("itemId", out var useItemElem) && useItemElem.ValueKind == JsonValueKind.String
                            ? useItemElem.GetString() : null;
                        var useQuantityDouble = 1d;
                        if (payload.TryGetProperty("quantity", out var useQtyElem) && useQtyElem.ValueKind != JsonValueKind.Null)
                        {
                            if (useQtyElem.ValueKind != JsonValueKind.Number
                                || !useQtyElem.TryGetDouble(out useQuantityDouble)
                                || !double.IsFinite(useQuantityDouble)
                                || useQuantityDouble != Math.Floor(useQuantityDouble))
                                throw new DomainException(DomainErrorCode.InvalidArgument, "物品数量无效。");
                        }
                        if (string.IsNullOrWhiteSpace(useItemId) || useQuantityDouble <= 0d)
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "物品或数量无效。", before);
                        if (string.Equals(useItemId, StorageBagOpenRules.AwakeningStoneItemId.Value, StringComparison.Ordinal)
                            || string.Equals(useItemId, StorageBagOpenRules.ChoiceAwakeningStoneItemId.Value, StringComparison.Ordinal))
                            return new PlayerCommandResult(false, TraitAwakeningCatalog.CatalogChanged, "觉醒方式已更新，请刷新后再试。", before);

                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                        wallet = WalletOf(playerId);

                        if (string.Equals(useItemId, TechniqueCatalog.GanwuItemId, StringComparison.Ordinal))
                        {
                            (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                                playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                            before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                            dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                            wallet = WalletOf(playerId);
                            var ganwuKey = new ItemId(TechniqueCatalog.GanwuItemId);
                            var ownedGanwu = wallet.Get(new AssetKey(ganwuKey));
                            if (ownedGanwu + 1e-9 < useQuantityDouble)
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "感悟数量不足。", before);

                            var foundationGain = useQuantityDouble;
                            touched = ecs.MutatePlayer(playerId, aggregate => aggregate.GrantFoundation(foundationGain));
                            var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var useReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId, transientKey!, command, playerId,
                                        [new Server.Clean.AssetDelta(playerId, TechniqueCatalog.GanwuItemId, string.Empty, -useQuantityDouble)],
                                        DateTimeOffset.UtcNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new { itemId = TechniqueCatalog.GanwuItemId, quantity = useQuantityDouble, foundationGain }),
                                        PersistLedger: false),
                                    useReceipt, cancellationToken).ConfigureAwait(false);
                            }
                            catch (EconomyInsufficientBalanceException)
                            {
                                _walletReloadRequired[playerId] = 0;
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "感悟数量不足。", before);
                            }
                            receiptAlreadyCommitted = true;

                            var gainText = foundationGain >= 1_000_000_000_000d
                                ? $"{foundationGain / 1_000_000_000_000d:0.##} 兆"
                                : foundationGain >= 100_000_000d
                                    ? $"{foundationGain / 100_000_000d:0.##} 亿"
                                    : foundationGain >= 10_000d
                                        ? $"{foundationGain / 10_000d:0.##} 万"
                                        : $"{foundationGain:0}";
                            customNotice = $"感悟转化成功，获得 {gainText} 底蕴。";
                            customData = new
                            {
                                ganwu = new
                                {
                                    itemId = TechniqueCatalog.GanwuItemId,
                                    quantity = useQuantityDouble,
                                    foundationGain
                                }
                            };
                            break;
                        }

                        if (useQuantityDouble > int.MaxValue)
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "物品数量无效。", before);
                        var useQuantity = (int)useQuantityDouble;

                        if (string.Equals(useItemId, StorageBagDropRules.BrokenBagItemId.Value, StringComparison.Ordinal))
                        {
                            var bagKey = StorageBagDropRules.BrokenBagItemId;
                            var ownedBags = wallet.Get(new AssetKey(bagKey));
                            if (ownedBags + 1e-9 < useQuantity)
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "储物袋数量不足。", before);

                            var openResult = StorageBagOpenRules.OpenBrokenBags(Random.Shared, useQuantity);
                            customNotice = $"储物袋开启成功！获得 {openResult.SpiritStones} 灵石"
                                + (openResult.Gongde > 0 ? $"、{openResult.Gongde} 功德" : "")
                                + (openResult.AwakeningStones > 0 ? $"、{openResult.AwakeningStones} 觉醒石" : "") + "。";
                            customData = new
                            {
                                storageBagResult = new
                                {
                                    itemId = bagKey.Value,
                                    quantity = useQuantity,
                                    spiritStones = openResult.SpiritStones,
                                    gongde = openResult.Gongde,
                                    awakeningStones = openResult.AwakeningStones
                                }
                            };

                            var deltas = new List<Server.Clean.AssetDelta>
                            {
                                new(playerId, bagKey.Value, string.Empty, -useQuantity)
                            };
                            if (openResult.SpiritStones > 0)
                                deltas.Add(new(playerId, StorageBagOpenRules.SpiritStoneItemId.Value, string.Empty, openResult.SpiritStones));
                            if (openResult.Gongde > 0)
                                deltas.Add(new(playerId, StorageBagOpenRules.GongdeItemId.Value, string.Empty, openResult.Gongde));
                            if (openResult.AwakeningStones > 0)
                                deltas.Add(new(playerId, StorageBagOpenRules.AwakeningStoneItemId.Value, string.Empty, openResult.AwakeningStones));

                            var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var useReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId, transientKey!, command, playerId,
                                        deltas, DateTimeOffset.UtcNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new { itemId = bagKey.Value, quantity = useQuantity }),
                                        PersistLedger: false),
                                    useReceipt, cancellationToken).ConfigureAwait(false);
                            }
                            catch (EconomyInsufficientBalanceException)
                            {
                                _walletReloadRequired[playerId] = 0;
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "储物袋数量不足。", before);
                            }
                            receiptAlreadyCommitted = true;
                            break;
                        }
                        if (string.Equals(useItemId, MonthlyCardRules.CardItemId, StringComparison.Ordinal))
                        {
                            if (useQuantity < 1 || useQuantity > MonthlyCardRules.MaxUseQuantityPerRequest)
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", $"单次最多使用 {MonthlyCardRules.MaxUseQuantityPerRequest} 张太初月令。", before);
                            var cardKey = new ItemId(MonthlyCardRules.CardItemId);
                            var ownedCards = wallet.Get(new AssetKey(cardKey));
                            if (ownedCards + 1e-9 < useQuantity)
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "太初月令数量不足。", before);

                            var activateNow = _simulationClock.UtcNow;
                            var addDays = checked(useQuantity * MonthlyCardRules.DurationDaysPerCard);
                            var existingCard = monthlyCards is not null
                                ? await monthlyCards.LoadAsync(playerId, cancellationToken).ConfigureAwait(false)
                                : null;
                            var expectedCard = MonthlyCardRules.ApplyActivation(existingCard, activateNow, addDays);
                            var isFirstActivation = existingCard is null && expectedCard.FreeAvatarUnlockAvailable;

                            touched = ecs.MutatePlayer(playerId, aggregate => aggregate.SetMonthlyCardExpiresAt(expectedCard.ExpiresAt));
                            var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var useReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId, $"monthly-card-use:{playerId:D}:{requestId:D}", "monthly_card.activate", playerId,
                                        [new Server.Clean.AssetDelta(playerId, MonthlyCardRules.CardItemId, string.Empty, -useQuantity)],
                                        activateNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new { itemId = MonthlyCardRules.CardItemId, quantity = useQuantity, addDays }),
                                        PersistLedger: true,
                                        MonthlyCardActivation: new MonthlyCardActivationClaim(playerId, addDays)),
                                    useReceipt, cancellationToken).ConfigureAwait(false);
                            }
                            catch (EconomyInsufficientBalanceException)
                            {
                                _walletReloadRequired[playerId] = 0;
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "太初月令数量不足。", before);
                            }
                            receiptAlreadyCommitted = true;

                            Domain.Economy.MonthlyCardStateSnapshot? committedCard = null;
                            if (monthlyCards is not null)
                            {
                                committedCard = await monthlyCards.LoadAsync(playerId, _shutdownCts.Token).ConfigureAwait(false);
                                if (committedCard is not null && committedCard.ExpiresAt != expectedCard.ExpiresAt)
                                {
                                    ecs.MutatePlayer(playerId, aggregate => aggregate.SetMonthlyCardExpiresAt(committedCard.ExpiresAt));
                                    TrackDirty(playerId);
                                }
                            }
                            var effectiveCard = committedCard ?? expectedCard;

                            customNotice = isFirstActivation
                                ? $"已开启太初月令（+{addDays} 天），首日 100 流通功德已通过传书送达，并获赠 1 次免费解锁形象机会！"
                                : $"太初月令已续期 +{addDays} 天，有效期内每日将自动发放 100 流通功德。";
                            customData = new
                            {
                                monthlyCard = new
                                {
                                    addDays,
                                    expiresAtUnixSeconds = effectiveCard.ExpiresAt.ToUnixTimeSeconds(),
                                    grantedFreeAvatar = isFirstActivation
                                }
                            };
                            MonthlyCardStateChanged?.Invoke(playerId);
                            break;
                        }
                        if (string.Equals(useItemId, GenjiRules.ZhujiPillItemId, StringComparison.Ordinal))
                        {
                            var foundationGain = useQuantity * GenjiRules.ZhujiPillFoundationGrant;
                            if (!double.IsFinite(foundationGain) || foundationGain <= 0d)
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "筑基丹使用数量无效。", before);

                            (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                                playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                            before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                            dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                            wallet = WalletOf(playerId);

                            var pillKey = new ItemId(GenjiRules.ZhujiPillItemId);
                            var ownedPills = wallet.Get(new AssetKey(pillKey));
                            if (ownedPills + 1e-9 < useQuantity)
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "筑基丹数量不足。", before);

                            touched = ecs.MutatePlayer(playerId, aggregate => aggregate.GrantFoundation(foundationGain));
                            var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var useReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId, transientKey!, command, playerId,
                                        [new Server.Clean.AssetDelta(playerId, GenjiRules.ZhujiPillItemId, string.Empty, -useQuantity)],
                                        DateTimeOffset.UtcNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new { itemId = GenjiRules.ZhujiPillItemId, quantity = useQuantity, foundationGain }),
                                        PersistLedger: false),
                                    useReceipt, cancellationToken).ConfigureAwait(false);
                            }
                            catch (EconomyInsufficientBalanceException)
                            {
                                _walletReloadRequired[playerId] = 0;
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "筑基丹数量不足。", before);
                            }
                            receiptAlreadyCommitted = true;

                            var gainText = foundationGain >= 100_000_000d
                                ? $"{foundationGain / 100_000_000d:0.##} 亿"
                                : $"{foundationGain / 10_000d:0.##} 万";
                            customNotice = useQuantity == 1
                                ? $"服用筑基丹成功，获得 {gainText} 底蕴。"
                                : $"服用 {useQuantity} 枚筑基丹成功，获得 {gainText} 底蕴。";
                            customData = new
                            {
                                zhujiPill = new
                                {
                                    itemId = GenjiRules.ZhujiPillItemId,
                                    quantity = useQuantity,
                                    foundationGain
                                }
                            };
                            break;
                        }
                        if (string.Equals(useItemId, HeavenGateRules.SuilingPillItemId, StringComparison.Ordinal))
                        {
                            if (useQuantity != 1)
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "碎灵丹每次只能服用 1 枚。", before);

                            (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                                playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                            var pillKey = new ItemId(HeavenGateRules.SuilingPillItemId);
                            if (wallet.Get(new AssetKey(pillKey)) + 1e-9 < 1)
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "碎灵丹数量不足。", before);

                            var gateProgression = before.State.Progression;
                            if (!HeavenGateRules.IsHeavenGateRealm(gateProgression.RealmLevel))
                                return new PlayerCommandResult(false, "REALM_TOO_LOW",
                                    $"境界尚未抵达叩天门（需 {HeavenGateRules.HeavenGateRealmLevel} 级），无法服用碎灵丹。", before);
                            if (!gateProgression.HeavenGateEntered && gateProgression.HeavenGateRolled is null)
                                return new PlayerCommandResult(false, "HEAVEN_GATE_NOT_ROLLED", "尚未开天门，无需服用碎灵丹。", before);

                            var previousRerollCount = gateProgression.HeavenGateRerollCount;
                            // 仅清空天门与灵根状态并归零逆天改命次数，严禁触碰境界、修为、底蕴或根基。
                            touched = ecs.MutatePlayer(playerId, aggregate =>
                            {
                                aggregate.Progression.HeavenGate.ResetBySuilingPill();
                                aggregate.Touch(PlayerSectionKind.Progression);
                                PlayerAttributeResolver.Apply(aggregate, gameData);
                            });
                            var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var useReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId, transientKey!, command, playerId,
                                        [new Server.Clean.AssetDelta(playerId, HeavenGateRules.SuilingPillItemId, string.Empty, -1)],
                                        DateTimeOffset.UtcNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new
                                        {
                                            itemId = HeavenGateRules.SuilingPillItemId,
                                            quantity = 1,
                                            previousRerollCount
                                        }),
                                        PersistLedger: false),
                                    useReceipt, cancellationToken).ConfigureAwait(false);
                            }
                            catch (EconomyInsufficientBalanceException)
                            {
                                _walletReloadRequired[playerId] = 0;
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "碎灵丹数量不足。", before);
                            }
                            receiptAlreadyCommitted = true;

                            customNotice = "碎灵丹已服用：灵根已碎、逆天改命次数已归零，请前往「内视」重新开天门。";
                            customData = new
                            {
                                suilingPill = new
                                {
                                    itemId = HeavenGateRules.SuilingPillItemId,
                                    previousRerollCount
                                }
                            };
                            break;
                        }
                        if (string.Equals(useItemId, MingshiRules.ItemId, StringComparison.Ordinal))
                        {
                            if (useQuantity != 1)
                                return new PlayerCommandResult(false, "INVALID_QUANTITY", "命石每次只能使用 1 块。", before);

                            var mingshiMode = payload.TryGetProperty("mode", out var modeElem) && modeElem.ValueKind == JsonValueKind.String
                                ? modeElem.GetString()?.Trim().ToLowerInvariant() : null;
                            if (mingshiMode is not ("inscribe" or "teleport"))
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "命石使用模式无效（需为 inscribe 或 teleport）。", before);

                            var slotIndex = 0;
                            if (payload.TryGetProperty("slotIndex", out var slotElem) && slotElem.ValueKind != JsonValueKind.Null)
                            {
                                if (slotElem.ValueKind != JsonValueKind.Number || !slotElem.TryGetInt32(out slotIndex))
                                    return new PlayerCommandResult(false, "INVALID_PAYLOAD", "命石槽位索引无效。", before);
                            }
                            var unlockedSlots = MingshiRules.ResolveUnlockedSlots();
                            if (slotIndex < 0 || slotIndex >= unlockedSlots)
                                return new PlayerCommandResult(false, "SLOT_LOCKED", "该命石传送点槽位尚未开放。", before);

                            string? anchorLabel = null;
                            if (string.Equals(mingshiMode, "inscribe", StringComparison.Ordinal)
                                && payload.TryGetProperty("label", out var labelElem)
                                && labelElem.ValueKind != JsonValueKind.Null)
                            {
                                if (labelElem.ValueKind != JsonValueKind.String)
                                    return new PlayerCommandResult(false, "INVALID_PAYLOAD", "传送点备注名格式无效。", before);
                                anchorLabel = PlayerAggregate.SanitizeTeleportAnchorLabel(labelElem.GetString());
                                if (anchorLabel is not null && anchorLabel.Length > MingshiRules.MaxLabelLength)
                                    return new PlayerCommandResult(false, "INVALID_PAYLOAD", "传送点备注名过长。", before);
                            }

                            var mingshiAssetKey = new AssetKey(new ItemId(MingshiRules.ItemId));
                            if (wallet.Get(mingshiAssetKey) + 1e-9 < 1d)
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "命石数量不足。", before);

                            var mingshiNow = _simulationClock.UtcNow;
                            if (mingshiNow > before.State.LastSimulatedAt)
                                await ecs.RunPlayerOnceAsync(playerId, mingshiNow, cancellationToken).ConfigureAwait(false);
                            var mingshiCurrent = ToSnapshot(ecs.ExportSnapshot(playerId));

                            if (string.Equals(mingshiMode, "inscribe", StringComparison.Ordinal))
                            {
                                if (mingshiCurrent.State.World.EdgeId is not null)
                                {
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                    return new PlayerCommandResult(false, "WRONG_LOCATION", "旅途中无法刻印传送点，请待抵达地点后再试。", before);
                                }
                                if (!MingshiRules.IsInscribableNodeId(mingshiCurrent.State.World.NodeId))
                                {
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                    return new PlayerCommandResult(false, "WRONG_LOCATION", "宗门驻地不可刻印为命石传送点。", before);
                                }
                                if (!gameData.WorldGraph.TryGetNode(mingshiCurrent.State.World.NodeId, out var currentNode))
                                {
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                    return new PlayerCommandResult(false, "NODE_NOT_FOUND", "当前地点不可刻印为命石传送点。", before);
                                }

                                TeleportAnchorState? inscribed = null;
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    inscribed = aggregate.SetTeleportAnchor(slotIndex, currentNode.Id, mingshiNow, unlockedSlots, anchorLabel);
                                });
                                customNotice = $"已将「{currentNode.Name}」刻印至命石。";
                                customData = new
                                {
                                    mingshi = new
                                    {
                                        mode = "inscribe",
                                        slotIndex,
                                        nodeId = currentNode.Id,
                                        nodeName = currentNode.Name,
                                        inscribedAtUnixSeconds = inscribed?.InscribedAtUnixSeconds ?? mingshiNow.ToUnixTimeMilliseconds() / 1000d
                                    }
                                };
                                break;
                            }

                            var anchor = mingshiCurrent.State.World.TeleportAnchors?.FirstOrDefault(a => a.SlotIndex == slotIndex);
                            if (anchor is null)
                            {
                                RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "TELEPORT_ANCHOR_EMPTY", "该命石槽位尚未刻印传送点。", before);
                            }

                            var cooldownRemaining = MingshiRules.ResolveCooldownRemainingSeconds(
                                mingshiCurrent.State.World.MingshiTeleportCooldownUntilUnixSeconds, mingshiNow);
                            if (cooldownRemaining > 0d)
                            {
                                RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "COOLDOWN_ACTIVE",
                                    $"命石传送冷却中，请 {Math.Ceiling(cooldownRemaining):0} 秒后再试。", before);
                            }

                            // 战斗中禁止传送（含 PVP 斗法与单人/组队讨伐及秘境战斗行动）；组队只要不在战斗中即放行。
                            if (IsPlayerInCombat(mingshiCurrent))
                            {
                                RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "IN_COMBAT", "战斗中无法使用命石传送。", before);
                            }

                            if (!gameData.WorldGraph.TryGetNode(anchor.NodeId, out var targetNode))
                            {
                                RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "NODE_NOT_FOUND", "命石刻印的目标地点已失效，请重新刻印。", before);
                            }

                            if (targetNode.Hidden && targetNode.RequiredConsciousness > 0)
                            {
                                // 隐藏节点神识门槛按含根基加成的有效神识判定（总纲 §8.3.1，与内视面板所见即所得）。
                                var levels = mingshiCurrent.State.Loadout.CoreAttributes.Levels(gameData.RealmProgression)
                                    .WithGenjiBonus(mingshiCurrent.State.Progression.GenjiPoints);
                                if (levels.Consciousness <= targetNode.RequiredConsciousness)
                                {
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                    return new PlayerCommandResult(false, "CONSCIOUSNESS_TOO_LOW",
                                        $"神识不足，无法传送至该地点（需神识大于 {targetNode.RequiredConsciousness:0} 点）。", before);
                                }
                            }

                            if (string.Equals(mingshiCurrent.State.World.NodeId, targetNode.Id, StringComparison.Ordinal)
                                && string.IsNullOrWhiteSpace(mingshiCurrent.State.World.EdgeId))
                            {
                                RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "ALREADY_AT_TARGET", $"您已身处「{targetNode.Name}」，无需传送。", before);
                            }

                            // 全部前置业务校验通过：若前置模拟推进了时钟或产生了新脏段，先将前置模拟产出干净落盘，
                            // 清空 _simulationResults 缓冲并刷新回滚基线与权威钱包。
                            if (mingshiCurrent.LastSimulatedAt != before.LastSimulatedAt
                                || ecs.GetDirtySections(playerId).Length > dirtySectionsBefore.Sections.Length
                                || HasPendingSimulationDeltas(playerId))
                            {
                                var preOutcome = await CommitSimulationAsync(
                                    playerId, before, mingshiCurrent, null, dirtySectionsBefore, cancellationToken).ConfigureAwait(false);
                                if (preOutcome.Logs is { Count: > 0 })
                                    notifications.Add(new RuntimeNotification(playerId, preOutcome.Logs));
                                before = await EnsureWalletFreshAndRefreshBeforeAsync(
                                    playerId, ToSnapshot(ecs.ExportSnapshot(playerId)), cancellationToken).ConfigureAwait(false);
                                dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                                wallet = WalletOf(playerId);
                                if (wallet.Get(mingshiAssetKey) + 1e-9 < 1d)
                                    return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "命石数量不足。", before);
                            }

                            var currentBeforeExit = ToSnapshot(ecs.ExportSnapshot(playerId));
                            if (currentBeforeExit.State.Actions.FirstOrDefault()?.Participation is { } teleportParticipation)
                            {
                                await (participationRuntime ?? throw new InvalidOperationException("未装配行动参与权威宿主。"))
                                    .EndAsync(teleportParticipation.SessionId, mingshiNow, "member-node-changed", cancellationToken, notifySessionEnded: true).ConfigureAwait(false);
                                await ReconcileParticipationOwnedAsync(playerId, mingshiNow, notifications, cancellationToken,
                                    advanceSession: false).ConfigureAwait(false);
                                before = await EnsureWalletFreshAndRefreshBeforeAsync(
                                    playerId, ToSnapshot(ecs.ExportSnapshot(playerId)), cancellationToken).ConfigureAwait(false);
                                dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                                wallet = WalletOf(playerId);
                                if (wallet.Get(mingshiAssetKey) + 1e-9 < 1d)
                                    return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "命石数量不足。", before);
                            }

                            await ExitAnyResidenceAsync(playerId, mingshiNow, cancellationToken).ConfigureAwait(false);
                            if (await EnsureWalletFreshAsync(playerId, cancellationToken).ConfigureAwait(false))
                            {
                                wallet = WalletOf(playerId);
                                if (wallet.Get(mingshiAssetKey) + 1e-9 < 1d)
                                {
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                    SyncEcsWallet(playerId);
                                    before = ToSnapshot(ecs.ExportSnapshot(playerId));
                                    return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "命石数量不足。", before);
                                }
                            }

                            double cooldownUntil = 0d;
                            touched = ecs.MutatePlayer(playerId, aggregate =>
                            {
                                for (var i = aggregate.Actions.Count - 1; i >= 0; i--)
                                {
                                    if (aggregate.Actions[i].Intent.ActionId.Value == "world.travel")
                                        aggregate.RemoveAction(aggregate.Actions[i].Id);
                                }
                                aggregate.TravelTo(targetNode.Id, targetNode.X, targetNode.Y);
                                cooldownUntil = aggregate.MarkMingshiTeleportUsed(mingshiNow);
                            });

                            await RefreshNodeBuildingsAsync(
                                playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, mingshiNow, cancellationToken).ConfigureAwait(false);

                            var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var useReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId, transientKey!, command, playerId,
                                        [new Server.Clean.AssetDelta(playerId, MingshiRules.ItemId, string.Empty, -1)],
                                        mingshiNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new { itemId = MingshiRules.ItemId, mode = "teleport", slotIndex, targetNodeId = targetNode.Id }),
                                        PersistLedger: false),
                                    useReceipt, cancellationToken, mutated).ConfigureAwait(false);
                            }
                            catch (EconomyInsufficientBalanceException)
                            {
                                _walletReloadRequired[playerId] = 0;
                                return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "命石数量不足。", before);
                            }
                            receiptAlreadyCommitted = true;
                            before = ToSnapshot(ecs.ExportSnapshot(playerId));
                            dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);

                            customNotice = $"已借助命石瞬息传送至「{targetNode.Name}」。";
                            customData = new
                            {
                                mingshi = new
                                {
                                    mode = "teleport",
                                    slotIndex,
                                    nodeId = targetNode.Id,
                                    nodeName = targetNode.Name,
                                    cooldownUntilUnixSeconds = cooldownUntil
                                }
                            };
                            break;
                        }
                        return new PlayerCommandResult(false, "UNSUPPORTED_ITEM", "该物品不可直接使用。", before);
                    }
                    case "progression.breakthrough":
                    {
                        var breakthroughAt = _simulationClock.UtcNow;
                        if (before.State.Progression.RealmLevel is 54 or 66)
                        {
                            if (IsActionParticipationActive(before.State))
                                return new PlayerCommandResult(false, "CONFLICT", "参与行动期间不能破境。", before);
                            // 空队列也要先结清空闲时钟，不能把开关前的时间计入挑战。
                            if (breakthroughAt > before.State.LastSimulatedAt)
                                await ecs.RunPlayerOnceAsync(playerId, breakthroughAt, cancellationToken).ConfigureAwait(false);
                            wallet = LiveEcsWalletOf(playerId);
                            touched = ecs.MutatePlayer(playerId, aggregate =>
                                aggregate.StartPoJing(gameData, wallet, breakthroughAt), destroyEncounters: true);
                            customNotice = "已消耗当级一半修为，开始破境。";
                            break;
                        }
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            aggregate.Breakthrough(gameData.RealmProgression, gameData.Actions, breakthroughAt);
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });
                        // 邀请里程碑：突破成功后按新境界等级发放到期奖励（仓储内幂等+同事务翻转标记）。
                        if (invitations is not null)
                        {
                            var realmAfter = ecs.ExportSnapshot(playerId).State.Progression.RealmLevel;
                            invitationGrants = await GrantInvitationMilestonesAsync(playerId, realmAfter, cancellationToken).ConfigureAwait(false);
                        }
                        break;
                    }
                    case "progression.heaven_gate":
                    {
                        // 天门阵盘四步同命令：roll（开天门抽取）→ allocate（五行重分配）→
                        // enter（入天门令灵根生效）→ reroll（逆天改命重洗，可选消耗逆命丹降低底蕴成本）。
                        var gateAction = payload.TryGetProperty("action", out var gateActionElement)
                            && gateActionElement.ValueKind == JsonValueKind.String
                                ? gateActionElement.GetString()?.Trim().ToLowerInvariant() : null;
                        if (string.IsNullOrEmpty(gateAction))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "天门操作无效。", before);
                        var gateProgression = before.State.Progression;
                        if (!HeavenGateRules.IsHeavenGateRealm(gateProgression.RealmLevel))
                            return new PlayerCommandResult(false, "REALM_TOO_LOW",
                                $"境界尚未抵达叩天门（需 {HeavenGateRules.HeavenGateRealmLevel} 级）。", before);
                        // 底蕴成本与改命成本都按「当前境界升级所需修为（含灵根乘区，总纲 §7.7.5.1）」折算：
                        // 满级或配表缺失时成本退化为 0。
                        if (gateAction is "roll" or "enter" or "accept" or "reroll")
                        {
                            (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                                playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                            gateProgression = before.State.Progression;
                        }
                        var gateExpCap = HeavenGateRules.ResolveExpCapWithLinggen(
                            gateProgression.RealmLevel,
                            gateProgression.HeavenGateConfirmed ?? LinggenValues.Empty,
                            gateProgression.HeavenGateEntered,
                            gameData.RealmProgression);
                        switch (gateAction)
                        {
                            case "roll":
                            {
                                if (gateProgression.HeavenGateRolled is not null)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_ALREADY_ROLLED", "天门已开，灵根已现。", before);
                                // 叩天门本级必须在修为圆满时开天门：该级突破已被领域前置阻断，满修后唯一出路即开天门。
                                if (gateProgression.RealmLevel == HeavenGateRules.HeavenGateRealmLevel
                                    && gateExpCap > 0 && gateProgression.Experience < gateExpCap - 1e-9)
                                    return new PlayerCommandResult(false, "EXPERIENCE_NOT_FULL", "修为未满，天门未应。", before);
                                var rollSeed = HeavenGateRandomSeed(playerId, requestId, gateProgression.HeavenGateRerollCount);
                                var rolledValues = HeavenGateRules.Roll(rollSeed, gateProgression.HeavenGateRerollCount);
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    var gate = aggregate.Progression.HeavenGate;
                                    gate.Apply(rolledValues, null, entered: false, gate.RerollCount);
                                    aggregate.Touch(PlayerSectionKind.Progression);
                                });
                                break;
                            }
                            case "allocate":
                            {
                                if (gateProgression.HeavenGateRolled is not { } rolledAllocation)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_NOT_ROLLED", "尚未开天门，无可分配灵根。", before);
                                if (gateProgression.HeavenGateEntered)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_ALREADY_ENTERED", "已入天门，如需重洗请逆天改命。", before);
                                if (!TryReadLinggen(payload, out var candidateValues))
                                    return new PlayerCommandResult(false, "INVALID_PAYLOAD", "灵根点数须为 0~100 的整数。", before);
                                if (!HeavenGateRules.IsValidAllocation(rolledAllocation, candidateValues))
                                    return new PlayerCommandResult(false, "INVALID_ALLOCATION",
                                        "五行分配超出可分配点数（散功 2 返 1、灌注 1:1）或未保留有效灵根。", before);
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    var gate = aggregate.Progression.HeavenGate;
                                    gate.Apply(gate.RolledValues, candidateValues, entered: false, gate.RerollCount);
                                    aggregate.Touch(PlayerSectionKind.Progression);
                                });
                                break;
                            }
                            case "enter":
                            {
                                if (gateProgression.HeavenGateRolled is not { } rolledEnter)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_NOT_ROLLED", "尚未开天门，无可入天门。", before);
                                if (gateProgression.HeavenGateEntered)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_ALREADY_ENTERED", "灵根已生效。", before);
                                // 支持在 enter 载荷中直接携带最终分配值，单次发包即可完成分配与入天门；未传时沿用已分配或抽取原生值。
                                var confirmedEnter = TryReadLinggen(payload, out var directCandidate)
                                    ? directCandidate
                                    : gateProgression.HeavenGateConfirmed ?? rolledEnter;
                                if (!HeavenGateRules.IsValidFinalAllocation(rolledEnter, confirmedEnter))
                                {
                                    var message = HeavenGateRules.IsValidAllocation(rolledEnter, confirmedEnter)
                                        && HeavenGateRules.RequiresFullAllocation(rolledEnter)
                                        ? $"灵根总值超过 {HeavenGateRules.RequireFullAllocationTotalThreshold} 后，须将全部可分配点数用尽方可入天门。"
                                        : "五行分配超出可分配点数（散功 2 返 1、灌注 1:1）或未保留有效灵根。";
                                    return new PlayerCommandResult(false, "INVALID_ALLOCATION", message, before);
                                }
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    var gate = aggregate.Progression.HeavenGate;
                                    gate.Apply(confirmedEnter, confirmedEnter, entered: true, gate.RerollCount);
                                    aggregate.Touch(PlayerSectionKind.Progression);
                                    PlayerAttributeResolver.Apply(aggregate, gameData);
                                });
                                break;
                            }
                            case "reroll":
                            {
                                if (gateProgression.HeavenGateRolled is null)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_NOT_ROLLED", "尚未开天门，无可逆天改命。", before);
                                var usePill = payload.TryGetProperty("usePill", out var pillElement)
                                    && pillElement.ValueKind == JsonValueKind.True;
                                if (usePill)
                                {
                                    before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                                    dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                                    wallet = WalletOf(playerId);
                                    gateProgression = before.State.Progression;
                                    gateExpCap = HeavenGateRules.ResolveExpCapWithLinggen(
                                        gateProgression.RealmLevel,
                                        gateProgression.HeavenGateConfirmed ?? LinggenValues.Empty,
                                        gateProgression.HeavenGateEntered,
                                        gameData.RealmProgression);
                                }
                                // 改命成本与逆命丹价值同源：两者都由 HeavenGateRules 的同一比例口径折算。
                                var rerollCost = HeavenGateRules.ResolveRerollFoundationCost(gateExpCap, usePill);
                                if (gateProgression.Foundation + 1e-9 < rerollCost)
                                    return new PlayerCommandResult(false, "INSUFFICIENT_FOUNDATION",
                                        $"底蕴不足，逆天改命需 {rerollCost:0} 点底蕴。", before);
                                var pillKey = new AssetKey(new ItemId(HeavenGateRules.ReverseFatePillItemId));
                                if (usePill && wallet.Get(pillKey) + 1e-9 < 1)
                                    return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "逆命丹数量不足。", before);
                                var nextRerollCount = gateProgression.HeavenGateRerollCount + 1;
                                var rerollSeed = HeavenGateRandomSeed(playerId, requestId, nextRerollCount);
                                var rerolledValues = HeavenGateRules.Roll(rerollSeed, nextRerollCount);
                                var alreadyEntered = gateProgression.HeavenGateEntered;
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    var gate = aggregate.Progression.HeavenGate;
                                    // 单写者门内再校验一次：底蕴扣减绝不能把池子打成负数。
                                    if (aggregate.Progression.Foundation + 1e-9 < rerollCost)
                                        throw new DomainException(DomainErrorCode.Conflict, "底蕴不足，逆天改命失败。");
                                    aggregate.Progression.Foundation = Math.Max(0.0, aggregate.Progression.Foundation - rerollCost);
                                    // 若此前已入天门：新灵根作为候选存入 RolledValues，ConfirmedValues 原灵根保持不变；
                                    // 若此前在未入天门分配阶段：更新抽取原生值并保持未入天门。
                                    gate.Apply(rerolledValues, alreadyEntered ? gate.ConfirmedValues : null, entered: alreadyEntered, nextRerollCount);
                                    aggregate.Touch(PlayerSectionKind.Progression);
                                });
                                if (!usePill) break;
                                var rerollSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                                try
                                {
                                    await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                        new EconomyTransactionRequest(requestId, transientKey!, command,
                                            playerId,
                                            [new Server.Clean.AssetDelta(playerId, HeavenGateRules.ReverseFatePillItemId, string.Empty, -1)],
                                            DateTimeOffset.UtcNow,
                                            JsonSerializer.SerializeToUtf8Bytes(new
                                            {
                                                action = gateAction, cost = rerollCost, rerollCount = nextRerollCount
                                            }),
                                            PersistLedger: false),
                                        CreateReceipt(playerId, requestId, command, payloadHash, rerollSnapshot.StateVersion),
                                        cancellationToken).ConfigureAwait(false);
                                }
                                catch (EconomyInsufficientBalanceException)
                                {
                                    _walletReloadRequired[playerId] = 0;
                                    return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "逆命丹数量不足。", before);
                                }
                                receiptAlreadyCommitted = true;
                                break;
                            }
                            case "accept":
                            {
                                if (!gateProgression.HeavenGateEntered)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_NOT_ENTERED", "尚未入天门，无可替换灵根。", before);
                                if (gateProgression.HeavenGateRolled is not { } candidateRoll
                                    || (gateProgression.HeavenGateConfirmed is { } currentConfirmed && candidateRoll == currentConfirmed))
                                    return new PlayerCommandResult(false, "NO_PENDING_REROLL", "无待裁决的改命灵根。", before);
                                var confirmedNew = TryReadLinggen(payload, out var directCandidate)
                                    ? directCandidate
                                    : candidateRoll;
                                if (!HeavenGateRules.IsValidFinalAllocation(candidateRoll, confirmedNew))
                                {
                                    var message = HeavenGateRules.IsValidAllocation(candidateRoll, confirmedNew)
                                        && HeavenGateRules.RequiresFullAllocation(candidateRoll)
                                        ? $"灵根总值超过 {HeavenGateRules.RequireFullAllocationTotalThreshold} 后，须将全部可分配点数用尽方可采纳新灵根。"
                                        : "五行分配超出可分配点数（散功 2 返 1、灌注 1:1）或未保留有效灵根。";
                                    return new PlayerCommandResult(false, "INVALID_ALLOCATION", message, before);
                                }
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    var gate = aggregate.Progression.HeavenGate;
                                    gate.Apply(confirmedNew, confirmedNew, entered: true, gate.RerollCount);
                                    aggregate.Touch(PlayerSectionKind.Progression);
                                    PlayerAttributeResolver.Apply(aggregate, gameData);
                                });
                                break;
                            }
                            case "discard":
                            {
                                if (!gateProgression.HeavenGateEntered)
                                    return new PlayerCommandResult(false, "HEAVEN_GATE_NOT_ENTERED", "尚未入天门，无可放弃灵根。", before);
                                if (gateProgression.HeavenGateRolled is not { } discardCandidate
                                    || (gateProgression.HeavenGateConfirmed is { } discardConfirmed && discardCandidate == discardConfirmed))
                                    return new PlayerCommandResult(false, "NO_PENDING_REROLL", "无待裁决的改命灵根。", before);
                                var existingConfirmed = gateProgression.HeavenGateConfirmed ?? LinggenValues.Empty;
                                touched = ecs.MutatePlayer(playerId, aggregate =>
                                {
                                    var gate = aggregate.Progression.HeavenGate;
                                    gate.Apply(existingConfirmed, existingConfirmed, entered: true, gate.RerollCount);
                                    aggregate.Touch(PlayerSectionKind.Progression);
                                    PlayerAttributeResolver.Apply(aggregate, gameData);
                                });
                                break;
                            }
                            default:
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "天门操作无效。", before);
                        }
                        break;
                    }
                    case "progression.genji":
                    {
                        var count = 1;
                        if (payload.ValueKind == JsonValueKind.Object
                            && payload.TryGetProperty("count", out var countElem)
                            && countElem.ValueKind != JsonValueKind.Undefined)
                        {
                            if (countElem.ValueKind != JsonValueKind.Number
                                || !countElem.TryGetInt32(out count) || count < 1 || count > 1000)
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "根基凝练次数无效。", before);
                        }
                        var usePill = false;
                        if (payload.ValueKind == JsonValueKind.Object
                            && payload.TryGetProperty("usePill", out var pillElement)
                            && pillElement.ValueKind != JsonValueKind.Undefined)
                        {
                            if (pillElement.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "筑基丹使用标记无效。", before);
                            usePill = pillElement.ValueKind == JsonValueKind.True;
                        }
                        if (usePill)
                        {
                            (before, dirtySectionsBefore, wallet) = await SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
                                playerId, before, dirtySectionsBefore, wallet, notifications, cancellationToken).ConfigureAwait(false);
                            before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                            dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                            wallet = WalletOf(playerId);
                        }
                        else
                        {
                            await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        }
                        var pillKey = new AssetKey(new ItemId(GenjiRules.ZhujiPillItemId));
                        long requiredPills = 0;
                        if (usePill)
                        {
                            var prog = before.State.Progression;
                            var expCap = GenjiRules.ResolveEffectiveExpCap(
                                prog.RealmLevel,
                                prog.HeavenGateConfirmed ?? LinggenValues.Empty,
                                prog.HeavenGateEntered,
                                gameData.RealmProgression);
                            var maxCap = GenjiRules.CalculateCap(prog.RealmLevel);
                            requiredPills = GenjiRules.ResolveBatchRequiredZhujiPills(expCap, prog.GenjiPoints, maxCap, count);
                            if (requiredPills > 0 && wallet.Get(pillKey) + 1e-9 < requiredPills)
                                return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", $"筑基丹数量不足（需 {requiredPills} 枚）。", before);
                        }

                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            for (var i = 0; i < count; i++)
                                aggregate.CondenseGenji(gameData.RealmProgression, usePill, touch: false);
                            aggregate.Touch(PlayerSectionKind.Progression);
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });
                        if (!usePill || requiredPills <= 0) break;
                        var genjiSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                        try
                        {
                            await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                new EconomyTransactionRequest(requestId, transientKey!, command,
                                    playerId,
                                    [new Server.Clean.AssetDelta(playerId, GenjiRules.ZhujiPillItemId, string.Empty, -(double)requiredPills)],
                                    DateTimeOffset.UtcNow,
                                    JsonSerializer.SerializeToUtf8Bytes(new { count, usePill, requiredPills }),
                                    PersistLedger: false),
                                CreateReceipt(playerId, requestId, command, payloadHash, genjiSnapshot.StateVersion),
                                cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "筑基丹数量不足。", before);
                        }
                        receiptAlreadyCommitted = true;
                        break;
                    }
                    case "progression.jindan.choose":
                    {
                        var pathId = payload.ValueKind == JsonValueKind.Object
                            && payload.TryGetProperty("pathId", out var pathEl) && pathEl.ValueKind == JsonValueKind.String
                            ? pathEl.GetString()?.Trim() : null;
                        if (!JindanRules.IsKnownPath(pathId))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "金丹道途标识无效。", before);
                        if (before.State.Actions.Any(a => string.Equals(a.Intent.ActionId.Value, JindanTribulationRules.TribulationActionId, StringComparison.Ordinal)))
                            return new PlayerCommandResult(false, "IN_TRIBULATION", "天劫正在进行中，不可更换备劫道途。", before);
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            aggregate.ChooseJindanPath(pathId!, gameData.RealmProgression);
                        });
                        var chosenName = JindanRules.TryGetPath(pathId, out var chosenDef) ? chosenDef.Name : pathId;
                        customNotice = $"已选定「{chosenName}」作为本次金丹渡劫道途。";
                        break;
                    }
                    case "progression.jindan.condense":
                    {
                        var pathId = payload.ValueKind == JsonValueKind.Object
                            && payload.TryGetProperty("pathId", out var pathEl) && pathEl.ValueKind == JsonValueKind.String
                            ? pathEl.GetString()?.Trim() : null;
                        if (pathId is { Length: > 0 } && !JindanRules.IsKnownPath(pathId))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "金丹道途标识无效。", before);
                        if (before.State.Actions.Any(a => string.Equals(a.Intent.ActionId.Value, JindanTribulationRules.TribulationActionId, StringComparison.Ordinal)))
                            return new PlayerCommandResult(false, "IN_TRIBULATION", "天劫正在进行中，请待本轮天劫结束后再凝丹。", before);
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        string? condensedPathId = null;
                        var condensedGrade = 0;
                        var firstNine = false;
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            var res = aggregate.CondenseJindan(pathId);
                            condensedPathId = res.PathId;
                            condensedGrade = res.Grade;
                            firstNine = res.IsFirstNineGrade;
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });
                        if (condensedPathId is not null && condensedGrade >= 1)
                        {
                            var title = JindanRules.FormatTitle(condensedPathId, condensedGrade);
                            customNotice = $"突破凝丹成功！已证得「{title}」！";
                            if (firstNine)
                                pendingWorldAnnouncement = $"天降祥瑞！{before.DisplayName} 渡过九重天劫，证得「{title}」！";
                        }
                        break;
                    }
                    case "progression.jindan.select":
                    {
                        var pathId = payload.ValueKind == JsonValueKind.Object
                            && payload.TryGetProperty("pathId", out var pathEl) && pathEl.ValueKind == JsonValueKind.String
                            ? pathEl.GetString()?.Trim() : null;
                        if (!JindanRules.IsKnownPath(pathId))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "金丹道途标识无效。", before);
                        await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false);
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            aggregate.SelectJindanPath(pathId!);
                            PlayerAttributeResolver.Apply(aggregate, gameData);
                        });
                        break;
                    }
                    case "progression.jindan.tribulation":
                    {
                        var pathId = payload.ValueKind == JsonValueKind.Object
                            && payload.TryGetProperty("pathId", out var pathEl) && pathEl.ValueKind == JsonValueKind.String
                            ? pathEl.GetString()?.Trim() : null;
                        if (!JindanRules.IsKnownPath(pathId))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "金丹道途标识无效。", before);
                        if (IsActionParticipationActive(before.State))
                            return new PlayerCommandResult(false, "IN_PARTY_EXPEDITION", "组队讨伐进行中，不可引动金丹天劫。", before);
                        if (socialRepository is not null
                            && await socialRepository.GetPartyIdAsync(playerId, cancellationToken).ConfigureAwait(false) is not null)
                            return new PlayerCommandResult(false, "IN_PARTY", "组队状态下不可引动金丹天劫，请先离队。", before);
                        if (before.State.Duel.ActiveDuelId is not null
                            || before.State.Actions.Any(a => a.Expedition is { Phase: CombatExpeditionPhase.Duel or CombatExpeditionPhase.DuelPending }))
                            return new PlayerCommandResult(false, "IN_DUEL", "斗法进行中，不可引动金丹天劫。", before);
                        if (before.State.Actions.Any(a => string.Equals(a.Intent.ActionId.Value, JindanTribulationRules.TribulationActionId, StringComparison.Ordinal)))
                            return new PlayerCommandResult(false, "IN_TRIBULATION", "天劫正在进行中，不可重复引动。", before);
                        var tribProg = before.State.Progression;
                        var tribExpCap = GenjiRules.ResolveEffectiveExpCap(
                            tribProg.RealmLevel,
                            tribProg.HeavenGateConfirmed ?? LinggenValues.Empty,
                            tribProg.HeavenGateEntered,
                            gameData.RealmProgression);
                        if (!JindanRules.CanInitiateTribulation(tribProg.RealmLevel, tribProg.JindanHasStarted, tribProg.Experience, tribExpCap))
                            return new PlayerCommandResult(false, "CONFLICT", JindanRules.TribulationRequirement, before);
                        var existingGrade = tribProg.JindanPathGrades is not null
                            && tribProg.JindanPathGrades.TryGetValue(pathId!, out var g) ? g : 0;
                        var existingPending = tribProg.JindanPendingWaves is not null
                            && tribProg.JindanPendingWaves.TryGetValue(pathId!, out var pw) ? pw : 0;
                        if (Math.Max(existingGrade, existingPending) >= JindanRules.MaxGrade)
                            return new PlayerCommandResult(false, "CONFLICT", "该金丹道途已渡过九重圆满，无需再次渡劫。", before);
                        if (!gameData.Actions.Contains(new ActionId(JindanTribulationRules.TribulationActionId)))
                            return new PlayerCommandResult(false, "NOT_FOUND", "天劫行动配表缺失。", before);
                        var tribNow = _simulationClock.UtcNow;
                        if (tribNow > before.State.LastSimulatedAt)
                            await ecs.RunPlayerOnceAsync(playerId, tribNow, cancellationToken).ConfigureAwait(false);
                        touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                        {
                            forfeit = tryForfeit(tribNow);
                            if (!aggregate.Progression.Jindan.HasAnyGrade
                                && !string.Equals(aggregate.Progression.Jindan.SelectedPathId, pathId, StringComparison.Ordinal))
                            {
                                aggregate.Progression.Jindan.SelectPendingPath(pathId!);
                                aggregate.Touch(PlayerSectionKind.Progression);
                            }
                            if (aggregate.Settings.QueuePaused)
                            {
                                aggregate.Settings.QueuePaused = false;
                                aggregate.Touch(PlayerSectionKind.Settings);
                            }
                            var enqueuedAt = aggregate.LastSimulatedAt > tribNow ? aggregate.LastSimulatedAt : tribNow;
                            // 置顶插入队列首位立即执行，完整保留原有队列其余行动并在天劫结束后自动接续。
                            aggregate.EnqueuePriority(
                                new ActionIntent(new ActionId(JindanTribulationRules.TribulationActionId), RepeatCount: 1, TargetItemId: pathId),
                                enqueuedAt,
                                gameData.Actions);
                        }, destroyEncounters: true).ConfigureAwait(false);
                        break;
                    }
                    case var zongmenCommand when zongmenCommand.StartsWith("zongmen.", StringComparison.Ordinal):
                    {
                        if (zongmen is null) return new PlayerCommandResult(false, "ZONGMEN_UNAVAILABLE", "宗门暂不可用。", before);
                        var zongmenNow = _simulationClock.UtcNow;
                        string? disbandingNodeId = null;
                        if (command == "zongmen.disband" && nodeBuildings is not null)
                        {
                            if (payload.TryGetProperty("zongmenId", out var zidEl) && zidEl.ValueKind == JsonValueKind.String
                                && Guid.TryParse(zidEl.GetString(), out var parsedZid) && parsedZid != Guid.Empty)
                                disbandingNodeId = ZongmenRules.ResidenceNodeId(parsedZid);
                            else if (await zongmen.FindForPlayerAsync(playerId, cancellationToken) is { } ownBeforeDisband)
                                disbandingNodeId = ownBeforeDisband.NodeId;
                        }
                        var zongmenReceipt = CreateReceipt(playerId, requestId, command, payloadHash, before.StateVersion);
                        async ValueTask<EconomyTransactionResult> ApplyZongmen(CancellationToken ct) => await zongmen.ExecuteAsync(
                            playerId, requestId, command, payload, before.State.World.NodeId,
                            before.State.World.EdgeId is not null, zongmenReceipt, ct, RuntimeOwnerFence, zongmenNow);
                        EconomyTransactionResult committed;
                        try { committed = await ApplyZongmen(cancellationToken); }
                        catch (EconomyCommitOutcomeUnknownException unknown)
                        {
                            FenceUnknownCommit(playerId, unknown, ct => HasCommittedReceiptAsync(zongmenReceipt, ct));
                            throw;
                        }
                        receiptAlreadyCommitted = true;
                        await SyncWalletAfterCommitAsync(playerId, committed, _shutdownCts.Token);
                        if (command == "zongmen.disband" && disbandingNodeId is not null)
                        {
                            if (nodeBuildings is not null)
                                await nodeBuildings.RemoveNodeAsync(disbandingNodeId, _shutdownCts.Token);
                            if (lingtian is not null)
                                await lingtian.RemoveNodeAsync(disbandingNodeId, _shutdownCts.Token);
                        }
                        if (command == "zongmen.create" && nodeBuildings is not null && await zongmen.FindForPlayerAsync(playerId, _shutdownCts.Token) is { } created)
                            await nodeBuildings.RefreshBuildingAsync(created.NodeId, ZongmenRules.HallBuildingId, _shutdownCts.Token);
                        var zongmenReconcileNow = _simulationClock.UtcNow;
                        await ReconcileZongmenResidenceAsync(playerId, zongmenReconcileNow, notifications, _shutdownCts.Token);
                        if (nodeBuildings is not null)
                            await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, zongmenReconcileNow, _shutdownCts.Token);
                        customNotice = command == "zongmen.set_lingtian_permission" ? "已更新成员灵田权限。" : "宗门操作成功。";
                        break;
                    }
                    case var dongfuCommand when dongfuCommand.StartsWith("dongfu.", StringComparison.Ordinal):
                    {
                        if (dongfu is null) return new PlayerCommandResult(false, "DONGFU_UNAVAILABLE", "洞府暂不可用。", before);
                        var dongfuNow = _simulationClock.UtcNow;
                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        var dongfuReceipt = CreateReceipt(playerId, requestId, command, payloadHash, before.StateVersion);
                        EconomyTransactionResult committedDongfu;
                        try
                        {
                            committedDongfu = await dongfu.ExecuteAsync(
                                playerId, requestId, command, payload, before.State.World.EffectiveWorldNodeId,
                                before.State.World.EdgeId is not null, before.State.DisplayName,
                                dongfuReceipt, cancellationToken, RuntimeOwnerFence, dongfuNow).ConfigureAwait(false);
                        }
                        catch (EconomyCommitOutcomeUnknownException unknown)
                        {
                            FenceUnknownCommit(playerId, unknown, ct => HasCommittedReceiptAsync(dongfuReceipt, ct));
                            throw;
                        }
                        receiptAlreadyCommitted = true;
                        await SyncWalletAfterCommitAsync(playerId, committedDongfu, _shutdownCts.Token).ConfigureAwait(false);
                        var dongfuReconcileNow = _simulationClock.UtcNow;
                        await ReconcileDongfuResidenceAsync(playerId, dongfuReconcileNow, _shutdownCts.Token).ConfigureAwait(false);
                        if (nodeBuildings is not null)
                            await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, dongfuReconcileNow, _shutdownCts.Token).ConfigureAwait(false);
                        customNotice = command switch
                        {
                            "dongfu.create" => "洞府已开辟。",
                            "dongfu.relocate" => "洞府已搬迁。",
                            "dongfu.rename" => "洞府名称已更新。",
                            _ => "洞府操作成功。"
                        };
                        break;
                    }
                    case var lingtianCommand when lingtianCommand.StartsWith("lingtian.", StringComparison.Ordinal):
                    {
                        if (lingtian is null || nodeBuildings is null)
                            return new PlayerCommandResult(false, "LINGTIAN_UNAVAILABLE", "灵田服务未装配。", before);
                        if (before.State.World.EdgeId is not null)
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "旅途中无法操作灵田。", before);
                        var physicalNodeId = before.State.World.NodeId;
                        var isDongfuNode = DongfuRules.TryResidenceId(physicalNodeId, out var dongfuOwnerId);
                        var isZongmenNode = ZongmenRules.TryResidenceId(physicalNodeId, out var zongmenId);
                        if (!isDongfuNode && !isZongmenNode)
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "请先进入宗门驻地或个人洞府再操作灵田。", before);
                        if (isDongfuNode && dongfuOwnerId != playerId)
                            return new PlayerCommandResult(false, "FORBIDDEN", "无权操作他人洞府灵田。", before);
                        if (isZongmenNode)
                        {
                            var ownZ = zongmen is null ? null : await zongmen.FindForPlayerAsync(playerId, cancellationToken).ConfigureAwait(false);
                            if (ownZ is null || ownZ.Disbanded || ownZ.NodeId != physicalNodeId)
                                return new PlayerCommandResult(false, "FORBIDDEN", "你不是该宗门成员。", before);
                            if (command is "lingtian.plant" or "lingtian.uproot"
                                && !await zongmen!.CanManageLingtianAsync(playerId, zongmenId, cancellationToken).ConfigureAwait(false))
                                return new PlayerCommandResult(false, "FORBIDDEN", "你没有宗门灵田管理权限（需宗主单独授权）。", before);
                        }
                        var slotIndex = payload.TryGetProperty("slotIndex", out var slotEl) && slotEl.ValueKind == JsonValueKind.Number && slotEl.TryGetInt32(out var parsedSlot)
                            ? parsedSlot : -1;
                        if (slotIndex < 0)
                            return new PlayerCommandResult(false, "INVALID_SLOT", "灵田槽位索引无效。", before);
                        var ltNow = _simulationClock.UtcNow;
                        var ltBuildingLevel = await nodeBuildings.EffectiveBuildingLevelAsync(physicalNodeId, LingtianRules.BuildingId, ltNow, cancellationToken).ConfigureAwait(false);
                        if (ltBuildingLevel <= 0)
                            return new PlayerCommandResult(false, "LINGTIAN_NOT_BUILT", "此地尚未建成灵田建筑。", before);

                        if (command == "lingtian.uproot")
                        {
                            var uprootRes = await lingtian.UprootAsync(physicalNodeId, slotIndex, cancellationToken).ConfigureAwait(false);
                            if (!uprootRes.Success)
                                return new PlayerCommandResult(false, uprootRes.ErrorCode ?? "UPROOT_FAILED", uprootRes.Message ?? "铲除灵田失败。", before);
                            await RefreshNodeBuildingsAsync(playerId, before.State.World, ltNow, cancellationToken).ConfigureAwait(false);
                            TrackDirty(playerId);
                            customNotice = "灵田槽位已铲除。";
                            break;
                        }

                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        var ltContext = new LingtianContributionTransaction(
                            playerId, requestId, $"lingtian:{command}:{playerId:D}:{requestId:D}", command, ltNow,
                            Receipts: [CreateReceipt(playerId, requestId, command, payloadHash, before.StateVersion)])
                            { RequiredRuntimeOwner = RuntimeOwnerFence };
                        LingtianMutationResult ltRes;
                        try
                        {
                            if (command == "lingtian.plant")
                            {
                                var itemId = payload.TryGetProperty("itemId", out var itemEl) && itemEl.ValueKind == JsonValueKind.String
                                    ? itemEl.GetString()?.Trim() ?? string.Empty : string.Empty;
                                ltRes = await lingtian.PlantAsync(physicalNodeId, slotIndex, itemId, ltBuildingLevel, ltContext, cancellationToken).ConfigureAwait(false);
                            }
                            else if (command == "lingtian.contribute")
                            {
                                var amount = payload.TryGetProperty("amount", out var amtEl) && amtEl.ValueKind == JsonValueKind.Number && amtEl.TryGetDouble(out var parsedAmt)
                                    ? parsedAmt : 0;
                                ltRes = await lingtian.ContributeUpgradeAsync(physicalNodeId, slotIndex, amount, ltBuildingLevel, ltContext, cancellationToken).ConfigureAwait(false);
                            }
                            else
                            {
                                return new PlayerCommandResult(false, "INVALID_COMMAND", "未知的灵田操作。", before);
                            }
                        }
                        catch (EconomyCommitOutcomeUnknownException unknown)
                        {
                            FenceUnknownCommit(playerId, unknown, ct => HasCommittedReceiptAsync(ltContext.Receipts![0], ct));
                            throw;
                        }
                        if (!ltRes.Success)
                            return new PlayerCommandResult(false, ltRes.ErrorCode ?? "LINGTIAN_FAILED", ltRes.Message ?? "灵田操作失败。", before);
                        receiptAlreadyCommitted = ltRes.Economy is { Applied: true };
                        if (ltRes.Economy is { } committedLt)
                            await SyncWalletAfterCommitAsync(playerId, committedLt, _shutdownCts.Token).ConfigureAwait(false);
                        else
                            await ReloadWalletAsync(playerId, _shutdownCts.Token).ConfigureAwait(false);
                        await RefreshNodeBuildingsAsync(playerId, before.State.World, _simulationClock.UtcNow, _shutdownCts.Token).ConfigureAwait(false);
                        TrackDirty(playerId);
                        customNotice = command == "lingtian.plant"
                            ? "灵田已开垦并满额就绪。"
                            : ltRes.LeveledUp ? "灵田升级成功，容量已提升！" : "灵田升级材料已投入。";
                        break;
                    }
                    case "world.travel":
                    {
                        var targetNodeId = payload.TryGetProperty("targetNodeId", out var targetNode) ? targetNode.GetString() : null;
                        if (string.IsNullOrWhiteSpace(targetNodeId))
                            return new PlayerCommandResult(false, "INVALID_TARGET", "目标世界节点无效。", before);
                        targetNodeId = targetNodeId.Trim();
                        var travelPreset = payload.TryGetProperty("presetId", out var presetElement) && presetElement.ValueKind != JsonValueKind.Null
                            ? presetElement.GetGuid() : (Guid?)null;
                        var travelNow = _simulationClock.UtcNow;
                        if (ZongmenRules.TryResidenceId(targetNodeId, out _))
                        {
                            await EnterZongmenResidenceAsync(playerId, targetNodeId, travelNow, cancellationToken);
                            await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, travelNow, cancellationToken);
                            break;
                        }
                        if (DongfuRules.TryResidenceId(targetNodeId, out _))
                        {
                            await EnterDongfuResidenceAsync(playerId, targetNodeId, travelNow, cancellationToken);
                            await RefreshNodeBuildingsAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)).State.World, travelNow, cancellationToken);
                            break;
                        }
                        var worldGraph = gameData.WorldGraph;
                        if (!worldGraph.TryGetNode(targetNodeId, out var targetNodeObj))
                            return new PlayerCommandResult(false, "NODE_NOT_FOUND", $"目标世界节点不存在：{targetNodeId}。", before);
                        // 从宗门或洞府退回同一挂靠大地图锚点：有效大地图锚点与三域建筑效果完全不变，0 秒无打断切回（保留组队/战斗/斗法）。
                        if (DongfuRules.IsResidenceNodeId(before.State.World.NodeId)
                            && before.State.World.EdgeId is null
                            && string.Equals(before.State.World.EffectiveWorldNodeId, targetNodeId, StringComparison.Ordinal))
                        {
                            await ExitAnyResidenceAsync(playerId, travelNow, cancellationToken).ConfigureAwait(false);
                            customNotice = string.Empty;
                            break;
                        }
                        var currentForTravelCheck = before;
                        var advancedBeforeTravelCheck = false;
                        if (!IsActionParticipationActive(before.State)
                            && before.State.Actions.Count > 0
                            && travelNow > before.State.LastSimulatedAt)
                        {
                            await ecs.RunPlayerOnceAsync(playerId, travelNow, cancellationToken).ConfigureAwait(false);
                            currentForTravelCheck = ToSnapshot(ecs.ExportSnapshot(playerId));
                            advancedBeforeTravelCheck = true;
                        }
                        if (targetNodeObj.Hidden && targetNodeObj.RequiredConsciousness > 0)
                        {
                            // 隐藏节点神识门槛按含根基加成的有效神识判定（总纲 §8.3.1，与内视面板所见即所得）。
                            var levels = currentForTravelCheck.State.Loadout.CoreAttributes.Levels(gameData.RealmProgression)
                                .WithGenjiBonus(currentForTravelCheck.State.Progression.GenjiPoints);
                            var alreadyStandingOnHiddenTarget = currentForTravelCheck.State.World.EdgeId is null
                                && string.Equals(currentForTravelCheck.State.World.EffectiveWorldNodeId, targetNodeId, StringComparison.Ordinal);
                            if (levels.Consciousness <= targetNodeObj.RequiredConsciousness && !alreadyStandingOnHiddenTarget)
                            {
                                if (advancedBeforeTravelCheck)
                                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "CONSCIOUSNESS_TOO_LOW",
                                    $"神识不足，无法感应并前往该地点（需神识大于 {targetNodeObj.RequiredConsciousness:0} 点）。", before);
                            }
                        }
                        if ((!string.Equals(currentForTravelCheck.State.World.EffectiveWorldNodeId, targetNodeId, StringComparison.Ordinal)
                                || currentForTravelCheck.State.World.EdgeId is not null)
                            && currentForTravelCheck.State.Actions.FirstOrDefault()?.Participation is { } travelParticipation)
                        {
                            await (participationRuntime ?? throw new InvalidOperationException("未装配行动参与权威宿主。"))
                                .EndAsync(travelParticipation.SessionId, travelNow, "member-node-changed", cancellationToken, notifySessionEnded: true).ConfigureAwait(false);
                            await ReconcileParticipationOwnedAsync(playerId, travelNow, notifications, cancellationToken,
                                advanceSession: false).ConfigureAwait(false);
                            before = ToSnapshot(ecs.ExportSnapshot(playerId));
                            dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                            wallet = WalletOf(playerId);
                        }
                        // 使用统一的 travelNow 退出驻地并保持 before/dirtySectionsBefore 为最近已提交锚点；
                        // 若驻地内已推进至 travelNow，下方不再二次调用 RunPlayerOnceAsync 覆盖模拟结果。
                        await ExitAnyResidenceAsync(playerId, travelNow, cancellationToken);
                        var currentAfterExit = ToSnapshot(ecs.ExportSnapshot(playerId));
                        if (travelNow > currentAfterExit.State.LastSimulatedAt)
                        {
                            await ecs.RunPlayerOnceAsync(playerId, travelNow, cancellationToken).ConfigureAwait(false);
                            currentAfterExit = ToSnapshot(ecs.ExportSnapshot(playerId));
                        }
                        var alreadyAtTargetNode = string.Equals(currentAfterExit.State.World.NodeId, targetNodeId, StringComparison.Ordinal)
                            && string.IsNullOrWhiteSpace(currentAfterExit.State.World.EdgeId);
                        touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                        {
                            static void RemoveStaleTravel(PlayerAggregate aggregate)
                            {
                                for (var i = 0; i < aggregate.Actions.Count; i++)
                                    if (aggregate.Actions[i].Intent.ActionId.Value == "world.travel")
                                    {
                                        aggregate.RemoveAction(aggregate.Actions[i].Id);
                                        break;
                                    }
                            }
                            if (string.Equals(aggregate.World.NodeId, targetNodeId, StringComparison.Ordinal)
                                && string.IsNullOrWhiteSpace(aggregate.World.EdgeId))
                            {
                                RemoveStaleTravel(aggregate);
                                return;
                            }
                            var travelSpeed = WorldTravelRules.SpeedMultiplier(aggregate, gameData);
                            var plan = worldGraph.PlanFromPosition(aggregate.World.EdgeId,
                                aggregate.World.EdgeProgress, aggregate.World.NodeId, targetNodeId, travelSpeed);
                            if (plan.Segments.Count == 0 && plan.TotalTravelSeconds <= 0)
                            {
                                RemoveStaleTravel(aggregate);
                                if (worldGraph.TryGetNode(targetNodeId, out var targetNodeObject))
                                    aggregate.TravelTo(targetNodeId, targetNodeObject.X, targetNodeObject.Y);
                                return;
                            }
                            var travelState = new TravelActionState(targetNodeId, plan.TotalTravelSeconds,
                                plan.EdgeIds, plan.Segments);
                            forfeit = tryForfeit(travelNow);
                            var enqueuedAt = aggregate.LastSimulatedAt > travelNow ? aggregate.LastSimulatedAt : travelNow;
                            aggregate.EnqueuePriority(new ActionIntent(new ActionId("world.travel"), 1, targetNodeId,
                                    LoadoutPreset: PlayerLoadoutPresets.Find(aggregate.Loadout, travelPreset)),
                                enqueuedAt, gameData.Actions, travelState);
                        }, destroyEncounters: !alreadyAtTargetNode).ConfigureAwait(false);
                        break;
                    }
                    case "building.build":
                    {
                        var buildingId = payload.TryGetProperty("buildingId", out var buildingElement) && buildingElement.ValueKind == JsonValueKind.String
                            ? buildingElement.GetString() : null;
                        if (string.IsNullOrWhiteSpace(buildingId) || !gameData.Buildings.TryGetValue(buildingId, out var buildingDefinition))
                            return new PlayerCommandResult(false, "BUILDING_NOT_FOUND", "建筑定义不存在。", before);
                        if (before.State.World.EdgeId is not null)
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "旅途中无法建造建筑。", before);
                        if (DongfuRules.TryResidenceId(before.State.World.NodeId, out var buildDongfuOwner) && buildDongfuOwner != playerId)
                            return new PlayerCommandResult(false, "FORBIDDEN", "无权在他人洞府内建造建筑。", before);
                        if (!DongfuRules.IsResidenceNodeId(before.State.World.NodeId))
                        {
                            if (buildingDefinition.AvailableNodeIds is { Count: > 0 }
                                && !buildingDefinition.AvailableNodeIds.Contains(before.State.World.NodeId))
                                return new PlayerCommandResult(false, "WRONG_LOCATION", "此地无法建造该建筑。", before);
                            if (TryFindMapNodeElement(gameData, before.State.World.NodeId, out var mapNodeElement))
                            {
                                var buildableIds = NodeBuildingRules.ResolveBuildableIds(mapNodeElement, gameData.Buildings);
                                if (buildableIds is null || !buildableIds.Contains(buildingId))
                                    return new PlayerCommandResult(false, "WRONG_LOCATION", "此地无法建造该建筑。", before);
                            }
                            else if (gameData.Maps.Count > 0)
                            {
                                return new PlayerCommandResult(false, "WRONG_LOCATION", "此地无法建造该建筑。", before);
                            }
                        }
                        if (before.State.Progression.RealmLevel < buildingDefinition.RequiredRealmLevel)
                            return new PlayerCommandResult(false, "BUILDING_LOCKED", "境界不足，尚未解锁该建筑。", before);
                        if (buildingId == ZongmenRules.HallBuildingId && !ZongmenRules.TryResidenceId(before.State.World.NodeId, out _))
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "宗门大殿只能建于宗门驻地。", before);
                        if (buildingId == LingtianRules.BuildingId && !DongfuRules.IsResidenceNodeId(before.State.World.NodeId))
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "灵田只能建于宗门驻地或个人洞府。", before);
                        if (nodeBuildings is null)
                            return new PlayerCommandResult(false, "BUILDING_UNAVAILABLE", "建筑服务未装配。", before);
                        var buildNow = _simulationClock.UtcNow;
                        var buildResult = await nodeBuildings.StartConstructionAsync(before.State.World.NodeId, buildingDefinition, buildNow, cancellationToken).ConfigureAwait(false);
                        if (!buildResult.Success)
                            return new PlayerCommandResult(false, buildResult.ErrorCode ?? "BUILD_FAILED", buildResult.Message ?? "建造发起失败。", before);
                        await RefreshNodeBuildingsAsync(playerId, before.State.World, buildNow, cancellationToken).ConfigureAwait(false);
                        TrackDirty(playerId);
                        break;
                    }
                    case "building.upgrade":
                    {
                        if (nodeBuildings is null)
                            return new PlayerCommandResult(false, "BUILDING_UNAVAILABLE", "建筑服务未装配。", before);
                        var buildingId = payload.TryGetProperty("buildingId", out var upgradeElement) && upgradeElement.ValueKind == JsonValueKind.String
                            ? upgradeElement.GetString() : null;
                        if (string.IsNullOrWhiteSpace(buildingId) || !gameData.Buildings.ContainsKey(buildingId))
                            return new PlayerCommandResult(false, "BUILDING_NOT_FOUND", "建筑定义不存在。", before);
                        if (before.State.World.EdgeId is not null)
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "旅途中无法升级建筑。", before);
                        if (DongfuRules.TryResidenceId(before.State.World.NodeId, out var upgradeDongfuOwner) && upgradeDongfuOwner != playerId)
                            return new PlayerCommandResult(false, "FORBIDDEN", "无权升级他人洞府建筑。", before);
                        var upgradeNow = _simulationClock.UtcNow;
                        var upgradeResult = await nodeBuildings.StartUpgradeAsync(before.State.World.NodeId, buildingId, upgradeNow, cancellationToken).ConfigureAwait(false);
                        if (!upgradeResult.Success)
                            return new PlayerCommandResult(false, upgradeResult.ErrorCode ?? "UPGRADE_FAILED", upgradeResult.Message ?? "升级发起失败。", before);
                        await RefreshNodeBuildingsAsync(playerId, before.State.World, upgradeNow, cancellationToken).ConfigureAwait(false);
                        TrackDirty(playerId);
                        break;
                    }
                    case "building.contribute":
                    {
                        if (nodeBuildings is null)
                            return new PlayerCommandResult(false, "BUILDING_UNAVAILABLE", "建筑服务未装配。", before);
                        var buildingId = payload.TryGetProperty("buildingId", out var contributeElement) && contributeElement.ValueKind == JsonValueKind.String
                            ? contributeElement.GetString() : null;
                        if (string.IsNullOrWhiteSpace(buildingId) || !gameData.Buildings.ContainsKey(buildingId))
                            return new PlayerCommandResult(false, "BUILDING_NOT_FOUND", "建筑定义不存在。", before);
                        if (before.State.World.EdgeId is not null)
                            return new PlayerCommandResult(false, "WRONG_LOCATION", "旅途中无法提交建筑材料。", before);
                        if (DongfuRules.TryResidenceId(before.State.World.NodeId, out var contribDongfuOwner) && contribDongfuOwner != playerId)
                            return new PlayerCommandResult(false, "FORBIDDEN", "无权向他人洞府建筑提交材料。", before);
                        var requested = new Dictionary<string, double>(StringComparer.Ordinal);
                        if (payload.TryGetProperty("materials", out var materialsElement) && materialsElement.ValueKind == JsonValueKind.Object)
                        {
                            foreach (var entry in materialsElement.EnumerateObject())
                            {
                                if (entry.Value.ValueKind == JsonValueKind.Number && entry.Value.TryGetDouble(out var rawQuantity)
                                    && double.IsFinite(rawQuantity))
                                {
                                    var quantity = Math.Floor(rawQuantity);
                                    if (quantity > 0)
                                        requested[entry.Name] = quantity;
                                }
                            }
                        }
                        if (requested.Count == 0)
                            return new PlayerCommandResult(false, "INVALID_MATERIALS", "提交材料为空。", before);
                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        wallet = WalletOf(playerId);
                        foreach (var (matId, matQuantity) in requested)
                        {
                            if (CheckEquipmentAvailableForConsumption(before, wallet, matId, 0, string.Empty, matQuantity, "建造捐献") is { } blocked)
                                return blocked;
                        }
                        var contributeContext = new NodeBuildingContributionTransaction(
                            playerId, requestId, $"building-contribute:{playerId:D}:{requestId:D}", command,
                            _simulationClock.UtcNow,
                            Receipts: [CreateReceipt(playerId, requestId, command, payloadHash, before.StateVersion)])
                            { RequiredRuntimeOwner = RuntimeOwnerFence };
                        NodeBuildingMutationResult contributeResult;
                        try
                        {
                            contributeResult = await nodeBuildings.ContributeAsync(
                                before.State.World.NodeId, buildingId, requested, contributeContext, cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyCommitOutcomeUnknownException unknown)
                        {
                            FenceUnknownCommit(playerId, unknown, ct => HasCommittedReceiptAsync(contributeContext.Receipts![0], ct));
                            throw;
                        }
                        var contributeCommit = contributeResult.Economy;
                        if (!contributeResult.Success)
                            return new PlayerCommandResult(false, contributeResult.ErrorCode ?? "CONTRIBUTE_FAILED", contributeResult.Message ?? "材料提交失败。", before);
                        receiptAlreadyCommitted = contributeCommit is { Applied: true };
                        if (contributeCommit is { } committedContribute)
                            await SyncWalletAfterCommitAsync(playerId, committedContribute, _shutdownCts.Token).ConfigureAwait(false);
                        else
                            await ReloadWalletAsync(playerId, _shutdownCts.Token).ConfigureAwait(false);
                        await RefreshNodeBuildingsAsync(playerId, before.State.World, _simulationClock.UtcNow, _shutdownCts.Token).ConfigureAwait(false);
                        TrackDirty(playerId);
                        break;
                    }
                    case "market.place":
                    {
                        if (marketRuntime is null)
                            return new PlayerCommandResult(false, "MARKET_UNAVAILABLE", "市场运行时未装配。", before);
                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        wallet = WalletOf(playerId);
                        if (!TryReadGuid(payload, "orderId", out var orderId))
                            return new PlayerCommandResult(false, "INVALID_ORDER", "订单标识无效。", before);
                        var assetId = payload.TryGetProperty("itemId", out var itemElement) ? itemElement.GetString() : null;
                        var sideText = payload.TryGetProperty("side", out var sideElement) ? sideElement.GetString() : null;
                        var variant = payload.TryGetProperty("variant", out var variantElement) && variantElement.ValueKind != JsonValueKind.Null ? variantElement.GetString() ?? string.Empty : string.Empty;
                        var price = payload.TryGetProperty("price", out var priceElement) && priceElement.TryGetDouble(out var parsedPrice) ? parsedPrice : double.NaN;
                        var quantity = payload.TryGetProperty("quantity", out var quantityElement) && quantityElement.TryGetDouble(out var parsedQuantity) ? parsedQuantity : double.NaN;
                        if (string.IsNullOrWhiteSpace(assetId) || !Enum.TryParse<MarketSide>(sideText, true, out var side)
                            || !double.IsFinite(price) || price <= 0 || price != Math.Floor(price)
                            || !double.IsFinite(quantity) || quantity <= 0 || quantity != Math.Floor(quantity))
                            return new PlayerCommandResult(false, "INVALID_ORDER", "订单品种、方向、价格或数量无效。", before);
                        // 强化变体校验："+N" 独立盘口仅限装备或法宝且等级不超上限；
                        // "+0"/空白归一为基础簿，"+03" 等非规范写法归一为 "+N"，避免同一簿被异形键拆串。
                        if (EnhancementRules.ParseLevel(variant) is not { } variantLevel
                            || variantLevel > EnhancementRules.MaxLevel
                            || (variantLevel > 0 && !EnhancementRules.CanEnhance(gameData, assetId)))
                            return new PlayerCommandResult(false, "INVALID_VARIANT", "订单变体无效。", before);
                        // 品种必须真实存在于配表（物品或装备）：幻影品种会在撮合器催生永不回收的幽灵盘口簿。
                        if (!gameData.Items.ContainsKey(new ItemId(assetId)) && !gameData.RawEquipments.ContainsKey(assetId))
                            return new PlayerCommandResult(false, "INVALID_ORDER", "订单品种不存在。", before);
                        variant = EnhancementRules.KeyFor(new ItemId(assetId), variantLevel).Variant;
                        var minPrice = ReferencePriceRules.CalculateMinimumOrderPrice(assetId, variant, gameData);
                        if (price < minPrice)
                            return new PlayerCommandResult(false, "PRICE_BELOW_VENDOR_FLOOR", $"挂单单价不得低于系统回收底价（最低 {minPrice} 灵石）。", before);
                        // 与 item.discard/item.sell 同一防线但收窄到同级匹配：钱包按变体行冻结，
                        // 扣除同 itemId 且同强化等级的已穿戴（含工具）与强化锁定件后为可用余额，仅在可支配量不足时拦截，多余备件放行。
                        if (side == MarketSide.Sell
                            && CheckEquipmentAvailableForConsumption(before, wallet, assetId, variantLevel, variant, quantity, "挂单出售") is { } marketBlocked)
                            return marketBlocked;
                        // 本位币与不可交易物品（isTradable=false）一律不得进入坊市挂单；可流通货币（如流通功德 item.gongde）按 IsTradable 放行。
                        if (!MarketInstrumentRules.IsTradable(assetId, gameData))
                            return new PlayerCommandResult(false, "ITEM_NOT_TRADABLE", "该物品不可交易。", before);
                        try
                        {
                            await marketRuntime.PlaceAsync(new PlaceOrderRequest(new OrderId(orderId), new PlayerId(playerId),
                                new MarketInstrument(new ItemId(assetId), variant), side, price, quantity,
                                DateTimeOffset.UtcNow, new IdempotencyKey($"market:{playerId:D}:{orderId:D}")), cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_BALANCE", side == MarketSide.Buy ? "灵石余额不足。" : "出售物品可用数量不足。", before);
                        }
                        catch (Exception ex) when (ex is MarketLeaseLostException or InvalidOperationException)
                        {
                            return new PlayerCommandResult(false, "MARKET_UNAVAILABLE", "坊市当前繁忙或暂不可用，请稍后重试。", before);
                        }
                        await ReloadWalletAfterMarketCommitAsync(playerId).ConfigureAwait(false);
                        break;
                    }
                    case "market.cancel":
                    {
                        if (marketRuntime is null)
                            return new PlayerCommandResult(false, "MARKET_UNAVAILABLE", "市场运行时未装配。", before);
                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        if (!TryReadGuid(payload, "orderId", out var orderId))
                            return new PlayerCommandResult(false, "INVALID_ORDER", "订单标识无效。", before);
                        if (MarketBailout is not null && await MarketBailout.IsOrderAcceptingAsync(orderId, cancellationToken).ConfigureAwait(false))
                            return new PlayerCommandResult(false, "OFFER_SETTLING", "云游散修正在交割此单，请稍候完成。", before);
                        var order = await marketRuntime.GetOrderAsync(orderId, new PlayerId(playerId), cancellationToken).ConfigureAwait(false);
                        if (order is null)
                            return new PlayerCommandResult(false, "ORDER_NOT_FOUND", "订单不存在。", before);
                        try
                        {
                            await marketRuntime.CancelAsync(new OrderId(orderId), new PlayerId(playerId), order.Instrument,
                                $"market-cancel:{playerId:D}:{orderId:D}", cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_BALANCE", "账户余额异常，无法完成撤单。", before);
                        }
                        catch (Exception ex) when (ex is MarketLeaseLostException or InvalidOperationException)
                        {
                            return new PlayerCommandResult(false, "MARKET_UNAVAILABLE", "坊市当前繁忙或暂不可用，请稍后重试。", before);
                        }
                        if (MarketBailout is not null)
                        {
                            try
                            {
                                await MarketBailout.NotifyOrderCancelledAsync(orderId, _shutdownCts.Token).ConfigureAwait(false);
                            }
                            catch (Exception ex) when (ex is not OperationCanceledException)
                            {
                                _logger.LogWarning(ex, "撤单后联动失效云游散修议价单失败 orderId={OrderId}", orderId);
                            }
                        }
                        await ReloadWalletAfterMarketCommitAsync(playerId).ConfigureAwait(false);
                        break;
                    }
                    case "market.claim":
                    {
                        if (marketRuntime is null)
                            return new PlayerCommandResult(false, "MARKET_UNAVAILABLE", "市场运行时未装配。", before);
                        if (marketRuntime.PartitionCount != 1)
                            return new PlayerCommandResult(false, "MARKET_CLAIM_UNAVAILABLE", "多市场分片尚未提供跨分片结算领取路由。", before);
                        try
                        {
                            await marketRuntime.ClaimSettlementAsync(new PlayerId(playerId), requestId, cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_BALANCE", "账户余额不足。", before);
                        }
                        catch (Exception ex) when (ex is MarketLeaseLostException or InvalidOperationException)
                        {
                            return new PlayerCommandResult(false, "MARKET_UNAVAILABLE", "坊市当前繁忙或暂不可用，请稍后重试。", before);
                        }
                        await ReloadWalletAfterMarketCommitAsync(playerId).ConfigureAwait(false);
                        break;
                    }
                    case "item.discard":
                    case "item.sell":
                    {
                        var disposeItemId = payload.TryGetProperty("itemId", out var disposeItemElement)
                            && disposeItemElement.ValueKind == JsonValueKind.String
                            ? disposeItemElement.GetString() : null;
                        var disposeQuantity = payload.TryGetProperty("quantity", out var disposeQuantityElement)
                            && disposeQuantityElement.TryGetDouble(out var parsedDisposeQuantity)
                            ? parsedDisposeQuantity : double.NaN;
                        var variant = payload.TryGetProperty("variant", out var variantElement)
                            && variantElement.ValueKind == JsonValueKind.String
                            ? variantElement.GetString() : string.Empty;
                        if (string.IsNullOrWhiteSpace(disposeItemId) || !double.IsFinite(disposeQuantity) || disposeQuantity <= 0
                            || disposeQuantity != Math.Floor(disposeQuantity))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "物品或数量无效。", before);
                        var hasItemDefinition = gameData.Items.TryGetValue(new ItemId(disposeItemId), out var disposeDefinition);
                        var isEquipment = EnhancementRules.CanEnhance(gameData, disposeItemId);
                        if (!hasItemDefinition && !isEquipment)
                            return new PlayerCommandResult(false, "ITEM_NOT_FOUND", "物品不存在。", before);

                        // 强化变体校验与归一化：装备、法宝按 "+N" 解析，其余物品不允许非空变体。
                        var variantLevel = 0;
                        if (isEquipment)
                        {
                            if (EnhancementRules.ParseLevel(variant) is not { } parsedLevel
                                || parsedLevel > EnhancementRules.MaxLevel)
                                return new PlayerCommandResult(false, "INVALID_VARIANT", "装备变体无效。", before);
                            variantLevel = parsedLevel;
                            variant = EnhancementRules.KeyFor(new ItemId(disposeItemId), variantLevel).Variant;
                        }
                        else
                        {
                            if (!string.IsNullOrEmpty(variant))
                                return new PlayerCommandResult(false, "INVALID_VARIANT", "该物品不支持变体处置。", before);
                            variant = string.Empty;
                        }

                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        wallet = WalletOf(playerId);
                        var assetKey = new AssetKey(new ItemId(disposeItemId), variant);
                        var totalHeld = wallet.Get(assetKey);

                        // 已穿戴与强化锁定件数防护：收窄至同级已占用件，放行多余未占用备件
                        if (CheckEquipmentAvailableForConsumption(before, wallet, disposeItemId, variantLevel, variant, disposeQuantity, "处置") is { } disposeBlocked)
                            return disposeBlocked;

                        if (totalHeld + 1e-9 < disposeQuantity)
                            return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "物品数量不足。", before);

                        if (command == "item.discard" && hasItemDefinition && !disposeDefinition!.IsDiscardable)
                            return new PlayerCommandResult(false, "ITEM_NOT_DISCARDABLE", "该物品不可丢弃。", before);

                        var spiritCredit = 0d;
                        if (command == "item.sell")
                        {
                            if (disposeItemId.StartsWith("currency.", StringComparison.Ordinal))
                                return new PlayerCommandResult(false, "ITEM_NOT_SELLABLE", "货币不支持系统回收。", before);

                            double unitSellPrice;
                            if (isEquipment)
                            {
                                if (EnhancementRules.ComputeEquipmentSellPrice(gameData, disposeItemId, variantLevel) is not { } equipPrice || equipPrice <= 0)
                                    return new PlayerCommandResult(false, "ITEM_NOT_SELLABLE", "该装备不支持系统回收。", before);
                                unitSellPrice = equipPrice;
                            }
                            else
                            {
                                if (!hasItemDefinition || disposeDefinition!.SellPrice <= 0)
                                    return new PlayerCommandResult(false, "ITEM_NOT_SELLABLE", "该物品不支持系统回收。", before);
                                unitSellPrice = disposeDefinition.SellPrice;
                            }
                            spiritCredit = unitSellPrice * disposeQuantity;
                        }

                        var disposeNow = DateTimeOffset.UtcNow;
                        var disposeDeltas = new List<Server.Clean.AssetDelta>
                        {
                            new(playerId, disposeItemId, variant, -disposeQuantity)
                        };
                        if (spiritCredit > 0)
                            disposeDeltas.Add(new(playerId, "currency.spirit-stone", string.Empty, spiritCredit));
                        EconomyTransactionResult disposeResult;
                        try
                        {
                            disposeResult = await CommitWithConfirmationAsync(playerId, new EconomyTransactionRequest(
                                requestId,
                                $"{command}:{playerId:D}:{requestId:D}",
                                command,
                                playerId,
                                disposeDeltas,
                                disposeNow,
                                JsonSerializer.SerializeToUtf8Bytes(new { itemId = disposeItemId, variant, quantity = disposeQuantity }),
                                Receipts: [CreateReceipt(playerId, requestId, command, payloadHash, before.StateVersion)],
                                PersistLedger: false),
                                cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_ITEM", "物品数量不足。", before);
                        }
                        if (!disposeResult.Applied)
                            return new PlayerCommandResult(false, "TRANSACTION_REJECTED", "物品处置事务未提交。", before);
                        await SyncWalletAfterCommitAsync(playerId, disposeResult, _shutdownCts.Token).ConfigureAwait(false);
                        receiptAlreadyCommitted = true;
                        break;
                    }
                    case "shop.buy":
                    {
                        var shopOfferId = payload.TryGetProperty("offerId", out var offerElement) && offerElement.ValueKind == JsonValueKind.String
                            ? offerElement.GetString() : null;
                        var buyQuantity = payload.TryGetProperty("quantity", out var quantityElement) && quantityElement.TryGetInt32(out var parsedBuyQuantity)
                            ? parsedBuyQuantity : 0;
                        if (string.IsNullOrWhiteSpace(shopOfferId) || !ShopPurchaseRules.IsQuantityValid(buyQuantity))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "商品或数量无效。", before);
                        if (!gameData.ShopOffers.TryGet(shopOfferId, out var offer))
                            return new PlayerCommandResult(false, "SHOP_OFFER_NOT_FOUND", "商品不存在或已下架。", before);
                        var shopNow = _simulationClock.UtcNow;
                        var hasMonthlyCard = monthlyCards is not null
                            && await monthlyCards.IsActiveAsync(playerId, shopNow, cancellationToken).ConfigureAwait(false);
                        var effectiveDailyLimit = offer.EffectiveDailyLimit(hasMonthlyCard);
                        var effectiveWeeklyLimit = offer.EffectiveWeeklyLimit();
                        // 限购商品一次买多件必然超配额：提前拒绝，避免走到事务内才靠守卫回滚。
                        if (effectiveDailyLimit is { } dailyLimit && buyQuantity > dailyLimit)
                            return new PlayerCommandResult(false, "SHOP_LIMIT_REACHED", "该商品今日限购已达上限。", before);
                        if (effectiveWeeklyLimit is { } weeklyLimit && buyQuantity > weeklyLimit)
                            return new PlayerCommandResult(false, "SHOP_LIMIT_REACHED", "该商品本周限购已达上限。", before);
                        var totalPrice = offer.UnitPrice * buyQuantity;
                        if (!double.IsFinite(totalPrice) || totalPrice <= 0)
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "商品价格无效。", before);

                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        wallet = WalletOf(playerId);
                        const string boundMeritItemId = "item.gongde-bound";
                        const string normalMeritItemId = "item.gongde";
                        var boundBalance = wallet.Get(new AssetKey(new ItemId(boundMeritItemId)));
                        var normalBalance = wallet.Get(new AssetKey(new ItemId(normalMeritItemId)));
                        var totalMerit = boundBalance + normalBalance;
                        if (totalMerit + 1e-9 < totalPrice)
                            return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "功德不足。", before);

                        var deductBound = Math.Min(boundBalance, totalPrice);
                        var deductNormal = totalPrice - deductBound;
                        // 扣功德（优先扣绑定功德）与发物同行落账；限购商品另带同事务配额认领，超限即整体回滚。
                        var shopDeltas = new List<Server.Clean.AssetDelta>();
                        if (deductBound > 0)
                            shopDeltas.Add(new(playerId, boundMeritItemId, string.Empty, -deductBound));
                        if (deductNormal > 0)
                            shopDeltas.Add(new(playerId, normalMeritItemId, string.Empty, -deductNormal));
                        shopDeltas.Add(new(playerId, offer.ItemId, string.Empty, buyQuantity));
                        var shopClaim = effectiveDailyLimit is { } claimLimit
                            ? new ShopPurchaseClaim(playerId, offer.Id, ShopDailyWindow.DayIndexOf(shopNow), buyQuantity, claimLimit)
                            : null;
                        var weeklyClaim = effectiveWeeklyLimit is { } weeklyClaimLimit
                            ? new ShopWeeklyPurchaseClaim(playerId, offer.Id, ShopWeeklyWindow.WeekIndexOf(shopNow), buyQuantity, weeklyClaimLimit)
                            : null;
                        EconomyTransactionResult shopResult;
                        try
                        {
                            shopResult = await CommitWithConfirmationAsync(playerId, new EconomyTransactionRequest(
                                requestId,
                                $"shop.buy:{playerId:D}:{requestId:D}",
                                command,
                                playerId,
                                shopDeltas,
                                shopNow,
                                JsonSerializer.SerializeToUtf8Bytes(new { offerId = offer.Id, itemId = offer.ItemId, unitPrice = offer.UnitPrice, quantity = buyQuantity }),
                                Receipts: [CreateReceipt(playerId, requestId, command, payloadHash, before.StateVersion)],
                                ShopPurchase: shopClaim,
                                ShopWeeklyPurchase: weeklyClaim),
                                cancellationToken).ConfigureAwait(false);
                        }
                        catch (ShopDailyLimitExceededException)
                        {
                            return new PlayerCommandResult(false, "SHOP_LIMIT_REACHED", "该商品今日限购已达上限。", before);
                        }
                        catch (ShopWeeklyLimitExceededException)
                        {
                            return new PlayerCommandResult(false, "SHOP_LIMIT_REACHED", "该商品本周限购已达上限。", before);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_RESOURCE", "功德不足。", before);
                        }
                        if (!shopResult.Applied)
                            return new PlayerCommandResult(false, "TRANSACTION_REJECTED", "购买事务未提交。", before);
                        await SyncWalletAfterCommitAsync(playerId, shopResult, _shutdownCts.Token).ConfigureAwait(false);
                        receiptAlreadyCommitted = true;
                        break;
                    }
                    case "player.rename":
                    {
                        var name = payload.TryGetProperty("displayName", out var nameElement) ? nameElement.GetString() : null;
                        var renameNow = DateTimeOffset.UtcNow;
                        PlayerAggregate.Restore(before.State).EnsureCanRename(name ?? string.Empty, renameNow);
                        if (accounts is not null
                            && !string.Equals(before.DisplayName, name?.Trim(), StringComparison.Ordinal)
                            && !await accounts.RenamePlayerAsync(playerId, name!.Trim(), cancellationToken).ConfigureAwait(false))
                            return new PlayerCommandResult(false, "NAME_TAKEN", "该道号已被占用。", before);
                        var newName = name ?? string.Empty;
                        touched = ecs.MutatePlayer(playerId, aggregate => aggregate.Rename(newName, renameNow));
                        if (presence is not null)
                            await presence.UpdateDisplayNameAsync(playerId, newName.Trim(), _shutdownCts.Token).ConfigureAwait(false);
                        break;
                    }
                    case "player.set_avatar":
                    {
                        var avatar = payload.TryGetProperty("avatar", out var avatarElement) ? avatarElement.GetString() : null;
                        if (!PlayerAggregate.TryResolveSelectableAvatar(avatar, out var normalized))
                            return new PlayerCommandResult(false, "INVALID_AVATAR", "未知的本命形象标识。", before);
                        if (!before.State.Settings.IsAvatarUnlocked(normalized))
                            return new PlayerCommandResult(false, "AVATAR_LOCKED", "该形象尚未解锁。", before);
                        touched = ecs.MutatePlayer(playerId, aggregate => aggregate.SetAvatar(normalized));
                        if (presence is not null)
                            await presence.UpdateAvatarAsync(playerId, normalized, _shutdownCts.Token).ConfigureAwait(false);
                        break;
                    }
                    case "respawn.policy":
                    {
                        // 复活时机策略是玩家自己的设置项（总纲 §7.9.4.1）：只写本人 settings 分段，
                        // 不读队伍、不限队长、任何队伍变动都不得改写它——存什么就是什么。
                        var policyText = payload.TryGetProperty("policy", out var policyElement) ? policyElement.GetString() : null;
                        if (!TryParseRespawnPolicy(policyText, out var policy))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "复活策略无效。", before);
                        Guid? targetPlayerId = null;
                        if (policy == CombatRespawnPolicy.TargetAllyAlive)
                        {
                            // 观察对象允许先于组队设定（离线设置、换队后沿用），故此处只校验是否为合法玩家标识；
                            // 目标是否真在会话名册内由战斗侧按成员序解析，不在册时退化为直接复活。
                            if (!payload.TryGetProperty("targetPlayerId", out _)
                                || !TryReadGuid(payload, "targetPlayerId", out var parsedTarget))
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "指定队友策略必须指定队友。", before);
                            if (parsedTarget == playerId)
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "不能指定自己。", before);
                            targetPlayerId = parsedTarget;
                        }
                        touched = ecs.MutatePlayer(playerId, aggregate => aggregate.SetRespawnPolicy(policy, targetPlayerId));
                        break;
                    }
                    case "player.set_privacy":
                    {
                        if (!payload.TryGetProperty("publicLoadoutVisible", out var visibleElement)
                            || visibleElement.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "隐私设置参数无效。", before);
                        var visible = visibleElement.GetBoolean();
                        var inspectPrice = 0d;
                        if (payload.TryGetProperty("loadoutInspectPrice", out var priceElement)
                            && priceElement.ValueKind != JsonValueKind.Null)
                        {
                            if (priceElement.ValueKind != JsonValueKind.Number || !priceElement.TryGetDouble(out inspectPrice))
                                return new PlayerCommandResult(false, "INVALID_PAYLOAD", "配装查阅价格无效。", before);
                        }
                        if (!double.IsFinite(inspectPrice) || inspectPrice < 0d
                            || inspectPrice > PlayerSettingsState.MaxLoadoutInspectPrice
                            || Math.Floor(inspectPrice) != inspectPrice)
                        {
                            return new PlayerCommandResult(false, "INVALID_PAYLOAD", "配装查阅价格须为 0 至 100,000 的整数灵石。", before);
                        }
                        touched = ecs.MutatePlayer(playerId, aggregate => aggregate.SetLoadoutPrivacy(visible, inspectPrice));
                        break;
                    }
                    case "player.unlock_avatar":
                    {
                        string? avatar = null;
                        if (payload.TryGetProperty("avatar", out var avatarElement) && avatarElement.ValueKind != JsonValueKind.Null)
                        {
                            if (avatarElement.ValueKind != JsonValueKind.String)
                                throw new DomainException(DomainErrorCode.InvalidArgument, "形象标识无效。");
                            avatar = avatarElement.GetString();
                        }
                        var expectFree = false;
                        if (payload.TryGetProperty("expectFree", out var expectFreeElement) && expectFreeElement.ValueKind != JsonValueKind.Null)
                        {
                            if (expectFreeElement.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                                throw new DomainException(DomainErrorCode.InvalidArgument, "免费解锁预期标记无效。");
                            expectFree = expectFreeElement.GetBoolean();
                        }
                        if (!PlayerAggregate.TryResolveSelectableAvatar(avatar, out var normalized))
                            return new PlayerCommandResult(false, "INVALID_AVATAR", "未知的本命形象标识。", before);
                        if (before.State.Settings.IsAvatarUnlocked(normalized))
                        {
                            touched = ecs.MutatePlayer(playerId, aggregate => aggregate.SetAvatar(normalized));
                            if (presence is not null)
                                await presence.UpdateAvatarAsync(playerId, normalized, cancellationToken).ConfigureAwait(false);
                            break;
                        }

                        var hasFreeUnlock = monthlyCards is not null
                            && await monthlyCards.HasFreeAvatarUnlockAsync(playerId, cancellationToken).ConfigureAwait(false);
                        if (expectFree && !hasFreeUnlock)
                            throw new DomainException(DomainErrorCode.Conflict, "免费解锁形象机会已使用，请刷新后重试。");
                        if (hasFreeUnlock)
                        {
                            touched = ecs.MutatePlayer(playerId, aggregate =>
                            {
                                aggregate.UnlockAvatar(normalized);
                                aggregate.SetAvatar(normalized);
                            });

                            var freeMutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                            var freeReceipt = CreateReceipt(playerId, requestId, command, payloadHash, freeMutated.StateVersion);
                            try
                            {
                                await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                    new EconomyTransactionRequest(
                                        requestId,
                                        $"avatar-unlock:{playerId:D}:{requestId:D}",
                                        command,
                                        playerId,
                                        [],
                                        DateTimeOffset.UtcNow,
                                        JsonSerializer.SerializeToUtf8Bytes(new { avatar = normalized, cost = 0d, freeMonthlyCardUnlock = true }),
                                        Receipts: [freeReceipt],
                                        MonthlyCardFreeAvatar: new MonthlyCardFreeAvatarClaim(playerId)),
                                    freeReceipt,
                                    cancellationToken).ConfigureAwait(false);
                            }
                            catch (MonthlyCardFreeAvatarUnavailableException)
                            {
                                RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                                return new PlayerCommandResult(false, "FREE_AVATAR_UNAVAILABLE", "免费解锁形象机会已使用，请刷新后重试。", before);
                            }
                            receiptAlreadyCommitted = true;
                            customNotice = "已使用月卡首开免费机会，本命形象已解锁并更新。";
                            MonthlyCardStateChanged?.Invoke(playerId);

                            if (presence is not null)
                                await presence.UpdateAvatarAsync(playerId, normalized, _shutdownCts.Token).ConfigureAwait(false);
                            break;
                        }

                        const double unlockCost = 5000d;
                        const string boundMeritItemId = "item.gongde-bound";
                        const string normalMeritItemId = "item.gongde";

                        before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, before, cancellationToken).ConfigureAwait(false);
                        wallet = WalletOf(playerId);
                        var boundBalance = wallet.Get(new AssetKey(new ItemId(boundMeritItemId)));
                        var normalBalance = wallet.Get(new AssetKey(new ItemId(normalMeritItemId)));
                        var totalMerit = boundBalance + normalBalance;

                        if (totalMerit + 1e-9 < unlockCost)
                            return new PlayerCommandResult(false, "INSUFFICIENT_MERIT", "功德不足，解锁形象需消耗 5000 功德。", before);

                        var deductBound = Math.Min(boundBalance, unlockCost);
                        var deductNormal = unlockCost - deductBound;

                        var deltas = new List<Server.Clean.AssetDelta>(2);
                        if (deductBound > 0)
                            deltas.Add(new(playerId, boundMeritItemId, string.Empty, -deductBound));
                        if (deductNormal > 0)
                            deltas.Add(new(playerId, normalMeritItemId, string.Empty, -deductNormal));

                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            aggregate.UnlockAvatar(normalized);
                            aggregate.SetAvatar(normalized);
                        });

                        var mutated = ToSnapshot(ecs.ExportSnapshot(playerId));
                        var unlockReceipt = CreateReceipt(playerId, requestId, command, payloadHash, mutated.StateVersion);
                        try
                        {
                            await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                                new EconomyTransactionRequest(
                                    requestId,
                                    $"avatar-unlock:{playerId:D}:{requestId:D}",
                                    command,
                                    playerId,
                                    deltas,
                                    DateTimeOffset.UtcNow,
                                    JsonSerializer.SerializeToUtf8Bytes(new { avatar = normalized, cost = unlockCost, deductBound, deductNormal }),
                                    Receipts: [unlockReceipt]),
                                unlockReceipt,
                                cancellationToken).ConfigureAwait(false);
                        }
                        catch (EconomyInsufficientBalanceException)
                        {
                            _walletReloadRequired[playerId] = 0;
                            return new PlayerCommandResult(false, "INSUFFICIENT_MERIT", "功德不足，解锁形象需消耗 5000 功德。", before);
                        }
                        receiptAlreadyCommitted = true;

                        if (presence is not null)
                            await presence.UpdateAvatarAsync(playerId, normalized, _shutdownCts.Token).ConfigureAwait(false);
                        break;
                    }
                    case "simulation.advance":
                    {
                        var now = _simulationClock.UtcNow;
                        var target = payload.TryGetProperty("targetTime", out var targetElement)
                                     && targetElement.TryGetDateTimeOffset(out var parsed) ? parsed.ToUniversalTime() : now;
                        if (!_simulationClock.IsDeterministic && target > now.AddSeconds(30)) target = now;
                        await RefreshNodeBuildingsAsync(playerId, before.State.World, target, cancellationToken).ConfigureAwait(false);
                        before = ToSnapshot(ecs.ExportSnapshot(playerId));
                        TrackDirty(playerId);
                        await ecs.RunPlayerOnceAsync(playerId, target, cancellationToken).ConfigureAwait(false);
                        break;
                    }
                    case "player.presence":
                    {
                        var value = payload.TryGetProperty("presence", out var presenceElement) && presenceElement.ValueKind == JsonValueKind.String
                            ? presenceElement.GetString() : null;
                        var state = value?.ToLowerInvariant() switch
                        {
                            "online" => PresenceState.Online,
                            "suspended" => PresenceState.Suspended,
                            "offline" => PresenceState.Offline,
                            _ => throw new DomainException(DomainErrorCode.InvalidArgument, "Presence 状态无效。")
                        };
                        ecs.SetPresence(playerId, state, _simulationClock.UtcNow);
                        break;
                    }
                    case "tutorial.skip":
                    {
                        // 跳过引导：步骤收敛到终态，剩余未领赠送/终奖在命令事务内一次性补发
                        // （奖励游标兜底——重复跳过或已领过的里程碑不再重复入账）。
                        IReadOnlyDictionary<ItemId, double> skipGrants = new Dictionary<ItemId, double>();
                        touched = ecs.MutatePlayer(playerId, aggregate =>
                        {
                            skipGrants = DaoHua.Ecs.Systems.TutorialRules.PendingSkipGrants(aggregate.Settings);
                            aggregate.SkipTutorial();
                        });
                        var skipSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                        await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore,
                            new EconomyTransactionRequest(requestId, transientKey!, command, playerId,
                                skipGrants.Select(pair => new Server.Clean.AssetDelta(playerId, pair.Key.Value, string.Empty, pair.Value)).ToArray(),
                                DateTimeOffset.UtcNow, JsonSerializer.SerializeToUtf8Bytes(new { granted = skipGrants.Count }),
                                PersistLedger: false),
                            CreateReceipt(playerId, requestId, command, payloadHash, skipSnapshot.StateVersion), cancellationToken).ConfigureAwait(false);
                        receiptAlreadyCommitted = true;
                        if (skipGrants.Count > 0) tutorialSkipLogs = [AppendTutorialSkipLog(playerId, skipGrants)];
                        break;
                    }
                    case "tutorial.restart":
                    {
                        // 重新学习引导：里程碑重置为起点，奖励游标保持不动——重走不重复发已领奖励。
                        // 若玩家当前不在出生点【云溪村】，自动规划并插队一条前往云溪村的移动行动，待抵达后开始引导。
                        var restartNow = _simulationClock.UtcNow;
                        var homeNodeId = DaoHua.Ecs.Systems.TutorialRules.VillageNodeId;
                        var initialWorldNodeId = before.State.World.NodeId;
                        var initialWorldEdgeId = before.State.World.EdgeId;
                        if ((!string.Equals(before.State.World.NodeId, homeNodeId, StringComparison.Ordinal)
                                || before.State.World.EdgeId is not null)
                            && before.State.Actions.FirstOrDefault()?.Participation is { } restartParticipation)
                        {
                            await (participationRuntime ?? throw new InvalidOperationException("未装配行动参与权威宿主。"))
                                .EndAsync(restartParticipation.SessionId, restartNow, "member-node-changed", cancellationToken, notifySessionEnded: true).ConfigureAwait(false);
                            await ReconcileParticipationOwnedAsync(playerId, restartNow, notifications, cancellationToken,
                                advanceSession: false).ConfigureAwait(false);
                            before = ToSnapshot(ecs.ExportSnapshot(playerId));
                            dirtySectionsBefore = ecs.CaptureDirtyCheckpoint(playerId);
                            wallet = WalletOf(playerId);
                        }
                        await ExitAnyResidenceAsync(playerId, restartNow, cancellationToken).ConfigureAwait(false);
                        var snapshotBeforeRestart = ToSnapshot(ecs.ExportSnapshot(playerId));
                        if (restartNow > snapshotBeforeRestart.State.LastSimulatedAt)
                            await ecs.RunPlayerOnceAsync(playerId, restartNow, cancellationToken).ConfigureAwait(false);
                        touched = await ecs.MutatePlayerWithDuelForfeitAsync(playerId, (aggregate, tryForfeit) =>
                        {
                            aggregate.RestartTutorial();
                            if (string.Equals(aggregate.World.NodeId, homeNodeId, StringComparison.Ordinal)
                                && string.IsNullOrWhiteSpace(aggregate.World.EdgeId))
                                return;

                            for (var i = aggregate.Actions.Count - 1; i >= 0; i--)
                            {
                                if (aggregate.Actions[i].Intent.ActionId.Value == "world.travel")
                                    aggregate.RemoveAction(aggregate.Actions[i].Id);
                            }
                            var worldGraph = gameData.WorldGraph;
                            var travelSpeed = WorldTravelRules.SpeedMultiplier(aggregate, gameData);
                            var plan = worldGraph.PlanFromPosition(aggregate.World.EdgeId,
                                aggregate.World.EdgeProgress, aggregate.World.NodeId, homeNodeId, travelSpeed);
                            if (plan.Segments.Count == 0 && plan.TotalTravelSeconds <= 0)
                            {
                                forfeit = tryForfeit(restartNow);
                                if (worldGraph.TryGetNode(homeNodeId, out var targetNodeObj))
                                    aggregate.TravelTo(homeNodeId, targetNodeObj.X, targetNodeObj.Y);
                                return;
                            }
                            var travelState = new TravelActionState(homeNodeId, plan.TotalTravelSeconds,
                                plan.EdgeIds, plan.Segments);
                            forfeit = tryForfeit(restartNow);
                            var enqueuedAt = aggregate.LastSimulatedAt > restartNow ? aggregate.LastSimulatedAt : restartNow;
                            aggregate.EnqueuePriority(new ActionIntent(new ActionId("world.travel"), 1, homeNodeId),
                                enqueuedAt, gameData.Actions, travelState);
                        }, destroyEncounters: true).ConfigureAwait(false);
                        var worldAfterRestart = ToSnapshot(ecs.ExportSnapshot(playerId)).State.World;
                        if (!string.Equals(initialWorldNodeId, worldAfterRestart.NodeId, StringComparison.Ordinal)
                            || !string.Equals(initialWorldEdgeId, worldAfterRestart.EdgeId, StringComparison.Ordinal))
                        {
                            await RefreshNodeBuildingsAsync(playerId, worldAfterRestart, restartNow, cancellationToken).ConfigureAwait(false);
                        }
                        break;
                    }
                    default:
                        return new PlayerCommandResult(false, "UNKNOWN_COMMAND", "未知领域命令。", before);
                }

                var after = ToSnapshot(ecs.ExportSnapshot(playerId));
                if (!receiptAlreadyCommitted
                    && (!string.Equals(after.State.World.NodeId, before.State.World.NodeId, StringComparison.Ordinal)
                        || !string.Equals(after.State.World.EdgeId, before.State.World.EdgeId, StringComparison.Ordinal)))
                {
                    if (await RefreshNodeBuildingsAsync(playerId, after.State.World, after.LastSimulatedAt, cancellationToken, notifications).ConfigureAwait(false))
                        after = ToSnapshot(ecs.ExportSnapshot(playerId));
                }
                var receipt = receiptAlreadyCommitted ? null
                    : ShouldPersistReceipt(command) ? CreateReceipt(playerId, requestId, command, payloadHash, after.StateVersion) : null;
                var outcome = await CommitSimulationAsync(playerId, before, after, receipt, dirtySectionsBefore, cancellationToken).ConfigureAwait(false);
                if (invitationGrants is { Count: > 0 })
                {
                    try
                    {
                        await ReloadWalletAsync(playerId, cancellationToken).ConfigureAwait(false);
                    }
                    catch
                    {
                        _walletReloadRequired[playerId] = 0;
                    }
                }
                after = ToSnapshot(ecs.ExportSnapshot(playerId));
                var revisionNow = ecs.AttributeRevision(playerId);
                var revisionBefore = _attributeRevisions.GetValueOrDefault(playerId, revisionNow);
                var marksTouched = TouchedSectionsSince(dirtyMarksBefore, ecs.GetDirtyMarks(playerId));
                IReadOnlySet<PlayerSectionKind> effectiveTouched;
                if (touched is null)
                {
                    effectiveTouched = marksTouched;
                }
                else
                {
                    var mergedTouched = new HashSet<PlayerSectionKind>(touched);
                    mergedTouched.UnionWith(marksTouched);
                    effectiveTouched = mergedTouched;
                }
                after = after with
                {
                    // MutatePlayer 返回聚合侧精确差集，并与前置对账以来的实体流水号差集求并，不漏报任何触及分段。
                    TouchedSections = effectiveTouched,
                    WireAttributesChanged = revisionNow != revisionBefore
                };
                _attributeRevisions[playerId] = revisionNow;
                _loaded[playerId] = after;
                recent.Remember(requestId, command, payloadHash);
                // 版本未推进的命令（market.*/item.* 钱包类）不附加快照推送：
                // 同版本推送会被客户端版本门禁丢弃，却前移会话推送基线、把回执的资产差集烧空；
                // 此类差额只能由必达的命令回执 delta 携带（客户端按同版本回执合入资产）。
                // 跳过引导的补发入账日志：与本命令推送同帧下发，不依赖下一次模拟结算。
                var mergedLogs = tutorialSkipLogs is null ? outcome.Logs
                    : outcome.Logs is null ? tutorialSkipLogs
                    : [.. outcome.Logs, .. tutorialSkipLogs];
                notifications.Add(new RuntimeNotification(playerId, mergedLogs,
                    after.StateVersion != preReconcileVersion ? after : null));
                // 邀请里程碑入账日志：排在突破战报之后；在线邀请者附钱包失效 + 日志推送，离线者下次装载读余额。
                if (invitationGrants is { Count: > 0 })
                    foreach (var grant in invitationGrants)
                    {
                        notifications.Add(new RuntimeNotification(playerId,
                            [AppendInvitationLog(playerId, Server.Clean.Social.InvitationRewards.InviteeRewardLogTemplate(grant.Milestone))]));
                        if (_loaded.ContainsKey(grant.InviterId))
                        {
                            _walletReloadRequired[grant.InviterId] = 0;
                            notifications.Add(new RuntimeNotification(grant.InviterId,
                                [AppendInvitationLog(grant.InviterId, Server.Clean.Social.InvitationRewards.InviterRewardLogTemplate(grant.Milestone, before.DisplayName))]));
                        }
                    }
                if (forfeit is { } resolvedForfeit)
                {
                    if (duelBeforeCommand is not null)
                        await TryRecordDuelCompletionAsync(playerId, before, duelBeforeCommand, forfeited: true, _simulationClock.UtcNow, _shutdownCts.Token).ConfigureAwait(false);
                    if (ecs.GetDirtySections(playerId).Length > 0 || HasPendingSimulationDeltas(playerId))
                        await FlushOwnedAsync(playerId, force: true, _shutdownCts.Token).ConfigureAwait(false);
                    // 先释放本玩家 gate 再通知对手侧拿 peerGate，彻底消除双方互弃或与 AdvanceAllAsync 并发的 AB-BA 死锁。
                    pendingPeerForfeit = resolvedForfeit;
                }
                else if (duelBeforeCommand is not null && after.State.Duel.ActiveDuelId is null)
                {
                    await TryRecordDuelCompletionAsync(playerId, before, duelBeforeCommand, forfeited: false, after.LastSimulatedAt, _shutdownCts.Token).ConfigureAwait(false);
                    if (ecs.GetDirtySections(playerId).Length > 0 || HasPendingSimulationDeltas(playerId))
                        await FlushOwnedAsync(playerId, force: true, _shutdownCts.Token).ConfigureAwait(false);
                }
                _simulationBackoffs.TryRemove(playerId, out _);
                commandResult = new PlayerCommandResult(true, "OK", customNotice ?? SuccessNotice(command), after, outcome.Simulation, outcome.Logs, customData);
            }
            catch (LoadoutPresetValidationException presetEx)
            {
                if (!receiptAlreadyCommitted)
                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                return new PlayerCommandResult(
                    false,
                    presetEx.PresetErrorCode,
                    presetEx.Message,
                    before,
                    null,
                    null,
                    presetEx.SkippedEntries is { Count: > 0 } s ? new { loadoutPresetRejected = s } : null);
            }
            catch (DomainException exception)
            {
                if (!receiptAlreadyCommitted)
                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                return new PlayerCommandResult(false, exception.Code.ToString().ToUpperInvariant(), exception.Message, before);
            }
            catch (Exception exception) when (exception is KeyNotFoundException or JsonException or FormatException)
            {
                if (!receiptAlreadyCommitted)
                    RestoreUncommittedPlayer(playerId, before, dirtySectionsBefore);
                return new PlayerCommandResult(false, "INVALID_PAYLOAD", exception.Message, before);
            }
        }
        finally
        {
            // 若前置退驻已推进版本但后续命令因校验失败/冲突早退，锁内补齐退驻快照通知并登记已发布版本滑窗。
            if (preReconcileVersionForFallback is { } preVer
                && preReconcileMarksForFallback is { } preMarks
                && _loaded.TryGetValue(playerId, out var latestLoaded)
                && latestLoaded.StateVersion != preVer
                && !notifications.Any(n => n.PlayerId == playerId && n.Snapshot?.StateVersion == latestLoaded.StateVersion))
            {
                var revisionNow = ecs.AttributeRevision(playerId);
                var revisionBefore = _attributeRevisions.GetValueOrDefault(playerId, revisionNow);
                _attributeRevisions[playerId] = revisionNow;
                var fallbackSnapshot = latestLoaded with
                {
                    TouchedSections = TouchedSectionsSince(preMarks, ecs.GetDirtyMarks(playerId)),
                    WireAttributesChanged = revisionNow != revisionBefore
                };
                _loaded[playerId] = fallbackSnapshot;
                notifications.Add(new RuntimeNotification(playerId, null, fallbackSnapshot));
            }
            gateLease.Dispose();
        }
        if (pendingPeerForfeit is { } peerForfeit)
            await RouteDuelForfeitAsync(peerForfeit, notifications, _shutdownCts.Token).ConfigureAwait(false);
        if (pendingWorldAnnouncement is { Length: > 0 } worldAnnouncement)
        {
            await AsyncEventDispatch.InvokeEachAsync(
                WorldAnnouncementEmitted, playerId, worldAnnouncement, _logger,
                $"全服传音贺道订阅者异常 playerId={playerId:D}").ConfigureAwait(false);
        }
        return commandResult;
    }

    /// <inheritdoc />
    public async ValueTask<PlayerRuntimeSnapshot> MutateOwnedAsync(Guid playerId, Action<PlayerAggregate> mutate, CancellationToken cancellationToken = default)
    {
        // 社交仲裁通道：与命令路径同构——玩家门内装载（离线成员强制装载+补算）、就地变更、
        // 标脏入刷盘轨道、刷新驻留快照，版本推进时在锁外推送。不附加战报/回执（无结算语义）。
        var notifications = new List<RuntimeNotification>();
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            var before = await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false);
            await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken, force: true).ConfigureAwait(false);
            var preReconcileVersion = before.StateVersion;
            var dirtyMarksBefore = ecs.GetDirtyMarks(playerId);
            var revisionBefore = _attributeRevisions.GetValueOrDefault(playerId, ecs.AttributeRevision(playerId));
            await ReconcileParticipationOwnedAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
            var touched = ecs.MutatePlayer(playerId, mutate);
            TrackDirty(playerId);
            var after = ToSnapshot(ecs.ExportSnapshot(playerId));
            var revisionNow = ecs.AttributeRevision(playerId);
            var marksTouched = TouchedSectionsSince(dirtyMarksBefore, ecs.GetDirtyMarks(playerId));
            var effectiveTouched = new HashSet<PlayerSectionKind>(touched);
            effectiveTouched.UnionWith(marksTouched);
            after = after with
            {
                TouchedSections = effectiveTouched,
                WireAttributesChanged = revisionNow != revisionBefore
            };
            _attributeRevisions[playerId] = revisionNow;
            _loaded[playerId] = after;
            if (after.StateVersion != preReconcileVersion)
                notifications.Add(new RuntimeNotification(playerId, null, after));
            return after;
        }
        finally
        {
            gateLease.Dispose();
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <inheritdoc />
    public ValueTask FlushAsync(Guid playerId, bool force, CancellationToken cancellationToken = default)
        => FlushLoadedAsync(playerId, force, cancellationToken);

    /// <inheritdoc />
    public async ValueTask FlushAllAsync(bool force, CancellationToken cancellationToken = default)
    {
        var failures = new ConcurrentQueue<Exception>();
        await Parallel.ForEachAsync(_loaded.Keys.ToArray(), new ParallelOptions
        { MaxDegreeOfParallelism = 8, CancellationToken = cancellationToken }, async (playerId, token) =>
        {
            try { await FlushLoadedAsync(playerId, force, token).ConfigureAwait(false); }
            catch (OperationCanceledException) when (token.IsCancellationRequested) { throw; }
            catch (Exception exception) { failures.Enqueue(exception); }
        }).ConfigureAwait(false);
        if (failures.IsEmpty) return;
        if (failures.Count == 1 && failures.TryDequeue(out var single)) ExceptionDispatchInfo.Capture(single).Throw();
        throw new AggregateException(failures);
    }

    /// <summary>
    /// 把全部已加载玩家统一推进到 target：按 ID 稳定排序一次性获取全部玩家 gate（避免与单玩家命令交叉死锁），
    /// 取得 gate 后重检加载成员，完成租约续期与失效钱包重读，仅推进本批持有 gate 且目标未过时的玩家。
    /// 会话推进与个人收件失败按所有权隔离，健康玩家继续；个人模拟提交失败仍回滚本批尚未提交状态。
    /// </summary>
    public async ValueTask AdvanceAllAsync(DateTimeOffset target, CancellationToken cancellationToken = default)
    {
        // 会话先独占推进并 durable 投递，随后成员在自己的 gate 内原子消费。
        var failures = new List<Exception>();
        var notifications = new List<RuntimeNotification>();
        if (participationRuntime is ActionParticipationRuntime teams)
            while (teams.DuelForfeits.TryDequeue(out var notice))
            {
                try { await RouteDuelForfeitAsync(notice, notifications, cancellationToken); }
                catch { teams.DuelForfeits.Enqueue(notice); throw; }
            }
        if (participationRuntime is not null)
            try { await participationRuntime.AdvanceOnlineAsync(target, cancellationToken).ConfigureAwait(false); }
            catch (Exception exception) when (exception is not OperationCanceledException)
            { failures.Add(exception); }
        var allIds = _loaded.Keys.Concat(_fencedCommits.Keys.Where(_leaseRenewedAt.ContainsKey)).Distinct().OrderBy(id => id).ToArray();
        Dictionary<Guid, PlayerRuntimeSnapshot>? before = null;
        Dictionary<Guid, PlayerDirtyCheckpoint>? dirtyBefore = null;
        Dictionary<Guid, Dictionary<AssetKey, AssetBalanceRecord>>? walletsBeforeBatch = null;
        Dictionary<Guid, Dictionary<AssetKey, double>>? pendingBeforeBatch = null;
        Dictionary<Guid, DateTimeOffset?>? pendingFromBeforeBatch = null;
        var uncommitted = allIds.Where(_loaded.ContainsKey).ToHashSet();
        var playerFailures = new List<Exception>();
        RefCountedGateMap<Guid>.MultiReleaser batchGates;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            batchGates = await _playerGates.AcquireOrderedAsync(allIds, cancellationToken: cancellationToken).ConfigureAwait(false);
        try
        {
            // 等待 gate 期间会话可能已经卸载；后续只操作实际加载与仍在围栏集合内的玩家交集。
            var ids = allIds.Where(_loaded.ContainsKey).ToArray();
            var fencedCandidates = allIds.Where(_fencedCommits.ContainsKey).ToArray();
            uncommitted.IntersectWith(ids);
            var lostSet = new HashSet<Guid>();
            var failedLease = new HashSet<Guid>();
            // 批量推进同样续租校验：在线与 fenced 持租者统一检查，租约已失（或身份停用）逐出，单人瞬态失败隔离。
            if (ownership is not null)
            {
                foreach (var playerId in allIds)
                {
                    if (!_loaded.ContainsKey(playerId) && !_leaseRenewedAt.ContainsKey(playerId)) continue;
                    try { await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false); }
                    catch (Exception ex) when (ex is PlayerOwnershipLostException or InvalidDataException) { lostSet.Add(playerId); }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        failedLease.Add(playerId);
                        RecordSimulationFailureOwned(playerId, target);
                        playerFailures.Add(ex);
                        _logger.LogError(ex, "在线玩家续租检查失败，已隔离 playerId={PlayerId}", playerId);
                    }
                }
                if (lostSet.Count > 0)
                {
                    foreach (var playerId in lostSet)
                    {
                        EvictOwnershipLostOwned(playerId);
                        uncommitted.Remove(playerId);
                    }
                    ids = ids.Where(id => !lostSet.Contains(id) && !failedLease.Contains(id)).ToArray();
                }
                else if (failedLease.Count > 0)
                {
                    ids = ids.Where(id => !failedLease.Contains(id)).ToArray();
                }
            }
            uncommitted.ExceptWith(failedLease);
            // fenced 玩家仍参加上面的续租，但不允许进入任何变更、推进或刷盘路径；
            // 主动扫一遍 _fencedCommits（含 LoadOwnedAsync 失败但仍持租的未装载玩家），
            // 确认已提交后恢复驻留觉醒或归还空闲租约。
            var fenced = new HashSet<Guid>();
            foreach (var playerId in fencedCandidates)
            {
                if (lostSet.Contains(playerId) || failedLease.Contains(playerId)) continue;
                if (await TryResolveFencedCommitAsync(playerId, notifications).ConfigureAwait(false) is not null)
                {
                    fenced.Add(playerId);
                    continue;
                }
                if (!_loaded.ContainsKey(playerId) && _leaseRenewedAt.TryRemove(playerId, out _) && ownership is not null)
                {
                    try { await ownership.ReleaseAsync(playerId, _ownerInstanceId, CancellationToken.None).ConfigureAwait(false); }
                    catch (Exception releaseEx)
                    {
                        _logger.LogWarning(releaseEx, "栅栏解除后归还空闲玩家租约失败 player={PlayerId}", playerId);
                    }
                }
            }
            if (!_deferredPlayerUnloads.IsEmpty)
            {
                foreach (var playerId in allIds)
                {
                    if (fenced.Contains(playerId) || lostSet.Contains(playerId) || failedLease.Contains(playerId)
                        || !_deferredPlayerUnloads.TryGetValue(playerId, out var disconnectedAt)) continue;
                    if (disconnectedAt is null)
                    {
                        if (!_loaded.TryGetValue(playerId, out var resident) || resident.State.Presence == PresenceState.Online
                            || _offlineDuelResidents.ContainsKey(playerId))
                        {
                            _deferredPlayerUnloads.TryRemove(playerId, out _);
                            continue;
                        }
                        // 组队可能还在等门；交接取消时仍能继续完成原来的临时卸载。
                        if (IsResidentPartyMember?.Invoke(playerId) == true) continue;
                    }
                    fenced.Add(playerId);
                    try { await RemoveLoadedOwnedAsync(playerId, flush: true, disconnectedAt, cancellationToken).ConfigureAwait(false); }
                    catch (Exception exception) when (exception is not OperationCanceledException)
                    {
                        playerFailures.Add(exception);
                        _logger.LogError(exception, "提交核实后的玩家卸载失败，将重试 playerId={PlayerId}", playerId);
                    }
                }
            }
            // 未核实和已逐出的玩家均不进入本轮推进。
            // 连续失败退避中的玩家暂跳过推进与斗法撮合，避免单名异常玩家拖死全服 50ms 空转。
            ids = ids.Where(id => !fenced.Contains(id) && _loaded.ContainsKey(id) && !IsSimulationBackedOff(id, target)).ToArray();
            uncommitted.ExceptWith(fenced);
            uncommitted.IntersectWith(ids);
            // 市场等外部来源的入账使缓存钱包失效：重读并收集余额真实变化的玩家，
            // 随后推进其版本让本轮推送把资产差量带给客户端（资产不属分段编码轴）。
            // 单玩家钱包重载/建筑投影失败按玩家隔离，不得阻断其余健康玩家本轮推进。
            var walletsSynced = new HashSet<Guid>();
            var buildingsChanged = new HashSet<Guid>();
            var failedBeforeSim = new HashSet<Guid>();
            var marksBefore = ids.ToDictionary(id => id, ecs.GetDirtyMarks);
            var preReconcileVersions = ids.ToDictionary(id => id, id => _loaded[id].StateVersion);
            foreach (var playerId in ids)
            {
                try
                {
                    if (await EnsureWalletFreshAsync(playerId, cancellationToken).ConfigureAwait(false))
                        walletsSynced.Add(playerId);
                    // 目标取样早于等待 gate；新命令已推进到更晚时刻时不能用过期时间更新建筑投影。
                    if (target > _loaded[playerId].LastSimulatedAt
                        && await RefreshNodeBuildingsAsync(playerId, _loaded[playerId].State.World, target, cancellationToken, notifications).ConfigureAwait(false))
                    {
                        buildingsChanged.Add(playerId);
                        ecs.MarkExternalStateChanged(playerId);
                    }
                    TrackDirty(playerId);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    failedBeforeSim.Add(playerId);
                    RecordSimulationFailureOwned(playerId, target);
                    playerFailures.Add(exception);
                    _logger.LogError(exception, "在线玩家推进前置准备失败，已隔离 playerId={PlayerId}", playerId);
                }
            }
            if (failedBeforeSim.Count > 0)
            {
                ids = ids.Where(id => !failedBeforeSim.Contains(id)).ToArray();
                uncommitted.ExceptWith(failedBeforeSim);
            }
            var failedMembers = new HashSet<Guid>();
            foreach (var playerId in ids)
                try { await ReconcileParticipationOwnedAsync(playerId, target, notifications, cancellationToken, advanceSession: false).ConfigureAwait(false); }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    failedMembers.Add(playerId);
                    RecordSimulationFailureOwned(playerId, target);
                    failures.Add(new InvalidOperationException($"成员会话结算失败 playerId={playerId:D}。", exception));
                }
            ids = ids.Where(id => !failedMembers.Contains(id)).ToArray();
            uncommitted.ExceptWith(failedMembers);
            before = ids.ToDictionary(id => id, id => ToSnapshot(ecs.ExportSnapshot(id)));
            walletsBeforeBatch = ids.ToDictionary(id => id, id => new Dictionary<AssetKey, AssetBalanceRecord>(_wallets[id]));
            pendingBeforeBatch = ids.ToDictionary(id => id, id =>
                _pendingSimulationDeltas.TryGetValue(id, out var map) && map.Count > 0
                    ? new Dictionary<AssetKey, double>(map)
                    : new Dictionary<AssetKey, double>());
            pendingFromBeforeBatch = ids.ToDictionary(id => id, id =>
                _pendingSimulationFromAt.TryGetValue(id, out var fromAt) ? (DateTimeOffset?)fromAt : null);
            dirtyBefore = ids.ToDictionary(id => id, ecs.CaptureDirtyCheckpoint);
            foreach (var playerId in walletsSynced.Except(failedMembers)) ecs.MarkExternalStateChanged(playerId);
            // World 可能已有本批取样后刚创建、仍在装载中的实体；全世界 Tick 会越过其玩家 gate。
            // 正在读条的活跃玩家若无外部钱包/建筑投影变更且尚未到达下一个可见事件边界，跳过半途切片，避免每秒推送与整秒截断引发前端进度条抖动。
            var ran = new HashSet<Guid>();
            var failedInSim = new HashSet<Guid>();
            foreach (var playerId in ids)
            {
                var snapshot = before[playerId];
                if (target <= snapshot.LastSimulatedAt) continue;
                var head = snapshot.State.Actions.FirstOrDefault();
                if (head is not null
                    && !snapshot.State.Settings.QueuePaused
                    && head.Status == ActionQueueStatus.Running
                    && head.Expedition?.Phase != CombatExpeditionPhase.DuelPending
                    && !walletsSynced.Contains(playerId)
                    && !buildingsChanged.Contains(playerId)
                    && ecs.NextAdvanceBoundary(playerId) is { } nextBoundary
                    && target < nextBoundary
                    // 即使下个战斗边界尚未到，挂机封顶是终末刷盘边界，必须先补齐再退驻。
                    && !IsCappedOfflineDuelResident(snapshot, target))
                    continue;
                try
                {
                    await RunPlayerInDuelBatchAsync(snapshot, target, cancellationToken).ConfigureAwait(false);
                    ran.Add(playerId);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    failedInSim.Add(playerId);
                    uncommitted.Remove(playerId);
                    playerFailures.Add(exception);
                    _logger.LogError(exception, "在线玩家单步模拟推进失败，已隔离并回滚 playerId={PlayerId}", playerId);
                    await SafeRollbackOrEvictOwnedAsync(playerId, before[playerId], dirtyBefore[playerId],
                        walletsBeforeBatch[playerId], pendingBeforeBatch[playerId], pendingFromBeforeBatch[playerId],
                        target, walletsSynced.Contains(playerId)).ConfigureAwait(false);
                }
            }
            if (failedInSim.Count > 0)
                ids = ids.Where(id => !failedInSim.Contains(id)).ToArray();
            // 斗法撮合（总纲 §7.10.1）：推进完成后的同一 gate 窗口内配对等待者，
            // 撮合前先把尚未推进的候选推进对齐到 target，再预约/冻结镜像/推演并挂载回放；
            // 异常按涉事双方隔离，绝不波及同批健康玩家。
            ids = await MatchDuelsSafeOwnedAsync(target, ids, ran, before, dirtyBefore,
                walletsBeforeBatch, pendingBeforeBatch, pendingFromBeforeBatch,
                walletsSynced, uncommitted, playerFailures, notifications, cancellationToken).ConfigureAwait(false);
            foreach (var playerId in ids)
            {
                try
                {
                    // 无变化快判（与旧口径「版本+时钟相等」相比只会更保守）：变更仅可能来自三个通道——
                    // ① 本轮推进（唯一推进模拟时钟的路径）；② 脏标记差集（MutatePlayer 全部变更的持久化通道，
                    // 覆盖斗法撮合等门禁内变更）；③ 外部状态源（钱包重读仅推进版本不伪造分段脏）。
                    // 三者皆静则快照不可能变化，省去对空闲玩家的 after 全量导出（空闲挂机时每秒 2N 次全量状态树分配的主源）。
                    if (!ran.Contains(playerId) && !walletsSynced.Contains(playerId)
                        && TouchedSectionsSince(marksBefore[playerId], ecs.GetDirtyMarks(playerId)).Count == 0)
                    {
                        ecs.DrainSimulationResult(playerId);
                        ecs.DrainSimulationEvents(playerId);
                        if (target - _lastCheckpointSimAt.GetValueOrDefault(playerId, before[playerId].LastSimulatedAt) >= _onlineCheckpointInterval
                            && (HasPendingSimulationDeltas(playerId) || ecs.GetDirtySections(playerId).Length > 0))
                        {
                            await FlushOwnedAsync(playerId, force: true, cancellationToken, uncommitted).ConfigureAwait(false);
                            _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
                        }
                        _simulationBackoffs.TryRemove(playerId, out _);
                        uncommitted.Remove(playerId);
                        continue;
                    }
                    var after = ToSnapshot(ecs.ExportSnapshot(playerId));
                    if (!string.Equals(after.State.World.NodeId, before[playerId].State.World.NodeId, StringComparison.Ordinal)
                        || !string.Equals(after.State.World.EdgeId, before[playerId].State.World.EdgeId, StringComparison.Ordinal))
                    {
                        try
                        {
                            if (await RefreshNodeBuildingsAsync(playerId, after.State.World, target, cancellationToken, notifications).ConfigureAwait(false))
                            {
                                buildingsChanged.Add(playerId);
                                if (after.StateVersion == preReconcileVersions[playerId])
                                    ecs.MarkExternalStateChanged(playerId);
                                after = ToSnapshot(ecs.ExportSnapshot(playerId));
                            }
                        }
                        catch (Exception exception) when (exception is not OperationCanceledException)
                        {
                            _logger.LogWarning(exception, "在线推进抵达新节点后刷新建筑投影失败，留待下一拍重试 playerId={PlayerId}", playerId);
                        }
                    }
                    var reconciledVersionAdvanced = after.StateVersion != preReconcileVersions[playerId];
                    if (!reconciledVersionAdvanced
                        && after.StateVersion == before[playerId].StateVersion
                        && after.LastSimulatedAt == before[playerId].LastSimulatedAt)
                    {
                        ecs.DrainSimulationResult(playerId);
                        ecs.DrainSimulationEvents(playerId);
                        if (target - _lastCheckpointSimAt.GetValueOrDefault(playerId, before[playerId].LastSimulatedAt) >= _onlineCheckpointInterval
                            && (HasPendingSimulationDeltas(playerId) || ecs.GetDirtySections(playerId).Length > 0))
                        {
                            await FlushOwnedAsync(playerId, force: true, cancellationToken, uncommitted).ConfigureAwait(false);
                            _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
                        }
                        _simulationBackoffs.TryRemove(playerId, out _);
                        uncommitted.Remove(playerId);
                        continue;
                    }
                    // 在线模拟推进不再每 Tick 写 PostgreSQL：结果与脏段暂存内存并同步内存钱包/WS 推流，
                    // 仅当 10 分钟安全检查点到期或 PVP 斗法结束时才原子合批落库。
                    var outcome = after.StateVersion == before[playerId].StateVersion && after.LastSimulatedAt == before[playerId].LastSimulatedAt
                        ? new CommitOutcome(null, null)
                        : await BufferOnlineSimulationOwned(
                            playerId, before[playerId], after, dirtyBefore[playerId], target, uncommitted, cancellationToken).ConfigureAwait(false);
                    // 检查点刷盘、钱包同步或时钟补推可能推进状态版本/资产版本号：变更后重导出终态。
                    if (outcome.Flushed || ecs.GetStateVersion(playerId) != after.StateVersion)
                        after = ToSnapshot(ecs.ExportSnapshot(playerId));
                    var advanceRevision = ecs.AttributeRevision(playerId);
                    var advanceRevisionBefore = _attributeRevisions.GetValueOrDefault(playerId, advanceRevision);
                    after = after with
                    {
                        WireAttributesChanged = advanceRevision != advanceRevisionBefore,
                        TouchedSections = TouchedSectionsSince(marksBefore[playerId], ecs.GetDirtyMarks(playerId))
                    };
                    _attributeRevisions[playerId] = advanceRevision;
                    _loaded[playerId] = after;
                    _simulationBackoffs.TryRemove(playerId, out _);
                    uncommitted.Remove(playerId);
                    // 行为基线（沿袭历史 OOP 运行时口径）：日志无条件下发，快照仅在模拟真实变更（Changed）时推送，
                    // 空闲玩家仅时间前进不产生 ChangedSections，不得收到空增量。
                    // 例外：外部入账（市场结算等）或撮合挂接斗法推进了状态版本——Changed=false 时也必须推送，
                    // 否则余额差量或 phase="duel" 挂载无法当拍抵达客户端。
                    var snapshotChanged = outcome.Simulation is { Changed: true }
                        || walletsSynced.Contains(playerId)
                        || buildingsChanged.Contains(playerId)
                        || after.StateVersion != preReconcileVersions[playerId];
                    if (outcome.Logs is { Count: > 0 } || snapshotChanged)
                        notifications.Add(new RuntimeNotification(playerId, outcome.Logs, snapshotChanged ? after : null));
                }
                catch (RollbackFailedException rollbackFailure)
                {
                    uncommitted.Remove(playerId);
                    playerFailures.Add(rollbackFailure.OriginalException);
                    _logger.LogCritical(rollbackFailure.RollbackException,
                        "在线玩家提交回滚失败（运行时快照不变量已损坏），立即强制逐出 playerId={PlayerId}", playerId);
                    await EvictCorruptedOwnedAsync(playerId).ConfigureAwait(false);
                }
                catch (EconomyCommitOutcomeUnknownException exception)
                {
                    uncommitted.Remove(playerId);
                    playerFailures.Add(exception);
                    _logger.LogError(exception, "在线玩家推进提交结局未知并已栅栏隔离 playerId={PlayerId}", playerId);
                }
                catch (Exception exception) when (exception is not OperationCanceledException)
                {
                    uncommitted.Remove(playerId);
                    RecordSimulationFailureOwned(playerId, target);
                    playerFailures.Add(exception);
                    _logger.LogError(exception, "在线玩家推进提交失败，已隔离 playerId={PlayerId}", playerId);
                }
            }
            if (!_offlineDuelResidents.IsEmpty)
                await ReleaseFinishedOfflineDuelResidentsOwnedAsync(ids, target, playerFailures, cancellationToken).ConfigureAwait(false);
        }
        catch
        {
            // 本批已推进但尚未提交的玩家必须逐一恢复，防止单名坏玩家阻断其余健康玩家回滚。
            if (before is not null)
                foreach (var playerId in uncommitted)
                {
                    if (!_loaded.ContainsKey(playerId) || _fencedCommits.ContainsKey(playerId)) continue;
                    try
                    {
                        RestoreBufferingForRollback(playerId, before[playerId], dirtyBefore![playerId],
                            walletsBeforeBatch![playerId], pendingBeforeBatch![playerId], pendingFromBeforeBatch![playerId]);
                    }
                    catch (Exception rollbackException) when (rollbackException is not OperationCanceledException)
                    {
                        _logger.LogCritical(rollbackException,
                            "整批异常回滚期间发现损坏玩家，立即强制逐出 playerId={PlayerId}", playerId);
                        await EvictCorruptedOwnedAsync(playerId).ConfigureAwait(false);
                    }
                }
            throw;
        }
        finally
        {
            batchGates.Dispose();
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
        if (failures.Count == 0 && playerFailures.Count == 1)
            ExceptionDispatchInfo.Capture(playerFailures[0]).Throw();
        if (failures.Count > 0 || playerFailures.Count > 0)
        {
            failures.AddRange(playerFailures);
            throw new AggregateException("会话或成员结算失败，健康玩家已完成当批推进。", failures);
        }
    }

    /// <summary>
    /// 斗法撮合安全外壳（总纲 §7.10.1）：在已加载玩家中给处于匹配等待相位的寻求者配同一有效地图节点（World.NodeId 相同且未赶路）
    /// 且实力 ±PowerBandRatio 带内的候选；配对后先把尚未推进到 target 的成员时钟对齐，再预约并冻结含战斗消耗品/实时余额在内的镜像、
    /// 一次性推演确定性剧本并各自挂载回放；任一步失败回滚且仅隔离涉事双方，绝不拖累同批健康玩家。仅在全体玩家 gate 持有的推进窗口内调用。
    /// </summary>
    private async ValueTask<Guid[]> MatchDuelsSafeOwnedAsync(
        DateTimeOffset target,
        Guid[] ids,
        HashSet<Guid> ran,
        IReadOnlyDictionary<Guid, PlayerRuntimeSnapshot> before,
        IReadOnlyDictionary<Guid, PlayerDirtyCheckpoint> dirtyBefore,
        IReadOnlyDictionary<Guid, Dictionary<AssetKey, AssetBalanceRecord>> walletsBeforeBatch,
        IReadOnlyDictionary<Guid, Dictionary<AssetKey, double>> pendingBeforeBatch,
        IReadOnlyDictionary<Guid, DateTimeOffset?> pendingFromBeforeBatch,
        IReadOnlySet<Guid> walletsSynced,
        HashSet<Guid> uncommitted,
        List<Exception> playerFailures,
        List<RuntimeNotification> notifications,
        CancellationToken cancellationToken)
    {
        var nowUnix = target.ToUnixTimeMilliseconds() / 1000d;
        var band = gameData.Duel.PowerBandRatio;
        // 候选池先行快照：门禁内 MutatePlayer 的原子判据仍是最终裁决，池只承担初选与随机。
        // 严格同节点约束：排除移动中（EdgeId 非空）或节点未知的候选人。
        var candidates = new List<DuelCandidate>();
        var seekers = new List<Guid>();
        var forcedAlignments = new List<Guid>();
        var failedInDuel = new HashSet<Guid>();

        async ValueTask IsolateDuelFailureAsync(Guid playerId, Exception exception, bool recordBackoff)
        {
            failedInDuel.Add(playerId);
            uncommitted.Remove(playerId);
            if (recordBackoff)
            {
                playerFailures.Add(exception);
                _logger.LogError(exception, "斗法撮合阶段玩家状态异常，已隔离并回滚 playerId={PlayerId}", playerId);
            }
            await SafeRollbackOrEvictOwnedAsync(playerId, before[playerId], dirtyBefore[playerId],
                walletsBeforeBatch[playerId], pendingBeforeBatch[playerId], pendingFromBeforeBatch[playerId],
                target, walletsSynced.Contains(playerId), recordBackoff).ConfigureAwait(false);
        }

        foreach (var id in ids)
        {
            if (before[id].LastSimulatedAt > target) continue;
            var canMatch = CanMatchDuelInBatchAt(id, before[id].State, target);
            DuelCandidate? info = null;
            var isPending = false;
            try
            {
                ecs.MutatePlayer(id, aggregate =>
                {
                    isPending = aggregate.IsDuelPending;
                    if (canMatch && aggregate.CanJoinDuel(nowUnix) && aggregate.Actions[0].Participation is null
                        && participationRuntime?.RequiresReconciliation(id) != true
                        && aggregate.World.EdgeId is null
                        && !string.IsNullOrEmpty(aggregate.World.NodeId))
                    {
                        var difficulty = aggregate.Actions.Count > 0 ? aggregate.Actions[0].Intent.Difficulty : 0;
                        info = new(id, aggregate.DuelPower(gameData), aggregate.World.EffectiveWorldNodeId,
                            CombatDifficultyRules.GetBracket(difficulty), isPending);
                    }
                });
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                await IsolateDuelFailureAsync(id, exception, recordBackoff: true).ConfigureAwait(false);
                continue;
            }
            if (isPending) seekers.Add(id);
            if (info is { } entry) candidates.Add(entry);
        }
        var teams = participationRuntime as ActionParticipationRuntime;
        if (teams is not null)
            foreach (var document in teams.DuelCandidates(target))
            {
                var spec = document.Spec;
                // 队首 ID 仅路由分片邮箱，不要求本人在线，实际出战名单始终为全员。
                candidates.Add(new(Guid.Parse(spec.Members[0].PlayerId), spec.Members.Sum(member => member.DuelPower), spec.NodeId,
                    CombatDifficultyRules.GetBracket(spec.Difficulty), document.DuelSeekReady && document.DuelCharges > 0
                        && document.AdvancedAtUnixSeconds == nowUnix, spec.SessionId));
            }
        if (seekers.Count == 0 && !candidates.Any(candidate => candidate.Seeking))
            return failedInDuel.Count == 0 ? ids : ids.Where(id => !failedInDuel.Contains(id)).ToArray();
        async ValueTask<bool> EnsureAdvancedToTargetAsync(Guid playerId)
        {
            if (ran.Contains(playerId) || target <= before[playerId].LastSimulatedAt) return true;
            try
            {
                await RunPlayerInDuelBatchAsync(before[playerId], target, cancellationToken).ConfigureAwait(false);
                ran.Add(playerId);
                forcedAlignments.Add(playerId);
                return true;
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                await IsolateDuelFailureAsync(playerId, exception, recordBackoff: true).ConfigureAwait(false);
                return false;
            }
        }

        AssetWallet LatestWalletOf(Guid playerId)
        {
            var wallet = new AssetWallet(new PlayerId(playerId));
            wallet.Restore(ecs.GetAssetBalances(playerId).Select(pair =>
                new AssetBalance(new PlayerId(playerId), pair.Key, pair.Value, 0)));
            return wallet;
        }

        foreach (var seeker in candidates.Where(candidate => candidate.Seeking).ToArray())
        {
            if (candidates.Count == 0) break;
            var seekerId = seeker.PlayerId;
            if (!candidates.Contains(seeker) || failedInDuel.Contains(seekerId)) continue;
            Guid? pickedId = null;
            try
            {
                var seekerPower = seeker.Power;
                var seekerNodeId = seeker.NodeId;
                var seekerBracket = seeker.Bracket;
                var pool = candidates
                    .Where(candidate => candidate.PlayerId != seekerId
                        && !failedInDuel.Contains(candidate.PlayerId)
                        && candidate.NodeId == seekerNodeId
                        && candidate.Bracket == seekerBracket
                        && candidate.Power >= seekerPower * (1 - band) && candidate.Power <= seekerPower * (1 + band))
                    .ToList();
                while (pool.Count > 0)
                {
                    pickedId = null;
                    if (seeker.SessionId is null && !await EnsureAdvancedToTargetAsync(seekerId).ConfigureAwait(false)) break;
                    var index = Random.Shared.Next(pool.Count);
                    var picked = pool[index];
                    pool.RemoveAt(index);
                    pickedId = picked.PlayerId;
                    if (picked.SessionId is null && !await EnsureAdvancedToTargetAsync(picked.PlayerId).ConfigureAwait(false))
                    {
                        candidates.RemoveAll(candidate => candidate.PlayerId == picked.PlayerId);
                        continue;
                    }
                    var duelId = Guid.NewGuid();
                    if (seeker.SessionId is not null || picked.SessionId is not null)
                    {
                        var solo = seeker.SessionId is null ? seeker : picked.SessionId is null ? picked : null;
                        try
                        {
                            if (!await MatchTeamDuelOwnedAsync(teams!, seeker, picked, solo, duelId, target,
                                solo is null ? null : LatestWalletOf(solo.PlayerId), before, notifications, cancellationToken)) continue;
                            candidates.Remove(seeker);
                            candidates.Remove(picked);
                        }
                        catch (Exception exception) when (exception is not OperationCanceledException)
                        {
                            // 队员没有个人预约，不能把会话失败当作队首玩家的推进失败回滚。
                            if (solo is not null) await IsolateDuelFailureAsync(solo.PlayerId, exception, true);
                            else playerFailures.Add(exception);
                            candidates.Remove(seeker);
                            candidates.Remove(picked);
                        }
                        break;
                    }
                    var initiatorWallet = LatestWalletOf(seekerId);
                    var defenderWallet = LatestWalletOf(picked.PlayerId);
                    DuelCombatant? initiatorMirror = null;
                    ecs.MutatePlayer(seekerId, aggregate =>
                    {
                        if (aggregate.World.EffectiveWorldNodeId == seekerNodeId && aggregate.World.EdgeId is null && aggregate.TryReserveDuel(duelId, nowUnix))
                            initiatorMirror = aggregate.BuildDuelMirror(gameData, initiatorWallet, nowUnix);
                    });
                    if (initiatorMirror is null) break;
                    DuelCombatant? defenderMirror = null;
                    ecs.MutatePlayer(picked.PlayerId, aggregate =>
                    {
                        if (aggregate.World.EffectiveWorldNodeId == seekerNodeId && aggregate.World.EdgeId is null && aggregate.TryReserveDuel(duelId, nowUnix))
                            defenderMirror = aggregate.BuildDuelMirror(gameData, defenderWallet, nowUnix);
                    });
                    if (defenderMirror is null)
                    {
                        ecs.MutatePlayer(seekerId, aggregate => aggregate.ReleaseDuelReservation(duelId));
                        candidates.RemoveAll(candidate => candidate.PlayerId == picked.PlayerId);
                        continue;
                    }
                    var seed = BitConverter.ToInt64(SHA256.HashData(duelId.ToByteArray()));
                    // 双侧已预约，和原推演一样完成该原子内存步骤后再附着回放；不在此引入新的可取消点。
                    var script = await ecs.ResolveSelectedDuelAsync(seekerId, [initiatorMirror], [defenderMirror], seed).ConfigureAwait(false);
                    var endsAt = target.AddSecondsExact(script.DurationSeconds);
                    if (!CanMatchDuelAt(before[seekerId].State, endsAt) || !CanMatchDuelAt(before[picked.PlayerId].State, endsAt))
                    {
                        // 本对手无法在离线封顶前完成回放；归还双方计数，继续尝试本轮的其他对手。
                        ecs.MutatePlayer(seekerId, aggregate => aggregate.ReleaseDuelReservation(duelId));
                        ecs.MutatePlayer(picked.PlayerId, aggregate => aggregate.ReleaseDuelReservation(duelId));
                        continue;
                    }
                    var duelIdText = duelId.ToString("N");
                    var initiatorAttached = AttachDuelOwned(seekerId, duelId,
                        DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, viewerIsInitiator: true),
                        mergeViewerStats: false);
                    if (!initiatorAttached)
                    {
                        ecs.MutatePlayer(seekerId, aggregate => aggregate.ReleaseDuelReservation(duelId));
                        ecs.MutatePlayer(picked.PlayerId, aggregate => aggregate.ReleaseDuelReservation(duelId));
                        break;
                    }
                    var defenderAttached = AttachDuelOwned(picked.PlayerId, duelId,
                        DuelPlaybackState.ForViewer(script, duelIdText, initiatorMirror, defenderMirror, viewerIsInitiator: false),
                        mergeViewerStats: false);
                    if (!defenderAttached)
                    {
                        ecs.MutatePlayer(picked.PlayerId, aggregate => aggregate.ReleaseDuelReservation(duelId));
                        ecs.MutatePlayer(seekerId, aggregate => aggregate.DetachDuel(duelId));
                        break;
                    }
                    ecs.MutatePlayer(seekerId, aggregate => aggregate.CommitDuelViewerStats(duelId));
                    ecs.MutatePlayer(picked.PlayerId, aggregate => aggregate.CommitDuelViewerStats(duelId));
                    // 双方均挂载成功后同步退出候选池，防止同轮后续寻求者再次抽中已开战的发起方或应战方。
                    candidates.RemoveAll(candidate => candidate.PlayerId == seekerId || candidate.PlayerId == picked.PlayerId);
                    if (_activeDuels.Count > 4096) _activeDuels.Clear();
                    _activeDuels[duelIdText] = new ActiveDuelMetadata(
                        duelIdText,
                        seekerId, initiatorMirror.DisplayName, initiatorMirror.Power,
                        picked.PlayerId, defenderMirror.DisplayName, defenderMirror.Power,
                        seekerNodeId, script.DurationSeconds,
                        script.InitiatorStagedItems, script.DefenderStagedItems);
                    // 撮合成立才补「斗法遭遇」日志：匹配等待与静默回退阶段不下发提示（总纲 §7.10.2）。
                    notifications.Add(new RuntimeNotification(seekerId,
                        [AppendDuelMatchedLog(seekerId, defenderMirror.DisplayName)]));
                    notifications.Add(new RuntimeNotification(picked.PlayerId,
                        [AppendDuelMatchedLog(picked.PlayerId, initiatorMirror.DisplayName)]));
                    break;
                }
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                await IsolateDuelFailureAsync(seekerId, exception, recordBackoff: true).ConfigureAwait(false);
                if (pickedId is { } peerId && _loaded.ContainsKey(peerId) && !failedInDuel.Contains(peerId))
                    await IsolateDuelFailureAsync(peerId, exception, recordBackoff: false).ConfigureAwait(false);
                candidates.RemoveAll(candidate => candidate.PlayerId == seekerId
                    || (pickedId is { } targetId && candidate.PlayerId == targetId));
            }
        }
        foreach (var playerId in seekers.Concat(forcedAlignments).Distinct())
        {
            if (failedInDuel.Contains(playerId)) continue;
            try
            {
                var replayOfflinePve = false;
                ecs.MutatePlayer(playerId, aggregate =>
                {
                    if (!aggregate.IsDuelPending) return;
                    replayOfflinePve = before[playerId].State.Presence == PresenceState.Offline && ran.Contains(playerId);
                    if (!replayOfflinePve) aggregate.AbortDuelSeek();
                });
                if (!replayOfflinePve) continue;

                // 回到批前检查点走无撮合推进，既保住等待尾段 PvE，也避免零尾段时同一波重复判定遭遇计数。
                RestoreUncommittedPlayer(playerId, before[playerId], dirtyBefore[playerId]);
                if (walletsSynced.Contains(playerId)) ecs.MarkExternalStateChanged(playerId);
                await ecs.RunPlayerOnceAsync(playerId, target, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                await IsolateDuelFailureAsync(playerId, exception, recordBackoff: true).ConfigureAwait(false);
            }
        }
        return failedInDuel.Count == 0 ? ids : ids.Where(id => !failedInDuel.Contains(id)).ToArray();
    }

    /// <summary>挂载斗法回放并推进版本（撮合挂载必须产生快照推送，同时拆毁被中断的 PVE 遭遇实体）；领域校验失败返回 false 供回滚。</summary>
    private bool AttachDuelOwned(Guid playerId, Guid duelId, DuelPlaybackState playback, bool mergeViewerStats = true)
    {
        try
        {
            ecs.MutatePlayer(playerId, aggregate =>
            {
                aggregate.AttachDuel(playback, mergeViewerStats);
                aggregate.Touch(PlayerSectionKind.ActionQueue);
            }, destroyEncounters: true);
            return true;
        }
        catch (DomainException exception)
        {
            _logger.LogWarning(exception, "斗法回放挂载失败，预约侧将回滚 duelId={DuelId} player={PlayerId}", duelId, playerId);
            return false;
        }
    }

    /// <summary>撮合成功通知：以玩家战报日志通道写一条「斗法遭遇」；缓冲不存在时跳过（与旧口径一致）。</summary>
    private LogEventDto AppendDuelMatchedLog(Guid playerId, string opponentName)
    {
        var buffer = _logs.GetOrAdd(playerId, static _ => new PlayerLogBuffer(LogBufferCapacity));
        var logEvent = new LogEventDto(buffer.NextSequence(), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            $"斗法遭遇：{opponentName} 与你狭路相逢。", 1, "system", buffer.StreamId);
        buffer.Append(logEvent);
        return logEvent;
    }

    /// <inheritdoc />
    public async ValueTask RemoveAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince, CancellationToken cancellationToken = default)
    {
        if (!_loaded.ContainsKey(playerId)) return;
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            if (!_loaded.ContainsKey(playerId)) return;
            // 卸载前同样先核实未知结局：确认已提交后允许正常落盘卸载，避免玩家因栅栏无法离线。
            if (await TryResolveFencedCommitAsync(playerId, unloading: true).ConfigureAwait(false) is { } fenced)
            {
                if (flush && offlineSince is { } disconnectedAt
                    && _fenceResolvers.TryGetValue(playerId, out var resolve) && resolve.RestoreResidentPlayer)
                {
                    _deferredPlayerUnloads.AddOrUpdate(playerId, disconnectedAt, (_, previous) => previous ?? disconnectedAt);
                    return;
                }
                throw fenced;
            }
            await RemoveLoadedOwnedAsync(playerId, flush, offlineSince, cancellationToken).ConfigureAwait(false);
        }
        finally { gateLease.Dispose(); }
    }

    /// <inheritdoc />
    public async ValueTask ForceCompletelyOfflineAsync(Guid playerId, DateTimeOffset now, CancellationToken cancellationToken = default)
    {
        if (playerId == Guid.Empty) return;
        var notifications = new List<RuntimeNotification>();
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            if (await TryResolveFencedCommitAsync(playerId, notifications, unloading: true).ConfigureAwait(false) is { } fenced)
            {
                if (_loaded.TryGetValue(playerId, out var fencedSnapshot))
                {
                    var fencedOfflineAt = now > fencedSnapshot.State.LastSimulatedAt ? now : fencedSnapshot.State.LastSimulatedAt;
                    ecs.ForceCompletelyOffline(playerId, fencedOfflineAt);
                    _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
                    _offlineDuelResidents.TryRemove(playerId, out _);
                    TrackDirty(playerId);
                    _deferredPlayerUnloads[playerId] = PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(fencedOfflineAt);
                    if (_fenceResolvers.TryGetValue(playerId, out var resolve) && resolve.RestoreResidentPlayer)
                        return;
                }
                throw fenced;
            }

            PlayerRuntimeSnapshot snapshot;
            if (!_loaded.TryGetValue(playerId, out snapshot!))
            {
                // 未装载（离线挂机中）：先装载取得运行时租约并结清截至当前时刻的挂机收益，同时使在途冷算写回作废。
                snapshot = await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false);
            }
            else
            {
                // 已装载（在线/宽限/留驻）：先刷新钱包并完成宗门退驻与组队会话对账，再推进模拟结清截至当前时刻的进度。
                await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
                await EnsureWalletFreshAsync(playerId, cancellationToken).ConfigureAwait(false);
                if (ZongmenRules.TryResidenceId(snapshot.State.World.NodeId, out _))
                {
                    await ReconcileZongmenResidenceAsync(playerId, now, notifications, cancellationToken).ConfigureAwait(false);
                    snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                    if (!ZongmenRules.TryResidenceId(snapshot.State.World.NodeId, out _))
                        await RefreshNodeBuildingsAsync(playerId, snapshot.State.World, snapshot.State.LastSimulatedAt, cancellationToken).ConfigureAwait(false);
                }
                else if (DongfuRules.TryResidenceId(snapshot.State.World.NodeId, out _))
                {
                    await ReconcileDongfuResidenceAsync(playerId, now, cancellationToken).ConfigureAwait(false);
                    snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                }
                await ReconcileParticipationOwnedAsync(playerId, now, notifications, cancellationToken).ConfigureAwait(false);
                _loaded[playerId] = snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
                if (now > snapshot.State.LastSimulatedAt)
                {
                    var dirtyBefore = ecs.CaptureDirtyCheckpoint(playerId);
                    var duelBefore = GetActiveDuelPlayback(snapshot);
                    await ecs.RunPlayerOnceAsync(playerId, now, cancellationToken).ConfigureAwait(false);
                    var advanced = ToSnapshot(ecs.ExportSnapshot(playerId));
                    if (!string.Equals(advanced.State.World.NodeId, snapshot.State.World.NodeId, StringComparison.Ordinal)
                        || !string.Equals(advanced.State.World.EdgeId, snapshot.State.World.EdgeId, StringComparison.Ordinal))
                    {
                        if (await RefreshNodeBuildingsAsync(playerId, advanced.State.World, now, cancellationToken, notifications).ConfigureAwait(false))
                            advanced = ToSnapshot(ecs.ExportSnapshot(playerId));
                    }
                    await CommitSimulationAsync(playerId, snapshot, advanced, null, dirtyBefore, cancellationToken).ConfigureAwait(false);
                    if (duelBefore is not null && advanced.State.Duel.ActiveDuelId is null)
                        await TryRecordDuelCompletionAsync(playerId, snapshot, duelBefore, forfeited: false, advanced.LastSimulatedAt, _shutdownCts.Token).ConfigureAwait(false);
                    _loaded[playerId] = snapshot = advanced;
                }
            }

            await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
            var wasOnline = snapshot.State.Presence == PresenceState.Online;
            var offlineAt = now > snapshot.State.LastSimulatedAt ? now : snapshot.State.LastSimulatedAt;
            ecs.ForceCompletelyOffline(playerId, offlineAt);
            var forcedOffline = ToSnapshot(ecs.ExportSnapshot(playerId));
            _loaded[playerId] = snapshot = forcedOffline;
            _offlineDuelResidents.TryRemove(playerId, out _);
            TrackDirty(playerId);
            await FlushOwnedAsync(playerId, force: true, cancellationToken, notifications: notifications, synchronousSections: true).ConfigureAwait(false);
            if (wasOnline)
                await TryRecordLifecycleAuditAsync(playerId, snapshot, isOnline: false, offlineAt, cancellationToken).ConfigureAwait(false);

            if (!ClearLoadedPlayerStateOwned(playerId))
                throw new InvalidOperationException($"ECS 玩家实体不存在：{playerId:D}");
            RuntimeInstrumentation.Count("lifecycle.player_unloaded");
            _deferredPlayerUnloads.TryRemove(playerId, out _);
            if (_leaseRenewedAt.TryRemove(playerId, out _) && ownership is not null)
                await ownership.ReleaseAsync(playerId, _ownerInstanceId, CancellationToken.None).ConfigureAwait(false);
        }
        finally
        {
            gateLease.Dispose();
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <summary>调用方持有玩家门且提交结局已核实；落盘后卸载，真实断线时仍继续个人斗法的角色例外。</summary>
    private async ValueTask RemoveLoadedOwnedAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince,
        CancellationToken cancellationToken)
    {
        if (_loaded.TryGetValue(playerId, out var snapshot))
        {
            await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
            var wasOnline = snapshot.State.Presence == PresenceState.Online;
            var offlineAt = offlineSince ?? _simulationClock.UtcNow;
            if (flush)
            {
                if (wasOnline
                    || (offlineSince is { } targetOffline
                        && (snapshot.State.OfflineSinceAt is null || targetOffline < snapshot.State.OfflineSinceAt.Value)))
                    ecs.SetPresence(playerId, PresenceState.Offline, offlineAt);
                ecs.MarkDirty(playerId, PlayerSectionKind.Progression);
                var offline = ToSnapshot(ecs.ExportSnapshot(playerId));
                _loaded[playerId] = snapshot = offline;
                var retainForDuel = offlineSince is not null && ShouldKeepOfflineDuelResident(snapshot.State, _simulationClock.UtcNow);
                if (retainForDuel) _offlineDuelResidents.TryAdd(playerId, 0);
                TrackDirty(playerId);
                await FlushOwnedAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);
                if (wasOnline)
                    await TryRecordLifecycleAuditAsync(playerId, snapshot, isOnline: false, offlineAt, cancellationToken).ConfigureAwait(false);
                if (retainForDuel)
                {
                    _deferredPlayerUnloads.TryRemove(playerId, out _);
                    return;
                }
            }
            if (!ClearLoadedPlayerStateOwned(playerId)) throw new InvalidOperationException($"ECS 玩家实体不存在：{playerId:D}");
            RuntimeInstrumentation.Count("lifecycle.player_unloaded");
        }
        _deferredPlayerUnloads.TryRemove(playerId, out _);
        // 非驻留恢复的核实分支也可能留下持有的空闲租约。
        if (_leaseRenewedAt.TryRemove(playerId, out _) && ownership is not null)
            await ownership.ReleaseAsync(playerId, _ownerInstanceId, CancellationToken.None).ConfigureAwait(false);
    }

    /// <inheritdoc />
    public IReadOnlyList<LogEventDto> GetRecentLogEvents(Guid playerId)
        => _logs.TryGetValue(playerId, out var log) ? log.SnapshotRecent() : [];

    /// <inheritdoc />
    public ValueTask<IReadOnlyList<PlayerRuntimeSnapshot>> GetLoadedSnapshotsAsync(CancellationToken cancellationToken = default)
        => ValueTask.FromResult<IReadOnlyList<PlayerRuntimeSnapshot>>(_loaded.Values.OrderBy(value => value.PlayerId).ToArray());

    /// <summary>
    /// 邀请奖励的外部入账通知（注册结成/里程碑）：在线玩家标记钱包失效并向其会话推送
    /// 结构化入账日志；未加载玩家直接返回——余额已由持久层入账，下次装载自然读到。
    /// </summary>
    public async ValueTask NotifyInvitationRewardAsync(Guid playerId, string logTemplate)
    {
        if (!_loaded.ContainsKey(playerId)) return;
        _walletReloadRequired[playerId] = 0;
        var logEvent = AppendInvitationLog(playerId, logTemplate);
        await AsyncEventDispatch.InvokeEachAsync(
            LogBatchEmitted, playerId, [logEvent], _logger, $"邀请奖励日志推送异常 playerId={playerId:D}").ConfigureAwait(false);
    }

    /// <summary>
    /// 突破命令内的邀请里程碑结算：仓储内部幂等 + 钱与标记同事务；
    /// 发放失败只记日志不阻断已生效的突破——领取标记未翻转，下次突破自动幂等重试。
    /// </summary>
    private async ValueTask<IReadOnlyList<Server.Clean.Social.InvitationMilestoneGrant>?> GrantInvitationMilestonesAsync(
        Guid playerId, int realmLevel, CancellationToken cancellationToken)
    {
        try
        {
            return await invitations!.GrantMilestonesAsync(playerId, realmLevel, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "邀请里程碑奖励发放失败，下次突破将幂等重试 player={PlayerId} realm={RealmLevel}", playerId, realmLevel);
            return null;
        }
    }

    /// <summary>追加一条邀请入账日志到玩家回放缓冲；返回事件供当前会话实时推送。</summary>
    private LogEventDto AppendInvitationLog(Guid playerId, string template)
    {
        var buffer = _logs.GetOrAdd(playerId, static _ => new PlayerLogBuffer(LogBufferCapacity));
        var logEvent = new LogEventDto(buffer.NextSequence(), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), template, 1, "system", buffer.StreamId);
        buffer.Append(logEvent);
        return logEvent;
    }

    /// <summary>跳过引导的补发入账日志：主句 + {{item:id|名称|数量}} 引用列表（与 SimulationLogMapper 同语法）。</summary>
    private LogEventDto AppendTutorialSkipLog(Guid playerId, IReadOnlyDictionary<ItemId, double> grants)
    {
        var builder = new StringBuilder("新手引导已跳过，剩余奖励入账：");
        var first = true;
        foreach (var pair in grants.OrderBy(pair => pair.Key.Value, StringComparer.Ordinal))
        {
            if (!first) builder.Append('、');
            var name = gameData.Items.TryGetValue(pair.Key, out var def) ? def.Name : pair.Key.Value;
            builder.Append("{{item:").Append(pair.Key.Value).Append('|').Append(name).Append('|')
                .AppendFormat(CultureInfo.InvariantCulture, "{0:0.######}", pair.Value).Append("}}");
            first = false;
        }
        var buffer = _logs.GetOrAdd(playerId, static _ => new PlayerLogBuffer(LogBufferCapacity));
        var logEvent = new LogEventDto(buffer.NextSequence(), DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), builder.ToString(), 1, "system", buffer.StreamId);
        buffer.Append(logEvent);
        return logEvent;
    }

    /// <summary>
    /// 市场结算把资产计入该玩家余额（成交对手方/撤单与到期退款/结算领取）：
    /// 在线玩家的缓存钱包标记失效，下一次玩家门内推进重读存储余额并推进版本，
    /// 推送以新版本差量把入账带给客户端；未加载玩家的余额由下次装载读取，无需标记。
    /// 回调约束：仅做字典标记，不阻塞市场写门闩、不抛异常。
    /// </summary>
    public void NotifyMarketWalletCredited(Guid playerId)
    {
        if (_loaded.ContainsKey(playerId)) _walletReloadRequired[playerId] = 0;
    }

    /// <summary>
    /// 邮件领奖等外部资产事务提交后立刻重读已加载玩家钱包，并直接向订阅者推送零触及分段的资产差量快照。
    /// 不推进 <c>StateVersion</c>，避免内存状态版本超前持久化分段头导致 CAS 冲突。
    /// 热刷新属提交后补偿动作：重读或推送失败仅记告警并置位 <c>_walletReloadRequired</c>，
    /// 不得让已入账请求误返 500；在线玩家下次门内推进经 <see cref="EnsureWalletFreshAsync"/> 自动补齐。
    /// </summary>
    public async ValueTask ReloadWalletAndNotifyAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        // 登录可能已读取旧余额但尚未发布 _loaded，必须等玩家门释放后再判断是否驻留。
        try
        {
            PlayerRuntimeSnapshot? updated = null;
            RefCountedGateMap<Guid>.Releaser gateLease;
            using (RuntimeInstrumentation.Measure("queue.actor_wait"))
                gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
            try
            {
                if (!_loaded.ContainsKey(playerId)) return;
                if (_fencedCommits.ContainsKey(playerId))
                {
                    // 热刷不可导出未确认的 ECS 状态；入账由权威恢复或下次门内推进同步。
                    _walletReloadRequired[playerId] = 0;
                    return;
                }
                var changed = await ReloadWalletAsync(playerId, cancellationToken).ConfigureAwait(false);
                if (!changed) return;
                // 显式传空触及分段集合：ProtocolSnapshotMapper.BuildDelta 仅对 Assets 做差量比对，跳过 8 段全编码。
                updated = ToSnapshot(ecs.ExportSnapshot(playerId)) with
                {
                    TouchedSections = new HashSet<PlayerSectionKind>(),
                    WireAttributesChanged = false
                };
                _loaded[playerId] = updated;
            }
            finally
            {
                gateLease.Dispose();
            }
            if (updated is not null)
                await EmitNotificationsAsync([new RuntimeNotification(playerId, null, updated)]).ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "钱包热刷新失败，标记待重读 player={PlayerId}", playerId);
            if (_loaded.ContainsKey(playerId)) _walletReloadRequired[playerId] = 0;
        }
    }

    /// <inheritdoc />
    public async ValueTask SyncMonthlyCardExpiryAsync(Guid playerId, DateTimeOffset expiresAt, CancellationToken cancellationToken = default)
    {
        if (!_loaded.ContainsKey(playerId)) return;
        var notifications = new List<RuntimeNotification>();
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            if (!_loaded.ContainsKey(playerId) || _fencedCommits.ContainsKey(playerId)) return;
            var before = ToSnapshot(ecs.ExportSnapshot(playerId));
            var touched = ecs.MutatePlayer(playerId, aggregate => aggregate.SetMonthlyCardExpiresAt(expiresAt));
            if (touched.Count == 0) return;
            TrackDirty(playerId);
            var after = ToSnapshot(ecs.ExportSnapshot(playerId)) with { TouchedSections = touched, WireAttributesChanged = false };
            _loaded[playerId] = after;
            if (after.StateVersion != before.StateVersion)
                notifications.Add(new RuntimeNotification(playerId, null, after));
        }
        finally
        {
            gateLease.Dispose();
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// HTTP REST 坊市挂单单写者入口：与 WebSocket <c>market.place</c> 共用玩家门闸、在线缓冲前置刷盘、
    /// 禁售/穿戴强化锁定校验及成交/冻结后的在线钱包热同步，并返回完整 <see cref="PlacementResult"/>。
    /// </summary>
    public async ValueTask<PlacementResult> PlaceMarketOrderAsync(
        PlaceOrderRequest request,
        CancellationToken cancellationToken = default)
    {
        if (marketRuntime is null)
            throw new InvalidOperationException("市场运行时未装配。");
        return await ExecuteMarketDebitAsync(request.OwnerId.Value, (before, wallet) =>
        {
            var assetId = request.Instrument.ItemId.Value;
            if (!MarketInstrumentRules.IsTradable(assetId, gameData))
                throw new DomainException(DomainErrorCode.InvalidArgument, "该物品不可交易。");
            var variantLevel = EnhancementRules.ParseLevel(request.Instrument.Variant) ?? 0;
            if (request.Side == MarketSide.Sell
                && CheckEquipmentAvailableForConsumption(before, wallet, assetId, variantLevel, request.Instrument.Variant, request.Quantity, "挂单出售") is { } blocked)
                throw new DomainException(DomainErrorCode.InvalidArgument, blocked.Message);
            return marketRuntime.PlaceAsync(request, cancellationToken);
        }, cancellationToken).ConfigureAwait(false);
    }

    public async ValueTask CommitAuctionAsync(EconomyTransactionRequest request, CancellationToken ct)
    {
        await ExecuteMarketDebitAsync(request.ActorId, (before, wallet) =>
        {
            if (request.Auction is { Kind: "create" } lot && CheckEquipmentAvailableForConsumption(before, wallet, lot.AssetId,
                EnhancementRules.ParseLevel(lot.Variant) ?? 0, lot.Variant, lot.Quantity, "拍卖") is { } blocked)
                throw new DomainException(DomainErrorCode.InvalidArgument, blocked.Message);
            return CommitWithConfirmationAsync(request.ActorId, request, ct);
        }, ct).ConfigureAwait(false);
    }

    /// <summary>坊市与拍卖共用单写者、交易前对账及交易后钱包刷新；不在玩家门内等待交易对方的门。</summary>
    private async ValueTask<T> ExecuteMarketDebitAsync<T>(Guid playerId,
        Func<PlayerRuntimeSnapshot, AssetWallet, ValueTask<T>> commit, CancellationToken cancellationToken)
    {
        var notifications = new List<RuntimeNotification>();
        var ownershipLost = false;
        try
        {
            RefCountedGateMap<Guid>.Releaser gateLease;
            using (RuntimeInstrumentation.Measure("queue.actor_wait"))
                gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
            var wasLoaded = _loaded.ContainsKey(playerId);
            try
            {
                var before = await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false);
                try
                {
                    await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is PlayerOwnershipLostException or InvalidDataException)
                {
                    ownershipLost = true;
                    throw new InvalidOperationException("玩家当前由其他服务实例持有，请稍后重试。", ex);
                }
                var preReconcileVersion = before.StateVersion;
                var dirtyMarksBefore = ecs.GetDirtyMarks(playerId);
                if (ZongmenRules.TryResidenceId(before.State.World.NodeId, out _))
                    await ReconcileZongmenResidenceAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
                else if (DongfuRules.TryResidenceId(before.State.World.NodeId, out _))
                    await ReconcileDongfuResidenceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                await ReconcileParticipationOwnedAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
                before = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)), cancellationToken).ConfigureAwait(false);
                if (HasPendingSimulationDeltas(playerId))
                {
                    await FlushOwnedAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);
                    before = ToSnapshot(ecs.ExportSnapshot(playerId));
                }
                var placement = await commit(before, WalletOf(playerId)).ConfigureAwait(false);
                var walletChanged = await ReloadWalletAfterMarketCommitAsync(playerId).ConfigureAwait(false);
                var after = ToSnapshot(ecs.ExportSnapshot(playerId)) with
                {
                    TouchedSections = TouchedSectionsSince(dirtyMarksBefore, ecs.GetDirtyMarks(playerId)),
                    WireAttributesChanged = false
                };
                _loaded[playerId] = after;
                if (walletChanged || after.StateVersion != preReconcileVersion)
                    notifications.Add(new RuntimeNotification(playerId, null, after));
                return placement;
            }
            finally
            {
                await UnloadTransientOfflineMarketPlayerIfNeededAsync(playerId, wasLoaded, ownershipLost).ConfigureAwait(false);
                gateLease.Dispose();
            }
        }
        finally
        {
            if (ownershipLost) await EvictOwnershipLostAsync(playerId).ConfigureAwait(false);
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <summary>可选挂载的云游散修托底引擎：用于撤单时联动失效议价与拦截 5 秒交割中并发撤单。</summary>
    internal MarketBailoutService? MarketBailout { get; set; }

    /// <summary>
    /// HTTP REST 坊市撤单单写者入口：与 WebSocket <c>market.cancel</c> 共用玩家门闸、在线缓冲前置刷盘及退款后的在线钱包同步。
    /// </summary>
    public async ValueTask<CancellationResult> CancelMarketOrderAsync(
        OrderId orderId,
        PlayerId ownerId,
        MarketInstrument fallbackInstrument,
        string idempotencyKey,
        CancellationToken cancellationToken = default,
        bool allowAcceptingBailout = false)
    {
        if (marketRuntime is null)
            throw new InvalidOperationException("市场运行时未装配。");
        var playerId = ownerId.Value;
        var notifications = new List<RuntimeNotification>();
        var ownershipLost = false;
        try
        {
            RefCountedGateMap<Guid>.Releaser gateLease;
            using (RuntimeInstrumentation.Measure("queue.actor_wait"))
                gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
            var wasLoaded = _loaded.ContainsKey(playerId);
            try
            {
                var before = await LoadOwnedAsync(playerId, notifications, cancellationToken).ConfigureAwait(false);
                try
                {
                    await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception ex) when (ex is PlayerOwnershipLostException or InvalidDataException)
                {
                    ownershipLost = true;
                    throw new InvalidOperationException("玩家当前由其他服务实例持有，请稍后重试。", ex);
                }
                var preReconcileVersion = before.StateVersion;
                var dirtyMarksBefore = ecs.GetDirtyMarks(playerId);
                if (ZongmenRules.TryResidenceId(before.State.World.NodeId, out _))
                    await ReconcileZongmenResidenceAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
                else if (DongfuRules.TryResidenceId(before.State.World.NodeId, out _))
                    await ReconcileDongfuResidenceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
                await ReconcileParticipationOwnedAsync(playerId, _simulationClock.UtcNow, notifications, cancellationToken).ConfigureAwait(false);
                _ = await EnsureWalletFreshAndRefreshBeforeAsync(playerId, ToSnapshot(ecs.ExportSnapshot(playerId)), cancellationToken).ConfigureAwait(false);
                if (HasPendingSimulationDeltas(playerId))
                    await FlushOwnedAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);

                if (!allowAcceptingBailout && MarketBailout is not null
                    && await MarketBailout.IsOrderAcceptingAsync(orderId.Value, cancellationToken).ConfigureAwait(false))
                    throw new DomainException(DomainErrorCode.Conflict, "云游散修正在交割此单，请稍候完成。");

                var existing = await marketRuntime.GetOrderAsync(orderId.Value, ownerId, cancellationToken).ConfigureAwait(false);
                var effectiveInstrument = existing?.Instrument ?? fallbackInstrument;
                var cancellation = await marketRuntime.CancelAsync(orderId, ownerId, effectiveInstrument, idempotencyKey, cancellationToken).ConfigureAwait(false);
                if (!allowAcceptingBailout && MarketBailout is not null)
                {
                    try
                    {
                        await MarketBailout.NotifyOrderCancelledAsync(orderId.Value, _shutdownCts.Token).ConfigureAwait(false);
                    }
                    catch (Exception ex) when (ex is not OperationCanceledException)
                    {
                        _logger.LogWarning(ex, "HTTP 撤单后联动失效云游散修议价单失败 orderId={OrderId}", orderId.Value);
                    }
                }
                var walletChanged = await ReloadWalletAfterMarketCommitAsync(playerId).ConfigureAwait(false);
                var after = ToSnapshot(ecs.ExportSnapshot(playerId)) with
                {
                    TouchedSections = TouchedSectionsSince(dirtyMarksBefore, ecs.GetDirtyMarks(playerId)),
                    WireAttributesChanged = false
                };
                _loaded[playerId] = after;
                if (walletChanged || after.StateVersion != preReconcileVersion)
                    notifications.Add(new RuntimeNotification(playerId, null, after));
                return cancellation;
            }
            finally
            {
                await UnloadTransientOfflineMarketPlayerIfNeededAsync(playerId, wasLoaded, ownershipLost).ConfigureAwait(false);
                gateLease.Dispose();
            }
        }
        finally
        {
            if (ownershipLost) await EvictOwnershipLostAsync(playerId).ConfigureAwait(false);
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    /// <summary>可选委托：判定离线玩家是否属于组队常驻成员；为 true 时禁止瞬态 HTTP 卸载。</summary>
    public Func<Guid, bool>? IsResidentPartyMember { get; set; }

    /// <summary>
    /// 释放因后台交割或纯 HTTP 坊市操作临时强拉进内存的纯离线玩家实体与运行时租约，防止离线实体常驻泄漏。
    /// </summary>
    private async ValueTask UnloadTransientOfflineMarketPlayerIfNeededAsync(Guid playerId, bool wasLoaded, bool ownershipLost)
    {
        if (wasLoaded || ownershipLost) return;
        if (_offlineDuelResidents.ContainsKey(playerId) || IsResidentPartyMember?.Invoke(playerId) == true) return;
        if (!_loaded.TryGetValue(playerId, out var current) || current.State.Presence == PresenceState.Online)
            return;
        try
        {
            var canFlush = !_fencedCommits.ContainsKey(playerId);
            await RemoveLoadedOwnedAsync(playerId, flush: canFlush, offlineSince: null, _shutdownCts.Token).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "卸载临时装载的离线坊市玩家实体失败 playerId={PlayerId}", playerId);
        }
    }

    /// <summary>
    /// 释放因纯 HTTP 端点（注册/TapTap 登录/拉取快照/REST 命令）在无 WebSocket 在线连接时临时装载进内存的离线玩家实体与运行时租约。
    /// 在玩家门闸内复查在线态、组队与斗法常驻态，防止临时收尾卸载已移交的实体。
    /// </summary>
    public async ValueTask UnloadTransientOfflineIfNeededAsync(Guid playerId, bool wasLoaded, CancellationToken cancellationToken = default)
    {
        _ = cancellationToken;
        if (wasLoaded) return;
        if (IsResidentPartyMember?.Invoke(playerId) == true) return;
        if (!_loaded.TryGetValue(playerId, out var peek) || peek.State.Presence == PresenceState.Online)
            return;
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, _shutdownCts.Token).ConfigureAwait(false);
        try
        {
            if (_offlineDuelResidents.ContainsKey(playerId) || IsResidentPartyMember?.Invoke(playerId) == true) return;
            if (!_loaded.TryGetValue(playerId, out var current) || current.State.Presence == PresenceState.Online)
                return;
            // 结局未明时保留进程内证据和租约；核实/逐出由统一批推进负责，临时收尾不绕开栅栏。
            if (_fencedCommits.ContainsKey(playerId))
            {
                _deferredPlayerUnloads.TryAdd(playerId, null);
                return;
            }
            await RemoveLoadedOwnedAsync(playerId, flush: true, offlineSince: null, _shutdownCts.Token).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            _logger.LogWarning(ex, "卸载 HTTP 瞬态装载的离线玩家实体失败 playerId={PlayerId}", playerId);
        }
        finally
        {
            gateLease.Dispose();
        }
    }

    /// <inheritdoc />
    public async ValueTask<bool> IsTraitAwakeningConfirmedAsync(Guid playerId, Guid requestId, CancellationToken cancellationToken = default)
    {
        var notifications = new List<RuntimeNotification>();
        bool confirmed;
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            // 若存在未决提交围栏，必须先恢复核实；仍无法确认则向上抛异常（HTTP 侧回 503），严禁误判未扣石。
            if (await TryResolveFencedCommitAsync(playerId, notifications).ConfigureAwait(false) is { } fenced)
                throw fenced;

            var evidence = await economy.FindCommittedAsync(
                TraitAwakeningCatalog.CreateTransaction(playerId, requestId), cancellationToken).ConfigureAwait(false)
                ?? await economy.FindCommittedAsync(
                    TraitAwakeningCatalog.CreateChoiceTransaction(playerId, requestId), cancellationToken).ConfigureAwait(false);
            if (evidence is { Applied: true })
            {
                confirmed = true;
            }
            else if (_recentRequests.TryGetValue(playerId, out var recent)
                && recent.Entries.TryGetValue(requestId, out var mem)
                && mem.Command is TraitAwakeningCatalog.Command or TraitAwakeningCatalog.ChoiceCommand)
            {
                confirmed = true;
            }
            else if (commandReceipts is not null
                && await commandReceipts.FindAsync(playerId, requestId, cancellationToken).ConfigureAwait(false) is { } receipt
                && receipt.Command is TraitAwakeningCatalog.Command or TraitAwakeningCatalog.ChoiceCommand)
            {
                confirmed = true;
            }
            else
            {
                confirmed = false;
            }
        }
        finally
        {
            gateLease.Dispose();
        }
        if (notifications.Count > 0)
            await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        return confirmed;
    }

    /// <summary>
    /// 优雅停机：解除市场入账订阅后逐玩家强制落盘并卸载（单个失败只记日志不阻断其余玩家），
    /// 随后取消停机令牌并销毁 ECS 世界；重复调用幂等。
    /// </summary>
    public async ValueTask DisposeAsync()
    {
        if (_disposed) return;
        if (marketRuntime is not null) marketRuntime.WalletCredited -= NotifyMarketWalletCredited;
        if (participationRuntime is not null) participationRuntime.WalletChanged -= NotifyMarketWalletCredited;
        var loadedPlayerIds = _loaded.Keys.ToArray();
        await Parallel.ForEachAsync(loadedPlayerIds, new ParallelOptions { MaxDegreeOfParallelism = 8 }, async (playerId, _) =>
        {
            try { await RemoveAsync(playerId, true, null, CancellationToken.None).ConfigureAwait(false); }
            catch (Exception exception) { _logger.LogError(exception, "ECS 玩家运行时关闭时释放失败 player={PlayerId}", playerId); }
        }).ConfigureAwait(false);
        var flushBatchSize = serverOptions?.SectionFlushBatchSize ?? 128;
        var flushLease = serverOptions?.SectionFlushLease ?? TimeSpan.FromSeconds(15);
        try
        {
            using var drainCts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            while (!drainCts.IsCancellationRequested)
            {
                var batch = await sections.FlushPendingAsync(flushBatchSize, flushLease, drainCts.Token).ConfigureAwait(false);
                if (batch.Claimed == 0 || batch.Applied == 0) break;
            }
        }
        catch (OperationCanceledException)
        {
            // 停机排空达到 5s 预算上限，剩余 durable 收件箱行留待下次启动续刷。
        }
        catch (Exception exception)
        {
            _logger.LogWarning(exception, "ECS 玩家运行时关闭时排空待落盘分段队列未完全结束。");
        }
        _disposed = true;
        _shutdownCts.Cancel();
        _shutdownCts.Dispose();
        await ecs.DisposeAsync().ConfigureAwait(false);
    }

    private async ValueTask FlushLoadedAsync(Guid playerId, bool force, CancellationToken cancellationToken)
    {
        if (!_loaded.ContainsKey(playerId)) return;
        List<RuntimeNotification>? notifications = null;
        RefCountedGateMap<Guid>.Releaser gateLease;
        using (RuntimeInstrumentation.Measure("queue.actor_wait"))
            gateLease = await _playerGates.AcquireAsync(playerId, cancellationToken).ConfigureAwait(false);
        try
        {
            if (_fencedCommits.ContainsKey(playerId)) notifications = [];
            if (_loaded.ContainsKey(playerId)) await FlushOwnedAsync(playerId, force, cancellationToken, notifications: notifications).ConfigureAwait(false);
        }
        finally
        {
            gateLease.Dispose();
            if (notifications is not null) await EmitNotificationsAsync(notifications).ConfigureAwait(false);
        }
    }

    private async ValueTask FlushOwnedAsync(Guid playerId, bool force, CancellationToken cancellationToken,
        HashSet<Guid>? uncommittedBatch = null, List<RuntimeNotification>? notifications = null,
        bool synchronousSections = false)
    {
        try
        {
            await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
            // 刷盘同样先核实未知结局：确认提交后必须继续刷盘，否则脏分段滞留到下次进程重启。
            if (await TryResolveFencedCommitAsync(playerId, notifications).ConfigureAwait(false) is { } fenced) throw fenced;
            // 无驻留实体时没有可刷内容，等待下一次装载重建。
            if (!_loaded.ContainsKey(playerId)) return;
        }
        catch (Exception ex) when (ex is PlayerOwnershipLostException or InvalidDataException)
        {
            // 所有权已转移或身份已停用：本实例内存脏状态不再权威，跳过本次刷盘；实体由命令/推进路径逐出。
            _logger.LogError(ex, "所有权已丢失，跳过玩家刷盘 player={PlayerId}", playerId);
            return;
        }
        TrackDirty(playerId);
        var dirty = ecs.GetDirtySections(playerId);
        var pending = _pendingReceipts[playerId];
        var hasPendingDeltas = HasPendingSimulationDeltas(playerId);
        if (dirty.Length == 0 && pending.Count == 0 && !hasPendingDeltas) return;
        var wallNow = DateTimeOffset.UtcNow;
        var checkpointDue = wallNow - _lastCheckpointWallAt.GetValueOrDefault(playerId, wallNow) >= _onlineCheckpointInterval;
        if (!force && pending.Count == 0 && !checkpointDue) return;
        var eligible = dirty.ToHashSet();
        if (hasPendingDeltas) eligible.Add(PlayerSectionKind.Progression);
        var snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
        var bumpedVersion = false;
        if ((eligible.Count > 0 || hasPendingDeltas)
            && snapshot.StateVersion <= _lastPersistedStateVersion.GetValueOrDefault(playerId, 0))
        {
            ecs.MarkExternalStateChanged(playerId);
            snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
            bumpedVersion = true;
        }
        var writes = SectionCodec.EncodeAggregate(snapshot.State, eligible, wallNow);
        var pendingDeltas = PeekPendingSimulationDeltas(playerId, out var fromAt);
        if (pendingDeltas.Length > 0)
        {
            var request = SimulationEconomyTransaction.CreateCheckpoint(
                playerId, fromAt, snapshot.LastSimulatedAt, snapshot.StateVersion, pendingDeltas, simulationTransactionIdentity)
                with { Sections = writes, Receipts = pending.ToArray() };
            var result = await CommitWithConfirmationAsync(playerId, request, cancellationToken,
                publishUnconfirmedSnapshot: !_offlineDuelResidents.ContainsKey(playerId)).ConfigureAwait(false);
            if (!result.Applied) throw new InvalidOperationException("玩家检查点资产与状态事务未提交。");
            if (synchronousSections && writes.Count > 0)
                await sections.SaveSectionsAsync(writes, [], cancellationToken).ConfigureAwait(false);
            // durable 点：任何上层异常（包括钱包读取取消）均不得恢复旧时钟或已入账缓冲。
            uncommittedBatch?.Remove(playerId);
            pending.Clear();
            ClearPendingSimulationDeltas(playerId);
            MarkCheckpointSynced(playerId, snapshot);
            if (_loaded.TryGetValue(playerId, out var loadedBeforeSync))
                _loaded[playerId] = snapshot with
                {
                    TouchedSections = loadedBeforeSync.TouchedSections,
                    WireAttributesChanged = loadedBeforeSync.WireAttributesChanged
                };
            var writtenKinds = writes.Select(write => SectionCodec.FromStorageKind(write.SectionKind)).ToArray();
            ecs.AcknowledgeDirtySections(playerId, writtenKinds);
            foreach (var kind in writtenKinds) _dirtyAt[playerId].Remove(kind);
            try { await SyncWalletAfterCommitAsync(playerId, result, _shutdownCts.Token).ConfigureAwait(false); }
            catch (Exception exception)
            {
                _walletReloadRequired[playerId] = 0;
                _logger.LogError(exception, "玩家检查点已提交但钱包同步失败 player={PlayerId} transaction={TransactionId}", playerId, result.TransactionId);
                throw;
            }
            if (_loaded.TryGetValue(playerId, out var currentLoaded))
                _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId)) with
                {
                    TouchedSections = currentLoaded.TouchedSections,
                    WireAttributesChanged = currentLoaded.WireAttributesChanged
                };
            return;
        }

        if (writes.Count == 0 && pending.Count == 0)
        {
            ClearPendingSimulationDeltas(playerId);
            return;
        }
        try
        {
            if (synchronousSections)
                await sections.SaveSectionsAsync(writes, pending.ToArray(), cancellationToken).ConfigureAwait(false);
            else
                await sections.EnqueueSectionsAsync(writes, pending.ToArray(), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // 网络中断/超时/取消可能在 Commit 已送达库端后才抛回：锁定已用 StateVersion 防止续传重用同版本号撞校验和冲突。
            if (IsAmbiguousPersistenceError(ex))
                AdvancePersistedVersionFloor(playerId, snapshot.StateVersion);
            // durable queue 失败时保留原脏集合、缓冲状态与 receipt，下一次刷新可立即重试。
            foreach (var section in eligible) _dirtyAt[playerId][section] = wallNow;
            throw;
        }
        uncommittedBatch?.Remove(playerId);
        ecs.AcknowledgeDirtySections(playerId, eligible);
        foreach (var section in eligible) _dirtyAt[playerId].Remove(section);
        pending.Clear();
        ClearPendingSimulationDeltas(playerId);
        MarkCheckpointSynced(playerId, snapshot);
        if (bumpedVersion && _loaded.TryGetValue(playerId, out var syncedLoaded))
            _loaded[playerId] = snapshot with
            {
                TouchedSections = syncedLoaded.TouchedSections,
                WireAttributesChanged = syncedLoaded.WireAttributesChanged
            };
    }

    private void TrackDirty(Guid playerId)
    {
        var now = DateTimeOffset.UtcNow;
        var times = _dirtyAt[playerId];
        foreach (var section in ecs.GetDirtySections(playerId)) times.TryAdd(section, now);
    }

    /// <summary>
    /// 所有权续租去抖：距上次成功续期不足租约 1/3（45s 租约 ≈ 15s）时跳过本次 UPDATE；
    /// 仅成功续期才刷新时间戳，到期续租返回 false 按 fail-closed 抛出 <see cref="PlayerOwnershipLostException"/>。
    /// 必须在玩家级 gate 内调用。
    /// </summary>
    private async ValueTask RenewOwnershipLeaseIfDueAsync(Guid playerId, CancellationToken cancellationToken, bool force = false)
    {
        if (ownership is null) return;
        if (!_leaseRenewedAt.TryGetValue(playerId, out var renewedAt)) throw new PlayerOwnershipLostException(playerId);
        if (!force && DateTimeOffset.UtcNow - renewedAt < OwnershipLease / 3) return;
        if (!await ownership.RenewAsync(playerId, _ownerInstanceId, OwnershipLease, cancellationToken).ConfigureAwait(false))
            throw new PlayerOwnershipLostException(playerId);
        _leaseRenewedAt[playerId] = DateTimeOffset.UtcNow;
    }

    /// <summary>锁外逐出：命令返回后释放 gate，再重新拿锁检查并移除——避免与并发命令竞态。</summary>
    private async ValueTask EvictOwnershipLostAsync(Guid playerId)
    {
        using var gateLease = await _playerGates.AcquireAsync(playerId, CancellationToken.None).ConfigureAwait(false);
        if (_loaded.ContainsKey(playerId)) EvictOwnershipLostOwned(playerId);
    }

    /// <summary>清理已加载玩家在本实例中的 ECS 实体与全部运行时缓存（不含租约释放）；调用方必须持有该玩家 gate。</summary>
    private bool ClearLoadedPlayerStateOwned(Guid playerId)
    {
        var removedFromEcs = ecs.RemovePlayer(playerId);
        _offlineDuelResidents.TryRemove(playerId, out _);
        _deferredPlayerUnloads.TryRemove(playerId, out _);
        _loaded.TryRemove(playerId, out _);
        _wallets.TryRemove(playerId, out _);
        _dirtyAt.TryRemove(playerId, out _);
        _pendingReceipts.TryRemove(playerId, out _);
        ClearBufferingState(playerId);
        _walletReloadRequired.TryRemove(playerId, out _);
        _logs.TryRemove(playerId, out _);
        _recentRequests.TryRemove(playerId, out _);
        _attributeRevisions.TryRemove(playerId, out _);
        _publishedVersions.TryRemove(playerId, out _);
        _simulationBackoffs.TryRemove(playerId, out _);
        _lastParticipationBindingCheckAt.TryRemove(playerId, out _);
        return removedFromEcs;
    }

    private bool IsSimulationBackedOff(Guid playerId, DateTimeOffset target)
        => _simulationBackoffs.TryGetValue(playerId, out var entry)
            && entry.ConsecutiveFailures >= 2
            && target < entry.BackoffUntilUtc;

    private void RecordSimulationFailureOwned(Guid playerId, DateTimeOffset now)
    {
        _simulationBackoffs.AddOrUpdate(
            playerId,
            _ => new SimulationFailureBackoff(1, now),
            (_, existing) =>
            {
                var nextFailures = existing.ConsecutiveFailures + 1;
                if (nextFailures < 2)
                    return new SimulationFailureBackoff(nextFailures, now);
                // 连续失败 2 次起进入指数退避（2s -> 4s -> 8s -> 16s -> 32s -> 60s），避免坏玩家拖死全服调度周期。
                var seconds = Math.Min(60d, Math.Pow(2, Math.Min(6, nextFailures - 1)));
                return new SimulationFailureBackoff(nextFailures, now.AddSeconds(seconds));
            });
    }

    private async ValueTask SafeRollbackOrEvictOwnedAsync(
        Guid playerId,
        PlayerRuntimeSnapshot before,
        PlayerDirtyCheckpoint dirtyBefore,
        Dictionary<AssetKey, AssetBalanceRecord> walletBackup,
        Dictionary<AssetKey, double> pendingBackup,
        DateTimeOffset? pendingFromBackup,
        DateTimeOffset now,
        bool walletReloadMarked,
        bool recordBackoff = true)
    {
        try
        {
            RestoreBufferingForRollback(playerId, before, dirtyBefore,
                walletBackup, pendingBackup, pendingFromBackup);
            if (walletReloadMarked)
                ecs.MarkExternalStateChanged(playerId);
            if (recordBackoff)
                RecordSimulationFailureOwned(playerId, now);
        }
        catch (Exception rollbackException) when (rollbackException is not OperationCanceledException)
        {
            _logger.LogCritical(rollbackException,
                "玩家未提交状态回滚失败（运行时快照不变量已损坏），立即强制逐出以保护全服模拟 playerId={PlayerId}",
                playerId);
            await EvictCorruptedOwnedAsync(playerId).ConfigureAwait(false);
        }
    }

    /// <summary>
    /// 玩家内存快照已损坏且回滚恢复失败时的紧急逐出：不刷盘（禁止把无效状态覆写进数据库），
    /// 直接卸除 ECS 实体并尽量归还租约，彻底阻断全服 20 Hz 空转并等待下一次连接按持久化基线重载。
    /// 调用方必须持有该玩家 gate。
    /// </summary>
    private async ValueTask EvictCorruptedOwnedAsync(Guid playerId)
    {
        ClearLoadedPlayerStateOwned(playerId);
        if (_leaseRenewedAt.TryRemove(playerId, out _) && ownership is not null)
        {
            try { await ownership.ReleaseAsync(playerId, _ownerInstanceId, CancellationToken.None).ConfigureAwait(false); }
            catch (Exception exception)
            {
                _logger.LogWarning(exception, "损坏玩家强制逐出后归还租约失败 player={PlayerId}", playerId);
            }
        }
    }

    /// <summary>
    /// 租约已被其他实例接管时逐出玩家：本实例内存状态不再权威——直接移除 ECS 实体与全部
    /// 缓存，不刷盘（脏数据可能过期）、不归还租约（已非持有者）。调用方必须持有该玩家 gate。
    /// </summary>
    private void EvictOwnershipLostOwned(Guid playerId)
    {
        ClearLoadedPlayerStateOwned(playerId);
        _leaseRenewedAt.TryRemove(playerId, out _);
        if (_fencedCommits.TryGetValue(playerId, out var unknown))
        {
            unknown.Data["OwnershipLost"] = true;
            _logger.LogError(unknown, "未知提交核实期间运行时失租，停止后台扫描并保留证据 player={PlayerId}", playerId);
        }
        _logger.LogError("玩家运行时租约已失效，逐出 ECS 实体 player={PlayerId}", playerId);
    }

    /// <summary>队首行动参与会话是否进行中。</summary>
    private static bool IsActionParticipationActive(PlayerAggregateState state) =>
        state.Actions.Count > 0 && state.Actions[0].Participation is { } binding
            && binding.EndsAtUnixSeconds > state.LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d;

    /// <summary>
    /// 配装/特质/自动消耗品变更前，若单人未暂停队列的队首处于 <c>Running</c> 且模拟时钟已前移，
    /// 先按旧配置结算已流逝窗口，避免回溯篡改过去时段的采集/技艺/战斗推进速率或漏算到期药剂。
    /// </summary>
    private async ValueTask<(PlayerRuntimeSnapshot Before, PlayerDirtyCheckpoint DirtyCheckpoint, AssetWallet Wallet)>
        SettleAndCommitElapsedRunningQueueBeforeAssetCommandAsync(
            Guid playerId,
            PlayerRuntimeSnapshot before,
            PlayerDirtyCheckpoint dirtySectionsBefore,
            AssetWallet wallet,
            List<RuntimeNotification> notifications,
            CancellationToken cancellationToken)
    {
        if (!await SettleElapsedRunningQueueBeforeConfigChangeAsync(playerId, before.State, cancellationToken).ConfigureAwait(false))
            return (before, dirtySectionsBefore, wallet);
        var settledSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (!string.Equals(settledSnapshot.State.World.NodeId, before.State.World.NodeId, StringComparison.Ordinal)
            || !string.Equals(settledSnapshot.State.World.EdgeId, before.State.World.EdgeId, StringComparison.Ordinal))
        {
            await RefreshNodeBuildingsAsync(
                playerId, settledSnapshot.State.World, settledSnapshot.LastSimulatedAt, cancellationToken, notifications).ConfigureAwait(false);
            settledSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
        }
        if (settledSnapshot.LastSimulatedAt != before.LastSimulatedAt
            || ecs.GetDirtySections(playerId).Length > dirtySectionsBefore.Sections.Length
            || HasPendingSimulationDeltas(playerId))
        {
            var settleOutcome = await CommitSimulationAsync(
                playerId, before, settledSnapshot, null, dirtySectionsBefore, cancellationToken).ConfigureAwait(false);
            if (settleOutcome.Logs is { Count: > 0 })
                notifications.Add(new RuntimeNotification(playerId, settleOutcome.Logs));
            settledSnapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
            _loaded[playerId] = settledSnapshot;
        }
        return (settledSnapshot, ecs.CaptureDirtyCheckpoint(playerId), WalletOf(playerId));
    }

    private async ValueTask<bool> SettleElapsedRunningQueueBeforeConfigChangeAsync(
        Guid playerId,
        PlayerAggregateState beforeState,
        CancellationToken cancellationToken)
    {
        var primaryRunning = !beforeState.Settings.QueuePaused
            && beforeState.Actions is [{ Status: ActionQueueStatus.Pending or ActionQueueStatus.Running }, ..];
        var secondaryRunning = beforeState.World.Yuanshen is { QueuePaused: false,
            Actions: [{ Status: ActionQueueStatus.Pending or ActionQueueStatus.Running }, ..] };
        if (IsActionParticipationActive(beforeState) || !(primaryRunning || secondaryRunning)
            || _simulationClock.UtcNow <= beforeState.LastSimulatedAt)
        {
            return false;
        }
        await ecs.RunPlayerOnceAsync(playerId, _simulationClock.UtcNow, cancellationToken).ConfigureAwait(false);
        return true;
    }

    /// <summary>从 ECS 实时库存重建领域钱包视图（供前置模拟推进后的同命令内装备持有量校验使用）。</summary>
    private AssetWallet LiveEcsWalletOf(Guid playerId)
    {
        var wallet = new AssetWallet(new PlayerId(playerId));
        wallet.Restore(ecs.GetAssetBalances(playerId).Select(pair =>
            new AssetBalance(new PlayerId(playerId), pair.Key, pair.Value, 0)));
        return wallet;
    }

    /// <summary>按分段脏流水号差集得出本次操作触及分段；空集表示零触及（与"不可判定"的 null 区分）。</summary>
    private static HashSet<PlayerSectionKind> TouchedSectionsSince(
        IReadOnlyDictionary<PlayerSectionKind, long> marksBefore,
        IReadOnlyDictionary<PlayerSectionKind, long> marksAfter)
    {
        var touched = new HashSet<PlayerSectionKind>();
        foreach (var (section, mark) in marksAfter)
            if (!marksBefore.TryGetValue(section, out var previous) || previous != mark) touched.Add(section);
        return touched;
    }

    /// <summary>
    /// 成功回执的浮动气泡文案：只有需要文字确认的命令才给文本；高频操作或界面已自证
    /// （队列/装备即时刷新、market.place/cancel 前端发送时已弹方向专属提示）返回空串静默，
    /// 前端对空 message 不弹气泡。失败提示不走此表，仍在各分支内就地返回。
    /// </summary>
    private static string SuccessNotice(string command) => command switch
    {
        "ability.learn" => "功法参悟完毕。",
        "progression.breakthrough" => "突破成功，境界晋升。",
        // 天门阵盘四步共用一条回执文案：具体结果（灵根点数、改命次数）由快照透出，气泡不再复述。
        "progression.heaven_gate" => "天门已应，灵根既定。",
        "progression.genji" => "根基已凝练，道基愈固。",
        "progression.jindan.choose" => "已选定金丹渡劫道途。",
        "progression.jindan.condense" => "突破凝丹成功！",
        "progression.jindan.select" => "已切换当前生效的金丹道途。",
        "progression.jindan.tribulation" => "天劫已置顶引动，凝神迎雷！",
        "world.travel" => "已启程赶路。",
        "building.build" => "建造已发起。",
        "building.upgrade" => "升级已发起。",
        "building.contribute" => "材料已提交。",
        "market.claim" => "结算领取已提交。",
        "item.discard" => "物品已丢弃。",
        "item.sell" => "物品已售出。",
        "player.rename" => "道号已更新。",
        "player.set_avatar" => "本命形象已更新。",
        "player.set_privacy" => "隐私设置已更新。",
        "player.unlock_avatar" => "本命形象已解锁并更新。",
        "trait.set" => "特质装配已保存。",
        "loadout.preset.apply" => "已应用配装。",
        "loadout.preset.delete" => "已删除配装。",
        TraitAwakeningCatalog.Command or TraitAwakeningCatalog.ChoiceCommand => "觉醒请求已处理。",
        "shop.buy" => "购买成功，货物已入储物袋。",
        var c when c.StartsWith("zongmen.", StringComparison.Ordinal) => "宗门操作成功。",
        var c when c.StartsWith("dongfu.", StringComparison.Ordinal) => "洞府操作成功。",
        var c when c.StartsWith("lingtian.", StringComparison.Ordinal) => "灵田操作成功。",
        _ => string.Empty,
    };

    private static bool TryFindMapNodeElement(GameDataCatalog catalog, string nodeId, out JsonElement nodeElement)
    {
        if (catalog.Maps is not null)
        {
            for (var i = 0; i < catalog.Maps.Count; i++)
            {
                var map = catalog.Maps[i];
                if (map.ValueKind != JsonValueKind.Object
                    || !map.TryGetProperty("nodes", out var nodes)
                    || nodes.ValueKind != JsonValueKind.Array)
                    continue;
                foreach (var node in nodes.EnumerateArray())
                {
                    if (node.ValueKind == JsonValueKind.Object
                        && node.TryGetProperty("id", out var idProp)
                        && string.Equals(idProp.GetString(), nodeId, StringComparison.Ordinal))
                    {
                        nodeElement = node;
                        return true;
                    }
                }
            }
        }
        nodeElement = default;
        return false;
    }

    private async ValueTask<bool> RefreshNodeBuildingsAsync(Guid playerId, PlayerWorldStateDocument world,
        DateTimeOffset now, CancellationToken cancellationToken, List<RuntimeNotification>? notifications = null)
    {
        if (ZongmenRules.TryResidenceId(world.NodeId, out _))
        {
            await ReconcileZongmenResidenceAsync(playerId, now, notifications, cancellationToken);
            world = ToSnapshot(ecs.ExportSnapshot(playerId)).State.World;
        }
        else if (DongfuRules.TryResidenceId(world.NodeId, out _))
        {
            await ReconcileDongfuResidenceAsync(playerId, now, cancellationToken);
            world = ToSnapshot(ecs.ExportSnapshot(playerId)).State.World;
        }
        if (nodeBuildings is null) return false;
        if (!string.IsNullOrWhiteSpace(world.EdgeId) || string.IsNullOrWhiteSpace(world.NodeId))
            return ecs.ApplyNodeBuildingProjection(playerId, new(0, [], BuildingEffectSet.Empty, null, [], null, null, null), now);

        var nowUnixSeconds = now.ToUnixTimeMilliseconds() / 1000d;
        var isResidence = DongfuRules.IsResidenceNodeId(world.NodeId);
        var effectiveAnchor = world.EffectiveWorldNodeId;
        var ownZongmen = zongmen is null ? null : await zongmen.FindForPlayerAsync(playerId, cancellationToken).ConfigureAwait(false);
        var ownDongfu = dongfu is null ? null : await dongfu.FindForPlayerAsync(playerId, cancellationToken).ConfigureAwait(false);
        if (ZongmenRules.TryResidenceId(world.NodeId, out _) && ownZongmen is { Disbanded: false })
            effectiveAnchor = ownZongmen.AnchorNodeId;
        else if (DongfuRules.TryResidenceId(world.NodeId, out _) && ownDongfu is not null)
            effectiveAnchor = ownDongfu.AnchorNodeId;

        // 1) 物理所在节点的建筑与拥挤快照（用于地图-建筑 tab 展示与建造/升级/投料）。
        var physicalView = await nodeBuildings.BuildingsForAsync(world.NodeId, now, cancellationToken).ConfigureAwait(false);
        var physicalCounts = await nodeBuildings.UsageForAsync(world.NodeId, now, cancellationToken).ConfigureAwait(false);
        var physicalUsages = nodeBuildings.UsagesFor(world.NodeId, physicalView.Buildings, physicalCounts, nowUnixSeconds);

        // 2) 大地图锚点建筑（与物理节点相同时复用）。
        var anchorView = string.Equals(effectiveAnchor, world.NodeId, StringComparison.Ordinal)
            ? physicalView
            : await nodeBuildings.BuildingsForAsync(effectiveAnchor, now, cancellationToken).ConfigureAwait(false);
        var anchorCounts = string.Equals(effectiveAnchor, world.NodeId, StringComparison.Ordinal)
            ? physicalCounts
            : await nodeBuildings.UsageForAsync(effectiveAnchor, now, cancellationToken).ConfigureAwait(false);

        // 3) 同锚点本宗门驻地建筑（仅当宗门挂靠于当前有效锚点时生效）。
        NodeBuildingSnapshot? zongmenView = null;
        IReadOnlyDictionary<ActionKind, double>? zongmenCounts = null;
        string? sameAnchorZongmenNodeId = null;
        var zongmenLingtianLevel = 0;
        if (ownZongmen is { Disbanded: false } && string.Equals(ownZongmen.AnchorNodeId, effectiveAnchor, StringComparison.Ordinal))
        {
            sameAnchorZongmenNodeId = ownZongmen.NodeId;
            zongmenView = string.Equals(sameAnchorZongmenNodeId, world.NodeId, StringComparison.Ordinal)
                ? physicalView
                : await nodeBuildings.BuildingsForAsync(sameAnchorZongmenNodeId, now, cancellationToken).ConfigureAwait(false);
            zongmenCounts = string.Equals(sameAnchorZongmenNodeId, world.NodeId, StringComparison.Ordinal)
                ? physicalCounts
                : await nodeBuildings.UsageForAsync(sameAnchorZongmenNodeId, now, cancellationToken).ConfigureAwait(false);
            if (gameData.Buildings.TryGetValue(LingtianRules.BuildingId, out var ltDef)
                && zongmenView.Buildings.FirstOrDefault(b => b.BuildingId == LingtianRules.BuildingId) is { } zLt)
                zongmenLingtianLevel = NodeBuildingRules.EffectiveLevel(zLt, ltDef, nowUnixSeconds, sameAnchorZongmenNodeId);
        }

        // 4) 同锚点个人洞府建筑（仅当洞府挂靠于当前有效锚点时生效）。
        NodeBuildingSnapshot? dongfuView = null;
        string? sameAnchorDongfuNodeId = null;
        var dongfuLingtianLevel = 0;
        if (ownDongfu is not null && string.Equals(ownDongfu.AnchorNodeId, effectiveAnchor, StringComparison.Ordinal))
        {
            sameAnchorDongfuNodeId = ownDongfu.NodeId;
            dongfuView = string.Equals(sameAnchorDongfuNodeId, world.NodeId, StringComparison.Ordinal)
                ? physicalView
                : await nodeBuildings.BuildingsForAsync(sameAnchorDongfuNodeId, now, cancellationToken).ConfigureAwait(false);
            if (gameData.Buildings.TryGetValue(LingtianRules.BuildingId, out var ltDef)
                && dongfuView.Buildings.FirstOrDefault(b => b.BuildingId == LingtianRules.BuildingId) is { } dLt)
                dongfuLingtianLevel = NodeBuildingRules.EffectiveLevel(dLt, ltDef, nowUnixSeconds, sameAnchorDongfuNodeId);
        }

        // 三域合成生效建筑效果：E_world(B) + max(E_zongmen(B), E_dongfu(B))。
        var effects = NodeBuildingRules.AggregateCombinedEffects(
            anchorView.Buildings, anchorCounts, effectiveAnchor,
            zongmenView?.Buildings, zongmenCounts, sameAnchorZongmenNodeId,
            dongfuView?.Buildings, sameAnchorDongfuNodeId,
            gameData.Buildings, nowUnixSeconds);

        // 同锚点灵田合并池投影（洞府优先 + 宗门共享）。
        IReadOnlyList<PlayerLingtianPoolState>? mergedPools = null;
        if (lingtian is not null && (dongfuLingtianLevel > 0 || zongmenLingtianLevel > 0))
        {
            var pools = await lingtian.BuildMergedPoolsAsync(
                sameAnchorDongfuNodeId, dongfuLingtianLevel,
                sameAnchorZongmenNodeId, zongmenLingtianLevel,
                now, cancellationToken).ConfigureAwait(false);
            if (pools.Count > 0) mergedPools = pools;
        }

        var compositeVersion = HashCode.Combine(
            physicalView.Version, anchorView.Version, zongmenView?.Version ?? 0L, dongfuView?.Version ?? 0L,
            mergedPools?.Count ?? 0);
        return ecs.ApplyNodeBuildingProjection(playerId, new(
            compositeVersion, physicalView.Buildings, effects, world.NodeId, physicalUsages,
            isResidence ? effectiveAnchor : null,
            mergedPools,
            mergedPools is not null ? effectiveAnchor : null), now);
    }

    private sealed record CommitOutcome(IReadOnlyList<LogEventDto>? Logs, SimulationResult? Simulation, bool Flushed = false);

    private async ValueTask<CommitOutcome> CommitSimulationAsync(Guid playerId, PlayerRuntimeSnapshot before,
        PlayerRuntimeSnapshot after, CommandReceipt? receipt, PlayerDirtyCheckpoint dirtySectionsBefore,
        CancellationToken cancellationToken)
    {
        var simulation = await ReconcileLingtianConsumptionsAsync(
            playerId, ecs.DrainSimulationResult(playerId), after.LastSimulatedAt, cancellationToken).ConfigureAwait(false);
        var bufferedDeltas = PeekPendingSimulationDeltas(playerId, out var bufferedFromAt);
        var mergedDeltas = MergeSimulationDeltas(playerId, bufferedDeltas, simulation?.AssetDeltas);
        if (mergedDeltas.Length > 0)
        {
            var transaction = bufferedDeltas.Length > 0
                ? SimulationEconomyTransaction.CreateCheckpoint(
                    playerId, bufferedFromAt, after.LastSimulatedAt, after.StateVersion, mergedDeltas, simulationTransactionIdentity)
                : SimulationEconomyTransaction.Create(playerId, simulation!, simulationTransactionIdentity);
            await CommitPlayerAssetsAsync(playerId, before, dirtySectionsBefore, transaction, receipt, cancellationToken, after,
                consumesSimulationBuffer: true).ConfigureAwait(false);
        }
        else if ((simulation is not null || bufferedDeltas.Length > 0)
            && (after.LastSimulatedAt != before.LastSimulatedAt || after.StateVersion != before.StateVersion || bufferedDeltas.Length > 0))
        {
            // 纯时钟与状态推进（或正负缓冲恰好抵消为零）：直接分段与回执队列落盘，严禁向不可变资产流水表写入空流水。
            await CommitPlayerSectionsAsync(playerId, before, dirtySectionsBefore, receipt, cancellationToken, after).ConfigureAwait(false);
            ClearPendingSimulationDeltas(playerId);
        }
        else
        {
            if (receipt is not null) _pendingReceipts[playerId].Add(receipt);
            TrackDirty(playerId);
        }
        // Mapper 推进日志 sequence 与回放缓冲，只能在原子提交成功后执行。
        var events = ecs.DrainSimulationEvents(playerId);
        CollectWorldAnnouncements(playerId, events);
        var logs = events.Count == 0 ? null : SimulationLogMapper.ToLogEvents(events, gameData,
            _logs.GetOrAdd(playerId, static _ => new PlayerLogBuffer(LogBufferCapacity)), LogBufferCapacity);
        return new(logs, simulation);
    }

    /// <summary>纯时钟/分段推进提交点：直接走分段与回执持久化队列，避免向不可变资产表（economy.transactions）写入空流水。</summary>
    /// <param name="afterSnapshot">调用方已导出的同刻快照；提交窗口内无人能变更该玩家，直接复用以省一次全量导出，
    /// 仅纯时钟推进需补推进版本（MarkExternalStateChanged）时才在门禁内重导出。命令路径无现成快照时传 null。</param>
    private async ValueTask CommitPlayerSectionsAsync(Guid playerId,
        PlayerRuntimeSnapshot before, PlayerDirtyCheckpoint dirtySectionsBefore,
        CommandReceipt? receipt, CancellationToken cancellationToken, PlayerRuntimeSnapshot? afterSnapshot = null)
    {
        var dirtyBefore = dirtySectionsBefore;
        var dirty = ecs.GetDirtySections(playerId).ToHashSet();
        var after = afterSnapshot ?? ToSnapshot(ecs.ExportSnapshot(playerId));
        var minNextVersion = Math.Max(before.StateVersion, _lastPersistedStateVersion.GetValueOrDefault(playerId, 0));
        if (after.LastSimulatedAt != before.LastSimulatedAt)
        {
            if (after.StateVersion <= minNextVersion)
            {
                ecs.MarkExternalStateChanged(playerId);
                after = ToSnapshot(ecs.ExportSnapshot(playerId));
            }
            dirty.Add(PlayerSectionKind.Progression);
        }
        else if (dirty.Count > 0 && after.StateVersion <= _lastPersistedStateVersion.GetValueOrDefault(playerId, 0))
        {
            ecs.MarkExternalStateChanged(playerId);
            after = ToSnapshot(ecs.ExportSnapshot(playerId));
        }
        var writes = SectionCodec.EncodeAggregate(after.State, dirty, DateTimeOffset.UtcNow);
        var receipts = _pendingReceipts[playerId].ToList();
        if (receipt is not null) receipts.Add(receipt);
        try
        {
            await sections.EnqueueSectionsAsync(writes, receipts.ToArray(), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            // 未知写入结局后即将内存状态回滚到 before；若库端实际已落库 after.StateVersion，
            // 提前锁定已 persisted 水位，强制下次重试递增版本，避免 (state_version, checksum) 冲突锁死玩家。
            if (IsAmbiguousPersistenceError(ex))
                AdvancePersistedVersionFloor(playerId, after.StateVersion);
            RestoreUncommittedPlayer(playerId, before, dirtyBefore);
            throw;
        }
        var writtenKinds = writes.Select(write => SectionCodec.FromStorageKind(write.SectionKind)).ToArray();
        ecs.AcknowledgeDirtySections(playerId, writtenKinds);
        foreach (var kind in writtenKinds) _dirtyAt[playerId].Remove(kind);
        _pendingReceipts[playerId].Clear();
        MarkCheckpointSynced(playerId, after);
        _loaded[playerId] = after;
    }

    /// <summary>学习、引导和模拟共用的提交点：请求前快照/脏集仅用于已知未提交的恢复，提交后才确认脏段。</summary>
    /// <param name="afterSnapshot">调用方已导出的同刻快照；语义同 <see cref="CommitPlayerSectionsAsync"/>，命令路径传 null。</param>
    private async ValueTask<EconomyTransactionResult> CommitPlayerAssetsAsync(Guid playerId,
        PlayerRuntimeSnapshot before, PlayerDirtyCheckpoint dirtySectionsBefore,
        EconomyTransactionRequest request, CommandReceipt? receipt, CancellationToken cancellationToken,
        PlayerRuntimeSnapshot? afterSnapshot = null, bool consumesSimulationBuffer = false, bool requireFreshCommit = false)
    {
        var dirtyBefore = dirtySectionsBefore;
        var dirty = ecs.GetDirtySections(playerId).ToHashSet();
        var after = afterSnapshot ?? ToSnapshot(ecs.ExportSnapshot(playerId));
        var minNextVersion = Math.Max(before.StateVersion, _lastPersistedStateVersion.GetValueOrDefault(playerId, 0));
        if (after.LastSimulatedAt != before.LastSimulatedAt)
        {
            if (after.StateVersion <= minNextVersion)
            {
                ecs.MarkExternalStateChanged(playerId);
                after = ToSnapshot(ecs.ExportSnapshot(playerId));
            }
            dirty.Add(PlayerSectionKind.Progression);
        }
        else if (dirty.Count > 0 && after.StateVersion <= _lastPersistedStateVersion.GetValueOrDefault(playerId, 0))
        {
            ecs.MarkExternalStateChanged(playerId);
            after = ToSnapshot(ecs.ExportSnapshot(playerId));
        }
        var writes = SectionCodec.EncodeAggregate(after.State, dirty, DateTimeOffset.UtcNow);
        var receipts = _pendingReceipts[playerId].ToList();
        if (receipt is not null) receipts.Add(receipt);
        var stableRequest = request with { Sections = writes, Receipts = receipts.ToArray() };
        EconomyTransactionResult result;
        try
        {
            result = await CommitWithConfirmationAsync(playerId, stableRequest, cancellationToken,
                publishUnconfirmedSnapshot: !requireFreshCommit
                    && !(consumesSimulationBuffer && _offlineDuelResidents.ContainsKey(playerId))).ConfigureAwait(false);
            if (!result.Applied) throw new InvalidOperationException("玩家资产与状态事务未提交。");
            if (requireFreshCommit && result.AlreadyCommitted) return result;
        }
        catch (EconomyCommitOutcomeUnknownException) { throw; }
        catch (Npgsql.PostgresException exception) when (requireFreshCommit)
        {
            // PostgreSQL 已明确拒绝事务；与 COMMIT 期间失联的未知结局区分，回滚后返回匹配原请求的失败回执。
            RestoreUncommittedPlayer(playerId, before, dirtyBefore);
            _logger.LogError(exception, "觉醒事务未提交 player={PlayerId} transaction={TransactionId}", playerId, request.TransactionId);
            return new EconomyTransactionResult(request.TransactionId, request.IdempotencyKey, false, false, default, default);
        }
        catch
        {
            RestoreUncommittedPlayer(playerId, before, dirtyBefore);
            throw;
        }
        if (consumesSimulationBuffer) ClearPendingSimulationDeltas(playerId);
        var writtenKinds = writes.Select(write => SectionCodec.FromStorageKind(write.SectionKind)).ToArray();
        ecs.AcknowledgeDirtySections(playerId, writtenKinds);
        foreach (var kind in writtenKinds) _dirtyAt[playerId].Remove(kind);
        _pendingReceipts[playerId].Clear();
        MarkCheckpointSynced(playerId, after);
        _loaded[playerId] = after;
        try { await SyncWalletAfterCommitAsync(playerId, result, _shutdownCts.Token).ConfigureAwait(false); }
        catch (Exception exception)
        {
            _walletReloadRequired[playerId] = 0;
            _logger.LogError(exception, "玩家原子事务已提交但钱包同步失败 player={PlayerId} transaction={TransactionId}", playerId, result.TransactionId);
            throw;
        }
        return result;
    }

    private Guid? RuntimeOwnerFence => ownership is null ? null : _ownerInstanceId;

    private async ValueTask<EconomyTransactionResult> CommitWithConfirmationAsync(Guid playerId,
        EconomyTransactionRequest request, CancellationToken cancellationToken, bool publishUnconfirmedSnapshot = true)
    {
        var stable = request with { RequiredRuntimeOwner = RuntimeOwnerFence };
        try { return await economy.CommitAsync(stable, cancellationToken).ConfigureAwait(false); }
        catch (EconomyCommitOutcomeUnknownException unknown)
        {
            try
            {
                using var confirmation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
                if (await economy.FindCommittedAsync(stable, confirmation.Token).ConfigureAwait(false) is { Applied: true } result)
                    return result;
            }
            catch (Exception confirmationError)
            {
                unknown.Data["RuntimeConfirmationError"] = confirmationError;
            }
            FenceUnknownCommit(playerId, unknown, async token =>
                await economy.FindCommittedAsync(stable, token).ConfigureAwait(false) is { Applied: true },
                restoreResidentPlayer: !publishUnconfirmedSnapshot);
            if (publishUnconfirmedSnapshot) _loaded[playerId] = ToSnapshot(ecs.ExportSnapshot(playerId));
            throw;
        }
    }

    private void FenceUnknownCommit(Guid playerId, EconomyCommitOutcomeUnknownException unknown,
        Func<CancellationToken, ValueTask<bool>> findCommitted, bool restoreResidentPlayer = false)
    {
        _fenceResolvers[playerId] = new CommitFenceResolver(findCommitted, restoreResidentPlayer);
        _fencedCommits[playerId] = unknown;
        _logger.LogCritical(unknown, "资产提交结局无法确认，隔离玩家写入 player={PlayerId} transaction={TransactionId}",
            playerId, unknown.TransactionId);
    }

    private void ThrowIfCommitFenced(Guid playerId)
    {
        if (_fencedCommits.TryGetValue(playerId, out var unknown)) throw unknown;
    }

    // 建筑/宗门回执与各自的账本、业务变更同事务提交；核实不调用任何业务写入口。
    private async ValueTask<bool> HasCommittedReceiptAsync(CommandReceipt expected, CancellationToken cancellationToken)
    {
        if (commandReceipts is null) return false;
        var receipt = await commandReceipts.FindAsync(expected.PlayerId, expected.RequestId, cancellationToken).ConfigureAwait(false);
        return receipt is not null && receipt.Command == expected.Command && receipt.PayloadHash == expected.PayloadHash;
    }

    /// <summary>确认提交后先替换或逐出不确定的内存状态，再解除栅栏。</summary>
    private async ValueTask<EconomyCommitOutcomeUnknownException?> TryResolveFencedCommitAsync(
        Guid playerId, List<RuntimeNotification>? notifications = null, bool unloading = false)
    {
        if (!_fencedCommits.TryGetValue(playerId, out var unknown)) return null;
        if (!_fenceResolvers.TryGetValue(playerId, out var resolve)) return unknown;
        var restoreResident = resolve.RestoreResidentPlayer && _loaded.ContainsKey(playerId);
        // 仍连接的玩家需要权威推送；不具备锁外派发的入口把恢复留给批推进或装载。
        if (restoreResident && notifications is null && !unloading) return unknown;
        try
        {
            using var confirmation = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            if (!await resolve.IsCommitted(confirmation.Token).ConfigureAwait(false)) return unknown;
            if (restoreResident)
            {
                var restored = await RestoreCommittedResidentOwnedAsync(playerId, confirmation.Token).ConfigureAwait(false);
                if (!_deferredPlayerUnloads.ContainsKey(playerId))
                    notifications?.Add(new RuntimeNotification(playerId, null, restored));
            }
            else
            {
                DiscardInMemoryStateForRecovery(playerId);
            }
        }
        catch (Exception resolutionError)
        {
            unknown.Data["ResolutionError"] = resolutionError;
            return unknown;
        }
        _fencedCommits.TryRemove(playerId, out _);
        _fenceResolvers.TryRemove(playerId, out _);
        _logger.LogWarning(unknown, "资产提交结局已由幂等事实确认，解除玩家写入栅栏 player={PlayerId}", playerId);
        return null;
    }

    /// <summary>以已核实的权威快照恢复原实体；清掉已纳入提交的缓冲，不重复触发冷装载。</summary>
    private async ValueTask<PlayerRuntimeSnapshot> RestoreCommittedResidentOwnedAsync(Guid playerId, CancellationToken cancellationToken)
    {
        await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken, force: true).ConfigureAwait(false);
        var bundle = await sections.LoadAsync(playerId, cancellationToken).ConfigureAwait(false)
            ?? throw new KeyNotFoundException($"核实资产提交后的玩家不存在：{playerId:D}");
        var state = SectionCodec.DecodeAggregate(bundle);
        _walletReloadRequired.TryRemove(playerId, out _);
        var rows = await assets.LoadBalancesAsync(playerId, cancellationToken).ConfigureAwait(false);
        var wallet = rows.ToDictionary(row => new AssetKey(new ItemId(row.AssetId), row.Variant));
        ecs.RestorePlayer(playerId, state, wallet.Select(pair =>
            new AssetBalance(new PlayerId(playerId), pair.Key, pair.Value.Quantity, pair.Value.Version)).ToArray());
        ecs.RestoreDirtySections(playerId, []);
        _dirtyAt[playerId].Clear();
        _pendingReceipts[playerId].Clear();
        ClearPendingSimulationDeltas(playerId);
        _wallets[playerId] = wallet;
        var snapshot = ToSnapshot(ecs.ExportSnapshot(playerId));
        _attributeRevisions[playerId] = ecs.AttributeRevision(playerId);
        MarkCheckpointSynced(playerId, snapshot);
        _loaded[playerId] = snapshot;
        return snapshot;
    }

    /// <summary>
    /// 结局核实成功后的内存清理：移除 ECS 实体与全部派生缓存（不刷盘、不动租约），
    /// 使下一次装载严格以 durable 分段与余额为起点。调用方必须持有该玩家 gate。
    /// </summary>
    private void DiscardInMemoryStateForRecovery(Guid playerId)
    {
        ecs.RemovePlayer(playerId);
        _offlineDuelResidents.TryRemove(playerId, out _);
        _deferredPlayerUnloads.TryRemove(playerId, out _);
        _loaded.TryRemove(playerId, out _);
        _wallets.TryRemove(playerId, out _);
        _dirtyAt.TryRemove(playerId, out _);
        _pendingReceipts.TryRemove(playerId, out _);
        ClearBufferingState(playerId);
        _walletReloadRequired.TryRemove(playerId, out _);
        _recentRequests.TryRemove(playerId, out _);
        _attributeRevisions.TryRemove(playerId, out _);
        _publishedVersions.TryRemove(playerId, out _);
        _lastParticipationBindingCheckAt.TryRemove(playerId, out _);
        RuntimeInstrumentation.Count("lifecycle.player_recovered_after_unknown_commit");
    }

    /// <summary>失效标记存在时重读钱包；返回缓存余额是否真实变化（市场外部入账检测用）。</summary>
    private async ValueTask<bool> EnsureWalletFreshAsync(Guid playerId, CancellationToken cancellationToken)
    {
        if (!_walletReloadRequired.ContainsKey(playerId)) return false;
        return await ReloadWalletAsync(playerId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>在命令未改写任何非钱包状态前重读脏钱包，并在余额确有变化时同步更新回滚基线快照。</summary>
    private async ValueTask<PlayerRuntimeSnapshot> EnsureWalletFreshAndRefreshBeforeAsync(
        Guid playerId, PlayerRuntimeSnapshot before, CancellationToken cancellationToken)
        => await EnsureWalletFreshAsync(playerId, cancellationToken).ConfigureAwait(false)
            ? ToSnapshot(ecs.ExportSnapshot(playerId))
            : before;

    private static readonly JsonElement EmptyJsonObject = JsonDocument.Parse("{}").RootElement.Clone();

    /// <summary>从存储权威重读钱包并同步 ECS 库存组件；重读前先提交在线缓冲差量，防止未落盘收益被覆盖。</summary>
    private async ValueTask<bool> ReloadWalletAsync(Guid playerId, CancellationToken cancellationToken)
    {
        var baseline = _wallets.TryGetValue(playerId, out var beforeFlush)
            ? beforeFlush.ToDictionary(pair => pair.Key, pair => pair.Value.Quantity)
            : null;
        if (HasPendingSimulationDeltas(playerId))
            await FlushOwnedAsync(playerId, force: true, cancellationToken).ConfigureAwait(false);
        _walletReloadRequired.TryRemove(playerId, out _);
        try
        {
            var rows = await assets.LoadBalancesAsync(playerId, cancellationToken).ConfigureAwait(false);
            var changed = WalletChangedAgainstBaseline(baseline, rows);
            _wallets[playerId] = rows.ToDictionary(row => new AssetKey(new ItemId(row.AssetId), row.Variant));
            SyncEcsWallet(playerId);
            return changed;
        }
        catch
        {
            _walletReloadRequired[playerId] = 0;
            throw;
        }
    }

    /// <summary>比较重读结果与缓存钱包：数量增减、条目新增/移除任一差异即视为变化（版本号不参与判定）。</summary>
    private static bool WalletChangedAgainstBaseline(
        IReadOnlyDictionary<AssetKey, double>? baseline,
        IReadOnlyList<AssetBalanceRecord> rows)
    {
        if (baseline is null || baseline.Count != rows.Count) return true;
        foreach (var row in rows)
        {
            if (!baseline.TryGetValue(new AssetKey(new ItemId(row.AssetId), row.Variant), out var existingQty)
                || existingQty != row.Quantity) return true;
        }
        return false;
    }

    private void SyncEcsWallet(Guid playerId)
        => ecs.SyncAssetBalances(playerId, _wallets[playerId].Select(pair =>
            new AssetBalance(new PlayerId(playerId), pair.Key, pair.Value.Quantity, pair.Value.Version)).ToArray());

    /// <summary>把宿主钱包重建为领域 AssetWallet 视图：装备校验与余额判定只读取，不经持久化。</summary>
    private AssetWallet WalletOf(Guid playerId)
    {
        var wallet = new AssetWallet(new PlayerId(playerId));
        wallet.Restore(_wallets[playerId].Select(pair =>
            new AssetBalance(new PlayerId(playerId), pair.Key, pair.Value.Quantity, pair.Value.Version)));
        return wallet;
    }

    /// <summary>经济事务提交后的钱包同步：返回余额则合并版本，否则强制下次从存储重读。</summary>
    private async ValueTask SyncWalletAfterCommitAsync(Guid playerId, EconomyTransactionResult result, CancellationToken cancellationToken)
    {
        if (result.Balances is { } returned)
        {
            foreach (var balance in returned)
            {
                var key = new AssetKey(new ItemId(balance.AssetId), balance.Variant);
                if (!_wallets[playerId].TryGetValue(key, out var current) || current.Version <= balance.Version)
                    _wallets[playerId][key] = balance;
            }
            SyncEcsWallet(playerId);
            return;
        }
        await ReloadWalletAsync(playerId, cancellationToken).ConfigureAwait(false);
    }

    /// <summary>本侧弃战产生的对手判胜通知：对手已加载时在其锁内记账，并广播对方快照（次序沿袭历史 OOP 运行时基线）。</summary>
    private async ValueTask RouteDuelForfeitAsync((Guid DuelId, Guid PeerId) forfeit,
        List<RuntimeNotification> notifications, CancellationToken cancellationToken)
    {
        if (participationRuntime is ActionParticipationRuntime teams
            && await teams.ApplyPeerForfeitAsync(forfeit.PeerId, forfeit.DuelId, cancellationToken)) return;
        if (forfeit.PeerId == Guid.Empty || !_loaded.ContainsKey(forfeit.PeerId)) return;
        try
        {
            using var peerGate = await _playerGates.AcquireAsync(forfeit.PeerId, cancellationToken).ConfigureAwait(false);
            if (!_loaded.ContainsKey(forfeit.PeerId)) return;
            await RenewOwnershipLeaseIfDueAsync(forfeit.PeerId, cancellationToken, force: true).ConfigureAwait(false);
            ThrowIfCommitFenced(forfeit.PeerId);
            var applied = false;
            ecs.MutatePlayer(forfeit.PeerId, aggregate => applied = aggregate.ApplyPeerForfeit(forfeit.DuelId));
            if (!applied) return;
            // 对手门外的标脏必须立即入刷盘轨道：若对方此后无操作，判胜结果不能仅滞留内存。
            TrackDirty(forfeit.PeerId);
            await FlushOwnedAsync(forfeit.PeerId, force: true, cancellationToken).ConfigureAwait(false);
            var peerAfter = ToSnapshot(ecs.ExportSnapshot(forfeit.PeerId));
            _loaded[forfeit.PeerId] = peerAfter;
            notifications.Add(new RuntimeNotification(forfeit.PeerId, null, peerAfter));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "路由斗法弃战判胜通知对手失败 duelId={DuelId} peer={PeerId}", forfeit.DuelId, forfeit.PeerId);
        }
    }

    /// <summary>命令回执持久化清单（口径沿袭历史 OOP 运行时基线）；market.place/cancel 走订单幂等键不入回执。</summary>
    private static bool ShouldPersistReceipt(string command) => command.StartsWith("zongmen.", StringComparison.Ordinal)
        || command.StartsWith("dongfu.", StringComparison.Ordinal)
        || command.StartsWith("lingtian.", StringComparison.Ordinal)
        || command is
        "action.enqueue" or "action.remove" or "fabao.configure" or "equipment.stat_order" or
        "queue.configure" or "queue.move" or "queue.set_anchor" or "queue.clear" or "queue.auto_use.configure" or
        "loadout.replace" or "loadout.preset.save" or "loadout.preset.apply" or "loadout.preset.delete" or "ability.learn" or "progression.breakthrough" or "progression.heaven_gate" or "progression.genji" or "progression.jindan.choose" or "progression.jindan.condense" or "progression.jindan.select" or "progression.jindan.tribulation" or "world.travel" or
        "building.build" or "building.upgrade" or "building.contribute" or "player.rename" or "player.set_avatar" or "player.set_privacy" or "player.unlock_avatar" or "market.claim" or
        "item.discard" or "item.sell" or "shop.buy" or "trait.set" or TraitAwakeningCatalog.Command or TraitAwakeningCatalog.ChoiceCommand or "item.use" or "tutorial.skip" or "tutorial.restart" or "simulation.advance";

    private async ValueTask<bool> ReloadWalletAfterMarketCommitAsync(Guid playerId)
    {
        try
        {
            return await ReloadWalletAsync(playerId, _shutdownCts.Token).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            _walletReloadRequired[playerId] = 0;
            _logger.LogWarning(ex, "坊市事务已提交但热刷新玩家内存钱包失败，已打标延迟重读 playerId={PlayerId}", playerId);
            return false;
        }
    }

    private void RestoreUncommittedPlayer(Guid playerId, PlayerRuntimeSnapshot before,
        PlayerDirtyCheckpoint dirtyBefore)
    {
        var balances = before.Assets.Select(row => new AssetBalance(new PlayerId(playerId),
            new AssetKey(new ItemId(row.AssetId), row.Variant), row.Quantity, row.Version)).ToArray();
        ecs.RestorePlayer(playerId, before.State, balances);
        var dirty = dirtyBefore.Sections;
        ecs.RestoreDirtyCheckpoint(playerId, dirtyBefore);
        var dirtySet = dirty.ToHashSet();
        foreach (var kind in _dirtyAt[playerId].Keys.Where(kind => !dirtySet.Contains(kind)).ToArray())
            _dirtyAt[playerId].Remove(kind);
        TrackDirty(playerId);
        // 恢复实体即可：宿主已发布快照尚未前移，必须保留其触及分段/属性增量元数据；装载失败也不应创建缓存。
        if (_attributeRevisions.ContainsKey(playerId))
            _attributeRevisions[playerId] = ecs.AttributeRevision(playerId);
        ecs.DrainSimulationResult(playerId);
        ecs.DrainSimulationEvents(playerId);
    }

    private async ValueTask EmitNotificationsAsync(List<RuntimeNotification> notifications)
    {
        // 网络订阅者只能在玩家锁外执行；缓冲与快照已经在锁内一起前移。
        // 先登记本次派发的全部已发布版本：同一派发内同玩家的多条快照（对账中段与命令后态）
        // 都计入滑窗——版本可能因锁内后移的未推送推进而乱序，集合语义天然容忍。
        foreach (var notification in notifications)
            if (notification.Snapshot is { } snapshot)
                _publishedVersions.GetOrAdd(notification.PlayerId, static _ => new RecentPublished())
                    .Record(snapshot.StateVersion);
        foreach (var notification in notifications)
        {
            // 逐个订阅者隔离：单个 WebSocket 会话断连触发 OperationCanceledException 或编解码异常时，
            // 不得阻断同一事件上的其余订阅者或上抛打断整轮 Advance。
            if (notification.Logs is { Count: > 0 } logs)
                await AsyncEventDispatch.InvokeEachAsync(
                    LogBatchEmitted, notification.PlayerId, logs, _logger, $"战报推送订阅者异常 playerId={notification.PlayerId:D}").ConfigureAwait(false);
            if (notification.Snapshot is { } snapshot)
                await AsyncEventDispatch.InvokeEachAsync(
                    SnapshotUpdated, snapshot, _logger, $"快照推送订阅者异常 playerId={notification.PlayerId:D}").ConfigureAwait(false);
        }
        while (_pendingWorldAnnouncements.TryDequeue(out var announcement))
        {
            await AsyncEventDispatch.InvokeEachAsync(
                WorldAnnouncementEmitted, announcement.PlayerId, announcement.Message, _logger,
                $"全服传音贺道订阅者异常 playerId={announcement.PlayerId:D}").ConfigureAwait(false);
        }
    }

    private void CollectWorldAnnouncements(Guid playerId, IReadOnlyList<SimulationEvent> events)
    {
        for (var i = 0; i < events.Count; i++)
        {
            if (string.Equals(events[i].Code, "jindan.nine_grade", StringComparison.Ordinal)
                && !string.IsNullOrWhiteSpace(events[i].Message))
            {
                _pendingWorldAnnouncements.Enqueue((playerId, events[i].Message));
            }
        }
    }

    private static bool HasJindanGradeIncreased(PlayerRuntimeSnapshot before, PlayerRuntimeSnapshot after)
    {
        var afterGrades = after.State.Progression.JindanPathGrades;
        if (afterGrades is { Count: > 0 })
        {
            var beforeGrades = before.State.Progression.JindanPathGrades;
            foreach (var (pathId, grade) in afterGrades)
            {
                var prev = beforeGrades is not null && beforeGrades.TryGetValue(pathId, out var g) ? g : 0;
                if (grade > prev) return true;
            }
        }
        var afterPending = after.State.Progression.JindanPendingWaves;
        if (afterPending is { Count: > 0 })
        {
            var beforePending = before.State.Progression.JindanPendingWaves;
            foreach (var (pathId, wave) in afterPending)
            {
                var prev = beforePending is not null && beforePending.TryGetValue(pathId, out var w) ? w : 0;
                if (wave > prev) return true;
            }
        }
        return false;
    }

    private static CommandReceipt CreateReceipt(Guid playerId, Guid requestId, string command,
        string payloadHash, long stateVersion)
    {
        var now = DateTimeOffset.UtcNow;
        return new CommandReceipt(playerId, requestId, command, payloadHash, stateVersion, now, now.AddMinutes(30));
    }

    private static bool TryReadGuid(JsonElement payload, string property, out Guid value)
    {
        value = Guid.Empty;
        return payload.TryGetProperty(property, out var element)
            && element.ValueKind == JsonValueKind.String
            && Guid.TryParse(element.GetString(), out value);
    }

    /// <summary>解析复活时机策略标识；仅接受协议约定的三个取值。</summary>
    private static bool TryParseRespawnPolicy(string? value, out CombatRespawnPolicy policy)
    {
        switch (value)
        {
            case "immediate": policy = CombatRespawnPolicy.Immediate; return true;
            case "all-allies-ready": policy = CombatRespawnPolicy.AllAlliesReady; return true;
            case "target-ally-alive": policy = CombatRespawnPolicy.TargetAllyAlive; return true;
            default: policy = CombatRespawnPolicy.Immediate; return false;
        }
    }

    /// <summary>
    /// 读取五行灵根分配载荷（metal/wood/water/fire/earth 五键）：缺键按 0 处理，
    /// 非整数或越界一律视为无效载荷——绝不夹取，非法输入必须由调用方整体拒绝。
    /// </summary>
    private static bool TryReadLinggen(JsonElement payload, out LinggenValues values)
    {
        values = LinggenValues.Empty;
        // 载荷必须完整包含 metal, wood, water, fire, earth 五系且全部为合法整数；
        // 缺任一属性（如仅发 action: enter/allocate）即视为未显式指定，返回 false。
        var metals = new int[5];
        for (var i = 0; i < LinggenElementOrder.Length; i++)
        {
            var property = LinggenElementOrder[i];
            if (!payload.TryGetProperty(property, out var element)) return false;
            if (element.ValueKind != JsonValueKind.Number || !element.TryGetDouble(out var points)) return false;
            if (!double.IsFinite(points) || points != Math.Floor(points)
                || points < 0 || points > LinggenValues.MaxPointsPerElement) return false;
            metals[i] = (int)points;
        }
        values = new LinggenValues(metals[0], metals[1], metals[2], metals[3], metals[4]);
        return true;
    }

    /// <summary>抽取载荷键序：与 <see cref="LinggenElement"/> 五行枚举顺序一一对应。</summary>
    private static readonly string[] LinggenElementOrder = ["metal", "wood", "water", "fire", "earth"];

    /// <summary>
    /// 开天门 / 逆天改命的抽取种子：由玩家标识、当次请求标识与已发生的改命次数确定性派生——
    /// 单次请求重放仍具确定性，同时碎灵丹把改命次数归零后重新抽取不会复现历史灵根。
    /// </summary>
    private static long HeavenGateRandomSeed(Guid playerId, Guid requestId, int sequence)
    {
        Span<byte> buffer = stackalloc byte[36];
        playerId.TryWriteBytes(buffer);
        requestId.TryWriteBytes(buffer[16..]);
        BitConverter.TryWriteBytes(buffer[32..], sequence);
        return BitConverter.ToInt64(SHA256.HashData(buffer));
    }

    /// <summary>
    /// 统一拦截已穿戴（含普通物品类法宝与技艺工具）与强化队列锁定中的资产消耗。
    /// </summary>
    private static PlayerCommandResult? CheckEquipmentAvailableForConsumption(
        PlayerRuntimeSnapshot before, AssetWallet wallet, string itemId, int variantLevel, string variant, double quantity, string operationVerb)
    {
        var equippedCount = EnhancementRules.CountEquipped(before.State, itemId, variantLevel);
        var enhanceLockedCount = EnhancementRules.CountEnhanceLocked(before.State.Actions, itemId, variantLevel);
        if (equippedCount == 0 && enhanceLockedCount == 0) return null;

        var totalHeld = wallet.Get(new AssetKey(new ItemId(itemId), variant));
        if (equippedCount > 0 && totalHeld - equippedCount + 1e-9 < quantity)
            return new PlayerCommandResult(false, "ITEM_EQUIPPED", FabaoRules.IsFabao(itemId)
                ? $"已装备或行动占用的法宝无法{operationVerb}。" : $"已装备的物品或工具无法{operationVerb}，请先卸下。", before);
        if (enhanceLockedCount > 0 && totalHeld - equippedCount - enhanceLockedCount + 1e-9 < quantity)
            return new PlayerCommandResult(false, "ITEM_ENHANCE_LOCKED", $"正处于强化锁定中的装备无法{operationVerb}，请先取消强化。", before);
        return null;
    }

    private async ValueTask<CommitOutcome> BufferOnlineSimulationOwned(
        Guid playerId,
        PlayerRuntimeSnapshot beforeSnapshot,
        PlayerRuntimeSnapshot afterSnapshot,
        PlayerDirtyCheckpoint dirtySectionsBefore,
        DateTimeOffset target,
        HashSet<Guid> uncommittedBatch,
        CancellationToken cancellationToken)
    {
        var walletBackup = new Dictionary<AssetKey, AssetBalanceRecord>(_wallets[playerId]);
        var hadPendingFrom = _pendingSimulationFromAt.TryGetValue(playerId, out var prevFrom);
        var pendingBackup = _pendingSimulationDeltas.TryGetValue(playerId, out var prevMap)
            ? new Dictionary<AssetKey, double>(prevMap)
            : new Dictionary<AssetKey, double>();

        var simulation = await ReconcileLingtianConsumptionsAsync(
            playerId, ecs.DrainSimulationResult(playerId), afterSnapshot.LastSimulatedAt, cancellationToken).ConfigureAwait(false);
        var flushed = false;
        try
        {
            if (simulation is { AssetDeltas.Count: > 0 })
            {
                var pendingMap = _pendingSimulationDeltas.GetOrAdd(playerId, static _ => []);
                if (!hadPendingFrom || pendingBackup.Count == 0)
                    _pendingSimulationFromAt[playerId] = beforeSnapshot.LastSimulatedAt;

                var wallet = _wallets[playerId];
                foreach (var delta in simulation.AssetDeltas)
                {
                    if (!delta.Asset.ItemId.IsValid || !double.IsFinite(delta.QuantityDelta))
                        throw new DomainException(DomainErrorCode.InvalidArgument, "模拟资产增量无效。");

                    var nextPending = pendingMap.GetValueOrDefault(delta.Asset) + delta.QuantityDelta;
                    if (Math.Abs(nextPending) <= 1e-12) pendingMap.Remove(delta.Asset);
                    else pendingMap[delta.Asset] = nextPending;

                    var currentQty = wallet.TryGetValue(delta.Asset, out var existing) ? existing.Quantity : 0d;
                    var nextQty = currentQty + delta.QuantityDelta;
                    if (!double.IsFinite(nextQty))
                    {
                        _walletReloadRequired[playerId] = 0;
                        throw new DomainException(DomainErrorCode.InvariantViolation,
                            $"在线模拟资产数量超出数值范围 player={playerId:D} asset={delta.Asset}。");
                    }
                    if (nextQty < -1e-12)
                    {
                        // 一旦检测到内存钱包与模拟扣减发生分叉，立即打标重读数据库并回滚，绝不允许负余额落入钱包、ECS 或下发给前端。
                        _walletReloadRequired[playerId] = 0;
                        throw new DomainException(DomainErrorCode.InsufficientBalance,
                            $"在线模拟钱包余额不足 player={playerId:D} asset={delta.Asset} available={currentQty} delta={delta.QuantityDelta}。");
                    }
                    nextQty = Math.Abs(nextQty) < 1e-12 ? 0d : nextQty;

                    if (existing is not null)
                        wallet[delta.Asset] = existing with { Quantity = nextQty };
                    else
                        wallet[delta.Asset] = new AssetBalanceRecord(
                            playerId, delta.Asset.ItemId.Value, delta.Asset.Variant, nextQty, 0);
                }
                SyncEcsWallet(playerId);
            }

            TrackDirty(playerId);
            var duelBefore = GetActiveDuelPlayback(beforeSnapshot);
            var duelCompleted = duelBefore is not null && afterSnapshot.State.Duel.ActiveDuelId != duelBefore.DuelId;
            var jindanGradeIncreased = HasJindanGradeIncreased(beforeSnapshot, afterSnapshot);
            var lastSimCheckpoint = _lastCheckpointSimAt.GetValueOrDefault(playerId, beforeSnapshot.LastSimulatedAt);
            var checkpointDue = target - lastSimCheckpoint >= _onlineCheckpointInterval;

            if (duelCompleted || jindanGradeIncreased || checkpointDue)
            {
                await FlushOwnedAsync(playerId, force: true, cancellationToken, uncommittedBatch).ConfigureAwait(false);
                flushed = true;
                if (duelCompleted)
                    await TryRecordDuelCompletionAsync(
                        playerId, beforeSnapshot, duelBefore!, forfeited: false, afterSnapshot.LastSimulatedAt, cancellationToken).ConfigureAwait(false);
            }
        }
        catch (EconomyCommitOutcomeUnknownException)
        {
            throw;
        }
        catch (Exception originalException) when (uncommittedBatch.Contains(playerId))
        {
            try
            {
                RestoreBufferingForRollback(playerId, beforeSnapshot, dirtySectionsBefore,
                    walletBackup, pendingBackup, hadPendingFrom ? prevFrom : null);
            }
            catch (Exception rollbackException) when (rollbackException is not OperationCanceledException)
            {
                throw new RollbackFailedException(originalException, rollbackException);
            }
            throw;
        }

        var events = ecs.DrainSimulationEvents(playerId);
        CollectWorldAnnouncements(playerId, events);
        var logs = events.Count == 0 ? null : SimulationLogMapper.ToLogEvents(events, gameData,
            _logs.GetOrAdd(playerId, static _ => new PlayerLogBuffer(LogBufferCapacity)), LogBufferCapacity);
        return new(logs, simulation, flushed);
    }

    private void ClearBufferingState(Guid playerId)
    {
        _pendingSimulationDeltas.TryRemove(playerId, out _);
        _pendingSimulationFromAt.TryRemove(playerId, out _);
        _lastCheckpointSimAt.TryRemove(playerId, out _);
        _lastCheckpointWallAt.TryRemove(playerId, out _);
        _lastPersistedStateVersion.TryRemove(playerId, out _);
        _needsInitialOnlineAudit.TryRemove(playerId, out _);
    }

    private void MarkCheckpointSynced(Guid playerId, PlayerRuntimeSnapshot snapshot)
    {
        AdvancePersistedVersionFloor(playerId, snapshot.StateVersion);
        _lastCheckpointSimAt[playerId] = snapshot.LastSimulatedAt;
        _lastCheckpointWallAt[playerId] = DateTimeOffset.UtcNow;
    }

    private void AdvancePersistedVersionFloor(Guid playerId, long stateVersion) =>
        _lastPersistedStateVersion.AddOrUpdate(playerId, stateVersion, (_, existing) => Math.Max(existing, stateVersion));

    private static bool IsAmbiguousPersistenceError(Exception ex) =>
        ex is OperationCanceledException or TimeoutException or EndOfStreamException or Npgsql.NpgsqlException;

    private bool HasPendingSimulationDeltas(Guid playerId)
        => _pendingSimulationDeltas.TryGetValue(playerId, out var map) && map.Count > 0;

    private Server.Clean.AssetDelta[] PeekPendingSimulationDeltas(Guid playerId, out DateTimeOffset fromAt)
    {
        fromAt = _pendingSimulationFromAt.TryGetValue(playerId, out var savedFrom)
            ? savedFrom
            : (_loaded.TryGetValue(playerId, out var loaded) ? loaded.LastSimulatedAt : _simulationClock.UtcNow);
        if (!_pendingSimulationDeltas.TryGetValue(playerId, out var map) || map.Count == 0)
            return [];
        return map
            .Where(pair => Math.Abs(pair.Value) > 1e-12)
            .Select(pair => new Server.Clean.AssetDelta(playerId, pair.Key.ItemId.Value, pair.Key.Variant, pair.Value))
            .ToArray();
    }

    private void ClearPendingSimulationDeltas(Guid playerId)
    {
        if (_pendingSimulationDeltas.TryGetValue(playerId, out var map)) map.Clear();
        _pendingSimulationFromAt.TryRemove(playerId, out _);
    }

    private static Server.Clean.AssetDelta[] MergeSimulationDeltas(Guid playerId,
        Server.Clean.AssetDelta[] buffered, IReadOnlyList<Domain.Economy.AssetDelta>? liveDeltas)
    {
        if (buffered.Length == 0 && (liveDeltas is null || liveDeltas.Count == 0)) return [];
        var merged = new Dictionary<(Guid PlayerId, string AssetId, string Variant), double>();
        foreach (var delta in buffered)
        {
            var key = (delta.PlayerId, delta.AssetId, delta.Variant);
            merged[key] = merged.GetValueOrDefault(key) + delta.Delta;
        }
        if (liveDeltas is not null)
        {
            foreach (var delta in liveDeltas)
            {
                var key = (delta.PlayerId.Value, delta.Asset.ItemId.Value, delta.Asset.Variant);
                merged[key] = merged.GetValueOrDefault(key) + delta.QuantityDelta;
            }
        }
        return merged
            .Where(pair => Math.Abs(pair.Value) > 1e-12)
            .Select(pair => new Server.Clean.AssetDelta(pair.Key.PlayerId, pair.Key.AssetId, pair.Key.Variant, pair.Value))
            .ToArray();
    }

    private void RestoreBufferingForRollback(
        Guid playerId,
        PlayerRuntimeSnapshot before,
        PlayerDirtyCheckpoint dirtyBefore,
        Dictionary<AssetKey, AssetBalanceRecord> walletBackup,
        Dictionary<AssetKey, double> pendingBackup,
        DateTimeOffset? pendingFromBackup)
    {
        _wallets[playerId] = new Dictionary<AssetKey, AssetBalanceRecord>(walletBackup);
        _pendingSimulationDeltas[playerId] = new Dictionary<AssetKey, double>(pendingBackup);
        if (pendingFromBackup is { } fromAt && pendingBackup.Count > 0)
            _pendingSimulationFromAt[playerId] = fromAt;
        else
            _pendingSimulationFromAt.TryRemove(playerId, out _);
        RestoreUncommittedPlayer(playerId, before, dirtyBefore);
    }

    private static DuelPlaybackState? GetActiveDuelPlayback(PlayerRuntimeSnapshot snapshot)
    {
        var activeDuelId = snapshot.State.Duel.ActiveDuelId;
        var duel = snapshot.State.Actions.Count > 0 ? snapshot.State.Actions[0].Expedition?.Duel : null;
        return duel is not null && !duel.Resolved && activeDuelId == duel.DuelId ? duel : null;
    }

    /// <summary>
    /// 判定角色当前是否处于战斗中（含活跃 PVP 斗法、单人/组队讨伐与秘境副本的战斗行动或进行中远征）。
    /// 仅加入队伍但未执行战斗行动（如待命、采集、制造、赶路）时不视为战斗中。
    /// </summary>
    private bool IsPlayerInCombat(PlayerRuntimeSnapshot snapshot)
    {
        if (snapshot.State.Duel.ActiveDuelId is not null || GetActiveDuelPlayback(snapshot) is not null)
            return true;
        var actions = snapshot.State.Actions;
        if (actions.Count == 0) return false;
        var first = actions[0];
        if (first.Expedition is not null) return true;
        if (gameData.Actions.TryGet(first.Intent.ActionId, out var firstDef)
            && (firstDef.Kind == ActionKind.Combat || firstDef.ExecutionKind == ActionExecutionKind.CombatEncounter))
            return true;
        for (var i = 1; i < actions.Count; i++)
        {
            if (actions[i].Expedition is not null) return true;
        }
        return false;
    }

    private async ValueTask TryRecordLifecycleAuditAsync(Guid playerId, PlayerRuntimeSnapshot snapshot,
        bool isOnline, DateTimeOffset occurredAt, CancellationToken cancellationToken)
    {
        if (lifecycleAudit is null) return;
        try
        {
            var accountId = snapshot.State.AccountId.Value;
            var nodeId = snapshot.State.World.NodeId;
            if (isOnline)
            {
                // Online 已生效，必须让握手接收收尾责任；此时断开请求只应取消后续网络操作。
                using var auditDeadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
                await lifecycleAudit.RecordOnlineAsync(playerId, accountId, snapshot.DisplayName, nodeId, occurredAt, auditDeadline.Token).ConfigureAwait(false);
            }
            else
                await lifecycleAudit.RecordOfflineAsync(playerId, accountId, snapshot.DisplayName, nodeId, occurredAt, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception) when (isOnline || exception is not OperationCanceledException)
        {
            _logger.LogWarning(exception, "玩家上下线白名单审计落库失败 player={PlayerId} isOnline={IsOnline}", playerId, isOnline);
        }
    }

    private async ValueTask TryRecordDuelCompletionAsync(Guid viewerPlayerId, PlayerRuntimeSnapshot beforeSnapshot,
        DuelPlaybackState duelBefore, bool forfeited, DateTimeOffset occurredAt, CancellationToken cancellationToken)
    {
        if (duelLogs is null) return;
        if (_recordedDuels.Count > 4096) _recordedDuels.Clear();
        if (!_recordedDuels.TryAdd(duelBefore.DuelId, occurredAt)) return;
        try
        {
            _ = Guid.TryParse(duelBefore.OpponentPlayerId, out var opponentId);
            Guid initiatorId, targetId;
            string initiatorName, targetName, nodeId;
            double initiatorPower, targetPower, duration;
            IReadOnlyList<DuelStagedItem> initiatorStaged, targetStaged;
            if (_activeDuels.TryRemove(duelBefore.DuelId, out var meta))
            {
                initiatorId = meta.InitiatorPlayerId;
                initiatorName = meta.InitiatorName;
                initiatorPower = meta.InitiatorPower;
                targetId = meta.TargetPlayerId;
                targetName = meta.TargetName;
                targetPower = meta.TargetPower;
                nodeId = meta.NodeId;
                duration = meta.DurationSeconds;
                initiatorStaged = meta.InitiatorStaged;
                targetStaged = meta.TargetStaged;
            }
            else if (duelBefore.ViewerIsInitiator)
            {
                initiatorId = viewerPlayerId;
                initiatorName = beforeSnapshot.DisplayName;
                targetId = opponentId;
                targetName = duelBefore.OpponentName;
                initiatorPower = 0;
                targetPower = 0;
                nodeId = beforeSnapshot.State.World.NodeId;
                duration = duelBefore.DurationSeconds;
                initiatorStaged = duelBefore.SelfStagedSnapshot;
                targetStaged = duelBefore.OpponentStagedSnapshot;
            }
            else
            {
                initiatorId = opponentId;
                initiatorName = duelBefore.OpponentName;
                targetId = viewerPlayerId;
                targetName = beforeSnapshot.DisplayName;
                initiatorPower = 0;
                targetPower = 0;
                nodeId = beforeSnapshot.State.World.NodeId;
                duration = duelBefore.DurationSeconds;
                initiatorStaged = duelBefore.OpponentStagedSnapshot;
                targetStaged = duelBefore.SelfStagedSnapshot;
            }

            string outcome;
            Guid? winnerPlayerId;
            if (forfeited)
            {
                if (duelBefore.ViewerIsInitiator)
                {
                    outcome = "target_win";
                    winnerPlayerId = targetId;
                }
                else
                {
                    outcome = "initiator_win";
                    winnerPlayerId = initiatorId;
                }
            }
            else if (duelBefore.ViewerOutcome == CombatOutcome.Draw)
            {
                outcome = "draw";
                winnerPlayerId = null;
            }
            else if ((duelBefore.ViewerOutcome == CombatOutcome.PlayerWon && duelBefore.ViewerIsInitiator)
                     || (duelBefore.ViewerOutcome == CombatOutcome.EnemyWon && !duelBefore.ViewerIsInitiator))
            {
                outcome = "initiator_win";
                winnerPlayerId = initiatorId;
            }
            else
            {
                outcome = "target_win";
                winnerPlayerId = targetId;
            }

            static IReadOnlyList<DuelItemDeltaEntry> ToEntries(IReadOnlyList<DuelStagedItem> items) =>
                items.GroupBy(item => item.ItemId, StringComparer.Ordinal)
                    .Select(group => new DuelItemDeltaEntry(group.Key, group.Sum(item => item.Quantity)))
                    .Where(entry => entry.Quantity > 0)
                    .ToArray();

            IReadOnlyList<DuelItemDeltaEntry> initiatorGains = [];
            IReadOnlyList<DuelItemDeltaEntry> initiatorLosses = [];
            IReadOnlyList<DuelItemDeltaEntry> targetGains = [];
            IReadOnlyList<DuelItemDeltaEntry> targetLosses = [];
            if (outcome == "initiator_win")
            {
                initiatorGains = ToEntries(targetStaged);
                targetLosses = initiatorGains;
            }
            else if (outcome == "target_win")
            {
                targetGains = ToEntries(initiatorStaged);
                initiatorLosses = targetGains;
            }

            await duelLogs.RecordAsync(new DuelLogEntry(
                duelBefore.DuelId,
                initiatorId, initiatorName, initiatorPower,
                targetId, targetName, targetPower,
                nodeId, winnerPlayerId, outcome, forfeited,
                initiatorGains, initiatorLosses, targetGains, targetLosses,
                duration, occurredAt), cancellationToken).ConfigureAwait(false);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            _logger.LogWarning(exception, "PVP 斗法收益日志落库失败 duelId={DuelId}", duelBefore.DuelId);
        }
    }

    private sealed record ActiveDuelMetadata(
        string DuelId,
        Guid InitiatorPlayerId,
        string InitiatorName,
        double InitiatorPower,
        Guid TargetPlayerId,
        string TargetName,
        double TargetPower,
        string NodeId,
        double DurationSeconds,
        IReadOnlyList<DuelStagedItem> InitiatorStaged,
        IReadOnlyList<DuelStagedItem> TargetStaged);

    private static bool HasActiveTribulation(PlayerAggregateState state, GameDataCatalog gameData)
    {
        for (var i = 0; i < state.Actions.Count; i++)
        {
            if (gameData.Actions.TryGet(state.Actions[i].Intent.ActionId, out var def)
                && def.ExecutionKind == ActionExecutionKind.Tribulation)
                return true;
        }
        return false;
    }

    private PlayerRuntimeSnapshot ToSnapshot(EcsPlayerSnapshot snapshot)
        => new(snapshot.PlayerId, snapshot.State.AccountId.Value.ToString("D"), snapshot.State.DisplayName,
            snapshot.State.StateVersion, snapshot.State.LastSimulatedAt, snapshot.State, snapshot.State.Actions.Count,
            snapshot.Assets.Select(item => new AssetBalanceRecord(snapshot.PlayerId, item.Key.ItemId.Value,
                item.Key.Variant, item.Value, _wallets[snapshot.PlayerId].GetValueOrDefault(item.Key)?.Version ?? 0)).ToArray());
}
