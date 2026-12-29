using System.Text.Json;
using Domain.Simulation;

namespace Domain.Player;

/// <summary>战斗装配按行动冻结，临时视图只交换配置，不复制战斗资源、库存或成长。</summary>
public static class CombatLoadouts
{
    public static void Freeze(IPlayerResourceContext player, IPlayerActionState action, GameDataCatalog data,
        Func<AssetKey, double> balance)
    {
        var normal = PlayerLoadoutPresets.Capture(player, data);
        PlayerLoadoutPresetConfig? Special(PlayerLoadoutPresetConfig? preset)
        {
            if (preset is null) return null;
            var resolved = PlayerLoadoutPresets.Resolve(player, preset, data, balance).Config;
            return resolved with
            {
                AbilityTriggers = Overlay(normal.AbilityTriggers, resolved.AbilityTriggers),
                ConsumableTriggers = Overlay(normal.ConsumableTriggers, resolved.ConsumableTriggers),
                JindanPathId = resolved.JindanPathId ?? normal.JindanPathId,
                FrozenStatOrder = resolved.EquipmentStatOrder ?? normal.EquipmentStatOrder
            };
        }
        var boss = Special(action.Intent.LoadoutPreset?.BossPreset);
        var duel = action.Intent.PvpEnabled ? Special(action.Intent.LoadoutPreset?.DuelPreset) : null;
        List<AutoUseSlotState>? clocks = null;
        foreach (var slot in normal.AutoUseSlots.Concat(boss?.AutoUseSlots ?? []).Concat(duel?.AutoUseSlots ?? [])
            .Where(s => s.Enabled && s.ActionType == AutoUseBar.Combat).DistinctBy(s => (s.Group, s.SlotIndex, s.ItemId)))
        {
            var key = new AutoUseSlotState(slot.ActionType, slot.SlotIndex, slot.ItemId, slot.Quantity, true, Group: slot.Group);
            (clocks ??= []).Add(player.Settings.AutoUseSlots.Find(s => SameSlot(s, key)) ?? key);
        }
        action.FrozenLoadout = normal with
        {
            FrozenStatOrder = player.Progression.RealmLevel >= PlayerLoadoutState.EquipmentStatOrderUnlockLevel
                ? player.Loadout.EquipmentStatOrder : null,
            BossPreset = boss,
            DuelPreset = duel,
            CombatClocks = clocks?.ToArray()
        };
        player.MarkDirty(PlayerSectionKind.ActionQueue);
    }

    private static IReadOnlyDictionary<string, JsonElement[]>? Overlay(IReadOnlyDictionary<string, JsonElement[]>? original,
        IReadOnlyDictionary<string, JsonElement[]>? overrides)
    {
        if (overrides is null || overrides.Count == 0) return original;
        var result = original is null ? new Dictionary<string, JsonElement[]>(StringComparer.Ordinal) : new(original, StringComparer.Ordinal);
        foreach (var pair in overrides) result[pair.Key] = pair.Value;
        return result;
    }

    internal static IDisposable? Enter(IPlayerResourceContext player, PlayerLoadoutPresetConfig? frozen, GameDataCatalog data)
    {
        // 多数帧没有手动编辑，也没有切换；嵌套资源推进沿用外层装配。
        if (frozen is null) return null;
        var action = player.Actions.Count > 0 ? player.Actions[0] : null;
        // 特殊战使用开场已冻结的独立顺位；无覆盖继承普通战，编辑态只供下一场使用。
        var order = frozen.FrozenStatOrder ?? action?.FrozenLoadout?.FrozenStatOrder;
        var matches = (order is null || player.Loadout.MatchesStatOrder(order)) && Matches(player, frozen);
        // 仅进入有效配装时刷新，退出作用域恢复的编辑态不是本场装备。
        if (matches) QiwuRules.RefreshActiveEffects(player, data);
        if (matches && action?.FrozenLoadout?.CombatClocks is null) return null;
        // 进入子作用域前先保存外层尚未提交的扣时，否则反向切回时会从旧值重放。
        player.Settings.CombatClockScope?.Save();
        var clocks = action?.FrozenLoadout?.CombatClocks;
        var original = matches ? null : PlayerLoadoutPresets.Capture(player, data) with
        {
            FrozenStatOrder = order is null ? null : player.Loadout.EquipmentStatOrder
        };
        var previous = matches ? null : player.Settings.AutoUseSlots.ToArray();
        try
        {
            if (!matches)
            {
                Install(player, order is null ? frozen : frozen with { FrozenStatOrder = order }, data);
                QiwuRules.RefreshActiveEffects(player, data);
            }
            if (clocks is not null) ApplyClocks(player, clocks);
        }
        catch
        {
            if (original is not null) Install(player, original, data);
            throw;
        }
        var restore = new Restore(player, original, previous, data, action, player.Settings.CombatClockScope);
        if (clocks is not null) player.Settings.CombatClockScope = restore;
        return restore;
    }

