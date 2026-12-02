using System.Text.Json;
using Domain.Persistence;
using Domain.Simulation;

namespace Domain.Player;

/// <summary>配装自动用品绑定；余时和冷却由角色自己的槽位持有。</summary>
public sealed record PlayerLoadoutPresetAutoUse(string ActionType, int SlotIndex, string Group, string ItemId, double Quantity, bool Enabled);

/// <summary>保存权威部位，便于区分主动留空与开场已失效的装备。</summary>
public sealed record PlayerLoadoutPresetEquipment(string Slot, string ItemId, double EnhancementLevel);

/// <summary>配装只保存选择，不携带成长、资源或其他运行态。</summary>
public sealed record PlayerLoadoutPresetConfig(
    IReadOnlyList<PlayerLoadoutPresetEquipment> Equipment,
    IReadOnlyList<string?> AbilitySlots,
    IReadOnlyList<string> TraitIds,
    IReadOnlyList<PlayerLoadoutPresetAutoUse> AutoUseSlots,
    IReadOnlyDictionary<string, JsonElement[]>? AbilityTriggers = null,
    IReadOnlyDictionary<string, JsonElement[]>? ConsumableTriggers = null);

public sealed record PlayerLoadoutPreset(Guid Id, string Name, PlayerLoadoutPresetConfig Config);

/// <summary>开场已解析的合法组合；可随参与者私有回执持久交付。</summary>
public sealed record PlayerLoadoutPresetApplication(PlayerLoadoutPresetConfig Config, IReadOnlyList<string> Skipped);

/// <summary>个人行动与组队冻结共享的最终组合校验和应用。</summary>
public static class PlayerLoadoutPresets
{
    public const int MaxPresets = 24;
    public const int MaxNameLength = 32;
    // 256 个个人行动最多新增 2 MiB 配装内容，保留原有队列检查点空间。
    public const int MaxConfigBytes = 8 * 1024;
    private const int AbilitySlotCount = 16;
    private const int AutoUseSlotCount = 27;
    public static readonly PlayerLoadoutPresetConfig Empty = new([], [], [], []);

    public static PlayerLoadoutPresetConfig? Find(PlayerLoadoutState loadout, Guid? id)
    {
        if (id is null) return null;
        var target = id.Value;
        for (var i = 0; i < loadout.Presets.Count; i++)
        {
            var preset = loadout.Presets[i];
            if (preset.Id == target) return preset.Config;
        }
        throw Invalid("该配装不存在。");
    }

    public static PlayerLoadoutPresetConfig Capture(IPlayerResourceContext player, GameDataCatalog data,
        Func<AssetKey, double>? balance = null)
    {
        var equipment = CurrentEquipment(player, data);
        if (balance is not null)
        {
            var filtered = new List<PlayerLoadoutPresetEquipment>(equipment.Length);
            for (var i = 0; i < equipment.Length; i++)
            {
                var e = equipment[i];
                if (balance(EnhancementRules.KeyFor(new ItemId(e.ItemId), (int)e.EnhancementLevel))
                    - EnhancementRules.CountEnhanceLocked(player.Actions, e.ItemId, (int)e.EnhancementLevel) >= 1)
                    filtered.Add(e);
            }
            equipment = filtered.Count == equipment.Length ? equipment : filtered.ToArray();
        }
        var abilities = new string?[player.Loadout.AbilitySlots.Count];
        for (var i = 0; i < abilities.Length; i++) abilities[i] = player.Loadout.AbilitySlots[i].AbilityId;
        var slotsList = new List<PlayerLoadoutPresetAutoUse>(player.Settings.AutoUseSlots.Count);
        for (var i = 0; i < player.Settings.AutoUseSlots.Count; i++)
        {
            var slot = player.Settings.AutoUseSlots[i];
            if (slot.ItemId is not null)
                slotsList.Add(new PlayerLoadoutPresetAutoUse(slot.ActionType, slot.SlotIndex, slot.Group, slot.ItemId, slot.Quantity, slot.Enabled));
        }
        var slots = slotsList.ToArray();
        return new PlayerLoadoutPresetConfig(equipment, abilities, player.Progression.TraitIds.ToArray(), slots,
            SelectAbilityTriggers(player.Loadout.AbilityTriggers, abilities),
            SelectConsumableTriggers(player.Loadout.ConsumableTriggers, abilities, slots));
    }

