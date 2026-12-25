using System.Text.Json;

namespace Domain.Player;

/// <summary>六维根骨维度标识；功法配表 rootAttribute 字段按此枚举分配六维经验。</summary>
public enum CoreAspectKind : byte
{
    /// <summary>体魄</summary>
    Stamina = 0,
    /// <summary>经脉</summary>
    Meridians = 1,
    /// <summary>力道</summary>
    Attack = 2,
    /// <summary>根骨</summary>
    Bone = 3,
    /// <summary>身法</summary>
    Agility = 4,
    /// <summary>神识</summary>
    Consciousness = 5
}

/// <summary>
/// 六维经验→等级曲线：等级（点数）由 <see cref="Domain.GameData.RealmProgressionCatalog"/> 派生的
/// 3×境界级数点成本表导出（总纲 §3.2.2，一级境界对应三点、相邻修为条线性插值），0 级起算；
/// 与前端 ROOT_CUMULATIVE_EXP 同源。配表缺失时按 0 级计。
/// </summary>
public static class RootAttributeCurve
{
    /// <summary>经验换算六维等级（0~3×境界表长度点；0 经验即 0 级，无基础等级）。</summary>
    public static double LevelFor(double exp, Domain.GameData.RealmProgressionCatalog? catalog)
        => catalog?.RootLevelFor(exp) ?? 0;
    /// <summary>达到指定等级所需的累计经验（查表）。</summary>
    public static double ExpForLevel(double level, Domain.GameData.RealmProgressionCatalog? catalog)
        => catalog?.RootCumulativeExpFor((int)Math.Max(0, Math.Floor(level))) ?? 0;
    /// <summary>level → level+1 点所需经验；已满点返回 0。</summary>
    public static double ExpToNextFor(double level, Domain.GameData.RealmProgressionCatalog? catalog)
        => catalog?.RootExpToNextFor((int)Math.Max(0, Math.Floor(level))) ?? 0;
}

/// <summary>六维等级视图：由经验经境界修为表派生点成本表结算，不持久化。</summary>
public readonly record struct RootAttributeLevels(
    double Stamina, double Meridians, double Attack, double Bone, double Agility, double Consciousness)
{
    /// <summary>六维等级总和，斗法实力匹配的当前口径。</summary>
    public double Total => Stamina + Meridians + Attack + Bone + Agility + Consciousness;

    /// <summary>六维单项最高值（筑基突破任意属性 ≥99 校验用）。</summary>
    public double Max => Math.Max(
        Math.Max(Stamina, Meridians),
        Math.Max(Math.Max(Attack, Bone), Math.Max(Agility, Consciousness)));

    /// <summary>叠加根基百分比增幅（每点 +1%，单项向上取整，总纲 §3.2.4）后的有效六维等级视图。</summary>
    public RootAttributeLevels WithGenjiBonus(int genjiPoints)
    {
        if (genjiPoints <= 0) return this;
        return new RootAttributeLevels(
            Stamina + GenjiRules.ResolveBonusPoints(Stamina, genjiPoints),
            Meridians + GenjiRules.ResolveBonusPoints(Meridians, genjiPoints),
            Attack + GenjiRules.ResolveBonusPoints(Attack, genjiPoints),
            Bone + GenjiRules.ResolveBonusPoints(Bone, genjiPoints),
            Agility + GenjiRules.ResolveBonusPoints(Agility, genjiPoints),
            Consciousness + GenjiRules.ResolveBonusPoints(Consciousness, genjiPoints));
    }
}

/// <summary>
/// 玩家六维根骨：持久化经验值，等级由 <see cref="Levels"/> 经点成本表导出。
/// 初始 0 级（0 经验）：六维加成从零开始，不提供任何出生白送属性。
/// </summary>
public sealed record PlayerCoreAttributes(
    double StaminaExp = 0,
    double MeridiansExp = 0,
    double AttackExp = 0,
    double BoneExp = 0,
    double AgilityExp = 0,
    double ConsciousnessExp = 0)
{
    /// <summary>经验结算为六维等级视图；配表缺失时六维全 0 级。</summary>
    public RootAttributeLevels Levels(Domain.GameData.RealmProgressionCatalog? catalog) => new(
        RootAttributeCurve.LevelFor(StaminaExp, catalog),
        RootAttributeCurve.LevelFor(MeridiansExp, catalog),
        RootAttributeCurve.LevelFor(AttackExp, catalog),
        RootAttributeCurve.LevelFor(BoneExp, catalog),
        RootAttributeCurve.LevelFor(AgilityExp, catalog),
        RootAttributeCurve.LevelFor(ConsciousnessExp, catalog));

    /// <summary>按维度读取累计经验（升级判定用）。</summary>
    public double ExpFor(CoreAspectKind aspect) => aspect switch
    {
        CoreAspectKind.Stamina => StaminaExp,
        CoreAspectKind.Meridians => MeridiansExp,
        CoreAspectKind.Attack => AttackExp,
        CoreAspectKind.Bone => BoneExp,
        CoreAspectKind.Agility => AgilityExp,
        _ => ConsciousnessExp
    };

    /// <summary>返回指定维度累加 amount 后的新记录（值语义不可变更新）。</summary>
    public PlayerCoreAttributes WithAddedExp(CoreAspectKind aspect, double amount) => aspect switch
    {
        CoreAspectKind.Stamina => this with { StaminaExp = StaminaExp + amount },
        CoreAspectKind.Meridians => this with { MeridiansExp = MeridiansExp + amount },
        CoreAspectKind.Attack => this with { AttackExp = AttackExp + amount },
        CoreAspectKind.Bone => this with { BoneExp = BoneExp + amount },
        CoreAspectKind.Agility => this with { AgilityExp = AgilityExp + amount },
        _ => this with { ConsciousnessExp = ConsciousnessExp + amount }
    };
}

