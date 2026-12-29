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
    IReadOnlyDictionary<string, JsonElement[]>? ConsumableTriggers = null,
    /// <summary>可选金丹道途覆盖（null 表示跟随当前不切换；非空表示切至该已证道途）。</summary>
    string? JindanPathId = null,
    // 妖王、斗法和跟随当前标记仅由行动入队或队伍就绪时组装。
    PlayerLoadoutPresetConfig? BossPreset = null,
    PlayerLoadoutPresetConfig? DuelPreset = null,
    bool UseCurrent = false,
    string FabaoItemId = "",
    double JindanThreshold = 50,
    double FabaoThreshold = 60,
    bool FabaoEnabled = true,
    int FabaoEnhancementLevel = 0)
{
    /// <summary>仅行动冻结根持有，普通、妖王与斗法按槽位和物品共用；不属于可保存预设。</summary>
    public IReadOnlyList<AutoUseSlotState>? CombatClocks { get; init; }
    /// <summary>命名配装可选炼化顺位；null 表示跟随当前，不覆盖角色顺位。</summary>
    public string[]? EquipmentStatOrder { get; init; }
    /// <summary>仅战斗开场和临时恢复使用的最终冻结顺位，不允许在命名预设中写入。</summary>
    public string[]? FrozenStatOrder { get; init; }
}

/// <summary>玩家命名保存的单套配装预设，包含唯一标识、展示名与完整装配选择。</summary>
/// <param name="Id">配装预设唯一 ID。</param>
/// <param name="Name">预设展示名（长度受 <see cref="PlayerLoadoutPresets.MaxNameLength"/> 限制）。</param>
/// <param name="Config">预设的装备、术法、特质、自动用品及触发条件选择。</param>
public sealed record PlayerLoadoutPreset(Guid Id, string Name, PlayerLoadoutPresetConfig Config);

/// <summary>开场已解析的合法组合；可随参与者私有回执持久交付。</summary>
public sealed record PlayerLoadoutPresetApplication(PlayerLoadoutPresetConfig Config, IReadOnlyList<string> Skipped);

/// <summary>配装预设保存校验失败异常，携带细分预设错误码与被拒绝的条目列表。</summary>
public sealed class LoadoutPresetValidationException(
    string presetErrorCode,
    string message,
    IReadOnlyList<string>? skippedEntries = null) : DomainException(DomainErrorCode.InvalidArgument, message)
{
    /// <summary>面向前端精确区分的配装校验错误码（如 <c>LOADOUT_PRESET_INVALID_ITEMS</c>、<c>LOADOUT_PRESET_TOO_LARGE</c>）。</summary>
    public string PresetErrorCode { get; } = presetErrorCode;

    /// <summary>校验过程中因缺货、未习得、互斥或超容而被拒绝的原始条目清单。</summary>
    public IReadOnlyList<string>? SkippedEntries { get; } = skippedEntries;
}

/// <summary>个人行动与组队冻结共享的最终组合校验和应用。</summary>
public static class PlayerLoadoutPresets
{
    /// <summary>单角色最多可保存的配装预设数量上限。</summary>
    public const int MaxPresets = 24;
    /// <summary>配装预设名称最大字符长度。</summary>
    public const int MaxNameLength = 32;
    /// <summary>单套配装序列化 UTF-8 字节上限（8 KiB）；256 个个人行动最多新增 2 MiB，保留原有队列检查点空间。</summary>
    public const int MaxConfigBytes = 8 * 1024;
    private const int AbilitySlotCount = 16;
    private const int AutoUseSlotCount = 27;
    /// <summary>空配装配置单例（所有槽位均为空集合）。</summary>
    public static readonly PlayerLoadoutPresetConfig Empty = new([], [], [], []);

    /// <summary>按预设 ID 在玩家配装列表中查找配置；传入 null 返回 null，找不到时抛出参数无效异常。</summary>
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