    public static PlayerLoadoutPresetConfig ValidateForSave(IPlayerResourceContext player, PlayerLoadoutPresetConfig config,
        GameDataCatalog data, Func<AssetKey, double> balance)
    {
        if (config.Equipment is null || config.Equipment.Count > 24 || config.Equipment.Any(e => e is null
                || string.IsNullOrWhiteSpace(e.ItemId) || string.IsNullOrWhiteSpace(e.Slot) || !double.IsFinite(e.EnhancementLevel)
                || e.EnhancementLevel < 0 || e.EnhancementLevel > EnhancementRules.MaxLevel || e.EnhancementLevel != Math.Floor(e.EnhancementLevel))
            || config.AbilitySlots is null || config.AbilitySlots.Count > AbilitySlotCount
            || config.TraitIds is null || config.TraitIds.Count > CombatTraitRules.AllTraits.Count
            || config.AutoUseSlots is null || config.AutoUseSlots.Count > AutoUseSlotCount
            || config.AutoUseSlots.Any(s => s is null || string.IsNullOrWhiteSpace(s.ItemId)))
            throw Invalid("配装槽位无效。");
        var abilityIds = config.AbilitySlots.Where(IsAbility).Select(id => id!).ToHashSet(StringComparer.Ordinal);
        var itemIds = ConsumableIds(config.AbilitySlots, config.AutoUseSlots).ToHashSet(StringComparer.Ordinal);
        var normalized = config with
        {
            AbilityTriggers = NormalizeTriggers(config.AbilityTriggers, abilityIds, data),
            ConsumableTriggers = NormalizeTriggers(config.ConsumableTriggers, itemIds, data)
        };
        var resolved = Resolve(player, normalized, data, balance);
        if (resolved.Skipped.Count != 0) throw Invalid("配装中含有不可选或互斥的条目：" + FormatSkippedDisplayNames(resolved.Skipped, data));
        if (JsonSerializer.SerializeToUtf8Bytes(normalized, PersistenceJson.Options).Length > MaxConfigBytes)
            throw Invalid("配装配置过大，请减少自定义释放条件。");
        return normalized;
    }

