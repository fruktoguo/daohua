using Server.Clean.Social;

namespace Server.Clean;

/// <summary>
/// 在线断线宽限注册表（总纲18 §14.3）：拥有会话的连接断开后登记到期收尾，
/// 宽限内在线位与实体常驻、按在线实时推进；到期执行「注销在线位 → 离线落盘与留驻裁决 → 触发 Expired」。
/// 宽限时长为 0 时断开即同步收尾；优雅停机立即收尾全部在途条目。
/// </summary>
public sealed class DisconnectGraceRegistry : IHostedService
{
    private readonly OnlinePresenceRegistry _presence;
    private readonly IPlayerRuntime _runtime;
    private readonly IPlayerSimulationClock _clock;
    private readonly ServerOptions _options;
    private readonly ILogger<DisconnectGraceRegistry> _logger;
    /// <summary>在途宽限条目：同一玩家至多一条，最新登记以原子替换为准。</summary>
    private readonly ConcurrentDictionary<Guid, Entry> _entries = new();
    private volatile bool _stopping;

    /// <summary>初始化断线宽限注册表，关联在线存在感、玩家运行时、模拟时钟与配置项。</summary>
    public DisconnectGraceRegistry(OnlinePresenceRegistry presence, IPlayerRuntime runtime,
        IPlayerSimulationClock clock, ServerOptions options, ILogger<DisconnectGraceRegistry> logger)
    {
        _presence = presence;
        _runtime = runtime;
        _clock = clock;
        _options = options;
        _logger = logger;
    }

    /// <summary>到期收尾完成（含失败已记录并交由刷盘轨道重试）后触发；供组队常驻成员等组件重对账。</summary>
    public event Func<Guid, ValueTask>? Expired;

    /// <summary>判断指定玩家当前是否处于断线宽限待到期或收尾途中。</summary>
    public bool Contains(Guid playerId) => playerId != Guid.Empty && _entries.ContainsKey(playerId);

    /// <summary>获取当前全部处于断线宽限期（含收尾途中）的玩家 ID 快照。</summary>
    public IReadOnlyList<Guid> SnapshotPlayerIds() => _entries.Keys.ToArray();

    /// <summary>
    /// 登记一条断线宽限：宽限大于 0 时登记定时到期并立即返回，等于 0 时内联执行到期收尾并等待完成。
    /// 同一玩家重复登记以最新为准：先取消旧条目，已在执行的旧收尾等待其完成后再登记。
    /// </summary>
    /// <param name="playerId">断线玩家 ID。</param>
    /// <param name="disconnectedAt">真实断线时刻；到期落盘时作为离线锚点。</param>
    public async ValueTask ScheduleAsync(Guid playerId, DateTimeOffset disconnectedAt)
    {
        if (_stopping || _options.OfflineGrace <= TimeSpan.Zero)
        {
            await RunTeardownAsync(playerId, disconnectedAt).ConfigureAwait(false);
            return;
        }
        // 先取消旧条目：未触发的定时作废，已触发的收尾等它完成，保证新旧收尾串行。
        while (true)
        {
            await CancelAsync(playerId, CancellationToken.None).ConfigureAwait(false);
            if (_stopping)
            {
                await RunTeardownAsync(playerId, disconnectedAt).ConfigureAwait(false);
                return;
            }
            var entry = new Entry(playerId, disconnectedAt);
            if (_entries.TryAdd(playerId, entry))
            {
                if (_stopping)
                {
                    var runInline = false;
                    Task? runningCompletion = null;
                    lock (entry)
                    {
                        if (entry.State == EntryState.Pending)
                        {
                            entry.State = EntryState.Cancelled;
                            _entries.TryRemove(new KeyValuePair<Guid, Entry>(playerId, entry));
                            runInline = true;
                        }
                        else if (entry.State == EntryState.Tearing)
                        {
                            runningCompletion = entry.Completion;
                        }
                    }
                    if (runInline)
                    {
                        entry.Timer.Dispose();
                        await RunTeardownAsync(playerId, disconnectedAt).ConfigureAwait(false);
                    }
                    else if (runningCompletion is not null)
                    {
                        await runningCompletion.ConfigureAwait(false);
                    }
                    return;
                }
                _ = RunTimerAsync(entry);
                return;
            }
            // 并发登记竞态：最新登记为准，取消对方条目后重试。
        }
    }