    private static bool SameSlot(AutoUseSlotState a, AutoUseSlotState b)
        => a.ActionType == b.ActionType && a.Group == b.Group && a.SlotIndex == b.SlotIndex && a.ItemId == b.ItemId;

    private static void ApplyClocks(IPlayerResourceContext player, IReadOnlyList<AutoUseSlotState> clocks)
    {
        var slots = player.Settings.AutoUseSlots;
        for (var i = 0; i < slots.Count; i++)
        {
            var slot = slots[i];
            if (!slot.Enabled || slot.ItemId is null) continue;
            for (var j = 0; j < clocks.Count; j++)
            {
                var clock = clocks[j];
                if (!SameSlot(slot, clock)) continue;
                var cd = Math.Max(slot.CooldownUntilUnixSeconds, clock.CooldownUntilUnixSeconds);
                if (slot.RemainingDurationSeconds != clock.RemainingDurationSeconds || slot.CooldownUntilUnixSeconds != cd
                    || slot.ConsumableEffectPoints != clock.ConsumableEffectPoints)
                {
                    slots[i] = slot with { RemainingDurationSeconds = clock.RemainingDurationSeconds, CooldownUntilUnixSeconds = cd, ConsumableEffectPoints = clock.ConsumableEffectPoints };
                    player.MarkDirty(PlayerSectionKind.Settings);
                }
                break;
            }
        }
    }

    private static bool Matches(IPlayerResourceContext player, PlayerLoadoutPresetConfig config)
    {
        var loadout = player.Loadout;
        if (loadout.Equipment.Count != config.Equipment.Count || loadout.AbilitySlots.Count != config.AbilitySlots.Count
            || loadout.FabaoItemId != config.FabaoItemId || loadout.FabaoEnabled != config.FabaoEnabled
            || loadout.FabaoEnhancementLevel != config.FabaoEnhancementLevel
            || loadout.JindanThreshold != config.JindanThreshold || loadout.FabaoThreshold != config.FabaoThreshold
            || player.Progression.Jindan.ActivePathId != config.JindanPathId
            || !player.Progression.TraitIds.SequenceEqual(config.TraitIds)) return false;
        for (var i = 0; i < config.Equipment.Count; i++)
            if (loadout.Equipment[i].ItemId != config.Equipment[i].ItemId
                || loadout.Equipment[i].EnhancementLevel != config.Equipment[i].EnhancementLevel) return false;
        for (var i = 0; i < config.AbilitySlots.Count; i++)
            if (loadout.AbilitySlots[i].AbilityId != config.AbilitySlots[i]) return false;
        var index = 0;
        foreach (var slot in player.Settings.AutoUseSlots)
        {
            if (slot.ItemId is null) continue;
            if (index == config.AutoUseSlots.Count) return false;
            var desired = config.AutoUseSlots[index++];
            if (slot.ItemId != desired.ItemId || slot.Enabled != desired.Enabled || slot.Quantity != desired.Quantity
                || slot.Group != desired.Group || slot.ActionType != desired.ActionType || slot.SlotIndex != desired.SlotIndex) return false;
        }
        return index == config.AutoUseSlots.Count && Equal(loadout.AbilityTriggers, config.AbilityTriggers)
            && Equal(loadout.ConsumableTriggers, config.ConsumableTriggers);
    }

