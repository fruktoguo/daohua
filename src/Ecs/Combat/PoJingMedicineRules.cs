using Domain.Combat;
using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;
using Domain.Simulation;
using static DaoHua.Ecs.DuelScriptEngine;

namespace DaoHua.Ecs;

/// <summary>心魔双方即时槽按同一战态冻结决策；本体持续槽仍由行动资源相位扣账。心魔永不持有钱包。</summary>
internal static class PoJingMedicineRules
{
    private static DuelConsumableRuntime? Runtime(GameDataCatalog data, PoJingMedicine medicine)
    {
        var runtime = BuildConsumableRuntime(data, medicine.Slots, medicine.Triggers, medicine.Balances);
        if (runtime is not null) runtime.StrikeUseCount = medicine.StrikeUseCount;
        return runtime;
    }

    internal static PoJingMedicine Shift(PoJingMedicine state, double seconds) => state with
    {
        Slots = state.Slots.Select(s => s with
        {
            InitialCooldownRemainingSeconds = s.InitialCooldownRemainingSeconds > 0 ? s.InitialCooldownRemainingSeconds + seconds : 0,
            InitialSustainedRemainingSeconds = s.InitialSustainedRemainingSeconds > 0 ? s.InitialSustainedRemainingSeconds + seconds : 0
        }).ToArray()
    };

    internal static double NextWake(CombatEncounterState battle, GameDataCatalog data)
        => NextConsumableWake(battle, [Runtime(data, battle.PoJing!.SelfMedicine!)],
            [Runtime(data, battle.PoJing.Medicine!)], [], []);

    internal static IReadOnlyList<AssetDelta> Apply(CombatEncounterState battle, IPlayerResourceContext player, GameDataCatalog data,
        AssetWallet wallet, IReadOnlyDictionary<AssetKey, double>? pending, DateTimeOffset at, out bool activated)
    {
        activated = false;
        if (battle.Outcome != CombatOutcome.Running || battle.PoJing is not { Medicine: { } copy, SelfMedicine: { } self } trial
            || Runtime(data, self) is not { } a || Runtime(data, copy) is not { } b) return [];
        a.SustainedSlots.Clear();
        foreach (var id in a.Balances.Keys)
        {
            var key = new AssetKey(new ItemId(id));
            a.Balances[id] = Math.Min(a.Balances[id], wallet.Get(key) + (pending?.GetValueOrDefault(key) ?? 0));
        }
        var before = new Dictionary<string, double>(a.Balances);
        var work = new ConsumableWork(battle, CombatSide.SideA, [a], [b], battle.StatsBook ?? new(), [],
            [battle.Player.Hitpoints], [battle.Enemies[0].Hitpoints], [default], [default], [battle.Player.Shield], [battle.Enemies[0].Shield]);
        work.PlanSustained();
        if (work.HasSustained)
        {
            work.CommitSustained();
            activated = true;
        }
        work.PlanInstant();
        if (work.HasInstant)
        {
            work.CommitInstant();
            activated = true;
        }
        if (!activated) return [];
        var nextSelf = Capture(self, a);
        battle.PoJing = trial with { Medicine = Capture(copy, b), SelfMedicine = nextSelf };
        var now = at.ToUnixTimeMilliseconds() / 1000d;
        foreach (var slot in nextSelf.Slots)
        {
            if (slot.InitialCooldownRemainingSeconds <= battle.ElapsedSeconds) continue;
            var until = now + slot.InitialCooldownRemainingSeconds - battle.ElapsedSeconds;
            if (slot.Group == AutoUseSlotState.SlotGroupAbility || data.Items[new ItemId(slot.ItemId)].DisplaySubCategory == TechniqueCatalog.Talisman)
            {
                player.Combat.TalismanCooldowns[slot.ItemId] = until;
                player.MarkDirty(PlayerSectionKind.Combat);
            }
            for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
            {
                var real = player.Settings.AutoUseSlots[i];
                if (real.ActionType != AutoUseBar.Combat || real.ItemId != slot.ItemId) continue;
                player.Settings.AutoUseSlots[i] = real with { CooldownUntilUnixSeconds = until };
                player.MarkDirty(PlayerSectionKind.Settings);
            }
        }
        return a.Balances.Where(pair => pair.Value < before[pair.Key])
            .Select(pair => new AssetDelta(player.PlayerId, new AssetKey(new ItemId(pair.Key)), pair.Value - before[pair.Key], "auto-use")).ToArray();
    }

    private static PoJingMedicine Capture(PoJingMedicine previous, DuelConsumableRuntime runtime)
    {
        var slots = previous.Slots.Select(slot =>
        {
            var current = runtime.InstantSlots.Concat(runtime.SustainedSlots)
                .FirstOrDefault(s => s.SlotIndex == slot.SlotIndex && s.Item.Id.Value == slot.ItemId);
            return current is null ? slot : slot with { InitialCooldownRemainingSeconds = current.AvailableAtSeconds,
                InitialSustainedRemainingSeconds = current.SustainedExpiresAtSeconds, ConsumableEffectPoints = current.ConsumableEffectPoints };
        }).ToArray();
        return new PoJingMedicine(slots, runtime.Balances, previous.Triggers, runtime.StrikeUseCount);
    }
}