/// <summary>技能经验→等级曲线：立方差逐段取整再累加，保持 1 基（习得即 1 级），技能书/残卷按点数注入经验。</summary>
public static class AbilityExpCurve
{
    /// <summary>参悟等级上限。</summary>
    public const double MaxLevel = 127;

    /// <summary>
    /// 累计经验上限（含批量研读的总量）：仅作数域防呆，避免非有限值或荒谬量级落盘；
    /// 实际等级在此上限前早已封顶，不影响任何玩法数值。
    /// </summary>
    public const double MaxBulkExperience = 1e18;

    private static readonly double[] CumulativeExperience = BuildCumulativeExperience();

    private static double[] BuildCumulativeExperience()
    {
        // 下标为已完成的升级段数；累计值不再取整。
        var thresholds = new double[(int)MaxLevel];
        for (var k = 1; k < thresholds.Length; k++)
        {
            var segment = 100d * (k * k * k - (k - 1) * (k - 1) * (k - 1));
            thresholds[k] = thresholds[k - 1] + GameData.GameNumber.Round(segment);
        }
        return thresholds;
    }

    /// <summary>按累计门槛反推已完成段数，习得即 1 级。</summary>
    public static double LevelFor(double exp)
    {
        if (!double.IsFinite(exp) || exp <= 0) return 1;
        var index = Array.BinarySearch(CumulativeExperience, exp);
        return index >= 0 ? index + 1 : ~index;
    }
}

/// <summary>功法/神通装配槽位：技能 ID（可空）与参悟等级；自定义触发条件按功法 ID 挂在 AbilityTriggers，不随槽位走。</summary>
public sealed record PlayerAbilitySlot(string? AbilityId, double Level);
/// <summary>装备槽位记录：配表装备 ID 与强化等级。</summary>
public sealed record PlayerEquipmentSlot(string ItemId, double EnhancementLevel);
/// <summary>装配分段的可持久化文档形态。</summary>
public sealed record PlayerLoadoutDocument(
    PlayerCoreAttributes CoreAttributes,
    IReadOnlyList<PlayerAbilitySlot> AbilitySlots,
    IReadOnlyList<PlayerEquipmentSlot> Equipment,
    IReadOnlyDictionary<string, double>? AbilityExperiences = null,
    IReadOnlyDictionary<string, double>? TechniqueExperiences = null,
    IReadOnlyDictionary<string, JsonElement[]>? AbilityTriggers = null,
    IReadOnlyDictionary<string, JsonElement[]>? ConsumableTriggers = null,
    IReadOnlyList<PlayerLoadoutPreset>? Presets = null,
    string FabaoItemId = "",
    double JindanThreshold = 50,
    double FabaoThreshold = 60,
    bool FabaoEnabled = true,
    int FabaoEnhancementLevel = 0,
    string[]? EquipmentStatOrder = null)
{
    /// <summary>角色全局顺位，不放入可切换的配装预设。</summary>
    public string[] EquipmentStatOrder { get; init; } = EquipmentStatOrder ?? PlayerLoadoutState.CreateDefaultStatOrder();

    /// <summary>离线名片、竞技场等直接读取装配文档，不经过聚合恢复；槽位缓存须与当前经验表对齐。</summary>
    internal PlayerLoadoutDocument WithCurrentAbilityLevels()
    {
        if (AbilityExperiences is not { Count: > 0 } || AbilitySlots is null) return this;
        PlayerAbilitySlot[]? updated = null;
        for (var i = 0; i < AbilitySlots.Count; i++)
        {
            var slot = AbilitySlots[i];
            if (slot?.AbilityId is not { } id || !AbilityExperiences.TryGetValue(id, out var exp)
                || !double.IsFinite(slot.Level) || slot.Level < 1) continue;
            var level = AbilityExpCurve.LevelFor(exp);
            if (level == slot.Level) continue;
            updated ??= AbilitySlots.ToArray();
            updated[i] = slot with { Level = level };
        }
        return updated is null ? this : this with { AbilitySlots = updated };
    }
}

