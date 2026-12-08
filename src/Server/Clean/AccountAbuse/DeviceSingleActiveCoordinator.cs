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
        var set = _devicePlayers.GetOrAdd(lockKey, static _ => new ConcurrentDictionary<Guid, byte>());
        set[playerId] = 0;
    }

    /// <summary>
    /// 在登录或握手时执行同设备单活检查：查找同设备下其余处于在线或离线挂机中的账号，
    /// 踢出在线连接（跳过断线宽限）并强制转为彻底离线，返回本次实际被下线的账号列表。
    /// </summary>
    public async ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> EnforceAsync(
        Guid currentAccountId,
        Guid currentPlayerId,
        AccountRiskSignals? signals,
        string? quotaDeviceKey,
        AccountRiskPolicy policy,
        bool queuePendingNotice,
        CancellationToken cancellationToken = default,
        bool gateAlreadyHeld = false)
    {
        if (!IsEnabled(policy)) return [];

        var normalizedQuotaKey = NormalizeKey(quotaDeviceKey);
        var lockKey = ResolveLockKey(signals, normalizedQuotaKey);
        if (lockKey is null) return [];

        using var deviceLease = gateAlreadyHeld
            ? default
            : new DeviceGateScope(await _deviceGates.AcquireAsync(lockKey, cancellationToken).ConfigureAwait(false));
        var now = simulationClock.UtcNow;

        // 1. 汇总需要强制下线的同设备活跃/挂机账号：
        //    覆盖数据库关联投影、进程内断线宽限表、已装载但尚未刷入 player_projection 的内存实体，以及同设备键在线会话。
        var inMemoryActiveIds = await CollectInMemoryActivePlayerIdsAsync(currentPlayerId, now, cancellationToken).ConfigureAwait(false);
        var targets = new Dictionary<Guid, EvictedDeviceAccountDto>();
        var dbTargets = await risk.FindActiveDeviceAccountsAsync(
            currentAccountId, signals, now, cancellationToken, inMemoryActiveIds).ConfigureAwait(false);
        foreach (var item in dbTargets)
        {
            if (item.PlayerId != currentPlayerId)
                targets.TryAdd(item.PlayerId, item);
        }

        if (normalizedQuotaKey is not null)
        {
            foreach (var activeSession in sessions.FindByDeviceKey(normalizedQuotaKey, currentPlayerId))
            {
                if (targets.ContainsKey(activeSession.PlayerId)) continue;
                var info = await risk.FindPlayerAccountInfoAsync(activeSession.PlayerId, cancellationToken).ConfigureAwait(false);
                if (info is not null)
                    targets.TryAdd(info.PlayerId, info);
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
                    continue;
                }
                if (targets.ContainsKey(candidateId)) continue;
                var info = await risk.FindPlayerAccountInfoAsync(candidateId, cancellationToken).ConfigureAwait(false);
                if (info is not null)
                    targets.TryAdd(info.PlayerId, info);
            }
        }

        if (targets.Count == 0)
        {
            if (!gateAlreadyHeld && currentPlayerId != Guid.Empty)
                TrackDevicePlayer(signals, normalizedQuotaKey, policy, currentPlayerId);
            return [];
        }

        // 一旦对旧会话置 SkipDisconnectGrace 进入不可逆拆除阶段，后续收尾统一使用受控超时令牌（不绑定新请求的 RequestAborted），
        // 防止新请求中途取消留下既不走断线宽限、又未彻底离线的永久在线幽灵实体。
        using var teardownCts = new CancellationTokenSource(TeardownTimeout);
        var teardownToken = teardownCts.Token;
        var evicted = new List<EvictedDeviceAccountDto>(targets.Count);
        foreach (var target in targets.Values)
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
                    tracked.TryRemove(target.PlayerId, out _);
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

    private async ValueTask<HashSet<Guid>> CollectInMemoryActivePlayerIdsAsync(
        Guid excludePlayerId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var active = new HashSet<Guid>();
        foreach (var id in sessions.SnapshotPlayerIds())
            if (id != Guid.Empty && id != excludePlayerId) active.Add(id);
        foreach (var id in grace.SnapshotPlayerIds())
            if (id != Guid.Empty && id != excludePlayerId) active.Add(id);
        var loadedSnapshots = await runtime.GetLoadedSnapshotsAsync(cancellationToken).ConfigureAwait(false);
        foreach (var snap in loadedSnapshots)
        {
            if (snap.PlayerId == Guid.Empty || snap.PlayerId == excludePlayerId) continue;
            if (IsActiveOrOfflineIdle(snap.State, now))
                active.Add(snap.PlayerId);
        }
        return active;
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
