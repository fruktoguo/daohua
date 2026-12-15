using System.Text.Json;
using Domain.Combat;
using Domain.GameData;

namespace Domain.World;

/// <summary>
/// 建筑效果集合：建筑配表中的「每级基准效果」，以及节点上全部已建成建筑按等级线性叠加后的汇总。
/// 产出/收益类为比率（0.05 = +5%），速度类为加速比率（除以 1+ratio 缩短行动耗时），
/// 战斗类为每 5 秒气血回复固定值、减伤比率与怪物削弱比率（×(1−ratio) 折减怪物气血上限与双攻双防）。
/// </summary>
public sealed record BuildingEffectSet(
    double ExplorationSpeedRatio = 0,
    double ExplorationOutputRatio = 0,
    double AlchemySpeedRatio = 0,
    double AlchemyOutputRatio = 0,
    double CultivationOutputRatio = 0,
    double CombatHitpointRegen = 0,
    double CombatDamageReductionRatio = 0,
    double MonsterWeakenRatio = 0,
    double GatheringSpeedRatio = 0,
    double MiningSpeedRatio = 0,
    double ForgingSpeedRatio = 0,
    double TalismanSpeedRatio = 0,
    double FormationSpeedRatio = 0,
    double EnhancementSpeedRatio = 0,
    double CombatManapointRegen = 0)
{
    /// <summary>全零效果单例。</summary>
    public static readonly BuildingEffectSet Empty = new();

    /// <summary>逐项按倍率缩放（支持拥挤效率与等级缩放）。</summary>
    public BuildingEffectSet Scale(double factor) => new(
        ExplorationSpeedRatio * factor,
        ExplorationOutputRatio * factor,
        AlchemySpeedRatio * factor,
        AlchemyOutputRatio * factor,
        CultivationOutputRatio * factor,
        CombatHitpointRegen * factor,
        CombatDamageReductionRatio * factor,
        MonsterWeakenRatio * factor,
        GatheringSpeedRatio * factor,
        MiningSpeedRatio * factor,
        ForgingSpeedRatio * factor,
        TalismanSpeedRatio * factor,
        FormationSpeedRatio * factor,
        EnhancementSpeedRatio * factor,
        CombatManapointRegen * factor);

    /// <summary>逐项相加（多建筑汇总）。</summary>
    public BuildingEffectSet Add(BuildingEffectSet other) => new(
        ExplorationSpeedRatio + other.ExplorationSpeedRatio,
        ExplorationOutputRatio + other.ExplorationOutputRatio,
        AlchemySpeedRatio + other.AlchemySpeedRatio,
        AlchemyOutputRatio + other.AlchemyOutputRatio,
        CultivationOutputRatio + other.CultivationOutputRatio,
        CombatHitpointRegen + other.CombatHitpointRegen,
        CombatDamageReductionRatio + other.CombatDamageReductionRatio,
        MonsterWeakenRatio + other.MonsterWeakenRatio,
        GatheringSpeedRatio + other.GatheringSpeedRatio,
        MiningSpeedRatio + other.MiningSpeedRatio,
        ForgingSpeedRatio + other.ForgingSpeedRatio,
        TalismanSpeedRatio + other.TalismanSpeedRatio,
        FormationSpeedRatio + other.FormationSpeedRatio,
        EnhancementSpeedRatio + other.EnhancementSpeedRatio,
        CombatManapointRegen + other.CombatManapointRegen);

    /// <summary>逐项取较大值（同类建筑在宗门与洞府之间不互叠，仅取生效值更高者）。</summary>
    public BuildingEffectSet Max(BuildingEffectSet other) => new(
        Math.Max(ExplorationSpeedRatio, other.ExplorationSpeedRatio),
        Math.Max(ExplorationOutputRatio, other.ExplorationOutputRatio),
        Math.Max(AlchemySpeedRatio, other.AlchemySpeedRatio),
        Math.Max(AlchemyOutputRatio, other.AlchemyOutputRatio),
        Math.Max(CultivationOutputRatio, other.CultivationOutputRatio),
        Math.Max(CombatHitpointRegen, other.CombatHitpointRegen),
        Math.Max(CombatDamageReductionRatio, other.CombatDamageReductionRatio),
        Math.Max(MonsterWeakenRatio, other.MonsterWeakenRatio),
        Math.Max(GatheringSpeedRatio, other.GatheringSpeedRatio),
        Math.Max(MiningSpeedRatio, other.MiningSpeedRatio),
        Math.Max(ForgingSpeedRatio, other.ForgingSpeedRatio),
        Math.Max(TalismanSpeedRatio, other.TalismanSpeedRatio),
        Math.Max(FormationSpeedRatio, other.FormationSpeedRatio),
        Math.Max(EnhancementSpeedRatio, other.EnhancementSpeedRatio),
        Math.Max(CombatManapointRegen, other.CombatManapointRegen));

    /// <summary>行动类别与技艺对应的建造加速比率；显式指定技艺时严格隔离分支不穿透回退；未覆盖类别返回 0。</summary>
    public double SpeedRatioFor(ActionKind kind, string? technique = null)
    {
        if (!string.IsNullOrWhiteSpace(technique))
        {
            return technique switch
            {
                "gathering" => GatheringSpeedRatio > 0 ? GatheringSpeedRatio : ExplorationSpeedRatio,
                "mining" => MiningSpeedRatio,
                "alchemy" => AlchemySpeedRatio,
                "forging" => ForgingSpeedRatio,
                "talisman" => TalismanSpeedRatio,
                "formation" => FormationSpeedRatio,
                "enhancement" => EnhancementSpeedRatio,
                _ => 0
            };
        }

        return kind switch
        {
            ActionKind.Exploration => GatheringSpeedRatio > 0 ? GatheringSpeedRatio : ExplorationSpeedRatio,
            ActionKind.Alchemy => AlchemySpeedRatio,
            ActionKind.Enhancement => EnhancementSpeedRatio,
            _ => 0
        };
    }

    /// <summary>行动类别对应的收益增幅比率；未覆盖类别返回 0。</summary>
    public double OutputRatioFor(ActionKind kind) => kind switch
    {
        ActionKind.Exploration => ExplorationOutputRatio,
        ActionKind.Alchemy => AlchemyOutputRatio,
        ActionKind.Cultivation => CultivationOutputRatio,
        _ => 0
    };
}