/// <summary>装配分段运行时状态（六维根骨、功法槽位、装备与技能经验）。</summary>
public sealed partial class PlayerLoadoutState
{
    internal static string[] CreateDefaultStatOrder() => [.. DefaultOrder];

    // 同一分片内两条行动同时结算到同一成长源，不在窗口结束后猜测差量。
    private PlayerLoadoutState? _growthOwner;
    internal PlayerLoadoutState? YuanshenGrowthPeer { get; set; }
    internal void ShareGrowth(PlayerLoadoutState owner)
    {
        _growthOwner = owner;
        YuanshenGrowthPeer = owner;
        owner.YuanshenGrowthPeer = this;
        AbilityExperiences = owner.AbilityExperiences;
        TechniqueExperiences = owner.TechniqueExperiences;
        _exportedDocument = null;
        _cachedAbilityExperiencesVersion = _cachedTechniqueExperiencesVersion = -1;
    }

    internal void RefreshAbilityLevel(string id, double level)
    {
        for (var i = 0; i < AbilitySlots.Count; i++)
            if (AbilitySlots[i] is { AbilityId: var current, Level: var before } && current == id && before < level)
                AbilitySlots[i] = new PlayerAbilitySlot(id, level);
    }

    private PlayerCoreAttributes _coreAttributes = new();
    private PlayerLoadoutDocument? _exportedDocument;
    private long _exportedRevision = -1;
    private PlayerAbilitySlot[] _cachedAbilitySlots = [];
    private long _cachedAbilitySlotsVersion = -1;
    private PlayerEquipmentSlot[] _cachedEquipment = [];
    private long _cachedEquipmentVersion = -1;
    private Dictionary<string, double>? _cachedAbilityExperiences;
    private long _cachedAbilityExperiencesVersion = -1;
    private Dictionary<string, double>? _cachedTechniqueExperiences;
    private long _cachedTechniqueExperiencesVersion = -1;
    private Dictionary<string, JsonElement[]>? _cachedAbilityTriggers;
    private long _cachedAbilityTriggersVersion = -1;
    private Dictionary<string, JsonElement[]>? _cachedConsumableTriggers;
    private long _cachedConsumableTriggersVersion = -1;
    private PlayerLoadoutPreset[] _cachedPresets = [];
    private long _cachedPresetsVersion = -1;

    /// <summary>六维根骨经验；等级由境界修为表派生点成本表导出；写入递增版本号（属性解析与装配导出共用输入）。</summary>
    public PlayerCoreAttributes CoreAttributes
    {
        get => _growthOwner?.CoreAttributes ?? _coreAttributes;
        internal set
        {
            if (_growthOwner != null) { _growthOwner.CoreAttributes = value; return; }
            if (_coreAttributes == value) return;
            _coreAttributes = value;
            CoreAttributesVersion = checked(CoreAttributesVersion + 1);
        }
    }

    private long _coreVersion;
    /// <summary>六维经验修订号：属性解析与装配导出的共同输入，写入即单调递增。</summary>
    internal long CoreAttributesVersion { get => _growthOwner?.CoreAttributesVersion ?? _coreVersion; private set => _coreVersion = value; }

    /// <summary>功法装配槽位（至多 4 槽，槽位可空）；写入递增版本号供导出缓存失效检测。</summary>
    public VersionedList<PlayerAbilitySlot> AbilitySlots { get; } = new();
    /// <summary>已穿戴装备槽位列表；写入递增版本号（属性解析与装配导出共用输入）。</summary>
    public VersionedList<PlayerEquipmentSlot> Equipment { get; } = new();
    /// <summary>已习得技能的累计经验，键为 ability ID；等级由 AbilityExpCurve 导出；写入递增版本号。</summary>
    public VersionedDictionary<AbilityId, double> AbilityExperiences { get; private set; } = new();
    /// <summary>七技艺的累计经验，键为 TechniqueId；等级经技艺曲线（修为曲线前 30 级线性削减）逐段推进导出；写入递增版本号。</summary>
    public VersionedDictionary<string, double> TechniqueExperiences { get; private set; } = new();
    /// <summary>功法自定义触发条件，键为 ability ID 字符串；跟随功法而非装配槽位，写入递增版本号。</summary>
    public VersionedDictionary<string, JsonElement[]> AbilityTriggers { get; } = new();
    /// <summary>消耗品自定义触发条件，键为物品 ID 字符串；覆盖配表 consumable.triggers 出厂默认，
    /// 与功法触发条件同构（键存在即覆盖，空数组 = 显式无条件恒可用）。</summary>
    public VersionedDictionary<string, JsonElement[]> ConsumableTriggers { get; } = new();
    /// <summary>角色私有的命名配装，不参与属性计算。</summary>
    public VersionedList<PlayerLoadoutPreset> Presets { get; } = new();

