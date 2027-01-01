using Domain.Persistence;
using Domain.Simulation;
using Protocol;
using System.Globalization;

namespace Server.Clean;

/// <summary>
/// 玩家业务模拟时钟。默认绑定系统 UTC；基准实验可通过 DAOHUA_BENCH_SIMULATION_TARGET
/// 固定推进截止时间。租约、会话安全超时和数据库时间戳不使用此时钟。
/// </summary>
public interface IPlayerSimulationClock
{
    /// <summary>当前业务模拟时刻（UTC）；确定性模式下只随 <see cref="AdvanceTo"/> 前进。</summary>
    DateTimeOffset UtcNow { get; }
    /// <summary>是否为基准实验的确定性时钟：true 时模拟时刻与真实墙钟脱钩，必须显式推进。</summary>
    bool IsDeterministic { get; }
    /// <summary>把确定性模拟时钟推进到目标时刻；禁止倒退，非确定性模式调用抛异常。</summary>
    void AdvanceTo(DateTimeOffset target);
}

/// <summary>
/// <see cref="IPlayerSimulationClock"/> 的双模实现：非确定性模式直读系统 UTC；
/// 确定性模式把目标时刻保存在原子字段中，由基准端点显式推进，供在线/离线补算严格对齐。
/// </summary>
public sealed class PlayerSimulationClock : IPlayerSimulationClock
{
    private long _utcTicks;

    private PlayerSimulationClock(DateTimeOffset utcNow, bool isDeterministic)
    {
        _utcTicks = utcNow.UtcTicks;
        IsDeterministic = isDeterministic;
    }

    /// <inheritdoc />
    public DateTimeOffset UtcNow => IsDeterministic
        ? new DateTimeOffset(Interlocked.Read(ref _utcTicks), TimeSpan.Zero)
        : DateTimeOffset.UtcNow;
    /// <inheritdoc />
    public bool IsDeterministic { get; }

    /// <inheritdoc />
    public void AdvanceTo(DateTimeOffset target)
    {
        if (!IsDeterministic) throw new InvalidOperationException("当前服务没有启用基准模拟时钟。");
        var ticks = target.ToUniversalTime().UtcTicks;
        while (true)
        {
            var current = Interlocked.Read(ref _utcTicks);
            if (ticks < current) throw new InvalidOperationException("基准模拟时钟不能倒退。");
            if (Interlocked.CompareExchange(ref _utcTicks, ticks, current) == current) return;
        }
    }

    /// <summary>
    /// 按环境变量装配：DAOHUA_BENCH_SIMULATION_TARGET 存在则创建固定起点的确定性时钟，
    /// 否则回退系统 UTC；值非 ISO-8601 UTC 时 fail-fast 抛异常。
    /// </summary>
    public static PlayerSimulationClock FromEnvironment()
    {
        var value = Environment.GetEnvironmentVariable("DAOHUA_BENCH_SIMULATION_TARGET");
        if (string.IsNullOrWhiteSpace(value)) return new(DateTimeOffset.UtcNow, false);
        if (!DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed))
            throw new InvalidOperationException("DAOHUA_BENCH_SIMULATION_TARGET 必须是 ISO-8601 UTC 时间。");
        return new(parsed.ToUniversalTime(), true);
    }
}