/// <summary>建筑单份材料需求（itemId + 基础数量；第 N 级需求 = 基础数量 × 1.1^(N-1)）。</summary>
public sealed record BuildingMaterial(string ItemId, double Quantity);

/// <summary>
/// 单座节点建筑的拥挤使用快照：随节点建筑投影一并发入玩家分段并持久化，供建筑 tab 展示。
/// ActiveUsers 为该建筑服务类别下的正在使用人数（玩家 Running 行动类别命中建筑服务类别），
/// Capacity 为当前有效等级承载上限，Efficiency 为拥挤衰减后有效系数（超载时 &lt; 1）。
/// </summary>
public sealed record NodeBuildingUsage(string BuildingId, double ActiveUsers, int Capacity, double Efficiency);

/// <summary>节点自带建筑种子项（地图 JSON prebuiltBuildings）：节点初始即以竣工 Level 存在的公共建筑。</summary>
public sealed record NodeBuildingSeed(string BuildingId, int Level);

/// <summary>
/// 某世界节点上一座公共建筑的持久化状态。
/// Level 为已建成等级（0 = 尚未建成）；TargetLevel 为进行中的工程目标等级（0 = 无工程）。
/// 建造中建筑的卡片已存在于节点，但效果按 Level 结算——首建期间 Level=0 不生效，
/// 升级期间维持旧等级，工程完工瞬间跳变。
/// </summary>
public sealed record NodeBuildingState(
    string BuildingId,
    int Level,
    int TargetLevel,
    double StartedAtUnixSeconds,
    IReadOnlyDictionary<string, double> ContributedMaterials);

/// <summary>
/// 节点公共建筑的确定性规则：需求公式、双进度推算、惰性完工与效果汇总。
/// 所有推算只依赖持久化字段与当前时刻，无后台 tick，离线/在线结果一致。
/// </summary>
public static class NodeBuildingRules
{
    /// <summary>一级建造基础耗时（秒）。</summary>
    public const double BaseBuildSeconds = 600;
    /// <summary>每级建造耗时线性增长（目标等级 N 需 Base × (1 + 0.2×(N-1))，51 级 = 110 分钟）。</summary>
    public const double TimeGrowthPerLevel = 0.2;
    /// <summary>每级材料需求指数增长（目标等级 N 需基础 × 1.1^(N-1)）。</summary>
    public const double MaterialGrowthPerLevel = 0.1;