    private static bool Equal(VersionedDictionary<string, JsonElement[]> current, IReadOnlyDictionary<string, JsonElement[]>? wanted)
    {
        if (current.Count != (wanted?.Count ?? 0)) return false;
        if (wanted is null) return true;
        foreach (var (id, rules) in wanted)
        {
            if (!current.TryGetValue(id, out var actual) || actual.Length != rules.Length) return false;
            for (var i = 0; i < rules.Length; i++)
                if (!JsonElement.DeepEquals(actual[i], rules[i])) return false;
        }
        return true;
    }

    private static void Install(IPlayerResourceContext player, PlayerLoadoutPresetConfig config, GameDataCatalog data)
    {
        // 此处只恢复开场定格或刚捕获的编辑态，不是新装配命令。已装备特质与觉醒记录独立存储，
        // 不能在每次恢复时重跑 SetTraits 的觉醒准入，也不能为缺失的成长记录补发觉醒。
        var traits = player.Progression.TraitIds;
        if (!traits.SequenceEqual(config.TraitIds))
        {
            traits.Clear();
            traits.AddRange(config.TraitIds);
            player.MarkDirty(PlayerSectionKind.Progression);
        }
        if (config.FrozenStatOrder is { } order) player.Loadout.SetEquipmentStatOrder(order);
        PlayerLoadoutPresets.Apply(player, new(config, []), data, temporary: true);
        // 预设缺键表示跟随，而战斗快照缺键表示当时无条件，不能漏入后来编辑的触发条件。
        void Replace(VersionedDictionary<string, JsonElement[]> current, IReadOnlyDictionary<string, JsonElement[]>? desired)
        {
            if (Equal(current, desired)) return;
            current.Clear();
            if (desired is not null) foreach (var pair in desired) current[pair.Key] = pair.Value;
            player.MarkDirty(PlayerSectionKind.Loadout);
        }
        Replace(player.Loadout.AbilityTriggers, config.AbilityTriggers);
        Replace(player.Loadout.ConsumableTriggers, config.ConsumableTriggers);
    }

    internal sealed class Restore(IPlayerResourceContext player, PlayerLoadoutPresetConfig? original,
        AutoUseSlotState[]? previous, GameDataCatalog data, IPlayerActionState? action, Restore? outer) : IDisposable
    {
        public void Save()
        {
            // 每次从行动取最新根，内层切装提交的其他物品时钟不能被外层旧快照覆盖。
            if (action?.FrozenLoadout is { CombatClocks: { } clocks } root)
            {
                AutoUseSlotState[]? updated = null;
                foreach (var slot in player.Settings.AutoUseSlots)
                {
                    if (!slot.Enabled || slot.ActionType != AutoUseBar.Combat) continue;
                    for (var i = 0; i < clocks.Count; i++)
                    {
                        var old = clocks[i];
                        if (!SameSlot(slot, old)) continue;
                        if (old.RemainingDurationSeconds != slot.RemainingDurationSeconds || old.CooldownUntilUnixSeconds != slot.CooldownUntilUnixSeconds
                            || old.ConsumableEffectPoints != slot.ConsumableEffectPoints)
                            (updated ??= clocks.ToArray())[i] = slot;
                        break;
                    }
                }
                if (updated is not null)
                {
                    action.FrozenLoadout = root with { CombatClocks = updated };
                    player.MarkDirty(PlayerSectionKind.ActionQueue);
                }
            }
        }

        public void Dispose()
        {
            player.Settings.CombatClockScope = outer;
            Save();
            if (original is null) return;
            Install(player, original, data);
            ApplyClocks(player, previous!);
            if (action?.FrozenLoadout?.CombatClocks is { } latest) ApplyClocks(player, latest);
        }
    }
}