    /// <summary>装配文档导出修订号：槽位/装备/技能经验/技艺经验/触发条件/六维任一写入严格增大。</summary>
    internal long ExportRevision =>
        AbilitySlots.Version + Equipment.Version + AbilityExperiences.Version + TechniqueExperiences.Version
        + AbilityTriggers.Version + ConsumableTriggers.Version + Presets.Version + CoreAttributesVersion + FabaoVersion;

    /// <summary>导出可持久化装配文档；触发条件 JSON 做防御性深拷贝。
    /// 修订号未变时直接复用上轮文档（位级一致），仅在装配变更时才重新克隆触发器与字典。</summary>
    /// <returns>装配分段快照文档。</returns>
    public PlayerLoadoutDocument Export()
    {
        if (_exportedDocument is { } cached && _exportedRevision == ExportRevision) return cached;
        if (_cachedAbilitySlotsVersion != AbilitySlots.Version)
        {
            _cachedAbilitySlots = AbilitySlots.ToArray();
            _cachedAbilitySlotsVersion = AbilitySlots.Version;
        }
        if (_cachedEquipmentVersion != Equipment.Version)
        {
            _cachedEquipment = Equipment.ToArray();
            _cachedEquipmentVersion = Equipment.Version;
        }
        if (_cachedAbilityExperiencesVersion != AbilityExperiences.Version)
        {
            if (AbilityExperiences.Count == 0) _cachedAbilityExperiences = null;
            else
            {
                var map = new Dictionary<string, double>(AbilityExperiences.Count, StringComparer.Ordinal);
                foreach (var (id, exp) in AbilityExperiences) map[id.Value] = exp;
                _cachedAbilityExperiences = map;
            }
            _cachedAbilityExperiencesVersion = AbilityExperiences.Version;
        }
        if (_cachedTechniqueExperiencesVersion != TechniqueExperiences.Version)
        {
            if (TechniqueExperiences.Count == 0) _cachedTechniqueExperiences = null;
            else
            {
                var map = new Dictionary<string, double>(TechniqueExperiences.Count, StringComparer.Ordinal);
                foreach (var (id, exp) in TechniqueExperiences) map[id] = exp;
                _cachedTechniqueExperiences = map;
            }
            _cachedTechniqueExperiencesVersion = TechniqueExperiences.Version;
        }
        if (_cachedAbilityTriggersVersion != AbilityTriggers.Version)
        {
            _cachedAbilityTriggers = PlayerAggregate.CloneTriggerMap(AbilityTriggers);
            _cachedAbilityTriggersVersion = AbilityTriggers.Version;
        }
        if (_cachedConsumableTriggersVersion != ConsumableTriggers.Version)
        {
            _cachedConsumableTriggers = PlayerAggregate.CloneTriggerMap(ConsumableTriggers);
            _cachedConsumableTriggersVersion = ConsumableTriggers.Version;
        }
        if (_cachedPresetsVersion != Presets.Version)
        {
            _cachedPresets = Presets.ToArray();
            _cachedPresetsVersion = Presets.Version;
        }
        var document = new PlayerLoadoutDocument(CoreAttributes,
            _cachedAbilitySlots,
            _cachedEquipment,
            _cachedAbilityExperiences,
            _cachedTechniqueExperiences,
            _cachedAbilityTriggers,
            _cachedConsumableTriggers,
            _cachedPresets, FabaoItemId, JindanThreshold, FabaoThreshold, FabaoEnabled, FabaoEnhancementLevel, EquipmentStatOrder);
        _exportedDocument = document;
        _exportedRevision = ExportRevision;
        return document;
    }

