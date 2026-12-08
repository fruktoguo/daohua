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

    private readonly RefCountedGateMap<string> _deviceGates = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<Guid, PendingNoticeEntry> _pendingNotices = new();

    private sealed record PendingNoticeEntry(IReadOnlyList<EvictedDeviceAccountDto> Accounts, DateTimeOffset ExpiresAt);

    /// <summary>判断当前策略是否启用了同设备单活限制。</summary>
    public static bool IsEnabled(AccountRiskPolicy policy)
        => policy.Enabled && policy.Modules.Any(item => item.Id == "onlineDeviceQuota" && item.Enabled);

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
        CancellationToken cancellationToken = default)
    {
        if (!IsEnabled(policy)) return [];

        var normalizedQuotaKey = NormalizeKey(quotaDeviceKey);
        var lockKey = ResolveLockKey(signals, normalizedQuotaKey);
        if (lockKey is null) return [];

        using var deviceLease = await _deviceGates.AcquireAsync(lockKey, cancellationToken).ConfigureAwait(false);
        var now = simulationClock.UtcNow;

        // 1. 汇总需要强制下线的同设备活跃/挂机账号（数据库关联投影 ∪ 进程内同设备键在线会话）。
        var targets = new Dictionary<Guid, EvictedDeviceAccountDto>();
        var dbTargets = await risk.FindActiveDeviceAccountsAsync(currentAccountId, signals, now, cancellationToken).ConfigureAwait(false);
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

        if (targets.Count == 0) return [];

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
                try { await active.TeardownCompleted.WaitAsync(TimeSpan.FromSeconds(5), cancellationToken).ConfigureAwait(false); }
                catch (TimeoutException)
                {
                    logger.LogWarning("同设备切号踢线等待旧会话拆除超时 targetPlayerId={PlayerId}", target.PlayerId);
                }
            }

            // 3. 取消在途断线宽限并注销在线存在感，避免旧宽限在稍后覆盖彻底离线状态。
            await grace.CancelAsync(target.PlayerId, CancellationToken.None).ConfigureAwait(false);
            await presence.UnregisterAsync(
                target.PlayerId,
                PlayerLifecycleRules.ComputeForcedCompletelyOfflineAnchor(now),
                cancellationToken).ConfigureAwait(false);

            // 4. 结清截至当前时刻的已有收益并强制写入彻底离线锚点、强刷落盘卸载、归还租约。
            try
            {
                await runtime.ForceCompletelyOfflineAsync(target.PlayerId, now, cancellationToken).ConfigureAwait(false);
                evicted.Add(target);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "同设备切号强制彻底离线失败 targetPlayerId={PlayerId}", target.PlayerId);
            }
        }

        if (evicted.Count > 0)
        {
            // 5. 立即触发一次组队彻底离线逐出，避免被下线账号继续停留在队伍会话中。
            try
            {
                await social.EvictOfflinePartyMembersAsync(PlayerLifecycleRules.OfflineIdleLimit, cancellationToken).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "同设备切号后即时清理组队离线成员失败 currentPlayerId={PlayerId}", currentPlayerId);
            }

            if (queuePendingNotice)
                QueuePendingNotices(currentPlayerId, evicted);
        }

        return evicted;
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