    /// <summary>建筑分组标识（配表 group 字段与节点可建模板共用）。</summary>
    public const string GroupProduction = "production";
    /// <summary>战斗类建筑分组。</summary>
    public const string GroupCombat = "combat";
    /// <summary>其他类建筑分组。</summary>
    public const string GroupOther = "other";
    /// <summary>全部建筑的可建模板标识。</summary>
    public const string TemplateAll = "all";

    /// <summary>一级建筑拥挤承载基数（人）。</summary>
    public const int CrowdBaseCapacity = 100;
    /// <summary>承载上限随等级线性成长（每级 +10% 基数：capacity = 100 + 10×(L-1)）。</summary>
    public const double CrowdCapacityGrowthPerLevel = 0.1;
    /// <summary>超载时每超出 1 人效果衰减 0.1%（即每 100 人 -10%）。</summary>
    public const double CrowdReductionPerExtraUser = 0.001;
    /// <summary>拥挤衰减幅度封顶 50%（超载 +500 人后效果恒为 50%，永不归零）。</summary>
    public const double CrowdMaxReduction = 0.5;

    /// <summary>宗门驻地节点（node.zongmen.*）通用建筑的材料需求倍率：首建与升级为大地图的 1/2。</summary>
    public const double ResidenceMaterialRatio = 0.5;
    /// <summary>个人洞府节点（node.dongfu.*）通用建筑的材料需求倍率：首建与升级为大地图的 1/4。</summary>
    public const double DongfuMaterialRatio = 0.25;
    /// <summary>宗门驻地与个人洞府通用建筑的效果倍率：单座生效效果均为大地图原有公式的 1/4（与大地图叠加，宗门与洞府同类取高）。</summary>
    public const double ResidenceEffectRatio = 0.25;
    /// <summary>宗门驻地节点建筑的拥挤承载除数：无损使用人数为公共节点公式的 1/20。</summary>
    public const double ResidenceCapacityDivisor = 20.0;

    /// <summary>解析指定节点建造/升级某建筑的材料折扣倍率（灵田与宗门大殿不打折；宗门 1/2；洞府 1/4；大地图 1）。</summary>
    public static double MaterialDiscountRatio(string? nodeId, string buildingId)
    {
        if (buildingId == ZongmenRules.HallBuildingId || buildingId == LingtianRules.BuildingId)
            return 1.0;
        if (ZongmenRules.TryResidenceId(nodeId, out _))
            return ResidenceMaterialRatio;
        if (DongfuRules.TryResidenceId(nodeId, out _))
            return DongfuMaterialRatio;
        return 1.0;
    }

    /// <summary>解析指定节点上单座通用建筑的效果缩放倍率（宗门与洞府为 1/4，大地图公共节点为 1）。</summary>
    public static double EffectScaleForNode(string? nodeId)
        => DongfuRules.IsResidenceNodeId(nodeId) ? ResidenceEffectRatio : 1.0;

    /// <summary>建筑有效等级的拥挤承载上限（人）；未建成（L≤0）按一级口径给出展示基数。宗门驻地 ÷20（保底 1），个人洞府单人独享返回 1。</summary>
    public static int CrowdCapacity(int level, string? nodeId = null)
    {
        if (DongfuRules.TryResidenceId(nodeId, out _))
            return 1;
        var capacity = CrowdBaseCapacity + (int)Math.Round(CrowdBaseCapacity * CrowdCapacityGrowthPerLevel * Math.Max(0, level - 1));
        return ZongmenRules.TryResidenceId(nodeId, out _)
            ? Math.Max(1, (int)Math.Round(capacity / ResidenceCapacityDivisor))
            : capacity;
    }

