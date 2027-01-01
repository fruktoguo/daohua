// DataTool：游戏数据配表（game-data JSON）的离线校验与指纹工具，独立命令行程序，无项目引用。
// 用法：validate <目录> [--strict] 输出校验报告 JSON；fingerprint <目录> 复用同一管线输出指纹。
// 退出码：0 校验通过，1 校验失败/目录不存在，2 用法错误。指纹口径为 gamedata.v1，
// 必须与 ComputeNode 的 GameDataFingerprint 逐字节一致，否则双方会误判配表不一致。
using System.IO.Enumeration;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

if (args.Length is < 2 or > 3)
{
    Console.Error.WriteLine("用法: dotnet run --project src/DataTool -- validate <游戏数据目录> [--strict]");
    return 2;
}

var command = args[0].Trim().ToLowerInvariant();
if (command is not "validate" and not "fingerprint")
{
    Console.Error.WriteLine($"未知命令: {args[0]}。新基线只提供 validate/fingerprint，不生成旧默认配置。");
    return 2;
}

var directory = Path.GetFullPath(args[1]);
var strict = args.Length == 3 && string.Equals(args[2], "--strict", StringComparison.Ordinal);
if (!Directory.Exists(directory))
{
    Console.Error.WriteLine($"游戏数据目录不存在: {directory}");
    return 1;
}

try
{
    // fingerprint 命令故意复用完整校验管线：指纹必须永远对应"通过校验的这份内容"，
    // 避免出现"校验失败但指纹可用"的分叉口径。
    var result = Validate(directory, strict);
    Console.WriteLine(JsonSerializer.Serialize(result, new JsonSerializerOptions(JsonSerializerDefaults.Web)
    {
        WriteIndented = true
    }));
    return 0;
}
catch (DataValidationException exception)
{
    Console.Error.WriteLine($"游戏数据校验失败: {exception.Message}");
    return 1;
}

// 与领域嵌入资源和模拟器一致，历史配表快照不参与当前 ID 校验和指纹。
static IEnumerable<string> CatalogJsonFiles(string directory) =>
    new FileSystemEnumerable<string>(directory, static (ref FileSystemEntry entry) => entry.ToFullPath(),
        new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = 0, IgnoreInaccessible = false })
    {
        ShouldRecursePredicate = static (ref FileSystemEntry entry) =>
            !entry.FileName.Equals(".backup", StringComparison.OrdinalIgnoreCase),
        ShouldIncludePredicate = static (ref FileSystemEntry entry) =>
            !entry.IsDirectory && entry.FileName.EndsWith(".json", StringComparison.OrdinalIgnoreCase)
    };

static ValidationResult Validate(string directory, bool strict)
{
    var files = CatalogJsonFiles(directory)
        .OrderBy(path => Path.GetRelativePath(directory, path).Replace('\\', '/'), StringComparer.Ordinal)
        .ToArray();
    if (files.Length == 0) throw new DataValidationException("目录中没有 JSON 配置文件。");

    var ids = new HashSet<string>(StringComparer.Ordinal);
    var objectCount = 0L;
    var arrayCount = 0L;
    var idCount = 0L;
    using var fingerprint = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
    foreach (var file in files)
    {
        var relative = Path.GetRelativePath(directory, file).Replace(Path.DirectorySeparatorChar, '/');
        var bytes = File.ReadAllBytes(file);
        try
        {
            // 配表只允许严格 JSON（禁注释/尾逗号、限制深度）：既保证指纹对应字节在任何
            // 解析器下口径一致，也把格式问题挡在入库之前。
            using var document = JsonDocument.Parse(bytes, new JsonDocumentOptions
            {
                MaxDepth = 64,
                AllowTrailingCommas = false,
                CommentHandling = JsonCommentHandling.Disallow
            });
            if (document.RootElement.ValueKind == JsonValueKind.Object) objectCount++;
            if (document.RootElement.ValueKind == JsonValueKind.Array) arrayCount++;
            // 只对顶层定义条目做全局唯一性检查：嵌套对象里的 id 是引用键而非定义。
            var topLevel = document.RootElement.ValueKind == JsonValueKind.Array
                ? document.RootElement.EnumerateArray().Cast<JsonElement?>()
                : document.RootElement.ValueKind == JsonValueKind.Object
                    ? document.RootElement.EnumerateObject().Select(p => (JsonElement?)p.Value)
                    : [];
            foreach (var element in topLevel)
            {
                if (element is not { ValueKind: JsonValueKind.Object } entry) continue;
                if (!entry.TryGetProperty("id", out var idElement)) continue;
                if (idElement.ValueKind != JsonValueKind.String || string.IsNullOrWhiteSpace(idElement.GetString()))
                    throw new DataValidationException($"{relative} 中 id 必须是非空字符串。");
                var id = idElement.GetString()!;
                if (!ids.Add(id)) throw new DataValidationException($"重复配置 ID: {id}（文件 {relative}）。");
                idCount++;
            }
        }
        catch (JsonException exception)
        {
            throw new DataValidationException($"{relative} JSON 无效: {exception.Message}");
        }

        fingerprint.AppendData(bytes);
    }

    // manifest.json 只在 --strict 下强制要求：默认模式兼容尚未引入清单的开发中配表目录。
    var manifestPath = Path.Combine(directory, "manifest.json");
    if (!File.Exists(manifestPath))
    {
        if (strict) throw new DataValidationException("缺少 manifest.json。");
    }
    else
    {
        using var manifest = JsonDocument.Parse(File.ReadAllBytes(manifestPath));
        if (manifest.RootElement.ValueKind != JsonValueKind.Object)
            throw new DataValidationException("manifest.json 根节点必须是对象。");
    }

    ValidateReferences(directory);

    return new ValidationResult(
        "gamedata.v1",
        Path.GetFileName(directory),
        files.Length,
        objectCount,
        arrayCount,
        idCount,
        Convert.ToHexString(fingerprint.GetHashAndReset()).ToLowerInvariant()[..16],
        strict,
        DateTimeOffset.UtcNow);
}