    public static PlayerLoadoutPresetApplication Resolve(IPlayerResourceContext player, PlayerLoadoutPresetConfig config,
        GameDataCatalog data, Func<AssetKey, double> balance)
    {
        var skipped = new List<string>();
        var currentEquipment = CurrentEquipment(player, data);
        var equipment = new List<PlayerLoadoutPresetEquipment>();
        var seenEquipmentSlots = new HashSet<string>(StringComparer.Ordinal);
        foreach (var wanted in config.Equipment)
        {
            var slot = wanted.Slot;
            if (!seenEquipmentSlots.Add(slot)) { skipped.Add(wanted.ItemId); continue; }
            var alreadyWorn = currentEquipment.Any(item => item == wanted);
            var key = EnhancementRules.KeyFor(new ItemId(wanted.ItemId), (int)wanted.EnhancementLevel);
            if (SlotFor(data, wanted.ItemId) == slot && balance(key)
                    - EnhancementRules.CountEnhanceLocked(player.Actions, wanted.ItemId, (int)wanted.EnhancementLevel) >= 1
                && (alreadyWorn || player.Progression.RealmLevel >= CraftingRecipeRules.ResolveEquipmentRequiredLevel(wanted.ItemId, data.RawEquipments)))
            {
                equipment.Add(wanted);
                continue;
            }
            skipped.Add(wanted.ItemId);
            // 双手显示占主手；只有候选真正冲突时才退回整组。
            foreach (var item in currentEquipment)
                if ((item.Slot == slot || slot == "two-hand" && item.Slot == "weapon" || IsWeapon(slot) && item.Slot == "two-hand")
                    && !equipment.Contains(item)) equipment.Add(item);
        }
        if (equipment.Any(e => e.Slot == "two-hand") && equipment.Any(e => e.Slot is "weapon" or "off-hand")
            || equipment.Select(e => e.Slot).Distinct(StringComparer.Ordinal).Count() != equipment.Count)
        {
            skipped.Add("武器组合");
            equipment.RemoveAll(e => IsWeapon(e.Slot));
            equipment.AddRange(currentEquipment.Where(e => IsWeapon(e.Slot)));
        }

        bool TraitAllowed(string id) => id is not null && CombatTraitRules.AllTraits.ContainsKey(id) && player.Progression.UnlockedTraits.ContainsKey(id);
        var traits = config.TraitIds.Where(TraitAllowed).Distinct(StringComparer.Ordinal).ToList();
        if (traits.Count != config.TraitIds.Count) skipped.Add("未觉醒或重复的特质");
        var capacity = CombatTraitRules.CalculateCapacity(player.Progression.RealmLevel);
        if (CombatTraitRules.TotalCost(traits) > capacity)
        {
            skipped.Add("特质容量");
            traits = player.Progression.TraitIds.Where(TraitAllowed).ToList();
            if (CombatTraitRules.TotalCost(traits) > capacity) traits.Clear();
        }
        else if (traits.Count != config.TraitIds.Count)
        {
            foreach (var current in player.Progression.TraitIds.Where(TraitAllowed))
                if (!traits.Contains(current) && CombatTraitRules.TotalCost([.. traits, current]) <= capacity) traits.Add(current);
        }

        var abilities = new string?[config.AbilitySlots.Count];
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var badAbilitySlots = new List<int>();
        bool AbilityAllowed(int index, string id) => id.StartsWith("item.", StringComparison.Ordinal)
            ? index > 0 && CombatTraitRules.CanEquipTalismanInAbilitySlot(traits)
                && data.Items.TryGetValue(new ItemId(id), out var item)
                && item.Category == ItemDefinition.CategoryConsumable && item.DisplaySubCategory == TechniqueCatalog.Talisman
                && item.Consumable is { IsContinuous: false, Durable: false }
            : player.Loadout.LearnedAbilities.Contains(new AbilityId(id)) && data.Abilities.TryGetValue(id, out var ability)
                && (index == 0) == (JsonRead.Text(ability, "discipline") == "internal");
        for (var index = 0; index < abilities.Length; index++)
        {
            if (config.AbilitySlots[index] is not { } id) continue;
            if (AbilityAllowed(index, id) && ids.Add(id)) abilities[index] = id;
            else { skipped.Add(id); badAbilitySlots.Add(index); }
        }

        var autoUse = new List<PlayerLoadoutPresetAutoUse>();
        var badSlots = new HashSet<(string, string, int)>();
        var slotKeys = new HashSet<(string, string, int)>();
        // 同物品多槽上限与独特效果互斥按物品栏域（ActionType）独立计数，跨栏互不冲突。
        var autoIds = new Dictionary<(string ActionType, string ItemId), int>();
        var autoItemIds = new HashSet<string>(StringComparer.Ordinal);
        var unique = new HashSet<(string ActionType, ConsumableUniqueEffect Effect)>();
        bool TryAddAuto(PlayerLoadoutPresetAutoUse slot)
        {
            if (!AutoUseBar.IsKnown(slot.ActionType) || slot.SlotIndex < 0 || slot.SlotIndex >= AutoUseBar.SlotCountFor(slot.ActionType)
                || slot.Group is not (AutoUseSlotState.SlotGroupGeneral or AutoUseSlotState.SlotGroupPotion)
                || !double.IsFinite(slot.Quantity) || slot.Quantity <= 0 || slot.Quantity > 1_000_000
                || ids.Contains(slot.ItemId) || !data.Items.TryGetValue(new ItemId(slot.ItemId), out var item)
                || item.Category != ItemDefinition.CategoryConsumable || item.Consumable is not { } consumable
                || !consumable.UsableInBars.Contains(slot.ActionType)
                || slot.Group == AutoUseSlotState.SlotGroupPotion && (slot.ActionType != AutoUseBar.Combat
                    || item.DisplaySubCategory != ConsumableDefinition.CategoryPill || consumable.IsContinuous)) return false;
            var itemKey = (slot.ActionType, slot.ItemId);
            var count = autoIds.GetValueOrDefault(itemKey);
            var effect = consumable.UniqueEffect;
            var uniqueKey = (slot.ActionType, effect);
            if (count >= (effect == ConsumableUniqueEffect.None ? Math.Max(1, consumable.StackableSlotCount) : 1)
                || effect != ConsumableUniqueEffect.None && unique.Contains(uniqueKey)
                || !slotKeys.Add((slot.ActionType, slot.Group, slot.SlotIndex))) return false;
            if (effect != ConsumableUniqueEffect.None) unique.Add(uniqueKey);
            autoIds[itemKey] = count + 1;
            autoItemIds.Add(slot.ItemId);
            autoUse.Add(slot);
            return true;
        }
        foreach (var slot in config.AutoUseSlots.OrderBy(s => s.ActionType, StringComparer.Ordinal).ThenBy(s => s.Group, StringComparer.Ordinal).ThenBy(s => s.SlotIndex))
            if (!TryAddAuto(slot)) { skipped.Add(slot.ItemId); badSlots.Add((slot.ActionType, slot.Group, slot.SlotIndex)); }
        foreach (var index in badAbilitySlots)
            if (index < player.Loadout.AbilitySlots.Count && player.Loadout.AbilitySlots[index].AbilityId is { } previous
                && AbilityAllowed(index, previous) && !autoItemIds.Contains(previous) && ids.Add(previous)) abilities[index] = previous;
        foreach (var previous in player.Settings.AutoUseSlots)
            if (previous.ItemId is { } itemId && badSlots.Contains((previous.ActionType, previous.Group, previous.SlotIndex)))
                TryAddAuto(new(previous.ActionType, previous.SlotIndex, previous.Group, itemId, previous.Quantity, previous.Enabled));

        var abilityTriggers = ResolveTriggers(config.AbilityTriggers, player.Loadout.AbilityTriggers,
            abilities.Where(IsAbility).Select(id => id!), config.AbilitySlots.Where(IsAbility).Select(id => id!), data);
        var consumableTriggers = ResolveTriggers(config.ConsumableTriggers, player.Loadout.ConsumableTriggers,
            ConsumableIds(abilities, autoUse), ConsumableIds(config.AbilitySlots, config.AutoUseSlots), data);
        return new(new(equipment, abilities, traits, autoUse, abilityTriggers, consumableTriggers), skipped);
    }