    /// <summary>拥挤效率系数：个人洞府恒为 1（无拥挤衰减）；其余节点人数不超承载为 1，超载线性衰减（每超 1 人 -0.1%，封顶 50%）。</summary>
    public static double CrowdEfficiency(int level, double activeUsers, string? nodeId = null)
    {
        if (DongfuRules.TryResidenceId(nodeId, out _)) return 1;
        var capacity = CrowdCapacity(level, nodeId);
        if (activeUsers <= capacity) return 1;
        return 1 - Math.Min(CrowdMaxReduction, (activeUsers - capacity) * CrowdReductionPerExtraUser);
    }

    /// <summary>
    /// 建筑修饰集服务的行动类别集合：按非零修饰项映射；空集表示该建筑不提供增益型服务。
    /// </summary>
    public static ActionKind[] ServedKinds(BuildingEffectSet modifiers)
    {
        var kinds = new List<ActionKind>(3);
        if (modifiers.ExplorationSpeedRatio != 0 || modifiers.ExplorationOutputRatio != 0
            || modifiers.GatheringSpeedRatio != 0 || modifiers.MiningSpeedRatio != 0)
            kinds.Add(ActionKind.Exploration);
        if (modifiers.AlchemySpeedRatio != 0 || modifiers.AlchemyOutputRatio != 0
            || modifiers.ForgingSpeedRatio != 0 || modifiers.TalismanSpeedRatio != 0
            || modifiers.FormationSpeedRatio != 0)
            kinds.Add(ActionKind.Alchemy);
        if (modifiers.CultivationOutputRatio != 0) kinds.Add(ActionKind.Cultivation);
        if (modifiers.EnhancementSpeedRatio != 0) kinds.Add(ActionKind.Enhancement);
        if (modifiers.CombatHitpointRegen != 0 || modifiers.CombatManapointRegen != 0
            || modifiers.CombatDamageReductionRatio != 0 || modifiers.MonsterWeakenRatio != 0)
            kinds.Add(ActionKind.Combat);
        return kinds.ToArray();
    }

    /// <summary>建筑在服务类别下的正在使用人数：各类别计数求和（行动队列串行，同一玩家不会重复计）。</summary>
    public static double ActiveUsers(BuildingEffectSet modifiers, IReadOnlyDictionary<ActionKind, double> countsByKind)
    {
        double users = 0;
        foreach (var kind in ServedKinds(modifiers)) users += countsByKind.GetValueOrDefault(kind);
        return users;
    }

    /// <summary>历史封顶参数保留（兼容既有只读引用，实际削弱已升级为双曲阻尼模型无硬上限）。</summary>
    public const double MaxMonsterWeakenRatio = 0.9;

    /// <summary>
    /// 按节点建筑削弱比率折减怪物面板：气血上限与双攻双防按双曲阻尼 1/(1+ratio) 衰减（灵力上限不受影响）。
    /// 波次入场、快照恢复、钉死入战、生态刷怪与组队会话的怪物模板生成点统一走此收口；
    /// 比率 ≤0 时原位透传不分配新对象；数学上渐近趋向于 0 但恒大于 0，无硬上限。
    /// </summary>
    public static CombatantStats WeakenMonsterStats(CombatantStats stats, double weakenRatio)
    {
        if (weakenRatio <= 0) return stats;
        var factor = 1.0 / (1.0 + Math.Max(0, weakenRatio));
        return stats with
        {
            MaxHitpoints = stats.MaxHitpoints * factor,
            AttackPower = stats.AttackPower * factor,
            SpellAttack = stats.SpellAttack * factor,
            Defense = stats.Defense * factor,
            MagicResistance = stats.MagicResistance * factor
        };
    }

    /// <summary>目标等级建造所需秒数；N≥1，线性 +20%/级。</summary>
    public static double RequiredBuildSeconds(int targetLevel)
        => BaseBuildSeconds * (1 + TimeGrowthPerLevel * Math.Max(0, targetLevel - 1));