    /// <summary>
    /// 取消尚未触发的宽限定时；若到期收尾已在执行则等待其完成后返回（收尾不可中断）。
    /// 新连接在装载前取消宽限；若未成功接管，返回的原断线时刻仍可用于恢复宽限。
    /// </summary>
    public async ValueTask<DateTimeOffset?> CancelAsync(Guid playerId, CancellationToken cancellationToken = default)
    {
        DateTimeOffset? disconnectedAt = null;
        while (_entries.TryGetValue(playerId, out var entry))
        {
            CancellationTokenSource? timer = null;
            Task? completion = null;
            lock (entry)
            {
                switch (entry.State)
                {
                    case EntryState.Pending:
                        disconnectedAt = entry.DisconnectedAt;
                        entry.State = EntryState.Cancelled;
                        timer = entry.Timer;
                        _entries.TryRemove(new KeyValuePair<Guid, Entry>(playerId, entry));
                        break;
                    case EntryState.Tearing:
                        completion = entry.Completion;
                        break;
                    default:
                        return disconnectedAt;
                }
            }
            timer?.Cancel();
            if (completion is not null)
            {
                // 调用方取消只解除等待，不中断收尾；条目由收尾自身移除。
                await completion.WaitAsync(cancellationToken).ConfigureAwait(false);
                _entries.TryRemove(new KeyValuePair<Guid, Entry>(playerId, entry));
            }
            if (completion is null) return disconnectedAt;
        }
        return disconnectedAt;
    }

    /// <inheritdoc />
    public Task StartAsync(CancellationToken cancellationToken) => Task.CompletedTask;

    /// <summary>优雅停机：立即执行全部尚未触发条目的到期收尾（锚点仍为各自断线时刻），并等待全部完成。</summary>
    public async Task StopAsync(CancellationToken cancellationToken)
    {
        _stopping = true;
        var completions = new List<Task>();
        var pendingEntries = new List<Entry>();
        var timers = new List<CancellationTokenSource>();
        foreach (var entry in _entries.Values)
        {
            Task? completion = null;
            lock (entry)
            {
                switch (entry.State)
                {
                    case EntryState.Pending:
                        entry.State = EntryState.Tearing;
                        timers.Add(entry.Timer);
                        entry.EnsureTeardownCompletion();
                        pendingEntries.Add(entry);
                        completion = entry.Completion;
                        break;
                    case EntryState.Tearing:
                        completion = entry.Completion;
                        break;
                }
            }
            if (completion is not null) completions.Add(completion);
        }
        foreach (var timer in timers) timer.Cancel();
        // 在锁外派发异步收尾，避免持有 entry 锁同步跑进 OnlinePresenceRegistry / 订阅者引发锁重入死锁。
        foreach (var entry in pendingEntries)
            _ = RunTeardownAndCleanupAsync(entry);
        await Task.WhenAll(completions).ConfigureAwait(false);
    }

    private async Task RunTimerAsync(Entry entry)
    {
        try
        {
            // 到期时刻 = 断线时刻 + 宽限；登记时已过期（异常断线补登记）立即收尾。
            var remaining = entry.DisconnectedAt + _options.OfflineGrace - _clock.UtcNow;
            if (remaining > TimeSpan.Zero) await Task.Delay(remaining, entry.Timer.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            return;
        }
        lock (entry)
        {
            if (entry.State != EntryState.Pending) return;
            entry.State = EntryState.Tearing;
            entry.EnsureTeardownCompletion();
        }
        await RunTeardownAndCleanupAsync(entry).ConfigureAwait(false);
    }

    private async Task RunTeardownAndCleanupAsync(Entry entry)
    {
        try { await RunTeardownAsync(entry.PlayerId, entry.DisconnectedAt).ConfigureAwait(false); }
        finally
        {
            _entries.TryRemove(new KeyValuePair<Guid, Entry>(entry.PlayerId, entry));
            entry.SignalCompleted();
        }
    }

    /// <summary>到期收尾固定顺序：注销在线位 → 按断线时刻落盘并裁决留驻 → 触发订阅；逐段记录异常不中断后续步骤。</summary>
    private async Task RunTeardownAsync(Guid playerId, DateTimeOffset disconnectedAt)
    {
        try
        {
            var expiry = _runtime.TryGetLoaded(playerId)?.State.Settings.MonthlyCardExpiresAtUnixSeconds;
            await _presence.UnregisterAsync(playerId, disconnectedAt, monthlyCardExpiry: expiry).ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "断线宽限收尾：在线存在感注销失败 playerId={PlayerId}", playerId);
        }
        try
        {
            // 落盘或卸载失败时实体与脏标记保留，由刷盘轨道重试。
            await _runtime.RemoveAsync(playerId, flush: true, offlineSince: disconnectedAt, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception exception)
        {
            _logger.LogError(exception, "断线宽限收尾：玩家离线落盘或卸载失败 playerId={PlayerId}", playerId);
        }
        await AsyncEventDispatch.InvokeEachAsync(
            Expired, playerId, _logger, $"断线宽限收尾：Expired 订阅者异常 playerId={playerId:D}").ConfigureAwait(false);
    }

    private enum EntryState
    {
        Pending,
        Tearing,
        Cancelled
    }

    private sealed class Entry(Guid playerId, DateTimeOffset disconnectedAt)
    {
        public readonly Guid PlayerId = playerId;
        public readonly DateTimeOffset DisconnectedAt = disconnectedAt;
        public readonly CancellationTokenSource Timer = new();
        private readonly TaskCompletionSource _completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public EntryState State = EntryState.Pending;
        public Task? Completion { get; private set; }

        public void EnsureTeardownCompletion() => Completion ??= _completion.Task;
        public void SignalCompleted() => _completion.TrySetResult();
    }
}
