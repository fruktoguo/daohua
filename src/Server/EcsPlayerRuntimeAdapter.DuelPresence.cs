using Server.Clean;

namespace Server;

public sealed partial class EcsPlayerRuntimeAdapter
{
    private static bool CanMatchDuelAt(PlayerAggregateState state, DateTimeOffset at)
    {
        if (state.Presence == PresenceState.Online) return true;
        if (state.Presence != PresenceState.Offline || state.OfflineSinceAt is not { } anchor) return false;

        var expiry = state.Settings.MonthlyCardExpiresAtUnixSeconds;
        DateTimeOffset? cardExpiresAt = expiry > 0
            ? DateTimeOffset.FromUnixTimeMilliseconds((long)Math.Round(expiry * 1000d))
            : null;
        return at < anchor.Add(PlayerLifecycleRules.ResolveOfflineIdleLimit(anchor, anchor, cardExpiresAt));
    }

    private bool CanMatchDuelInBatchAt(Guid playerId, PlayerAggregateState state, DateTimeOffset at)
        => (state.Presence == PresenceState.Online || _offlineDuelResidents.ContainsKey(playerId))
            && CanMatchDuelAt(state, at);

    private bool IsCappedOfflineDuelResident(PlayerRuntimeSnapshot snapshot, DateTimeOffset at)
        => snapshot.State.Presence == PresenceState.Offline
            && _offlineDuelResidents.ContainsKey(snapshot.PlayerId) && !CanMatchDuelAt(snapshot.State, at);

    private ValueTask RunPlayerInDuelBatchAsync(PlayerRuntimeSnapshot snapshot, DateTimeOffset target, CancellationToken cancellationToken)
        => snapshot.State.Presence == PresenceState.Offline && _offlineDuelResidents.ContainsKey(snapshot.PlayerId)
            ? ecs.RunPlayerForDuelBatchAsync(snapshot.PlayerId, target, cancellationToken)
            : ecs.RunPlayerOnceAsync(snapshot.PlayerId, target, cancellationToken);

    private bool HasOfflineDuelParticipant(Guid playerId, DuelPlaybackState duel)
        => _offlineDuelResidents.ContainsKey(playerId)
            || (Guid.TryParse(duel.OpponentPlayerId, out var opponentId) && _offlineDuelResidents.ContainsKey(opponentId));

    private bool ShouldKeepOfflineDuelResident(PlayerAggregateState state, DateTimeOffset target)
        => state.Presence == PresenceState.Offline
            && !state.Settings.QueuePaused
            && state.Actions.FirstOrDefault() is { Intent.PvpEnabled: true, Participation: null, Status: not ActionQueueStatus.Blocked } head
            && gameData.Actions.TryGet(head.Intent.ActionId, out var definition)
            && definition.ExecutionKind == ActionExecutionKind.CombatEncounter
            && CanMatchDuelAt(state, target);

    /// <summary>重连仍按原离线锚点计算到当前时刻，不把挂机封顶以后的时间当作在线收益。</summary>
    private async ValueTask<PlayerRuntimeSnapshot> AdvanceDuelResidentBeforeReconnectOwnedAsync(
        PlayerRuntimeSnapshot snapshot, DateTimeOffset target, List<RuntimeNotification> notifications, CancellationToken cancellationToken)
    {
        var playerId = snapshot.PlayerId;
        await RenewOwnershipLeaseIfDueAsync(playerId, cancellationToken).ConfigureAwait(false);
        var dirtyBefore = ecs.CaptureDirtyCheckpoint(playerId);
        var duelBefore = GetActiveDuelPlayback(snapshot);
        await ecs.RunPlayerOnceAsync(playerId, target, cancellationToken).ConfigureAwait(false);
        var advanced = ToSnapshot(ecs.ExportSnapshot(playerId));
        var outcome = await CommitSimulationAsync(playerId, snapshot, advanced, null, dirtyBefore, cancellationToken).ConfigureAwait(false);
        if (duelBefore is not null && advanced.State.Duel.ActiveDuelId is null)
            await TryRecordDuelCompletionAsync(playerId, snapshot, duelBefore, forfeited: false,
                advanced.LastSimulatedAt, _shutdownCts.Token).ConfigureAwait(false);
        TrackDirty(playerId);
        _loaded[playerId] = advanced = ToSnapshot(ecs.ExportSnapshot(playerId));
        if (outcome.Logs is { Count: > 0 }) notifications.Add(new RuntimeNotification(playerId, outcome.Logs));
        return advanced;
    }

    /// <summary>实时推进和当批结算后再归还租约；仍受栅栏保护的玩家留待核实，组队常驻由会话生命周期接管。</summary>
    private async ValueTask ReleaseFinishedOfflineDuelResidentsOwnedAsync(
        Guid[] ids, DateTimeOffset target, List<Exception> failures, CancellationToken cancellationToken)
    {
        foreach (var playerId in ids)
        {
            if (!_offlineDuelResidents.ContainsKey(playerId) || _fencedCommits.ContainsKey(playerId)
                || !_loaded.TryGetValue(playerId, out var snapshot))
                continue;

            if (snapshot.State.Presence == PresenceState.Online)
            {
                _offlineDuelResidents.TryRemove(playerId, out _);
                continue;
            }
            // 组队接管可能还在等玩家门；它取消前不能抹掉原有的斗法留驻责任。
            if (IsResidentPartyMember?.Invoke(playerId) == true) continue;
            // 终末推进失败会回滚到旧时钟；须仍由本进程补齐结算，不能把旧状态提前交给冷算。
            if (snapshot.LastSimulatedAt < target && IsCappedOfflineDuelResident(snapshot, target)) continue;
            if (ShouldKeepOfflineDuelResident(snapshot.State, target)) continue;

            try { await RemoveLoadedOwnedAsync(playerId, flush: true, offlineSince: null, cancellationToken).ConfigureAwait(false); }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                failures.Add(exception);
                _logger.LogError(exception, "卸载已退出离线斗法的玩家失败，将重试 playerId={PlayerId}", playerId);
            }
        }
    }
}