    /// <summary>
    /// 目标等级所需材料清单：
    /// - 灵田（building.lingtian）：固定消耗 1000 × N² 蕴灵石（不打折、无上限）；
    /// - 其余建筑：基础数量 × 1.1^(N-start)，向下取整且保底 1；宗门通用建筑 ×0.5、洞府通用建筑 ×0.25、宗门大殿豁免折扣。
    /// </summary>
    public static IReadOnlyDictionary<string, double> RequiredMaterials(BuildingDefinition definition, int targetLevel, string? nodeId = null)
    {
        var result = new Dictionary<string, double>(StringComparer.Ordinal);
        if (definition.Id == LingtianRules.BuildingId)
        {
            result[LingtianRules.YunlingStoneItemId] = LingtianRules.RequiredYunlingStones(targetLevel);
            return result;
        }
        var scale = Math.Pow(1 + MaterialGrowthPerLevel, Math.Max(0, targetLevel - definition.MaterialGrowthStartLevel))
            * MaterialDiscountRatio(nodeId, definition.Id);
        if (definition.Materials is null) return result;
        foreach (var material in definition.Materials)
            result[material.ItemId] = Math.Max(1.0, Math.Floor(material.Quantity * scale));
        return result;
    }

    /// <summary>材料填充比例：逐项按需求封顶后求和 / 需求总量；无材料需求视为已满。</summary>
    public static double MaterialFraction(NodeBuildingState state, BuildingDefinition definition, string? nodeId = null)
    {
        if (state.TargetLevel <= 0) return 1;
        var required = RequiredMaterials(definition, state.TargetLevel, nodeId);
        if (required.Count == 0) return 1;
        double got = 0, need = 0;
        foreach (var (itemId, quantity) in required)
        {
            need += quantity;
            got += Math.Min(quantity, state.ContributedMaterials.GetValueOrDefault(itemId));
        }
        return need <= 0 ? 1 : Math.Clamp(got / need, 0, 1);
    }

    /// <summary>
    /// 当前工程在材料封顶约束下的有效已耗工时（秒）。
    /// 材料不足时工期不积蓄，已流逝时间封顶于当前材料比例对应的总秒数。
    /// </summary>
    public static double EffectiveElapsedSeconds(NodeBuildingState state, BuildingDefinition definition, double nowUnixSeconds, string? nodeId = null)
    {
        if (state.TargetLevel <= 0) return 0;
        var requiredSeconds = RequiredBuildSeconds(state.TargetLevel);
        var materialFraction = MaterialFraction(state, definition, nodeId);
        var rawElapsed = Math.Max(0.0, nowUnixSeconds - state.StartedAtUnixSeconds);
        return Math.Min(rawElapsed, materialFraction * requiredSeconds);
    }

    /// <summary>时间推进比例：已耗时 / 本级所需秒数。</summary>
    public static double TimeFraction(NodeBuildingState state, double nowUnixSeconds)
    {
        if (state.TargetLevel <= 0) return 1;
        return Math.Clamp((nowUnixSeconds - state.StartedAtUnixSeconds) / RequiredBuildSeconds(state.TargetLevel), 0, 1);
    }

    /// <summary>建造总进度 = min(材料%, 时间%)；材料不足时进度停滞，补足后继续。</summary>
    public static double BuildProgress(NodeBuildingState state, BuildingDefinition definition, double nowUnixSeconds, string? nodeId = null)
    {
        if (state.TargetLevel <= 0) return 1;
        return Math.Min(MaterialFraction(state, definition, nodeId), TimeFraction(state, nowUnixSeconds));
    }

    /// <summary>当前工程是否达到完工条件（材料与时间双进度均满）。</summary>
    public static bool IsComplete(NodeBuildingState state, BuildingDefinition definition, double nowUnixSeconds, string? nodeId = null)
        => state.TargetLevel > 0 && BuildProgress(state, definition, nowUnixSeconds, nodeId) >= 1;

    /// <summary>惰性完工结算：满足完成条件则落成目标等级并清空材料投入，否则原样返回。</summary>
    public static NodeBuildingState FinalizeIfComplete(NodeBuildingState state, BuildingDefinition definition, double nowUnixSeconds, string? nodeId = null)
        => IsComplete(state, definition, nowUnixSeconds, nodeId)
            ? state with { Level = state.TargetLevel, TargetLevel = 0, ContributedMaterials = new Dictionary<string, double>(StringComparer.Ordinal) }
            : state;

    /// <summary>完工判定后的有效等级（未完工维持旧等级）。</summary>
    public static int EffectiveLevel(NodeBuildingState state, BuildingDefinition definition, double nowUnixSeconds, string? nodeId = null)
        => FinalizeIfComplete(state, definition, nowUnixSeconds, nodeId).Level;

