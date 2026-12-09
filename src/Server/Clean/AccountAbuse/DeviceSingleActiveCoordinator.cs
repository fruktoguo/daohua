// ==============================================================================
// 文件名称: DeviceSingleActiveCoordinator.cs
// 主要职责: 同设备单活限制协调器——当同一设备登录或握手进入新账号时，强制将同设备下其余
//           处于在线、断线宽限或离线挂机状态的账号踢下线并转为「彻底离线」（停止后续离线挂机），
//           同时维护跨 HTTP 重定向到 WebSocket HelloAck 的一次性被下线提示缓存。
// ==============================================================================

using System.Collections.Concurrent;
using Domain.Player;
using Protocol;
using Server.Clean.Social;

namespace Server.Clean.AccountAbuse;

/// <summary>
/// 同设备单活限制协调器：保证同一设备同一时刻至多 1 个账号处于在线或离线挂机状态。
/// </summary>
public sealed class DeviceSingleActiveCoordinator(
    PostgresAccountRiskRepository risk,
    SessionRegistry sessions,
    DisconnectGraceRegistry grace,
    OnlinePresenceRegistry presence,
    IPlayerRuntime runtime,
    SocialRuntime social,
    IPlayerSimulationClock simulationClock,
    ILogger<DeviceSingleActiveCoordinator> logger)
{
    /// <summary>同设备切号强制下线的协议错误码（禁止自动重连的关闭码沿用 4006）。</summary>
    public const string DeviceAccountSwitchedErrorCode = "DEVICE_ACCOUNT_SWITCHED";
    /// <summary>同设备切号强制下线的 WebSocket 关闭码（前端禁止自动重连）。</summary>
    public const int DeviceAccountSwitchedCloseCode = 4006;
    private const string SwitchedCloseMessage = "当前设备已登录其他账号，本账号已下线并停止离线挂机。";
    private static readonly TimeSpan PendingNoticeTtl = TimeSpan.FromMinutes(5);
    private static readonly TimeSpan TeardownTimeout = TimeSpan.FromSeconds(15);

    private readonly RefCountedGateMap<string> _deviceGates = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<Guid, PendingNoticeEntry> _pendingNotices = new();
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<Guid, byte>> _devicePlayers = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<Guid, string> _playerLastDevice = new();

    private sealed record PendingNoticeEntry(IReadOnlyList<EvictedDeviceAccountDto> Accounts, DateTimeOffset ExpiresAt);

    /// <summary>同设备握手/登录互斥门锁租约（允许跨 EnforceAsync 与 WebSocket 准入登记整体持有，彻底消除并发 Hello TOCTOU）。</summary>
    public readonly struct DeviceGateScope(RefCountedGateMap<string>.Releaser? releaser) : IDisposable
    {
        /// <summary>当前租约是否实际持有了同设备互斥门锁。</summary>
        public bool IsAcquired => releaser.HasValue;
        /// <summary>释放同设备互斥门锁。</summary>
        public void Dispose() => releaser?.Dispose();
    }

    /// <summary>判断当前策略是否启用了同设备单活限制。</summary>
    public static bool IsEnabled(AccountRiskPolicy policy)
        => policy.Enabled && policy.Modules.Any(item => item.Id == "onlineDeviceQuota" && item.Enabled);

    /// <summary>
    /// 获取同设备单活互斥门锁租约，供 WebSocket 握手在 <see cref="EnforceAsync"/> 至准入登记完成全区间持有。
    /// </summary>
    public async ValueTask<DeviceGateScope> AcquireDeviceGateAsync(
        AccountRiskSignals? signals,
        string? quotaDeviceKey,
        AccountRiskPolicy policy,
        CancellationToken cancellationToken = default)
    {
        if (!IsEnabled(policy)) return default;
        var lockKey = ResolveLockKey(signals, NormalizeKey(quotaDeviceKey));
        if (lockKey is null) return default;
        var lease = await _deviceGates.AcquireAsync(lockKey, cancellationToken).ConfigureAwait(false);
        return new DeviceGateScope(lease);
    }

    /// <summary>在进程内登记当前设备最近通过登录或握手准入的活跃角色，用于覆盖尚未刷入 player_projection 或处于断线宽限期的同设备账号。</summary>
    public void TrackDevicePlayer(
        AccountRiskSignals? signals,
        string? quotaDeviceKey,
        AccountRiskPolicy policy,
        Guid playerId)
    {
        if (playerId == Guid.Empty || !IsEnabled(policy)) return;
        var lockKey = ResolveLockKey(signals, NormalizeKey(quotaDeviceKey));
        if (lockKey is null) return;
        if (_playerLastDevice.TryGetValue(playerId, out var previousLockKey)
            && !string.Equals(previousLockKey, lockKey, StringComparison.Ordinal)
            && _devicePlayers.TryGetValue(previousLockKey, out var previousSet))
        {
            previousSet.TryRemove(playerId, out _);
            if (previousSet.IsEmpty)
                _devicePlayers.TryRemove(KeyValuePair.Create(previousLockKey, previousSet));
        }
        var set = _devicePlayers.GetOrAdd(lockKey, static _ => new ConcurrentDictionary<Guid, byte>());
        set[playerId] = 0;
        _playerLastDevice[playerId] = lockKey;
    }

    /// <summary>
    /// 在登录或握手时执行同设备活跃上限检查：按全局上限与设备/账号白名单特例计算有效上限 N，
    /// 保留最近活跃的 N-1 个同设备其他账号，将其余超额账号踢下线（跳过断线宽限）并强制转为彻底离线，
    /// 返回本次实际被下线的账号列表。
    /// </summary>
    public async ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> EnforceAsync(
        Guid currentAccountId,
        Guid currentPlayerId,
        AccountRiskSignals? signals,
        string? quotaDeviceKey,
        AccountRiskPolicy policy,
        bool queuePendingNotice,
        CancellationToken cancellationToken = default,
        bool gateAlreadyHeld = false,
        string? currentAccountName = null)
    {
        if (!IsEnabled(policy)) return [];

        var normalizedQuotaKey = NormalizeKey(quotaDeviceKey);
        var lockKey = ResolveLockKey(signals, normalizedQuotaKey);
        if (lockKey is null) return [];

        using var deviceLease = gateAlreadyHeld
            ? default
            : new DeviceGateScope(await _deviceGates.AcquireAsync(lockKey, cancellationToken).ConfigureAwait(false));
        var now = simulationClock.UtcNow;

        // 1. 汇总同设备活跃/挂机账号：
        //    覆盖数据库关联投影、进程内断线宽限表、已装载但尚未刷入 player_projection 的内存实体，以及同设备键在线会话。
        var (inMemoryActiveIds, loadedStates, onlineSessionIds, gracePlayerIds) =
            await CollectInMemoryActivePlayersAsync(currentPlayerId, now, cancellationToken).ConfigureAwait(false);
        int ResolvePriority(Guid playerId)
            => onlineSessionIds.Contains(playerId) ? 2 : gracePlayerIds.Contains(playerId) ? 1 : 0;
        var candidates = new Dictionary<Guid, (EvictedDeviceAccountDto Account, int Priority, DateTimeOffset LastSeenAt)>();
        var dbSnapshot = await risk.FindActiveDeviceAccountsAsync(
            currentAccountId, signals, now, cancellationToken, inMemoryActiveIds).ConfigureAwait(false);
        foreach (var item in dbSnapshot.ActiveOthers)
        {
            if (item.Account.PlayerId != currentPlayerId)
                candidates.TryAdd(item.Account.PlayerId, (item.Account, ResolvePriority(item.Account.PlayerId), item.LastSeenAt));
        }

        var associatedNames = new HashSet<string>(dbSnapshot.AssociatedAccountNames, StringComparer.OrdinalIgnoreCase);
        if (!string.IsNullOrWhiteSpace(currentAccountName))
            associatedNames.Add(currentAccountName.Trim());

        if (normalizedQuotaKey is not null)
        {
            foreach (var activeSession in sessions.FindByDeviceKey(normalizedQuotaKey, currentPlayerId))
            {
                if (candidates.TryGetValue(activeSession.PlayerId, out var existingOnline))
                {
                    candidates[activeSession.PlayerId] = (
                        existingOnline.Account,
                        Math.Max(existingOnline.Priority, 2),
                        now > existingOnline.LastSeenAt ? now : existingOnline.LastSeenAt);
                    continue;
                }
                var info = await risk.FindPlayerAccountInfoAsync(activeSession.PlayerId, cancellationToken).ConfigureAwait(false);
                if (info is not null)
                {
                    candidates.TryAdd(info.PlayerId, (info, 2, now));
                    if (!string.IsNullOrWhiteSpace(info.Account))
                        associatedNames.Add(info.Account);
                }
            }
        }

        if (_devicePlayers.TryGetValue(lockKey, out var trackedOnDevice))
        {
            foreach (var candidateId in trackedOnDevice.Keys)
            {
                if (candidateId == currentPlayerId) continue;
                if (!inMemoryActiveIds.Contains(candidateId))
                {
                    trackedOnDevice.TryRemove(candidateId, out _);
                    _playerLastDevice.TryRemove(KeyValuePair.Create(candidateId, lockKey));
                    continue;
                }
                if (candidates.ContainsKey(candidateId)) continue;
                var info = await risk.FindPlayerAccountInfoAsync(candidateId, cancellationToken).ConfigureAwait(false);
                if (info is not null)
                {
                    var priority = ResolvePriority(candidateId);
                    var candidateState = loadedStates.TryGetValue(candidateId, out var cachedState)
                        ? cachedState
                        : runtime.TryGetLoaded(candidateId)?.State;
                    var lastSeen = priority >= 2
                        ? now
                        : (candidateState is not null
                            ? (candidateState.OfflineSinceAt ?? candidateState.LastSimulatedAt)
                            : now);
                    candidates.TryAdd(info.PlayerId, (info, priority, lastSeen));
                    if (!string.IsNullOrWhiteSpace(info.Account))
                        associatedNames.Add(info.Account);
                }
            }
            if (trackedOnDevice.IsEmpty)
                _devicePlayers.TryRemove(KeyValuePair.Create(lockKey, trackedOnDevice));
        }

        // 2. 按全局上限与白名单特例计算有效上限 N，保留最近活跃的 N-1 个，超额按最早活跃优先淘汰。
        var effectiveLimit = ResolveEffectiveLimit(policy, currentAccountName, dbSnapshot.DeviceHashes, associatedNames);
        var keepCount = Math.Max(0, effectiveLimit - 1);
        if (candidates.Count <= keepCount)
        {
            if (!gateAlreadyHeld && currentPlayerId != Guid.Empty)
                TrackDevicePlayer(signals, normalizedQuotaKey, policy, currentPlayerId);
            return [];
        }

        var toEvict = candidates.Values
            .OrderByDescending(item => item.Priority)
            .ThenByDescending(item => item.LastSeenAt)
            .Skip(keepCount)
            .Select(item => item.Account)
            .ToArray();

        // 一旦对旧会话置 SkipDisconnectGrace 进入不可逆拆除阶段，后续收尾统一使用受控超时令牌（不绑定新请求的 RequestAborted），
        // 防止新请求中途取消留下既不走断线宽限、又未彻底离线的永久在线幽灵实体。
        using var teardownCts = new CancellationTokenSource(TeardownTimeout);
        var teardownToken = teardownCts.Token;
        var evicted = new List<EvictedDeviceAccountDto>(toEvict.Length);
        foreach (var target in toEvict)
        {
            // 2. 若目标账号当前有活跃 WebSocket 连接，跳过断线宽限并立即踢下线，等待拆除完成释放名额。
            var activeSessions = sessions.FindByPlayer(target.PlayerId);
            foreach (var active in activeSessions)
            {
                active.SkipDisconnectGrace = true;
                lock (active.OutboundSync)
                {
                    active.TrySend(WireEnvelopeCodec.EncodeJson(
                        WireMessageType.Error,
                        Guid.NewGuid(),
                        active.NextOutboundSequence(),
                        new ErrorDto(DeviceAccountSwitchedErrorCode, SwitchedCloseMessage, null)));
                }
                active.RequestClose(DeviceAccountSwitchedCloseCode, SwitchedCloseMessage);
            }
            foreach (var active in activeSessions)
            {
                try { await active.TeardownCompleted.WaitAsync(TimeSpan.FromSeconds(5), teardownToken).ConfigureAwait(false); }
                catch (Exception ex) when (ex is TimeoutException or OperationCanceledException)
                {
                    logger.LogWarning("同设备切号踢线等待旧会话拆除超时 targetPlayerId={PlayerId}", target.PlayerId);
                }
            }

            // 3. 取消在途断线宽限并注销在线存在感，避免旧宽限在稍后覆盖彻底离线状态。
            try { await grace.CancelAsync(target.PlayerId, teardownToken).ConfigureAwait(false); }
            catch (OperationCanceledException)
            {
                logger.LogWarning("同设备切号等待旧断线宽限收尾超时 targetPlayerId={PlayerId}", target.PlayerId);
            }
            try
            {
                await presence.UnregisterAsync(
                    target.PlayerId,
                    PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(now),
                    cancellationToken: teardownToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "同设备切号注销在线存在感失败 targetPlayerId={PlayerId}", target.PlayerId);
            }

            // 4. 结清截至当前时刻的已有收益并强制写入彻底离线锚点、强刷落盘卸载、归还租约。
            try
            {
                await runtime.ForceCompletelyOfflineAsync(target.PlayerId, now, teardownToken).ConfigureAwait(false);
                evicted.Add(target);
                if (_devicePlayers.TryGetValue(lockKey, out var tracked))
                {
                    tracked.TryRemove(target.PlayerId, out _);
                    if (tracked.IsEmpty)
                        _devicePlayers.TryRemove(KeyValuePair.Create(lockKey, tracked));
                }
                _playerLastDevice.TryRemove(KeyValuePair.Create(target.PlayerId, lockKey));
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "同设备切号强制彻底离线失败 targetPlayerId={PlayerId}", target.PlayerId);
            }
        }

        if (evicted.Count > 0)
        {
            // 5. 立即触发一次组队彻底离线逐出并重对账常驻成员，将刚逐出的成员从活跃组队会话内存中卸下。
            try
            {
                await social.EvictOfflinePartyMembersAsync(PlayerLifecycleRules.OfflineIdleLimit, teardownToken).ConfigureAwait(false);
                await social.ReconcileResidentMembersAsync(teardownToken).ConfigureAwait(false);
            }
            catch (Exception ex)
            {
                logger.LogWarning(ex, "同设备切号后即时清理组队离线成员失败 currentPlayerId={PlayerId}", currentPlayerId);
            }

            if (queuePendingNotice)
                QueuePendingNotices(currentPlayerId, evicted);
        }

        if (!gateAlreadyHeld && currentPlayerId != Guid.Empty)
            TrackDevicePlayer(signals, normalizedQuotaKey, policy, currentPlayerId);
        return evicted;
    }

    private async ValueTask<(
        HashSet<Guid> ActiveIds,
        Dictionary<Guid, PlayerAggregateState> LoadedStates,
        HashSet<Guid> OnlineSessionIds,
        HashSet<Guid> GraceIds)> CollectInMemoryActivePlayersAsync(
        Guid excludePlayerId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var active = new HashSet<Guid>();
        var online = new HashSet<Guid>();
        var inGrace = new HashSet<Guid>();
        foreach (var id in sessions.SnapshotPlayerIds())
        {
            if (id == Guid.Empty || id == excludePlayerId) continue;
            active.Add(id);
            online.Add(id);
        }
        foreach (var id in grace.SnapshotPlayerIds())
        {
            if (id == Guid.Empty || id == excludePlayerId) continue;
            active.Add(id);
            inGrace.Add(id);
        }
        var loadedSnapshots = await runtime.GetLoadedSnapshotsAsync(cancellationToken).ConfigureAwait(false);
        var loadedStates = new Dictionary<Guid, PlayerAggregateState>(loadedSnapshots.Count);
        foreach (var snap in loadedSnapshots)
        {
            if (snap.PlayerId == Guid.Empty || snap.PlayerId == excludePlayerId) continue;
            loadedStates[snap.PlayerId] = snap.State;
            if (IsActiveOrOfflineIdle(snap.State, now))
                active.Add(snap.PlayerId);
        }
        return (active, loadedStates, online, inGrace);
    }

    private static bool IsActiveOrOfflineIdle(PlayerAggregateState state, DateTimeOffset now)
    {
        if (state.Presence == PresenceState.Online) return true;
        if (state.OfflineSinceAt is not { } anchor) return false;
        var expiry = state.Settings.MonthlyCardExpiresAtUnixSeconds;
        DateTimeOffset? cardExpiresAt = expiry > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds((long)Math.Round(expiry * 1000d))
            : null;
        return now < anchor.Add(PlayerLifecycleRules.ResolveOfflineIdleLimit(anchor, anchor, cardExpiresAt));
    }

    /// <summary>取出并清空该角色待在 HelloAck 中展示的同设备被下线账号列表。</summary>
    public IReadOnlyList<EvictedDeviceAccountDto> TakePendingNotices(Guid playerId)
    {
        if (!_pendingNotices.TryRemove(playerId, out var entry)) return [];
        if (entry.ExpiresAt < DateTimeOffset.UtcNow) return [];
        return entry.Accounts;
    }

    /// <summary>
    /// 计算指定设备/账号的有效同时活跃上限：以全局 <see cref="AccountRiskPolicy.MaxActiveAccountsPerDevice"/> 为基准，
    /// 命中任意白名单特例（按 <c>device:哈希前缀</c> 或登录账号名）时取最大值。
    /// </summary>
    public static int ResolveEffectiveLimit(
        AccountRiskPolicy policy,
        string? currentAccountName,
        IReadOnlyCollection<string> matchedDeviceHashes,
        IReadOnlyCollection<string> associatedAccountNames)
    {
        var limit = Math.Clamp(policy.MaxActiveAccountsPerDevice, 1, 32);
        var overrides = policy.DeviceQuotaOverrides;
        if (overrides is null || overrides.Count == 0) return limit;

        foreach (var item in overrides)
        {
            if (item is null || string.IsNullOrWhiteSpace(item.Target)) continue;
            var target = item.Target.Trim();
            var matched = false;
            if (AccountRiskPolicy.TryParseDeviceTargetPrefix(target, out var prefix))
            {
                if (prefix.Length >= 8)
                    matched = matchedDeviceHashes.Any(hash => hash.StartsWith(prefix, StringComparison.OrdinalIgnoreCase));
            }
            else
            {
                var accountTarget = target.StartsWith("account:", StringComparison.OrdinalIgnoreCase)
                    ? target["account:".Length..].Trim()
                    : target;
                if (accountTarget.Length > 0)
                {
                    matched = (!string.IsNullOrWhiteSpace(currentAccountName)
                               && string.Equals(currentAccountName.Trim(), accountTarget, StringComparison.OrdinalIgnoreCase))
                              || associatedAccountNames.Any(name => string.Equals(name, accountTarget, StringComparison.OrdinalIgnoreCase));
                }
            }
            if (matched)
                limit = Math.Max(limit, Math.Clamp(item.MaxActiveAccounts, 1, 32));
        }
        return limit;
    }

    /// <summary>合并 HTTP 登录阶段暂存与本次握手新触发的被下线列表（按 PlayerId 去重）。</summary>
    public static IReadOnlyList<EvictedDeviceAccountDto>? MergeEvicted(
        IReadOnlyList<EvictedDeviceAccountDto> first,
        IReadOnlyList<EvictedDeviceAccountDto> second)
    {
        if (first.Count == 0 && second.Count == 0) return null;
        var map = new Dictionary<Guid, EvictedDeviceAccountDto>(first.Count + second.Count);
        foreach (var item in first) map[item.PlayerId] = item;
        foreach (var item in second) map[item.PlayerId] = item;
        return map.Count == 0 ? null : [.. map.Values];
    }

    private void QueuePendingNotices(Guid currentPlayerId, IReadOnlyList<EvictedDeviceAccountDto> accounts)
    {
        var expiresAt = DateTimeOffset.UtcNow + PendingNoticeTtl;
        _pendingNotices.AddOrUpdate(
            currentPlayerId,
            _ => new PendingNoticeEntry(accounts, expiresAt),
            (_, existing) =>
            {
                if (existing.ExpiresAt < DateTimeOffset.UtcNow)
                    return new PendingNoticeEntry(accounts, expiresAt);
                var merged = MergeEvicted(existing.Accounts, accounts) ?? accounts;
                return new PendingNoticeEntry(merged, expiresAt);
            });
        // 清理少量过期条目，避免异常场景下只登录不握手造成内存缓增。
        if (_pendingNotices.Count > 256)
        {
            var utcNow = DateTimeOffset.UtcNow;
            foreach (var pair in _pendingNotices)
                if (pair.Value.ExpiresAt < utcNow)
                    _pendingNotices.TryRemove(pair.Key, out _);
        }
    }

    private static string? ResolveLockKey(AccountRiskSignals? signals, string? normalizedQuotaKey)
    {
        if (!string.IsNullOrWhiteSpace(signals?.DeviceId))
            return $"device:{signals.DeviceId.Trim().ToUpperInvariant()}";
        if (!string.IsNullOrWhiteSpace(signals?.PersonKey)
            && signals.PersonKey.StartsWith("fp:", StringComparison.OrdinalIgnoreCase))
            return $"person:{signals.PersonKey.Trim().ToUpperInvariant()}";
        return normalizedQuotaKey is not null ? $"quota:{normalizedQuotaKey}" : null;
    }

    private static string? NormalizeKey(string? value)
    {
        if (string.IsNullOrWhiteSpace(value)) return null;
        var trimmed = value.Trim();
        return trimmed.Length <= 256 ? trimmed.ToUpperInvariant() : null;
    }
}
