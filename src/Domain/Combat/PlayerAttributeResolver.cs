using System.Text.Json;
using Domain.GameData;
using Domain.Player;

namespace Domain.Combat;

/// <summary>
/// 通用独立属性乘区层（总纲 §3.2 乘区 2.5）：
/// 灵根（<c>linggen</c>）、金丹（<c>jindan</c>）及后续高阶大境界成长系统各自作为一个命名层，
/// 统一挂入属性管线独立累乘，避免每新增大境界系统重复手写乘区公式。
/// </summary>
/// <param name="Id">乘区层唯一标识（如 <c>linggen</c>、<c>jindan</c>）。</param>
/// <param name="Ratios">该层对通用基础属性的比率加成字典（键名与基础属性键一致，0.45 表示 +45%）。</param>
public sealed record IndependentStatMultiplierLayer(
    string Id,
    IReadOnlyDictionary<string, double> Ratios);

/// <summary>
/// 玩家综合战斗属性面板：由境界锚点、装备、Buff 与六维根骨经乘区结算导出。
/// 百分比修饰属性一律以点数存储（100 点 = 100%，总纲第七篇 §7.1.2/§7.7.5）。
/// </summary>
public sealed record PlayerAttributes(
    double MaxHitpoints, double MaxManapoints, double PhysicalAttack, double SpellAttack,
    double Armor, double MagicResistance, double Accuracy, double Evasion,
    double Critical, double CriticalAvoidance, double BreakPower, double Parry,
    double HpRegen, double MpRegen, double AttackIntervalSeconds,
    double DamageAbsorptionPoints = 0,
    double CriticalDamagePoints = CombatGrowthCurve.CriticalDamageBasePoints,
    double ThreatBonusPoints = 0)
{
    // ── 增减伤点数（Linear 增伤 / NonLinear 减伤）──
    /// <summary>物理增伤点数。</summary>
    public double PhysicalDamageBonusPoints { get; init; }
    /// <summary>法术增伤点数。</summary>
    public double SpellDamageBonusPoints { get; init; }
    /// <summary>金系增伤点数。</summary>
    public double MetalDamageBonusPoints { get; init; }
    /// <summary>木系增伤点数。</summary>
    public double WoodDamageBonusPoints { get; init; }
    /// <summary>水系增伤点数。</summary>
    public double WaterDamageBonusPoints { get; init; }
    /// <summary>火系增伤点数。</summary>
    public double FireDamageBonusPoints { get; init; }
    /// <summary>土系增伤点数。</summary>
    public double EarthDamageBonusPoints { get; init; }
    /// <summary>总增伤点数。</summary>
    public double TotalDamageBonusPoints { get; init; }
    /// <summary>普攻增幅点数。</summary>
    public double BasicAttackBonusPoints { get; init; }
    /// <summary>技能增幅点数。</summary>
    public double SkillBonusPoints { get; init; }
    /// <summary>符箓伤害增幅点数（Linear：仅作用于造成直接伤害的符箓，符箓技艺每级 +1 点）。</summary>
    public double TalismanDamageBonusPoints { get; init; }
    /// <summary>阵法伤害增幅点数（Linear：仅作用于造成直接伤害的阵盘，阵法技艺每级 +1 点）。</summary>
    public double FormationDamageBonusPoints { get; init; }
    /// <summary>物理减伤点数。</summary>
    public double PhysicalDamageReductionPoints { get; init; }
    /// <summary>法术减伤点数。</summary>
    public double SpellDamageReductionPoints { get; init; }
    /// <summary>金系减伤点数。</summary>
    public double MetalDamageReductionPoints { get; init; }
    /// <summary>木系减伤点数。</summary>
    public double WoodDamageReductionPoints { get; init; }
    /// <summary>水系减伤点数。</summary>
    public double WaterDamageReductionPoints { get; init; }
    /// <summary>火系减伤点数。</summary>
    public double FireDamageReductionPoints { get; init; }
    /// <summary>土系减伤点数。</summary>
    public double EarthDamageReductionPoints { get; init; }

    // ── 固定伤害增减点数（总纲第七篇 §7.7.1 第六层：末位直加直减）──
    /// <summary>固定伤害提升。</summary>
    public double FixedDamageBonus { get; init; }
    /// <summary>固定伤害减免。</summary>
    public double FixedDamageReduction { get; init; }
    /// <summary>固定物理伤害提升。</summary>
    public double FixedPhysicalDamageBonus { get; init; }
    /// <summary>固定物理伤害减免。</summary>
    public double FixedPhysicalDamageReduction { get; init; }
    /// <summary>固定法术伤害提升。</summary>
    public double FixedSpellDamageBonus { get; init; }
    /// <summary>固定法术伤害减免。</summary>
    public double FixedSpellDamageReduction { get; init; }

    // ── 特殊属性点数 ──
    /// <summary>攻击速度点数（NonLinear：仅缩短普攻读条）。</summary>
    public double AttackSpeedPoints { get; init; }
    /// <summary>行动速度点数（NonLinear：缩短战斗内普攻与技能吟唱读条，不影响波间寻怪时长）。</summary>
    public double ActionSpeedPoints { get; init; }
    /// <summary>大地图旅行速度点数。</summary>
    public double TravelSpeedPoints { get; init; }
    /// <summary>消耗品冷却缩减（独立于技能冷却）点数。</summary>
    public double ConsumableCooldownReductionPoints { get; init; }
    /// <summary>消耗品增效点数。</summary>
    public double ConsumableEffectPoints { get; init; }
    /// <summary>消耗品免耗概率点数。</summary>
    public double ConsumableSavePoints { get; init; }
    /// <summary>寻敌速度点数（NonLinear：波间搜寻时长除数；独立通道，由水灵根等专属渠道注入，与行动速度解耦）。</summary>
    public double SearchSpeedPoints { get; init; }
    /// <summary>冷却缩减点数（NonLinear：缩短全部冷却）。</summary>
    public double CooldownReductionPoints { get; init; }
    /// <summary>掉落增幅点数（Linear：队战共享掉率合计与单件归属权重；100 点 = 100%，总纲 §21.13）。</summary>
    public double DropBonusPoints { get; init; }
    /// <summary>修为获取增幅点数（Linear：全渠道修为获取加成；100 点 = 100%，总纲 §5.3.1）。</summary>
    public double CultivationExpBonusPoints { get; init; }
    /// <summary>战斗修为获取增幅点数（Linear：仅战斗怪物击杀等战斗渠道生效；100 点 = 100%，总纲 §5.3.1）。</summary>
    public double CombatExpBonusPoints { get; init; }

    /// <summary>攻击时的减伤基数：本单位等级对应的期望玩家护甲，物理和术法共用。</summary>
    public double ResistanceBase { get; init; } = 1;
    /// <summary>反应效果参数包：装备特殊机制（汲取/反弹）汇总结果（点数）。</summary>
    public CombatEffectProfile Effects { get; init; } = CombatEffectProfile.Empty;
    /// <summary>已解锁特质 ID 集合（trait.*，总纲 §7.12）：条件触发型特质的判定载体，随面板下发。</summary>
    public IReadOnlyList<string>? Traits { get; init; }
    /// <summary>随战携带的特质等级。</summary>
    public IReadOnlyDictionary<string, int>? TraitLevels { get; init; }
    /// <summary>穿戴装备提供的战内机制被动标记位。</summary>
    public EquipmentPassives EquipmentPassives { get; init; }
    /// <summary>生效中的通用独立乘区层列表（如 <c>linggen</c> 灵根、<c>jindan</c> 金丹），供面板拆解展示。</summary>
    public IReadOnlyList<IndependentStatMultiplierLayer>? IndependentMultiplierLayers { get; init; }
    /// <summary>折叠为战斗单位属性规格：普攻全流派统一走物理攻击力与物理伤害；术法攻击仅供技能结算。</summary>
    /// <param name="combatExperience">战斗经验对抗池取值（总纲 §7.7.6）：由调用方从 Progression.CombatExperience 注入；
    /// 属性面板不承载该字段——它不随装备/Buff/境界等属性输入修订号变化，缓存命中时也必须取调用方现值。</param>
    /// <returns>可进入战斗引擎的单位属性。</returns>
    public CombatantStats ToCombatant(double combatExperience) => CombatantStats.Create(MaxHitpoints,
        PhysicalAttack, Armor,
        AttackIntervalSeconds, Accuracy, Evasion,
        CombatDamageKind.Physical) with
        {
            SpellAttack = SpellAttack,
            MaxManapoints = MaxManapoints,
            HpRegen = HpRegen,
            MpRegen = MpRegen,
            DamageAbsorptionPoints = DamageAbsorptionPoints,
            ThreatBonusPoints = ThreatBonusPoints,
            MagicResistance = MagicResistance, Critical = Critical, CriticalResistance = CriticalAvoidance,
            CriticalDamagePoints = CriticalDamagePoints,
            BreakPower = BreakPower, ParryResolve = Parry, ResistanceBase = ResistanceBase,
            PhysicalDamageBonusPoints = PhysicalDamageBonusPoints,
            SpellDamageBonusPoints = SpellDamageBonusPoints,
            MetalDamageBonusPoints = MetalDamageBonusPoints,
            WoodDamageBonusPoints = WoodDamageBonusPoints,
            WaterDamageBonusPoints = WaterDamageBonusPoints,
            FireDamageBonusPoints = FireDamageBonusPoints,
            EarthDamageBonusPoints = EarthDamageBonusPoints,
            TotalDamageBonusPoints = TotalDamageBonusPoints,
            BasicAttackBonusPoints = BasicAttackBonusPoints,
            SkillBonusPoints = SkillBonusPoints,
            TalismanDamageBonusPoints = TalismanDamageBonusPoints,
            FormationDamageBonusPoints = FormationDamageBonusPoints,
            PhysicalDamageReductionPoints = PhysicalDamageReductionPoints,
            SpellDamageReductionPoints = SpellDamageReductionPoints,
            MetalDamageReductionPoints = MetalDamageReductionPoints,
            WoodDamageReductionPoints = WoodDamageReductionPoints,
            WaterDamageReductionPoints = WaterDamageReductionPoints,
            FireDamageReductionPoints = FireDamageReductionPoints,
            EarthDamageReductionPoints = EarthDamageReductionPoints,
            FixedDamageBonus = FixedDamageBonus,
            FixedDamageReduction = FixedDamageReduction,
            FixedPhysicalDamageBonus = FixedPhysicalDamageBonus,
            FixedPhysicalDamageReduction = FixedPhysicalDamageReduction,
            FixedSpellDamageBonus = FixedSpellDamageBonus,
            FixedSpellDamageReduction = FixedSpellDamageReduction,
            AttackSpeedPoints = AttackSpeedPoints,
            ActionSpeedPoints = ActionSpeedPoints,
            ConsumableCooldownReductionPoints = ConsumableCooldownReductionPoints,
            ConsumableEffectPoints = ConsumableEffectPoints,
            ConsumableSavePoints = ConsumableSavePoints,
            CooldownReductionPoints = CooldownReductionPoints,
            Effects = Effects,
            Traits = Traits,
            TraitLevels = TraitLevels,
            EquipmentPassives = EquipmentPassives,
            CombatExperience = combatExperience
        };
}