    /// <summary>汇总一组节点建筑的当前效果：只计入已建成等级，效果 = 每级基准 × 等级。</summary>
    public static BuildingEffectSet AggregateEffects(
        IEnumerable<NodeBuildingState> buildings,
        IReadOnlyDictionary<string, BuildingDefinition> definitions,
        double nowUnixSeconds)
        => AggregateEffects(buildings, definitions, nowUnixSeconds, null);

    /// <summary>
    /// 汇总单节点建筑的当前生效效果：只计入已建成等级，效果 = (Base + Growth×(L-1)) × 节点倍率(驻地 1/4) × 拥挤效率。
    /// </summary>
    public static BuildingEffectSet AggregateEffects(
        IEnumerable<NodeBuildingState> buildings,
        IReadOnlyDictionary<string, BuildingDefinition> definitions,
        double nowUnixSeconds,
        IReadOnlyDictionary<ActionKind, double>? countsByKind,
        string? nodeId = null)
    {
        var nodeScale = EffectScaleForNode(nodeId);
        var total = BuildingEffectSet.Empty;
        foreach (var state in buildings)
        {
            if (!definitions.TryGetValue(state.BuildingId, out var definition)) continue;
            var level = EffectiveLevel(state, definition, nowUnixSeconds, nodeId);
            if (level <= 0) continue;
            var efficiency = countsByKind is null ? 1
                : CrowdEfficiency(level, ActiveUsers(definition.BaseModifiers, countsByKind), nodeId);
            var levelEffect = definition.EffectAtLevel(level);
            total = total.Add(levelEffect.Scale(nodeScale * efficiency));
        }
        return total;
    }

    /// <summary>
    /// 汇总三域同锚点叠加后的最终建筑效果（总纲 §9.3 / §25.3 / §25.7）：
    /// 大地图锚点建筑按 1× 生效；同锚点宗门与洞府内通用建筑按 1/4 生效且同类建筑不互叠、逐种取生效值更高者，
    /// 最终与大地图锚点建筑叠加：E_total(B) = E_world(B) + max(E_zongmen(B), E_dongfu(B))。
    /// </summary>
    public static BuildingEffectSet AggregateCombinedEffects(
        IEnumerable<NodeBuildingState> worldAnchorBuildings,
        IReadOnlyDictionary<ActionKind, double>? worldAnchorCounts,
        string? worldAnchorNodeId,
        IEnumerable<NodeBuildingState>? zongmenBuildings,
        IReadOnlyDictionary<ActionKind, double>? zongmenCounts,
        string? zongmenNodeId,
        IEnumerable<NodeBuildingState>? dongfuBuildings,
        string? dongfuNodeId,
        IReadOnlyDictionary<string, BuildingDefinition> definitions,
        double nowUnixSeconds)
    {
        var total = AggregateEffects(worldAnchorBuildings, definitions, nowUnixSeconds, worldAnchorCounts, worldAnchorNodeId);
        if (zongmenBuildings is null && dongfuBuildings is null)
            return total;

        var privateByBuilding = new Dictionary<string, BuildingEffectSet>(StringComparer.Ordinal);
        if (zongmenBuildings is not null)
        {
            var scale = EffectScaleForNode(zongmenNodeId);
            foreach (var state in zongmenBuildings)
            {
                if (!definitions.TryGetValue(state.BuildingId, out var definition)) continue;
                var level = EffectiveLevel(state, definition, nowUnixSeconds, zongmenNodeId);
                if (level <= 0) continue;
                var efficiency = zongmenCounts is null ? 1
                    : CrowdEfficiency(level, ActiveUsers(definition.BaseModifiers, zongmenCounts), zongmenNodeId);
                var effect = definition.EffectAtLevel(level).Scale(scale * efficiency);
                privateByBuilding[state.BuildingId] = privateByBuilding.TryGetValue(state.BuildingId, out var prev)
                    ? prev.Max(effect)
                    : effect;
            }
        }
        if (dongfuBuildings is not null)
        {
            var scale = EffectScaleForNode(dongfuNodeId);
            foreach (var state in dongfuBuildings)
            {
                if (!definitions.TryGetValue(state.BuildingId, out var definition)) continue;
                var level = EffectiveLevel(state, definition, nowUnixSeconds, dongfuNodeId);
                if (level <= 0) continue;
                var effect = definition.EffectAtLevel(level).Scale(scale);
                privateByBuilding[state.BuildingId] = privateByBuilding.TryGetValue(state.BuildingId, out var prev)
                    ? prev.Max(effect)
                    : effect;
            }
        }
        foreach (var bestPrivate in privateByBuilding.Values)
            total = total.Add(bestPrivate);
        return total;
    }