    /// <summary>装配应用以配置为输入，按当前可变状态合并等级、时钟与未管理条件。</summary>
    public static void Apply(IPlayerResourceContext player, PlayerLoadoutPresetApplication resolved)
    {
        PreserveUnidentifiedWaves(player);
        var config = resolved.Config;
        if (!player.Progression.TraitIds.SequenceEqual(config.TraitIds))
        {
            player.Progression.SetTraits(config.TraitIds);
            player.MarkDirty(PlayerSectionKind.Progression);
        }
        var equipment = config.Equipment.Select(e => new PlayerEquipmentSlot(e.ItemId, e.EnhancementLevel)).ToArray();
        var abilities = config.AbilitySlots.Select(id => new PlayerAbilitySlot(id, id is not null
            && player.Loadout.AbilityExperiences.TryGetValue(new AbilityId(id), out var exp) ? AbilityExpCurve.LevelFor(exp) : 1)).ToArray();
        var changed = false;
        if (!player.Loadout.Equipment.SequenceEqual(equipment))
        {
            player.Loadout.Equipment.Clear();
            player.Loadout.Equipment.AddRange(equipment);
            player.Loadout.EquippedItemIds.Clear();
            player.Loadout.EquippedItemIds.AddRange(equipment.Select(e => new ItemId(e.ItemId)));
            changed = true;
        }
        if (!player.Loadout.AbilitySlots.SequenceEqual(abilities))
        {
            player.Loadout.AbilitySlots.Clear();
            player.Loadout.AbilitySlots.AddRange(abilities);
            changed = true;
        }
        changed |= ApplyTriggers(player.Loadout.AbilityTriggers, config.AbilityTriggers, config.AbilitySlots.Where(IsAbility).Select(id => id!));
        changed |= ApplyTriggers(player.Loadout.ConsumableTriggers, config.ConsumableTriggers, ConsumableIds(config.AbilitySlots, config.AutoUseSlots));
        if (changed) player.MarkDirty(PlayerSectionKind.Loadout);
        var autoUse = MergeAutoUse(player.Settings.AutoUseSlots, config.AutoUseSlots);
        if (!player.Settings.AutoUseSlots.SequenceEqual(autoUse))
        {
            player.Settings.AutoUseSlots.Clear();
            player.Settings.AutoUseSlots.AddRange(autoUse);
            player.MarkDirty(PlayerSectionKind.Settings);
        }
    }