/// <summary>战斗和面板共用属性计算；各项回复只读取对应配置列。</summary>
public static class PlayerAttributeResolver
{
    /// <summary>从持久化快照文档解析玩家属性面板。</summary>
    /// <param name="state">玩家聚合快照。</param>
    /// <param name="catalog">全局配表（境界锚点、装备与功法来源）。</param>
    /// <returns>结算完成的属性面板。</returns>
    public static PlayerAttributes Resolve(PlayerAggregateState state, GameDataCatalog catalog)
        => Resolve(state.Progression.RealmLevel, state.EquippedItemIds ?? [], state.Loadout, state.Buffs, state.Combat, catalog,
            string.Equals(state.World.NodeBuildingNodeId, state.World.NodeId, StringComparison.Ordinal)
                ? state.World.NodeBuildingEffects
                : null, state.Progression.TraitIds,
            state.Progression.UnlockedTraits?.ToDictionary(t => t.Id, t => t.Level, StringComparer.Ordinal),
            // 未入天门（或快照缺省）时按空灵根结算：五系点数全 0，行为等同未取得灵根。
            state.Progression.HeavenGateEntered ? state.Progression.HeavenGateConfirmed ?? LinggenValues.Empty : LinggenValues.Empty,
            state.Progression.GenjiPoints,
            state.Progression.JindanActivePathId,
            JindanRules.ResolveActiveGrade(state.Progression.JindanActivePathId, state.Progression.JindanPathGrades), state.World.IsYuanshen);

