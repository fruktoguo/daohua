using DaoHua.Ecs.Systems;
using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;

namespace DaoHua.Ecs;

public sealed partial class ActionParticipationSessionEngine
{
    // 回放抢占期间保留原远征作检查点模板；唯一进度是全队共享的回放时钟，不再恢复被抢占的 PVE 战斗。
    private CombatExpeditionState? _duelOrigin;
    private bool _duelSeekReady;

    private static bool ValidDuelCheckpoint(ActionParticipationSessionDocument document)
    {
        var members = document.Spec.Members;
        if (!double.IsFinite(document.DuelCharges) || document.DuelCharges < 0
            || !double.IsFinite(document.DuelCooldownUntil) || document.DuelCooldownUntil < 0
            || !double.IsFinite(document.DuelElapsedSeconds) || document.DuelElapsedSeconds < 0
            || document.DuelStaged is { } staged && (staged.Count != members.Count
                || staged.Any(items => items is null || items.Length > DuelStagedItem.MaxStagedItems
                    || items.Any(item => item is not { IsValid: true })))) return false;
        if (document.DuelPlaybacks is not { } views) return document.DuelElapsedSeconds == 0;
        if (!document.Spec.PvpEnabled || document.EndsAtUnixSeconds is not null || views.Count != members.Count) return false;
        for (var i = 0; i < views.Count; i++)
        {
            var view = views[i];
            if (view is not { IsValid: true, SelfUnits: { } units } || view.SelfUnitIndex != i
                || units.Count != members.Count || !Guid.TryParse(units[i].PlayerId, out var id)
                || id != Guid.Parse(members[i].PlayerId) || view.DuelId != views[0].DuelId
                || view.DurationSeconds != views[0].DurationSeconds || view.DurationSeconds < document.DuelElapsedSeconds
                || view.Resolved != views[0].Resolved || view.Forfeited != views[0].Forfeited
                || view.ViewerOutcome != views[0].ViewerOutcome || view.ViewerIsInitiator != views[0].ViewerIsInitiator)
                return false;
        }
        return true;
    }

    private static CombatExpeditionState DuelView(ActionParticipationSessionDocument document, int index)
    {
        var source = document.Expedition!;
        var view = document.DuelPlaybacks![index];
        var unit = view.SelfUnits![index];
        return new(source.EncounterId, CombatExpeditionPhase.Duel, 0, 0, source.Seed,
            document.DuelElapsedSeconds, unit.Hitpoints, unit.Manapoints, 0, 0, 0, CombatOutcome.Running)
        {
            Duel = view, SelfIndex = index, IsPinned = true, OriginNodeId = source.OriginNodeId
        };
    }

    private void RestoreDuel(ActionParticipationSessionDocument document)
    {
        _duelSeekReady = document.DuelSeekReady;
        Canonical.Duel.EncounterCharges = document.DuelCharges;
        Canonical.Duel.CooldownUntilUnixSeconds = document.DuelCooldownUntil;
        if (document.DuelPlaybacks is not null) _duelOrigin = document.Expedition;
        for (var i = 0; i < _members.Length; i++)
        {
            var member = _members[i];
            if (document.DuelStaged is { } staged)
            {
                member.Duel.StagedItems.Clear();
                foreach (var item in staged[i]) member.Duel.StagedItems.Add(item);
            }
            if (_duelOrigin is null) continue;
            var frozen = _normalSpec.Members[i];
            ConfigureMember(member, frozen.DuelLoadout ?? frozen);
            var view = DuelView(document, i);
            member.Actions[0].Expedition = view;
            member.Actions[0].ProgressSeconds = 0;
            member.Combat.Skills = PlayerCombatSkillState.Empty;
            member.Combat.Buffs = PlayerCombatBuffState.Empty;
            member.Resources.Hitpoints = view.PlayerHitpoints;
            member.Resources.Manapoints = view.PlayerManapoints;
        }
    }