    /// <summary>v52 的旧波没有身份列表，在首次改变术法配置前补录，不能事后从新穿戴回推。</summary>
    internal static void PreserveUnidentifiedWaves(IPlayerResourceContext player)
    {
        CombatWaveAbility[]? oldWave = null;
        foreach (var action in player.Actions)
            if (action.Participation is null && action.Expedition is { Phase: CombatExpeditionPhase.Combat, PlayerWaveAbilities: null } expedition)
            {
                action.Expedition = expedition with { PlayerWaveAbilities = oldWave ??= CaptureWaveAbilities(player.Loadout) };
                player.MarkDirty(PlayerSectionKind.ActionQueue);
            }
    }

    public static CombatWaveAbility[] CaptureWaveAbilities(PlayerLoadoutState loadout)
        => loadout.AbilitySlots.Where(slot => slot.AbilityId is not null).Select(slot =>
        {
            var id = slot.AbilityId!;
            var map = id.StartsWith("item.", StringComparison.Ordinal) ? loadout.ConsumableTriggers : loadout.AbilityTriggers;
            return new CombatWaveAbility(slot, map.TryGetValue(id, out var triggers) ? triggers : null);
        }).ToArray();

    public static IReadOnlyList<AutoUseSlotState> MergeAutoUse(IReadOnlyList<AutoUseSlotState> current, IReadOnlyList<PlayerLoadoutPresetAutoUse> selected)
    {
        var previous = current.ToDictionary(slot => (slot.ActionType, slot.Group, slot.SlotIndex));
        var result = new List<AutoUseSlotState>(Math.Max(previous.Count, selected.Count));
        foreach (var slot in selected)
        {
            previous.Remove((slot.ActionType, slot.Group, slot.SlotIndex), out var old);
            result.Add(new(slot.ActionType, slot.SlotIndex, slot.ItemId, slot.Quantity, slot.Enabled,
                slot.Enabled && old?.ItemId == slot.ItemId ? old.RemainingDurationSeconds : 0,
                old?.CooldownUntilUnixSeconds ?? 0, slot.Group));
        }
        result.AddRange(previous.Values.Select(slot => slot with { ItemId = null, Enabled = false, RemainingDurationSeconds = 0 }));
        return result.OrderBy(slot => slot.ActionType, StringComparer.Ordinal).ThenBy(slot => slot.Group, StringComparer.Ordinal).ThenBy(slot => slot.SlotIndex).ToArray();
    }

    /// <summary>只记录曾应用预设的活跃实例；其他实际接手的行动负责清除它。</summary>
    public static void ObserveHandoff(IPlayerResourceContext player, Guid? presetActionId)
    {
        if (player.Settings.AppliedPresetActionId == presetActionId) return;
        player.Settings.AppliedPresetActionId = presetActionId;
        player.MarkDirty(PlayerSectionKind.Settings);
    }