/// <summary>
/// 语义校验：跨域引用完整性、数值范围与世界图连通性。
/// 这些是真实错误而不是风格建议，因此无论是否 --strict 都强制执行。
/// </summary>
static void ValidateReferences(string directory)
{
    var monsters = CollectIds(directory, "monsters");
    var encounters = CollectIds(directory, "encounters");
    var dungeons = CollectIds(directory, "dungeons");
    var actions = CollectIds(directory, "actions");
    var abilities = CollectIds(directory, "abilities");
    var items = CollectIds(directory, "items");
    var equipments = CollectIds(directory, "equipment");
    var buildingIds = CollectIds(directory, "buildings");
    var percentPointKeys = PercentPointKeys();
    var qiwuPointKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "travelSpeedPoints", "searchSpeedPoints", "consumableCooldownReductionPoints",
        "consumableEffectPoints", "consumableSavePoints"
    };
    var monsterModifierKeys = MonsterModifierKeys();
    var abilityBuffKeys = AbilityBuffKeys();
    var consumableBuffKeys = ConsumableBuffKeys();
    var nodeIds = new HashSet<string>(StringComparer.Ordinal);
    var mapEdges = new List<(string From, string To, string File)>();
    var nodeActionRefs = new List<(string NodeId, string ActionId, string File)>();
    var actionAllowedNodes = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
    var actionExcludedNodes = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);

    foreach (var file in JsonFiles(directory, "maps"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var map in Elements(doc.RootElement))
        {
            foreach (var node in Elements(Property(map, "nodes")))
            {
                var nodeId = Text(node, "id");
                if (nodeId.Length > 0) nodeIds.Add(nodeId);
                foreach (var id in StringArray(node, "encounterIds"))
                    Require(encounters.Contains(id), $"{Rel(directory, file)} 节点 {nodeId} 引用了不存在的遭遇 {id}。");
                foreach (var id in StringArray(node, "dungeonIds"))
                    Require(dungeons.Contains(id), $"{Rel(directory, file)} 节点 {nodeId} 引用了不存在的秘境 {id}。");
                foreach (var id in StringArray(node, "availableActionIds"))
                {
                    Require(actions.Contains(id), $"{Rel(directory, file)} 节点 {nodeId} 引用了不存在的行动 {id}。");
                    if (nodeId.Length > 0) nodeActionRefs.Add((nodeId, id, Rel(directory, file)));
                }
                // 节点可建列表：buildableList 自定义 ID 或 buildableTemplate 分组模板二选一。
                foreach (var id in StringArray(node, "buildableList"))
                    Require(buildingIds.Contains(id), $"{Rel(directory, file)} 节点 {nodeId} 可建列表引用了不存在的建筑 {id}。");
                var buildableTemplate = Text(node, "buildableTemplate");
                if (buildableTemplate.Length > 0)
                    Require(buildableTemplate is "all" or "production" or "combat" or "other",
                        $"{Rel(directory, file)} 节点 {nodeId} 的 buildableTemplate={buildableTemplate} 不是合法模板。");
                // 节点自带建筑：prebuiltBuildings 声明引用必须存在且等级为正整数。
                foreach (var seed in Elements(Property(node, "prebuiltBuildings")))
                {
                    var seedId = Text(seed, "buildingId");
                    Require(buildingIds.Contains(seedId),
                        $"{Rel(directory, file)} 节点 {nodeId} 自带建筑引用了不存在的建筑 {seedId}。");
                    var seedLevel = Property(seed, "level");
                    Require(seedLevel.ValueKind == JsonValueKind.Number && seedLevel.TryGetInt32(out var level) && level >= 1,
                        $"{Rel(directory, file)} 节点 {nodeId} 自带建筑 {seedId} 的 level 必须是 ≥1 的整数。");
                }
            }
            foreach (var edge in Elements(Property(map, "edges")))
                mapEdges.Add((Text(edge, "fromNodeId"), Text(edge, "toNodeId"), Rel(directory, file)));
        }
    }

    foreach (var (from, to, file) in mapEdges)
    {
        Require(nodeIds.Contains(from), $"{file} 边起点 {from} 不是已登记节点。");
        Require(nodeIds.Contains(to), $"{file} 边终点 {to} 不是已登记节点。");
    }

    // 世界图连通性：所有节点必须能从起始村到达（无向边）。
    if (nodeIds.Count > 0)
    {
        var adjacency = nodeIds.ToDictionary(id => id, _ => new List<string>(), StringComparer.Ordinal);
        foreach (var (from, to, _) in mapEdges)
        {
            if (!adjacency.ContainsKey(from) || !adjacency.ContainsKey(to)) continue;
            adjacency[from].Add(to);
            adjacency[to].Add(from);
        }
        var start = nodeIds.Contains("node.yunxi-village") ? "node.yunxi-village" : nodeIds.Order(StringComparer.Ordinal).First();
        var visited = new HashSet<string>(StringComparer.Ordinal) { start };
        var queue = new Queue<string>([start]);
        while (queue.Count > 0)
        {
            foreach (var next in adjacency[queue.Dequeue()])
                if (visited.Add(next)) queue.Enqueue(next);
        }
        var unreachable = nodeIds.Where(id => !visited.Contains(id)).Order(StringComparer.Ordinal).ToArray();
        Require(unreachable.Length == 0, $"存在不可达的世界节点: {string.Join(", ", unreachable)}。");
    }

    foreach (var file in JsonFiles(directory, "encounters"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var encounter in Elements(doc.RootElement))
        {
            var id = Text(encounter, "id");
            var minBudget = Number(encounter, "minBudget", 0);
            var maxBudget = Number(encounter, "maxBudget", 0);
            Require(minBudget >= 0 && maxBudget >= minBudget, $"{Rel(directory, file)} 遭遇 {id} 的 minBudget/maxBudget 无效。");
            var onPartyWipe = Text(encounter, "onPartyWipe");
            Require(onPartyWipe.Length == 0 || onPartyWipe is "respawn" or "defeat",
                $"{Rel(directory, file)} 遭遇 {id} 的 onPartyWipe={onPartyWipe} 不是合法团灭规则（respawn|defeat）。");
            foreach (var spawn in Elements(Property(encounter, "randomSpawns")))
            {
                Require(monsters.Contains(Text(spawn, "enemyId")), $"{Rel(directory, file)} 遭遇 {id} 引用了不存在的怪物 {Text(spawn, "enemyId")}。");
                Require(Number(spawn, "weight", 0) > 0 && Number(spawn, "strength", 0) > 0, $"{Rel(directory, file)} 遭遇 {id} 的刷怪权重/强度必须为正数。");
            }
            foreach (var eid in StringArray(encounter, "eliteEnemyIds").Concat(StringArray(encounter, "bossEnemyIds")))
                Require(monsters.Contains(eid), $"{Rel(directory, file)} 遭遇 {id} 引用了不存在的怪物 {eid}。");
        }
    }

    foreach (var file in JsonFiles(directory, "monsters"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var monster in Elements(doc.RootElement))
        {
            var id = Text(monster, "id");
            foreach (var skill in Elements(Property(monster, "skills")))
            {
                var abilityId = Text(skill, "abilityId");
                Require(abilities.Contains(abilityId), $"{Rel(directory, file)} 怪物 {id} 引用了不存在的技能 {abilityId}。");
            }
            foreach (var drop in Elements(Property(monster, "dropTable")))
            {
                var dropItemId = Text(drop, "itemId");
                Require(items.Contains(dropItemId), $"{Rel(directory, file)} 怪物 {id} 掉落了不存在的物品 {dropItemId}。");
                var chance = Number(drop, "dropChance", 0);
                Require(chance > 0 && chance <= 1, $"{Rel(directory, file)} 怪物 {id} 掉落概率 {chance} 超出 (0,1]。");
                var minQuantity = Number(drop, "minQuantity", 0);
                var maxQuantity = Number(drop, "maxQuantity", 0);
                Require(minQuantity > 0, $"{Rel(directory, file)} 怪物 {id} 掉落 {dropItemId} 的 minQuantity 必须大于 0。");
                Require(maxQuantity >= minQuantity, $"{Rel(directory, file)} 怪物 {id} 掉落 {dropItemId} 的 maxQuantity ({maxQuantity}) 必须大于等于 minQuantity ({minQuantity})。");
            }
            // 严禁将 modifiers 战斗效果/固定伤减字段误写成怪物顶层 JSON 键，防止静默失效。
            foreach (var topKey in ObjectKeys(monster))
                Require(!monsterModifierKeys.Contains(topKey),
                    $"{Rel(directory, file)} 怪物 {id} 的 {topKey} 不得位于顶层，请移至 modifiers.{topKey}。");
            // modifiers 段只允许百分比点数与固定伤/减伤授权词汇表；五行抗性等历史误植键直接拒绝。
            foreach (var key in ObjectKeys(Property(monster, "modifiers")))
                Require(monsterModifierKeys.Contains(key), $"{Rel(directory, file)} 怪物 {id} 的 modifiers.{key} 不在授权词汇表内。");
        }
    }

    // 装备 flatStats 中 Points 结尾的键为百分比点数通道，除奇物专属点数外与怪物 modifiers 共用授权词汇表；
    // 同时要求所有装备显式声明正整数穿戴等级 level，杜绝回退等阶换算；校验技艺工具 techniqueBonus 块。
    var techniqueVocabulary = TechniqueVocabulary();
    foreach (var file in JsonFiles(directory, "equipment"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var equipment in Elements(doc.RootElement))
        {
            var eqId = Text(equipment, "id");
            var eqLevelProp = Property(equipment, "level");
            Require(eqLevelProp.ValueKind == JsonValueKind.Number && eqLevelProp.TryGetInt32(out var eqLevel) && eqLevel >= 1,
                $"{Rel(directory, file)} 装备 {eqId} 必须声明正整数 level（>= 1）。");
            foreach (var protItemId in StringArray(equipment, "enhanceProtectionItems"))
                Require(items.Contains(protItemId) || equipments.Contains(protItemId),
                    $"{Rel(directory, file)} 装备 {eqId} 的 enhanceProtectionItems 引用了不存在的物品或装备 {protItemId}。");
            foreach (var key in ObjectKeys(Property(equipment, "flatStats")).Where(name => name.EndsWith("Points", StringComparison.Ordinal)))
                Require(percentPointKeys.Contains(key) || (Text(equipment, "slot") == "qiwu" && qiwuPointKeys.Contains(key)),
                    $"{Rel(directory, file)} 装备 {eqId} 的 flatStats.{key} 不在授权词汇表内。");
            foreach (var key in new[] { "rankedFlatStats", "rankedBaseStatRatios" })
            {
                var ranks = Property(equipment, key);
                if (ranks.ValueKind == JsonValueKind.Undefined) continue;
                Require(Number(equipment, "level", 0) >= 43 && ranks.ValueKind == JsonValueKind.Array
                    && ranks.GetArrayLength() is > 0 and <= 12
                    && ranks.EnumerateArray().All(v => v.ValueKind == JsonValueKind.Number && v.TryGetDouble(out var n) && double.IsFinite(n)),
                    $"{Rel(directory, file)} 装备 {eqId} 的 {key} 仅允许金丹起使用 1～12 项有限数值。");
            }
            foreach (var key in new[] { "universalFlatStat", "universalBaseStatRatio" })
            {
                var value = Property(equipment, key);
                if (value.ValueKind == JsonValueKind.Undefined) continue;
                Require(Number(equipment, "level", 0) >= 43 && value.ValueKind == JsonValueKind.Number
                    && value.TryGetDouble(out var n) && double.IsFinite(n) && n >= 0,
                    $"{Rel(directory, file)} 装备 {eqId} 的 {key} 仅允许金丹起使用非负有限数值。");
            }
            var techniqueBonus = Property(equipment, "techniqueBonus");
            if (techniqueBonus.ValueKind == JsonValueKind.Object)
            {
                foreach (var key in ObjectKeys(techniqueBonus))
                    Require(key is "technique" or "speedRatio" or "enhancementSuccessBonus",
                        $"{Rel(directory, file)} 装备 {eqId} 的 techniqueBonus.{key} 不在授权词汇表内。");
                var bonusTechnique = Text(techniqueBonus, "technique");
                Require(techniqueVocabulary.Contains(bonusTechnique),
                    $"{Rel(directory, file)} 装备 {eqId} 的 techniqueBonus.technique={bonusTechnique} 不是合法技艺。");
                var speedRatio = Number(techniqueBonus, "speedRatio", -1);
                Require(double.IsFinite(speedRatio) && speedRatio >= 0,
                    $"{Rel(directory, file)} 装备 {eqId} 的 techniqueBonus.speedRatio 必须为非负有限数。");
                var enhanceBonusProp = Property(techniqueBonus, "enhancementSuccessBonus");
                if (enhanceBonusProp.ValueKind != JsonValueKind.Undefined)
                {
                    Require(string.Equals(bonusTechnique, "enhancement", StringComparison.Ordinal),
                        $"{Rel(directory, file)} 装备 {eqId} 仅 enhancement 技艺工具允许配置 enhancementSuccessBonus。");
                    Require(enhanceBonusProp.ValueKind == JsonValueKind.Number
                            && enhanceBonusProp.TryGetDouble(out var enhanceBonus)
                            && double.IsFinite(enhanceBonus) && enhanceBonus > 0 && enhanceBonus < 1,
                        $"{Rel(directory, file)} 装备 {eqId} 的 techniqueBonus.enhancementSuccessBonus 必须位于 (0, 1) 区间。");
                }
            }
        }
    }

    // 技能 Buff 与消耗品 Buff 修饰键同样是授权词汇表；ratio 后缀旧键已废除。
    string[] abilitySingleBuffProps = ["buff", "onHitBuff", "selfBuff", "channelingAttackedBuff"];
    string[] abilityArrayBuffProps = ["buffs", "onHitBuffs", "selfBuffs", "channelingAttackedBuffs"];
    var monsterOnlyAbilities = new HashSet<string>(StringComparer.Ordinal);
    foreach (var file in JsonFiles(directory, "abilities"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var ability in Elements(doc.RootElement))
        {
            var abilityId = Text(ability, "id");
            if (Property(ability, "monsterOnly").ValueKind == JsonValueKind.True)
                monsterOnlyAbilities.Add(abilityId);
            var discipline = Text(ability, "discipline");
            if (Property(ability, "attackConversion").ValueKind != JsonValueKind.Undefined)
            {
                var hasConversionForbiddenBuff =
                    Property(ability, "buff").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null)
                    || Property(ability, "onHitBuff").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null)
                    || Property(ability, "selfBuff").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null)
                    || Property(ability, "channelingAttackedBuff").ValueKind is not (JsonValueKind.Undefined or JsonValueKind.Null)
                    || abilityArrayBuffProps.Any(propName =>
                        Property(ability, propName) is { ValueKind: JsonValueKind.Array } arr && arr.GetArrayLength() > 0);
                var hasConversionForbiddenNumber =
                    Number(ability, "damageRatio", 0) != 0
                    || Number(ability, "flatDamage", 0) != 0
                    || Number(ability, "healingRatio", 0) != 0
                    || Number(ability, "flatHealing", 0) != 0
                    || Number(ability, "shieldMaxHpRatio", 0) != 0
                    || Number(ability, "maxHpDamageRatio", 0) != 0
                    || Number(ability, "shieldDamageRatio", 0) != 0
                    || Number(ability, "ranhunBaseStacks", 0) != 0
                    || Number(ability, "ranhunSpellAttackRatio", 0) != 0;
                Require(discipline != "internal" && Text(ability, "targetType") == "self"
                    && Text(ability, "attackConversion") is "yin" or "yang"
                    && Text(ability, "effectType") != "heal"
                    && !hasConversionForbiddenBuff
                    && !hasConversionForbiddenNumber
                    && Property(ability, "channel").ValueKind is JsonValueKind.Undefined or JsonValueKind.Null,
                    $"{Rel(directory, file)} 技能 {abilityId} 的双极转换必须是自身施放的阴或阳，且禁止混配直伤/直疗/护盾/Buff/燃魂/引导。");
            }
            var manaCostProp = Property(ability, "manaCost");
            var manaCostFactorProp = Property(ability, "manaCostFactor");
            if (string.Equals(discipline, "internal", StringComparison.Ordinal))
            {
                Require(manaCostProp.ValueKind == JsonValueKind.Undefined && manaCostFactorProp.ValueKind == JsonValueKind.Undefined,
                    $"{Rel(directory, file)} 内功心法 {abilityId} 不得配置 manaCost 或 manaCostFactor。");
            }
            else
            {
                Require(manaCostProp.ValueKind == JsonValueKind.Undefined,
                    $"{Rel(directory, file)} 主动技能 {abilityId} 禁止使用固定 manaCost，必须改用消耗系数 manaCostFactor。");
                Require(manaCostFactorProp.ValueKind == JsonValueKind.Number
                        && double.IsFinite(manaCostFactorProp.GetDouble())
                        && manaCostFactorProp.GetDouble() >= 0
                        && manaCostFactorProp.GetDouble() <= 1_000_000,
                    $"{Rel(directory, file)} 主动技能 {abilityId} 必须配置非负有限的 manaCostFactor。");
            }
            var hitCountProp = Property(ability, "hitCount");
            if (hitCountProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(hitCountProp.ValueKind == JsonValueKind.Number
                        && hitCountProp.TryGetInt32(out var hitCount)
                        && hitCount is >= 1 and <= 99,
                    $"{Rel(directory, file)} 技能 {abilityId} 的 hitCount 必须为 1..99 的整数。");
            }
            var shieldDamageMultProp = Property(ability, "shieldDamageMultiplier");
            if (shieldDamageMultProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(shieldDamageMultProp.ValueKind == JsonValueKind.Number
                        && shieldDamageMultProp.TryGetDouble(out var shieldDamageMult)
                        && double.IsFinite(shieldDamageMult)
                        && shieldDamageMult >= 0d,
                    $"{Rel(directory, file)} 技能 {abilityId} 的 shieldDamageMultiplier 必须为非负有限数。");
            }
            var burnCurrentManaProp = Property(ability, "burnCurrentManaRatio");
            if (burnCurrentManaProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(burnCurrentManaProp.ValueKind == JsonValueKind.Number
                        && burnCurrentManaProp.TryGetDouble(out var burnCurrentMana)
                        && double.IsFinite(burnCurrentMana)
                        && burnCurrentMana is >= 0d and <= 1d,
                    $"{Rel(directory, file)} 技能 {abilityId} 的 burnCurrentManaRatio 必须在 [0, 1] 内。");
            }
            var extraTribStackProp = Property(ability, "extraDamagePerTribulationDebuffStack");
            if (extraTribStackProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(extraTribStackProp.ValueKind == JsonValueKind.Number
                        && extraTribStackProp.TryGetDouble(out var extraTribStack)
                        && double.IsFinite(extraTribStack)
                        && extraTribStack >= 0d,
                    $"{Rel(directory, file)} 技能 {abilityId} 的 extraDamagePerTribulationDebuffStack 必须为非负有限数。");
            }
            string[] abilityBoolProps = ["extendAllDebuffs", "cannotEvade", "channelStrikeOnFinalTickOnly", "channelKarmaPerDebuffKind"];
            foreach (var boolPropName in abilityBoolProps)
            {
                var boolProp = Property(ability, boolPropName);
                Require(boolProp.ValueKind is JsonValueKind.Undefined or JsonValueKind.True or JsonValueKind.False,
                    $"{Rel(directory, file)} 技能 {abilityId} 的 {boolPropName} 必须是布尔值。");
            }
            if (Property(ability, "channelStrikeOnFinalTickOnly").ValueKind == JsonValueKind.True
                || Property(ability, "channelKarmaPerDebuffKind").ValueKind == JsonValueKind.True)
            {
                var channelProp = Property(ability, "channel");
                var channelTicksProp = Property(channelProp, "ticks");
                var channelBuffId = Text(channelProp, "buffId");
                Require(channelProp.ValueKind == JsonValueKind.Object
                        && channelTicksProp.ValueKind == JsonValueKind.Number
                        && channelTicksProp.TryGetInt32(out var channelTicks)
                        && channelTicks > 0
                        && !string.IsNullOrWhiteSpace(channelBuffId),
                    $"{Rel(directory, file)} 技能 {abilityId} 启用 channelStrikeOnFinalTickOnly 或 channelKarmaPerDebuffKind 时必须声明有效 channel（正整数 ticks 与非空 buffId）。");
            }
            foreach (var propName in abilitySingleBuffProps)
                foreach (var key in ObjectKeys(Property(ability, propName)))
                    Require(abilityBuffKeys.Contains(key),
                        $"{Rel(directory, file)} 技能 {abilityId} 的 {propName}.{key} 不在授权词汇表内。");
            foreach (var propName in abilityArrayBuffProps)
                foreach (var entry in Elements(Property(ability, propName)))
                    foreach (var key in ObjectKeys(entry))
                        Require(abilityBuffKeys.Contains(key),
                            $"{Rel(directory, file)} 技能 {abilityId} 的 {propName}[].{key} 不在授权词汇表内。");
        }
    }

    var manualTomes = new Dictionary<string, (int Level, int Tier, double SellPrice, string File)>(StringComparer.Ordinal);
    var manualFragments = new Dictionary<string, (int Level, int Tier, double SellPrice, string File)>(StringComparer.Ordinal);
    foreach (var file in JsonFiles(directory, "items"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var item in Elements(doc.RootElement))
        {
            var itemId = Text(item, "id");
            if (itemId.StartsWith("item.tome.", StringComparison.Ordinal))
            {
                var slug = itemId["item.tome.".Length..];
                var mappedAbilityId = "ability." + slug;
                Require(abilities.Contains(mappedAbilityId),
                    $"{Rel(directory, file)} 秘籍物品 {itemId} 缺少对应的技能定义 {mappedAbilityId}。");
                var mLevel = Property(item, "level").TryGetInt32(out var lv) && lv >= 1 ? lv : 1;
                var mTier = Property(item, "tier").TryGetInt32(out var tr) && tr >= 1 ? tr : 1;
                var mPrice = Number(item, "sellPrice", 0);
                manualTomes[slug] = (mLevel, mTier, mPrice, Rel(directory, file));
            }
            else if (itemId.StartsWith("item.fragment.", StringComparison.Ordinal))
            {
                var slug = itemId["item.fragment.".Length..];
                var mappedAbilityId = "ability." + slug;
                Require(abilities.Contains(mappedAbilityId),
                    $"{Rel(directory, file)} 残卷物品 {itemId} 缺少对应的技能定义 {mappedAbilityId}。");
                var mLevel = Property(item, "level").TryGetInt32(out var lv) && lv >= 1 ? lv : 1;
                var mTier = Property(item, "tier").TryGetInt32(out var tr) && tr >= 1 ? tr : 1;
                var mPrice = Number(item, "sellPrice", 0);
                manualFragments[slug] = (mLevel, mTier, mPrice, Rel(directory, file));
            }
            var kind = Text(item, "kind");
            if (!string.Equals(kind, "currency", StringComparison.Ordinal))
            {
                var itemLevelProp = Property(item, "level");
                Require(itemLevelProp.ValueKind == JsonValueKind.Number && itemLevelProp.TryGetInt32(out var itemLevel) && itemLevel >= 1,
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 必须声明正整数 level（>= 1）。");
            }
            var consumable = Property(item, "consumable");
            foreach (var key in ObjectKeys(consumable))
                Require(ConsumableKeys().Contains(key),
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 consumable.{key} 不在授权词汇表内。");
            var stackableSlotCount = Property(consumable, "stackableSlotCount");
            var parsedStackableSlotCount = 0;
            Require(stackableSlotCount.ValueKind == JsonValueKind.Undefined
                    || stackableSlotCount.TryGetInt32(out parsedStackableSlotCount) && parsedStackableSlotCount >= 0,
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 stackableSlotCount 必须为非负整数。");
            var uniqueEffectType = Property(consumable, "uniqueEffectType");
            var parsedUniqueEffectType = 0;
            Require(uniqueEffectType.ValueKind == JsonValueKind.Undefined
                    || uniqueEffectType.TryGetInt32(out parsedUniqueEffectType) && parsedUniqueEffectType is >= 0 and <= 1,
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 uniqueEffectType 必须为已定义的独特效果枚举值（0..1）。");
            Require(parsedUniqueEffectType == 0 || parsedStackableSlotCount <= 1,
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 声明非零 uniqueEffectType 时不得配置 stackableSlotCount > 1。");
            var hpRegenRestoreRatio = Property(consumable, "hitpointRestoreRegenRatio");
            Require(hpRegenRestoreRatio.ValueKind == JsonValueKind.Undefined
                    || (hpRegenRestoreRatio.ValueKind == JsonValueKind.Number
                        && double.IsFinite(hpRegenRestoreRatio.GetDouble())
                        && hpRegenRestoreRatio.GetDouble() >= 0),
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 hitpointRestoreRegenRatio 必须为非负有限数。");
            var shieldMaxHpRatio = Property(consumable, "shieldMaxHpRatio");
            Require(shieldMaxHpRatio.ValueKind == JsonValueKind.Undefined
                    || (shieldMaxHpRatio.ValueKind == JsonValueKind.Number
                        && double.IsFinite(shieldMaxHpRatio.GetDouble())
                        && shieldMaxHpRatio.GetDouble() >= 0),
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 shieldMaxHpRatio 必须为非负有限数。");
            var cleanseDebuffCount = Property(consumable, "cleanseDebuffCount");
            Require(cleanseDebuffCount.ValueKind == JsonValueKind.Undefined
                    || (cleanseDebuffCount.ValueKind == JsonValueKind.Number
                        && cleanseDebuffCount.TryGetInt32(out var parsedCleanseCount)
                        && parsedCleanseCount >= 0),
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 cleanseDebuffCount 必须为非负整数。");
            var cleanseAllDebuffs = Property(consumable, "cleanseAllDebuffs");
            Require(cleanseAllDebuffs.ValueKind == JsonValueKind.Undefined
                    || cleanseAllDebuffs.ValueKind is JsonValueKind.True or JsonValueKind.False,
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 cleanseAllDebuffs 必须为布尔值。");
            var currentManaCostRatio = Property(consumable, "currentManaCostRatio");
            Require(currentManaCostRatio.ValueKind == JsonValueKind.Undefined
                    || (currentManaCostRatio.ValueKind == JsonValueKind.Number
                        && double.IsFinite(currentManaCostRatio.GetDouble())
                        && currentManaCostRatio.GetDouble() >= 0
                        && currentManaCostRatio.GetDouble() <= 1),
                $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 currentManaCostRatio 必须为 [0, 1] 范围内的有限数。");
            foreach (var bar in StringArray(consumable, "usableInActionTypes"))
                Require(AutoUseBarVocabulary().Contains(bar),
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 usableInActionTypes.{bar} 不是合法物品栏域。");
            // consumable 块为自动消耗品专属规格：必须声明可入槽行动域，否则该物品永远无法装配成静默死物品；
            // 手动消耗品（秘籍/宝箱/礼包等）不配 consumable 块，不受此约束。
            if (consumable.ValueKind == JsonValueKind.Object)
                Require(StringArray(consumable, "usableInActionTypes").Any(),
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 声明了 consumable 块但 usableInActionTypes 为空。");
            if (Property(consumable, "isContinuous").ValueKind == JsonValueKind.True)
                Require(Number(consumable, "cooldownSeconds", 0) <= 0,
                    $"{Rel(directory, file)} 持续消耗品 {Text(item, "id")} 不得配置冷却时间（cooldownSeconds）。");
            foreach (var buff in Elements(Property(consumable, "buffs")))
                foreach (var key in ObjectKeys(buff))
                    Require(consumableBuffKeys.Contains(key),
                        $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 buffs.{key} 不在授权词汇表内。");
            var strike = Property(consumable, "strike");
            foreach (var key in ObjectKeys(strike))
                Require(StrikeKeys().Contains(key),
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 strike.{key} 不在授权词汇表内。");
            if (strike.ValueKind == JsonValueKind.Object)
            {
                Require((Number(strike, "manaCostRatio", 0) > 0 || Number(strike, "hitpointCostRatio", 0) > 0)
                        && Number(strike, "manaCostRatio", 0) >= 0
                        && Number(strike, "hitpointCostRatio", 0) >= 0
                        && Number(strike, "manaDamageRatio", 0) >= 0
                        && Number(strike, "hitpointDamageRatio", 0) >= 0
                        && Number(strike, "spellAttackRatio", 0) >= 0
                        && Number(strike, "physicalAttackRatio", 0) >= 0
                        && Number(strike, "flatDamage", 0) >= 0
                        && Number(strike, "ranhunBaseStacks", 0) >= 0
                        && Number(strike, "ranhunSpellAttackRatio", 0) >= 0,
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 strike 比率必须为非负且灵力/气血消耗至少其一为正。");
                var element = Text(strike, "element");
                Require(element.Length == 0 || CombatElementVocabulary().Contains(element),
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 strike.element={element} 不是合法元素。");
                var damageKind = Text(strike, "damageKind");
                Require(damageKind.Length == 0 || damageKind is "spell" or "physical",
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 strike.damageKind={damageKind} 不是合法伤害类别。");
                var targetType = Text(strike, "targetType");
                Require(targetType.Length == 0 || targetType is "targetEnemy" or "allEnemies",
                    $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 strike.targetType={targetType} 不是合法目标范围。");
                foreach (var key in ObjectKeys(Property(strike, "onHitBuff")))
                    Require(abilityBuffKeys.Contains(key),
                        $"{Rel(directory, file)} 物品 {Text(item, "id")} 的 strike.onHitBuff.{key} 不在授权词汇表内。");
            }
            var disassembleOutputs = Property(item, "disassembleOutputs");
            if (disassembleOutputs.ValueKind != JsonValueKind.Undefined)
            {
                var srcKind = Text(item, "kind");
                var srcCategory = Text(item, "category");
                Require(!string.Equals(srcKind, "currency", StringComparison.Ordinal)
                        && !string.Equals(srcCategory, "currency", StringComparison.Ordinal),
                    $"{Rel(directory, file)} 货币物品 {itemId} 禁止声明 disassembleOutputs。");
                Require(disassembleOutputs.ValueKind == JsonValueKind.Object,
                    $"{Rel(directory, file)} 物品 {itemId} 的 disassembleOutputs 必须是对象。");
                var outCount = 0;
                foreach (var prop in disassembleOutputs.EnumerateObject())
                {
                    Require(items.Contains(prop.Name),
                        $"{Rel(directory, file)} 物品 {itemId} 的 disassembleOutputs 引用了不存在的物品 {prop.Name}。");
                    Require(!string.Equals(prop.Name, itemId, StringComparison.Ordinal),
                        $"{Rel(directory, file)} 物品 {itemId} 的 disassembleOutputs 不得自引用。");
                    Require(prop.Value.ValueKind == JsonValueKind.Number
                            && prop.Value.TryGetDouble(out var outAmt)
                            && double.IsFinite(outAmt) && outAmt >= 1 && outAmt == Math.Floor(outAmt),
                        $"{Rel(directory, file)} 物品 {itemId} 的 disassembleOutputs.{prop.Name} 必须为正整数。");
                    outCount++;
                }
                Require(outCount > 0,
                    $"{Rel(directory, file)} 物品 {itemId} 的 disassembleOutputs 不得为空对象。");
            }
        }
    }

    // 校验可分解材料防倒挂守恒：分解产物的系统回收总价不得超过来源材料自身 sellPrice，防止分解后化灵套利。
    var itemSellPrices = new Dictionary<string, double>(StringComparer.Ordinal);
    var currencyItemIds = new HashSet<string>(StringComparer.Ordinal);
    var itemDisassembleSpecs = new List<(string ItemId, string File, double SellPrice, List<(string OutId, double Amount)> Outputs)>();
    foreach (var file in JsonFiles(directory, "items"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var item in Elements(doc.RootElement))
        {
            var id = Text(item, "id");
            var isDiscardableProp = Property(item, "isDiscardable");
            Require(isDiscardableProp.ValueKind is JsonValueKind.Undefined or JsonValueKind.True or JsonValueKind.False,
                $"{Rel(directory, file)} 物品 {id} 的 isDiscardable 必须是布尔值。");
            var sp = Number(item, "sellPrice", 0);
            itemSellPrices[id] = sp;
            if (string.Equals(Text(item, "kind"), "currency", StringComparison.Ordinal)
                || string.Equals(Text(item, "category"), "currency", StringComparison.Ordinal))
                currencyItemIds.Add(id);
            var dis = Property(item, "disassembleOutputs");
            if (dis.ValueKind == JsonValueKind.Object)
            {
                var outs = new List<(string, double)>();
                foreach (var prop in dis.EnumerateObject())
                    outs.Add((prop.Name, prop.Value.GetDouble()));
                itemDisassembleSpecs.Add((id, Rel(directory, file), sp, outs));
            }
        }
    }
    foreach (var (srcId, srcFile, srcPrice, outs) in itemDisassembleSpecs)
    {
        foreach (var (outId, _) in outs)
        {
            Require(!currencyItemIds.Contains(outId),
                $"{srcFile} 物品 {srcId} 的 disassembleOutputs 不得直接产出货币 {outId}。");
        }
        var effectiveSrcPrice = Math.Max(0, srcPrice);
        var totalOutputPrice = outs.Sum(o => itemSellPrices.GetValueOrDefault(o.OutId) * o.Amount);
        Require(totalOutputPrice <= effectiveSrcPrice + 1e-6,
            $"{srcFile} 物品 {srcId}（sellPrice={srcPrice}）分解产物回收总价 {totalOutputPrice} 超过自身回收价，存在化灵倒挂套利。");
    }

    foreach (var file in JsonFiles(directory, "actions"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var action in Elements(doc.RootElement))
        {
            var id = Text(action, "id");
            var type = Text(action, "type");
            Require(type.Length == 0 || ActionKindVocabulary().Contains(type),
                $"{Rel(directory, file)} 行动 {id} 的 type={type} 不是合法行动类型。");
            var technique = Text(action, "technique");
            Require(technique.Length == 0 || TechniqueVocabulary().Contains(technique),
                $"{Rel(directory, file)} 行动 {id} 的 technique={technique} 不是合法技艺。");
            // 制造大类行动按 technique 归属对应技艺物品栏：必须声明制造技艺（总纲 §6.2.3）。
            Require(type != "alchemy" || ManufacturingTechniqueVocabulary().Contains(technique),
                $"{Rel(directory, file)} 行动 {id} 为制造大类，technique={technique} 必须是制造技艺之一。");
            var executionKindProp = Property(action, "executionKind");
            Require(executionKindProp.ValueKind is JsonValueKind.Undefined or JsonValueKind.String,
                $"{Rel(directory, file)} 行动 {id} 的 executionKind 必须是字符串。");
            var executionKind = Text(action, "executionKind");
            Require(executionKind.Length == 0 || ActionExecutionKindVocabulary().Contains(executionKind),
                $"{Rel(directory, file)} 行动 {id} 的 executionKind={executionKind} 不是合法执行类型。");
            var hiddenFromCatalogProp = Property(action, "hiddenFromCatalog");
            Require(hiddenFromCatalogProp.ValueKind is JsonValueKind.Undefined or JsonValueKind.True or JsonValueKind.False,
                $"{Rel(directory, file)} 行动 {id} 的 hiddenFromCatalog 必须是布尔值。");
            var encounterProp = Property(action, "combatEncounterId");
            Require(encounterProp.ValueKind is JsonValueKind.Undefined or JsonValueKind.Null or JsonValueKind.String,
                $"{Rel(directory, file)} 行动 {id} 的 combatEncounterId 必须是字符串。");
            var encounterId = Text(action, "combatEncounterId");
            if (encounterId.Length > 0)
                Require(encounters.Contains(encounterId), $"{Rel(directory, file)} 行动 {id} 引用了不存在的遭遇 {encounterId}。");
            var effectiveExecutionKind = executionKind.Length > 0
                ? executionKind
                : type switch
                {
                    "combat" => "combatEncounter",
                    "travel" => "travel",
                    _ => "timed"
                };
            Require(!string.Equals(effectiveExecutionKind, "tribulation", StringComparison.Ordinal) || encounterId.Length == 0,
                $"{Rel(directory, file)} 天劫行动 {id}（executionKind=tribulation）不得绑定普通 combatEncounterId。");
            var foundationCostRatio = 0d;
            var foundationCostProp = Property(action, "foundationCostRatio");
            if (foundationCostProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(foundationCostProp.ValueKind == JsonValueKind.Number
                        && foundationCostProp.TryGetDouble(out foundationCostRatio)
                        && double.IsFinite(foundationCostRatio)
                        && foundationCostRatio >= 0d,
                    $"{Rel(directory, file)} 行动 {id} 的 foundationCostRatio 必须是非负有限数。");
            }
            var inputsProp = Property(action, "inputs");
            foreach (var inputItemId in ObjectKeys(inputsProp))
            {
                Require(items.Contains(inputItemId) || equipments.Contains(inputItemId),
                    $"{Rel(directory, file)} 行动 {id} 的 inputs 引用了不存在的物品或装备 {inputItemId}。");
            }
            if (foundationCostRatio > 0d
                && inputsProp.ValueKind == JsonValueKind.Object
                && inputsProp.TryGetProperty("item.ganwu", out var ganwuInputProp))
            {
                Require(ganwuInputProp.ValueKind == JsonValueKind.Number
                        && ganwuInputProp.TryGetDouble(out var ganwuInputAmount)
                        && double.IsFinite(ganwuInputAmount)
                        && ganwuInputAmount <= 0d,
                    $"{Rel(directory, file)} 行动 {id} 禁止同时配置 foundationCostRatio > 0 与 inputs[\"item.ganwu\"] > 0（感悟消耗双通道互斥）。");
            }
            foreach (var yieldEntry in Elements(Property(action, "yields")))
            {
                var kind = Text(yieldEntry, "kind").ToLowerInvariant();
                var per = Text(yieldEntry, "per").ToLowerInvariant();
                Require(kind is "mana" or "hitpoints" or "experience" or "item" or "buff" or "rootexp",
                    $"{Rel(directory, file)} 行动 {id} 的收益类型 kind 无效：{kind}。");
                Require(per is "second" or "repeat",
                    $"{Rel(directory, file)} 行动 {id} 的收益结算频率 per 无效：{per}。");
                if (kind == "rootexp")
                {
                    var aspect = Text(yieldEntry, "aspect").ToLowerInvariant();
                    Require(aspect is "stamina" or "meridians" or "attack" or "bone" or "agility" or "consciousness",
                        $"{Rel(directory, file)} 行动 {id} 的六维收益归属维度 aspect 无效：{aspect}。");
                }
                if (kind == "item")
                {
                    var yieldItemId = Text(yieldEntry, "id");
                    Require(items.Contains(yieldItemId) || equipments.Contains(yieldItemId),
                        $"{Rel(directory, file)} 行动 {id} 的 yields[kind=item] 引用了不存在的物品或装备 {yieldItemId}。");
                }
            }
            var availableNodes = StringArray(action, "availableNodeIds").ToHashSet(StringComparer.Ordinal);
            var excludedNodes = StringArray(action, "excludedNodeIds").ToHashSet(StringComparer.Ordinal);
            foreach (var nodeId in availableNodes)
                Require(nodeIds.Contains(nodeId), $"{Rel(directory, file)} 行动 {id} 引用了不存在的地图节点 {nodeId}。");
            foreach (var nodeId in excludedNodes)
                Require(nodeIds.Contains(nodeId), $"{Rel(directory, file)} 行动 {id} 引用了不存在的地图节点 {nodeId}。");
            // 地点约束互斥：白名单与黑名单同配语义含糊，直接拒绝。
            Require(!(availableNodes.Count > 0 && excludedNodes.Count > 0),
                $"{Rel(directory, file)} 行动 {id} 的 availableNodeIds 与 excludedNodeIds 互斥。");
            if (id.Length > 0)
            {
                actionAllowedNodes[id] = availableNodes;
                actionExcludedNodes[id] = excludedNodes;
            }
        }
    }

    // 反向交叉校验：地图节点挂载了行动时，该行动自身的 availableNodeIds / excludedNodeIds 必须允许该节点。
    foreach (var (nodeId, actionId, mapFile) in nodeActionRefs)
    {
        if (actionExcludedNodes.TryGetValue(actionId, out var excluded) && excluded.Contains(nodeId))
            Require(false, $"{mapFile} 节点 {nodeId} 挂载了行动 {actionId}，但该行动在 excludedNodeIds 中排除了 {nodeId}。");
        if (actionAllowedNodes.TryGetValue(actionId, out var allowed) && allowed.Count > 0 && !allowed.Contains(nodeId))
            Require(false, $"{mapFile} 节点 {nodeId} 挂载了行动 {actionId}，但该行动的 availableNodeIds 未包含 {nodeId}。");
    }

    foreach (var file in JsonFiles(directory, "buildings"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var building in Elements(doc.RootElement))
        {
            var id = Text(building, "id");
            foreach (var nodeId in StringArray(building, "availableNodeIds"))
                Require(nodeIds.Contains(nodeId), $"{Rel(directory, file)} 建筑 {id} 引用了不存在的地图节点 {nodeId}。");
            var group = Text(building, "group");
            Require(group is "production" or "combat" or "other",
                $"{Rel(directory, file)} 建筑 {id} 的 group={group} 不是合法分组。");
            foreach (var material in Elements(Property(building, "materials")))
            {
                Require(items.Contains(Text(material, "itemId")),
                    $"{Rel(directory, file)} 建筑 {id} 材料引用了不存在的物品 {Text(material, "itemId")}。");
                Require(Number(material, "quantity", 0) > 0,
                    $"{Rel(directory, file)} 建筑 {id} 材料 {Text(material, "itemId")} 数量必须为正数。");
            }
        }
    }

    var allowedShopOfferKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "id",
        "itemId",
        "unitPrice",
        "dailyLimit",
        "weeklyLimit",
        "monthlyCardDailyLimitBonus",
        "sortOrder",
        "currencyItemId",
        "currencyId"
    };
    foreach (var file in JsonFiles(directory, "shop"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var offer in Elements(doc.RootElement))
        {
            var id = Text(offer, "id");
            Require(id.StartsWith("shop.", StringComparison.Ordinal) && id.Length <= 64,
                $"{Rel(directory, file)} 商店商品 ID 无效：{id}（必须以 shop. 开头且长度 ≤64）。");
            foreach (var key in ObjectKeys(offer))
            {
                Require(allowedShopOfferKeys.Contains(key),
                    $"{Rel(directory, file)} 商店商品 {id} 包含未授权字段 {key}。");
            }
            var itemId = Text(offer, "itemId");
            Require(items.Contains(itemId),
                $"{Rel(directory, file)} 商店商品 {id} 引用了不存在的物品 {itemId}。");
            var currencyId = Text(offer, "currencyItemId");
            if (currencyId.Length == 0) currencyId = Text(offer, "currencyId");
            if (currencyId.Length == 0) currencyId = "currency.spirit-stone";
            Require(items.Contains(currencyId),
                $"{Rel(directory, file)} 商店商品 {id} 引用了不存在的货币 {currencyId}。");
            var unitPrice = Number(offer, "unitPrice", 0);
            Require(unitPrice > 0 && double.IsFinite(unitPrice) && unitPrice == Math.Floor(unitPrice),
                $"{Rel(directory, file)} 商店商品 {id} 的 unitPrice={unitPrice} 必须是正整数。");
            var dailyLimitProp = Property(offer, "dailyLimit");
            var hasDailyLimit = false;
            if (dailyLimitProp.ValueKind is not JsonValueKind.Undefined and not JsonValueKind.Null)
            {
                Require(dailyLimitProp.ValueKind == JsonValueKind.Number
                        && dailyLimitProp.TryGetInt32(out var dailyLimit)
                        && dailyLimit > 0,
                    $"{Rel(directory, file)} 商店商品 {id} 的 dailyLimit 必须是正整数。");
                hasDailyLimit = true;
            }
            var weeklyLimitProp = Property(offer, "weeklyLimit");
            if (weeklyLimitProp.ValueKind is not JsonValueKind.Undefined and not JsonValueKind.Null)
            {
                Require(weeklyLimitProp.ValueKind == JsonValueKind.Number
                        && weeklyLimitProp.TryGetInt32(out var weeklyLimit)
                        && weeklyLimit > 0,
                    $"{Rel(directory, file)} 商店商品 {id} 的 weeklyLimit 必须是正整数。");
            }
            var monthlyBonusProp = Property(offer, "monthlyCardDailyLimitBonus");
            if (monthlyBonusProp.ValueKind is not JsonValueKind.Undefined and not JsonValueKind.Null)
            {
                var monthlyBonus = 0;
                Require(monthlyBonusProp.ValueKind == JsonValueKind.Number
                        && monthlyBonusProp.TryGetInt32(out monthlyBonus)
                        && monthlyBonus >= 0,
                    $"{Rel(directory, file)} 商店商品 {id} 的 monthlyCardDailyLimitBonus 必须是非负整数。");
                Require(monthlyBonus == 0 || hasDailyLimit,
                    $"{Rel(directory, file)} 商店商品 {id} 未设置 dailyLimit 时不得配置正数 monthlyCardDailyLimitBonus。");
            }
            var sortOrderProp = Property(offer, "sortOrder");
            if (sortOrderProp.ValueKind is not JsonValueKind.Undefined and not JsonValueKind.Null)
            {
                Require(sortOrderProp.ValueKind == JsonValueKind.Number
                        && sortOrderProp.TryGetInt32(out _),
                    $"{Rel(directory, file)} 商店商品 {id} 的 sortOrder 必须是整数。");
            }
        }
    }

    foreach (var file in JsonFiles(directory, "dungeons"))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        foreach (var dungeon in Elements(doc.RootElement))
        {
            var id = Text(dungeon, "id");
            Require(id.StartsWith("dungeon.", StringComparison.Ordinal) && id.Length <= 128,
                $"{Rel(directory, file)} 秘境 ID 无效：{id}（必须以 dungeon. 开头且长度 ≤128）。");
            var nodeId = Text(dungeon, "nodeId");
            Require(nodeIds.Contains(nodeId), $"{Rel(directory, file)} 秘境 {id} 引用了不存在的节点 {nodeId}。");
            Require(Number(dungeon, "waveRestSeconds", 0) > 0, $"{Rel(directory, file)} 秘境 {id} 的 waveRestSeconds 必须为正数。");
            var waveCount = 0;
            foreach (var wave in Elements(Property(dungeon, "waves")))
            {
                waveCount++;
                var kind = Text(wave, "kind");
                Require(kind.Length == 0 || kind is "normal" or "elite" or "boss",
                    $"{Rel(directory, file)} 秘境 {id} 第 {waveCount} 波 kind={kind} 无效。");
                var enemyCount = 0;
                foreach (var enemyId in StringArray(wave, "enemyIds"))
                {
                    enemyCount++;
                    Require(monsters.Contains(enemyId),
                        $"{Rel(directory, file)} 秘境 {id} 第 {waveCount} 波引用了不存在的怪物 {enemyId}。");
                }
                Require(enemyCount is >= 1 and <= 9,
                    $"{Rel(directory, file)} 秘境 {id} 第 {waveCount} 波敌怪数量 {enemyCount} 必须在 1..9 之间。");
            }
            Require(waveCount >= 1, $"{Rel(directory, file)} 秘境 {id} 至少需要 1 个波次。");
            foreach (var loot in Elements(Property(dungeon, "clearLootTable")))
            {
                var itemId = Text(loot, "itemId");
                Require(items.Contains(itemId) || equipments.Contains(itemId),
                    $"{Rel(directory, file)} 秘境 {id} 通关掉落引用了不存在的物品或装备 {itemId}。");
                var kind = Text(loot, "kind");
                Require(kind is "guaranteed" or "rare",
                    $"{Rel(directory, file)} 秘境 {id} 通关掉落 {itemId} 的 kind={kind} 必须是 guaranteed 或 rare。");
                var chance = Number(loot, "dropChance", 0);
                Require(chance > 0 && chance <= 1,
                    $"{Rel(directory, file)} 秘境 {id} 通关掉落 {itemId} 的 dropChance={chance} 超出 (0,1]。");
                var minQty = Number(loot, "minQuantity", 0);
                var maxQty = Number(loot, "maxQuantity", 0);
                Require(minQty > 0 && maxQty >= minQty,
                    $"{Rel(directory, file)} 秘境 {id} 通关掉落 {itemId} 的数量区间无效。");
                var minDiff = Number(loot, "minDifficulty", 0);
                Require(minDiff is >= 0 and <= 10 && minDiff == Math.Floor(minDiff),
                    $"{Rel(directory, file)} 追忆副本 {id} 通关掉落 {itemId} 的 minDifficulty={minDiff} 超出 [0,10]。");
            }
        }
    }

    // 秘籍覆盖面守恒律与通用回收价公式校验（总纲 §5.2）；monsterOnly 怪物专属技能豁免。
    foreach (var abilityId in abilities)
    {
        if (!abilityId.StartsWith("ability.", StringComparison.Ordinal)) continue;
        if (monsterOnlyAbilities.Contains(abilityId)) continue;
        var slug = abilityId["ability.".Length..];
        Require(manualTomes.TryGetValue(slug, out var tome), $"技能 {abilityId} 缺少配套完整秘籍 item.tome.{slug}。");
        Require(manualFragments.TryGetValue(slug, out var frag), $"技能 {abilityId} 缺少配套功法残卷 item.fragment.{slug}。");
        Require(tome.Level == frag.Level && tome.Tier == frag.Tier,
            $"功法 {slug} 的秘籍 (Lv.{tome.Level}, T{tome.Tier}) 与残卷 (Lv.{frag.Level}, T{frag.Tier}) 等级或品阶不一致。");
        var expectedFragPrice = ComputeManualFragmentPrice(frag.Level, frag.Tier);
        var expectedTomePrice = expectedFragPrice * 20.0;
        Require(frag.SellPrice == expectedFragPrice,
            $"{frag.File} 残卷 item.fragment.{slug} (Lv.{frag.Level}, T{frag.Tier}) sellPrice={frag.SellPrice} 与通用公式 {expectedFragPrice} 不一致。");
        Require(tome.SellPrice == expectedTomePrice,
            $"{tome.File} 秘籍 item.tome.{slug} (Lv.{tome.Level}, T{tome.Tier}) sellPrice={tome.SellPrice} 与通用公式 {expectedTomePrice} 不一致。");
    }

    ValidateMarketSettings(directory);
    ValidateDuelSettings(directory);
    ValidateExpectedAttributes(directory);
}

static double ComputeManualFragmentPrice(int level, int tier)
{
    var clampedLevel = Math.Clamp(level, 1, 1000);
    var clampedTier = Math.Clamp(tier, 1, 30);
    var pow = 1m;
    for (var i = 0; i < clampedTier - 1; i++) pow *= 1.5m;
    var raw = (100m + 5m * (clampedLevel - 1)) * pow;
    var step = raw < 100m ? 5m : raw < 1000m ? 10m : raw < 10000m ? 50m : 100m;
    return (double)(decimal.Round(raw / step, 0, MidpointRounding.AwayFromZero) * step);
}

static void ValidateMarketSettings(string directory)
{
    var marketPath = Path.Combine(directory, "market.json");
    if (!File.Exists(marketPath)) return;
    var rel = Rel(directory, marketPath);
    using var doc = JsonDocument.Parse(File.ReadAllBytes(marketPath));
    var root = doc.RootElement;
    Require(root.ValueKind == JsonValueKind.Object, $"{rel} 根节点必须为 JSON 对象。");
    var allowedRootKeys = new HashSet<string>(StringComparer.Ordinal) { "id", "referencePrice", "bailout" };
    foreach (var key in ObjectKeys(root))
        Require(allowedRootKeys.Contains(key), $"{rel} 存在未知顶层键：{key}。");
    Require(Text(root, "id") == "market.settings", $"{rel} 顶层 id 必须为 market.settings。");

    var refBlock = Property(root, "referencePrice");
    if (refBlock.ValueKind != JsonValueKind.Undefined)
    {
        Require(refBlock.ValueKind == JsonValueKind.Object, $"{rel} referencePrice 必须为对象。");
        var allowedRefKeys = new HashSet<string>(StringComparer.Ordinal) { "tradeBaseWeight", "globalMultiplier", "maxSingleTradeWeight", "targetCapacities" };
        foreach (var key in ObjectKeys(refBlock))
            Require(allowedRefKeys.Contains(key), $"{rel} referencePrice.{key} 不在授权键白名单内。");
        Require(Number(refBlock, "tradeBaseWeight", 15) >= 0, $"{rel} referencePrice.tradeBaseWeight 必须 >= 0。");
        Require(Number(refBlock, "globalMultiplier", 1) > 0, $"{rel} referencePrice.globalMultiplier 必须 > 0。");
        var maxW = Number(refBlock, "maxSingleTradeWeight", 0.5);
        Require(maxW > 0 && maxW <= 1.0, $"{rel} referencePrice.maxSingleTradeWeight 必须在 (0, 1] 内。");
        var caps = Property(refBlock, "targetCapacities");
        if (caps.ValueKind != JsonValueKind.Undefined)
        {
            Require(caps.ValueKind == JsonValueKind.Object, $"{rel} referencePrice.targetCapacities 必须为对象。");
            var allowedCapKeys = new HashSet<string>(StringComparer.Ordinal) { "enhancedEquipment", "equipment", "consumable", "manual", "material", "default" };
            foreach (var key in ObjectKeys(caps))
            {
                Require(allowedCapKeys.Contains(key), $"{rel} targetCapacities.{key} 不在授权键白名单内。");
                Require(Number(caps, key, 0) > 0, $"{rel} targetCapacities.{key} 必须 > 0。");
            }
        }
    }

    var bailout = Property(root, "bailout");
    if (bailout.ValueKind != JsonValueKind.Undefined)
    {
        Require(bailout.ValueKind == JsonValueKind.Object, $"{rel} bailout 必须为对象。");
        var boolKeys = new HashSet<string>(StringComparer.Ordinal) { "enabled" };
        var intKeys = new HashSet<string>(StringComparer.Ordinal)
        {
            "minMajorRealmGap", "mainstreamRankIndex", "minPlayerLevel",
            "buyWaitMinutesMin", "buyWaitMinutesMax", "sellWaitMinutesMin", "sellWaitMinutesMax",
            "relistFastWaitSeconds", "offerTtlHours", "settleDelaySeconds",
            "coldnessWindowHours", "coldnessMaxTradesEquipment", "coldnessMaxTradesOther",
            "playerDailyBuyEquipmentLimit", "scanIntervalSeconds"
        };
        var numKeys = new HashSet<string>(StringComparer.Ordinal)
        {
            "maxBuyPriceRatio", "maxCraftBuyPriceRatio", "maxCraftRawCostMultiplier",
            "minSellPriceRatio", "minCraftRawCostMultiplier",
            "referencePriceBuyDiscount", "referencePriceSellPremium", "priceJitterRatio",
            "maxFillQtyEquipment", "maxFillQtyMaterial", "maxFillQtyConsumable",
            "maxFillNotionalPerOrder", "playerDailySellNotionalLimit", "playerDailyBuyNotionalLimit",
            "globalDailyNetOutflowLimit", "virtualPoolMaxPerItem"
        };
        foreach (var prop in bailout.EnumerateObject())
        {
            if (boolKeys.Contains(prop.Name))
                Require(prop.Value.ValueKind is JsonValueKind.True or JsonValueKind.False, $"{rel} bailout.{prop.Name} 必须为布尔值。");
            else if (intKeys.Contains(prop.Name))
                Require(prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt32(out _), $"{rel} bailout.{prop.Name} 必须为整数。");
            else if (numKeys.Contains(prop.Name))
                Require(prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetDouble(out var d) && double.IsFinite(d), $"{rel} bailout.{prop.Name} 必须为有限数值。");
            else
                Require(false, $"{rel} bailout.{prop.Name} 不在授权键白名单内。");
        }
        var gap = (int)Number(bailout, "minMajorRealmGap", 2);
        Require(gap is >= 1 and <= 10, $"{rel} bailout.minMajorRealmGap 必须在 1..10 内。");
        var buyMin = (int)Number(bailout, "buyWaitMinutesMin", 30);
        var buyMax = (int)Number(bailout, "buyWaitMinutesMax", 60);
        var sellMin = (int)Number(bailout, "sellWaitMinutesMin", 60);
        var sellMax = (int)Number(bailout, "sellWaitMinutesMax", 150);
        Require(buyMin >= 0 && buyMax >= buyMin && sellMin >= 0 && sellMax >= sellMin, $"{rel} bailout 等待分钟区间无效。");
        var maxBuyRatio = Number(bailout, "maxBuyPriceRatio", 1.45);
        var minSellRatio = Number(bailout, "minSellPriceRatio", 2.00);
        Require(maxBuyRatio > 1.0 && maxBuyRatio < 2.8 && minSellRatio > maxBuyRatio, $"{rel} bailout 买卖剪刀差参数无效。");
        var settleSec = (int)Number(bailout, "settleDelaySeconds", 5);
        Require(settleSec is >= 1 and <= 60, $"{rel} bailout.settleDelaySeconds 必须在 1..60 内。");
        Require((int)Number(bailout, "scanIntervalSeconds", 60) >= 5, $"{rel} bailout.scanIntervalSeconds 必须 >= 5。");
    }
}

static void ValidateDuelSettings(string directory)
{
    var duelPath = Path.Combine(directory, "duel.json");
    if (!File.Exists(duelPath)) return;
    var rel = Rel(directory, duelPath);
    using var doc = JsonDocument.Parse(File.ReadAllBytes(duelPath));
    var root = doc.RootElement;
    Require(root.ValueKind == JsonValueKind.Object, $"{rel} 根节点必须为 JSON 对象。");
    var allowedKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "id",
        "encounterChancePerBattle",
        "powerBandRatio",
        "defeatCooldownSeconds",
        "stagedSettleSeconds",
        "stagedBucketSeconds",
        "dropChanceBonusPercent",
        "maxDuelSeconds",
        "maxBattleReports"
    };
    var numKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "encounterChancePerBattle",
        "powerBandRatio",
        "defeatCooldownSeconds",
        "stagedSettleSeconds",
        "stagedBucketSeconds",
        "dropChanceBonusPercent",
        "maxDuelSeconds"
    };
    foreach (var prop in root.EnumerateObject())
    {
        Require(allowedKeys.Contains(prop.Name), $"{rel} 存在未知顶层键：{prop.Name}。");
        if (prop.Name == "id")
        {
            Require(prop.Value.ValueKind == JsonValueKind.String && prop.Value.GetString() == "duel.settings",
                $"{rel} 顶层 id 必须为 duel.settings。");
        }
        else if (prop.Name == "maxBattleReports")
        {
            Require(prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetInt32(out var reports) && reports is >= 1 and <= 100,
                $"{rel} maxBattleReports 必须为 1..100 的整数。");
        }
        else if (numKeys.Contains(prop.Name))
        {
            Require(prop.Value.ValueKind == JsonValueKind.Number && prop.Value.TryGetDouble(out var d) && double.IsFinite(d),
                $"{rel} {prop.Name} 必须为有限数值。");
        }
    }
    Require(Text(root, "id") == "duel.settings", $"{rel} 顶层 id 必须为 duel.settings。");
    var chance = Number(root, "encounterChancePerBattle", 0.005);
    Require(double.IsFinite(chance) && chance is >= 0 and <= 1, $"{rel} encounterChancePerBattle 必须在 [0, 1] 内。");
    var band = Number(root, "powerBandRatio", 0.3);
    Require(double.IsFinite(band) && band is >= 0 and <= 10, $"{rel} powerBandRatio 必须在 [0, 10] 内。");
    Require(Number(root, "defeatCooldownSeconds", 3600) >= 0, $"{rel} defeatCooldownSeconds 必须 >= 0。");
    Require(Number(root, "stagedSettleSeconds", 1200) >= 0, $"{rel} stagedSettleSeconds 必须 >= 0。");
    Require(Number(root, "stagedBucketSeconds", 300) > 0, $"{rel} stagedBucketSeconds 必须 > 0。");
    Require(Number(root, "dropChanceBonusPercent", 20) >= 0, $"{rel} dropChanceBonusPercent 必须 >= 0。");
    Require(Number(root, "maxDuelSeconds", 300) > 0, $"{rel} maxDuelSeconds 必须 > 0。");
    var maxReports = (int)Number(root, "maxBattleReports", 10);
    Require(maxReports is >= 1 and <= 100, $"{rel} maxBattleReports 必须在 1..100 内。");
}

static void ValidateExpectedAttributes(string directory)
{
    var expectedPath = Path.Combine(directory, "expected-attributes.json");
    if (!File.Exists(expectedPath)) return;
    var rel = Rel(directory, expectedPath);
    using var doc = JsonDocument.Parse(File.ReadAllBytes(expectedPath));
    var root = doc.RootElement;
    Require(root.ValueKind == JsonValueKind.Object, $"{rel} 根节点必须为 JSON 对象。");

    var anchorsProp = Property(root, "baseAttributeAnchors");
    Require(anchorsProp.ValueKind == JsonValueKind.Array, $"{rel} baseAttributeAnchors 必须为数组。");
    var anchorCount = 0;
    var prevAnchorLevel = 0;
    foreach (var anchor in anchorsProp.EnumerateArray())
    {
        Require(anchor.ValueKind == JsonValueKind.Object, $"{rel} baseAttributeAnchors 元素必须为对象。");
        var levelProp = Property(anchor, "level");
        var anchorLevel = 0;
        Require(levelProp.ValueKind == JsonValueKind.Number
                && levelProp.TryGetInt32(out anchorLevel)
                && anchorLevel > prevAnchorLevel,
            $"{rel} baseAttributeAnchors 的 level 必须为严格递增的正整数。");
        prevAnchorLevel = anchorLevel;
        anchorCount++;
    }
    Require(anchorCount > 0, $"{rel} baseAttributeAnchors 不能为空。");

    var model = Property(root, "baselineModel");
    Require(model.ValueKind == JsonValueKind.Object, $"{rel} baselineModel 必须为对象。");
    var equipment = Property(model, "equipment");
    if (equipment.ValueKind != JsonValueKind.Undefined)
    {
        Require(equipment.ValueKind == JsonValueKind.Object, $"{rel} baselineModel.equipment 必须为对象。");
        var modeProp = Property(equipment, "mode");
        if (modeProp.ValueKind != JsonValueKind.Undefined)
        {
            Require(modeProp.ValueKind == JsonValueKind.String
                    && modeProp.GetString() is "twoStage" or "classicPct",
                $"{rel} baselineModel.equipment.mode 必须为 twoStage 或 classicPct。");
        }
    }

    var tiers = Property(model, "tiers");
    Require(tiers.ValueKind == JsonValueKind.Array, $"{rel} baselineModel.tiers 必须为数组。");
    var tierCount = 0;
    var prevTierLevel = 0d;
    foreach (var tier in tiers.EnumerateArray())
    {
        Require(tier.ValueKind == JsonValueKind.Object, $"{rel} baselineModel.tiers 元素必须为对象。");
        var tierLevelProp = Property(tier, "level");
        var tierLevel = 0d;
        Require(tierLevelProp.ValueKind == JsonValueKind.Number
                && tierLevelProp.TryGetDouble(out tierLevel)
                && double.IsFinite(tierLevel)
                && tierLevel > prevTierLevel,
            $"{rel} baselineModel.tiers 的 level 必须为严格递增的正数。");
        prevTierLevel = tierLevel;
        tierCount++;
    }
    Require(tierCount > 0, $"{rel} baselineModel.tiers 不能为空。");

    var realmModules = Property(model, "realmModules");
    if (realmModules.ValueKind != JsonValueKind.Undefined)
    {
        Require(realmModules.ValueKind == JsonValueKind.Array, $"{rel} baselineModel.realmModules 必须为数组。");
        var allowedChannels = new HashSet<string>(StringComparer.Ordinal)
        {
            "independentMult", "outerRatioAdd", "baseFlatAdd", "rootBoostPct", "buffRatioAdd", "specialPoints"
        };
        var allowedCurves = new HashSet<string>(StringComparer.Ordinal)
        {
            "linear", "quadratic", "sqrt", "step"
        };
        foreach (var mod in realmModules.EnumerateArray())
        {
            Require(mod.ValueKind == JsonValueKind.Object, $"{rel} baselineModel.realmModules 元素必须为对象。");
            var modId = Text(mod, "id");
            var channelProp = Property(mod, "channel");
            if (channelProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(channelProp.ValueKind == JsonValueKind.String
                        && allowedChannels.Contains(channelProp.GetString() ?? string.Empty),
                    $"{rel} baselineModel.realmModules[{modId}] 的 channel 不在合法集合内。");
            }
            var curveProp = Property(mod, "curve");
            if (curveProp.ValueKind != JsonValueKind.Undefined)
            {
                Require(curveProp.ValueKind == JsonValueKind.String
                        && allowedCurves.Contains(curveProp.GetString() ?? string.Empty),
                    $"{rel} baselineModel.realmModules[{modId}] 的 curve 不在合法集合内。");
            }
        }
    }
}

static HashSet<string> CollectIds(string directory, string subfolder)
{
    var ids = new HashSet<string>(StringComparer.Ordinal);
    foreach (var file in JsonFiles(directory, subfolder))
    {
        using var doc = JsonDocument.Parse(File.ReadAllBytes(file));
        // 只收集顶层定义条目的 id；嵌套 id 是引用键。
        foreach (var element in Elements(doc.RootElement))
        {
            if (element.ValueKind == JsonValueKind.Object
                && element.TryGetProperty("id", out var idElement)
                && idElement.ValueKind == JsonValueKind.String)
            {
                var id = idElement.GetString();
                if (!string.IsNullOrWhiteSpace(id)) ids.Add(id);
            }
        }
    }
    return ids;
}

static IEnumerable<string> JsonFiles(string directory, string subfolder)
{
    var path = Path.Combine(directory, subfolder);
    return Directory.Exists(path)
        ? CatalogJsonFiles(path).OrderBy(f => f, StringComparer.Ordinal)
        : [];
}

static string Rel(string directory, string file) => Path.GetRelativePath(directory, file).Replace(Path.DirectorySeparatorChar, '/');
static IEnumerable<JsonElement> Elements(JsonElement element) => element.ValueKind == JsonValueKind.Array ? element.EnumerateArray() : [];
static JsonElement Property(JsonElement element, string name) => element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var child) ? child : default;
static string Text(JsonElement element, string name) => element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var child) && child.ValueKind == JsonValueKind.String ? child.GetString() ?? string.Empty : string.Empty;
static double Number(JsonElement element, string name, double fallback) => element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var child) && child.TryGetDouble(out var value) ? value : fallback;
static IEnumerable<string> StringArray(JsonElement element, string name)
{
    if (element.ValueKind != JsonValueKind.Object || !element.TryGetProperty(name, out var child) || child.ValueKind != JsonValueKind.Array) yield break;
    foreach (var item in child.EnumerateArray())
        if (item.ValueKind == JsonValueKind.String && item.GetString() is { Length: > 0 } text) yield return text;
}

static IEnumerable<string> ObjectKeys(JsonElement element)
{
    if (element.ValueKind != JsonValueKind.Object) yield break;
    foreach (var property in element.EnumerateObject()) yield return property.Name;
}

/// <summary>百分比点数属性授权词汇表（总纲第七篇 §7.7.5）：装备 flatStats 点数键与怪物 modifiers 共用。</summary>
static HashSet<string> PercentPointKeys() => new(StringComparer.Ordinal)
{
    "physicalDamageBonusPoints", "spellDamageBonusPoints",
    "metalDamageBonusPoints", "woodDamageBonusPoints", "waterDamageBonusPoints",
    "fireDamageBonusPoints", "earthDamageBonusPoints",
    "totalDamageBonusPoints", "basicAttackBonusPoints", "skillBonusPoints",
    "talismanDamageBonusPoints", "formationDamageBonusPoints",
    "physicalDamageReductionPoints", "spellDamageReductionPoints",
    "metalDamageReductionPoints", "woodDamageReductionPoints", "waterDamageReductionPoints",
    "fireDamageReductionPoints", "earthDamageReductionPoints",
    "damageAbsorptionPoints",
    "attackSpeedPoints", "actionSpeedPoints", "cooldownReductionPoints", "threatBonusPoints",
    "criticalDamageBonusPoints",
    "hpDrainPoints", "mpDrainPoints", "damageReflectPoints", "healingBonusPoints", "threatOnTakenPoints",
    "dropBonusPoints", "cultivationExpBonusPoints", "combatExpBonusPoints"
};

/// <summary>怪物 modifiers 授权词汇表：在百分比点数基础上追加 6 个固定伤害与固定减伤平面通道（对齐 GameDataCatalog）。</summary>
static HashSet<string> MonsterModifierKeys()
{
    var keys = new HashSet<string>(PercentPointKeys(), StringComparer.Ordinal);
    keys.Add("fixedDamageBonus");
    keys.Add("fixedDamageReduction");
    keys.Add("fixedPhysicalDamageBonus");
    keys.Add("fixedPhysicalDamageReduction");
    keys.Add("fixedSpellDamageBonus");
    keys.Add("fixedSpellDamageReduction");
    return keys;
}

/// <summary>技能战内 Buff 授权键：读条/免伤/增伤/威胁点数与回复、时长、叠层上限与层数派生通道。</summary>
static HashSet<string> AbilityBuffKeys() => new(StringComparer.Ordinal)
{
    "buffId", "name", "durationSeconds", "hpRegen", "mpRegen",
    "attackSpeedPoints", "damageAbsorptionPoints", "damageBonusPoints", "threatPoints", "maxStacks",
    "hpRegenPostRatio", "mpRegenPostRatio", "threatPerSecondMaxHpPoints", "resetOnWave",
    "stackPolicy", "spellAttackStackPercent", "baseStacks", "noLevelGrowth", "skipIfHasYixing",
    "attackPower", "accuracy", "critical", "resistancePoints", "hpRegenPerSecond",
    "missingHitpointsPerStack", "resistancePerStack", "resistanceStackRatio",
    "evasion", "evasionPostRatio", "parryPostRatio", "decayStacksPerSecond",
    "actionSpeedPoints", "criticalDamagePoints", "healingBonusPoints", "fireSpellDamagePerSecond",
    "attackPowerPostRatio", "criticalPostRatio", "defensePostRatio", "magicResistancePostRatio",
    "basicAttackBonusPoints", "breakPower", "damageReflectPoints", "talismanFormationDamageReductionPoints", "skillBonusPoints", "spellAttackPower",
    "convertedAttackPower", "spellAttackPostRatio",
    "yehuoBurnPerSecond", "healingReceivedReductionPoints", "damageTakenBonusPoints",
    "freezeUnitClock", "maxHpDecayPerSecondRatio", "maxMpDrainPerSecondRatio", "basicAttackDamageTakenBonusPoints",
    "nextHitDamageBlockRatio", "nextHitDamageBlockMaxHpRatio", "delayedFlatHealOnExpire"
};

/// <summary>消耗品战外 Buff 授权键（含 statRatios 通用比率字典与回复后段乘区）。</summary>
static HashSet<string> ConsumableBuffKeys() => new(StringComparer.Ordinal)
{
    "buffId", "name", "durationSeconds", "hpRegen", "mpRegen",
    "attackSpeedPoints", "damageAbsorptionPoints", "damageBonusPoints", "threatPoints", "statRatios",
    "hpRegenPostRatio", "mpRegenPostRatio", "evasion", "evasionPostRatio", "parryPostRatio", "decayStacksPerSecond",
    "actionSpeedPoints", "criticalDamagePoints", "healingBonusPoints", "fireSpellDamagePerSecond", "teamWide",
    "attackPowerPostRatio", "criticalPostRatio", "defensePostRatio", "magicResistancePostRatio",
    "basicAttackBonusPoints", "breakPower", "damageReflectPoints", "talismanFormationDamageReductionPoints", "skillBonusPoints", "spellAttackPower",
    "nextHitDamageBlockRatio", "nextHitDamageBlockMaxHpRatio", "delayedFlatHealOnExpire",
    "resetOnWave", "clockScope"
};

/// <summary>消耗品顶层授权键（durable 阵盘与 strike 雷击符规格）。</summary>
static HashSet<string> ConsumableKeys() => new(StringComparer.Ordinal)
{
    "usableInActionTypes", "durationSeconds", "isContinuous", "durable",
    "cultivationMultiplier", "gatheringMultiplier", "alchemyMultiplier",
    "cooldownSeconds", "manaCostRatio", "currentManaCostRatio", "hitpointRestore", "hitpointRestoreRegenRatio", "manapointRestore", "shieldMaxHpRatio",
    "cleanseDebuffCount", "cleanseAllDebuffs", "buffs", "triggers", "strike",
    "techniqueSpeedRatio", "enhancementSuccessBonus", "stackableSlotCount", "uniqueEffectType"
};

/// <summary>符箓打击规格授权键。</summary>
static HashSet<string> StrikeKeys() => new(StringComparer.Ordinal)
{
    "manaCostRatio", "manaDamageRatio", "hitpointDamageRatio", "hitpointCostRatio",
    "spellAttackRatio", "physicalAttackRatio", "flatDamage",
    "damageKind", "targetType", "element", "ranhunBaseStacks", "ranhunSpellAttackRatio", "onHitBuff"
};

/// <summary>行动类型词汇表：与 GameDataCatalog.ParseKind 同口径。</summary>
static HashSet<string> ActionKindVocabulary() => new(StringComparer.Ordinal)
{
    "cultivation", "exploration", "alchemy", "combat", "travel", "enhancement"
};

/// <summary>行动执行类型词汇表：与 GameDataCatalog.ParseExecutionKind 同口径。</summary>
static HashSet<string> ActionExecutionKindVocabulary() => new(StringComparer.Ordinal)
{
    "timed", "combatEncounter", "travel", "dungeon", "tribulation"
};

/// <summary>物品栏域词汇表：与 AutoUseBar 栏域常量同口径（历练涵盖修炼/历练两大类行动）。</summary>
static HashSet<string> AutoUseBarVocabulary() => new(StringComparer.Ordinal)
{
    "exploration", "alchemy", "forging", "talisman", "formation", "enhancement", "combat"
};

/// <summary>制造技艺词汇表：Alchemy 大类行动的栏域归属词表。</summary>
static HashSet<string> ManufacturingTechniqueVocabulary() => new(StringComparer.Ordinal)
{
    "alchemy", "forging", "talisman", "formation"
};

/// <summary>七技艺词汇表：与 TechniqueCatalog 固定标识同口径。</summary>
static HashSet<string> TechniqueVocabulary() => new(StringComparer.Ordinal)
{
    "alchemy", "forging", "talisman", "enhancement", "formation", "gathering", "mining"
};

/// <summary>五行元素词汇表（none 为无元素）。</summary>
static HashSet<string> CombatElementVocabulary() => new(StringComparer.Ordinal)
{
    "none", "metal", "wood", "water", "fire", "earth"
};
static void Require(bool condition, string message)
{
    if (!condition) throw new DataValidationException(message);
}

static IEnumerable<JsonElement> EnumerateObjects(JsonElement element)
{
    if (element.ValueKind == JsonValueKind.Object)
    {
        yield return element;
        foreach (var property in element.EnumerateObject())
        {
            foreach (var child in EnumerateObjects(property.Value)) yield return child;
        }
    }
    else if (element.ValueKind == JsonValueKind.Array)
    {
        foreach (var child in element.EnumerateArray())
        {
            foreach (var nested in EnumerateObjects(child)) yield return nested;
        }
    }
}

/// <summary>游戏数据校验结果 DTO</summary>
/// <param name="ContractVersion">结果契约版本</param>
/// <param name="Directory">被校验目录名称</param>
/// <param name="Files">扫描到的 JSON 文件数量</param>
/// <param name="ObjectCount">顶层 JSON 对象数量</param>
/// <param name="ArrayCount">顶层 JSON 数组数量</param>
/// <param name="IdCount">全局唯一 id 数量</param>
/// <param name="Fingerprint">目录内容 SHA256 前 16 位指纹</param>
/// <param name="Strict">是否启用严格模式</param>
/// <param name="ValidatedAt">校验完成时间</param>
file sealed record ValidationResult(
    string ContractVersion,
    string Directory,
    int Files,
    long ObjectCount,
    long ArrayCount,
    long IdCount,
    string Fingerprint,
    bool Strict,
    DateTimeOffset ValidatedAt);

/// <summary>游戏数据校验失败异常</summary>
/// <param name="message">异常消息</param>
file sealed class DataValidationException(string message) : Exception(message);