    /// <summary>从持久化文档恢复装配状态；结构与数值不满足不变量时抛出 InvalidArgument。</summary>
    /// <param name="document">装配快照文档。</param>
    /// <param name="clearMissingCollections">回滚完整快照时为 true：文档中为 null 的经验/配装集合同步清空。</param>
    internal void Restore(PlayerLoadoutDocument document, bool clearMissingCollections = false)
    {
        ArgumentNullException.ThrowIfNull(document);
        var core = document.CoreAttributes;
        if (!FabaoRules.IsValidConfiguration(document.FabaoItemId, document.JindanThreshold, document.FabaoThreshold, document.FabaoEnhancementLevel)
            || core is null || document.AbilitySlots is null || document.Equipment is null
            || new[] { core.StaminaExp, core.MeridiansExp, core.AttackExp, core.BoneExp, core.AgilityExp, core.ConsciousnessExp }
                .Any(value => !double.IsFinite(value) || value < 0)
            || document.AbilitySlots.Any(slot => slot is null || !double.IsFinite(slot.Level) || slot.Level < 1)
            || document.Equipment.Any(item => item is null || string.IsNullOrWhiteSpace(item.ItemId)
                || !double.IsFinite(item.EnhancementLevel) || item.EnhancementLevel < 0)
            || (document.AbilityExperiences?.Any(pair => string.IsNullOrWhiteSpace(pair.Key)
                || !double.IsFinite(pair.Value) || pair.Value < 0) ?? false)
            || (document.TechniqueExperiences?.Any(pair => !Domain.GameData.TechniqueCatalog.IsKnown(pair.Key)
                || !double.IsFinite(pair.Value) || pair.Value < 0) ?? false)
            || (document.AbilityTriggers?.Any(pair => string.IsNullOrWhiteSpace(pair.Key) || pair.Value is null
                || pair.Value.Any(trigger => trigger.ValueKind != JsonValueKind.Object)) ?? false)
            || (document.ConsumableTriggers?.Any(pair => string.IsNullOrWhiteSpace(pair.Key) || pair.Value is null
                || pair.Value.Any(trigger => trigger.ValueKind != JsonValueKind.Object)) ?? false))
            throw new DomainException(DomainErrorCode.InvalidArgument, "装配快照无效。");
        SetEquipmentStatOrder(document.EquipmentStatOrder);
        SetFabao(document.FabaoItemId, document.JindanThreshold, document.FabaoThreshold, document.FabaoEnabled, document.FabaoEnhancementLevel);
        CoreAttributes = core;
        AbilitySlots.Clear();
        AbilitySlots.AddRange(document.AbilitySlots);
        Equipment.Clear();
        Equipment.AddRange(document.Equipment);
        // 功法参悟经验与技艺经验同语义：只在文档显式携带时覆盖；
        // 槽位装配替换（ReplaceCombatSlots）构造的局部文档不抹除既有累计。
        if (document.AbilityExperiences is not null)
        {
            AbilityExperiences.Clear();
            foreach (var pair in document.AbilityExperiences)
                AbilityExperiences[new AbilityId(pair.Key)] = pair.Value;
        }
        else if (clearMissingCollections)
        {
            AbilityExperiences.Clear();
        }
        // 装配槽位等级与已参悟等级严格对齐（防止客户端同步滞后或旧快照不同步）。
        for (var i = 0; i < AbilitySlots.Count; i++)
        {
            var slot = AbilitySlots[i];
            if (slot.AbilityId is { } abilityIdText
                && AbilityExperiences.TryGetValue(new AbilityId(abilityIdText), out var exp) && exp > 0)
            {
                var learnedLevel = AbilityExpCurve.LevelFor(exp);
                if (slot.Level != learnedLevel)
                    AbilitySlots[i] = new PlayerAbilitySlot(slot.AbilityId, learnedLevel);
            }
        }
        // 技艺经验只在文档显式携带时覆盖：槽位装配替换（ReplaceCombatSlots）构造的局部文档不抹除既有技艺累计。
        if (document.TechniqueExperiences is not null)
        {
            TechniqueExperiences.Clear();
            foreach (var pair in document.TechniqueExperiences)
                TechniqueExperiences[pair.Key] = pair.Value;
        }
        else if (clearMissingCollections)
        {
            TechniqueExperiences.Clear();
        }
        // 触发条件是全量配置项而非累计值：无论文档是否显式携带都覆盖（缺省即清空）。
        AbilityTriggers.Clear();
        if (document.AbilityTriggers is not null)
        {
            foreach (var pair in document.AbilityTriggers)
                AbilityTriggers[pair.Key] = pair.Value.Select(trigger => trigger.Clone()).ToArray();
        }
        ConsumableTriggers.Clear();
        if (document.ConsumableTriggers is not null)
        {
            foreach (var pair in document.ConsumableTriggers)
                ConsumableTriggers[pair.Key] = pair.Value.Select(trigger => trigger.Clone()).ToArray();
        }
        // 实时装配替换只提交槽位，不能覆盖已保存的配装。
        if (document.Presets is not null)
        {
            Presets.Clear();
            Presets.AddRange(document.Presets);
        }
        else if (clearMissingCollections)
        {
            Presets.Clear();
        }
    }

    /// <summary>分段回滚检查点专用：把装配各输入源修订号写回备份值；调用方须先把内容恢复到与版本一致的状态。</summary>
    internal void RestoreRevisionCounters(long coreAttributesVersion, long abilitySlotsVersion, long equipmentVersion,
        long abilityExperiencesVersion, long techniqueExperiencesVersion = 0, long abilityTriggersVersion = 0,
        long consumableTriggersVersion = 0, long presetsVersion = 0, long fabaoVersion = 0)
    {
        CoreAttributesVersion = coreAttributesVersion;
        AbilitySlots.RestoreVersion(abilitySlotsVersion);
        Equipment.RestoreVersion(equipmentVersion);
        AbilityExperiences.RestoreVersion(abilityExperiencesVersion);
        TechniqueExperiences.RestoreVersion(techniqueExperiencesVersion);
        AbilityTriggers.RestoreVersion(abilityTriggersVersion);
        ConsumableTriggers.RestoreVersion(consumableTriggersVersion);
        Presets.RestoreVersion(presetsVersion);
        FabaoVersion = fabaoVersion;
        _exportedDocument = null;
    }
}