    private static bool ApplyTriggers(VersionedDictionary<string, JsonElement[]> current, IReadOnlyDictionary<string, JsonElement[]>? selected,
        IEnumerable<string> managed)
    {
        var changed = false;
        foreach (var id in managed.Distinct(StringComparer.Ordinal))
        {
            if (selected is not null && selected.TryGetValue(id, out var triggers))
            {
                if (current.TryGetValue(id, out var old) && old.Length == triggers.Length
                    && old.Zip(triggers).All(pair => JsonElement.DeepEquals(pair.First, pair.Second))) continue;
                current[id] = triggers;
                changed = true;
            }
            else changed |= current.Remove(id);
        }
        return changed;
    }

    private static Dictionary<string, JsonElement[]>? ResolveTriggers(IReadOnlyDictionary<string, JsonElement[]>? selected,
        IReadOnlyDictionary<string, JsonElement[]> current, IEnumerable<string> applied, IEnumerable<string> requested, GameDataCatalog data)
    {
        var requestedIds = requested.ToHashSet(StringComparer.Ordinal);
        var result = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
        foreach (var id in applied.Distinct(StringComparer.Ordinal))
        {
            var from = requestedIds.Contains(id) ? selected : current;
            if (from?.TryGetValue(id, out var triggers) == true && triggers.All(rule => JsonRead.Text(rule, "condition") != "buff-stacks"
                || data.TriggerBuffIds.Contains(JsonRead.Text(rule, "buffId") ?? string.Empty))) result.Add(id, triggers);
        }
        return result.Count == 0 ? null : result;
    }

    private static Dictionary<string, JsonElement[]>? SelectAbilityTriggers(VersionedDictionary<string, JsonElement[]> source, string?[] abilities)
    {
        if (source.Count == 0 || abilities.Length == 0) return null;
        Dictionary<string, JsonElement[]>? result = null;
        for (var i = 0; i < abilities.Length; i++)
        {
            var id = abilities[i];
            if (IsAbility(id) && source.TryGetValue(id!, out var triggers))
                (result ??= new Dictionary<string, JsonElement[]>(StringComparer.Ordinal))[id!] = triggers;
        }
        return result;
    }

    private static Dictionary<string, JsonElement[]>? SelectConsumableTriggers(
        VersionedDictionary<string, JsonElement[]> source,
        string?[] abilities,
        PlayerLoadoutPresetAutoUse[] autoUse)
    {
        if (source.Count == 0) return null;
        Dictionary<string, JsonElement[]>? result = null;
        for (var i = 0; i < abilities.Length; i++)
        {
            var id = abilities[i];
            if (id?.StartsWith("item.", StringComparison.Ordinal) == true && source.TryGetValue(id, out var triggers))
                (result ??= new Dictionary<string, JsonElement[]>(StringComparer.Ordinal))[id] = triggers;
        }
        for (var i = 0; i < autoUse.Length; i++)
        {
            var id = autoUse[i].ItemId;
            if (source.TryGetValue(id, out var triggers))
                (result ??= new Dictionary<string, JsonElement[]>(StringComparer.Ordinal))[id] = triggers;
        }
        return result;
    }

    private static Dictionary<string, JsonElement[]>? NormalizeTriggers(IReadOnlyDictionary<string, JsonElement[]>? source, HashSet<string> ids, GameDataCatalog data)
    {
        if (source is null || source.Count == 0) return null;
        if (source.Count > ids.Count) throw Invalid("释放条件只能配置给本套已装配条目。");
        var result = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
        foreach (var (id, rules) in source)
        {
            if (!ids.Contains(id) || rules is null || rules.Length > SkillTriggerEvaluator.MaxTriggersPerList)
                throw Invalid("配装释放条件无效。");
            var items = new JsonElement[rules.Length];
            for (var i = 0; i < rules.Length; i++)
            {
                var rule = rules[i];
                if (rule.ValueKind != JsonValueKind.Object) throw Invalid("配装释放条件无效。");
                SkillTriggerEvaluator.ValidateTrigger(rule, data.TriggerBuffIds);
                var condition = JsonRead.Text(rule, "condition")!;
                var comparator = JsonRead.Text(rule, "comparator")!;
                var clean = new Dictionary<string, object> { ["dependency"] = JsonRead.Text(rule, "dependency")!,
                    ["condition"] = condition, ["comparator"] = comparator };
                if (comparator is not ("is-active" or "is-inactive"))
                {
                    if (!rule.TryGetProperty("value", out var raw) || raw.ValueKind != JsonValueKind.Number
                        || !raw.TryGetDouble(out var value) || !double.IsFinite(value) || value < 0) throw Invalid("配装释放条件阈值无效。");
                    clean.Add("value", value);
                }
                else clean.Add("value", 0);
                if (condition == "buff-stacks") clean.Add("buffId", JsonRead.Text(rule, "buffId")!);
                items[i] = JsonSerializer.SerializeToElement(clean, PersistenceJson.Options);
            }
            result.Add(id, items);
        }
        return result;
    }

