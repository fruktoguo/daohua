using System.Text.Json;
using Domain.Combat;
using Domain.GameData;
using Domain.Player;

namespace Server.Clean;

/// <summary>把内嵌游戏数据映射为前端稳定读取的静态目录 DTO。</summary>
public static class StaticGameCatalogMapper
{
    /// <summary>
    /// 物品静态目录投影：基础字段之外展开消耗品属性与 buff 效果，供前端物品图鉴消费；
    /// 按 id 排序保证输出稳定可缓存。
    /// </summary>
    /// <param name="catalog">当前激活配表。</param>
    public static IReadOnlyList<object> Items(GameDataCatalog catalog) => catalog.RawItems.Values
        .OrderBy(item => ReadString(item, "id"), StringComparer.Ordinal)
        .Select(item =>
        {
            var id = ReadString(item, "id");
            var name = ReadString(item, "name", id);
            var desc = ReadString(item, "description");
            var kind = ReadString(item, "kind", "material");
            var category = ReadString(item, "category", "material");
            var subCategory = ReadString(item, "subCategory");
            var tier = ReadInt(item, "tier", 1);
            var level = item.TryGetProperty("level", out var lvl) && lvl.TryGetInt32(out var lvVal) && lvVal > 0 ? (int?)lvVal : null;
            var sellPrice = ReadDouble(item, "sellPrice", 0);
            var isTradable = ReadBool(item, "isTradable", true);
            var isDiscardable = ReadBool(item, "isDiscardable", true);
            Dictionary<string, double>? disassembleOutputs = null;
            var manual = SecretArtRules.ManualDisassembly(id);
            if (manual is { } rule)
                disassembleOutputs = new() { [SecretArtRules.UniversalFragmentId] = rule.Amount };
            else if (item.TryGetProperty("disassembleOutputs", out var disOutputsEl) && disOutputsEl.ValueKind == JsonValueKind.Object)
            {
                var parsed = new Dictionary<string, double>(StringComparer.Ordinal);
                foreach (var prop in disOutputsEl.EnumerateObject())
                {
                    if (prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetDouble(out var amt) && double.IsFinite(amt) && amt > 0)
                        parsed[prop.Name] = amt;
                }
                if (parsed.Count > 0) disassembleOutputs = parsed;
            }

            var consumable = item.TryGetProperty("consumable", out var cons) && cons.ValueKind == JsonValueKind.Object ? cons : default;
            var hasConsumable = consumable.ValueKind == JsonValueKind.Object;

            // 配表 usableInActionTypes 承载物品栏域集合（§6.2.3），出站字段直接按栏域语义命名。
            var usableBars = hasConsumable ? ReadStringArray(consumable, "usableInActionTypes") : [];
            var durationSeconds = hasConsumable ? ReadDouble(consumable, "durationSeconds", 0) : 0;
            var isContinuous = hasConsumable && ReadBool(consumable, "isContinuous", false);
            var cultivationMultiplier = hasConsumable ? ReadDouble(consumable, "cultivationMultiplier", 1) : 1;
            var gatheringMultiplier = hasConsumable ? ReadDouble(consumable, "gatheringMultiplier", 1) : 1;
            var alchemyMultiplier = hasConsumable ? ReadDouble(consumable, "alchemyMultiplier", 1) : 1;
            var techniqueSpeedRatio = hasConsumable ? ReadDouble(consumable, "techniqueSpeedRatio", 0) : 0;
            var enhancementSuccessBonus = hasConsumable ? ReadDouble(consumable, "enhancementSuccessBonus", 0) : 0;
            var stackableSlotCount = hasConsumable ? ReadInt(consumable, "stackableSlotCount", 0) : 0;
            var uniqueEffectType = hasConsumable ? ReadInt(consumable, "uniqueEffectType", 0) : 0;
            var cooldownSeconds = hasConsumable ? ReadDouble(consumable, "cooldownSeconds", 0) : 0;
            var manaCostRatio = hasConsumable ? ReadDouble(consumable, "manaCostRatio", 0) : 0;
            var currentManaCostRatio = hasConsumable ? ReadDouble(consumable, "currentManaCostRatio", 0) : 0;
            var hitpointRestore = hasConsumable ? ReadDouble(consumable, "hitpointRestore", 0) : 0;
            var hitpointRestoreRegenRatio = hasConsumable ? ReadDouble(consumable, "hitpointRestoreRegenRatio", 0) : 0;
            var manapointRestore = hasConsumable ? ReadDouble(consumable, "manapointRestore", 0) : 0;
            var shieldMaxHpRatio = hasConsumable ? ReadDouble(consumable, "shieldMaxHpRatio", 0) : 0;
            var cleanseDebuffCount = hasConsumable ? ReadInt(consumable, "cleanseDebuffCount", 0) : 0;
            var cleanseAllDebuffs = hasConsumable && ReadBool(consumable, "cleanseAllDebuffs", false);
            // 出厂默认触发条件：玩家未配置该物品条件时的回退值；键存在即覆盖（含空数组），前端据此区分三态。
            var triggers = hasConsumable && consumable.TryGetProperty("triggers", out var triggerArray)
                && triggerArray.ValueKind == JsonValueKind.Array
                ? triggerArray.EnumerateArray().Select(trigger => trigger.Clone()).ToArray()
                : [];
            // durable 持续消耗品：部署后不消耗不耗竭、槽位持有即生效。
            var durable = hasConsumable && ReadBool(consumable, "durable", false);
            // strike 即时打击（雷击符/血剑符/怒焰符/定神符）：耗蓝/耗血代价 + 物理/术法/状态折算一击。
            var strike = hasConsumable && consumable.TryGetProperty("strike", out var strikeElement) && strikeElement.ValueKind == JsonValueKind.Object
                ? new
                {
                    manaCostRatio = ReadDouble(strikeElement, "manaCostRatio", 0),
                    manaDamageRatio = ReadDouble(strikeElement, "manaDamageRatio", 0),
                    hitpointDamageRatio = ReadDouble(strikeElement, "hitpointDamageRatio", 0),
                    hitpointCostRatio = ReadDouble(strikeElement, "hitpointCostRatio", 0),
                    spellAttackRatio = ReadDouble(strikeElement, "spellAttackRatio", 0),
                    physicalAttackRatio = ReadDouble(strikeElement, "physicalAttackRatio", 0),
                    flatDamage = ReadDouble(strikeElement, "flatDamage", 0),
                    damageKind = ReadString(strikeElement, "damageKind", "spell"),
                    targetType = ReadString(strikeElement, "targetType", "enemy"),
                    ranhunSpellAttackRatio = ReadDouble(strikeElement, "ranhunSpellAttackRatio", 0),
                    ranhunBaseStacks = ReadDouble(strikeElement, "ranhunBaseStacks", 0),
                    element = ReadString(strikeElement, "element"),
                    onHitBuff = strikeElement.TryGetProperty("onHitBuff", out var ohb) && ohb.ValueKind == JsonValueKind.Object
                        ? (JsonElement?)ohb.Clone()
                        : null
                }
                : null;

            // 消耗品增益效果与领域结算读取的字段一一对应（SimulationEngine 只消费以下键），
            // 不下发领域未消费的占位字段，避免前端误以为存在自动触发/阈值语义。
            // hpRegenPostRatio/mpRegenPostRatio 为后段回复乘区（固定回复合并后再乘）。
            // teamWide 标识全队光环还是个人独立生效；evasion 与 evasionPostRatio 为战术阵盘闪避通道。
            var buffEffects = hasConsumable && consumable.TryGetProperty("buffs", out var buffsArray) && buffsArray.ValueKind == JsonValueKind.Array
                ? buffsArray.EnumerateArray().Select(b => new
                {
                    buffId = ReadString(b, "buffId"),
                    name = ReadString(b, "name", ReadString(b, "buffId", "增益")),
                    durationSeconds = ReadDouble(b, "durationSeconds", 0),
                    teamWide = b.TryGetProperty("teamWide", out var tw) ? tw.GetBoolean() : string.Equals(subCategory, "formation", StringComparison.Ordinal),
                    hpRegen = ReadDouble(b, "hpRegen", 0),
                    mpRegen = ReadDouble(b, "mpRegen", 0),
                    hpRegenPostRatio = ReadDouble(b, "hpRegenPostRatio", 0),
                    mpRegenPostRatio = ReadDouble(b, "mpRegenPostRatio", 0),
                    evasion = ReadDouble(b, "evasion", 0),
                    evasionPostRatio = ReadDouble(b, "evasionPostRatio", 0),
                    attackSpeedPoints = ReadDouble(b, "attackSpeedPoints", 0),
                    actionSpeedPoints = ReadDouble(b, "actionSpeedPoints", 0),
                    damageBonusPoints = ReadDouble(b, "damageBonusPoints", 0),
                    damageAbsorptionPoints = ReadDouble(b, "damageAbsorptionPoints", 0),
                    criticalDamagePoints = ReadDouble(b, "criticalDamagePoints", 0),
                    healingBonusPoints = ReadDouble(b, "healingBonusPoints", 0),
                    basicAttackBonusPoints = ReadDouble(b, "basicAttackBonusPoints", 0),
                    skillBonusPoints = ReadDouble(b, "skillBonusPoints", 0),
                    resistancePoints = ReadDouble(b, "resistancePoints", 0),
                    breakPower = ReadDouble(b, "breakPower", 0),
                    damageReflectPoints = ReadDouble(b, "damageReflectPoints", 0),
                    talismanFormationDamageReductionPoints = ReadDouble(b, "talismanFormationDamageReductionPoints", 0),
                    defensePostRatio = ReadDouble(b, "defensePostRatio", 0),
                    magicResistancePostRatio = ReadDouble(b, "magicResistancePostRatio", 0),
                    threatPoints = ReadDouble(b, "threatPoints", 0),
                    nextHitDamageBlockRatio = ReadDouble(b, "nextHitDamageBlockRatio", 0),
                    nextHitDamageBlockMaxHpRatio = ReadDouble(b, "nextHitDamageBlockMaxHpRatio", 0),
                    clockScope = BuffEffectRegistry.ResolveClockScope(b, BuffEffectParser.Parse(b, 1.0)) == BuffClockScope.WallClock
                        ? "wall" : "combat"
                }).ToArray()
                : [];

            return (object)new
            {
                itemId = id,
                name,
                description = desc,
                kind,
                category,
                subCategory = subCategory.Length > 0 ? subCategory : null,
                tier,
                level,
                sellPrice,
                isTradable,
                isDiscardable,
                disassembleOutputs,
                disassembleSuccessChance = manual?.Chance,
                usableBars,
                durationSeconds,
                isContinuous,
                cultivationMultiplier,
                gatheringMultiplier,
                alchemyMultiplier,
                techniqueSpeedRatio,
                enhancementSuccessBonus,
                stackableSlotCount,
                uniqueEffectType,
                cooldownSeconds,
                manaCostRatio,
                currentManaCostRatio,
                hitpointRestore,
                hitpointRestoreRegenRatio,
                manapointRestore,
                shieldMaxHpRatio,
                cleanseDebuffCount,
                cleanseAllDebuffs,
                durable,
                strike,
                triggers,
                buffEffects
            };
        }).ToArray();