    private DateTimeOffset NextDuelBoundary(DuelPlaybackState playback)
    {
        var cursor = (int)playback.EventCursor;
        var elapsed = Action.Expedition!.BattleElapsedSeconds;
        var next = cursor < playback.Events.Count ? playback.Events[cursor].AtSeconds : playback.DurationSeconds;
        return CeilingToAdvanceMillisecond(_advancedAt, playback.Resolved ? 0 : Math.Max(0.001, next - elapsed));
    }

    /// <summary>复用个人回放帧、耗材和终局规则；只在终局把阵营池改写为该成员实际损益。</summary>
    private double AdvanceDuel(DateTimeOffset from, DateTimeOffset target, double remaining)
    {
        var lead = Action.Expedition!.Duel!;
        var elapsed = Action.Expedition.BattleElapsedSeconds;
        var finishing = lead.Resolved || elapsed + remaining + 1e-9 >= lead.DurationSeconds;
        var left = 0d;
        for (var i = 0; i < _members.Length; i++)
        {
            var member = _members[i];
            var action = member.Actions[0];
            var view = action.Expedition!.Duel!;
            if (elapsed == 0 && view.EventCursor == 0 && !view.Resolved)
                _collectors[i].Events.Add(new(from, "duel.matched", $"斗法遭遇：{view.OpponentName}。", _spec.ActionId));
            if (finishing)
            {
                action.Expedition = action.Expedition with { Duel = view with
                {
                    SelfStagedSnapshot = member.Duel.StagedItems.ToArray(),
                    OpponentStagedSnapshot = DivideSpoils(lead.OpponentStagedSnapshot, i)
                } };
            }
            var wallet = PrepareDuelWallet(i);
            var mutation = new ActionMutationBatch();
            var statsStart = _collectors[i].Stats.Count;
            var step = CombatActionRules.AdvanceCombatPreparation(member, action, _catalog.Actions.Get(_spec.ActionId),
                _catalog, wallet, from, target, remaining, mutation);
            left = step.RemainingSeconds;
            SaveDuelClocks(i);
            // 单人规则以无变体钱包回放；扣件按会话库存来源和变体顺序执行，缴获仍由成员收件箱入账。
            foreach (var (asset, amount) in mutation.ItemDeltas)
            {
                var used = _collectors[i].Stats.Skip(statsStart).Sum(s => s.Delta.LostItem == asset.ItemId ? s.Delta.LostQuantity : 0);
                for (var n = 0; n < used; n++) SpendBalance(i, asset.ItemId.Value);
                if (amount + used > 0) _collectors[i].Assets[asset] = amount + used;
            }
            _collectors[i].Add(mutation, member.PlayerId, includeAssets: false);
            if (!finishing) continue;
            var endAt = ToUnix(target.AddSecondsExact(-left));
            if (view.ViewerOutcome == CombatOutcome.EnemyWon)
            {
                // 个人路径弃战已在命令处记败；会话散场没有该命令，必须在此补齐一次。
                if (view.Forfeited)
                {
                    ActionReportBook.RemoveStagedCombatItems(member, member.Duel.StagedItems.ToArray(), endAt);
                    member.RecordStats(action.Id, endAt, new PlayerStatsDelta { DuelLosses = 1, Deaths = 1 });
                    member.Duel.CooldownUntilUnixSeconds = endAt + _catalog.Duel.DefeatCooldownSeconds;
                }
                _collectors[i].DuelCooldownUntil = member.Duel.CooldownUntilUnixSeconds;
            }
            _collectors[i].DuelRecord = view.ViewerRecord?.ForViewerSlice(view.ViewerOutcome, view.Forfeited,
                endAt, view.Forfeited ? elapsed : null);
            var normal = _normalSpec.Members[i];
            ConfigureMember(member, normal);
            member.Resources.Hitpoints = Math.Min(member.Resources.Hitpoints, normal.Stats.MaxHitpoints);
            member.Resources.Manapoints = Math.Min(member.Resources.Manapoints, normal.Stats.MaxManapoints);
        }
        if (!finishing) return left;
        if (!lead.Forfeited && lead.ViewerStats is { } stats)
            foreach (var unit in stats) Canonical.Duel.ReportFor(Action.Id)!.CombatStats.MergeUnit(Canonical.DisplayName, unit);
        _duelOrigin = null;
        var search = Action.Expedition!;
        Action.Expedition = search with
        {
            PlayerHitpoints = Canonical.Resources.Hitpoints, PlayerManapoints = Canonical.Resources.Manapoints,
            Allies = search.Allies?.Select(ally =>
            {
                var member = _members[ally.MemberIndex];
                return new ExpeditionAllyState(ally.MemberIndex,
                    new(member.Resources.Hitpoints, member.Resources.Manapoints, 0, 0, 0),
                    CombatSkills: member.Combat.Skills, CombatBuffs: member.Combat.Buffs);
            }).ToArray()
        };
        SynchronizeViews();
        return left;
    }