/// <summary>玩家聚合的功法习得与装配分部。</summary>
public sealed partial class PlayerAggregate
{
    /// <summary>习得功法并登记到装配；首次习得时自动初始化 4 个空装配槽位。</summary>
    /// <param name="abilityId">待习得的功法/神通 ID。</param>
    public void LearnAbility(AbilityId abilityId)
    {
        if (!abilityId.IsValid || Loadout.LearnedAbilities.Contains(abilityId))
            throw new DomainException(DomainErrorCode.InvalidArgument, "功法无效或已习得。");
        Loadout.LearnedAbilities.Add(abilityId);
        if (Loadout.AbilitySlots.Count == 0)
            Loadout.AbilitySlots.AddRange(Enumerable.Range(0, 4).Select(_ => new PlayerAbilitySlot(null, 1)));
        Touch(PlayerSectionKind.Loadout);
    }

    /// <summary>已习得技能的参悟等级，由技能经验经逐段取整经验表导出；未习得按 1 级计。</summary>
    public double AbilityLevelFor(AbilityId abilityId)
        => Loadout.AbilityExperiences.TryGetValue(abilityId, out var exp) ? AbilityExpCurve.LevelFor(exp) : 1;

    /// <summary>单次单本注入上限：一本秘籍/残卷的经验点数量级远低于此。</summary>
    private const double MaxSingleGrantExperience = 1_000_000;

    /// <summary>
    /// 为已习得技能注入参悟经验；秘籍复读与残卷研读的点数由宿主按配表决定。
    /// 适用于单本结算；批量研读必须走 <see cref="GrantAbilityExperienceTotal"/>，不得按本数循环调用。
    /// </summary>
    public void GrantAbilityExperience(AbilityId abilityId, double experience, DateTimeOffset? occurredAt = null)
    {
        if (!double.IsFinite(experience) || experience <= 0 || experience > MaxSingleGrantExperience)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能经验无效。");
        GrantAbilityExperienceTotal(abilityId, experience, occurredAt);
    }

    /// <summary>
    /// 批量研读的总量注入：与逐本调用等价，但全程只结算一次。
    /// 等级只由累计经验经逐段取整经验表派生，因此 `N × 单本经验` 与 N 次单本注入得到相同的经验总量与最终等级；
    /// 唯一差异是日志账本由多条逐级跃迁折叠为一条 `起始等级 → 最终等级`。
    /// 复杂度 O(1)：批量数量由客户端提供，绝不允许进入循环或决定迭代规模。
    /// </summary>
    /// <param name="abilityId">已习得功法 ID。</param>
    /// <param name="totalExperience">本批合计经验点数（本数 × 单本经验）。</param>
    /// <param name="occurredAt">显式业务发生时刻；缺省按 <see cref="LastSimulatedAt"/> 记账。</param>
    public void GrantAbilityExperienceTotal(AbilityId abilityId, double totalExperience, DateTimeOffset? occurredAt = null)
    {
        if (!abilityId.IsValid || !Loadout.LearnedAbilities.Contains(abilityId))
            throw new DomainException(DomainErrorCode.InvalidArgument, "尚未习得该功法，无法参悟。");
        if (!double.IsFinite(totalExperience) || totalExperience <= 0
            || totalExperience > AbilityExpCurve.MaxBulkExperience)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技能经验无效。");
        var previousExp = Loadout.AbilityExperiences.TryGetValue(abilityId, out var stored) ? stored : 0;
        var nextExp = previousExp + totalExperience;
        if (!double.IsFinite(nextExp)) nextExp = AbilityExpCurve.MaxBulkExperience;
        Loadout.AbilityExperiences[abilityId] = nextExp;
        var levelBefore = AbilityExpCurve.LevelFor(previousExp);
        var levelAfter = AbilityExpCurve.LevelFor(nextExp);
        if (levelAfter > levelBefore)
        {
            for (var i = 0; i < Loadout.AbilitySlots.Count; i++)
            {
                var slot = Loadout.AbilitySlots[i];
                if (slot.AbilityId == abilityId.Value && slot.Level < levelAfter)
                    Loadout.AbilitySlots[i] = new PlayerAbilitySlot(slot.AbilityId, levelAfter);
            }
        }
        // 功法经验与参悟升级计入行动统计账本（ability 级 LevelUp，TargetId 为功法 ID）。
        var headId = _actions.Count > 0 ? _actions[0].Id : (Guid?)null;
        var abilityIdValue = abilityId.Value;
        var recordedAtUnix = Math.Max(
            LastSimulatedAt.ToUnixTimeMilliseconds(),
            (occurredAt ?? LastSimulatedAt).ToUnixTimeMilliseconds()) / 1000d;
        RecordStats(headId, recordedAtUnix, new PlayerStatsDelta
        {
            AbilityId = abilityIdValue,
            AbilityExperience = totalExperience,
            LevelUp = levelAfter > levelBefore
                ? new PlayerReportLevelUp("ability", abilityIdValue, levelBefore, levelAfter) : null
        });
        Touch(PlayerSectionKind.Loadout);
    }

