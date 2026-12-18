using Server.Clean;
using Server.Clean.Social;

namespace Server;

public sealed partial class ActionParticipationRuntime
{
    // 单人参与时沿用个人宿主的日志；双方都是会话时以队首标识阵营，损益按整队汇总。
    private static DuelLogEntry? TeamDuelLog(ActionParticipationSessionDocument before,
        ActionParticipationSessionDocument after, DateTimeOffset at)
    {
        if (before.OpponentSessionId is null || before.DuelPlaybacks is not { Count: > 0 } views
            || after.DuelPlaybacks is not null) return null;
        var view = views[0];
        var self = view.SelfUnits![0];
        var other = view.OpponentUnits![0];
        var first = view.ViewerIsInitiator;
        var ownPower = before.Spec.Members.Sum(member => member.DuelPower);
        var a = first ? self : other;
        var b = first ? other : self;
        var left = Guid.Parse(a.PlayerId);
        var right = Guid.Parse(b.PlayerId);
        var lostByForfeit = after.ForfeitedDuelId == view.DuelId;
        var outcome = lostByForfeit ? CombatOutcome.EnemyWon : view.ViewerOutcome;
        var draw = outcome == CombatOutcome.Draw;
        var won = outcome == CombatOutcome.PlayerWon;
        var leftWins = first == won;
        DuelItemDeltaEntry[] loot = draw ? [] : (won ? view.OpponentStagedSnapshot : view.SelfStagedSnapshot)
            .GroupBy(item => item.ItemId, StringComparer.Ordinal)
            .Select(group => new DuelItemDeltaEntry(group.Key, group.Sum(item => item.Quantity))).ToArray();
        return new(view.DuelId, left, a.DisplayName, first ? ownPower : before.OpponentPower,
            right, b.DisplayName, first ? before.OpponentPower : ownPower, before.Spec.NodeId,
            draw ? null : leftWins ? left : right, draw ? "draw" : leftWins ? "initiator_win" : "target_win",
            lostByForfeit || view.Forfeited, leftWins ? loot : [], leftWins ? [] : loot,
            leftWins ? [] : loot, leftWins ? loot : [], view.DurationSeconds, at);
    }

    /// <summary>预筛只读实时推进留下的检查点，不按玩家逐个加载会话。最终资格在会话门内复核。</summary>
    internal IEnumerable<ActionParticipationSessionDocument> DuelCandidates(DateTimeOffset target)
    {
        foreach (var pair in _snapshotCache)
            if (CanMatch(pair.Value.Document, target)) yield return pair.Value.Document;
    }

    private bool CanMatch(ActionParticipationSessionDocument document, DateTimeOffset target)
    {
        var spec = document.Spec;
        return spec.PvpEnabled && spec.DungeonId is null && document.DuelPlaybacks is not { Count: > 0 }
            && document.InventoryMode == ActionParticipationInventoryMode.Online
            && document.GameDataFingerprint == gameData.Fingerprint
            && document.DuelCooldownUntil <= target.ToUnixTimeMilliseconds() / 1000d
            && AtUnixSeconds(document.AdvancedAtUnixSeconds) <= target
            && !_fencedSessions.ContainsKey(spec.SessionId) && !IsSessionBackedOff(spec.SessionId, target)
            && spec.Members.Any(member => IsMemberOnline(Guid.Parse(member.PlayerId)));
    }

    /// <summary>按会话 ID 顺序持门，补齐可能因可见边界跳过的半帧，再从权威检查点生成回放。</summary>
    internal async ValueTask<bool> TryMatchDuelAsync(string first, string? second, DateTimeOffset target,
        Func<IReadOnlyDictionary<string, ActionParticipationSessionDocument>, IReadOnlyList<AssetBalanceRecord>,
            ValueTask<IReadOnlyDictionary<string, DuelPlaybackState[]>?>> resolve, CancellationToken cancellationToken)
    {
        string[] keys = second is null ? [first] : [first, second];
        Array.Sort(keys, StringComparer.Ordinal);
        var leases = new List<IDisposable>(keys.Length);
        using var held = new CompositeLease(leases);
        foreach (var key in keys) leases.Add(await AcquireGateAsync(key, cancellationToken));
        var records = new List<ActionParticipationSessionRecord>(keys.Length);
        var documents = new Dictionary<string, ActionParticipationSessionDocument>(StringComparer.Ordinal);
        foreach (var key in keys)
        {
            ThrowIfFenced(key);
            var record = await store.LoadAsync(key, cancellationToken);
            if (record is null || record.EndedAt is not null || IsCorruptCheckpoint(record)
                || !CanMatch(GetOrParseSnapshot(record).Document, target)) return false;
            var at = AtSimulationPrecision(target);
            if (record.LastSimulatedAt < at)
            {
                await AdvanceSessionUnderGateAsync(key, at, null, true, false, cancellationToken);
                record = await store.LoadAsync(key, cancellationToken);
                if (record is null || record.EndedAt is not null || record.LastSimulatedAt != at) return false;
            }
            else if (await store.GetInvalidationReasonAsync(key, cancellationToken) is not null) return false;
            var current = GetOrParseSnapshot(record).Document;
            if (!CanMatch(current, target)) return false;
            records.Add(record);
            documents.Add(key, current);
        }
        // 会话补齐时可能刚扣过道具。两侧均完成推进后才读取工作钱包，包含同物品全部变体。
        var assets = documents.Values.SelectMany(document => ConsumableKeys(document.Spec)).ToArray();
        var playbacks = await resolve(documents, assets.Length == 0 ? []
            : await store.LoadConsumableBalancesForItemsAsync(assets, cancellationToken));
        if (playbacks is null) return false;
        var updates = records.Select(record => record with
        {
            StateJson = JsonSerializer.Serialize(documents[record.SessionId] with
            {
                OpponentSessionId = keys.FirstOrDefault(key => key != record.SessionId),
                OpponentPower = documents.Where(pair => pair.Key != record.SessionId)
                    .Sum(pair => pair.Value.Spec.Members.Sum(member => member.DuelPower)),
                DuelPlaybacks = playbacks[record.SessionId], DuelSeekReady = false,
                DuelCharges = Math.Max(0, documents[record.SessionId].DuelCharges - 1)
            }, PersistenceJson.Options)
        }).ToArray();
        try
        {
            if (!await store.CommitDuelAsync(updates, CancellationToken.None)) return false;
        }
        catch (ParticipationSessionCommitOutcomeUnknownException exception)
        {
            // 挂载不增版，必须比较实际载荷，不能只看版本号。
            try
            {
                foreach (var update in updates)
                {
                    var actual = await store.LoadAsync(update.SessionId, CancellationToken.None);
                    if (actual?.Version != update.Version || !JsonEquals(actual.StateJson, update.StateJson))
                        throw new InvalidOperationException($"斗法挂载结局无法确认 session={update.SessionId}。", exception);
                }
            }
            catch
            {
                foreach (var update in updates) _fencedSessions[update.SessionId] = new(update.Version, false);
                throw;
            }
            _logger.LogWarning(exception, "斗法挂载响应丢失，已复核双方检查点。首会话={SessionId}", first);
        }
        foreach (var update in updates)
        {
            EvictSessionCache(update.SessionId);
            _committedRecords[update.SessionId] = update;
        }
        Interlocked.Exchange(ref _onlineWakeDirty, 1);
        Volatile.Write(ref _nextBoundaryTicks, 0);
        return true;
    }
}