    /// <summary>从在线玩家聚合解析属性面板（含装备强化、Buff 与六维加成）。
    /// 带「属性输入修订号」缓存：同配表实例且全部输入源版本号未变时直接复用上轮结果；
    /// 命中结果与全量重算逐位一致。catalog.BaseAttributes 缺失时面板由 Combat 分段兜底，
    /// 该输入不经修订号覆盖，此路径旁路缓存逐次重算。</summary>
    /// <param name="player">在线玩家聚合。</param>
    /// <param name="catalog">全局配表。</param>
    /// <returns>结算完成的属性面板。</returns>
    public static PlayerAttributes Resolve(PlayerAggregate player, GameDataCatalog catalog)
    {
        if (catalog.BaseAttributes is not null && player.TryGetCachedAttributes(catalog, out var cached))
            return cached;
        var resolved = Resolve(player.Progression.RealmLevel, player.Loadout.EquippedItemIds, player.Loadout.Export(), player.Buffs.Active,
            new(player.Resources.Hitpoints, player.Resources.MaxHitpoints, player.Resources.Manapoints,
                player.Resources.MaxManapoints, player.Combat.AttackPower, player.Combat.Defense), catalog,
            player.World.EffectiveNodeBuildingEffects, player.Progression.TraitIds,
            ExtractEquippedTraitLevels(player.Progression.TraitIds, player.Progression.UnlockedTraits),
            player.Progression.HeavenGate.EffectiveValues,
            player.Progression.Genji.Points,
            player.Progression.Jindan.ActivePathId,
            player.Progression.Jindan.ActiveGrade, player.World.IsYuanshen);
        if (catalog.BaseAttributes is not null)
            player.StoreCachedAttributes(catalog, resolved);
        return resolved;
    }

    /// <summary>直接解析组件持有的领域分段，供非聚合运行时共用同一属性公式。</summary>
    public static PlayerAttributes Resolve(PlayerProgression progression, PlayerWorldState world,
        PlayerResourceState resources, PlayerCombatState combat, PlayerBuffState buffs, PlayerLoadoutState loadout, GameDataCatalog catalog)
        => Resolve(progression.RealmLevel, loadout.EquippedItemIds, loadout.Export(), buffs.Active,
            new(resources.Hitpoints, resources.MaxHitpoints, resources.Manapoints, resources.MaxManapoints,
                combat.AttackPower, combat.Defense), catalog, world.EffectiveNodeBuildingEffects, progression.TraitIds,
            ExtractEquippedTraitLevels(progression.TraitIds, progression.UnlockedTraits),
            progression.HeavenGate.EffectiveValues,
            progression.Genji.Points,
            progression.Jindan.ActivePathId,
            progression.Jindan.ActiveGrade, world.IsYuanshen);

    /// <summary>仅提取当前已装配特质（最多 4 个）的等级映射，避免每次缓存失效都复制整张已解锁特质字典。</summary>
    private static Dictionary<string, int>? ExtractEquippedTraitLevels(
        Domain.Common.VersionedList<string> equippedTraitIds,
        Domain.Common.VersionedDictionary<string, TraitProgressState> unlockedTraits)
    {
        if (equippedTraitIds.Count == 0 || unlockedTraits.Count == 0) return null;
        var levels = new Dictionary<string, int>(equippedTraitIds.Count, StringComparer.Ordinal);
        for (var i = 0; i < equippedTraitIds.Count; i++)
        {
            var id = equippedTraitIds[i];
            if (unlockedTraits.TryGetValue(id, out var progress))
                levels[id] = progress.Level;
        }
        return levels;
    }

    /// <summary>战斗跨步刷新或恢复时沿用本场定格特质，其余属性输入仍读取当前分段。</summary>
    public static PlayerAttributes ResolveForCombat(Domain.Simulation.IPlayerResourceContext player,
        GameDataCatalog catalog, CombatTraitState traits)
    {
        // 只有入战特质与当前输入完全相同，才能复用聚合或 ECS 组件原有的面板修订缓存。
        if (catalog.BaseAttributes is not null && MatchesEquippedTraits(player.Progression, traits))
            return player.ResolveAttributes(catalog);
        return Resolve(player.Progression.RealmLevel, player.Loadout.EquippedItemIds, player.Loadout.Export(), player.Buffs.Active,
            new(player.Resources.Hitpoints, player.Resources.MaxHitpoints, player.Resources.Manapoints,
                player.Resources.MaxManapoints, player.Combat.AttackPower, player.Combat.Defense), catalog,
            player.World.EffectiveNodeBuildingEffects, traits.Ids, traits.Levels, player.Progression.HeavenGate.EffectiveValues,
            player.Progression.Genji.Points,
            player.Progression.Jindan.ActivePathId,
            player.Progression.Jindan.ActiveGrade, player.World.IsYuanshen);
    }

    private static bool MatchesEquippedTraits(PlayerProgression progression, CombatTraitState traits)
    {
        var ids = progression.TraitIds;
        if (ids.Count != traits.Ids.Count) return false;
        // 与 ExtractEquippedTraitLevels 的空表语义一致，快照中的 null 与空字典不能互换。
        if ((ids.Count == 0 || progression.UnlockedTraits.Count == 0) != (traits.Levels is null)) return false;
        var levels = 0;
        for (var i = 0; i < ids.Count; i++)
        {
            var id = ids[i];
            if (id != traits.Ids[i]) return false;
            if (!progression.UnlockedTraits.TryGetValue(id, out var current)) continue;
            if (traits.Levels is null || !traits.Levels.TryGetValue(id, out var level) || level != current.Level)
                return false;
            levels++;
        }
        return levels == (traits.Levels?.Count ?? 0);
    }

