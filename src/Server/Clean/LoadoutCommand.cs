using Domain.Common;
using Domain.Economy;
using Domain.GameData;
using Domain.Player;

namespace Server.Clean;

/// <summary>客户端只能装配自己持有的装备与已经习得的功法，不能修改成长数据。</summary>
public static class LoadoutCommand
{
    /// <summary>只接受属性名的完整排列，不接受客户端提供的倍率或属性数值。</summary>
    public static void ConfigureEquipmentStatOrder(JsonElement payload, PlayerAggregate player, GameDataCatalog catalog)
    {
        if (!payload.TryGetProperty("equipmentStatOrder", out var order) || order.ValueKind != JsonValueKind.Array
            || order.GetArrayLength() != player.Loadout.EquipmentStatOrder.Length
            || order.EnumerateArray().Any(key => key.ValueKind != JsonValueKind.String))
            throw new DomainException(DomainErrorCode.InvalidArgument, "炼化顺位格式无效。");
        player.ConfigureEquipmentStatOrder(order.EnumerateArray().Select(key => key.GetString()!).ToArray(), catalog);
    }

    /// <summary>仅允许装配钱包中未锁定的精确强化变体；储灵余额不接受客户端写入。</summary>
    public static void ConfigureFabao(JsonElement payload, PlayerAggregate player, AssetWallet wallet, GameDataCatalog catalog)
    {
        if (payload.ValueKind != JsonValueKind.Object
            || !payload.TryGetProperty("fabaoItemId", out var item) || item.ValueKind != JsonValueKind.String
            || !payload.TryGetProperty("fabaoEnhancementLevel", out var enhancement) || enhancement.ValueKind != JsonValueKind.Number
            || !enhancement.TryGetInt32(out var level) || level is < 0 or > EnhancementRules.MaxLevel
            || !payload.TryGetProperty("jindanThreshold", out var jindan) || jindan.ValueKind != JsonValueKind.Number
            || !payload.TryGetProperty("fabaoThreshold", out var fabao) || fabao.ValueKind != JsonValueKind.Number
            || !payload.TryGetProperty("fabaoEnabled", out var enabled) || enabled.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            throw new DomainException(DomainErrorCode.InvalidArgument, "法宝配置字段缺失或类型无效。");
        var id = item.GetString()!;
        if (id.Length > 0)
        {
            if (!catalog.RawItems.ContainsKey(id) || wallet.Get(EnhancementRules.KeyFor(new ItemId(id), level))
                - EnhancementRules.CountEnhanceLocked(player.Actions, id, level) < 1)
                throw new DomainException(DomainErrorCode.InvalidArgument, "未持有该强化等级的可用法宝。");
        }
        player.ConfigureFabao(id, jindan.GetDouble(), fabao.GetDouble(), enabled.GetBoolean(), level, catalog);
    }

    /// <summary>
    /// 校验 loadout.replace 载荷并整体替换玩家的功法槽、装备槽与功法触发条件。
    /// JSON 形状与取值错误统一翻译成 InvalidArgument DomainException，
    /// 避免把反序列化细节直接泄露给协议层。
    /// </summary>
    /// <param name="payload">客户端命令载荷（equipment、abilitySlots 数组与 abilityTriggers 功法触发条件 map）</param>
    /// <param name="player">目标玩家聚合</param>
    /// <param name="wallet">玩家资产钱包，用于校验装备确已持有</param>
    /// <param name="catalog">当前激活配表，用于校验装备与功法定义</param>
    public static void Apply(JsonElement payload, PlayerAggregate player, AssetWallet wallet, GameDataCatalog catalog)
    {
        try { ApplyValidated(payload, player, wallet, catalog); }
        catch (Exception error) when (error is KeyNotFoundException or InvalidOperationException or FormatException)
        {
            throw new DomainException(DomainErrorCode.InvalidArgument, "装配字段缺失或类型无效。");
        }
    }

    private static void ApplyValidated(JsonElement payload, PlayerAggregate player, AssetWallet wallet, GameDataCatalog catalog)
    {
        // 装备槽上限 24：战斗槽位与七个技艺工具槽（tool-<技艺>）合计约 18 个，留扩容余量；
        // 功法槽位仍维持 16。
        if (!payload.TryGetProperty("equipment", out var rawEquipment) || rawEquipment.ValueKind != JsonValueKind.Array
            || !payload.TryGetProperty("abilitySlots", out var rawAbilities) || rawAbilities.ValueKind != JsonValueKind.Array
            || rawEquipment.GetArrayLength() > 24 || rawAbilities.GetArrayLength() > 16)
            throw new DomainException(DomainErrorCode.InvalidArgument, "装配槽位载荷无效。");
        var equipment = new List<PlayerEquipmentSlot>();
        var slots = new HashSet<(string Slot, bool Vehicle)>();
        // 仅指定属性装备允许保留已穿戴的低境界变体；顺位装备必须已突破金丹。
        // 必须按 (ItemId, EnhancementLevel) 精确匹配（对齐 PlayerLoadoutPresets），防止借低强已穿戴件免检替换高强同 ID 变体。
        var currentlyEquipped = new HashSet<(string ItemId, int EnhancementLevel)>(
            player.Loadout.Equipment.Select(e => (e.ItemId, (int)Math.Floor(e.EnhancementLevel))));
        var playerRealmLevel = player.Progression.RealmLevel;
        foreach (var raw in rawEquipment.EnumerateArray())
        {
            var id = raw.GetProperty("itemId").GetString() ?? throw new JsonException("装备 ID 不能为空。");
            var enhancement = raw.GetProperty("enhancementLevel").GetDouble();
            if (!double.IsFinite(enhancement) || enhancement < 0 || enhancement != Math.Floor(enhancement))
                throw new DomainException(DomainErrorCode.InvalidArgument, "装备强化等级无效。");
            // 强化进度由资产变体承载：+N 装备对应 AssetKey(itemId, "+N") 独立余额行，
            // 变体余额即强化持有证明——装配只校验余额，客户端上报等级不再是信任输入。
            var heldKey = enhancement > 0
                ? new AssetKey(new ItemId(id), FormattableString.Invariant($"+{enhancement:0}"))
                : new AssetKey(new ItemId(id));
            if (!catalog.RawEquipments.TryGetValue(id, out var definition))
                throw new DomainException(DomainErrorCode.InvalidArgument, "装备不存在。");
            var heldQuantity = wallet.Get(heldKey);
            if (heldQuantity < 1)
                throw new DomainException(DomainErrorCode.InvalidArgument, "未持有该装备。");
            var lockedInEnhance = EnhancementRules.CountEnhanceLocked(player.Actions, id, (int)enhancement);
            if (heldQuantity - lockedInEnhance < 1)
                throw new DomainException(DomainErrorCode.InvalidArgument, "该装备正处于强化锁定中，无法穿戴。");
            // 技艺工具：境界等级与对应技艺等级任一达标即可穿戴；其余装备仅看境界。
            if ((catalog.IsRankedEquipmentLocked(id, playerRealmLevel) || !currentlyEquipped.Contains((id, (int)enhancement)))
                && !CraftingRecipeRules.MeetsEquipmentRequirement(id, playerRealmLevel, player.Loadout.TechniqueExperiences, catalog, out var requiredLevel))
                throw new DomainException(DomainErrorCode.InvalidArgument,
                    CraftingRecipeRules.ResolveEquipmentTechnique(id, catalog.RawEquipments) is null
                        ? $"境界不足，无法穿戴该装备（需境界 Lv.{requiredLevel}）。"
                        : $"境界与技艺等级均不足，无法穿戴该工具（境界或对应技艺需达到 Lv.{requiredLevel}）。");
            var slot = definition.GetProperty("slot").GetString()!;
            // 双手武器独占武器与副手两个槽位，与任一单手槽共存即冲突。
            if (!slots.Add((slot, QiwuRules.IsVehicle(definition)))
                || slots.Contains(("two-hand", false)) && (slots.Contains(("weapon", false)) || slots.Contains(("off-hand", false))))
                throw new DomainException(DomainErrorCode.InvalidArgument, "装备槽位冲突。");
            equipment.Add(new(id, enhancement));
        }
        var abilities = new List<PlayerAbilitySlot>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        var slotIndex = 0;
        foreach (var raw in rawAbilities.EnumerateArray())
        {
            var id = raw.TryGetProperty("abilityId", out var idElement) && idElement.ValueKind != JsonValueKind.Null ? idElement.GetString() : null;
            var level = raw.GetProperty("level").GetDouble();
            if (!double.IsFinite(level) || level < 1 || level != Math.Floor(level))
                throw new DomainException(DomainErrorCode.InvalidArgument, "功法等级无效。");
            if (id is not null)
            {
                if (slotIndex > 0 && id.StartsWith("item.", StringComparison.Ordinal))
                {
                    if (player.World.IsYuanshen)
                        throw new DomainException(DomainErrorCode.InvalidArgument, "元神不可使用普通符箓。");
                    if (!Domain.Combat.CombatTraitRules.CanEquipTalismanInAbilitySlot(player.Progression.TraitIds))
                        throw new DomainException(DomainErrorCode.InvalidArgument, "需装配特质「符法·天命」方可在术法位装配符箓。");
                    if (!catalog.Items.TryGetValue(new ItemId(id), out var talismanItem)
                        || talismanItem.Category != ItemDefinition.CategoryConsumable
                        || !string.Equals(talismanItem.DisplaySubCategory, TechniqueCatalog.Talisman, StringComparison.Ordinal)
                        || talismanItem.Consumable is not { IsContinuous: false, Durable: false })
                        throw new DomainException(DomainErrorCode.InvalidArgument, "术法位只能装配一次性战斗符箓。");
                    if (!ids.Add(id))
                        throw new DomainException(DomainErrorCode.InvalidArgument, "符箓不可重复装配。");
                    level = 1;
                }
                else
                {
                    if (!catalog.Abilities.ContainsKey(id) || !player.Loadout.LearnedAbilities.Contains(new AbilityId(id)) || !ids.Add(id))
                        throw new DomainException(DomainErrorCode.InvalidArgument, "功法未习得或重复装配。");
                    var ability = catalog.Abilities[id];
                    Domain.Combat.SkillTriggerEvaluator.ValidateAbility(ability);
                    var learnedLevel = player.AbilityLevelFor(new AbilityId(id));
                    if (level > learnedLevel)
                        throw new DomainException(DomainErrorCode.InvalidArgument, "装配等级超过已掌握等级。");
                    // 槽位与功法类别互斥：0 号内功位只收心法内功（discipline=internal），
                    // 其余术法位只收神通术法；缺省 discipline 一律按术法处理。
                    var discipline = ability.TryGetProperty("discipline", out var disciplineElement)
                        && disciplineElement.ValueKind == JsonValueKind.String
                        ? disciplineElement.GetString() : "spell";
                    if ((slotIndex == 0) != (discipline == "internal"))
                        throw new DomainException(DomainErrorCode.InvalidArgument,
                            slotIndex == 0 ? "内功位只能装配心法内功。" : "术法位只能装配神通术法。");
                    // 装配等级恒等于已参悟等级，自动对齐真实等级，防止旧客户端上报滞后。
                    level = learnedLevel;
                }
            }
            abilities.Add(new(id, level));
            slotIndex++;
        }
        // 触发条件跟随功法而非槽位：按功法 ID 收成全量 map，键必须指向已习得功法（不要求当前装配）。
        // 键存在即覆盖（空数组 = 玩家显式选择「无条件恒施放」），键缺失才回退配表 defaultTriggers。
        Dictionary<string, JsonElement[]>? abilityTriggers = null;
        if (payload.TryGetProperty("abilityTriggers", out var rawTriggers))
        {
            if (rawTriggers.ValueKind != JsonValueKind.Object)
                throw new DomainException(DomainErrorCode.InvalidArgument, "功法触发条件载荷无效。");
            abilityTriggers = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
            foreach (var entry in rawTriggers.EnumerateObject())
            {
                if (!player.Loadout.LearnedAbilities.Contains(new AbilityId(entry.Name)))
                    throw new DomainException(DomainErrorCode.InvalidArgument, "功法未习得，无法配置触发条件。");
                var active = catalog.Abilities.TryGetValue(entry.Name, out var ability)
                    && !(ability.TryGetProperty("discipline", out var discipline)
                        && discipline.ValueKind == JsonValueKind.String && discipline.ValueEquals("internal"));
                abilityTriggers[entry.Name] = ReadTriggers(entry.Value, catalog, active);
            }
        }
        // 消耗品触发条件按物品 ID 挂接（与功法同构）：只有配表中存在且为 consumable 的物品可配置，
        // 求值路径读到的仍然是同一份条件列表，只是来源从配表覆盖为玩家配置。
        Dictionary<string, JsonElement[]>? consumableTriggers = null;
        if (payload.TryGetProperty("consumableTriggers", out var rawConsumableTriggers))
        {
            if (rawConsumableTriggers.ValueKind != JsonValueKind.Object)
                throw new DomainException(DomainErrorCode.InvalidArgument, "消耗品触发条件载荷无效。");
            const int maxConsumableTriggerEntries = 64;
            consumableTriggers = new Dictionary<string, JsonElement[]>(StringComparer.Ordinal);
            foreach (var entry in rawConsumableTriggers.EnumerateObject())
            {
                if (!consumableTriggers.ContainsKey(entry.Name) && consumableTriggers.Count >= maxConsumableTriggerEntries)
                    throw new DomainException(DomainErrorCode.InvalidArgument, $"消耗品触发条件最多配置 {maxConsumableTriggerEntries} 项。");
                if (!catalog.Items.TryGetValue(new ItemId(entry.Name), out var item)
                    || item.Category != ItemDefinition.CategoryConsumable
                    || item.Consumable is not { Durable: false })
                    throw new DomainException(DomainErrorCode.InvalidArgument, "物品不是可配置条件的消耗品。");
                consumableTriggers[entry.Name] = ReadTriggers(entry.Value, catalog);
            }
        }
        player.ReplaceCombatSlots(abilities, equipment, abilityTriggers, consumableTriggers);
        PlayerAttributeResolver.Apply(player, catalog);
    }

    /// <summary>触发条件解析：字段词表与条数上限校验复用领域层统一实现（SkillTriggerEvaluator）。
    /// 状态和读条技能必须在当前目录中；停普攻仅允许由主动技能声明。</summary>
    private static JsonElement[] ReadTriggers(JsonElement rules, GameDataCatalog catalog, bool allowBasicAttackHold = false)
    {
        SkillTriggerEvaluator.ValidateTriggerList(rules, catalog.TriggerBuffIds, catalog.TriggerCastingAbilityIds, allowBasicAttackHold);
        return rules.EnumerateArray()
            .Select((rule, index) => SkillTriggerEvaluator.CopyValidatedTrigger(rule, isFirst: index == 0))
            .ToArray();
    }
}