    /// <summary>判定建筑是否为驻地专属建筑（大地图公共节点不可建造）。</summary>
    public static bool IsResidenceExclusiveBuilding(string buildingId)
        => buildingId == ZongmenRules.HallBuildingId || buildingId == LingtianRules.BuildingId;

    /// <summary>解析专属驻地（宗门或洞府）的可建建筑 ID 集合：宗门含全建筑（含大殿与灵田），洞府含全通用建筑与灵田（不含大殿）。</summary>
    public static IReadOnlySet<string> ResolveResidenceBuildableIds(string nodeId, IReadOnlyDictionary<string, BuildingDefinition> definitions)
    {
        if (DongfuRules.TryResidenceId(nodeId, out _))
            return new HashSet<string>(definitions.Keys.Where(id => id != ZongmenRules.HallBuildingId), StringComparer.Ordinal);
        return new HashSet<string>(definitions.Keys, StringComparer.Ordinal);
    }

    /// <summary>
    /// 解析公共地图节点可建造建筑集合：buildableList 自定义列表优先，否则按 buildableTemplate 模板映射分组；
    /// 自动排除宗门大殿与灵田等驻地专属建筑；两者均未配置返回 null（该节点不可建造）。
    /// </summary>
    public static IReadOnlySet<string>? ResolveBuildableIds(JsonElement node, IReadOnlyDictionary<string, BuildingDefinition> definitions)
    {
        if (node.ValueKind == JsonValueKind.Object
            && node.TryGetProperty("buildableList", out var list) && list.ValueKind == JsonValueKind.Array)
        {
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var item in list.EnumerateArray())
            {
                var id = item.GetString();
                if (!string.IsNullOrWhiteSpace(id) && !IsResidenceExclusiveBuilding(id.Trim())) ids.Add(id.Trim());
            }
            return ids;
        }
        if (node.TryGetProperty("buildableTemplate", out var template) && template.ValueKind == JsonValueKind.String)
        {
            var name = template.GetString() ?? string.Empty;
            if (string.Equals(name, TemplateAll, StringComparison.Ordinal))
                return new HashSet<string>(definitions.Keys.Where(id => !IsResidenceExclusiveBuilding(id)), StringComparer.Ordinal);
            var ids = new HashSet<string>(StringComparer.Ordinal);
            foreach (var (id, definition) in definitions)
                if (!IsResidenceExclusiveBuilding(id) && string.Equals(definition.Group, name, StringComparison.Ordinal)) ids.Add(id);
            return ids;
        }
        return null;
    }

    /// <summary>
    /// 解析节点自带建筑清单（prebuiltBuildings：[{buildingId, level}]）：节点初始即存在的竣工建筑；
    /// level 必须为正整数，非法项跳过（结构校验由 DataTool 门禁承担）。
    /// </summary>
    public static IReadOnlyList<NodeBuildingSeed> ResolvePrebuiltBuildings(JsonElement node)
    {
        if (node.ValueKind != JsonValueKind.Object
            || !node.TryGetProperty("prebuiltBuildings", out var list)
            || list.ValueKind != JsonValueKind.Array)
            return [];
        var result = new List<NodeBuildingSeed>();
        foreach (var entry in list.EnumerateArray())
        {
            if (entry.ValueKind != JsonValueKind.Object) continue;
            var id = entry.TryGetProperty("buildingId", out var idProperty) ? idProperty.GetString() : null;
            var level = entry.TryGetProperty("level", out var levelProperty) && levelProperty.TryGetInt32(out var parsed) ? parsed : 0;
            if (string.IsNullOrWhiteSpace(id) || level < 1) continue;
            result.Add(new(id.Trim(), level));
        }
        return result;
    }
}