    /// <summary>只读快照没有执行作用域，需按本轮定格的装备、内功和道途计算；成长与增益仍取实时值。</summary>
    public static PlayerAttributes ResolveForCombat(PlayerAggregateState state,
        GameDataCatalog catalog, CombatTraitState traits)
    {
        if (state.Actions.Count > 0 && state.Actions[0] is { FrozenLoadout: { } normal, Expedition: { } wave })
        {
            var frozen = normal.BossPreset is not null && catalog.CombatEncounters.TryGetValue(wave.EncounterId, out var encounter)
                && EncounterWaveSelector.IsBossRound(encounter, wave.WaveNumber) ? normal.BossPreset : normal;
            state = state with
            {
                EquippedItemIds = frozen.Equipment.Select(slot => new ItemId(slot.ItemId)).ToArray(),
                Loadout = state.Loadout with
                {
                    Equipment = frozen.Equipment.Select(slot => new PlayerEquipmentSlot(slot.ItemId, slot.EnhancementLevel)).ToArray(),
                    AbilitySlots = frozen.AbilitySlots.Select(id => new PlayerAbilitySlot(id, id is null ? 1 :
                        AbilityExpCurve.LevelFor(state.Loadout.AbilityExperiences?.GetValueOrDefault(id) ?? 0))).ToArray()
                },
                Progression = state.Progression with { JindanActivePathId = frozen.JindanPathId }
            };
        }
        return Resolve(state.Progression.RealmLevel, state.EquippedItemIds ?? [], state.Loadout, state.Buffs, state.Combat, catalog,
            string.Equals(state.World.NodeBuildingNodeId, state.World.NodeId, StringComparison.Ordinal)
                ? state.World.NodeBuildingEffects
                : null, traits.Ids, traits.Levels,
            state.Progression.HeavenGateEntered ? state.Progression.HeavenGateConfirmed ?? LinggenValues.Empty : LinggenValues.Empty,
            state.Progression.GenjiPoints,
            state.Progression.JindanActivePathId,
            JindanRules.ResolveActiveGrade(state.Progression.JindanActivePathId, state.Progression.JindanPathGrades), state.World.IsYuanshen);
    }

    /// <summary>同一组直接分段的属性输入修订号，允许状态所有者复用已解析面板。</summary>
    public static long InputRevision(PlayerProgression progression, PlayerWorldState world,
        PlayerBuffState buffs, PlayerLoadoutState loadout)
        => progression.RealmLevelVersion + world.AttributeInputVersion + buffs.Active.Version
            + loadout.EquippedItemIds.Version + loadout.Equipment.Version + loadout.CoreAttributesVersion + loadout.FabaoVersion
            + loadout.AbilityExperiences.Version
            + loadout.TechniqueExperiences.Version
            + progression.TraitIds.Version + progression.UnlockedTraits.Version + loadout.AbilitySlots.Version
            + progression.HeavenGate.Version + progression.Genji.Version + progression.Jindan.Version;