    /// <summary>技艺当前等级：由累计经验经技艺曲线（修为曲线前 30 级线性削减）逐段推进导出；未接触按 0 级计。</summary>
    public double TechniqueLevelFor(string techniqueId, Domain.GameData.GameDataCatalog? gameData)
        => Domain.GameData.TechniqueCatalog.LevelFor(
            Loadout.TechniqueExperiences.TryGetValue(techniqueId, out var exp) ? exp : 0,
            gameData?.RealmProgression);

    /// <summary>
    /// 授予技艺累计经验并同步等级跃迁账本（kind "technique"）；
    /// 经验量为当次行动的基础耗时（强化行动按当次实际基础耗时），与既有收益通道同一记账口径。
    /// </summary>
    /// <param name="techniqueId">技艺标识（七技艺之一）。</param>
    /// <param name="experience">本批次入账的累计经验量。</param>
    /// <param name="gameData">配表（提供技艺经验曲线所复用的境界修为段表；缺失时经验照记但等级停在 0）。</param>
    public void GrantTechniqueExperience(string techniqueId, double experience, Domain.GameData.GameDataCatalog? gameData)
    {
        if (!Domain.GameData.TechniqueCatalog.IsKnown(techniqueId))
            throw new DomainException(DomainErrorCode.InvalidArgument, "技艺标识无效。");
        if (!double.IsFinite(experience) || experience <= 0 || experience > 1_000_000)
            throw new DomainException(DomainErrorCode.InvalidArgument, "技艺经验无效。");
        var progression = gameData?.RealmProgression;
        var previousExp = Loadout.TechniqueExperiences.TryGetValue(techniqueId, out var stored) ? stored : 0;
        var nextExp = previousExp + experience;
        Loadout.TechniqueExperiences[techniqueId] = nextExp;
        // 技艺经验按 60% 取整伴生底蕴（其余 60% 感悟由行动结算管线以 item.ganwu 发放）。
        var foundationGain = Domain.GameData.TechniqueCatalog.ComputeTechniqueFoundationGain(experience);
        Progression.Foundation += foundationGain;
        var levelBefore = Domain.GameData.TechniqueCatalog.LevelFor(previousExp, progression);
        var levelAfter = Domain.GameData.TechniqueCatalog.LevelFor(nextExp, progression);
        // 技艺经验、等额底蕴与升段计入行动统计账本（technique 级 LevelUp，TargetId 为技艺 ID）。
        var headId = _actions.Count > 0 ? _actions[0].Id : (Guid?)null;
        RecordStats(headId, LastSimulatedAt.ToUnixTimeMilliseconds() / 1000d, new PlayerStatsDelta
        {
            Foundation = foundationGain,
            TechniqueId = techniqueId,
            TechniqueExperience = experience,
            LevelUp = levelAfter > levelBefore
                ? new PlayerReportLevelUp("technique", techniqueId, levelBefore, levelAfter) : null
        });
        Touch(PlayerSectionKind.Loadout);
        Touch(PlayerSectionKind.Progression);
    }