    /// <summary>采集玩家当前穿戴的装备、功法、特质、自动用品与释放条件为一套配装配置；提供 <paramref name="balance"/> 时自动剔除无可用库存或强化锁定中的装备。</summary>
    /// <param name="player">玩家资源与状态上下文。</param>
    /// <param name="data">游戏配表目录。</param>
    /// <param name="balance">可选资产余额查询委托；非空时过滤掉可用数量不足 1 的装备。</param>
    /// <returns>与当前角色装配一致的配装配置快照。</returns>
    public static PlayerLoadoutPresetConfig Capture(IPlayerResourceContext player, GameDataCatalog data,
        Func<AssetKey, double>? balance = null)
    {
        var equipment = CurrentEquipment(player, data);
        var fabao = player.Loadout.FabaoItemId;
        if (balance is not null)
        {
            if (fabao.Length != 0 && !HasFabao(player, fabao, player.Loadout.FabaoEnhancementLevel, balance)) fabao = "";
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
        return new PlayerLoadoutPresetConfig(
            equipment,
            abilities,
            player.Progression.TraitIds.ToArray(),
            slots,
            PlayerAggregate.CloneTriggerMap(player.Loadout.AbilityTriggers),
            PlayerAggregate.CloneTriggerMap(player.Loadout.ConsumableTriggers),
            player.Progression.Jindan.ActivePathId,
            FabaoItemId: fabao, JindanThreshold: player.Loadout.JindanThreshold,
            FabaoThreshold: player.Loadout.FabaoThreshold, FabaoEnabled: player.Loadout.FabaoEnabled,
            FabaoEnhancementLevel: fabao.Length == 0 ? 0 : player.Loadout.FabaoEnhancementLevel)
        {
            EquipmentStatOrder = player.Progression.RealmLevel >= PlayerLoadoutState.EquipmentStatOrderUnlockLevel
                ? player.Loadout.EquipmentStatOrder : null
        };
    }

    private static bool HasFabao(IPlayerResourceContext player, string itemId, int level, Func<AssetKey, double> balance)
        => balance(EnhancementRules.KeyFor(new ItemId(itemId), level))
            - EnhancementRules.CountEnhanceLocked(player.Actions, itemId, level) >= 1;

    /// <summary>裁剪配装中不属于当前已装配功法或消耗品的触发条件键（供导入当前装配保存前规整使用）。</summary>
    public static PlayerLoadoutPresetConfig FilterTriggersToEquipped(PlayerLoadoutPresetConfig config)
    {
        var abilityIds = config.AbilitySlots.Where(IsAbility).Select(id => id!).ToHashSet(StringComparer.Ordinal);
        var itemIds = ConsumableIds(config.AbilitySlots, config.AutoUseSlots).ToHashSet(StringComparer.Ordinal);
        return config with
        {
            AbilityTriggers = FilterTriggerKeys(config.AbilityTriggers, abilityIds),
            ConsumableTriggers = FilterTriggerKeys(config.ConsumableTriggers, itemIds)
        };
    }

    private static Dictionary<string, JsonElement[]>? FilterTriggerKeys(
        IReadOnlyDictionary<string, JsonElement[]>? source,
        HashSet<string> allowedIds)
    {
        if (source is null || source.Count == 0 || allowedIds.Count == 0) return null;
        Dictionary<string, JsonElement[]>? filtered = null;
        foreach (var (id, rules) in source)
        {
            if (!allowedIds.Contains(id)) continue;
            filtered ??= new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
            filtered[id] = rules;
        }
        return filtered;
    }

    /// <summary>保存前严格校验并规整配装配置：要求所有槽位合法、无冲突/跳过条目且序列化体积不超过 <see cref="MaxConfigBytes"/>。</summary>
    /// <param name="player">玩家状态上下文（用于校验库存、境界门槛、已学功法与已觉醒特质）。</param>
    /// <param name="config">待保存的原始配装配置。</param>
    /// <param name="data">游戏配表目录。</param>
    /// <param name="balance">玩家实时资产余额查询委托。</param>
    /// <returns>释放条件经规整后的合法配装配置。</returns>
    public static PlayerLoadoutPresetConfig ValidateForSave(IPlayerResourceContext player, PlayerLoadoutPresetConfig config,
        GameDataCatalog data, Func<AssetKey, double> balance)
    {
        if (config.UseCurrent || config.BossPreset is not null || config.DuelPreset is not null || config.CombatClocks is not null
            || config.FrozenStatOrder is not null
            || config.Equipment is null || config.Equipment.Count > 24 || config.Equipment.Any(e => e is null
                || string.IsNullOrWhiteSpace(e.ItemId) || string.IsNullOrWhiteSpace(e.Slot) || !double.IsFinite(e.EnhancementLevel)
                || e.EnhancementLevel < 0 || e.EnhancementLevel > EnhancementRules.MaxLevel || e.EnhancementLevel != Math.Floor(e.EnhancementLevel))
            || config.AbilitySlots is null || config.AbilitySlots.Count > AbilitySlotCount
            || config.TraitIds is null || config.TraitIds.Count > CombatTraitRules.AllTraits.Count
            || config.AutoUseSlots is null || config.AutoUseSlots.Count > AutoUseSlotCount
            || config.AutoUseSlots.Any(s => s is null || string.IsNullOrWhiteSpace(s.ItemId)))
            throw Invalid("配装槽位无效。");
        if (config.EquipmentStatOrder is { } statOrder &&
            (player.Progression.RealmLevel < PlayerLoadoutState.EquipmentStatOrderUnlockLevel || !PlayerLoadoutState.IsValidStatOrder(statOrder)))
            throw Invalid("炼化顺位须在金丹一层解锁，并包含全部十二项基础属性且不得重复。");
        var abilityIds = config.AbilitySlots.Where(IsAbility).Select(id => id!).ToHashSet(StringComparer.Ordinal);
        var itemIds = ConsumableIds(config.AbilitySlots, config.AutoUseSlots).ToHashSet(StringComparer.Ordinal);
        var normalizedJindanPathId = string.IsNullOrWhiteSpace(config.JindanPathId)
            ? null
            : config.JindanPathId.Trim();
        var normalized = config with
        {
            AbilityTriggers = NormalizeTriggers(config.AbilityTriggers, abilityIds, data, forAbility: true),
            ConsumableTriggers = NormalizeTriggers(config.ConsumableTriggers, itemIds, data, forAbility: false),
            JindanPathId = normalizedJindanPathId,
            EquipmentStatOrder = config.EquipmentStatOrder?.ToArray()
        };
        var resolved = Resolve(player, normalized, data, balance);
        if (resolved.Skipped.Count != 0)
        {
            throw new LoadoutPresetValidationException(
                "LOADOUT_PRESET_INVALID_ITEMS",
                "配装中含有不可选或互斥的条目：" + FormatSkippedDisplayNames(resolved.Skipped, data),
                resolved.Skipped);
        }
        if (JsonSerializer.SerializeToUtf8Bytes(normalized, PersistenceJson.Options).Length > MaxConfigBytes)
        {
            throw new LoadoutPresetValidationException(
                "LOADOUT_PRESET_TOO_LARGE",
                "配装配置过大，请减少自定义释放条件。");
        }
        return normalized;
    }

    /// <summary>按玩家当前实时状态解析目标配装：合法条目保留，已失效、缺货或互斥条目记入跳过列表并局部回退为当前装配。</summary>
    /// <param name="player">玩家状态上下文。</param>
    /// <param name="config">目标配装配置。</param>
    /// <param name="data">游戏配表目录。</param>
    /// <param name="balance">玩家实时资产余额查询委托。</param>
    /// <returns>可直接应用的解析结果及被跳过的条目清单。</returns>
    public static PlayerLoadoutPresetApplication Resolve(IPlayerResourceContext player, PlayerLoadoutPresetConfig config,
        GameDataCatalog data, Func<AssetKey, double> balance)
    {
        if (!FabaoRules.IsValidConfiguration(config.FabaoItemId, config.JindanThreshold, config.FabaoThreshold, config.FabaoEnhancementLevel))
            throw Invalid("法宝或灵力条件无效。");
        var skipped = new List<string>();
        string[]? statOrder = null;
        if (config.EquipmentStatOrder is { } wantedOrder)
        {
            if (player.Progression.RealmLevel >= PlayerLoadoutState.EquipmentStatOrderUnlockLevel && PlayerLoadoutState.IsValidStatOrder(wantedOrder))
                statOrder = wantedOrder.ToArray();
            else
                skipped.Add("炼化属性顺位");
        }
        var fabao = config.FabaoItemId;
        var missingFabao = fabao.Length != 0 && (player.Progression.RealmLevel < FabaoRules.UnlockLevel
            || !HasFabao(player, fabao, config.FabaoEnhancementLevel, balance));
        if (missingFabao) skipped.Add(fabao);
        var currentEquipment = CurrentEquipment(player, data);
        var equipment = new List<PlayerLoadoutPresetEquipment>();
        (string Slot, bool Vehicle) SlotKey(PlayerLoadoutPresetEquipment item) =>
            (item.Slot, item.Slot == QiwuRules.Slot && data.RawEquipments.TryGetValue(item.ItemId, out var definition)
                && QiwuRules.IsVehicle(definition));
        var seenEquipmentSlots = new HashSet<(string Slot, bool Vehicle)>();
        foreach (var wanted in config.Equipment)
        {
            var slot = wanted.Slot;
            var slotKey = SlotKey(wanted);
            if (!seenEquipmentSlots.Add(slotKey)) { skipped.Add(wanted.ItemId); continue; }
            var alreadyWorn = currentEquipment.Any(item => item == wanted);
            var key = EnhancementRules.KeyFor(new ItemId(wanted.ItemId), (int)wanted.EnhancementLevel);
            if (SlotFor(data, wanted.ItemId) == slot && balance(key)
                    - EnhancementRules.CountEnhanceLocked(player.Actions, wanted.ItemId, (int)wanted.EnhancementLevel) >= 1
                && (alreadyWorn || CraftingRecipeRules.MeetsEquipmentRequirement(wanted.ItemId, player.Progression.RealmLevel,
                    player.Loadout.TechniqueExperiences, data, out _)))
            {
                equipment.Add(wanted);
                continue;
            }
            skipped.Add(wanted.ItemId);
            // 双手显示占主手；只有候选真正冲突时才退回整组。
            foreach (var item in currentEquipment)
                if ((SlotKey(item) == slotKey || slot == "two-hand" && item.Slot == "weapon" || IsWeapon(slot) && item.Slot == "two-hand")
                    && !equipment.Contains(item)) equipment.Add(item);
        }
        if (equipment.Any(e => e.Slot == "two-hand") && equipment.Any(e => e.Slot is "weapon" or "off-hand")
            || equipment.Select(SlotKey).Distinct().Count() != equipment.Count)
        {
            skipped.Add("武器组合");
            equipment.RemoveAll(e => IsWeapon(e.Slot));
            equipment.AddRange(currentEquipment.Where(e => IsWeapon(e.Slot)));
        }

        string? resolvedJindanPathId = null;
        var effectiveJindanPathId = player.Progression.Jindan.ActivePathId;
        var effectiveJindanGrade = player.Progression.Jindan.ActiveGrade;
        if (!string.IsNullOrWhiteSpace(config.JindanPathId))
        {
            var wantedPath = config.JindanPathId.Trim();
            var wantedGrade = player.Progression.Jindan.GradeOf(wantedPath);
            if (JindanRules.IsKnownPath(wantedPath) && wantedGrade > 0)
            {
                resolvedJindanPathId = wantedPath;
                effectiveJindanPathId = wantedPath;
                effectiveJindanGrade = wantedGrade;
            }
            else
            {
                skipped.Add(wantedPath);
            }
        }

        bool TraitAllowed(string id) => id is not null && CombatTraitRules.AllTraits.ContainsKey(id) && player.Progression.UnlockedTraits.ContainsKey(id);
        var rawTraits = config.TraitIds.Where(TraitAllowed).Distinct(StringComparer.Ordinal).ToList();
        if (rawTraits.Count != config.TraitIds.Count) skipped.Add("未觉醒或重复的特质");
        var traits = new List<string>(rawTraits.Count);
        foreach (var id in rawTraits)
        {
            if (traits.Any(existing => CombatTraitRules.AreMutuallyExclusive(existing, id)))
            {
                skipped.Add(id);
                continue;
            }
            traits.Add(id);
        }
        var capacity = CombatTraitRules.CalculateCapacity(player.Progression.RealmLevel, effectiveJindanPathId, effectiveJindanGrade);
        if (CombatTraitRules.TotalCost(traits) > capacity)
        {
            skipped.Add("特质容量");
            traits = player.Progression.TraitIds.Where(TraitAllowed).ToList();
            if (CombatTraitRules.TotalCost(traits) > capacity
                || CombatTraitRules.FindMutuallyExclusivePair(traits) is not null) traits.Clear();
        }
        else if (traits.Count != config.TraitIds.Count)
        {
            foreach (var current in player.Progression.TraitIds.Where(TraitAllowed))
                if (!traits.Contains(current)
                    && !traits.Any(existing => CombatTraitRules.AreMutuallyExclusive(existing, current))
                    && CombatTraitRules.TotalCost([.. traits, current]) <= capacity)
                    traits.Add(current);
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
        // 两阶段局部回退：先尽可能装载配装中的全部合法自动用品，再仅为解析失败的术法槽和用品槽补回玩家原装配，
        // 避免先回退旧物品占掉目标槽位或触发独特效果冲突。
        foreach (var slot in config.AutoUseSlots.OrderBy(s => s.ActionType, StringComparer.Ordinal).ThenBy(s => s.Group, StringComparer.Ordinal).ThenBy(s => s.SlotIndex))
            if (!TryAddAuto(slot)) { skipped.Add(slot.ItemId); badSlots.Add((slot.ActionType, slot.Group, slot.SlotIndex)); }
        foreach (var index in badAbilitySlots)
            if (index < player.Loadout.AbilitySlots.Count && player.Loadout.AbilitySlots[index].AbilityId is { } previous
                && AbilityAllowed(index, previous) && !autoItemIds.Contains(previous) && ids.Add(previous)) abilities[index] = previous;
        foreach (var previous in player.Settings.AutoUseSlots)
            if (previous.ItemId is { } itemId && badSlots.Contains((previous.ActionType, previous.Group, previous.SlotIndex)))
                TryAddAuto(new(previous.ActionType, previous.SlotIndex, previous.Group, itemId, previous.Quantity, previous.Enabled));

        var abilityTriggers = ResolveTriggers(config.AbilityTriggers,
            abilities.Where(IsAbility).Select(id => id!), config.AbilitySlots.Where(IsAbility).Select(id => id!), data);
        var consumableTriggers = ResolveTriggers(config.ConsumableTriggers,
            ConsumableIds(abilities, autoUse), ConsumableIds(config.AbilitySlots, config.AutoUseSlots), data);
        return new(new(equipment, abilities, traits, autoUse, abilityTriggers, consumableTriggers, resolvedJindanPathId,
            FabaoItemId: missingFabao ? player.Loadout.FabaoItemId : fabao,
            JindanThreshold: config.JindanThreshold,
            FabaoThreshold: missingFabao ? player.Loadout.FabaoThreshold : config.FabaoThreshold,
            FabaoEnabled: missingFabao ? player.Loadout.FabaoEnabled : config.FabaoEnabled,
            FabaoEnhancementLevel: missingFabao ? player.Loadout.FabaoEnhancementLevel : config.FabaoEnhancementLevel)
            { EquipmentStatOrder = statOrder }, skipped);
    }

    /// <summary>装配应用以配置为输入，按当前可变状态合并等级、时钟与未管理条件。</summary>
    public static void Apply(IPlayerResourceContext player, PlayerLoadoutPresetApplication resolved, GameDataCatalog? data = null)
        => Apply(player, resolved, data, temporary: false);

    internal static void Apply(IPlayerResourceContext player, PlayerLoadoutPresetApplication resolved, GameDataCatalog? data, bool temporary)
    {
        PreserveUnidentifiedWaves(player);
        var config = resolved.Config;
        var progressionDirty = false;
        var trimmedJindanPathId = string.IsNullOrWhiteSpace(config.JindanPathId) ? null : config.JindanPathId.Trim();
        var needSwitchJindan = trimmedJindanPathId is not null
            && player.Progression.Jindan.GradeOf(trimmedJindanPathId) > 0
            && !string.Equals(player.Progression.Jindan.ActivePathId, trimmedJindanPathId, StringComparison.Ordinal);
        var needUpdateTraits = !player.Progression.TraitIds.SequenceEqual(config.TraitIds);
        if (needSwitchJindan || needUpdateTraits)
        {
            // 按容量升降方向决定金丹与特质的写入顺序，避免切入/切出鸿钧道途时误触临时超容校验。
            var oldCap = CombatTraitRules.CalculateCapacity(player.Progression.RealmLevel,
                player.Progression.Jindan.ActivePathId, player.Progression.Jindan.ActiveGrade);
            var targetPath = needSwitchJindan ? trimmedJindanPathId! : player.Progression.Jindan.ActivePathId;
            var targetGrade = targetPath is not null ? player.Progression.Jindan.GradeOf(targetPath) : 0;
            var newCap = CombatTraitRules.CalculateCapacity(player.Progression.RealmLevel, targetPath, targetGrade);
            if (newCap >= oldCap)
            {
                if (needSwitchJindan)
                {
                    player.Progression.Jindan.SelectActive(trimmedJindanPathId!);
                    progressionDirty = true;
                }
                if (needUpdateTraits)
                {
                    player.Progression.SetTraits(config.TraitIds);
                    progressionDirty = true;
                }
            }
            else
            {
                if (needUpdateTraits)
                {
                    player.Progression.SetTraits(config.TraitIds);
                    progressionDirty = true;
                }
                if (needSwitchJindan)
                {
                    player.Progression.Jindan.SelectActive(trimmedJindanPathId!);
                    progressionDirty = true;
                }
            }
            if (progressionDirty) player.MarkDirty(PlayerSectionKind.Progression);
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
        changed |= player.Loadout.SetFabao(config.FabaoItemId, config.JindanThreshold, config.FabaoThreshold, config.FabaoEnabled,
            config.FabaoEnhancementLevel);
        // 命名配装在正式应用时切换顺位；临时战斗装配只能安装已冻结的最终顺位。
        if (!temporary && config.EquipmentStatOrder is { } statOrder)
            changed |= player.Loadout.SetEquipmentStatOrder(statOrder);
        // 临时作用域退出只恢复编辑态，不能用编辑态的小容量截断冻结战斗中的余额。
        if (!temporary && (player.Actions.Count == 0 || player.Actions[0] is { Participation: null, FrozenLoadout: null }))
        {
            var stored = FabaoRules.ClampBalance(player.Resources.FabaoMana, config.FabaoItemId, config.FabaoEnhancementLevel, data);
            if (stored != player.Resources.FabaoMana)
            {
                player.Resources.FabaoMana = stored;
                player.MarkDirty(PlayerSectionKind.Combat);
            }
        }
        if (changed) player.MarkDirty(PlayerSectionKind.Loadout);

        // 切换配装覆盖自动用品槽前，将原自动槽中所有仍带正冷却的符箓统一保高归档至 TalismanCooldowns，
        // 防止通过切装卸空或替换符箓后再装回自动槽/主动术法槽来洗掉符箓 CD。
        var talismanCooldownTouched = false;
        for (var s = 0; s < player.Settings.AutoUseSlots.Count; s++)
        {
            var autoSlot = player.Settings.AutoUseSlots[s];
            if (string.IsNullOrWhiteSpace(autoSlot.ItemId) || autoSlot.CooldownUntilUnixSeconds <= 0) continue;
            var isTalisman = data is not null
                ? data.Items.TryGetValue(new ItemId(autoSlot.ItemId), out var oldItem)
                    && string.Equals(oldItem.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
                : autoSlot.ItemId.EndsWith("-talisman", StringComparison.Ordinal)
                    || player.Combat.TalismanCooldowns.ContainsKey(autoSlot.ItemId);
            if (!isTalisman) continue;
            if (autoSlot.CooldownUntilUnixSeconds > player.Combat.TalismanCooldowns.GetValueOrDefault(autoSlot.ItemId))
            {
                player.Combat.TalismanCooldowns[autoSlot.ItemId] = autoSlot.CooldownUntilUnixSeconds;
                talismanCooldownTouched = true;
            }
        }
        if (talismanCooldownTouched)
            player.MarkDirty(PlayerSectionKind.Combat);

        HashSet<string>? abilityTalismans = null;
        for (var i = 1; i < config.AbilitySlots.Count; i++)
        {
            var slotId = config.AbilitySlots[i];
            if (slotId is null || !slotId.StartsWith("item.", StringComparison.Ordinal)) continue;
            abilityTalismans ??= new HashSet<string>(StringComparer.Ordinal);
            abilityTalismans.Add(slotId);
        }

        var selectedAutoUse = abilityTalismans is null
            ? config.AutoUseSlots
            : config.AutoUseSlots.Where(s => !abilityTalismans.Contains(s.ItemId)).ToArray();
        var autoUse = MergeAutoUse(player.Settings.AutoUseSlots, selectedAutoUse, data, player.Combat.TalismanCooldowns);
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

    /// <summary>采集当前功法槽及其有效释放条件，定格为单人战斗波内技能快照。</summary>
    public static CombatWaveAbility[] CaptureWaveAbilities(PlayerLoadoutState loadout)
        => loadout.AbilitySlots.Where(slot => slot.AbilityId is not null).Select(slot =>
        {
            var id = slot.AbilityId!;
            var map = id.StartsWith("item.", StringComparison.Ordinal) ? loadout.ConsumableTriggers : loadout.AbilityTriggers;
            return new CombatWaveAbility(slot, map.TryGetValue(id, out var triggers) ? triggers : null);
        }).ToArray();

    /// <summary>将预设选中的自动用品槽与玩家当前槽位合并：同物品保留剩余持续时间，同物品或同独特效果继承最高冷却时间，未选中槽位清空物品但保留冷却防切装绕过 CD。</summary>
    /// <param name="current">玩家当前的自动用品槽列表。</param>
    /// <param name="selected">预设中选中的自动用品配置。</param>
    /// <param name="data">可选游戏配表，用于判定同类独特效果共享冷却。</param>
    /// <param name="talismanCooldowns">可选主动术法槽符箓冷却表，确保符箓从术法槽迁回自动用品槽时继承冷却。</param>
    /// <returns>按栏位、分组与槽位下标排序的合并后槽位列表。</returns>
    public static IReadOnlyList<AutoUseSlotState> MergeAutoUse(
        IReadOnlyList<AutoUseSlotState> current,
        IReadOnlyList<PlayerLoadoutPresetAutoUse> selected,
        GameDataCatalog? data = null,
        IReadOnlyDictionary<string, double>? talismanCooldowns = null)
    {
        var previous = current.ToDictionary(slot => (slot.ActionType, slot.Group, slot.SlotIndex));
        var result = new List<AutoUseSlotState>(Math.Max(previous.Count, selected.Count));
        foreach (var slot in selected)
        {
            previous.Remove((slot.ActionType, slot.Group, slot.SlotIndex), out var old);
            var cooldown = old?.CooldownUntilUnixSeconds ?? 0d;
            if (talismanCooldowns is not null && talismanCooldowns.TryGetValue(slot.ItemId, out var talismanCd) && talismanCd > cooldown)
                cooldown = talismanCd;
            // 若槽位更换了物品，仍需扫描同栏位全部旧槽：同物品或同独特效果的未到期冷却取最大者继承，防止切配装洗 CD。
            if (old?.ItemId != slot.ItemId)
            {
                var slotUniqueEffect = data is not null
                    && data.Items.TryGetValue(new ItemId(slot.ItemId), out var slotItem)
                    && slotItem.Consumable is not null
                    ? slotItem.Consumable.UniqueEffect
                    : ConsumableUniqueEffect.None;
                for (var i = 0; i < current.Count; i++)
                {
                    var prev = current[i];
                    if (!string.Equals(prev.ActionType, slot.ActionType, StringComparison.Ordinal)
                        || string.IsNullOrWhiteSpace(prev.ItemId)
                        || prev.CooldownUntilUnixSeconds <= cooldown)
                        continue;
                    if (string.Equals(prev.ItemId, slot.ItemId, StringComparison.Ordinal))
                    {
                        cooldown = prev.CooldownUntilUnixSeconds;
                        continue;
                    }
                    if (slotUniqueEffect != ConsumableUniqueEffect.None
                        && data is not null
                        && data.Items.TryGetValue(new ItemId(prev.ItemId), out var prevItem)
                        && prevItem.Consumable?.UniqueEffect == slotUniqueEffect)
                    {
                        cooldown = prev.CooldownUntilUnixSeconds;
                    }
                }
            }
            result.Add(new(slot.ActionType, slot.SlotIndex, slot.ItemId, slot.Quantity, slot.Enabled,
                slot.Enabled && old?.ItemId == slot.ItemId ? old.RemainingDurationSeconds : 0,
                cooldown, slot.Group,
                slot.Enabled && old?.ItemId == slot.ItemId ? old.ConsumableEffectPoints : 0));
        }
        result.AddRange(previous.Values.Select(slot => slot with { ItemId = null, Enabled = false, RemainingDurationSeconds = 0, ConsumableEffectPoints = 0 }));
        return result.OrderBy(slot => slot.ActionType, StringComparer.Ordinal).ThenBy(slot => slot.Group, StringComparer.Ordinal).ThenBy(slot => slot.SlotIndex).ToArray();
    }

    /// <summary>只记录曾应用预设的活跃实例；其他实际接手的行动负责清除它。</summary>
    public static void ObserveHandoff(IPlayerResourceContext player, Guid? presetActionId)
    {
        if (player.Settings.AppliedPresetActionId == presetActionId) return;
        player.Settings.AppliedPresetActionId = presetActionId;
        player.MarkDirty(PlayerSectionKind.Settings);
    }

    /// <summary>仅覆盖配装内显式设置的释放条件；缺键条目表示「不修改」，保留玩家当前条件不变。</summary>
    private static bool ApplyTriggers(VersionedDictionary<string, JsonElement[]> current, IReadOnlyDictionary<string, JsonElement[]>? selected,
        IEnumerable<string> managed)
    {
        if (selected is null || selected.Count == 0) return false;
        var changed = false;
        foreach (var id in managed.Distinct(StringComparer.Ordinal))
        {
            if (!selected.TryGetValue(id, out var triggers)) continue;
            if (current.TryGetValue(id, out var old) && old.Length == triggers.Length
                && old.Zip(triggers).All(pair => JsonElement.DeepEquals(pair.First, pair.Second))) continue;
            current[id] = triggers;
            changed = true;
        }
        return changed;
    }

    private static Dictionary<string, JsonElement[]>? ResolveTriggers(IReadOnlyDictionary<string, JsonElement[]>? selected,
        IEnumerable<string> applied, IEnumerable<string> requested, GameDataCatalog data)
    {
        if (selected is null || selected.Count == 0) return null;
        var requestedIds = requested.ToHashSet(StringComparer.Ordinal);
        var result = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
        foreach (var id in applied.Distinct(StringComparer.Ordinal))
        {
            if (!requestedIds.Contains(id)) continue;
            if (selected.TryGetValue(id, out var triggers) && triggers.All(rule => JsonRead.Text(rule, "condition") switch
                {
                    "buff-stacks" => data.TriggerBuffIds.Contains(JsonRead.Text(rule, "buffId") ?? string.Empty),
                    SkillTriggerEvaluator.CastingAbilityCondition => data.TriggerCastingAbilityIds.Contains(JsonRead.Text(rule, "abilityId") ?? string.Empty),
                    _ => true
                })) result.Add(id, triggers);
        }
        return result.Count == 0 ? null : result;
    }

    private static Dictionary<string, JsonElement[]>? NormalizeTriggers(IReadOnlyDictionary<string, JsonElement[]>? source,
        HashSet<string> ids, GameDataCatalog data, bool forAbility)
    {
        if (source is null || source.Count == 0) return null;
        if (source.Count > ids.Count) throw Invalid("释放条件只能配置给本套已装配条目。");
        var result = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
        foreach (var (id, rules) in source)
        {
            if (!ids.Contains(id) || rules is null || rules.Length > SkillTriggerEvaluator.MaxTriggersPerList)
                throw Invalid("配装释放条件无效。");
            var allowBasicAttackHold = forAbility && data.Abilities.TryGetValue(id, out var ability)
                && JsonRead.Text(ability, "discipline") != "internal";
            var items = new JsonElement[rules.Length];
            for (var i = 0; i < rules.Length; i++)
            {
                var rule = rules[i];
                if (rule.ValueKind != JsonValueKind.Object) throw Invalid("配装释放条件无效。");
                SkillTriggerEvaluator.ValidateTrigger(rule, data.TriggerBuffIds, data.TriggerCastingAbilityIds, allowBasicAttackHold);
                items[i] = SkillTriggerEvaluator.CopyValidatedTrigger(rule, isFirst: i == 0);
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
            if (data.IsRankedEquipmentLocked(e.ItemId, player.Progression.RealmLevel)) continue;
            if (SlotFor(data, e.ItemId) is { } slot)
                list.Add(new PlayerLoadoutPresetEquipment(slot, e.ItemId, e.EnhancementLevel));
        }
        return list.ToArray();
    }

    private static IEnumerable<string> ConsumableIds(IEnumerable<string?> abilities, IEnumerable<PlayerLoadoutPresetAutoUse> autoUse)
        => abilities.Where(id => id?.StartsWith("item.", StringComparison.Ordinal) == true).Select(id => id!).Concat(autoUse.Select(slot => slot.ItemId));

    /// <summary>将解析阶段记录的单个跳过条目键（装备/物品/功法/特质 ID 或中文原因）转换为面向玩家的展示名。</summary>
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
        if (JindanRules.TryGetPath(entry, out var jindanPath))
            return $"金丹·{jindanPath.Name}";
        return entry;
    }

    /// <summary>批量将跳过条目键列表解析为面向玩家的展示名数组。</summary>
    public static string[] ResolveSkippedDisplayNames(IReadOnlyList<string> skipped, GameDataCatalog? data)
    {
        if (skipped.Count == 0) return [];
        var names = new string[skipped.Count];
        for (var i = 0; i < skipped.Count; i++) names[i] = ResolveSkippedDisplayName(skipped[i], data);
        return names;
    }

    /// <summary>将跳过条目列表解析并以顿号拼接为可读提示串；空列表返回空字符串。</summary>
    public static string FormatSkippedDisplayNames(IReadOnlyList<string> skipped, GameDataCatalog? data)
        => skipped.Count == 0 ? string.Empty : string.Join("、", ResolveSkippedDisplayNames(skipped, data));

    /// <summary>将单个跳过条目键格式化为战报富文本实体引用（哨兵原因文本保持原中文文案）。</summary>
    public static string ResolveSkippedRichReference(string entry, GameDataCatalog? data)
    {
        if (string.IsNullOrWhiteSpace(entry)) return entry;
        var label = ResolveSkippedDisplayName(entry, data);
        var kind = entry.StartsWith("equipment.", StringComparison.Ordinal) || entry.StartsWith("item.", StringComparison.Ordinal)
            ? "item"
            : entry.StartsWith("ability.", StringComparison.Ordinal)
                ? "ability"
                : entry.StartsWith("trait.", StringComparison.Ordinal)
                    ? "trait"
                    : null;
        return kind is null ? label : string.Concat("{{", kind, ":", entry, "|", label, "}}");
    }

    /// <summary>将跳过条目列表转换为带富文本实体引用标记的顿号拼接串；空列表返回空字符串。</summary>
    public static string FormatSkippedRichReferences(IReadOnlyList<string> skipped, GameDataCatalog? data)
    {
        if (skipped.Count == 0) return string.Empty;
        var parts = new string[skipped.Count];
        for (var i = 0; i < skipped.Count; i++) parts[i] = ResolveSkippedRichReference(skipped[i], data);
        return string.Join("、", parts);
    }

    private static bool IsAbility(string? id) => id?.StartsWith("ability.", StringComparison.Ordinal) == true;
    private static bool IsWeapon(string slot) => slot is "weapon" or "off-hand" or "two-hand";
    private static string? SlotFor(GameDataCatalog data, string id) => data.RawEquipments.TryGetValue(id, out var definition) ? JsonRead.Text(definition, "slot") : null;
    private static DomainException Invalid(string message) => new(DomainErrorCode.InvalidArgument, message);
}