    private static PlayerAttributes Resolve(int level, IReadOnlyList<ItemId> equipment, PlayerLoadoutDocument loadout, IReadOnlyList<ActiveBuff> buffs,
        PlayerCombatStateDocument combat, GameDataCatalog catalog, Domain.World.BuildingEffectSet? nodeBuildingEffects = null,
        IReadOnlyList<string>? traitIds = null, IReadOnlyDictionary<string, int>? traitLevels = null,
        LinggenValues linggen = default, int genjiPoints = 0,
        string? jindanActivePathId = null, int jindanActiveGrade = 0, bool isYuanshen = false)
    {
        var traits = traitIds is { Count: > 0 } ? traitIds.ToArray() : null;
        // 快照和镜像可直接提供装备列表，不经穿戴命令；未解锁的顺位装备连同专属被动一起排除。
        if (level < PlayerLoadoutState.EquipmentStatOrderUnlockLevel && equipment.Count != 0)
        {
            for (var i = 0; i < equipment.Count; i++)
            {
                if (!catalog.IsRankedEquipmentLocked(equipment[i].Value, level)) continue;
                equipment = equipment.Where(id => !catalog.IsRankedEquipmentLocked(id.Value, level)).ToArray();
                break;
            }
        }
        var equipmentPassives = CombatEquipmentRules.ResolveFlags(equipment);
        var threatOnTaken = CombatTraitRules.ThreatOnTakenPoints(traits, traitLevels);
        // 符箓/阵法技艺等级每级分别提供 +1 点对应伤害增幅（总纲 §20.1.3，独立点数通道，仅作用于伤害型符/阵）。
        var talismanExp = loadout.TechniqueExperiences is not null
            && loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Talisman, out var storedTalismanExp)
            ? storedTalismanExp : 0;
        var formationExp = loadout.TechniqueExperiences is not null
            && loadout.TechniqueExperiences.TryGetValue(TechniqueCatalog.Formation, out var storedFormationExp)
            ? storedFormationExp : 0;
        var techniqueTalismanDamagePoints = TechniqueCatalog.DamageBonusPoints(
            TechniqueCatalog.LevelFor(talismanExp, catalog.RealmProgression));
        var techniqueFormationDamagePoints = TechniqueCatalog.DamageBonusPoints(
            TechniqueCatalog.LevelFor(formationExp, catalog.RealmProgression));
        var qiwu = QiwuRules.Resolve(level, loadout.Equipment, catalog);
        if (catalog.BaseAttributes is null)
            return new(combat.MaxHitpoints, combat.MaxManapoints, combat.AttackPower, 0, combat.Defense, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1)
            {
                TravelSpeedPoints = qiwu.TravelSpeedPoints,
                SearchSpeedPoints = qiwu.SearchSpeedPoints,
                ConsumableCooldownReductionPoints = qiwu.ConsumableCooldownReductionPoints,
                ConsumableEffectPoints = qiwu.ConsumableEffectPoints,
                ConsumableSavePoints = qiwu.ConsumableSavePoints,
                TalismanDamageBonusPoints = techniqueTalismanDamagePoints,
                FormationDamageBonusPoints = techniqueFormationDamagePoints,
                Traits = traits,
                TraitLevels = traitLevels,
                EquipmentPassives = equipmentPassives,
                Effects = new CombatEffectProfile(ThreatOnTakenPoints: threatOnTaken)
            };
        var a = catalog.BaseAttributes.At(level);
        var flat = new Dictionary<string, double>(StringComparer.Ordinal);
        var ratios = new Dictionary<string, double>(StringComparer.Ordinal);
        // 通用独立乘区管线（总纲 §3.2 乘区 2.5）：灵根("linggen")、金丹("jindan")及后续大境界成长系统
        // 各自作为独立命名层挂入累乘，不与装备/特质加算。
        var independentLayers = new List<IndependentStatMultiplierLayer>(2);
        var linggenRatios = new Dictionary<string, double>(StringComparer.Ordinal);
        // 点数通道汇总：装备 flatStats 中 *Points 键（随强化缩放，总纲 §4）+ Buff/特质/技艺点数通道（100 点 = 100%）。
        var points = new Dictionary<string, double>(StringComparer.Ordinal);
        double P(string key) => points.GetValueOrDefault(key);
        void AddPoint(string key, double value) { if (value != 0) points[key] = P(key) + value; }
        AddPoint("talismanDamageBonusPoints", techniqueTalismanDamagePoints);
        AddPoint("formationDamageBonusPoints", techniqueFormationDamagePoints);
        // 特质百分比与装备加算并入常驻外物大乘区（TASK-20261026-03），灵根基础属性百分比另走独立乘区；特质点数并入点数通道。
        CombatTraitRules.AccumulateModifiers(traits, traitLevels, ratios, points);
        // 五行灵根点数并入对应五行增伤 / 减伤点数通道（总纲 §7.7.5）：每点灵根 1 点，
        // 增伤走 Linear、减伤走 NonLinear，均与装备 / Buff / 特质同键累加，不新造乘区。
        if (!linggen.IsEmpty)
        {
            foreach (var (element, prefix) in ElementPointChannels)
            {
                var linggenPoints = linggen.Of(element);
                if (linggenPoints <= 0) continue;
                AddPoint(prefix + "DamageBonusPoints", HeavenGateRules.ResolveDamageBonusPoints(linggenPoints));
                AddPoint(prefix + "DamageReductionPoints", HeavenGateRules.ResolveDamageReductionPoints(linggenPoints));
            }

            // 火：暴击 +50%、暴伤 +25%
            var fire = linggen.Fire;
            if (fire > 0)
            {
                linggenRatios["criticalChance"] = HeavenGateRules.ResolveFireCriticalChanceRatio(fire);
                AddPoint("criticalDamageBonusPoints", HeavenGateRules.ResolveFireCriticalDamageBonusPoints(fire));
            }

            // 水：灵力上限 +50%、化解 +50%、生命灵力自动回复 +100%、寻怪速度 +20%
            var water = linggen.Water;
            if (water > 0)
            {
                linggenRatios["maxManapoints"] = HeavenGateRules.ResolveWaterMaxManapointsRatio(water);
                linggenRatios["parry"] = HeavenGateRules.ResolveWaterParryRatio(water);
                var waterRegen = HeavenGateRules.ResolveWaterRegenRatio(water);
                ratios["hitpointRegen"] = ratios.GetValueOrDefault("hitpointRegen") + waterRegen;
                ratios["manapointRegen"] = ratios.GetValueOrDefault("manapointRegen") + waterRegen;
                AddPoint("searchSpeedPoints", HeavenGateRules.ResolveWaterSearchSpeedPoints(water));
            }

            // 木：最大生命 +50%、治疗与被治疗增幅 +50%
            var wood = linggen.Wood;
            if (wood > 0)
            {
                linggenRatios["maxHitpoints"] = HeavenGateRules.ResolveWoodMaxHitpointsRatio(wood);
                AddPoint("healingBonusPoints", HeavenGateRules.ResolveWoodHealingBonusPoints(wood));
            }

            // 金：双攻 +50%、破招 +50%、命中 +50%
            var metal = linggen.Metal;
            if (metal > 0)
            {
                var metalAtk = HeavenGateRules.ResolveMetalAttackRatio(metal);
                linggenRatios["physicalAttack"] = metalAtk;
                linggenRatios["spellAttack"] = metalAtk;
                linggenRatios["break"] = HeavenGateRules.ResolveMetalBreakRatio(metal);
                linggenRatios["accuracy"] = HeavenGateRules.ResolveMetalAccuracyRatio(metal);
            }

            // 土：双防 +50%、免爆 +50%、固定减伤（保底 1.0 + 0.09*P，满级 10.0）
            var earth = linggen.Earth;
            if (earth > 0)
            {
                var earthDef = HeavenGateRules.ResolveEarthDefenseRatio(earth);
                linggenRatios["physicalArmor"] = earthDef;
                linggenRatios["spellResistance"] = earthDef;
                linggenRatios["criticalAvoidance"] = HeavenGateRules.ResolveEarthCriticalAvoidanceRatio(earth);
                flat["fixedDamageReduction"] = flat.GetValueOrDefault("fixedDamageReduction") + HeavenGateRules.ResolveEarthFixedDamageReduction(earth);
            }
            if (linggenRatios.Count > 0)
                independentLayers.Add(new IndependentStatMultiplierLayer("linggen", linggenRatios));
        }
        // 金丹道途属性注入（总纲 §3.2.5）：基础属性比率挂入独立乘区 "jindan" 层，特殊点数并入 points 通道。
        if (jindanActiveGrade > 0 && !string.IsNullOrWhiteSpace(jindanActivePathId))
        {
            var jindanRatios = JindanRules.AccumulateAttributes(jindanActivePathId, jindanActiveGrade, points);
            if (jindanRatios is { Count: > 0 })
                independentLayers.Add(new IndependentStatMultiplierLayer(JindanRules.IndependentMultiplierLayerId, jindanRatios));
        }
        foreach (var id in equipment)
        {
            // 奇物已由共享规则按槽位与境界解析，不能再次累加寻怪点数。
            if (!catalog.RawEquipments.TryGetValue(id.Value, out var item)
                || item.TryGetProperty("slot", out var equipmentSlot) && equipmentSlot.ValueEquals(QiwuRules.Slot))
                continue;
            var enhancement = loadout.Equipment.FirstOrDefault(slot => slot.ItemId == id.Value)?.EnhancementLevel ?? 0;
            // 强化总倍率 = 1.05^等级（总纲 §4.2 指数成长，+20 ≈ 2.653×）
            var enhancementScale = Math.Pow(1.05, enhancement);
            // flatStats 以 Points 结尾的键为百分比点数通道（增幅/冷却/治疗等），与其余固定值同受强化缩放。
            if (item.TryGetProperty("flatStats", out var flatProps) && flatProps.ValueKind == JsonValueKind.Object)
                foreach (var stat in flatProps.EnumerateObject())
                {
                    var number = stat.Value.GetDouble();
                    if (!double.IsFinite(number)) throw new DomainException(DomainErrorCode.InvalidArgument, "装备属性必须为有限数值。");
                    var statName = NormalizeEquipmentStatKey(stat.Name);
                    var target = statName.EndsWith("Points", StringComparison.Ordinal) ? points : flat;
                    target[statName] = target.GetValueOrDefault(statName) + number * enhancementScale;
                }
            Add(item, "baseStatRatios", ratios, enhancementScale);
            if (catalog.RankedEquipmentStats.TryGetValue(id.Value, out var ranked))
            {
                // 专属和通用均按当前目标属性结算，护甲与生命的双倍增益不随装备转移给攻击。
                var order = loadout.EquipmentStatOrder;
                for (var i = 0; i < ranked.Flat.Length; i++)
                {
                    if (ranked.Flat[i] == 0) continue;
                    var key = order[i];
                    flat[key] = flat.GetValueOrDefault(key) + ranked.Flat[i] * PlayerLoadoutState.RankedFlatWeight(key) * PlayerLoadoutState.RankedDefenseScale(key) * enhancementScale;
                }
                for (var i = 0; i < ranked.Ratios.Length; i++)
                {
                    if (ranked.Ratios[i] == 0) continue;
                    var key = order[i];
                    ratios[key] = ratios.GetValueOrDefault(key) + ranked.Ratios[i] * PlayerLoadoutState.RankedDefenseScale(key) * enhancementScale;
                }
            }
        }
        // 内功常驻面板被动（总纲 §5.3.1）：装配在 0 号内功位的心法 passive 点数与固定值生效，
        // 随参悟等级线性成长：每级 +5%（缩放倍率 = 1.0 + passiveEfficiencyPerLevel * (level - 1)）。
        if (loadout.AbilitySlots is { Count: > 0 }
            && loadout.AbilitySlots[0].AbilityId is { } internalId
            && catalog.Abilities.TryGetValue(internalId, out var internalAbility)
            && JsonRead.Text(internalAbility, "discipline") == "internal"
            && internalAbility.TryGetProperty("passive", out var passiveProps)
            && passiveProps.ValueKind == JsonValueKind.Object)
        {
            var internalLevel = Math.Max(1, loadout.AbilitySlots[0].Level);
            if (loadout.AbilityExperiences is not null
                && loadout.AbilityExperiences.TryGetValue(internalId, out var exp)
                && exp > 0)
            {
                var expLevel = AbilityExpCurve.LevelFor(exp);
                if (expLevel > internalLevel) internalLevel = expLevel;
            }
            var effPerLevel = JsonRead.Number(internalAbility, "passiveEfficiencyPerLevel");
            if (effPerLevel <= 0) effPerLevel = 0.05; // 默认 +5.0%/级
            var passiveScale = Math.Max(0, 1.0 + effPerLevel * (internalLevel - 1));

            foreach (var stat in passiveProps.EnumerateObject())
            {
                var number = stat.Value.GetDouble();
                if (!double.IsFinite(number)) continue;
                var scaledNumber = number * passiveScale;
                var statName = NormalizeEquipmentStatKey(stat.Name);
                var target = statName.EndsWith("Points", StringComparison.Ordinal) ? points : flat;
                target[statName] = target.GetValueOrDefault(statName) + scaledNumber;
            }
        }
        var core = loadout.CoreAttributes;
        // 叠加根基百分比增幅（每点 +1%，单项向上取整，总纲 §3.2.4）后的有效六维点数。
        var root = core.Levels(catalog.RealmProgression).WithGenjiBonus(genjiPoints);
        // 六维每点同时提供固定值与百分比（总纲 §3.2.2/§7.5）：固定值并入基础池，百分比为独立乘区；
        // 体魄/根骨每点 +12 生命、经脉/根骨每点 +7 灵力、术攻/护甲/法抗对应固定值每点 +2、体魄回血 +0.5；
        // 经脉灵力回复仅走百分比通道（每点 +2%，无固定值）。
        double RootFlat(string key) => key switch
        {
            "maxHitpoints" => (root.Stamina + root.Bone) * 12,
            "maxManapoints" => (root.Meridians + root.Bone) * 7,
            "physicalArmor" => root.Stamina * 2,
            "hitpointRegen" => root.Stamina * 0.5,
            "spellResistance" => root.Meridians * 2,
            "physicalAttack" or "criticalChance" or "break" => root.Attack,
            "evasion" or "criticalAvoidance" => root.Agility,
            "parry" => root.Bone + root.Agility,
            "spellAttack" => root.Consciousness * 2,
            "accuracy" => root.Consciousness,
            _ => 0
        };
        double RootRatio(string key) => key switch
        {
            "maxHitpoints" => (root.Stamina + root.Bone) * 0.01,
            "maxManapoints" => (root.Meridians + root.Bone) * 0.01,
            "physicalArmor" or "hitpointRegen" => root.Stamina * 0.01,
            "spellResistance" => root.Meridians * 0.01,
            "manapointRegen" => root.Meridians * 0.02,
            "physicalAttack" or "criticalChance" or "break" => root.Attack * 0.01,
            "evasion" or "criticalAvoidance" => root.Agility * 0.01,
            "parry" => (root.Bone + root.Agility) * 0.01,
            "spellAttack" => root.Consciousness * 0.02,
            "accuracy" => root.Consciousness * 0.01,
            _ => 0
        };
        var buffRatios = new Dictionary<string, double>(StringComparer.Ordinal);
        double hpRegenFlat = 0, mpRegenFlat = 0;
        double hpRegenPost = 0, mpRegenPost = 0;
        // 节点公共建筑效果：气血与灵力自然回复固定值与额外减伤并入同名乘区（比率键 ×100 折点）。
        if (nodeBuildingEffects is not null)
        {
            hpRegenFlat += nodeBuildingEffects.CombatHitpointRegen;
            mpRegenFlat += nodeBuildingEffects.CombatManapointRegen;
            AddPoint("damageAbsorptionPoints", nodeBuildingEffects.CombatDamageReductionRatio * 100);
        }
        foreach (var buff in buffs)
        {
            // 战外折算按注册表 OutOfCombatPanel 声明路由（总纲 §7.9.5.3）；战内专属通道（None）不折算。
            // 同一折算目标的累加序与 Buff 列表序一致，数值与逐字段折算逐位相同。
            if (buff.Effects is not null)
                foreach (var effect in buff.Effects)
                {
                    var info = BuffEffectRegistry.Info(effect.Channel);
                    var value = info.StackMode == BuffEffectStackMode.PerStack
                        ? effect.Value * buff.Stacks
                        : effect.Value;
                    switch (info.OutOfCombatPanel)
                    {
                        case BuffOutOfCombatPanel.HpRegenFlat:
                            hpRegenFlat += value;
                            break;
                        case BuffOutOfCombatPanel.MpRegenFlat:
                            mpRegenFlat += value;
                            break;
                        case BuffOutOfCombatPanel.HpRegenPost:
                            hpRegenPost += value;
                            break;
                        case BuffOutOfCombatPanel.MpRegenPost:
                            mpRegenPost += value;
                            break;
                        case BuffOutOfCombatPanel.AttackSpeedPoints:
                            AddPoint("attackSpeedPoints", value);
                            break;
                        case BuffOutOfCombatPanel.DamageAbsorptionPoints:
                            AddPoint("damageAbsorptionPoints", value);
                            break;
                    }
                }
            if (buff.StatRatios is not null)
                foreach (var pair in buff.StatRatios)
                    buffRatios[pair.Key] = buffRatios.GetValueOrDefault(pair.Key) + pair.Value * buff.Stacks;
        }
        // 属性管线（总纲 §3.2 通用独立乘区收拢）：
        // (基础锚点+六维固定值) ×(1+六维%) +装备固定值
        // → × SoftRatio(装备% + 特质% + 默认%) [常驻外物大乘区，内部加算]
        // → × Π SoftRatio(独立乘区层[i]%) [灵根/金丹/后续大境界逐层独立累乘]
        // → × SoftRatio(Buff%) [战时/状态Buff乘区，各Buff间加算]，负向按比例软着陆。
        double Stat(string key, double value)
        {
            var result = ((value + RootFlat(key)) * (1 + RootRatio(key)) + flat.GetValueOrDefault(key))
                * SoftRatio(ratios.GetValueOrDefault(key));
            for (var i = 0; i < independentLayers.Count; i++)
            {
                if (independentLayers[i].Ratios.TryGetValue(key, out var layerRatio) && layerRatio != 0)
                    result *= SoftRatio(layerRatio);
            }
            return result * SoftRatio(buffRatios.GetValueOrDefault(key));
        }
        // 回复收口公式（总纲 §20.3 + §7.9.2 中境界阶梯）：角色自身固定回血（基础锚点/六维/装备/内功 passive）
        // 同源同倍率，等价于对固定池聚合输出整体乘一次 M(玩家境界)；后段加项不参与阶梯——节点建筑已随建筑等级自成长、
        // 消耗品 Buff 已在目录加载层按物品等级预乘、技能治疗走每秒通道豁免。(面板回复×M + Σ固定加成) × (1 + Σ后段比率)。
        var hpRegenLadder = CombatGrowthCurve.HitpointRegenLadderMultiplier(level);
        double hpRegen = (Stat("hitpointRegen", a.HpRegen) * hpRegenLadder + hpRegenFlat) * (1 + hpRegenPost);
        double mpRegen = (Stat("manapointRegen", a.MpRegen) + mpRegenFlat) * (1 + mpRegenPost);
        // 玩家特殊属性为获取型——境界不保送成长点数（装备/内功/特质/Buff 等渠道见上方汇总），
        // 仅保留暴击伤害通道基础 50 点（总纲 §7.7.5）。
        AddPoint("criticalDamageBonusPoints", CombatGrowthCurve.CriticalDamageBasePoints);
        var physical = Stat("physicalAttack", a.Ad);
        var spell = Stat("spellAttack", a.Ap);
        // 普攻基准读条恒为 1.0s：速度点数由引擎在出手边界按 NonLinear 双除数结算，不在此预折。
        const double interval = 1;
        // 玩家境界基础双抗在锚点缩放、插值后翻倍；不修改原始锚点或怪物期望属性。
        var scale = isYuanshen ? 0.5 : 1;
        var capScale = CombatTraitRules.ResourceCapScale(traits) * scale;
        return new(Stat("maxHitpoints", a.Hp) * capScale, Stat("maxManapoints", a.Mp) * capScale, physical * scale,
            spell * scale, Stat("physicalArmor", a.Armor * 2) * scale, Stat("spellResistance", a.Mr * 2) * scale,
            Stat("accuracy", a.Acc), Stat("evasion", a.Eva), Stat("criticalChance", a.Crit),
            Stat("criticalAvoidance", a.Cavoid), Stat("break", a.BreakPt), Stat("parry", a.Parry),
            hpRegen, mpRegen, interval, Math.Max(0, P("damageAbsorptionPoints")),
            CriticalDamagePoints: P("criticalDamageBonusPoints"),
            ThreatBonusPoints: P("threatBonusPoints"))
        {
            PhysicalDamageBonusPoints = P("physicalDamageBonusPoints"),
            SpellDamageBonusPoints = P("spellDamageBonusPoints"),
            TotalDamageBonusPoints = P("totalDamageBonusPoints"),
            BasicAttackBonusPoints = P("basicAttackBonusPoints"),
            SkillBonusPoints = P("skillBonusPoints"),
            TalismanDamageBonusPoints = P("talismanDamageBonusPoints"),
            FormationDamageBonusPoints = P("formationDamageBonusPoints"),
            PhysicalDamageReductionPoints = P("physicalDamageReductionPoints"),
            SpellDamageReductionPoints = P("spellDamageReductionPoints"),
            MetalDamageBonusPoints = P("metalDamageBonusPoints"),
            WoodDamageBonusPoints = P("woodDamageBonusPoints"),
            WaterDamageBonusPoints = P("waterDamageBonusPoints"),
            FireDamageBonusPoints = P("fireDamageBonusPoints"),
            EarthDamageBonusPoints = P("earthDamageBonusPoints"),
            MetalDamageReductionPoints = P("metalDamageReductionPoints"),
            WoodDamageReductionPoints = P("woodDamageReductionPoints"),
            WaterDamageReductionPoints = P("waterDamageReductionPoints"),
            FireDamageReductionPoints = P("fireDamageReductionPoints"),
            EarthDamageReductionPoints = P("earthDamageReductionPoints"),
            FixedDamageBonus = flat.GetValueOrDefault("fixedDamageBonus") + P("fixedDamageBonus"),
            FixedDamageReduction = flat.GetValueOrDefault("fixedDamageReduction") + P("fixedDamageReduction"),
            FixedPhysicalDamageBonus = flat.GetValueOrDefault("fixedPhysicalDamageBonus") + P("fixedPhysicalDamageBonus"),
            FixedPhysicalDamageReduction = flat.GetValueOrDefault("fixedPhysicalDamageReduction") + P("fixedPhysicalDamageReduction"),
            FixedSpellDamageBonus = flat.GetValueOrDefault("fixedSpellDamageBonus") + P("fixedSpellDamageBonus"),
            FixedSpellDamageReduction = flat.GetValueOrDefault("fixedSpellDamageReduction") + P("fixedSpellDamageReduction"),
            AttackSpeedPoints = P("attackSpeedPoints"),
            ActionSpeedPoints = P("actionSpeedPoints"),
            TravelSpeedPoints = qiwu.TravelSpeedPoints,
            SearchSpeedPoints = P("searchSpeedPoints") + qiwu.SearchSpeedPoints,
            ConsumableCooldownReductionPoints = qiwu.ConsumableCooldownReductionPoints,
            ConsumableEffectPoints = qiwu.ConsumableEffectPoints,
            ConsumableSavePoints = qiwu.ConsumableSavePoints,
            CooldownReductionPoints = P("cooldownReductionPoints"),
            DropBonusPoints = P("dropBonusPoints"),
            CultivationExpBonusPoints = P("cultivationExpBonusPoints"),
            CombatExpBonusPoints = P("combatExpBonusPoints"),
            ResistanceBase = catalog.ExpectedAttributes?.At(level).Armor ?? 1,
            Traits = traits,
            TraitLevels = traitLevels,
            EquipmentPassives = equipmentPassives,
            IndependentMultiplierLayers = independentLayers.Count > 0 ? independentLayers : null,
            Effects = new CombatEffectProfile(P("hpDrainPoints"), P("mpDrainPoints"), P("damageReflectPoints"), P("healingBonusPoints"), P("threatOnTakenPoints"))
        };
    }

    /// <summary>五行元素与点数通道前缀的固定映射：灵根点数按此表并入 <c>{prefix}DamageBonusPoints</c> / <c>{prefix}DamageReductionPoints</c>。</summary>
    private static readonly (CombatElement Element, string Prefix)[] ElementPointChannels =
    [
        (CombatElement.Metal, "metal"),
        (CombatElement.Wood, "wood"),
        (CombatElement.Water, "water"),
        (CombatElement.Fire, "fire"),
        (CombatElement.Earth, "earth")
    ];

    /// <summary>百分比比率按双模式 Linear 结算：正值 1+x，负值 1/(1+|x|) 软着陆。</summary>
    private static double SoftRatio(double ratio)
        => ratio >= 0 ? 1 + ratio : 1 / (1 - ratio);

    /// <summary>归一化装备属性别名键：配表与前端允许使用 breakPower/parryResolve，内部统一并入 break/parry 通道。</summary>
    private static string NormalizeEquipmentStatKey(string key) => key switch
    {
        "breakPower" => "break",
        "parryResolve" => "parry",
        _ => key
    };

    private static void Add(JsonElement item, string key, Dictionary<string, double> target, double scale)
    {
        if (!item.TryGetProperty(key, out var values)) return;
        foreach (var value in values.EnumerateObject())
        {
            var number = value.Value.GetDouble();
            if (!double.IsFinite(number)) throw new DomainException(DomainErrorCode.InvalidArgument, "装备属性必须为有限数值。");
            var statName = NormalizeEquipmentStatKey(value.Name);
            target[statName] = target.GetValueOrDefault(statName) + number * scale;
        }
    }

    /// <summary>重新解析属性并把生命/灵力/攻防面板写回聚合战斗分段；上限变化时夹取当前值，变更时标记 Combat 分段脏。</summary>
    /// <param name="player">在线玩家聚合（Combat 分段就地更新）。</param>
    /// <param name="catalog">全局配表。</param>
    /// <returns>结算完成的属性面板。</returns>
    public static PlayerAttributes Apply(PlayerAggregate player, GameDataCatalog catalog)
    {
        // 战中编辑的是下场装备，当前场次由战斗装配作用域刷新。
        if (player.Actions.Count == 0 || player.Actions[0] is { FrozenLoadout: null, Participation: null })
            QiwuRules.RefreshActiveEffects(player, catalog);
        var attributes = Resolve(player, catalog);
        var r = player.Resources;
        var c = player.Combat;
        if (r.MaxHitpoints != attributes.MaxHitpoints || r.MaxManapoints != attributes.MaxManapoints
            || c.AttackPower != attributes.PhysicalAttack || c.Defense != attributes.Armor)
            player.MarkDirty(PlayerSectionKind.Combat);
        r.MaxHitpoints = attributes.MaxHitpoints;
        r.MaxManapoints = attributes.MaxManapoints;
        c.AttackPower = attributes.PhysicalAttack;
        c.Defense = attributes.Armor;
        // 会话投影是参与期间的血蓝权威；实时换装或切换预设只更新展示上限，不能钳制会话资源。
        if (player.Actions.Count > 0 && player.Actions[0].Participation is not null
            && !player.IsParticipationSessionContainer) return attributes;
        var clampedHitpoints = Math.Min(r.Hitpoints, r.MaxHitpoints);
        var clampedManapoints = Math.Min(r.Manapoints, r.MaxManapoints);
        var reserve = Math.Min(r.JindanMana, FabaoRules.MaxJindanMana(player, r.MaxManapoints));
        // 冻结装配在实际入场时按该波变体截断，编辑中的普通装配不能提前改变余额。
        var stored = player.Actions.Count > 0 && player.Actions[0].FrozenLoadout is not null
            ? r.FabaoMana : FabaoRules.ClampBalance(r.FabaoMana, player.Loadout.FabaoItemId, player.Loadout.FabaoEnhancementLevel, catalog);
        if (r.Hitpoints != clampedHitpoints || r.Manapoints != clampedManapoints || r.JindanMana != reserve || r.FabaoMana != stored)
            player.MarkDirty(PlayerSectionKind.Combat);
        r.FabaoMana = stored;
        r.JindanMana = reserve;
        r.Hitpoints = clampedHitpoints;
        r.Manapoints = clampedManapoints;
        return attributes;
    }
}