    /// <summary>装配不授予功法或属性成长，只修改已授权的槽位配置与功法触发条件。</summary>
    /// <param name="abilities">权威功法槽位列表（至多 4 槽）。</param>
    /// <param name="equipment">权威装备槽位列表。</param>
    /// <param name="abilityTriggers">功法触发条件全量 map（键为已习得功法 ID）；null 表示保持既有自定义条件不变。</param>
    /// <param name="consumableTriggers">消耗品触发条件全量 map（键为配表消耗品 ID）；null 表示保持既有自定义条件不变。</param>
    public void ReplaceCombatSlots(IReadOnlyList<PlayerAbilitySlot> abilities, IReadOnlyList<PlayerEquipmentSlot> equipment,
        IReadOnlyDictionary<string, JsonElement[]>? abilityTriggers = null,
        IReadOnlyDictionary<string, JsonElement[]>? consumableTriggers = null)
    {
        if (abilities is null || equipment is null
            || abilities.Any(slot => slot is null || !double.IsFinite(slot.Level) || slot.Level < 1)
            || equipment.Any(item => item is null || string.IsNullOrWhiteSpace(item.ItemId)
                || !double.IsFinite(item.EnhancementLevel) || item.EnhancementLevel < 0)
            || (abilityTriggers?.Any(pair => string.IsNullOrWhiteSpace(pair.Key) || pair.Value is null
                || pair.Value.Any(trigger => trigger.ValueKind != JsonValueKind.Object)) ?? false)
            || (consumableTriggers?.Any(pair => string.IsNullOrWhiteSpace(pair.Key) || pair.Value is null
                || pair.Value.Any(trigger => trigger.ValueKind != JsonValueKind.Object)) ?? false))
            throw new DomainException(DomainErrorCode.InvalidArgument, "装配快照无效。");
        PlayerLoadoutPresets.PreserveUnidentifiedWaves(this);
        Loadout.AbilitySlots.Clear();
        Loadout.AbilitySlots.AddRange(abilities);
        for (var i = 0; i < Loadout.AbilitySlots.Count; i++)
        {
            var slot = Loadout.AbilitySlots[i];
            if (slot.AbilityId is { } abilityIdText
                && Loadout.AbilityExperiences.TryGetValue(new AbilityId(abilityIdText), out var exp) && exp > 0)
            {
                var learnedLevel = AbilityExpCurve.LevelFor(exp);
                if (slot.Level != learnedLevel)
                    Loadout.AbilitySlots[i] = new PlayerAbilitySlot(slot.AbilityId, learnedLevel);
            }
        }
        Loadout.Equipment.Clear();
        Loadout.Equipment.AddRange(equipment);
        if (abilityTriggers is not null)
        {
            Loadout.AbilityTriggers.Clear();
            foreach (var pair in abilityTriggers)
                Loadout.AbilityTriggers[pair.Key] = pair.Value.Select(trigger => trigger.Clone()).ToArray();
        }
        if (consumableTriggers is not null)
        {
            Loadout.ConsumableTriggers.Clear();
            foreach (var pair in consumableTriggers)
                Loadout.ConsumableTriggers[pair.Key] = pair.Value.Select(trigger => trigger.Clone()).ToArray();
        }
        Loadout.EquippedItemIds.Clear();
        Loadout.EquippedItemIds.AddRange(equipment.Select(item => new ItemId(item.ItemId)));
        // 主动术法槽装入符箓时，自动清空普通自动使用栏中的同名符箓槽位（全栏同名互斥）。
        var settingsCleared = false;
        for (var i = 1; i < abilities.Count; i++)
        {
            var slotId = abilities[i].AbilityId;
            if (slotId is null || !slotId.StartsWith("item.", StringComparison.Ordinal)) continue;
            var maxClearedCooldown = 0d;
            for (var s = 0; s < Settings.AutoUseSlots.Count; s++)
            {
                var autoSlot = Settings.AutoUseSlots[s];
                if (!string.Equals(autoSlot.ItemId, slotId, StringComparison.Ordinal)) continue;
                if (autoSlot.CooldownUntilUnixSeconds > maxClearedCooldown)
                    maxClearedCooldown = autoSlot.CooldownUntilUnixSeconds;
                Settings.AutoUseSlots[s] = autoSlot with
                {
                    ItemId = null,
                    Enabled = false,
                    ConsumableEffectPoints = 0,
                    RemainingDurationSeconds = 0
                };
                settingsCleared = true;
            }
            if (maxClearedCooldown > Combat.TalismanCooldowns.GetValueOrDefault(slotId))
                Combat.TalismanCooldowns[slotId] = maxClearedCooldown;
        }
        if (settingsCleared) Touch(PlayerSectionKind.Settings);
        Touch(PlayerSectionKind.Loadout);
        Touch(PlayerSectionKind.Combat);
    }

    /// <summary>当玩家未装配「符法·天命」时，自动清退主动术法槽内已装配的符箓物品。</summary>
    public bool ReconcileTalismanAbilitySlots()
    {
        if (Domain.Combat.CombatTraitRules.CanEquipTalismanInAbilitySlot(Progression.TraitIds))
            return false;
        var changed = false;
        for (var i = 1; i < Loadout.AbilitySlots.Count; i++)
        {
            var id = Loadout.AbilitySlots[i].AbilityId;
            if (id is null || !id.StartsWith("item.", StringComparison.Ordinal)) continue;
            if (!changed) PlayerLoadoutPresets.PreserveUnidentifiedWaves(this);
            Loadout.AbilitySlots[i] = new PlayerAbilitySlot(null, 1);
            changed = true;
        }
        if (changed)
        {
            Touch(PlayerSectionKind.Loadout);
            Touch(PlayerSectionKind.Combat);
        }
        return changed;
    }
}