    /// <summary>
    /// 装备静态目录投影：只透传配表原始数值块（指定和顺位的百分比、固定值及
    /// enhancementBonus）。战斗终值由服务端 PlayerAttributeResolver 统一结算并经 combat.attributes
    /// 下发，协议不再提供派生 stats 幻影块，前端也不得本地重建。
    /// </summary>
    /// <param name="catalog">当前激活配表。</param>
    public static IReadOnlyList<object> Equipments(GameDataCatalog catalog)
    {
        var costCache = new Dictionary<string, double>(StringComparer.Ordinal);
        return catalog.RawEquipments.Values
            .OrderBy(eq => ReadString(eq, "id"), StringComparer.Ordinal)
            .Select(eq =>
            {
                var id = ReadString(eq, "id");
                var name = ReadString(eq, "name", id);
                var desc = ReadString(eq, "description");
                var slot = ReadString(eq, "slot", "weapon");
                var tier = ReadInt(eq, "tier", 1);
                var quality = ReadInt(eq, "quality", tier);
                var level = Domain.GameData.CraftingRecipeRules.ResolveEquipmentRequiredLevel(id, catalog.RawEquipments);
                var sellPrice = Domain.Player.EnhancementRules.ComputeEquipmentBaseSellPrice(catalog, id, costCache) ?? 0;
            var baseStatRatios = eq.TryGetProperty("baseStatRatios", out var bsr) && bsr.ValueKind == JsonValueKind.Object
                ? bsr.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetDouble(), StringComparer.Ordinal)
                : new Dictionary<string, double>();

            var flatStats = eq.TryGetProperty("flatStats", out var fs) && fs.ValueKind == JsonValueKind.Object
                ? fs.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetDouble(), StringComparer.Ordinal)
                : new Dictionary<string, double>();

            var enhancementBonus = eq.TryGetProperty("enhancementBonus", out var eb) && eb.ValueKind == JsonValueKind.Object
                ? eb.EnumerateObject().ToDictionary(p => p.Name, p => p.Value.GetDouble(), StringComparer.Ordinal)
                : new Dictionary<string, double>();

            // 强化保护材料白名单：配了列表就从列表内任选材料代护，未配时前端回退为同装备基础件提示。
            var enhanceProtectionItems = eq.TryGetProperty("enhanceProtectionItems", out var ep) && ep.ValueKind == JsonValueKind.Array
                ? ep.EnumerateArray().Where(entry => entry.ValueKind == JsonValueKind.String)
                    .Select(entry => entry.GetString()!).Where(text => text.Length > 0).ToArray()
                : null;

            // 技艺工具加成块：配表声明 techniqueBonus 时透传绑定技艺、速度比率与强化成功率加成，普通装备下发 null。
            var techniqueBonus = eq.TryGetProperty("techniqueBonus", out var tb) && tb.ValueKind == JsonValueKind.Object
                ? new
                {
                    technique = ReadString(tb, "technique"),
                    speedRatio = ReadDouble(tb, "speedRatio", 0),
                    enhancementSuccessBonus = ReadDouble(tb, "enhancementSuccessBonus", 0)
                }
                : null;

            return (object)new
            {
                equipmentId = id,
                name,
                description = desc,
                slot,
                tier,
                quality,
                level,
                sellPrice,
                universalFlatStat = eq.TryGetProperty("universalFlatStat", out var universalFlat) ? universalFlat : (JsonElement?)null,
                universalBaseStatRatio = eq.TryGetProperty("universalBaseStatRatio", out var universalRatio) ? universalRatio : (JsonElement?)null,
                rankedFlatStats = eq.TryGetProperty("rankedFlatStats", out var rankedFlat) ? rankedFlat : (JsonElement?)null,
                rankedBaseStatRatios = eq.TryGetProperty("rankedBaseStatRatios", out var rankedRatios) ? rankedRatios : (JsonElement?)null,
                baseStatRatios,
                flatStats,
                enhancementBonus,
                enhanceProtectionItems,
                techniqueBonus
            };
        }).ToArray();
    }

    /// <summary>
    /// 地图静态目录投影：节点与边完整透传，节点附带的怪物列表经 encounter 引用解析归并。
    /// </summary>
    /// <param name="catalog">当前激活配表。</param>
    public static IReadOnlyList<object> Maps(GameDataCatalog catalog) => catalog.Maps
        .OrderBy(map => ReadString(map, "id"), StringComparer.Ordinal)
        .Select(map => new
        {
            mapId = ReadString(map, "id"),
            name = ReadString(map, "name"),
            description = ReadString(map, "description"),
            backgroundSeed = ReadDouble(map, "backgroundSeed"),
            nodes = ReadArray(map, "nodes").Select(node => ToNode(node, catalog)).ToArray(),
            edges = ReadArray(map, "edges").Select(edge => new
            {
                edgeId = ReadString(edge, "id"),
                fromNodeId = ReadString(edge, "fromNodeId"),
                toNodeId = ReadString(edge, "toNodeId"),
                durationSeconds = ReadDouble(edge, "durationSeconds")
            }).ToArray()
        }).Cast<object>().ToArray();

    /// <summary>
    /// 遭遇配置静态目录投影：randomSpawns/bossEnemies 中的怪物 ID 解析为完整怪物摘要，
    /// 未知 ID 降级为占位条目而不是让整项目录失败。
    /// </summary>
    /// <param name="catalog">当前激活配表。</param>
    public static IReadOnlyList<object> Encounters(GameDataCatalog catalog) => catalog.Encounters
        .OrderBy(encounter => ReadString(encounter, "id"), StringComparer.Ordinal)
        .Select(encounter =>
        {
            var random = ReadArray(encounter, "randomSpawns")
                .Select(spawn => new
                {
                    enemy = ResolveMonster(catalog, ReadString(spawn, "enemyId")),
                    weight = ReadDouble(spawn, "weight", 1),
                    strength = ReadDouble(spawn, "strength", 1)
                }).ToArray();
            var primary = random.FirstOrDefault()?.enemy ?? EmptyMonster("enemy.unknown", "未知生灵");
            return (object)new
            {
                encounterId = ReadString(encounter, "id"),
                name = ReadString(encounter, "name"),
                enemy = primary,
                randomSpawns = random,
                maxSpawnCount = ReadInt(encounter, "maxSpawnCount", Math.Max(1, random.Length)),
                maxTotalStrength = ReadDouble(encounter, "maxTotalStrength", ReadDouble(encounter, "maxBudget", 0)),
                eliteEnemies = ReadStringArray(encounter, "eliteEnemyIds").Select(id => ResolveMonster(catalog, id)).ToArray(),
                battlesPerElite = ReadInt(encounter, "battlesPerElite", 0),
                bossEnemies = ReadStringArray(encounter, "bossEnemyIds").Select(id => ResolveMonster(catalog, id)).ToArray(),
                battlesPerBoss = ReadInt(encounter, "battlesPerBoss", 0),
                searchMilliseconds = ReadInt(encounter, "searchMilliseconds", 5_000),
                respawnMilliseconds = ReadInt(encounter, "respawnMilliseconds", 5_000),
                playerRespawnMilliseconds = ReadInt(encounter, "playerRespawnMilliseconds", 180_000)
            };
        }).ToArray();

    /// <summary>
    /// 玩家可建造建筑静态目录投影：按 id 排序输出稳定的建造候选定义，供前端加号占位弹窗消费。
    /// </summary>
    /// <param name="catalog">当前激活配表。</param>
    public static IReadOnlyList<object> Buildings(GameDataCatalog catalog) => catalog.Buildings.Values
        .OrderBy(definition => definition.Id, StringComparer.Ordinal)
        .Select(definition => (object)new
        {
            buildingId = definition.Id,
            name = definition.Name,
            description = definition.Description,
            effect = definition.Effect,
            requiredRealmLevel = definition.RequiredRealmLevel,
            availableNodeIds = definition.AvailableNodeIds?.OrderBy(value => value, StringComparer.Ordinal).ToArray(),
            group = definition.Group,
            baseModifiers = new
            {
                explorationSpeedRatio = definition.BaseModifiers.ExplorationSpeedRatio,
                explorationOutputRatio = definition.BaseModifiers.ExplorationOutputRatio,
                alchemySpeedRatio = definition.BaseModifiers.AlchemySpeedRatio,
                alchemyOutputRatio = definition.BaseModifiers.AlchemyOutputRatio,
                cultivationOutputRatio = definition.BaseModifiers.CultivationOutputRatio,
                combatHitpointRegen = definition.BaseModifiers.CombatHitpointRegen,
                combatManapointRegen = definition.BaseModifiers.CombatManapointRegen,
                combatDamageReductionRatio = definition.BaseModifiers.CombatDamageReductionRatio,
                monsterWeakenRatio = definition.BaseModifiers.MonsterWeakenRatio,
                gatheringSpeedRatio = definition.BaseModifiers.GatheringSpeedRatio,
                miningSpeedRatio = definition.BaseModifiers.MiningSpeedRatio,
                forgingSpeedRatio = definition.BaseModifiers.ForgingSpeedRatio,
                talismanSpeedRatio = definition.BaseModifiers.TalismanSpeedRatio,
                formationSpeedRatio = definition.BaseModifiers.FormationSpeedRatio,
                enhancementSpeedRatio = definition.BaseModifiers.EnhancementSpeedRatio,
            },
            growthModifiers = new
            {
                explorationSpeedRatio = definition.GrowthModifiers.ExplorationSpeedRatio,
                explorationOutputRatio = definition.GrowthModifiers.ExplorationOutputRatio,
                alchemySpeedRatio = definition.GrowthModifiers.AlchemySpeedRatio,
                alchemyOutputRatio = definition.GrowthModifiers.AlchemyOutputRatio,
                cultivationOutputRatio = definition.GrowthModifiers.CultivationOutputRatio,
                combatHitpointRegen = definition.GrowthModifiers.CombatHitpointRegen,
                combatManapointRegen = definition.GrowthModifiers.CombatManapointRegen,
                combatDamageReductionRatio = definition.GrowthModifiers.CombatDamageReductionRatio,
                monsterWeakenRatio = definition.GrowthModifiers.MonsterWeakenRatio,
                gatheringSpeedRatio = definition.GrowthModifiers.GatheringSpeedRatio,
                miningSpeedRatio = definition.GrowthModifiers.MiningSpeedRatio,
                forgingSpeedRatio = definition.GrowthModifiers.ForgingSpeedRatio,
                talismanSpeedRatio = definition.GrowthModifiers.TalismanSpeedRatio,
                formationSpeedRatio = definition.GrowthModifiers.FormationSpeedRatio,
                enhancementSpeedRatio = definition.GrowthModifiers.EnhancementSpeedRatio,
            },
            modifiers = new
            {
                explorationSpeedRatio = definition.Modifiers.ExplorationSpeedRatio,
                explorationOutputRatio = definition.Modifiers.ExplorationOutputRatio,
                alchemySpeedRatio = definition.Modifiers.AlchemySpeedRatio,
                alchemyOutputRatio = definition.Modifiers.AlchemyOutputRatio,
                cultivationOutputRatio = definition.Modifiers.CultivationOutputRatio,
                combatHitpointRegen = definition.Modifiers.CombatHitpointRegen,
                combatManapointRegen = definition.Modifiers.CombatManapointRegen,
                combatDamageReductionRatio = definition.Modifiers.CombatDamageReductionRatio,
                monsterWeakenRatio = definition.Modifiers.MonsterWeakenRatio,
                gatheringSpeedRatio = definition.Modifiers.GatheringSpeedRatio,
                miningSpeedRatio = definition.Modifiers.MiningSpeedRatio,
                forgingSpeedRatio = definition.Modifiers.ForgingSpeedRatio,
                talismanSpeedRatio = definition.Modifiers.TalismanSpeedRatio,
                formationSpeedRatio = definition.Modifiers.FormationSpeedRatio,
                enhancementSpeedRatio = definition.Modifiers.EnhancementSpeedRatio,
            },
            materialGrowthStartLevel = definition.MaterialGrowthStartLevel,
            materials = (definition.Materials ?? [])
                .OrderBy(material => material.ItemId, StringComparer.Ordinal)
                .Select(material => (object)new { itemId = material.ItemId, quantity = material.Quantity })
                .ToArray()
        }).ToArray();

    /// <summary>
    /// 追忆副本静态目录投影：包含节点绑定、基准等级、最低怪原始等级、10 波固定阵容（展开怪物完整摘要及同构权重）、通关基准奖励与专属产出表；
    /// 首项附带 1..127 级期望面板与击杀经验锚点供前端现世模式零请求同源推导 Hover 具体属性。
    /// </summary>
    /// <param name="catalog">当前激活配表。</param>
    public static IReadOnlyList<object> Dungeons(GameDataCatalog catalog)
    {
        var levelAnchors = BuildDungeonLevelAnchors(catalog);
        return catalog.Dungeons.Values
            .OrderBy(dungeon => dungeon.BaseLevel)
            .ThenBy(dungeon => dungeon.Id, StringComparer.Ordinal)
            .Select((dungeon, index) => (object)new
            {
                dungeonId = dungeon.Id,
                name = dungeon.Name,
                description = dungeon.Description,
                nodeId = dungeon.NodeId,
                tier = dungeon.Tier,
                baseLevel = dungeon.BaseLevel,
                minMonsterLevel = dungeon.MinMonsterLevel,
                recommendedValuation = dungeon.RecommendedValuation,
                waveRestSeconds = dungeon.WaveRestSeconds,
                totalWaves = dungeon.TotalWaves,
                waves = dungeon.Waves.Select(wave => new
                {
                    waveNumber = wave.WaveIndex,
                    kind = wave.Kind switch
                    {
                        DungeonWaveKind.Elite => "elite",
                        DungeonWaveKind.Boss => "boss",
                        _ => "normal"
                    },
                    enemyIds = wave.EnemyIds,
                    enemies = wave.EnemyIds.Select(id => ResolveDungeonMonster(catalog, id)).ToArray()
                }).ToArray(),
                baseRewards = new
                {
                    experience = dungeon.BaseRewards.Experience,
                    spiritStones = dungeon.BaseRewards.SpiritStones
                },
                clearLootTable = dungeon.ClearLootTable.Select(entry => new
                {
                    itemId = entry.ItemId.Value,
                    kind = entry.Kind,
                    minQuantity = entry.MinQuantity,
                    maxQuantity = entry.MaxQuantity,
                    dropChance = entry.DropChance,
                    minDifficulty = entry.MinDifficulty
                }).ToArray(),
                affixes = dungeon.Affixes,
                levelAnchors = index == 0 ? levelAnchors : null
            }).ToArray();
    }

    private static object[]? BuildDungeonLevelAnchors(GameDataCatalog catalog)
    {
        if (catalog.ExpectedAttributes is null || catalog.BaseAttributes is null) return null;
        var rows = new object[DungeonDifficultyRules.MaxMonsterLevel];
        for (var lvl = 1; lvl <= DungeonDifficultyRules.MaxMonsterLevel; lvl++)
        {
            var anchor = catalog.ExpectedAttributes.At(lvl);
            var tier = catalog.BaseAttributes.TierAt(lvl);
            rows[lvl - 1] = new
            {
                level = lvl,
                tier,
                hp = anchor.Hp,
                mp = anchor.Mp,
                ad = anchor.Ad,
                ap = anchor.Ap,
                armor = anchor.Armor,
                mr = anchor.Mr,
                acc = anchor.Acc,
                eva = anchor.Eva,
                crit = anchor.Crit,
                cavoid = anchor.Cavoid,
                breakPt = anchor.BreakPt,
                parry = anchor.Parry,
                killExpNormal = catalog.RealmProgression?.MonsterKillExperience(lvl, CombatMonsterRank.Minion) ?? 0,
                killExpElite = catalog.RealmProgression?.MonsterKillExperience(lvl, CombatMonsterRank.Elite) ?? 0,
                killExpBoss = catalog.RealmProgression?.MonsterKillExperience(lvl, CombatMonsterRank.Boss) ?? 0
            };
        }
        return rows;
    }

    private static object ResolveDungeonMonster(GameDataCatalog catalog, string id)
    {
        if (!catalog.Monsters.TryGetValue(id, out var monster)
            || !catalog.CombatMonsters.TryGetValue(id, out var definition))
            return EmptyMonster(id, id);
        var stats = definition.Stats;
        JsonElement? weights = monster.TryGetProperty("weights", out var w) && w.ValueKind == JsonValueKind.Object ? w.Clone() : null;
        JsonElement? modifiers = monster.TryGetProperty("modifiers", out var m) && m.ValueKind == JsonValueKind.Object ? m.Clone() : null;
        var explicitExperience = monster.TryGetProperty("experience", out _);
        return new
        {
            enemyId = id,
            name = ReadString(monster, "name", id),
            visual = monster.TryGetProperty("visual", out var visual) ? visual.Clone() : JsonSerializer.SerializeToElement(new { renderer = "text", source = "?" }),
            style = NormalizeEnum(ReadString(monster, "style", "body")),
            category = NormalizeEnum(ReadString(monster, "category", "physical")),
            element = NormalizeEnum(ReadString(monster, "element", "none")),
            rank = NormalizeEnum(ReadString(monster, "rank", "normal")),
            level = definition.Level,
            tier = catalog.BaseAttributes?.TierAt(definition.Level) ?? 1,
            budgetCost = definition.BudgetCost,
            attributes = ProtocolSnapshotMapper.ToAttributesDto(stats),
            experience = definition.Experience,
            explicitExperience,
            weights,
            modifiers,
            drops = ResolveMonsterDrops(definition),
            skills = definition.Skills.Select(skill => new
            {
                abilityId = skill.Ability.TryGetProperty("id", out var abilityIdElement)
                    ? abilityIdElement.GetString() ?? string.Empty
                    : string.Empty,
                level = skill.Level,
                triggers = skill.Triggers.Select(trigger => trigger.Clone()).ToArray(),
            }).Where(skill => skill.abilityId.Length > 0).ToArray()
        };
    }

    private static object ToNode(JsonElement node, GameDataCatalog catalog)
    {
        var encounterIds = ReadStringArray(node, "encounterIds");
        var nodeEncounters = encounterIds
            .Select(id => catalog.Encounters.FirstOrDefault(encounter => ReadString(encounter, "id") == id))
            .Where(encounter => encounter.ValueKind == JsonValueKind.Object)
            .ToArray();
        var monsterIds = nodeEncounters
            .SelectMany(encounter => ReadArray(encounter, "randomSpawns").Select(spawn => ReadString(spawn, "enemyId"))
                .Concat(ReadStringArray(encounter, "eliteEnemyIds"))
                .Concat(ReadStringArray(encounter, "bossEnemyIds")))
            .Distinct(StringComparer.Ordinal)
            .ToArray();
        // 与 ProtocolSnapshotMapper 节点静态投影同口径：节点顶层未手配预算与精英/Boss 周期时，按 encounterIds 聚合派生，
        // 避免异地历练生态预览回退到玩家当前驻留地的预算数值。
        var encounterMinBudgets = nodeEncounters
            .Select(encounter => ReadDoubleNullable(encounter, "minBudget"))
            .Where(value => value.HasValue && double.IsFinite(value.Value))
            .Select(value => value!.Value)
            .ToArray();
        var encounterMaxBudgets = nodeEncounters
            .Select(encounter => ReadDoubleNullable(encounter, "maxBudget"))
            .Where(value => value.HasValue && double.IsFinite(value.Value))
            .Select(value => value!.Value)
            .ToArray();
        var eliteIntervals = nodeEncounters
            .Select(encounter => ReadDoubleNullable(encounter, "battlesPerElite") ?? ReadDoubleNullable(encounter, "eliteInterval"))
            .Where(value => value.HasValue && double.IsFinite(value.Value) && value.Value > 0)
            .Select(value => value!.Value)
            .ToArray();
        var bossIntervals = nodeEncounters
            .Select(encounter => ReadDoubleNullable(encounter, "battlesPerBoss") ?? ReadDoubleNullable(encounter, "bossInterval"))
            .Where(value => value.HasValue && double.IsFinite(value.Value) && value.Value > 0)
            .Select(value => value!.Value)
            .ToArray();
        var minBudget = ReadDoubleNullable(node, "minBudget")
            ?? (encounterMinBudgets.Length > 0 ? encounterMinBudgets.Min() : (double?)null);
        var maxBudget = ReadDoubleNullable(node, "maxBudget")
            ?? (encounterMaxBudgets.Length > 0 ? encounterMaxBudgets.Max() : (double?)null);
        var eliteInterval = ReadDoubleNullable(node, "eliteInterval")
            ?? (eliteIntervals.Length > 0 ? eliteIntervals.Min() : (nodeEncounters.Length > 0 ? 5.0 : (double?)null));
        var bossInterval = ReadDoubleNullable(node, "bossInterval")
            ?? (bossIntervals.Length > 0 ? bossIntervals.Min() : (nodeEncounters.Length > 0 ? 20.0 : (double?)null));
        return new
        {
            nodeId = ReadString(node, "id"),
            name = ReadString(node, "name"),
            description = ReadString(node, "description"),
            x = ReadDouble(node, "x"),
            y = ReadDouble(node, "y"),
            cultivationMultiplier = ReadDouble(node, "cultivationMultiplier", 1),
            hidden = node.TryGetProperty("hidden", out var hp) && hp.ValueKind == JsonValueKind.True,
            requirements = node.TryGetProperty("requirements", out var req) && req.ValueKind == JsonValueKind.Object
                ? req.Clone()
                : (object?)null,
            availableActionIds = ReadStringArray(node, "availableActionIds"),
            encounterIds,
            dungeonIds = ReadStringArray(node, "dungeonIds"),
            npcs = ReadEntities(node, "npcs"),
            buildings = ReadEntities(node, "buildings"),
            minBudget,
            maxBudget,
            eliteInterval,
            bossInterval,
            monsters = monsterIds.Where(id => IsMonsterInRank(catalog, id, "normal")).Select(id => ResolveMonster(catalog, id)).ToArray(),
            eliteEnemies = monsterIds.Where(id => IsMonsterInRank(catalog, id, "elite")).Select(id => ResolveMonster(catalog, id)).ToArray(),
            bossEnemies = monsterIds.Where(id => IsMonsterInRank(catalog, id, "boss")).Select(id => ResolveMonster(catalog, id)).ToArray()
        };
    }

    private static object[] ReadEntities(JsonElement value, string property) => ReadArray(value, property).Select(entity => new
    {
        entityId = ReadString(entity, "id"),
        name = ReadString(entity, "name"),
        kind = ReadString(entity, "kind", "building"),
        description = ReadString(entity, "description"),
        effect = ReadString(entity, "effect")
    }).Cast<object>().ToArray();

    /// <summary>
    /// 怪物静态摘要投影：攻防/资源/抗性/击杀收益一律取领域解算结果（CombatMonsterDefinition.Stats 与奖励字段），
    /// 原始配表 JSON 只承担名称、立绘、流派标签与技能列表等声明式字段——属性由「等级锚点 × 生命层次倍率 × 倾向权重」
    /// 派生，配表顶层并不存在 maxManapoints/magicResistance/experience 等同名字段，直接读会恒为 0。
    /// </summary>
    private static object ResolveMonster(GameDataCatalog catalog, string id)
    {
        if (!catalog.Monsters.TryGetValue(id, out var monster)
            || !catalog.CombatMonsters.TryGetValue(id, out var definition))
            return EmptyMonster(id, id);
        var stats = definition.Stats;
        return new
        {
            enemyId = id,
            name = ReadString(monster, "name", id),
            visual = monster.TryGetProperty("visual", out var visual) ? visual.Clone() : JsonSerializer.SerializeToElement(new { renderer = "text", source = "?" }),
            style = NormalizeEnum(ReadString(monster, "style", "body")),
            category = NormalizeEnum(ReadString(monster, "category", "physical")),
            element = NormalizeEnum(ReadString(monster, "element", "none")),
            rank = NormalizeEnum(ReadString(monster, "rank", "normal")),
            level = definition.Level,
            tier = catalog.BaseAttributes?.TierAt(definition.Level) ?? 1,
            budgetCost = definition.BudgetCost,
            // 怪物属性与玩家/斗法镜像走同一份协议形状，字段语义完全一致。
            attributes = ProtocolSnapshotMapper.ToAttributesDto(stats),
            experience = definition.Experience,
            drops = ResolveMonsterDrops(definition),
            // 功法槽按 CombatAbilitySlot 形状投影（abilityId+level，等级取配表施放等级），
            // 详情弹窗「装配」Tab 与生态面板共用此来源。
            // triggers 一并下发领域层已解析的槽位触发条件（槽位 triggers → triggerHpRatio 折叠 → defaultTriggers）：
            // 前端离线推演必须复用服务端同一份触发条件，否则怪物技能槽会退化为功法默认触发条件而永不施放。
            skills = definition.Skills.Select(skill => new
            {
                abilityId = skill.Ability.TryGetProperty("id", out var abilityIdElement)
                    ? abilityIdElement.GetString() ?? string.Empty
                    : string.Empty,
                level = skill.Level,
                triggers = skill.Triggers.Select(trigger => trigger.Clone()).ToArray(),
            }).Where(skill => skill.abilityId.Length > 0).ToArray()
        };
    }

    private static object[] ResolveMonsterDrops(CombatMonsterDefinition definition)
    {
        var drops = definition.DropTable.Select(drop => (object)new
        {
            itemId = drop.ItemId.Value,
            dropChance = drop.DropChance,
            minQuantity = drop.MinQuantity,
            maxQuantity = drop.MaxQuantity
        }).ToList();

        var rareChance = StorageBagDropRules.CalculateDropChance(definition.Level, definition.Rank);
        if (rareChance > 0)
        {
            drops.Add(new
            {
                itemId = StorageBagDropRules.ResolveStorageBagItemId(definition.Level).Value,
                dropChance = rareChance,
                minQuantity = 1.0,
                maxQuantity = 1.0
            });
        }

        return drops.ToArray();
    }

    private static object EmptyMonster(string id, string name) => new
    {
        enemyId = id, name, visual = new { renderer = "text", source = "?" }, style = "body", category = "physical", element = "none", rank = "normal",
        level = 1, tier = 1, budgetCost = 0d,
        attributes = ProtocolSnapshotMapper.ToAttributesDto(CombatantStats.Create(1, 0, 0, 2)),
        experience = 0d,
        drops = Array.Empty<object>(), skills = Array.Empty<object>()
    };

    private static bool IsMonsterInRank(GameDataCatalog catalog, string id, string rank) => catalog.Monsters.TryGetValue(id, out var monster)
        && string.Equals(ReadString(monster, "rank", "normal"), rank, StringComparison.OrdinalIgnoreCase);

    private static JsonElement[] ReadArray(JsonElement value, string property) => value.TryGetProperty(property, out var child) && child.ValueKind == JsonValueKind.Array
        ? child.EnumerateArray().Select(item => item.Clone()).ToArray() : [];
    private static string[] ReadStringArray(JsonElement value, string property) => ReadArray(value, property).Select(item => item.GetString() ?? string.Empty).Where(item => item.Length > 0).ToArray();
    private static string ReadString(JsonElement value, string property, string fallback = "") => value.TryGetProperty(property, out var child) && child.ValueKind == JsonValueKind.String ? child.GetString() ?? fallback : fallback;
    private static double ReadDouble(JsonElement value, string property, double fallback = 0) => value.TryGetProperty(property, out var child) && child.TryGetDouble(out var parsed) ? parsed : fallback;
    private static double? ReadDoubleNullable(JsonElement value, string property) => value.TryGetProperty(property, out var child) && child.TryGetDouble(out var parsed) ? parsed : null;
    private static int ReadInt(JsonElement value, string property, int fallback) => value.TryGetProperty(property, out var child) && child.TryGetInt32(out var parsed) ? parsed : fallback;
    private static bool ReadBool(JsonElement value, string property, bool fallback = false) => value.TryGetProperty(property, out var child) && (child.ValueKind == JsonValueKind.True || child.ValueKind == JsonValueKind.False) ? child.GetBoolean() : fallback;
    private static string NormalizeEnum(string value) => value.Replace('_', '-').Replace("fiveElements", "five-elements", StringComparison.Ordinal).Replace("playerMirror", "player-mirror", StringComparison.Ordinal);
}