/// <summary>
/// 玩家运行时宿主边界。HTTP、WebSocket 和运维只依赖这组消息型操作，
/// 由全局唯一的 ECS 世界适配器提供实现。
/// </summary>
public interface IPlayerRuntime : IAsyncDisposable
{
    /// <summary>当前驻留内存的已加载玩家实体数。</summary>
    int LoadedCount { get; }
    /// <summary>统计指定地图节点当前开启了斗法并且正在战斗的队伍总数（包含勾选斗法的单人战斗单位与组队讨伐会话，每队计 1）。</summary>
    int CountNodeDuelCombatTeams(string? nodeId) => 0;
    /// <summary>按难度区间 [默认, T1~T3, T4~T5] 统计指定地图节点当前开启了斗法并且正在战斗的队伍总数。</summary>
    int[] CountNodeDuelCombatTeamsByBracket(string? nodeId) => [0, 0, 0];
    /// <summary>玩家快照推进后向订阅者（WebSocket 推送）回调；始终在玩家写锁外触发。</summary>
    event Func<PlayerRuntimeSnapshot, ValueTask>? SnapshotUpdated;
    /// <summary>一批战报日志产生后向订阅者回调；同样在玩家写锁外触发。</summary>
    event Func<Guid, IReadOnlyList<LogEventDto>, ValueTask>? LogBatchEmitted;
    /// <summary>装载玩家到内存：读取持久化状态并补算离线欠债；不改变在线状态，玩家不存在抛异常。</summary>
    ValueTask<PlayerRuntimeSnapshot> LoadAsync(Guid playerId, CancellationToken cancellationToken = default);
    /// <summary>
    /// 真实连接建立（WebSocket 握手）：装载并补算离线欠债后把在线状态置为 Online、清空离线锚点。
    /// 在线状态只由本方法与 <see cref="RemoveAsync"/> 驱动；强拉离线玩家的业务变更通道不受影响。
    /// </summary>
    ValueTask<PlayerRuntimeSnapshot> AttachConnectionAsync(Guid playerId, CancellationToken cancellationToken = default);
    /// <summary>读取已加载玩家的最新快照；未加载返回 null（不触发装载，供估值等只读旁路）。</summary>
    PlayerRuntimeSnapshot? TryGetLoaded(Guid playerId);
    /// <summary>
    /// 执行一条玩家领域命令：单写者串行入口，含幂等回执、乐观版本校验与持久化提交。
    /// 失败不抛异常而以 <see cref="PlayerCommandResult"/> 错误码返回（领域违例、所有权丢失等）。
    /// </summary>
    ValueTask<PlayerCommandResult> ExecuteAsync(Guid playerId, string command, JsonElement payload, long expectedStateVersion, Guid requestId, CancellationToken cancellationToken = default);
    /// <summary>把该玩家脏分段写入 durable 刷盘队列；force 跳过分段脏龄去抖立即写。</summary>
    ValueTask FlushAsync(Guid playerId, bool force, CancellationToken cancellationToken = default);
    /// <summary>并发刷新全部已加载玩家的脏分段；任一失败聚合抛出，不静默。</summary>
    ValueTask FlushAllAsync(bool force, CancellationToken cancellationToken = default);
    /// <summary>统一推进全部已加载玩家模拟到 target（UTC）并逐玩家提交持久化与推送。</summary>
    ValueTask AdvanceAllAsync(DateTimeOffset target, CancellationToken cancellationToken = default);
    /// <summary>下一次需要全量推进的最早到期时刻（UTC）；null 表示无待结算行动，后台可空转。</summary>
    DateTimeOffset? NextAdvanceBoundaryUtc { get; }
    /// <summary>flush 为 true 时先转离线并强制落盘；传入真实断线时刻时，仍在离线挂机期限内的个人斗法行动可继续留驻。
    /// offlineSince 为 null 时强制卸载，若需要新记离线锚点则使用当前模拟时刻。</summary>
    ValueTask RemoveAsync(Guid playerId, bool flush, DateTimeOffset? offlineSince, CancellationToken cancellationToken = default);
    /// <summary>
    /// 强制将玩家转为彻底离线（同设备切号下线场景）：在单写者门内结清截至 <paramref name="now"/> 的已有收益，
    /// 写入已越过离线上限的封顶锚点、强刷落盘并强制卸载归还租约（不保留离线斗法留驻），行动队列配置保持不变。
    /// </summary>
    ValueTask ForceCompletelyOfflineAsync(Guid playerId, DateTimeOffset now, CancellationToken cancellationToken = default)
        => ValueTask.CompletedTask;
    /// <summary>
    /// 跨实体裁决变更通道（组队讨伐开打/散场等社交仲裁，总纲 §21.13）：
    /// 在玩家单写者门内装载（如需）并执行聚合变更——标脏纳入刷盘轨道、刷新驻留快照、
    /// 版本推进时向订阅者广播快照；不走命令回执/幂等语义，仅供服务端仲裁组件调用。
    /// </summary>
    ValueTask<PlayerRuntimeSnapshot> MutateOwnedAsync(Guid playerId, Action<PlayerAggregate> mutate, CancellationToken cancellationToken = default);
    /// <summary>玩家战报回放缓冲的当前快照；仅进程内存，供断线重连补齐日志。</summary>
    IReadOnlyList<LogEventDto> GetRecentLogEvents(Guid playerId);
    /// <summary>全部已加载玩家快照的稳定排序副本；供批量推进度量与运维旁路读取。</summary>
    ValueTask<IReadOnlyList<PlayerRuntimeSnapshot>> GetLoadedSnapshotsAsync(CancellationToken cancellationToken = default);
    /// <summary>外部入账（如邮件领奖）提交后重读在线玩家钱包并立刻向 WebSocket 订阅者推送资产差量，不推进领域存档版本号。</summary>
    ValueTask ReloadWalletAndNotifyAsync(Guid playerId, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
    /// <summary>同步月卡到期时刻到已加载的在线玩家 ECS 内存态（供 Ops 直发后热更新 72h 离线上限并推快照）。</summary>
    ValueTask SyncMonthlyCardExpiryAsync(Guid playerId, DateTimeOffset expiresAt, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
    /// <summary>释放因纯 HTTP 或运维端点在无 WebSocket 在线连接时临时装载进内存的离线玩家实体与运行时租约。</summary>
    ValueTask UnloadTransientOfflineIfNeededAsync(Guid playerId, bool wasLoaded, CancellationToken cancellationToken = default) => ValueTask.CompletedTask;
    /// <summary>
    /// 在玩家单写者门闸内核实指定特质觉醒请求是否已落账：
    /// 已落账或已有回执返回 true；门闸排空且无未决围栏时确认未落账返回 false；围栏恢复失败抛异常。
    /// </summary>
    ValueTask<bool> IsTraitAwakeningConfirmedAsync(Guid playerId, Guid requestId, CancellationToken cancellationToken = default) => ValueTask.FromResult(false);
}

/// <summary>跨宿主共用的运行时快照载荷。</summary>
public sealed record PlayerRuntimeSnapshot(
    Guid PlayerId,
    string AccountId,
    string DisplayName,
    long StateVersion,
    DateTimeOffset LastSimulatedAt,
    PlayerAggregateState State,
    int QueuedActionCount,
    IReadOnlyList<AssetBalanceRecord> Assets,
    IReadOnlySet<PlayerSectionKind>? TouchedSections = null,
    bool? WireAttributesChanged = null)
{
    // 钱包在玩家门内随快照采集，离开门后的异步投递顺序不可靠。仅进程内比较，with 投影保留原采集序。
    private static long _nextWalletCapture;
    internal long WalletCapture { get; } = Interlocked.Increment(ref _nextWalletCapture);
}

/// <summary>跨宿主共用的命令回执载荷。</summary>
public sealed record PlayerCommandResult(
    bool Success,
    string Code,
    string Message,
    PlayerRuntimeSnapshot Snapshot,
    SimulationResult? Simulation = null,
    IReadOnlyList<LogEventDto>? LogEvents = null,
    object? Data = null);