    private static PlayerLoadoutPresetEquipment[] CurrentEquipment(IPlayerResourceContext player, GameDataCatalog data)
    {
        if (player.Loadout.Equipment.Count == 0) return [];
        var list = new List<PlayerLoadoutPresetEquipment>(player.Loadout.Equipment.Count);
        for (var i = 0; i < player.Loadout.Equipment.Count; i++)
        {
            var e = player.Loadout.Equipment[i];
            if (SlotFor(data, e.ItemId) is { } slot)
                list.Add(new PlayerLoadoutPresetEquipment(slot, e.ItemId, e.EnhancementLevel));
        }
        return list.ToArray();
    }

    private static IEnumerable<string> ConsumableIds(IEnumerable<string?> abilities, IEnumerable<PlayerLoadoutPresetAutoUse> autoUse)
        => abilities.Where(id => id?.StartsWith("item.", StringComparison.Ordinal) == true).Select(id => id!).Concat(autoUse.Select(slot => slot.ItemId));

    public static string ResolveSkippedDisplayName(string entry, GameDataCatalog? data)
    {
        if (data is null || string.IsNullOrWhiteSpace(entry)) return entry;
        if (data.RawEquipments.TryGetValue(entry, out var equip)
            && equip.TryGetProperty("name", out var equipName) && equipName.ValueKind == JsonValueKind.String
            && !string.IsNullOrWhiteSpace(equipName.GetString()))
            return equipName.GetString()!;
        if (data.Items.TryGetValue(new ItemId(entry), out var item) && !string.IsNullOrWhiteSpace(item.Name))
            return item.Name;
        if (data.Abilities.TryGetValue(entry, out var ability)
            && ability.TryGetProperty("name", out var abilityName) && abilityName.ValueKind == JsonValueKind.String
            && !string.IsNullOrWhiteSpace(abilityName.GetString()))
            return abilityName.GetString()!;
        if (CombatTraitRules.AllTraits.TryGetValue(entry, out var trait) && !string.IsNullOrWhiteSpace(trait.Name))
            return trait.Name;
        return entry;
    }

    public static string[] ResolveSkippedDisplayNames(IReadOnlyList<string> skipped, GameDataCatalog? data)
    {
        if (skipped.Count == 0) return [];
        var names = new string[skipped.Count];
        for (var i = 0; i < skipped.Count; i++) names[i] = ResolveSkippedDisplayName(skipped[i], data);
        return names;
    }

    public static string FormatSkippedDisplayNames(IReadOnlyList<string> skipped, GameDataCatalog? data)
        => skipped.Count == 0 ? string.Empty : string.Join("、", ResolveSkippedDisplayNames(skipped, data));

    private static bool IsAbility(string? id) => id?.StartsWith("ability.", StringComparison.Ordinal) == true;
    private static bool IsWeapon(string slot) => slot is "weapon" or "off-hand" or "two-hand";
    private static string? SlotFor(GameDataCatalog data, string id) => data.RawEquipments.TryGetValue(id, out var definition) ? JsonRead.Text(definition, "slot") : null;
    private static DomainException Invalid(string message) => new(DomainErrorCode.InvalidArgument, message);
}