    private DuelStagedItem[] DivideSpoils(IReadOnlyList<DuelStagedItem> pool, int index)
        => pool.GroupBy(item => item.ItemId, StringComparer.Ordinal).Select(group =>
        {
            var total = group.Sum(item => item.Quantity);
            var share = Math.Floor(total / _members.Length) + (index < total % _members.Length ? 1 : 0);
            return group.First() with { Quantity = share };
        }).Where(item => item.Quantity > 0).ToArray();

    private AssetWallet PrepareDuelWallet(int index)
    {
        var member = _members[index];
        var wallet = new AssetWallet(member.PlayerId);
        member.Settings.AutoUseSlots.Clear();
        var frozen = _normalSpec.Members[index];
        foreach (var row in _consumables ?? [])
        {
            if (row.MemberIndex != index || !ContainsSlot(frozen.DuelLoadout ?? frozen, row)) continue;
            member.Settings.AutoUseSlots.Add(new(AutoUseBar.Combat, row.SlotIndex, row.ItemId, 1, true,
                row.SustainedRemainingSeconds, row.CooldownUntilUnixSeconds, row.Group, row.ConsumableEffectPoints));
            var key = new AssetKey(new ItemId(row.ItemId));
            var available = AvailableQuantity(index, row.ItemId);
            if (available > 0 && wallet.Get(key) == 0) wallet.Credit(key, available, "simulation");
        }
        return wallet;
    }

    private void SaveDuelClocks(int index)
    {
        if (_consumables is null) return;
        foreach (var slot in _members[index].Settings.AutoUseSlots)
        {
            var s = Array.FindIndex(_consumables, row => row.MemberIndex == index && row.ItemId == slot.ItemId
                && row.Group == slot.Group && row.SlotIndex == slot.SlotIndex);
            _consumables[s] = _consumables[s] with { CooldownUntilUnixSeconds = slot.CooldownUntilUnixSeconds,
                SustainedRemainingSeconds = slot.RemainingDurationSeconds, ConsumableEffectPoints = slot.ConsumableEffectPoints };
        }
    }

    private void SettleDuelStaged(DateTimeOffset at)
    {
        if (!_spec.PvpEnabled || _duelOrigin is not null) return;
        var now = ToUnix(at);
        for (var i = 0; i < _members.Length; i++)
        {
            var staged = _members[i].Duel.StagedItems;
            if (staged.Count == 0 || staged[0].AcquiredAtUnixSeconds + _catalog.Duel.StagedSettleSeconds > now) continue;
            var mutation = new ActionMutationBatch();
            foreach (var item in ActionReportBook.SettleStagedItems(_members[i], now, _catalog.Duel.StagedSettleSeconds))
                mutation.AddAsset(new(_members[i].PlayerId, new(new ItemId(item.ItemId)), item.Quantity, "simulation"));
            CollectMutation(mutation, i);
        }
    }
}
