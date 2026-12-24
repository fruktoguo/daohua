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
    private readonly RefCountedGateMap<Guid> _playerGates = new();

    private sealed record PendingNoticeEntry(IReadOnlyList<EvictedDeviceAccountDto> Accounts, DateTimeOffset ExpiresAt);

    /// <summary>按设备串行裁决，按角色串行切换归属。握手拒绝时释放门锁，不提交新归属。</summary>
    public sealed class DeviceAdmission(
        DeviceSingleActiveCoordinator coordinator, Guid accountId, Guid playerId, string[] hashes,
        RefCountedGateMap<string>.MultiReleaser deviceLease, RefCountedGateMap<Guid>.MultiReleaser playerLease,
        IReadOnlyList<EvictedDeviceAccountDto> targets) : IDisposable
    {
        public ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> CommitAsync(CancellationToken cancellationToken) =>
            coordinator.CommitAdmissionAsync(accountId, playerId, hashes, targets, cancellationToken);

        public void Dispose()
        {
            playerLease.Dispose();
            deviceLease.Dispose();
        }
    }

    public static bool IsEnabled(AccountRiskPolicy policy)
        => policy.Enabled && policy.Modules.Any(item => item.Id == "onlineDeviceQuota" && item.Enabled);

    /// <summary>登录已通过鉴权，提交归属后才允许发放会话。</summary>
    public async ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> EnforceAsync(
        Guid currentAccountId, Guid currentPlayerId, AccountRiskSignals? signals, AccountRiskPolicy policy,
        CancellationToken cancellationToken, string? currentAccountName)
    {
        using var admission = await BeginAdmissionAsync(currentAccountId, currentPlayerId, signals, policy,
            cancellationToken, currentAccountName).ConfigureAwait(false);
        var evicted = await admission.CommitAsync(cancellationToken).ConfigureAwait(false);
        if (evicted.Count > 0)
            QueuePendingNotices(currentPlayerId, evicted);
        return evicted;
    }

    /// <summary>先锁设备摘要，再按固定顺序锁本人及待下线角色，防止双方同时交换设备时互等。</summary>
    public async ValueTask<DeviceAdmission> BeginAdmissionAsync(
        Guid currentAccountId, Guid currentPlayerId, AccountRiskSignals? signals, AccountRiskPolicy policy,
        CancellationToken cancellationToken, string? currentAccountName)
    {
        var hashes = risk.GetDeviceHashes(signals);
        var devices = await _deviceGates.AcquireOrderedAsync(hashes, StringComparer.Ordinal, cancellationToken).ConfigureAwait(false);
        try
        {
            IReadOnlyList<EvictedDeviceAccountDto> targets = IsEnabled(policy) && hashes.Length > 0
                ? await FindEvictionTargetsAsync(currentAccountId, currentPlayerId, hashes, policy, cancellationToken, currentAccountName).ConfigureAwait(false)
                : [];
            var players = await _playerGates.AcquireOrderedAsync(
                targets.Select(item => item.PlayerId).Append(currentPlayerId), cancellationToken: cancellationToken).ConfigureAwait(false);
            return new DeviceAdmission(this, currentAccountId, currentPlayerId, hashes, devices, players, targets);
        }
        catch
        {
            devices.Dispose();
            throw;
        }
    }

    private async ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> FindEvictionTargetsAsync(
        Guid currentAccountId, Guid currentPlayerId, string[] hashes, AccountRiskPolicy policy,
        CancellationToken cancellationToken, string? currentAccountName)
    {
        var now = simulationClock.UtcNow;

        // 内存只补充活跃状态，不允许旧连接或历史关联自行追加互踢候选。
        var (inMemoryActiveIds, onlineSessionIds, gracePlayerIds) =
            await CollectInMemoryActivePlayersAsync(currentPlayerId, now, cancellationToken).ConfigureAwait(false);
        int ResolvePriority(Guid playerId)
            => onlineSessionIds.Contains(playerId) ? 2 : gracePlayerIds.Contains(playerId) ? 1 : 0;
        var dbSnapshot = await risk.FindActiveDeviceAccountsAsync(
            currentAccountId, hashes, now, cancellationToken, inMemoryActiveIds).ConfigureAwait(false);
        var limit = ResolveEffectiveLimit(policy, currentAccountName, hashes, dbSnapshot.AssociatedAccountNames);
        return dbSnapshot.ActiveOthers
            .OrderByDescending(item => ResolvePriority(item.Account.PlayerId))
            .ThenByDescending(item => item.LastSeenAt)
            .Skip(limit - 1)
            .Select(item => item.Account)
            .ToArray();
    }

    private async ValueTask<IReadOnlyList<EvictedDeviceAccountDto>> CommitAdmissionAsync(
        Guid accountId, Guid currentPlayerId, string[] hashes, IReadOnlyList<EvictedDeviceAccountDto> toEvict,
        CancellationToken cancellationToken)
    {
        await risk.SetActiveDeviceAsync(accountId, hashes, cancellationToken).ConfigureAwait(false);
        if (toEvict.Count == 0) return [];
        var now = simulationClock.UtcNow;
        // 一旦对旧会话置 SkipDisconnectGrace 进入不可逆拆除阶段，后续收尾统一使用受控超时令牌（不绑定新请求的 RequestAborted），
        // 防止新请求中途取消留下既不走断线宽限、又未彻底离线的永久在线幽灵实体。
        using var teardownCts = new CancellationTokenSource(TeardownTimeout);
        var teardownToken = teardownCts.Token;
        var evicted = new List<EvictedDeviceAccountDto>(toEvict.Count);
        foreach (var target in toEvict)
        {
            if (!await risk.MatchesActiveDeviceAsync(target.PlayerId, hashes, teardownToken).ConfigureAwait(false))
                continue;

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
        }

        return evicted;
    }

    private async ValueTask<(
        HashSet<Guid> ActiveIds,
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
        foreach (var snap in loadedSnapshots)
        {
            if (snap.PlayerId == Guid.Empty || snap.PlayerId == excludePlayerId) continue;
            if (IsActiveOrOfflineIdle(snap.State, now))
                active.Add(snap.PlayerId);
        }
        return (active, online, inGrace);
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
}
