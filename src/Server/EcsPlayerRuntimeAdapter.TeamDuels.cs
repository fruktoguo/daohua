using DaoHua.Ecs;
using Server.Clean;

namespace Server;

public sealed partial class EcsPlayerRuntimeAdapter
{
    private sealed record DuelCandidate(Guid PlayerId, double Power, string NodeId, int Bracket, bool Seeking, string? SessionId = null);

    /// <summary>个人 gate 在外、会话 gate 在内。个人先预约并暂挂，整队 CAS 成功后才合入个人统计与通知。</summary>
    private async ValueTask<bool> MatchTeamDuelOwnedAsync(ActionParticipationRuntime teams, DuelCandidate seeker,
        DuelCandidate picked, DuelCandidate? solo, Guid duelId, DateTimeOffset target, AssetWallet? wallet,
        IReadOnlyDictionary<Guid, PlayerRuntimeSnapshot> before, List<RuntimeNotification> notifications,
        CancellationToken cancellationToken)
    {
        var now = target.ToUnixTimeMilliseconds() / 1000d;
        var id = duelId.ToString("N");
        var attached = false;
        var committed = false;
        ActiveDuelMetadata? metadata = null;
        try
        {
            committed = await teams.TryMatchDuelAsync(seeker.SessionId ?? picked.SessionId!,
                seeker.SessionId is null ? null : picked.SessionId, target, async (documents, balances) =>
                {
                    if (seeker.SessionId is { } initiator && documents[initiator] is not { DuelSeekReady: true, DuelCharges: > 0 }) return null;
                    DuelCombatant? mirror = null;
                    if (solo is not null)
                    {
                        ecs.MutatePlayer(solo.PlayerId, aggregate =>
                        {
                            if (aggregate.World.EffectiveWorldNodeId == solo.NodeId && aggregate.World.EdgeId is null
                                && (solo != seeker || aggregate.IsDuelPending)
                                && aggregate.Actions.Count > 0 && aggregate.Actions[0].Participation is null
                                && !teams.RequiresReconciliation(solo.PlayerId)
                                && CombatDifficultyRules.GetBracket(aggregate.Actions[0].Intent.Difficulty) == solo.Bracket
                                && aggregate.TryReserveDuel(duelId, now))
                                mirror = aggregate.BuildDuelMirror(gameData, wallet, now);
                        });
                        if (mirror is null) return null;
                    }
                    DuelCombatant[] Side(DuelCandidate unit) => unit.SessionId is { } key
                        ? TeamMirrors(documents[key], balances, now) : [mirror!];
                    var left = Side(seeker);
                    var right = Side(picked);
                    var seed = BitConverter.ToInt64(SHA256.HashData(duelId.ToByteArray()));
                    var script = await ecs.ResolveSelectedDuelAsync(seeker.PlayerId, left, right, seed).ConfigureAwait(false);
                    if (solo is not null && !CanMatchDuelAt(before[solo.PlayerId].State, target.AddSecondsExact(script.DurationSeconds)))
                        return null;
                    var playbacks = new Dictionary<string, DuelPlaybackState[]>(StringComparer.Ordinal);
                    foreach (var (key, document) in documents)
                        playbacks.Add(key, document.Spec.Members.Select((_, index) => DuelPlaybackState.ForTeamViewer(
                            script, id, left, right, key == seeker.SessionId, index)).ToArray());
                    if (solo is not null)
                    {
                        attached = AttachDuelOwned(solo.PlayerId, duelId,
                            DuelPlaybackState.ForTeamViewer(script, id, left, right, solo == seeker), mergeViewerStats: false);
                        if (!attached) return null;
                    }
                    metadata = new(id, seeker.PlayerId, left[0].DisplayName, seeker.Power,
                        picked.PlayerId, right[0].DisplayName, picked.Power, seeker.NodeId, script.DurationSeconds,
                        script.InitiatorStagedItems, script.DefenderStagedItems);
                    return playbacks;
                }, cancellationToken).ConfigureAwait(false);
        }
        finally
        {
            if (!committed && solo is not null)
                ecs.MutatePlayer(solo.PlayerId, aggregate =>
                {
                    if (attached) aggregate.DetachDuel(duelId);
                    else aggregate.ReleaseDuelReservation(duelId);
                });
        }
        if (!committed) return false;
        if (solo is not null)
        {
            ecs.MutatePlayer(solo.PlayerId, aggregate => aggregate.CommitDuelViewerStats(duelId));
            if (_activeDuels.Count > 4096) _activeDuels.Clear();
            _activeDuels[id] = metadata!;
            notifications.Add(new(solo.PlayerId, [AppendDuelMatchedLog(solo.PlayerId,
                solo == seeker ? metadata!.TargetName : metadata!.InitiatorName)]));
        }
        return true;
    }

    private static DuelCombatant[] TeamMirrors(ActionParticipationSessionDocument document,
        IReadOnlyList<AssetBalanceRecord> balances, double now) =>
        document.Spec.Members.Select((member, index) =>
        {
            var loadout = member.DuelLoadout ?? member;
            var playerId = Guid.Parse(member.PlayerId);
            var slots = document.ConsumableLedger?.Where(row => row.MemberIndex == index
                    && loadout.ConsumableSlots?.Any(slot => slot.Group == row.Group && slot.SlotIndex == row.SlotIndex
                        && slot.ItemId == row.ItemId) == true)
                .Select(row => new DuelConsumableSlotSnapshot(row.SlotIndex, row.Group, row.ItemId,
                    Math.Max(0, row.CooldownUntilUnixSeconds - now), row.SustainedRemainingSeconds, row.ConsumableEffectPoints)).ToArray();
            var inventory = balances.Where(row => row.PlayerId == playerId)
                .GroupBy(row => row.AssetId, StringComparer.Ordinal)
                .ToDictionary(group => group.Key, group => group.Sum(row => row.Quantity), StringComparer.Ordinal);
            return new DuelCombatant(new PlayerId(playerId), member.DisplayName, member.DuelPower,
                loadout.Stats, loadout.Skills, document.DuelStaged?[index] ?? [], loadout.Equipment ?? [], member.Avatar,
                slots, loadout.ConsumableTriggers, inventory, SnapshotAtUnixSeconds: now,
                JindanMana: document.MemberMana[index].JindanMana,
                MaxJindanMana: loadout.MaxJindanMana,
                FabaoMana: document.MemberMana[index].FabaoMana,
                FabaoItemId: loadout.FabaoItemId,
                JindanThreshold: loadout.JindanThreshold,
                FabaoThreshold: loadout.FabaoThreshold,
                FabaoEnabled: loadout.FabaoEnabled,
                FabaoEnhancementLevel: loadout.FabaoEnhancementLevel);
        }).ToArray();
}
