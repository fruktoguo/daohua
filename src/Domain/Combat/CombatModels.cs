using Domain.GameData;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Domain.Combat;

/// <summary>战斗伤害类型划分</summary>
public enum CombatDamageKind : byte
{
    /// <summary>肉身物理打击</summary>
    Physical = 0,
    /// <summary>玄门道法神通打击</summary>
    Spell = 1,
    /// <summary>跳过常规增减伤链的真实伤害。</summary>
    True = 2
}

/// <summary>
/// 战斗阵营标识（正交于单位身份）：PVE 中 SideA 为己方/玩家侧、SideB 为敌方/怪物侧；
/// PVP 对称斗法中 SideA 与 SideB 地位完全平等，两侧单位均可为玩家。
/// </summary>
public enum CombatSide : byte
{
    /// <summary>甲侧阵营（PVE 友方 / PVP 甲方）。</summary>
    SideA = 0,
    /// <summary>乙侧阵营（PVE 敌方 / PVP 乙方）。</summary>
    SideB = 1
}

/// <summary>
/// 战斗单位身份类别（正交于阵营与单位 ID 前缀）：玩家、妖兽怪物或召唤物。
/// 触发器 is-player/has-player/is-summon/has-summon 与统计簿分类一律以本枚举为唯一真源。
/// </summary>
public enum CombatantKind : byte
{
    /// <summary>修士玩家（含组队队友与 PVP 斗法玩家镜像）。</summary>
    Player = 0,
    /// <summary>妖兽怪物（含普通、精英与妖王）。</summary>
    Monster = 1,
    /// <summary>召唤物单位。</summary>
    Summon = 2
}

/// <summary>
/// 组队讨伐的复活时机策略（总纲 §7.9.4.1）：倒地读条走完后是否立刻起身，由成员自设策略裁决。
/// 策略只在组队会话内生效——单人战斗恒为 <see cref="Immediate"/>。
/// </summary>
public enum CombatRespawnPolicy : byte
{
    /// <summary>直接复活：读条走完立即满血起身（缺省值，与既有行为逐位一致）。</summary>
    Immediate = 0,
    /// <summary>全员就绪：全部队友均存活或尚在复活读条中（可复活）时才起身。</summary>
    AllAlliesReady = 1,
    /// <summary>指定队友存活：仅当指定队友本人处于存活状态时才起身。</summary>
    TargetAllyAlive = 2
}

/// <summary>攻击携带的五行属性；无属性攻击跳过五行减免。</summary>
public enum CombatElement : byte
{
    /// <summary>无属性。</summary>
    None,
    /// <summary>金属性。</summary>
    Metal,
    /// <summary>木属性。</summary>
    Wood,
    /// <summary>水属性。</summary>
    Water,
    /// <summary>火属性。</summary>
    Fire,
    /// <summary>土属性。</summary>
    Earth
}

/// <summary>战斗最终胜负裁决状态</summary>
public enum CombatOutcome : byte
{
    /// <summary>战斗仍在持续交锋中</summary>
    Running = 0,
    /// <summary>玩家击败敌人获胜</summary>
    PlayerWon = 1,
    /// <summary>敌人击溃玩家获胜</summary>
    EnemyWon = 2,
    /// <summary>双方同归于尽或超时平局</summary>
    Draw = 3
}

/// <summary>
/// 战斗单位静态属性规格；玩家与怪物共用同一套同构属性池。
/// 所有属性计算统一使用 double 精度。
/// </summary>
public sealed record CombatantStats(
    double MaxHitpoints,
    double AttackPower,
    double Defense,
    double AttackIntervalSeconds,
    double Accuracy = 1,
    double Evasion = 0,
    CombatDamageKind DamageKind = CombatDamageKind.Physical)
{
    /// <summary>术法攻击（术法技能结算共用；普攻永远是 100% 物理攻击力）。</summary>
    public double SpellAttack { get; init; }
    /// <summary>灵力上限；敌方技能耗蓝与玩家吟唱共用同构资源池。</summary>
    public double MaxManapoints { get; init; }
    /// <summary>法术抗性点数（Spell 伤害的主抗性池）。</summary>
    public double MagicResistance { get; init; }
    /// <summary>攻击时的减伤基数：本单位等级对应的期望玩家护甲，物理和术法共用。</summary>
    public double ResistanceBase { get; init; } = 1;
    /// <summary>暴击点数（与目标暴击抗性对抗决定暴击概率）。</summary>
    public double Critical { get; init; }
    /// <summary>暴击抗性点数（降低被暴击概率）。</summary>
    public double CriticalResistance { get; init; }
    /// <summary>暴击伤害点数（Linear：暴击倍率 = 1+点数/100；基础自带 50 点即 150%，境界成长注入同通道）。</summary>
    public double CriticalDamagePoints { get; init; } = CombatGrowthCurve.CriticalDamageBasePoints;
    /// <summary>破防威力点数（与招架结算对抗；胜出时削弱目标闪避与抗性）。</summary>
    public double BreakPower { get; init; }
    /// <summary>招架结算点数（与破防威力对抗；胜出时提升自身闪避与抗性）。</summary>
    public double ParryResolve { get; init; }
    /// <summary>攻击五行属性；None 时跳过五行增减伤匹配。</summary>
    public CombatElement Element { get; init; }

    // ── 增减伤点数（总纲第七篇 §7.7.5：增伤 Linear / 减伤 NonLinear，100 点 = 100%）──
    /// <summary>物理增伤点数（Linear：作用于物理大类伤害的攻方乘区）。</summary>
    public double PhysicalDamageBonusPoints { get; init; }
    /// <summary>法术增伤点数（Linear：作用于术法大类伤害的攻方乘区）。</summary>
    public double SpellDamageBonusPoints { get; init; }
    /// <summary>金系增伤点数（攻击携带金元素时生效）。</summary>
    public double MetalDamageBonusPoints { get; init; }
    /// <summary>木系增伤点数。</summary>
    public double WoodDamageBonusPoints { get; init; }
    /// <summary>水系增伤点数。</summary>
    public double WaterDamageBonusPoints { get; init; }
    /// <summary>火系增伤点数。</summary>
    public double FireDamageBonusPoints { get; init; }
    /// <summary>土系增伤点数。</summary>
    public double EarthDamageBonusPoints { get; init; }
    /// <summary>总增伤点数（Linear：任意伤害通用攻方乘区）。</summary>
    public double TotalDamageBonusPoints { get; init; }
    /// <summary>普攻增幅点数（Linear：普攻与带「普通攻击」tag 技能的增伤修饰）。</summary>
    public double BasicAttackBonusPoints { get; init; }
    /// <summary>技能增幅点数（Linear：不带「普通攻击」tag 技能的增伤修饰）。</summary>
    public double SkillBonusPoints { get; init; }
    /// <summary>符箓伤害增幅点数（Linear：仅作用于造成直接伤害的符箓打击，抗性减伤前并入原始威力）。</summary>
    public double TalismanDamageBonusPoints { get; init; }
    /// <summary>阵法伤害增幅点数（Linear：仅作用于造成直接伤害的阵盘效果，抗性减伤前并入原始威力）。</summary>
    public double FormationDamageBonusPoints { get; init; }
    /// <summary>物理减伤点数（NonLinear：守方承受物理伤害的收敛减伤）。</summary>
    public double PhysicalDamageReductionPoints { get; init; }
    /// <summary>法术减伤点数。</summary>
    public double SpellDamageReductionPoints { get; init; }
    /// <summary>金系减伤点数（承受金元素攻击时生效）。</summary>
    public double MetalDamageReductionPoints { get; init; }
    /// <summary>木系减伤点数。</summary>
    public double WoodDamageReductionPoints { get; init; }
    /// <summary>水系减伤点数。</summary>
    public double WaterDamageReductionPoints { get; init; }
    /// <summary>火系减伤点数。</summary>
    public double FireDamageReductionPoints { get; init; }
    /// <summary>土系减伤点数。</summary>
    public double EarthDamageReductionPoints { get; init; }
    /// <summary>总减伤/免伤点数（NonLinear：末位收口，负点反向增伤）。</summary>
    public double DamageAbsorptionPoints { get; init; }

    // ── 固定伤害增减点数（总纲第七篇 §7.7.1 第六层：末位固定点数直加直减）──
    /// <summary>固定伤害提升（末位通用固定增伤，不吃抗性与增幅）。</summary>
    public double FixedDamageBonus { get; init; }
    /// <summary>固定伤害减免（末位通用固定减伤，最低截断为 0）。</summary>
    public double FixedDamageReduction { get; init; }
    /// <summary>固定物理伤害提升（末位物理固定增伤）。</summary>
    public double FixedPhysicalDamageBonus { get; init; }
    /// <summary>固定物理伤害减免（末位物理固定减伤）。</summary>
    public double FixedPhysicalDamageReduction { get; init; }
    /// <summary>固定法术伤害提升（末位术法固定增伤）。</summary>
    public double FixedSpellDamageBonus { get; init; }
    /// <summary>固定法术伤害减免（末位术法固定减伤）。</summary>
    public double FixedSpellDamageReduction { get; init; }

    // ── 特殊属性点数（总纲第七篇 §7.7.5 特殊属性清单）──
    /// <summary>攻击速度点数（NonLinear：仅缩短普攻读条时间）。</summary>
    public double AttackSpeedPoints { get; init; }
    /// <summary>行动速度点数（NonLinear：缩短全部读条时间；普攻上与攻速乘算双重除数）。</summary>
    public double ActionSpeedPoints { get; init; }
    /// <summary>消耗品冷却缩减（独立于技能冷却）点数。</summary>
    public double ConsumableCooldownReductionPoints { get; init; }
    /// <summary>消耗品增效点数。</summary>
    public double ConsumableEffectPoints { get; init; }
    /// <summary>消耗品免耗概率点数。</summary>
    public double ConsumableSavePoints { get; init; }
    /// <summary>冷却缩减点数（NonLinear：缩短全部冷却时间）。</summary>
    public double CooldownReductionPoints { get; init; }
    /// <summary>威胁增幅点数（Linear：有效威胁 = 累计威胁 ×(1+点数/100)）。</summary>
    public double ThreatBonusPoints { get; init; }
    /// <summary>每 5 秒结算点的气血回复量（战斗内按 5 秒网格确定性结算，与脱战回复同口径）。</summary>
    public double HpRegen { get; init; }
    /// <summary>每 5 秒结算点的灵力回复量。</summary>
    public double MpRegen { get; init; }
    /// <summary>反应效果参数包（汲取/反弹等衍生效果强度）；由钩子管线在攻击结算中读取。</summary>
    public CombatEffectProfile Effects { get; init; } = CombatEffectProfile.Empty;
    /// <summary>特质 ID 集合（trait.*，总纲 §7.12）：条件触发型特质的判定载体；面板字段，快照恢复时随模板重建。</summary>
    public IReadOnlyList<string>? Traits { get; init; }
    /// <summary>随面板携带的特质等级，缺省等级为 1。</summary>
    public IReadOnlyDictionary<string, int>? TraitLevels { get; init; }
    /// <summary>穿戴装备提供的战内机制被动标记位（恶雷/坚决/星陨/青冥剑意）。</summary>
    public EquipmentPassives EquipmentPassives { get; init; }

    /// <summary>
    /// 战斗经验对抗池取值（总纲 §7.7.6）：玩家侧由 Progression.CombatExperience 注入，
    /// 怪物侧按配表 level 经 RealmProgressionCatalog.CumulativeExpFor 派生，斗法镜像随冻结面板携带。
    /// </summary>
    public double CombatExperience { get; init; }

    /// <summary>校验属性面板全部字段满足有限性与取值域不变量；非法时抛出 InvalidArgument。</summary>
    internal void Validate()
    {
        double[] nonnegative = [AttackPower, SpellAttack, MaxManapoints, Defense, Accuracy, Evasion, MagicResistance,
            Critical, CriticalResistance, BreakPower, ParryResolve, HpRegen, MpRegen, CombatExperience];
        double[] finite = [DamageAbsorptionPoints, ThreatBonusPoints,
            PhysicalDamageBonusPoints, SpellDamageBonusPoints, TotalDamageBonusPoints,
            BasicAttackBonusPoints, SkillBonusPoints,
            TalismanDamageBonusPoints, FormationDamageBonusPoints,
            PhysicalDamageReductionPoints, SpellDamageReductionPoints,
            MetalDamageBonusPoints, WoodDamageBonusPoints, WaterDamageBonusPoints,
            FireDamageBonusPoints, EarthDamageBonusPoints,
            MetalDamageReductionPoints, WoodDamageReductionPoints, WaterDamageReductionPoints,
            FireDamageReductionPoints, EarthDamageReductionPoints,
            FixedDamageBonus, FixedDamageReduction,
            FixedPhysicalDamageBonus, FixedPhysicalDamageReduction,
            FixedSpellDamageBonus, FixedSpellDamageReduction,
            AttackSpeedPoints, ActionSpeedPoints, CooldownReductionPoints];
        if (nonnegative.Any(value => !double.IsFinite(value) || value < 0)
            || finite.Any(value => !double.IsFinite(value))
            || !double.IsFinite(MaxHitpoints) || MaxHitpoints <= 0
            || !double.IsFinite(AttackIntervalSeconds) || AttackIntervalSeconds <= 0
            || !double.IsFinite(ResistanceBase) || ResistanceBase <= 0
            || !double.IsFinite(CriticalDamagePoints) || CriticalDamagePoints < 0
            || !Enum.IsDefined(Element) || !Enum.IsDefined(DamageKind)
            || (EquipmentPassives & ~EquipmentPassives.AllMask) != 0
            || (TraitLevels is not null && TraitLevels.Any(entry => string.IsNullOrWhiteSpace(entry.Key) || entry.Key.Length > 128 || entry.Value < 1))
            || (Traits is not null && Traits.Any(id => string.IsNullOrWhiteSpace(id) || id.Length > 128)))
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗属性无效。");
        if (Effects is null) throw new DomainException(DomainErrorCode.InvalidArgument, "战斗反应效果参数无效。");
        Effects.Validate();
    }

    /// <summary>按核心必填属性创建战斗单位规格；扩展属性经 init 赋值后由 Validate 统一复核。</summary>
    /// <param name="maxHitpoints">气血上限（必须为正有限数）。</param>
    /// <param name="attackPower">攻击威能（非负）。</param>
    /// <param name="defense">防御护甲点数（非负）。</param>
    /// <param name="attackIntervalSeconds">普攻周期秒数（必须为正）。</param>
    /// <param name="accuracy">命中点数（非负）。</param>
    /// <param name="evasion">闪避点数（非负）。</param>
    /// <param name="damageKind">普攻伤害类型（物理/术法）。</param>
    /// <returns>通过基础校验的属性规格。</returns>
    public static CombatantStats Create(
        double maxHitpoints,
        double attackPower,
        double defense,
        double attackIntervalSeconds,
        double accuracy = 1,
        double evasion = 0,
        CombatDamageKind damageKind = CombatDamageKind.Physical)
    {
        if (!double.IsFinite(maxHitpoints) || maxHitpoints <= 0 || !double.IsFinite(attackPower) || attackPower < 0 ||
            !double.IsFinite(defense) || defense < 0 || !double.IsFinite(attackIntervalSeconds) || attackIntervalSeconds <= 0 ||
            !double.IsFinite(accuracy) || accuracy < 0 || !double.IsFinite(evasion) || evasion < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "战斗属性无效。");
        return new CombatantStats(maxHitpoints, attackPower, defense, attackIntervalSeconds, accuracy, evasion, damageKind);
    }
}

/// <summary>
/// 战内 Buff：随战斗授予的临时效果，过期时刻以战斗时钟（ElapsedSeconds）为准。
/// 随战斗快照持久化，恢复后事件序列不漂移；战外持久 Buff 仍走 <see cref="Domain.Player.ActiveBuff"/>。
/// 数值效果以通道载荷 <see cref="Effects"/> 承载（总纲 §7.9.5.3），生命周期元数据保留强类型字段。
/// </summary>
/// <param name="BuffId">Buff 标识；同 ID 重复授予时覆盖（先移除旧条目）。</param>
/// <param name="ExpiresAtSeconds">过期时刻（战斗时钟秒）。</param>
/// <param name="Stacks">层数（结算按层数线性放大效果量；PerStack 通道 ×层数，Instance 通道不放大）。</param>
/// <param name="Name">Buff 显示名（授予时定格，仅展示用；缺省退回 BuffId）。</param>
/// <param name="ResetOnWave">每波重置标记：true 的 Buff 不进入跨波携带（波次清空即消散）；
/// 战外 Buff/消耗品槽/特质等由外部真源每波重注入者恒置 true，技能授予 Buff 默认 false 跨波存续。</param>
/// <param name="MissingHitpointsPerStack">每个该点数已损气血折算 1 层（&gt;0 时层数随当前气血动态重算）；
/// 授予时已折入成长（阈值 / Growth），后续重算沿用同一成长口径。</param>
/// <param name="Effects">数值效果通道载荷（每层基础值已折入授予期成长）；无效果键时为 null。</param>
/// <param name="StatRatios">属性百分比修饰（开放键空间）：战外面板折算消费；战内结算本期不消费。</param>
/// <param name="SourceUnitId">周期伤害来源的战斗单位标识，随快照保存。</param>
public sealed record CombatBuffState(
    string BuffId, double ExpiresAtSeconds, double Stacks = 1,
    string Name = "", bool ResetOnWave = false,
    double MissingHitpointsPerStack = 0,
    IReadOnlyList<BuffEffect>? Effects = null,
    IReadOnlyDictionary<string, double>? StatRatios = null,
    string? SourceUnitId = null)
{
    /// <summary>
    /// 校验 Buff 字段满足持久化不变量。层数允许为 0：层数由已损气血派生的 Buff 在满血时为 0 层（惰性存在）。
    /// 效果载荷要求通道合法、值有限且无重复通道（重复会使聚合双计）。
    /// </summary>
    internal bool IsValid => !string.IsNullOrWhiteSpace(BuffId) && BuffId.Length <= 128
        && double.IsFinite(ExpiresAtSeconds) && ExpiresAtSeconds >= 0
        && (SourceUnitId is null || !string.IsNullOrWhiteSpace(SourceUnitId) && SourceUnitId.Length <= 128)
        && double.IsFinite(Stacks) && Stacks >= 0
        && double.IsFinite(MissingHitpointsPerStack)
        && (Effects is null || Effects.All(effect => effect is not null
            && Enum.IsDefined(effect.Channel) && double.IsFinite(effect.Value)))
        && (Effects is null || Effects.Select(effect => effect.Channel).Distinct().Count() == Effects.Count)
        && (StatRatios is null || StatRatios.Values.All(double.IsFinite));

    /// <summary>读指定通道的每层基础值（Instance 型为总值）；未携带该通道返回 0。</summary>
    public double EffectValue(BuffEffectChannel channel)
    {
        if (Effects is null) return 0;
        for (var i = 0; i < Effects.Count; i++)
            if (Effects[i].Channel == channel) return Effects[i].Value;
        return 0;
    }

    /// <summary>将任意 Buff 层数规范化为非负整数（向下取整并吸收浮点下偏），确保全系统 Buff 永不出现小数层数。</summary>
    public static double NormalizeStacks(double stacks)
        => double.IsFinite(stacks) && stacks > 0 ? Math.Floor(stacks + 1e-9) : 0;
}

/// <summary>战斗单位生成模板：静态属性 + 可选技能槽 + 实体身份扩展 + 可选血线转阶段规格。</summary>
public sealed record CombatantTemplate(
    CombatantStats Stats,
    IReadOnlyList<SkillSlot>? Skills = null,
    string? DefinitionId = null,
    CombatMonsterRank? Rank = null,
    bool IsSummon = false,
    CombatantKind? Kind = null,
    string? Name = null,
    IReadOnlyList<CombatSkillPhase>? SkillPhases = null);

/// <summary>
/// 战斗交锋中的单位动态运行时状态（维护当前气血、灵力、威胁与下一次出手时刻）。
/// </summary>
public sealed class CombatantState
{
    /// <summary>当前竞技场边界已预扣的气血，随资源帧发送，不携带待施放技能。</summary>
    internal double ArenaHpCost { get; set; }
    /// <summary>以静态属性创建战斗单位运行时状态；气血灵力初始为满，首次出手动作由开战决策决定。</summary>
    /// <param name="id">战斗单位标识（player / ally:{i} / enemy:{i} / sideA:{i} / sideB:{i}，≤128 字符）。</param>
    /// <param name="stats">静态属性面板。</param>
    /// <param name="skills">随战技能槽（可空）。</param>
    /// <param name="side">所属阵营；缺省按单位标识推断，对称与遭遇工厂均显式传入。</param>
    /// <param name="kind">单位身份类别；缺省按单位标识推断，遭遇工厂按模板显式写入。</param>
    public CombatantState(string id, CombatantStats stats, IReadOnlyList<SkillSlot>? skills = null,
        CombatSide? side = null, CombatantKind? kind = null)
    {
        if (string.IsNullOrWhiteSpace(id) || id.Length > 128) throw new DomainException(DomainErrorCode.InvalidArgument, "战斗单位标识无效。");
        Id = id;
        Side = side ?? (id.StartsWith("enemy:", StringComparison.Ordinal) || id.StartsWith("sideB:", StringComparison.Ordinal)
            ? CombatSide.SideB
            : CombatSide.SideA);
        Kind = kind ?? (id.StartsWith("player", StringComparison.Ordinal)
            || id.StartsWith("ally:", StringComparison.Ordinal)
            || id.StartsWith("sideA:", StringComparison.Ordinal)
            || id.StartsWith("sideB:", StringComparison.Ordinal)
                ? CombatantKind.Player
                : CombatantKind.Monster);
        Stats = stats ?? throw new ArgumentNullException(nameof(stats));
        stats.Validate();
        TraitState = CombatTraitState.Capture(stats);
        Stats = stats with { Traits = TraitState.Ids, TraitLevels = TraitState.Levels };
        Hitpoints = stats.MaxHitpoints;
        Manapoints = stats.MaxManapoints;
        // 普攻引导：各单位首次出手需先完成一个完整攻击周期的蓄势，而非开战瞬发。
        NextAttackAtSeconds = stats.AttackIntervalSeconds;
        // 每场战斗开始时全体单位基础威胁重置为常量值（总纲 §7.8.1）。
        Threat = BaseThreat;
        Skills = skills ?? [];
    }

    /// <summary>单位进入战斗的基础威胁值：每场战斗开始时重置为该值（总纲 §7.8.1）。</summary>
    public const double BaseThreat = 100;
    /// <summary>战斗者标识（player / ally:{i} / enemy:{i} / sideA:{i} / sideB:{i}）</summary>
    public string Id { get; }
    /// <summary>所属战斗阵营（SideA / SideB，与单位身份正交）。</summary>
    public CombatSide Side { get; }
    /// <summary>单位在所属阵营列表中的下标（0..N-1）。</summary>
    public int SideIndex { get; internal set; }
    /// <summary>
    /// ECS 宿主挂接的单位实体标识；-1 表示未绑定实体。
    /// 运行时字段，不进入快照——Attach/恢复挂接时由宿主回填，纯领域路径恒为 -1。
    /// </summary>
    public long EntityId { get; set; } = -1;
    private string? _monsterStatsKey;
    /// <summary>配表怪物定义 ID（玩家为 null）。</summary>
    public string? DefinitionId
    {
        get;
        set
        {
            field = value;
            _monsterStatsKey = null;
        }
    }
    /// <summary>按定义合并的统计键仅在本单位存活期间复用，避免每次攻防和回复拼接相同文本。</summary>
    internal string? MonsterStatsKey => DefinitionId is { } id ? _monsterStatsKey ??= $"monster:{id}" : null;
    /// <summary>战斗单位展示名（动态生成怪物如九重劫云显式赋值；空时按 DefinitionId 查表）。</summary>
    public string? Name { get; set; }
    /// <summary>单位阶层：妖兽(普通)/精英/妖王，玩家为 null。</summary>
    public CombatMonsterRank? Rank { get; set; }
    /// <summary>通用怪物血线转阶段与 0 冷却轮转规格（常规单位恒为 null，零额外分支开销）。</summary>
    public IReadOnlyList<CombatSkillPhase>? SkillPhases { get; set; }
    /// <summary>当前生效的血线阶段下标（-1 表示尚未进入任何阶段）。</summary>
    public int PhaseIndex { get; internal set; } = -1;
    /// <summary>当前血线阶段内的轮转游标（按模递增取阶段技能槽）。</summary>
    public int PhaseRotationCursor { get; internal set; }
    /// <summary>当前血线阶段赋予的额外行动速度点数（如罡风劫云半血风助雷势 +40 点）。</summary>
    public double PhaseActionSpeedBonusPoints { get; internal set; }
    /// <summary>单位是否正处于通用时间冻结状态（如五阶寂灭黑雷 3 秒「归寂」）。</summary>
    public bool IsTimeFrozen => BuffTotal(BuffEffectChannel.FreezeUnitClock) > 0;
    /// <summary>单位身份类别（玩家 / 怪物 / 召唤物）；唯一身份真源。</summary>
    public CombatantKind Kind { get; set; }
    /// <summary>是否为召唤物（由 <see cref="Kind"/> 派生）。</summary>
    public bool IsSummon => Kind == CombatantKind.Summon;
    /// <summary>是否为玩家（含组队队友与 PVP 斗法双侧修士；由 <see cref="Kind"/> 派生）。</summary>
    public bool IsPlayer => Kind == CombatantKind.Player;
    /// <summary>是否为妖兽怪物（由 <see cref="Kind"/> 派生）。</summary>
    public bool IsMonster => Kind == CombatantKind.Monster;
    /// <summary>战斗静态属性面板；进行中战斗跨步复用时由 <see cref="RefreshStats"/> 换入最新结算结果。</summary>
    public CombatantStats Stats { get; private set; }
    /// <summary>本场入战定格的特质；普通面板刷新与快照恢复必须沿用该输入。</summary>
    public CombatTraitState TraitState { get; private set; }
    /// <summary>随战技能槽（玩家/怪物/斗法镜像共用同构槽位模型）。</summary>
    public IReadOnlyList<SkillSlot> Skills { get; }
    private readonly List<CombatBuffState> _buffs = [];
    /// <summary>
    /// 战内 Buff 列表（只读视图，战斗时钟过期，随快照持久化）。
    /// 变更一律经 <see cref="SetBuff"/>/<see cref="AddBuff"/>/<see cref="RemoveBuffsWhere"/>/<see cref="ReplaceBuffs"/>
    /// 受控入口完成——聚合缓存与折叠面板缓存随之自动失效，杜绝外部直改导致的 stale 聚合。
    /// </summary>
    public IReadOnlyList<CombatBuffState> Buffs => _buffs;
    /// <summary>战外 Buff 层数视图：由宿主注入（如玩家持久 Buff）；怪物与斗法镜像不注入，恒为 0。</summary>
    internal Func<string?, double>? ExternalBuffStacks { get; set; }
    /// <summary>当前剩余气血值</summary>
    public double Hitpoints
    {
        get;
        internal set
        {
            field = value;
            if (!IsAlive && (Stats.EquipmentPassives & EquipmentPassives.Mingmie) != 0) ClearMingmie();
        }
    }

    internal void ClearMingmie() => RemoveBuffsWhere(static b => b.BuffId == CombatEquipmentRules.MingmieId);

    /// <summary>当前剩余灵力值</summary>
    public double Manapoints { get; internal set; }
    // 金丹与法宝按参战单位独立结算；吞日记录起手实付，不能在命中时按余额重算。
    public double JindanMana { get; internal set; }
    public double MaxJindanMana { get; internal set; }
    public double FabaoMana { get; internal set; }
    public string FabaoItemId { get; internal set; } = "";
    public int FabaoEnhancementLevel { get; internal set; }
    internal double? ResolvedFabaoCapacity { get; set; }
    public double MaxFabaoMana => ResolvedFabaoCapacity ?? Domain.Player.FabaoRules.MaxMana(FabaoItemId, FabaoEnhancementLevel);
    /// <summary>本次维持已扣的法宝灵力。下一秒供灵仍读取本拍实付，停用清零。</summary>
    public double FabaoPaidMana { get; internal set; }
    /// <summary>荡魔铃上次响铃后的累计消耗余数。</summary>
    public double FabaoBellCarry { get; internal set; }
    /// <summary>分身定格的祭镜消耗，只作用于自身的伤害与承伤乘区。</summary>
    public double MirrorMana { get; internal set; }
    public double JindanThreshold { get; internal set; } = 50;
    public double FabaoThreshold { get; internal set; } = 60;
    public bool FabaoEnabled { get; internal set; } = true;
    public double TunriMana { get; internal set; }

    /// <summary>动态召唤物按所属阵营的初始成员下标定位主人，不依赖本机视角。</summary>
    public int SummonerIndex { get; internal init; } = -1;
    public string? SummonSourceId { get; internal init; }
    public double SummonExpiresAtSeconds { get; internal init; }
    internal List<CombatantState>? Summons { get; set; }
    /// <summary>当前战内永久护盾值（减伤后优先抵扣伤害；阵亡或波次结束清零）。</summary>
    public double Shield { get; internal set; }
    /// <summary>下一次普攻、技能结算或「藏锋」待机复查的预定战斗时间（秒）。</summary>
    public double NextAttackAtSeconds { get; internal set; }
    /// <summary>本次动作排定时的总时长（秒）；未开始出手规划时为 0。</summary>
    public double PendingActionDurationSeconds { get; internal set; }
    /// <summary>累计出手抽样序号；因目标读条被取消的普攻也占用一个序号，不结算攻击。</summary>
    public double AttackCount { get; internal set; }
    /// <summary>基础威胁实际值：开战重置为 <see cref="BaseThreat"/>，伤害/嘲讽等增减直接改动该值（不预乘增幅）。</summary>
    public double Threat { get; internal set; }
    /// <summary>嘲讽/威胁增幅加成点数；有效威胁 = Threat ×(1 + 合计增幅点数/100)。</summary>
    public double ThreatBonusPoints { get; internal set; }
    /// <summary>战内临时免伤点数（如破阵子类全体增益）。</summary>
    public double BonusAbsorptionPoints { get; internal set; }
    /// <summary>正在吟唱的技能槽下标；-1 表示下一次出手为普通攻击。吟唱占用整条动作时间线。</summary>
    public int PendingSkillIndex { get; internal set; } = -1;
    /// <summary>仅即时消耗品求值替身携带的吟唱投影；战斗单位直接读取实际施放槽。</summary>
    internal string? ProjectedCastingAbilityId { get; set; }
    /// <summary>仅即时消耗品求值替身携带的剩余读条时间投影（秒）；null 表示按战斗单位实际待施放槽实时计算。</summary>
    internal double? ProjectedCastingRemainingSeconds { get; set; }
    /// <summary>本场主动技能槽声明的停普攻对象技能，按需编译一次。</summary>
    internal string[]? BasicAttackHoldAbilityIds;
    /// <summary>逐槽技能冷却就绪时刻（所有带技能单位共用）；冷却自吟唱完成时刻起算。</summary>
    public double[]? SkillCooldownUntil { get; internal set; }
    /// <summary>逐槽触发条件订阅掩码（惰性构建；技能槽位/条件为开战定格输入，生命周期内不变）。</summary>
    internal SlotWakeMask[]? SkillWakeMasks;
    /// <summary>
    /// 逐槽待判定事实增量（TASK-20261112-15）：边界钩子把遭遇增量折叠进每槽订阅位；
    /// 初始全量保证首次必评，槽位重评后清零。逐槽独立累积——冷却拦下的槽位
    /// 不因其他槽消费增量而丢失唤醒。
    /// </summary>
    internal SlotWakeMask[]? SkillWakePending;
    /// <summary>逐槽上次触发条件判定结果：仅当该槽订阅事实未翻转时复用；null 表示尚未首评（强制求值）。</summary>
    internal bool?[]? SkillTriggerVerdicts;
    /// <summary>逐槽判定时的目标引用：目标按出手计数每轮重掷，引用不一致时判定缓存不可复用。</summary>
    internal CombatantState?[]? SkillVerdictTargets;
    /// <summary>累计完成施放的技能次数，作为技能出手的确定性抽样独立计数器。</summary>
    public double SkillCastCount { get; internal set; }
    /// <summary>天雷阵上次触发时刻（秒），保证单人每秒最多触发一次。</summary>
    internal double LastTianleiTriggerAtSeconds { get; set; } = -1;
    /// <summary>血煞阵上次触发时刻（秒），保证单人每秒最多触发一次。</summary>
    internal double LastXueshaTriggerAtSeconds { get; set; } = -1;
    /// <summary>镇岳玄阵受击反震上次触发时刻（秒），保证单人每秒最多触发一次。</summary>
    internal double LastZhenyueTriggerAtSeconds { get; set; } = -1;
    /// <summary>闪身步上次触发时刻（秒），按特质等级反比例内置冷却。</summary>
    internal double LastShanshenbuTriggerAtSeconds { get; set; } = -1;
    /// <summary>上次造成普攻/伤害技能直伤的战斗时钟秒（-1 表示开战以来尚未造成直伤，供养剑术 1s 网格判定）。</summary>
    internal double LastDirectDamageAtSeconds { get; set; } = -1;
    /// <summary>伥虎镇魂佩【恶雷】上次触发时刻（秒），固定 5s 冷却。</summary>
    internal double LastEleiTriggerAtSeconds { get; set; } = -1;
    /// <summary>星陨镇灵冠【星陨】本波战斗是否已触发。</summary>
    internal bool StarfallTriggered { get; set; }
    /// <summary>
    /// 倒地复活截止点（战斗时钟秒）：仅友方单位使用——阵亡瞬间置为 ElapsedSeconds + 遭遇复活读条，
    /// 起身后回 +∞；敌方单位与团灭即败遭遇恒为 +∞。倒地单位不出手，回复/冷却照常推进。
    /// </summary>
    public double RespawnAtSeconds { get; internal set; } = double.PositiveInfinity;
    /// <summary>
    /// 复活时机策略（仅友方单位使用；敌方恒 <see cref="CombatRespawnPolicy.Immediate"/>）：
    /// 读条走完后先经此策略裁决是否立即起身，未通过则等待条件成立（总纲 §7.9.4.1）。
    /// </summary>
    public CombatRespawnPolicy RespawnPolicy { get; internal set; } = CombatRespawnPolicy.Immediate;
    /// <summary>
    /// <see cref="CombatRespawnPolicy.TargetAllyAlive"/> 的观察对象：盟友阵列中的成员下标（-1 表示未指定）。
    /// 目标离队或策略非该分支时置 -1，此时策略退化为直接复活。
    /// </summary>
    public int RespawnTargetIndex { get; internal set; } = -1;
    /// <summary>
    /// 复活等待硬上限（战斗时钟秒，+∞ 表示无上限）：倒地瞬间按「阵亡时刻 + 2 × 复活读条」定格。
    /// 策略条件长期不成立时到点强制起身，保证战斗必然推进——等待不得成为时钟停滞来源。
    /// </summary>
    public double RespawnDeadlineSeconds { get; internal set; } = double.PositiveInfinity;
    /// <summary>
    /// 复活等待门禁的下次复查时刻（战斗时钟秒）：+∞ 表示未在等待（正常读条中或已起身）。
    /// 读条走完但策略条件尚未成立时置为该复查时刻，仅供表现层区分「读条未满」与「等待条件」。
    /// </summary>
    public double RespawnWaitingUntilSeconds { get; internal set; } = double.PositiveInfinity;
    /// <summary>气血大于容差即视作存活</summary>
    public bool IsAlive => Hitpoints > 1e-12;
    /// <summary>参与目标抽取与对外展示的有效威胁值：Threat ×(1 + (面板威胁增幅 + 嘲讽修正 + 战内 Buff 威胁)/100)。</summary>
    public double EffectiveThreat
        => Threat * Math.Max(0, 1 + (Stats.ThreatBonusPoints + ThreatBonusPoints
            + BuffTotal(BuffEffectChannel.ThreatPoints)) / 100);

    // ── Buff 效果聚合缓存（总纲 §7.9.5.3）：Buff 列表或层数变更点统一失效，命中链热路径 O(1) 读。 ──
    // 空状态只读，共用零值永远不作为重算的写入目标。
    private static readonly double[] EmptyBuffTotals = new double[BuffEffectRegistry.ChannelCount];
    private double[]? _buffTotals;
    private bool _buffTotalsValid;
    internal long BuffRevision { get; private set; }
    private bool _buffRegenPending;
    private bool _buffTick1sPending;
    private CombatBuffState? _conversion;
    private CombatantStats? _effectiveStatsCache;

    /// <summary>Buff 列表（含层数）变更后的统一失效入口：聚合数组、折叠面板缓存一并作废，并立即唤醒同单位已缓存的 Buff 条件槽位，避免同相位内紧接决策命中过期判定。</summary>
    internal void InvalidateBuffAggregates()
    {
        BuffRevision++;
        _buffTotalsValid = false;
        _effectiveStatsCache = null;
        if (SkillWakePending is { } pending)
        {
            var buffWake = new SlotWakeMask { Self = UnitChannel.Buff, AllySide = UnitChannel.Buff, EnemySide = UnitChannel.Buff };
            for (var i = 0; i < pending.Length; i++)
                pending[i] = pending[i].Union(buffWake);
        }
    }

    private static CombatBuffState NormalizeBuff(CombatBuffState buff)
    {
        var normalized = CombatBuffState.NormalizeStacks(buff.Stacks);
        return normalized == buff.Stacks ? buff : buff with { Stacks = normalized };
    }

    /// <summary>按 BuffId 原子替换（无则追加）：同 ID 重复授予的统一覆盖入口；层数统一收敛为非负整数。</summary>
    public void SetBuff(CombatBuffState buff)
    {
        ArgumentNullException.ThrowIfNull(buff);
        var normalized = NormalizeBuff(buff);
        var index = 0;
        while (index < _buffs.Count && _buffs[index].BuffId != normalized.BuffId) index++;
        if (index == _buffs.Count) _buffs.Add(normalized);
        else _buffs[index] = normalized;
        InvalidateBuffAggregates();
    }

    /// <summary>追加一条 Buff（不查重；需要同 ID 覆盖语义时用 <see cref="SetBuff"/>）；层数统一收敛为非负整数。</summary>
    public void AddBuff(CombatBuffState buff)
    {
        ArgumentNullException.ThrowIfNull(buff);
        _buffs.Add(NormalizeBuff(buff));
        InvalidateBuffAggregates();
    }

    /// <summary>移除全部满足条件的 Buff 条目。</summary>
    public void RemoveBuffsWhere(Func<CombatBuffState, bool> predicate)
    {
        ArgumentNullException.ThrowIfNull(predicate);
        if (_buffs.Count > 0 && _buffs.RemoveAll(new Predicate<CombatBuffState>(predicate)) > 0)
            InvalidateBuffAggregates();
    }

    /// <summary>整体替换 Buff 列表（快照恢复与批量重注入）；层数统一收敛为非负整数。</summary>
    public void ReplaceBuffs(IReadOnlyList<CombatBuffState>? buffs)
    {
        _buffs.Clear();
        if (buffs is not null)
            for (var i = 0; i < buffs.Count; i++)
                _buffs.Add(NormalizeBuff(buffs[i]));
        InvalidateBuffAggregates();
    }

    /// <summary>
    /// 按通道索引累加战内 Buff 列表的效果总量（PerStack 按层数放大，Instance 取单实例值；
    /// 「移形」闪避后段固定按单实例生效）。供单位热路径缓存与面板展示折叠共用，保证单点真源。
    /// </summary>
    private static double[] AccumulateBuffTotals(
        IReadOnlyList<CombatBuffState> buffs,
        out bool regenPending,
        out bool tick1sPending,
        out CombatBuffState? conversion,
        double[]? buffer = null)
    {
        var totals = buffer ?? new double[BuffEffectRegistry.ChannelCount];
        if (buffer is not null) Array.Clear(totals);
        regenPending = false;
        tick1sPending = false;
        conversion = null;
        for (var i = 0; i < buffs.Count; i++)
        {
            var buff = buffs[i];
            if (buff.Stacks > 0 && buff.BuffId == CombatTraitRules.ShengjiZhanfangBuffId)
                tick1sPending = true;
            if (buff.Stacks > 0 && AttackConversionRules.IsConversionBuff(buff.BuffId))
                conversion = buff;
            var effects = buff.Effects;
            if (effects is null) continue;
            for (var j = 0; j < effects.Count; j++)
            {
                var effect = effects[j];
                var info = BuffEffectRegistry.Info(effect.Channel);
                // 移形（buff.yixing）层数表示可消费位移次数，闪避后段固定按单实例生效；其余 PerStack 通道按层数线性放大。
                var stackMult = info.StackMode == BuffEffectStackMode.PerStack
                    && !(effect.Channel == BuffEffectChannel.EvasionPostRatio && buff.BuffId == CombatTraitRules.YixingBuffId)
                    ? buff.Stacks
                    : 1.0;
                totals[(int)effect.Channel] += effect.Value * stackMult;
                if (effect.Value == 0) continue;
                if (info.TickGroup == BuffEffectTickGroup.Regen5s) regenPending = true;
                else if (info.TickGroup == BuffEffectTickGroup.Tick1s) tick1sPending = true;
            }
        }
        return totals;
    }

    /// <summary>
    /// 按通道索引重建聚合数组：外层 Buff 列表序、内层效果载荷序累加，与逐通道遍历求和逐位同序。
    /// 顺带结算周期网格存在性——与原逐字段非零判定同口径（值为 0 的条目不产生结算网格，层数不参与判定）。
    /// </summary>
    private double[] EnsureBuffTotals()
    {
        if (_buffTotalsValid) return _buffTotals ?? EmptyBuffTotals;
        if (_buffs.Count == 0)
        {
            _buffRegenPending = _buffTick1sPending = false;
            _conversion = null;
            _buffTotals = null;
        }
        else
        {
            _buffTotals = AccumulateBuffTotals(_buffs, out _buffRegenPending, out _buffTick1sPending, out _conversion, _buffTotals);
        }
        _buffTotalsValid = true;
        return _buffTotals ?? EmptyBuffTotals;
    }

    /// <summary>读指定通道的全 Buff 合计（PerStack 已乘层数，Instance 为总值；热路径 O(1) 读聚合缓存）。</summary>
    internal double BuffTotal(BuffEffectChannel channel) => EnsureBuffTotals()[(int)channel];

    /// <summary>是否存在 5 秒回复网格的 Buff 通道条目（回复量/后段乘区值非零）——自然边界调度判定用。</summary>
    internal bool BuffRegenTickPending
    {
        get { EnsureBuffTotals(); return _buffRegenPending; }
    }

    /// <summary>是否存在 1 秒网格的 Buff 通道条目（每秒回血/每秒威胁值非零）——自然边界调度判定用。</summary>
    internal bool BuffSecondTickPending
    {
        get { EnsureBuffTotals(); return _buffTick1sPending; }
    }

    /// <summary>
    /// 有效威胁统一结算口径：基础实际值 ×(1+(面板增幅+嘲讽修正+战内 Buff 威胁点数)/100)，乘区下限归零。
    /// 快照映射等战场外投影沿用同式，杜绝显示口径与目标判定分叉。
    /// </summary>
    public static double ComputeEffectiveThreat(double threat, double statsThreatBonusPoints,
        double threatBonusPoints, IReadOnlyList<CombatBuffState>? buffs)
        => threat * Math.Max(0, 1 + (statsThreatBonusPoints + threatBonusPoints
            + SumBuffEffect(buffs, BuffEffectChannel.ThreatPoints)) / 100);

    /// <summary>按通道对任意战内 Buff 表求和（协议投影等跨段复用；宿主单位热路径走实例聚合缓存）。</summary>
    public static double SumBuffEffect(IReadOnlyList<CombatBuffState>? buffs, BuffEffectChannel channel)
    {
        var total = 0d;
        if (buffs is null) return total;
        var info = BuffEffectRegistry.Info(channel);
        for (var i = 0; i < buffs.Count; i++)
        {
            var effects = buffs[i].Effects;
            if (effects is null) continue;
            for (var j = 0; j < effects.Count; j++)
            {
                if (effects[j].Channel != channel) continue;
                total += info.StackMode == BuffEffectStackMode.PerStack
                    ? effects[j].Value * buffs[i].Stacks
                    : effects[j].Value;
            }
        }
        return total;
    }

    private static double PostSoftRatio(double ratio)
        => ratio >= 0 ? 1 + ratio : 1 / (1 - ratio);

    /// <summary>
    /// 折叠战内 Buff 后的实际参战面板：攻击力/命中/暴击按层数加成，双抗按 <see cref="BuffEffectChannel.ResistancePoints"/>
    /// 合计缩放（Linear，-400 点 ≡ ×0.2），普通属性后段比率统一走正乘负除软着陆。伤害、命中与暴击判定一律读本面板。
    /// 无 Buff、阶段加速及常驻派生时直读静态面板；其余走脏标记缓存。
    /// </summary>
    public CombatantStats EffectiveStats
    {
        get
        {
            if (_effectiveStatsCache is not null) return _effectiveStatsCache;
            var armor = CombatTraitRules.ContainsTrait(Stats.Traits, CombatTraitRules.ShiyingZhuangjiaTraitId);
            var mountain = CombatTraitRules.ContainsTrait(Stats.Traits, CombatTraitRules.ShenhuaWuyueTraitId);
            if (Buffs.Count == 0 && PhaseActionSpeedBonusPoints == 0 && !armor && !mountain) return Stats;
            var totals = EnsureBuffTotals();
            return _effectiveStatsCache = FoldStats(Stats, totals, _conversion, armor, mountain, PhaseActionSpeedBonusPoints);
        }
    }

    /// <summary>
    /// 将基础参战面板与当前生效的战内 Buff 及单位修正值（嘲讽威胁修正、额外免伤点数）
    /// 按战斗结算完全同源的公式折叠为完整实时展示面板（总纲 §7.9.5 详情面板口径）。
    /// 本方法仅用于只读展示投影，不改变引擎内部 <see cref="EffectiveStats"/> 语义，避免伤害结算点双计。
    /// </summary>
    /// <param name="baseStats">单位基础参战面板（玩家战内定格/单人实时面板、组队冻结面板或缩放后怪物面板）。</param>
    /// <param name="buffs">当前生效中的战内 Buff 列表；为空时仅折叠单位修正值。</param>
    /// <param name="threatBonusPoints">单位战内嘲讽/临时威胁增幅修正点数。</param>
    /// <param name="bonusAbsorptionPoints">单位战内额外免伤点数。</param>
    /// <returns>折叠全部面板有效战内 Buff 后的实时战斗属性。</returns>
    public static CombatantStats ResolveDisplayStats(
        CombatantStats baseStats,
        IReadOnlyList<CombatBuffState>? buffs,
        double threatBonusPoints = 0,
        double bonusAbsorptionPoints = 0)
    {
        ArgumentNullException.ThrowIfNull(baseStats);
        var hasBuffs = buffs is { Count: > 0 };
        var armor = CombatTraitRules.ContainsTrait(baseStats.Traits, CombatTraitRules.ShiyingZhuangjiaTraitId);
        var mountain = CombatTraitRules.ContainsTrait(baseStats.Traits, CombatTraitRules.ShenhuaWuyueTraitId);
        if (!hasBuffs && !armor && !mountain && threatBonusPoints == 0 && bonusAbsorptionPoints == 0)
            return baseStats;

        CombatBuffState? conversion = null;
        var totals = hasBuffs
            ? AccumulateBuffTotals(buffs!, out _, out _, out conversion)
            : EmptyBuffTotals;
        var effective = FoldStats(baseStats, totals, conversion, armor, mountain, 0);
        // 以下通道在战斗中于各结算点单独读取，只有展示面板需要提前合并。
        return effective with
        {
            AttackSpeedPoints = baseStats.AttackSpeedPoints + totals[(int)BuffEffectChannel.AttackSpeedPoints],
            TotalDamageBonusPoints = baseStats.TotalDamageBonusPoints + totals[(int)BuffEffectChannel.DamageBonusPoints],
            DamageAbsorptionPoints = baseStats.DamageAbsorptionPoints + bonusAbsorptionPoints + totals[(int)BuffEffectChannel.DamageAbsorptionPoints],
            ThreatBonusPoints = baseStats.ThreatBonusPoints + threatBonusPoints + totals[(int)BuffEffectChannel.ThreatPoints],
            HpRegen = (baseStats.HpRegen + totals[(int)BuffEffectChannel.HpRegen])
                * (1 + totals[(int)BuffEffectChannel.HpRegenPostRatio]),
            MpRegen = (baseStats.MpRegen + totals[(int)BuffEffectChannel.MpRegen])
                * (1 + totals[(int)BuffEffectChannel.MpRegenPostRatio])
        };
    }

    /// <summary>不可变的单层派生输入。来源已吃自身战斗倍率，始终不含额外值和归零裁决。</summary>
    private readonly record struct StatInput(double Regular, double PostRatio, double SharedRatio = 1)
    {
        public double Source => Resolve(0);

        public double Resolve(double extra, bool suppressed = false)
            => suppressed ? 0 : Math.Max(0, (Regular + extra) * SharedRatio * PostSoftRatio(PostRatio));
    }

    private static CombatantStats FoldStats(CombatantStats baseStats, double[] totals, CombatBuffState? conversion,
        bool armor, bool mountain, double phaseSpeed)
    {
        var resistanceTotal = totals[(int)BuffEffectChannel.ResistancePoints];
        var dualReduction = totals[(int)BuffEffectChannel.PhysicalSpellDamageReductionPoints];
        var spellReduction = baseStats.SpellDamageReductionPoints + dualReduction;
        var resistance = resistanceTotal == 0
            ? 1.0
            : PercentValue.Multiplier(resistanceTotal, PercentCurveMode.Linear);
        var physical = new StatInput(baseStats.AttackPower + totals[(int)BuffEffectChannel.AttackPower],
            totals[(int)BuffEffectChannel.AttackPowerPostRatio]);
        var spell = new StatInput(baseStats.SpellAttack + totals[(int)BuffEffectChannel.SpellAttackPower],
            totals[(int)BuffEffectChannel.SpellAttackPostRatio]);
        var defense = new StatInput(baseStats.Defense, totals[(int)BuffEffectChannel.DefensePostRatio], resistance);
        var magic = new StatInput(baseStats.MagicResistance, totals[(int)BuffEffectChannel.MagicResistancePostRatio], resistance);
        var armorScale = armor ? CombatTraitRules.TraitLevelScale(
            baseStats.TraitLevels?.GetValueOrDefault(CombatTraitRules.ShiyingZhuangjiaTraitId) ?? 1) : 0;
        var yin = conversion?.BuffId == AttackConversionRules.YinId;
        var yang = conversion?.BuffId == AttackConversionRules.YangId;
        // 每层 0.5%，与模拟器同序计算，合并全部层数后只取整一次。
        var stacks = conversion?.Stacks ?? 0;
        var extraPhysical = totals[(int)BuffEffectChannel.ConvertedAttackPower]
            + (yang ? Math.Floor(spell.Source * stacks / 200 + 1e-9) : 0);
        var extraSpell = yin ? Math.Floor(physical.Source * stacks / 200 + 1e-9) : 0;
        // 上限已减半，扣除量恰等于剩余上限；只读双攻来源，不再折算双极转换等额外值。
        var extraArmor = magic.Source * armorScale;
        if (mountain)
        {
            var scale = CombatTraitRules.TraitLevelScale(
                baseStats.TraitLevels?.GetValueOrDefault(CombatTraitRules.ShenhuaWuyueTraitId) ?? 1);
            extraArmor += (physical.Source + spell.Source + baseStats.MaxHitpoints * 0.20
                + baseStats.MaxManapoints * 0.10) * scale;
        }
        return baseStats with
        {
            AttackPower = physical.Resolve(extraPhysical, yin || mountain),
            WaterDamageBonusPoints = baseStats.WaterDamageBonusPoints + totals[(int)BuffEffectChannel.WaterDamageBonusPoints],
            FireDamageReductionPoints = baseStats.FireDamageReductionPoints + totals[(int)BuffEffectChannel.FireDamageReductionPoints],
            SpellAttack = spell.Resolve(extraSpell, yang || mountain),
            Defense = defense.Resolve(extraArmor),
            MagicResistance = magic.Resolve(0, armor),
            PhysicalDamageReductionPoints = baseStats.PhysicalDamageReductionPoints + dualReduction + spellReduction * armorScale,
            SpellDamageReductionPoints = armor ? 0 : spellReduction,
            FixedPhysicalDamageReduction = baseStats.FixedPhysicalDamageReduction + baseStats.FixedSpellDamageReduction * armorScale,
            FixedSpellDamageReduction = armor ? 0 : baseStats.FixedSpellDamageReduction,
            Accuracy = Math.Max(0, baseStats.Accuracy + totals[(int)BuffEffectChannel.Accuracy]),
            Critical = Math.Max(0, (baseStats.Critical + totals[(int)BuffEffectChannel.Critical])
                * PostSoftRatio(totals[(int)BuffEffectChannel.CriticalPostRatio])),
            ActionSpeedPoints = baseStats.ActionSpeedPoints + phaseSpeed + totals[(int)BuffEffectChannel.ActionSpeedPoints],
            CriticalDamagePoints = baseStats.CriticalDamagePoints + totals[(int)BuffEffectChannel.CriticalDamagePoints],
            BasicAttackBonusPoints = baseStats.BasicAttackBonusPoints + totals[(int)BuffEffectChannel.BasicAttackBonusPoints],
            SkillBonusPoints = baseStats.SkillBonusPoints + totals[(int)BuffEffectChannel.SkillBonusPoints],
            BreakPower = Math.Max(0, baseStats.BreakPower + totals[(int)BuffEffectChannel.BreakPower]),
            Effects = baseStats.Effects with
            {
                HealingBonusPoints = baseStats.Effects.HealingBonusPoints + totals[(int)BuffEffectChannel.HealingBonusPoints],
                DamageReflectPoints = Math.Max(0, baseStats.Effects.DamageReflectPoints + totals[(int)BuffEffectChannel.DamageReflectPoints])
            },
            Evasion = Math.Max(0, (baseStats.Evasion + totals[(int)BuffEffectChannel.Evasion])
                * PostSoftRatio(totals[(int)BuffEffectChannel.EvasionPostRatio])),
            ParryResolve = Math.Max(0, baseStats.ParryResolve
                * PostSoftRatio(totals[(int)BuffEffectChannel.ParryPostRatio]))
        };
    }

    /// <summary>
    /// 换入重新结算的战斗属性面板：供进行中战斗在外层推进步间跨步复用时同步最新属性输入
    /// （战外 Buff 增减/到期、六维经验等）。与快照恢复一致，仅裁去超出新上限的气血/灵力，不补充资源。
    /// 调用方须用 <see cref="PlayerAttributeResolver.ResolveForCombat"/> 计算定格特质的数值贡献；特质 ID/等级始终沿用入战状态。
    /// </summary>
    public void RefreshStats(CombatantStats stats)
    {
        ArgumentNullException.ThrowIfNull(stats);
        stats.Validate();
        if (!double.IsFinite(Hitpoints) || Hitpoints < 0 || !double.IsFinite(Manapoints) || Manapoints < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "当前战斗单位的气血或灵力无效。");
        Stats = stats with { Traits = TraitState.Ids, TraitLevels = TraitState.Levels };
        if ((stats.EquipmentPassives & EquipmentPassives.Mingmie) == 0) ClearMingmie();
        Hitpoints = Math.Min(Hitpoints, stats.MaxHitpoints);
        Manapoints = Math.Min(Manapoints, stats.MaxManapoints);
        // 面板是折叠缓存的一部分：换面板后聚合面板必须重建，并重算基于已损气血派生的层数。
        InvalidateBuffAggregates();
        SyncDerivedStacks();
    }

    /// <summary>快照恢复本场入战特质，并同步供公式与命中能力标记读取的面板标识。</summary>
    internal void RestoreTraits(CombatTraitState traits)
    {
        TraitState = traits;
        Stats = Stats with { Traits = traits.Ids, TraitLevels = traits.Levels };
        InvalidateBuffAggregates();
    }

    /// <summary>Buff 层数求值：战内 Buff 层数 + 宿主注入的战外视图；buffId 为 null 时合计全部层数（支持 perCaster 前缀匹配）。</summary>
    internal double BuffStacks(string? buffId)
    {
        // 按列表原序累加，与原 LINQ Where+Sum 的累加序位级一致；零字符串拼接避免高频调用分配。
        var total = 0d;
        for (var i = 0; i < _buffs.Count; i++)
        {
            var curId = _buffs[i].BuffId;
            if (buffId is null || curId == buffId
                || (curId.Length > buffId.Length && curId[buffId.Length] == ':'
                    && curId.StartsWith(buffId, StringComparison.Ordinal)))
                total += _buffs[i].Stacks;
        }
        return total + (ExternalBuffStacks?.Invoke(buffId) ?? 0);
    }

    /// <summary>按技能施放次数消耗 1 层指定战内 Buff（保留既有到期时间与来源，降至 0 则移除）。</summary>
    internal bool ConsumeOneBuffStack(string buffId)
    {
        for (var i = 0; i < _buffs.Count; i++)
        {
            var current = _buffs[i];
            if (current.BuffId != buffId) continue;
            if (current.Stacks <= 1 + 1e-12)
                _buffs.RemoveAt(i);
            else
                _buffs[i] = current with { Stacks = current.Stacks - 1 };
            InvalidateBuffAggregates();
            return true;
        }
        return false;
    }

    /// <summary>每秒自动递减层数通道结算：将携带 <see cref="BuffEffectChannel.DecayStacksPerSecond"/> 的 Buff 扣减对应层数，降至 ≤0 时移除。</summary>
    internal bool DecayBuffStacksPerSecond()
    {
        if (_buffs.Count == 0) return false;
        var changed = false;
        for (var i = _buffs.Count - 1; i >= 0; i--)
        {
            var current = _buffs[i];
            var decay = current.EffectValue(BuffEffectChannel.DecayStacksPerSecond);
            if (decay <= 0) continue;
            var nextStacks = CombatBuffState.NormalizeStacks(current.Stacks - decay);
            if (nextStacks <= 1e-12)
                _buffs.RemoveAt(i);
            else
                _buffs[i] = current with { Stacks = nextStacks };
            changed = true;
        }
        if (changed) InvalidateBuffAggregates();
        return changed;
    }

    /// <summary>
    /// 重算由已损气血派生的 Buff 层数（<see cref="CombatBuffState.MissingHitpointsPerStack"/> &gt; 0 者）：
    /// 层数 = ⌊已损气血 / 每层点数⌋，满血时为 0 层（Buff 惰性存在、不下线）。
    /// 气血每次变动后调用，保证「每损失 N 点生命获得 1 层」与实际血线始终一致。
    /// </summary>
    public void SyncDerivedStacks()
    {
        if (_buffs.Count == 0) return;
        var missing = Math.Max(0, Stats.MaxHitpoints - Hitpoints);
        for (var i = 0; i < _buffs.Count; i++)
        {
            var buff = _buffs[i];
            if (buff.MissingHitpointsPerStack <= 0) continue;
            var stacks = Math.Floor(missing / buff.MissingHitpointsPerStack + 1e-9);
            if (buff.Stacks == stacks) continue;
            _buffs[i] = buff with { Stacks = stacks };
            // 层数承载 PerStack 通道数值：层数变化后聚合数组失效。
            InvalidateBuffAggregates();
        }
    }

    /// <summary>更新血线阶段下标、轮转游标与阶段额外行速点数；行速变化时自动作废折叠面板缓存。</summary>
    internal void SetPhaseState(int phaseIndex, int rotationCursor, double bonusActionSpeedPoints)
    {
        PhaseIndex = phaseIndex;
        PhaseRotationCursor = rotationCursor;
        if (PhaseActionSpeedBonusPoints != bonusActionSpeedPoints)
        {
            PhaseActionSpeedBonusPoints = bonusActionSpeedPoints;
            _effectiveStatsCache = null;
        }
    }

    /// <summary>
    /// 通用单位级时间冻结推进（总纲 §7.9.5.4，如「归寂」）：
    /// 当战斗全局时钟推进 <paramref name="dt"/> 秒时，将该被冻结单位的全部读条时刻、
    /// 尚未就绪的技能冷却、非冻结类其余 Buff 到期时刻及内置冷却统一顺延 <paramref name="dt"/> 秒，
    /// 使其在冻结窗口内一切与时间相关的驱动严格静止，仅「归寂」自身正常倒计时。
    /// </summary>
    /// <param name="beforeSeconds">本步推进前的战斗时钟秒数。</param>
    /// <param name="dt">本步推进的战斗时钟时长（秒）。</param>
    internal void ShiftTimersForTimeFreeze(double beforeSeconds, double dt)
    {
        if (dt <= 0 || !double.IsFinite(dt)) return;
        if (double.IsFinite(NextAttackAtSeconds))
            NextAttackAtSeconds += dt;
        if (SkillCooldownUntil is { } cds)
        {
            for (var i = 0; i < cds.Length; i++)
                if (cds[i] > beforeSeconds - 1e-12 && double.IsFinite(cds[i]))
                    cds[i] += dt;
        }
        if (double.IsFinite(RespawnAtSeconds)) RespawnAtSeconds += dt;
        if (double.IsFinite(RespawnDeadlineSeconds)) RespawnDeadlineSeconds += dt;
        if (double.IsFinite(RespawnWaitingUntilSeconds)) RespawnWaitingUntilSeconds += dt;
        if (LastTianleiTriggerAtSeconds >= 0) LastTianleiTriggerAtSeconds += dt;
        if (LastXueshaTriggerAtSeconds >= 0) LastXueshaTriggerAtSeconds += dt;
        if (LastZhenyueTriggerAtSeconds >= 0) LastZhenyueTriggerAtSeconds += dt;
        if (LastShanshenbuTriggerAtSeconds >= 0) LastShanshenbuTriggerAtSeconds += dt;
        if (LastDirectDamageAtSeconds >= 0) LastDirectDamageAtSeconds += dt;
        if (LastEleiTriggerAtSeconds >= 0) LastEleiTriggerAtSeconds += dt;
        for (var i = 0; i < _buffs.Count; i++)
        {
            var buff = _buffs[i];
            // 时间冻结自身（如归寂）与天象永驻环境状态不顺延；其余全部 Buff 顺延冻结时长。
            if (buff.EffectValue(BuffEffectChannel.FreezeUnitClock) > 0
                || CombatDebuffRules.IsEnvironmentRuleBuff(buff.BuffId))
                continue;
            if (double.IsFinite(buff.ExpiresAtSeconds) && buff.ExpiresAtSeconds < 900_000)
            {
                _buffs[i] = buff with { ExpiresAtSeconds = buff.ExpiresAtSeconds + dt };
                // 到期时间参与唤醒差分，但不影响当前通道数值和面板。
                BuffRevision++;
            }
        }
    }

    /// <summary>
    /// 四阶「都天神雷」效果：使目标身上全部有效 Debuff 各叠加 1 层（受各自上限截断）并刷新持续时间。
    /// 天象环境规则状态自动排除。
    /// </summary>
    internal bool ExtendAndRefreshAllDebuffs(double nowSeconds)
    {
        if (_buffs.Count == 0) return false;
        var changed = false;
        for (var i = 0; i < _buffs.Count; i++)
        {
            var buff = _buffs[i];
            if (!CombatDebuffRules.IsDebuff(buff)) continue;
            var maxStacks = CombatDebuffRules.MaxStacksFor(buff.BuffId);
            var nextStacks = Math.Min(maxStacks, buff.Stacks + 1.0);
            var baseDuration = CombatDebuffRules.DefaultRefreshDurationSeconds(buff.BuffId);
            var nextExpires = Math.Max(buff.ExpiresAtSeconds, nowSeconds + baseDuration);
            _buffs[i] = buff with { Stacks = nextStacks, ExpiresAtSeconds = nextExpires };
            changed = true;
        }
        if (changed) InvalidateBuffAggregates();
        return changed;
    }

    /// <summary>统计目标当前携带的不同 Debuff 种类数（去 perCaster 后缀，排除天象环境状态）。</summary>
    internal int CountDistinctDebuffKinds()
    {
        if (_buffs.Count == 0) return 0;
        HashSet<string>? kinds = null;
        for (var i = 0; i < _buffs.Count; i++)
        {
            var buff = _buffs[i];
            if (!CombatDebuffRules.IsDebuff(buff)) continue;
            var id = buff.BuffId;
            var colon = id.IndexOf(':');
            if (colon > 0) id = id[..colon];
            kinds ??= new HashSet<string>(StringComparer.Ordinal);
            kinds.Add(id);
        }
        return kinds?.Count ?? 0;
    }

    /// <summary>统计目标当前携带的可驱散负面状态总层数（排除天象环境状态）。</summary>
    internal double CountTotalDebuffStacks()
    {
        if (_buffs.Count == 0) return 0d;
        var total = 0d;
        for (var i = 0; i < _buffs.Count; i++)
        {
            var buff = _buffs[i];
            if (!CombatDebuffRules.IsDebuff(buff)) continue;
            total += buff.Stacks;
        }
        return total;
    }

    /// <summary>
    /// 净化自身可驱散负面状态（总纲 §6.7 / §20.2）：
    /// 全解模式移除全部 <see cref="CombatDebuffRules.IsDebuff"/> 命中项；
    /// 定额模式（如净煞符 1 个）按「当前层数最高 → 剩余时长最长 → 列表先见」确定性移除。
    /// 返回被解除的状态展示名列表（无任何可驱散负面时返回空列表）。
    /// </summary>
    internal List<string> CleanseDebuffs(int maxCount, bool cleanseAll)
    {
        var removed = new List<string>();
        if (_buffs.Count == 0 || (!cleanseAll && maxCount <= 0)) return removed;
        if (cleanseAll)
        {
            for (var i = _buffs.Count - 1; i >= 0; i--)
            {
                if (!CombatDebuffRules.IsDebuff(_buffs[i])) continue;
                removed.Add(_buffs[i].Name);
                _buffs.RemoveAt(i);
            }
            if (removed.Count > 1) removed.Reverse();
            if (removed.Count > 0) InvalidateBuffAggregates();
            return removed;
        }
        for (var step = 0; step < maxCount; step++)
        {
            var bestIdx = -1;
            var bestStacks = -1d;
            var bestExpires = double.NegativeInfinity;
            for (var i = 0; i < _buffs.Count; i++)
            {
                var buff = _buffs[i];
                if (!CombatDebuffRules.IsDebuff(buff)) continue;
                if (bestIdx < 0
                    || buff.Stacks > bestStacks + 1e-12
                    || (Math.Abs(buff.Stacks - bestStacks) <= 1e-12 && buff.ExpiresAtSeconds > bestExpires + 1e-12))
                {
                    bestIdx = i;
                    bestStacks = buff.Stacks;
                    bestExpires = buff.ExpiresAtSeconds;
                }
            }
            if (bestIdx < 0) break;
            removed.Add(_buffs[bestIdx].Name);
            _buffs.RemoveAt(bestIdx);
        }
        if (removed.Count > 0) InvalidateBuffAggregates();
        return removed;
    }

    /// <summary>在离线快照 Buff 列表上执行与 <see cref="CleanseDebuffs"/> 同口径的负面净化。</summary>
    internal static (IReadOnlyList<CombatBuffState>? NextBuffs, List<string> RemovedNames) CleanseSnapshotDebuffs(
        IReadOnlyList<CombatBuffState>? buffs, int maxCount, bool cleanseAll)
    {
        var removed = new List<string>();
        if (buffs is null || buffs.Count == 0 || (!cleanseAll && maxCount <= 0))
            return (buffs, removed);
        var list = new List<CombatBuffState>(buffs);
        if (cleanseAll)
        {
            for (var i = list.Count - 1; i >= 0; i--)
            {
                if (!CombatDebuffRules.IsDebuff(list[i])) continue;
                removed.Add(list[i].Name);
                list.RemoveAt(i);
            }
            if (removed.Count > 1) removed.Reverse();
            return (removed.Count > 0 ? list : buffs, removed);
        }
        for (var step = 0; step < maxCount; step++)
        {
            var bestIdx = -1;
            var bestStacks = -1d;
            var bestExpires = double.NegativeInfinity;
            for (var i = 0; i < list.Count; i++)
            {
                var buff = list[i];
                if (!CombatDebuffRules.IsDebuff(buff)) continue;
                if (bestIdx < 0
                    || buff.Stacks > bestStacks + 1e-12
                    || (Math.Abs(buff.Stacks - bestStacks) <= 1e-12 && buff.ExpiresAtSeconds > bestExpires + 1e-12))
                {
                    bestIdx = i;
                    bestStacks = buff.Stacks;
                    bestExpires = buff.ExpiresAtSeconds;
                }
            }
            if (bestIdx < 0) break;
            removed.Add(list[bestIdx].Name);
            list.RemoveAt(bestIdx);
        }
        return (removed.Count > 0 ? list : buffs, removed);
    }

    /// <summary>统计目标当前「麻痹 + 业火 + 雷印」三类天劫印记的总层数（供寂灭黑雷每层 +10% 终伤）。</summary>
    internal double GetTribulationDebuffTotalStacks()
        => BuffStacks(CombatDebuffRules.MabiBuffId)
            + BuffStacks(CombatDebuffRules.YehuoBuffId)
            + BuffStacks(CombatDebuffRules.LeiyinBuffId);

    /// <summary>清除单位身上的「因果」状态（寂灭黑雷落雷结算后调用）。</summary>
    internal void ClearKarmaBuff()
        => RemoveBuffsWhere(static b => b.BuffId == CombatDebuffRules.YinguoBuffId);
}

/// <summary>面板锁定在召出时；阵营位置用于恢复多名召唤者交错出手的顺序。</summary>
public sealed record CombatSummonSnapshot(string Id, string Name, string SourceId, int SideIndex,
    CombatantStats Stats, double ExpiresAtSeconds, CombatantSnapshot State)
{
    internal static string UnitId(CombatSide side, int owner, string source, int slot)
        => $"summon:{(int)side}:{owner}:{source}:{slot}";

    internal bool BelongsTo(CombatSide side, int owner) => Id == UnitId(side, owner, SourceId, 0)
        || (SourceId == "item.fabao-sanshengjing" && Id == UnitId(side, owner, SourceId, 1));

    internal bool IsValid => SourceId is "ability.huanchaojia" or "ability.zhaoyingya" or "item.fabao-sanshengjing"
        && !string.IsNullOrWhiteSpace(Name) && Name.Length <= 128 && double.IsFinite(ExpiresAtSeconds)
        && Stats is { DamageKind: CombatDamageKind.Physical, EquipmentPassives: EquipmentPassives.None }
        && Stats.Effects == CombatEffectProfile.Empty && Stats.Traits is not { Count: > 0 }
        && State is { Summons: null, Hitpoints: > 0, RespawnAtSeconds: null, FabaoItemId: "", PendingSkillIndex: -1 }
        && (SourceId == "item.fabao-sanshengjing") == (State.MirrorMana > 0)
        && State.IsValid && State.Traits.Ids.Count == 0;
}

/// <summary>战斗单位可持久化的运行时快照。</summary>
/// <param name="RespawnAtSeconds">友方倒地复活截止点（战斗时钟秒）；null 表示未倒地或敌方单位（恒无复活点）。</param>
/// <param name="RespawnPolicy">复活时机策略；缺省解码为直接复活（与历史存档逐位一致）。</param>
/// <param name="RespawnTargetIndex">指定队友存活策略的观察成员下标；-1 表示未指定。</param>
/// <param name="RespawnDeadlineSeconds">复活等待硬上限（战斗时钟秒）；null 表示无上限。</param>
public sealed record CombatantSnapshot(
    double Hitpoints,
    double Manapoints,
    double NextAttackAtSeconds,
    double AttackCount,
    double Threat,
    int PendingSkillIndex = -1,
    double ThreatBonusPoints = 0,
    double BonusAbsorptionPoints = 0,
    IReadOnlyList<double>? SkillCooldownUntil = null,
    double SkillCastCount = 0,
    IReadOnlyList<CombatBuffState>? Buffs = null,
    double? RespawnAtSeconds = null,
    CombatRespawnPolicy RespawnPolicy = CombatRespawnPolicy.Immediate,
    int RespawnTargetIndex = -1,
    double? RespawnDeadlineSeconds = null,
    double? RespawnWaitingUntilSeconds = null)
{
    // 金丹与法宝按参战单位独立结算；吞日记录起手实付，不能在命中时按余额重算。
    public double JindanMana { get; init; }
    public double MaxJindanMana { get; init; }
    public double FabaoMana { get; init; }
    public string FabaoItemId { get; init; } = "";
    public int FabaoEnhancementLevel { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double FabaoPaidMana { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double FabaoBellCarry { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double MirrorMana { get; init; }
    public double JindanThreshold { get; init; } = 50;
    public double FabaoThreshold { get; init; } = 60;
    public bool FabaoEnabled { get; init; } = true;
    public double TunriMana { get; init; }
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)]
    public CombatSummonSnapshot[]? Summons { get; init; }
    /// <summary>本场入战定格特质；恢复不读取玩家战中改动后的装配。</summary>
    public CombatTraitState Traits { get; init; } = CombatTraitState.Empty;
    /// <summary>实际排定的动作总时长（秒）；0 表示未记录。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double PendingActionDurationSeconds { get; init; }
    /// <summary>当前战内永久护盾值；缺省为 0。</summary>
    public double Shield { get; init; }
    /// <summary>天雷阵上次触发的战斗时钟秒；null 表示没有触发记录。</summary>
    public double? LastTianleiTriggerAtSeconds { get; init; }
    /// <summary>血煞阵上次触发的战斗时钟秒；null 表示没有触发记录。</summary>
    public double? LastXueshaTriggerAtSeconds { get; init; }
    /// <summary>镇岳玄阵受击反震上次触发的战斗时钟秒；null 表示没有触发记录。</summary>
    public double? LastZhenyueTriggerAtSeconds { get; init; }
    /// <summary>闪身步上次触发的战斗时钟秒；null 表示没有触发记录。</summary>
    public double? LastShanshenbuTriggerAtSeconds { get; init; }
    /// <summary>上次造成普攻/伤害技能直伤的战斗时钟秒；null 表示开战以来尚未造成直伤。</summary>
    public double? LastDirectDamageAtSeconds { get; init; }
    /// <summary>伥虎镇魂佩【恶雷】上次触发的战斗时钟秒；null 表示尚未触发。</summary>
    public double? LastEleiTriggerAtSeconds { get; init; }
    /// <summary>星陨镇灵冠【星陨】本波战斗是否已触发；缺省为 false。</summary>
    public bool StarfallTriggered { get; init; }
    /// <summary>血线转阶段当前阶段下标；缺省 -1（普通单位）。</summary>
    public int PhaseIndex { get; init; } = -1;
    /// <summary>血线转阶段内轮转游标；缺省 0。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public int PhaseRotationCursor { get; init; }
    /// <summary>血线转阶段当前赋予的额外行动速度点数；缺省 0。</summary>
    [JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)]
    public double PhaseActionSpeedBonusPoints { get; init; }
    /// <summary>快照字段的有限性/取值域校验（不含上限比对——上限依赖施法时面板）。</summary>
    internal bool IsValid => Traits is not null && Traits.IsValid && double.IsFinite(Hitpoints) && Hitpoints >= 0
        && double.IsFinite(Manapoints) && Manapoints >= 0
        && double.IsFinite(MaxJindanMana) && JindanMana >= 0 && JindanMana <= MaxJindanMana
        && double.IsFinite(FabaoMana) && FabaoMana >= 0
        && Domain.Player.FabaoRules.IsValidConfiguration(FabaoItemId, JindanThreshold, FabaoThreshold, FabaoEnhancementLevel)
        && double.IsFinite(FabaoPaidMana) && FabaoPaidMana >= 0
        && (FabaoPaidMana == 0 || FabaoEnabled && FabaoItemId is "item.fabao-bihuozhao" or "item.fabao-xuanbingzhu"
            or "item.fabao-shixuefan" or "item.fabao-fantianyin" or "item.fabao-dangmoling")
        && FabaoBellCarry is >= 0 and < 30000 && (FabaoBellCarry == 0 || FabaoItemId == "item.fabao-dangmoling" && FabaoPaidMana > 0)
        && double.IsFinite(MirrorMana) && MirrorMana >= 0
        && double.IsFinite(TunriMana) && TunriMana >= 0
        && (Summons is null || (Summons.Length is > 0 and <= 4 && Summons.All(static summon => summon is { IsValid: true })))
        && double.IsFinite(Shield) && Shield >= 0
        && double.IsFinite(NextAttackAtSeconds) && NextAttackAtSeconds >= 0
        && double.IsFinite(PendingActionDurationSeconds) && PendingActionDurationSeconds >= 0
        && double.IsFinite(AttackCount) && AttackCount >= 0
        && double.IsFinite(Threat) && Threat >= 0
        && double.IsFinite(ThreatBonusPoints) && ThreatBonusPoints >= 0
        && double.IsFinite(BonusAbsorptionPoints)
        && PendingSkillIndex >= -1
        && PhaseIndex >= -1
        && PhaseRotationCursor >= 0
        && double.IsFinite(PhaseActionSpeedBonusPoints)
        && double.IsFinite(SkillCastCount) && SkillCastCount >= 0
        && (RespawnAtSeconds is null || (double.IsFinite(RespawnAtSeconds.Value) && RespawnAtSeconds.Value >= 0))
        && Enum.IsDefined(RespawnPolicy)
        && RespawnTargetIndex is >= -1 and <= 4
        && (RespawnDeadlineSeconds is null
            || (double.IsFinite(RespawnDeadlineSeconds.Value) && RespawnDeadlineSeconds.Value >= 0))
        && (RespawnWaitingUntilSeconds is null
            || (double.IsFinite(RespawnWaitingUntilSeconds.Value) && RespawnWaitingUntilSeconds.Value >= 0))
        && (LastTianleiTriggerAtSeconds is not { } tianlei || (double.IsFinite(tianlei) && tianlei >= 0))
        && (LastXueshaTriggerAtSeconds is not { } xuesha || (double.IsFinite(xuesha) && xuesha >= 0))
        && (LastZhenyueTriggerAtSeconds is not { } zhenyue || (double.IsFinite(zhenyue) && zhenyue >= 0))
        && (LastShanshenbuTriggerAtSeconds is not { } shanshen || (double.IsFinite(shanshen) && shanshen >= 0))
        && (LastDirectDamageAtSeconds is not { } lastDmg || (double.IsFinite(lastDmg) && lastDmg >= 0))
        && (LastEleiTriggerAtSeconds is not { } elei || (double.IsFinite(elei) && elei >= 0))
        && (SkillCooldownUntil is null || SkillCooldownUntil.All(value => double.IsFinite(value) && value >= 0))
        && (Buffs is null || Buffs.All(buff => buff is not null && buff.IsValid));
}

/// <summary>
/// 单场战斗遭遇战状态聚合：玩家方盟友阵列（单人即 1 盟友）对阵同波全体敌人。
/// 组队共战时盟友即各成员的冻结面板单位（总纲 §21.13），共享剧本逐位重放。
/// </summary>
public sealed class CombatEncounterState
{
    private CombatEncounterState(string encounterId, long seed, IReadOnlyList<CombatantState> sideA,
        int selfIndex, IReadOnlyList<CombatantState> sideB, double playerRespawnSeconds,
        bool wipeEndsBattle = false, bool isSymmetric = false)
    {
        EncounterId = encounterId;
        Seed = seed;
        MemberCount = sideA.Count;
        PlayerAllies = sideA;
        SelfIndex = selfIndex;
        Enemies = sideB;
        PlayerRespawnSeconds = playerRespawnSeconds;
        WipeEndsBattle = wipeEndsBattle;
        IsSymmetric = isSymmetric;
        TraitListeners = new CombatTraitListeners(this);
    }

    /// <summary>遭遇战唯一标识</summary>
    public string EncounterId { get; }
    /// <summary>
    /// 是否为双阵营完全对称遭遇（如 PVP 斗法）：
    /// 为 true 时 SideA 与 SideB 地位完全平等，同刻动作/消耗品/Tick 采用两阶段同时生效裁决并共享统一随机通道；
    /// 为 false 时沿用 PVE 既有边界序与随机通道。
    /// </summary>
    public bool IsSymmetric { get; internal set; }
    public PoJingTrial? PoJing { get; internal set; }
    /// <summary>仅竞技场小局持有；按规范阵营记录实际扣除的敌方气血和护盾，不进入存档。</summary>
    internal double[]? ArenaEffectiveDamage { get; set; }
    /// <summary>
    /// 边界事实追踪已接入（TASK-20261112-15）：由 CombatFactTracker 置位；为 false 时
    /// 技能判定缓存不得复用（无增量折叠，复用会永久滞留过期判定）。
    /// </summary>
    internal bool WakeTracking { get; set; }
    /// <summary>战斗伪随机数种子（用于命中/暴击等确定性复现）</summary>
    public long Seed { get; }
    /// <summary>当前战斗已推进的总时间（秒）</summary>
    public double ElapsedSeconds { get; internal set; }
    /// <summary>甲侧阵营单位列表（PVE 中即 PlayerAllies，PVP 中即甲侧参战修士）。</summary>
    public IReadOnlyList<CombatantState> SideA => PlayerAllies;
    /// <summary>乙侧阵营单位列表（PVE 中即 Enemies，PVP 中即乙侧参战修士）。</summary>
    public IReadOnlyList<CombatantState> SideB => Enemies;
    /// <summary>返回指定阵营的对立阵营。</summary>
    public static CombatSide Opposite(CombatSide side) => side == CombatSide.SideA ? CombatSide.SideB : CombatSide.SideA;
    /// <summary>按阵营枚举 O(1) 读取对应侧全部单位。</summary>
    public IReadOnlyList<CombatantState> UnitsOf(CombatSide side) => side == CombatSide.SideA ? PlayerAllies : Enemies;
    /// <summary>按单位所属阵营 O(1) 读取其友方全员。</summary>
    public IReadOnlyList<CombatantState> AlliesOf(CombatantState unit) => UnitsOf(unit.Side);
    /// <summary>按单位所属阵营 O(1) 读取其敌方全员。</summary>
    public IReadOnlyList<CombatantState> OpponentsOf(CombatantState unit) => UnitsOf(Opposite(unit.Side));
    /// <summary>按单位标识在两侧阵营中查找对应单位（零 LINQ 分配）。</summary>
    public CombatantState? FindUnit(string? unitId)
    {
        if (string.IsNullOrEmpty(unitId)) return null;
        for (var i = 0; i < PlayerAllies.Count; i++)
            if (PlayerAllies[i].Id == unitId) return PlayerAllies[i];
        for (var i = 0; i < Enemies.Count; i++)
            if (Enemies[i].Id == unitId) return Enemies[i];
        return _departedSummons?.GetValueOrDefault(unitId);
    }

    /// <summary>开场甲方阵容长度，不含战中追加的召唤物。</summary>
    public int MemberCount { get; }
    private Dictionary<string, CombatantState>? _departedSummons;

    internal void AddSummon(CombatantState owner, CombatantState summon)
    {
        if (AlliesOf(owner) is not List<CombatantState> units)
        {
            units = [.. AlliesOf(owner)];
            if (owner.Side == CombatSide.SideA) PlayerAllies = units;
            else Enemies = units;
        }
        summon.SideIndex = units.Count;
        units.Add(summon);
        (owner.Summons ??= []).Add(summon);
    }

    internal void RemoveSummon(CombatantState summon)
    {
        var units = (List<CombatantState>)UnitsOf(summon.Side);
        units[summon.SummonerIndex].Summons!.Remove(summon);
        units.RemoveAt(summon.SideIndex);
        for (var i = summon.SideIndex; i < units.Count; i++) units[i].SideIndex = i;
        // 斗法剧本可能整局结束才投影事件，已退场的单位仍需按标识解析阵营。
        if (IsSymmetric) (_departedSummons ??= [])[summon.Id] = summon;
    }

    /// <summary>玩家方盟友阵列（含本机成员，按下标稳定排序；顺序即共享剧本成员序）。</summary>
    public IReadOnlyList<CombatantState> PlayerAllies { get; private set; }
    /// <summary>本机成员在盟友阵列中的下标；单人恒为 0。</summary>
    public int SelfIndex { get; }
    /// <summary>本机成员战斗单位（PlayerAllies[SelfIndex] 的便捷别名）。</summary>
    public CombatantState Player => PlayerAllies[SelfIndex];
    /// <summary>战斗内条件特质监听绑定，不进入快照；由真实入场及恢复状态重建。</summary>
    internal CombatTraitListeners TraitListeners { get; }
    /// <summary>同刻同时生效波次期间暂缓存活人数特质刷新，波末统一收口，防止先结算侧中途改写同刻后结算侧的单挑王/我要打十个层数。</summary>
    internal bool DeferAliveCountNotifications { get; set; }
    private bool _pendingAliveCountNotification;
    private bool _initialRosterTraitsApplied;

    /// <summary>新阵容的原始特质种子：先甲侧再乙侧，先于携带 Buff、持续品和录制器装配。</summary>
    internal void InitializeNewRosterTraits()
    {
        RequireUnseededRoster();
        for (var i = 0; i < PlayerAllies.Count; i++) CombatTraitRules.ApplyBattleStartTraits(PlayerAllies[i]);
        for (var i = 0; i < Enemies.Count; i++) CombatTraitRules.ApplyBattleStartTraits(Enemies[i]);
        InitializeTraitListeners();
        MarkRosterTraitsApplied();
    }

    internal void RequireUnseededRoster()
    {
        if (_initialRosterTraitsApplied)
            throw new InvalidOperationException("已经初始化或恢复的遭遇不能重授原始特质。");
    }

    internal void MarkRosterTraitsApplied() => _initialRosterTraitsApplied = true;

    /// <summary>纯快照解码和无世界门面的同步人数规则，不消费运行时 Tag。</summary>
    internal void InitializeTraitListeners()
    {
        TraitListeners.RebuildBindings();
        TraitListeners.AliveCountsChanged();
    }

    /// <summary>正式最终入场或首次挂接恢复：由遭遇人数消费者改动可见 Buff。</summary>
    internal void ReconcileAttachedTraitListeners()
    {
        TraitListeners.RebuildBindings();
        if (!TraitListeners.HasReconciliation) return;
        var sink = TriggerSink ?? throw new InvalidOperationException("已挂接战斗缺少存活人数反应派发器。");
        sink.AliveCountsChanged(this);
    }

    /// <summary>存活状态变化后的同步事件入口。同刻暂缓期间只登记一次。</summary>
    internal void NotifyAliveCountsChanged()
    {
        if (DeferAliveCountNotifications)
        {
            _pendingAliveCountNotification = true;
            return;
        }
        DispatchAliveCountNotification();
    }

    /// <summary>解除同刻暂缓并一次性刷新挂起的存活人数特质检查器。</summary>
    internal void FlushAliveCountNotifications()
    {
        DeferAliveCountNotifications = false;
        if (!_pendingAliveCountNotification) return;
        _pendingAliveCountNotification = false;
        DispatchAliveCountNotification();
    }

    private void DispatchAliveCountNotification()
    {
        if (TriggerSink is { } sink)
        {
            sink.AliveCountsChanged(this);
            return;
        }
        if (!TraitListeners.HasAliveCountListeners) return;
        if (HasAnyAttachedEntity)
            throw new InvalidOperationException("已挂接战斗缺少存活人数反应派发器。");
        TraitListeners.AliveCountsChanged();
    }

    /// <summary>整场遭遇是否存在任意已绑定 ECS 实体的参战单位（用于在派发器缺失时阻止局部解绑静默降级）。</summary>
    public bool HasAnyAttachedEntity
    {
        get
        {
            for (var i = 0; i < PlayerAllies.Count; i++)
                if (PlayerAllies[i].EntityId != -1) return true;
            for (var i = 0; i < Enemies.Count; i++)
                if (Enemies[i].EntityId != -1) return true;
            return false;
        }
    }
    /// <summary>同波全体敌方单位（含已阵亡者，按下标稳定排序）。</summary>
    public IReadOnlyList<CombatantState> Enemies { get; private set; }
    /// <summary>当前对决胜负裁决</summary>
    public CombatOutcome Outcome { get; internal set; } = CombatOutcome.Running;
    /// <summary>状态转换序号（递增帧号）</summary>
    public double Sequence { get; internal set; }
    /// <summary>
    /// 团灭分流：原地复活读条秒数（战斗时钟口径）。&gt; 0 时友方阵亡不终局，各单位各自进入躺尸窗口；
    /// 0 表示团灭即败（斗法类遭遇），玩家方全灭立即 EnemyWon 终局。
    /// </summary>
    public double PlayerRespawnSeconds { get; }
    /// <summary>
    /// 秘境全员团灭即败标记（总纲 §30.4.2）：为 true 时保留队友存活期间的战内倒地复活读条，
    /// 但任意时刻只要我方全体盟友同时倒地（<see cref="IsAllAlliesDowned"/> 为 true），不再等待复活读条，立即判定终局失败。
    /// </summary>
    public bool WipeEndsBattle { get; }
    /// <summary>
    /// 本机成员的原地复活截止点（战斗时钟秒）：阵亡瞬间置为 ElapsedSeconds + PlayerRespawnSeconds，
    /// 起身后回到 +∞。全员倒地窗口内双方不出手，回复/冷却/到期照常推进。
    /// </summary>
    public double PlayerRespawnAtSeconds { get => Player.RespawnAtSeconds; internal set => Player.RespawnAtSeconds = value; }
    /// <summary>倒地窗口判定：本机成员已阵亡且存在待触发复活点（仅原地复活模式可达）。</summary>
    public bool IsPlayerDowned => !Player.IsAlive && double.IsFinite(Player.RespawnAtSeconds);
    /// <summary>全灭判定：友方盟友全部阵亡（单人即玩家阵亡，组队即全队倒地）。</summary>
    public bool IsAllAlliesDowned
    {
        get
        {
            for (var i = 0; i < PlayerAllies.Count; i++)
                if (PlayerAllies[i].IsAlive) return false;
            return true;
        }
    }
    /// <summary>倒地盟友中最早的复活截止点；无待复活单位为 +∞。</summary>
    public double NextAllyRespawnAtSeconds
    {
        get
        {
            var next = double.PositiveInfinity;
            for (var i = 0; i < PlayerAllies.Count; i++)
                if (!PlayerAllies[i].IsAlive && PlayerAllies[i].RespawnAtSeconds < next)
                    next = PlayerAllies[i].RespawnAtSeconds;
            return next;
        }
    }
    /// <summary>
    /// 段内待派发触发器队列：伤害落账等结算点按序入队，战斗边界在同一序列点统一消费。
    /// 运行时字段，不进入快照——纯领域路径由引擎内联数学消费，ECS 宿主由 RunSystem 派发消费。
    /// </summary>
    public List<PendingCombatTrigger> PendingTriggers { get; } = [];
    /// <summary>
    /// 触发器派发口（运行时）：ECS 宿主挂接实体派发器，null 时引擎走内联数学等价路径。
    /// 不进入快照；恢复战斗由宿主在挂接时重新装配。
    /// </summary>
    internal ICombatTriggerSink? TriggerSink { get; set; }
    /// <summary>
    /// 行动级战斗单位统计簿（运行时）：由战斗入场/恢复挂接到队首行动实例账本，
    /// null 时全部结算点零成本旁路。不进入快照——簿本体随 duel 分段独立持久化。
    /// </summary>
    internal CombatUnitStatsBook? StatsBook { get; set; }
    /// <summary>
    /// 斗法紧凑行动录制器（运行时）：仅斗法推演期间挂载，PVE 恒为 null 零成本旁路。
    /// 只观察已结算结果，不参与任何随机数或状态裁决。
    /// </summary>
    public ICombatActionRecorder? ActionRecorder { get; set; }
    /// <summary>对称同刻同时生效波次缓冲区（运行时，由 Ecs 层 <c>SimultaneousCombatWave</c> 挂载）；
    /// 仅在 <see cref="IsSymmetric"/> 且同一自然边界存在 ≥2 名同时出手单位期间非空，不进入快照。</summary>
    internal object? ActiveWave { get; set; }
    /// <summary>本场开战第 0 秒特质反应（如血气化盾）是否已执行；快照恢复恒置 true 不重复触发。</summary>
    internal bool BattleStartReactionsApplied { get; set; }
    /// <summary>本波终局护盾收尾（如血气化盾剩余护盾转治疗）是否已结算。</summary>
    internal bool WaveEndShieldsSettled { get; set; }
    /// <summary>
    /// 金丹九重天劫专属道途磨炼规则（运行时挂载，不进入快照，常规战斗恒为 null 零成本旁路）；
    /// 快照恢复天劫战斗时按远征的 <see cref="CombatExpeditionState.TribulationPathId"/> 重建。
    /// </summary>
    public CombatTribulationTrial? TribulationTrial { get; set; }
    /// <summary>当前推进边界外挂的衍生事件暂存队列（例如血祭阵满额爆发）；无触发时保持 null 零分配。</summary>
    [JsonIgnore]
    public List<CombatEvent>? DerivedEvents { get; set; }
    /// <summary>将暂存的衍生事件并入外部事件列表并清空暂存。</summary>
    public void DrainDerivedEvents(ref List<CombatEvent>? target)
    {
        if (DerivedEvents is not { Count: > 0 }) return;
        (target ??= new List<CombatEvent>(DerivedEvents.Count)).AddRange(DerivedEvents);
        DerivedEvents.Clear();
    }
    /// <summary>本机成员当前集火目标：存活敌人中有效威胁最高者。</summary>
    public CombatantState? PrimaryEnemy
    {
        get
        {
            CombatantState? primary = null;
            for (var i = 0; i < Enemies.Count; i++)
            {
                var enemy = Enemies[i];
                if (enemy.IsAlive && (primary is null || enemy.EffectiveThreat > primary.EffectiveThreat))
                    primary = enemy;
            }
            return primary;
        }
    }

    /// <summary>
    /// 判定盟友此刻能否起身（总纲 §7.9.4.1 复活时机策略）。返回 true 表示立即起身；
    /// 返回 false 时 <paramref name="retryAtSeconds"/> 给出下一次判定时刻（恒大于当前时钟），
    /// 保证边界调度总能推进——等待绝不允许把复活截止点留在过去。
    /// </summary>
    /// <param name="allyIndex">待起身盟友的成员下标。</param>
    /// <param name="retryAtSeconds">条件未成立时的下一判定时刻（战斗时钟秒）。</param>
    public bool CanRespawn(int allyIndex, out double retryAtSeconds)
    {
        retryAtSeconds = double.PositiveInfinity;
        var ally = PlayerAllies[allyIndex];
        // 等待硬上限：到点强制起身，策略条件不再阻塞（避免互等僵局永久冻结战场）。
        if (ally.RespawnDeadlineSeconds <= ElapsedSeconds + 1e-12) return true;
        switch (ally.RespawnPolicy)
        {
            case CombatRespawnPolicy.AllAlliesReady:
                // 全员就绪：其余队友均存活或仍在复活读条中即视为可复活；任一队友彻底出局则继续等。
                if (AllAlliesRespawnable(allyIndex)) return true;
                retryAtSeconds = NextAllyDecisionAt(allyIndex);
                return false;
            case CombatRespawnPolicy.TargetAllyAlive:
                // 指定队友存活分支：目标下标失效（未指定/越界/指向自己）退化为直接复活。
                if (ally.RespawnTargetIndex < 0 || ally.RespawnTargetIndex >= PlayerAllies.Count
                    || ally.RespawnTargetIndex == allyIndex) return true;
                if (PlayerAllies[ally.RespawnTargetIndex].IsAlive) return true;
                retryAtSeconds = NextAllyDecisionAt(allyIndex);
                return false;
            default:
                return true;
        }

        // 下次可能的条件变化时刻：任一其他盟友的复活截止点（其起身会改变门禁输入）。
        double NextAllyDecisionAt(int selfIndex)
        {
            var next = double.PositiveInfinity;
            for (var i = 0; i < PlayerAllies.Count; i++)
            {
                if (i == selfIndex) continue;
                var other = PlayerAllies[i];
                if (other.IsAlive) continue;
                if (other.RespawnAtSeconds < next) next = other.RespawnAtSeconds;
            }
            // 门禁只看「谁能起身」，其唯一变化源是复活读条到点；叠加硬上限保证有界。
            next = Math.Min(next, ally.RespawnDeadlineSeconds);
            // 读条到点时刻可能已不早于当前时钟（同边界多个起身）：推一格最小步长防复读同一时刻。
            return next > ElapsedSeconds + 1e-12 ? next : ElapsedSeconds + RespawnRetryStepSeconds;
        }
    }

    /// <summary>等待门禁复查的最小推进步长（秒）：条件输入无变化时防止在同一时刻反复判定。</summary>
    public const double RespawnRetryStepSeconds = 1;

    /// <summary>
    /// 全员就绪判定：除自身外全部队友要么存活、要么仍有待触发的复活读条（可复活）。
    /// 单人战斗恒成立（无其他队友）。
    /// </summary>
    private bool AllAlliesRespawnable(int selfIndex)
    {
        for (var i = 0; i < PlayerAllies.Count; i++)
        {
            if (i == selfIndex) continue;
            var other = PlayerAllies[i];
            if (other.IsAlive) continue;
            // 阵亡且无待触发复活点 = 彻底出局（团灭即败遭遇）→ 条件不成立。
            if (!double.IsFinite(other.RespawnAtSeconds)) return false;
        }
        return true;
    }

    /// <summary>
    /// 创建遭遇但不决策首次出手：供宿主先注入跨战状态（灵力/冷却与战外 Buff 视图）再显式开局，
    /// 保证触发条件求值与灵力预扣都基于真实入场状态。
    /// 开局动作决策由战斗引擎侧 <c>DeterministicCombatEngine.Start</c> / <c>DecideInitialActions</c> 完成。
    /// </summary>
    public static CombatEncounterState Create(string encounterId, long seed, CombatantTemplate player,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0, bool wipeEndsBattle = false)
        => CreateAllied(encounterId, seed, [player], 0, enemies, playerRespawnSeconds, wipeEndsBattle);

    /// <summary>
    /// 创建多盟友遭遇但不决策首次出手（组队共战/召唤物）：
    /// 盟友模板顺序即共享剧本成员序，selfIndex 为本机成员下标（其单位 ID 恒为 "player"，
    /// 其余盟友 ID 为 ally:{成员下标}——各成员推演的事件标签以自身视角呈现，力学序列逐位一致）。
    /// </summary>
    public static CombatEncounterState CreateAllied(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> allies, int selfIndex,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0, bool wipeEndsBattle = false)
    {
        var encounter = CreateAlliedRoster(encounterId, seed, allies, selfIndex, enemies, playerRespawnSeconds, wipeEndsBattle);
        encounter.InitializeNewRosterTraits();
        return encounter;
    }

    /// <summary>只装配 PvE 阵容；正式新场用 Tag 初始化，恢复则直接应用完整快照。</summary>
    internal static CombatEncounterState CreateAlliedRoster(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> allies, int selfIndex,
        IReadOnlyList<CombatantTemplate> enemies, double playerRespawnSeconds = 0, bool wipeEndsBattle = false)
    {
        if (string.IsNullOrWhiteSpace(encounterId) || encounterId.Length > 128)
            throw new DomainException(DomainErrorCode.InvalidArgument, "遭遇标识无效。");
        if (allies is null || allies.Count == 0 || allies.Any(template => template?.Stats is null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "遭遇盟友阵容无效。");
        if (selfIndex < 0 || selfIndex >= allies.Count)
            throw new DomainException(DomainErrorCode.InvalidArgument, "遭遇本机成员下标无效。");
        if (enemies is null || enemies.Count == 0 || enemies.Any(template => template?.Stats is null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "遭遇敌方阵容无效。");
        if (!double.IsFinite(playerRespawnSeconds) || playerRespawnSeconds < 0)
            throw new DomainException(DomainErrorCode.InvalidArgument, "遭遇原地复活时长无效。");
        var allyStates = new CombatantState[allies.Count];
        for (var i = 0; i < allies.Count; i++)
        {
            var kind = allies[i].Kind ?? (allies[i].IsSummon ? CombatantKind.Summon : CombatantKind.Player);
            allyStates[i] = new CombatantState(i == selfIndex ? "player" : $"ally:{i}", allies[i].Stats, allies[i].Skills,
                CombatSide.SideA, kind)
            {
                SideIndex = i,
                DefinitionId = allies[i].DefinitionId,
                Name = allies[i].Name,
                Rank = allies[i].Rank,
                SkillPhases = allies[i].SkillPhases
            };
        }
        var enemyStates = new CombatantState[enemies.Count];
        for (var i = 0; i < enemies.Count; i++)
        {
            var kind = enemies[i].Kind ?? (enemies[i].IsSummon ? CombatantKind.Summon : CombatantKind.Monster);
            enemyStates[i] = new CombatantState($"enemy:{i}", enemies[i].Stats, enemies[i].Skills,
                CombatSide.SideB, kind)
            {
                SideIndex = i,
                DefinitionId = enemies[i].DefinitionId,
                Name = enemies[i].Name,
                Rank = enemies[i].Rank,
                SkillPhases = enemies[i].SkillPhases
            };
        }
        return new CombatEncounterState(encounterId, seed, allyStates, selfIndex, enemyStates, playerRespawnSeconds, wipeEndsBattle);
    }

    /// <summary>
    /// 创建双阵营完全对称遭遇（PVP 单人/多方斗法原生入口，总纲 §7.3.1 / §7.10.2）：
    /// SideA 与 SideB 地位完全平等，单位均以 <c>sideA:{i}</c> / <c>sideB:{i}</c> 对称命名、
    /// 默认身份均为 <see cref="CombatantKind.Player"/>，且启用同刻同时生效与对称随机通道。
    /// </summary>
    public static CombatEncounterState CreateSymmetric(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> sideA,
        IReadOnlyList<CombatantTemplate> sideB)
    {
        var encounter = CreateSymmetricRoster(encounterId, seed, sideA, sideB);
        encounter.InitializeNewRosterTraits();
        return encounter;
    }

    /// <summary>只装配对称阵容；正式斗法在所属遭遇根初始化原始特质。</summary>
    internal static CombatEncounterState CreateSymmetricRoster(string encounterId, long seed,
        IReadOnlyList<CombatantTemplate> sideA,
        IReadOnlyList<CombatantTemplate> sideB)
    {
        if (string.IsNullOrWhiteSpace(encounterId) || encounterId.Length > 128)
            throw new DomainException(DomainErrorCode.InvalidArgument, "遭遇标识无效。");
        if (sideA is null || sideA.Count == 0 || sideA.Any(template => template?.Stats is null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "甲侧阵营阵容无效。");
        if (sideB is null || sideB.Count == 0 || sideB.Any(template => template?.Stats is null))
            throw new DomainException(DomainErrorCode.InvalidArgument, "乙侧阵营阵容无效。");

        static CombatantState[] BuildSide(IReadOnlyList<CombatantTemplate> templates, CombatSide side, string prefix)
        {
            var states = new CombatantState[templates.Count];
            for (var i = 0; i < templates.Count; i++)
            {
                var template = templates[i];
                var kind = template.Kind ?? (template.IsSummon ? CombatantKind.Summon : CombatantKind.Player);
                states[i] = new CombatantState($"{prefix}:{i}", template.Stats, template.Skills, side, kind)
                {
                    SideIndex = i,
                    DefinitionId = template.DefinitionId,
                    Name = template.Name,
                    Rank = template.Rank,
                    SkillPhases = template.SkillPhases
                };
            }
            return states;
        }

        var sideAStates = BuildSide(sideA, CombatSide.SideA, "sideA");
        var sideBStates = BuildSide(sideB, CombatSide.SideB, "sideB");
        return new CombatEncounterState(encounterId, seed, sideAStates, 0, sideBStates,
            playerRespawnSeconds: 0, wipeEndsBattle: true, isSymmetric: true);
    }

    /// <summary>从持久化快照恢复一场多敌遭遇战。</summary>
    public static CombatEncounterState Restore(
        string encounterId,
        long seed,
        CombatantTemplate player,
        CombatantSnapshot playerSnapshot,
        IReadOnlyList<CombatantTemplate> enemies,
        IReadOnlyList<CombatantSnapshot> enemySnapshots,
        double elapsedSeconds,
        CombatOutcome outcome,
        double sequence = 0,
        double playerRespawnSeconds = 0,
        double playerRespawnAtSeconds = double.PositiveInfinity,
        bool wipeEndsBattle = false)
        => Restore(encounterId, seed, player, playerSnapshot, enemies, enemySnapshots, elapsedSeconds, outcome,
            sequence, playerRespawnSeconds, playerRespawnAtSeconds, wipeEndsBattle, deferTraitReconciliation: false);

    // 正式队首装配可将人数对账留给同一请求中的遭遇 Tag；公开的纯恢复仍返回已对账状态。
    internal static CombatEncounterState Restore(
        string encounterId, long seed, CombatantTemplate player, CombatantSnapshot playerSnapshot,
        IReadOnlyList<CombatantTemplate> enemies, IReadOnlyList<CombatantSnapshot> enemySnapshots,
        double elapsedSeconds, CombatOutcome outcome, double sequence, double playerRespawnSeconds,
        double playerRespawnAtSeconds, bool wipeEndsBattle, bool deferTraitReconciliation)
    {
        if (!double.IsFinite(playerRespawnAtSeconds) && playerRespawnAtSeconds != double.PositiveInfinity)
            throw new DomainException(DomainErrorCode.InvalidArgument, "持久化复活截止点无效。");
        var snapshot = playerSnapshot with
        {
            RespawnAtSeconds = double.IsFinite(playerRespawnAtSeconds) ? playerRespawnAtSeconds : null
        };
        return RestoreAllied(encounterId, seed, [player], [snapshot], 0, enemies, enemySnapshots,
            elapsedSeconds, outcome, sequence, playerRespawnSeconds, wipeEndsBattle, deferTraitReconciliation);
    }

    /// <summary>
    /// 从持久化快照恢复一场多盟友遭遇战：盟友模板/快照顺序即共享剧本成员序，
    /// 各成员的倒地复活截止点由各自快照字段回填（单人路径等价于仅玩家携带该字段）。
    /// </summary>
    public static CombatEncounterState RestoreAllied(
        string encounterId,
        long seed,
        IReadOnlyList<CombatantTemplate> allies,
        IReadOnlyList<CombatantSnapshot> allySnapshots,
        int selfIndex,
        IReadOnlyList<CombatantTemplate> enemies,
        IReadOnlyList<CombatantSnapshot> enemySnapshots,
        double elapsedSeconds,
        CombatOutcome outcome,
        double sequence = 0,
        double playerRespawnSeconds = 0,
        bool wipeEndsBattle = false)
        => RestoreAllied(encounterId, seed, allies, allySnapshots, selfIndex, enemies, enemySnapshots,
            elapsedSeconds, outcome, sequence, playerRespawnSeconds, wipeEndsBattle, deferTraitReconciliation: false);

    internal static CombatEncounterState RestoreAllied(
        string encounterId, long seed, IReadOnlyList<CombatantTemplate> allies, IReadOnlyList<CombatantSnapshot> allySnapshots,
        int selfIndex, IReadOnlyList<CombatantTemplate> enemies, IReadOnlyList<CombatantSnapshot> enemySnapshots,
        double elapsedSeconds, CombatOutcome outcome, double sequence, double playerRespawnSeconds,
        bool wipeEndsBattle, bool deferTraitReconciliation)
    {
        // 恢复只装配阵容：Buff 与动作完整取自快照，不重授原始特质或重复预扣灵力。
        var encounter = CreateAlliedRoster(encounterId, seed, allies, selfIndex, enemies, playerRespawnSeconds, wipeEndsBattle);
        if (allySnapshots is null || allySnapshots.Count != allies.Count
            || enemySnapshots is null || enemySnapshots.Count != enemies.Count
            || !double.IsFinite(elapsedSeconds) || elapsedSeconds < 0
            || !double.IsFinite(sequence) || sequence < 0
            || !Enum.IsDefined(outcome))
            throw new DomainException(DomainErrorCode.InvalidArgument, "持久化战斗状态无效。");
        for (var i = 0; i < allies.Count; i++)
            ApplySnapshot(encounter.PlayerAllies[i], allySnapshots[i], allies[i].Stats.MaxHitpoints, allies[i].Stats.MaxManapoints);
        for (var i = 0; i < enemies.Count; i++)
            ApplySnapshot(encounter.Enemies[i], enemySnapshots[i], enemies[i].Stats.MaxHitpoints, enemies[i].Stats.MaxManapoints);
        encounter.ElapsedSeconds = elapsedSeconds;
        encounter.Outcome = outcome;
        encounter.Sequence = sequence;
        encounter.BattleStartReactionsApplied = true;
        encounter.WaveEndShieldsSettled = outcome != CombatOutcome.Running;
        // 复活截止点只在倒地窗口内有意义：存活单位携带该字段、或截止点早于当前时钟、
        // 或遭遇禁止原地复活却携带截止点，均属损坏快照。
        for (var i = 0; i < allies.Count; i++)
        {
            var respawnAt = encounter.PlayerAllies[i].RespawnAtSeconds;
            if (double.IsFinite(respawnAt)
                && (encounter.PlayerAllies[i].IsAlive || respawnAt < elapsedSeconds || playerRespawnSeconds <= 0))
                throw new DomainException(DomainErrorCode.InvalidArgument, "持久化复活截止点与生命状态不一致。");
        }
        RestoreSummons(allySnapshots, CombatSide.SideA);
        if (encounterId == PoJingTrial.EncounterId) RestoreSummons(enemySnapshots, CombatSide.SideB);

        void RestoreSummons(IReadOnlyList<CombatantSnapshot> snapshots, CombatSide side)
        {
            if (!snapshots.Any(static snapshot => snapshot.Summons is not null)) return;
            var summons = snapshots.SelectMany((snapshot, owner) =>
                (snapshot.Summons ?? []).Select(summon => (owner, summon)));
            foreach (var (owner, saved) in summons.OrderBy(static pair => pair.summon.SideIndex))
            {
                if (saved.SideIndex != encounter.UnitsOf(side).Count || saved.ExpiresAtSeconds <= elapsedSeconds
                    || !saved.BelongsTo(side, owner) || encounter.FindUnit(saved.Id) is not null)
                    throw new DomainException(DomainErrorCode.InvalidArgument, "持久化召唤物位置、标识或时限无效。");
                var summon = new CombatantState(saved.Id, saved.Stats, side: side, kind: CombatantKind.Summon)
                {
                    Name = saved.Name, SummonerIndex = owner, SummonSourceId = saved.SourceId,
                    SummonExpiresAtSeconds = saved.ExpiresAtSeconds
                };
                ApplySnapshot(summon, saved.State, saved.Stats.MaxHitpoints, saved.Stats.MaxManapoints);
                encounter.AddSummon(encounter.UnitsOf(side)[owner], summon);
            }
        }
        if (!deferTraitReconciliation) encounter.InitializeTraitListeners();
        encounter._initialRosterTraitsApplied = true;
        var alliesAlive = !encounter.IsAllAlliesDowned;
        var respawnPending = false;
        for (var i = 0; i < allies.Count; i++)
            respawnPending |= double.IsFinite(encounter.PlayerAllies[i].RespawnAtSeconds);
        var expectedOutcome = (alliesAlive, encounter.Enemies.Any(static e => e.IsAlive)) switch
        {
            // 倒地等待原地复活不是终局（秘境全员团灭即败模式除外）：存活敌人或已被跳死全灭都保持 Running，起身后统一裁定。
            (false, _) when !wipeEndsBattle && respawnPending => CombatOutcome.Running,
            (true, true) => CombatOutcome.Running,
            (true, false) => CombatOutcome.PlayerWon,
            (false, true) => CombatOutcome.EnemyWon,
            _ => CombatOutcome.Draw
        };
        if (outcome != expectedOutcome)
            throw new DomainException(DomainErrorCode.InvalidArgument, "持久化战斗结果与生命状态不一致。");
        return encounter;
    }

    /// <summary>导出指定单位的可持久化快照。</summary>
    public static CombatantSnapshot Snapshot(CombatantState state)
        => new(state.Hitpoints, state.Manapoints, state.NextAttackAtSeconds, state.AttackCount,
            state.Threat, state.PendingSkillIndex, state.ThreatBonusPoints, state.BonusAbsorptionPoints,
            state.SkillCooldownUntil?.ToArray(), state.SkillCastCount,
            state.Buffs.Count == 0 ? null : state.Buffs.ToArray(),
            double.IsFinite(state.RespawnAtSeconds) ? state.RespawnAtSeconds : null,
            state.RespawnPolicy,
            state.RespawnTargetIndex,
            double.IsFinite(state.RespawnDeadlineSeconds) ? state.RespawnDeadlineSeconds : null,
            double.IsFinite(state.RespawnWaitingUntilSeconds) ? state.RespawnWaitingUntilSeconds : null)
        {
            Traits = state.TraitState,
            JindanMana = state.JindanMana,
            MaxJindanMana = state.MaxJindanMana,
            FabaoMana = state.FabaoMana,
            FabaoItemId = state.FabaoItemId,
            FabaoEnhancementLevel = state.FabaoEnhancementLevel,
            FabaoPaidMana = state.FabaoPaidMana,
            FabaoBellCarry = state.FabaoBellCarry,
            MirrorMana = state.MirrorMana,
            JindanThreshold = state.JindanThreshold,
            FabaoThreshold = state.FabaoThreshold,
            FabaoEnabled = state.FabaoEnabled,
            TunriMana = state.TunriMana,
            Summons = state.Summons is { Count: > 0 } summons
                ? summons.Select(static unit => new CombatSummonSnapshot(unit.Id, unit.Name!, unit.SummonSourceId!,
                    unit.SideIndex, unit.Stats, unit.SummonExpiresAtSeconds, Snapshot(unit))).ToArray()
                : null,
            Shield = state.Shield,
            PendingActionDurationSeconds = state.PendingActionDurationSeconds,
            LastTianleiTriggerAtSeconds = state.LastTianleiTriggerAtSeconds >= 0 ? state.LastTianleiTriggerAtSeconds : null,
            LastXueshaTriggerAtSeconds = state.LastXueshaTriggerAtSeconds >= 0 ? state.LastXueshaTriggerAtSeconds : null,
            LastZhenyueTriggerAtSeconds = state.LastZhenyueTriggerAtSeconds >= 0 ? state.LastZhenyueTriggerAtSeconds : null,
            LastShanshenbuTriggerAtSeconds = state.LastShanshenbuTriggerAtSeconds >= 0 ? state.LastShanshenbuTriggerAtSeconds : null,
            LastDirectDamageAtSeconds = state.LastDirectDamageAtSeconds >= 0 ? state.LastDirectDamageAtSeconds : null,
            LastEleiTriggerAtSeconds = state.LastEleiTriggerAtSeconds >= 0 ? state.LastEleiTriggerAtSeconds : null,
            StarfallTriggered = state.StarfallTriggered,
            PhaseIndex = state.PhaseIndex,
            PhaseRotationCursor = state.PhaseRotationCursor,
            PhaseActionSpeedBonusPoints = state.PhaseActionSpeedBonusPoints
        };

    internal static void ApplySnapshot(CombatantState state, CombatantSnapshot snapshot, double maxHitpoints, double maxManapoints)
    {
        if (!snapshot.IsValid || (state.SummonSourceId == "item.fabao-sanshengjing") != (snapshot.MirrorMana > 0))
            throw new DomainException(DomainErrorCode.InvalidArgument, "持久化战斗单位状态无效。");
        // 上限来自恢复时点解析面板，随装备/Buff/境界/配表漂移；历史快照可合法超出，越界按上限钳制。
        state.Hitpoints = Math.Max(0, Math.Min(snapshot.Hitpoints, maxHitpoints));
        state.Manapoints = Math.Max(0, Math.Min(snapshot.Manapoints, maxManapoints));
        state.Shield = state.Hitpoints > 1e-12 ? Math.Max(0, snapshot.Shield) : 0;
        state.NextAttackAtSeconds = snapshot.NextAttackAtSeconds;
        state.PendingActionDurationSeconds = snapshot.PendingActionDurationSeconds;
        state.JindanMana = snapshot.JindanMana;
        state.MaxJindanMana = snapshot.MaxJindanMana;
        state.FabaoMana = snapshot.FabaoMana;
        state.FabaoItemId = snapshot.FabaoItemId;
        state.FabaoEnhancementLevel = snapshot.FabaoEnhancementLevel;
        state.FabaoPaidMana = snapshot.FabaoPaidMana;
        state.FabaoBellCarry = snapshot.FabaoBellCarry;
        state.MirrorMana = snapshot.MirrorMana;
        state.JindanThreshold = snapshot.JindanThreshold;
        state.FabaoThreshold = snapshot.FabaoThreshold;
        state.FabaoEnabled = snapshot.FabaoEnabled;
        state.TunriMana = snapshot.TunriMana;
        state.AttackCount = snapshot.AttackCount;
        state.Threat = snapshot.Threat;
        state.ThreatBonusPoints = snapshot.ThreatBonusPoints;
        state.BonusAbsorptionPoints = snapshot.BonusAbsorptionPoints;
        // 配表技能槽数量可能随版本变化：越界的吟唱槽位回退为普攻出手。
        state.PendingSkillIndex = snapshot.PendingSkillIndex >= 0 && snapshot.PendingSkillIndex < state.Skills.Count
            ? snapshot.PendingSkillIndex : -1;
        if (state.Skills.Count > 0)
        {
            var restoredCooldowns = new double[state.Skills.Count];
            if (snapshot.SkillCooldownUntil is { } saved)
            {
                var copyCount = Math.Min(saved.Count, state.Skills.Count);
                for (var i = 0; i < copyCount; i++)
                    restoredCooldowns[i] = saved[i];
            }
            state.SkillCooldownUntil = restoredCooldowns;
        }
        else
        {
            state.SkillCooldownUntil = null;
        }
        state.SkillCastCount = snapshot.SkillCastCount;
        state.LastTianleiTriggerAtSeconds = snapshot.LastTianleiTriggerAtSeconds ?? -1;
        state.LastXueshaTriggerAtSeconds = snapshot.LastXueshaTriggerAtSeconds ?? -1;
        state.LastZhenyueTriggerAtSeconds = snapshot.LastZhenyueTriggerAtSeconds ?? -1;
        state.LastShanshenbuTriggerAtSeconds = snapshot.LastShanshenbuTriggerAtSeconds ?? -1;
        state.LastDirectDamageAtSeconds = snapshot.LastDirectDamageAtSeconds ?? -1;
        state.LastEleiTriggerAtSeconds = snapshot.LastEleiTriggerAtSeconds ?? -1;
        state.StarfallTriggered = snapshot.StarfallTriggered;
        state.SetPhaseState(snapshot.PhaseIndex, snapshot.PhaseRotationCursor, snapshot.PhaseActionSpeedBonusPoints);
        // 倒地复活截止点随快照恢复（友方单位口径）；null 表示未倒地。
        state.RespawnAtSeconds = snapshot.RespawnAtSeconds ?? double.PositiveInfinity;
        // 复活时机策略与等待上限随快照恢复：等待期间跨进程重启不丢失门禁输入。
        state.RespawnPolicy = snapshot.RespawnPolicy;
        state.RespawnTargetIndex = snapshot.RespawnTargetIndex;
        state.RespawnDeadlineSeconds = snapshot.RespawnDeadlineSeconds ?? double.PositiveInfinity;
        state.RespawnWaitingUntilSeconds = snapshot.RespawnWaitingUntilSeconds ?? double.PositiveInfinity;
        // 战内 Buff 随快照恢复：过期时刻是战斗时钟值，恢复后按原时刻到期，事件序列不漂移。
        state.ReplaceBuffs(snapshot.Buffs);
        if (!state.IsAlive || (state.Stats.EquipmentPassives & EquipmentPassives.Mingmie) == 0) state.ClearMingmie();
        state.RestoreTraits(snapshot.Traits);
    }
}

/// <summary>
/// 战斗单次攻击/受创事件明细。
/// </summary>
public sealed record CombatEvent(
    double AtSeconds,
    string AttackerId,
    string TargetId,
    double Damage,
    bool Hit,
    CombatDamageKind DamageKind,
    double TargetHitpointsAfter)
{
    [JsonIgnore] internal ArenaEventDetail? Arena { get; init; }
    /// <summary>斗法动作的首个结算事件携带排定时长；衍生落账不挂读条。只在编排剧本时消费。</summary>
    [JsonIgnore]
    internal double ActionDurationSeconds { get; set; }
    /// <summary>本次攻击是否暴击。</summary>
    public bool Critical { get; init; }
    /// <summary>本次攻击是否触发破防（攻方破拆胜出）。</summary>
    public bool Break { get; init; }
    /// <summary>本次攻击是否被招架（守方招架胜出）。</summary>
    public bool Parried { get; init; }
    /// <summary>施放事件的技能 ID；普通攻击为空。</summary>
    public string? AbilityId { get; init; }
    /// <summary>施放事件切态显示名覆写（如斩玉切态为踏云）；为空时按 AbilityId 查真源名称。</summary>
    public string? AbilityNameOverride { get; init; }
    /// <summary>施放事件的治疗量（伤害事件为 0）。</summary>
    public double Healing { get; init; }
    /// <summary>事件结算完成时刻出手方的剩余灵力；衍生事件（反伤等）不携带则为 null。</summary>
    public double? AttackerManapointsAfter { get; init; }
    /// <summary>事件结算完成时刻受击方的剩余灵力；衍生事件不携带则为 null。</summary>
    public double? TargetManapointsAfter { get; init; }
    /// <summary>事件结算完成时刻出手方的剩余护盾；衍生事件不携带则为 null。</summary>
    public double? AttackerShieldAfter { get; init; }
    /// <summary>事件结算完成时刻受击方的剩余护盾；衍生事件不携带则为 null。</summary>
    public double? TargetShieldAfter { get; init; }
}

/// <summary>仅竞技场记录。事件与同刻伤害共用回执，波末按实际落账回填，不依赖事件下标。</summary>
internal sealed class ArenaEventDetail(string kind)
{
    internal string Kind { get; } = kind;
    internal double? HpLost { get; set; }
    internal double? ShieldAbsorbed { get; set; }
    internal double ManaDrained { get; set; }
    internal double ManaRestored { get; set; }
}

/// <summary>
/// 战斗步进切片结算结果帧。
/// </summary>
/// <param name="EncounterId">本次步进的遭遇定义 ID。</param>
/// <param name="FromSeconds">切片起始战斗时钟（秒）。</param>
/// <param name="ToSeconds">切片结束战斗时钟（秒）。</param>
/// <param name="Outcome">切片结束时的战斗结局；未分出胜负为 Running。</param>
/// <param name="Events">切片内按时间序的攻击/受创事件明细。</param>
/// <param name="Sequence">切片序号，用于回放端校验切片连续性。</param>
/// <param name="PlayerDeathTimestamps">本段内本机玩家阵亡的战斗时钟时刻（仅原地复活模式可多次出现）。</param>
/// <param name="PlayerRespawnTimestamps">本段内本机玩家原地起身的战斗时钟时刻。</param>
/// <param name="AllyDeathMarks">本段内非本机队友阵亡的（成员下标, 战斗时钟时刻）；单人恒为 null。</param>
/// <param name="AllyRespawnMarks">本段内非本机队友原地起身的（成员下标, 战斗时钟时刻）；单人恒为 null。</param>
public sealed record CombatAdvanceResult(
    string EncounterId,
    double FromSeconds,
    double ToSeconds,
    CombatOutcome Outcome,
    IReadOnlyList<CombatEvent> Events,
    double Sequence,
    IReadOnlyList<double>? PlayerDeathTimestamps = null,
    IReadOnlyList<double>? PlayerRespawnTimestamps = null,
    IReadOnlyList<(int MemberIndex, double AtSeconds)>? AllyDeathMarks = null,
    IReadOnlyList<(int MemberIndex, double AtSeconds)>? AllyRespawnMarks = null);

/// <summary>妖兽试炼远征阶段；状态会随行动队列一同持久化。</summary>
public enum CombatExpeditionPhase : byte
{
    /// <summary>首次搜寻遭遇目标</summary>
    InitialSearch = 0,
    /// <summary>击败上一场敌人后搜寻下一场遭遇</summary>
    Search = 1,
    /// <summary>与当前敌人交战</summary>
    Combat = 2,
    /// <summary>重生中。</summary>
    Respawning = 3,
    /// <summary>斗法匹配等待中：由运行时撮合挂载对手，期间不消耗战斗时间。</summary>
    DuelPending = 4,
    /// <summary>斗法剧本回放中：战斗结果已确定性锁定，按时间轴逐事件回放。</summary>
    Duel = 5
}

/// <summary>远征波次中单个敌人的可持久化战斗快照：与玩家共用同一 <see cref="CombatantSnapshot"/> 形态。</summary>
/// <param name="EnemyId">敌人实例 ID。</param>
/// <param name="State">敌人完整战斗快照（属性/吟唱/冷却/施放计数）。</param>
/// <param name="PendingAbilityId">正在吟唱的技能 ID（展示用；出手决策以 State.PendingSkillIndex 为准）。</param>
/// <param name="PendingActionDurationSeconds">当前动作总时长秒数（吟唱时长或普攻间隔，展示用）。</param>
public sealed record ExpeditionEnemyState(
    string EnemyId,
    CombatantSnapshot State,
    string? PendingAbilityId = null,
    double PendingActionDurationSeconds = 0);

/// <summary>远征波次中其他队伍成员的可持久化战斗快照：与本机成员共用同一 <see cref="CombatantSnapshot"/> 形态。</summary>
/// <param name="MemberIndex">成员在共享剧本 Members 序列中的下标（决定盟友单位 ID ally:{i} 与出手次序）。</param>
/// <param name="State">成员完整战斗快照（属性/吟唱/冷却/施放计数/倒地复活点）；搜索相位只承载气血/灵力镜像。</param>
/// <param name="PendingAbilityId">正在吟唱的技能 ID（展示用；出手决策以 State.PendingSkillIndex 为准）。</param>
/// <param name="PendingActionDurationSeconds">当前动作总时长秒数（吟唱时长或普攻间隔，展示用）。</param>
/// <param name="CombatSkills">跨战技能状态（冷却/吟唱）——波间搜索相位按真实墙钟推进折算，与本机 Combat.Skills 同口径。</param>
/// <param name="CombatBuffs">战内 Buff 跨波携带态（剩余秒数、战斗时钟口径）——搜寻相位时钟冻结，与本机 Combat.Buffs 同口径。</param>
public sealed record ExpeditionAllyState(
    int MemberIndex,
    CombatantSnapshot State,
    string? PendingAbilityId = null,
    double PendingActionDurationSeconds = 0,
    PlayerCombatSkillState? CombatSkills = null,
    PlayerCombatBuffState? CombatBuffs = null);

/// <summary>
/// 可持久化的妖兽试炼远征状态。
/// 只保存确定性恢复所需的标量，不保存 CombatEncounterState 引用。
/// </summary>
public sealed record CombatExpeditionState(
    string EncounterId,
    CombatExpeditionPhase Phase,
    double PhaseElapsedSeconds,
    double PhaseDurationSeconds,
    long Seed,
    double BattleElapsedSeconds,
    double PlayerHitpoints,
    double PlayerManapoints,
    double PlayerNextAttackAtSeconds,
    double PlayerAttackCount,
    double PlayerThreat,
    CombatOutcome Outcome,
    int WaveNumber = 1,
    IReadOnlyList<ExpeditionEnemyState>? Enemies = null)
{
    /// <summary>斗法回放载荷；Phase == Duel 时必须非空，其余相位必须为 null。</summary>
    public DuelPlaybackState? Duel { get; init; }
    /// <summary>本波入场前斗法撮合已失败标记：避免匹配失败后下一场战斗反复进入等待。</summary>
    public bool DuelSeekFailed { get; init; }
    /// <summary>
    /// 玩家单位的完整战斗快照：吟唱槽位、逐槽冷却、施放计数与战内 Buff 的恢复依据；
    /// 上方的 Player* 标量字段是面向协议展示的镜像，Combat 相位必须携带完整快照。
    /// </summary>
    public CombatantSnapshot? PlayerState { get; init; }
    /// <summary>单人同行动的双极跨波携带；非交锋相位只保存剩余战斗秒数，不使用角色级携带态。</summary>
    public PlayerCombatBuffState? SoloConversionCarry { get; init; }
    /// <summary>单人波开场的功法 ID、等级与自定义条件；恢复本波时读条和冷却仍绑定原功法。</summary>
    public CombatWaveAbility[]? PlayerWaveAbilities { get; init; }
    /// <summary>
    /// 原地复活截止点（战斗时钟秒）：仅原地复活遭遇的倒地窗口内非空，
    /// 其余相位与存活状态必须为 null。倒地窗口内 Enemies 保持原波次阵容不拆场。
    /// </summary>
    public double? PlayerRespawnAtSeconds { get; init; }
    /// <summary>
    /// 遭遇供给模式：true 表示显式钉死（CreateEncounter 手动入战/服务入口），与地点无关、
    /// 任何节点均可续跑；false 表示经节点遭遇池选出，迁地时按驻留节点池判定是否重锚。
    /// 旧存档缺省为 false——历史远征皆出自节点池，天然按池选口径处理。
    /// </summary>
    public bool IsPinned { get; init; }
    /// <summary>
    /// 池选远征的产出节点，仅作诊断记录；旧存档缺省为 null，不影响重锚判定（以 IsPinned 为准）。
    /// </summary>
    public string? OriginNodeId { get; init; }
    /// <summary>
    /// 行动参与会话中本机成员在共享剧本 Members 序列中的下标；单人恒为 0。
    /// </summary>
    public int SelfIndex { get; init; }
    /// <summary>
    /// 其他参与成员的战斗快照（参与会话全相位携带；单人恒为 null）。
    /// Combat 相位承载完整战斗快照，波间搜索/复活相位退化为气血灵力 + 技能冷却镜像（跨波携带）。
    /// 成员顺序按 MemberIndex 对应参与规格 Members 序列，本机成员仍由 PlayerState/Player* 镜像承载。
    /// </summary>
    public IReadOnlyList<ExpeditionAllyState>? Allies { get; init; }
    /// <summary>秘境副本 ID（仅秘境行动携带；野外遭遇恒为 null，可缺省解码）。</summary>
    public string? DungeonId { get; init; }
    /// <summary>秘境总波数（标准为 10；仅秘境行动携带，可缺省解码）。</summary>
    public int? DungeonTotalWaves { get; init; }
    /// <summary>本局秘境是否已于第 1 波开局扣除体力（用于跨波与重启幂等防重复扣费；开启下把时归 false）。</summary>
    public bool DungeonEnergyCharged { get; init; }
    /// <summary>金丹九重天劫所选道途 ID（仅渡劫行动携带，如 <c>jindan.tianzhu</c>；其余行动恒为 null）。</summary>
    public string? TribulationPathId { get; init; }
    public PoJingTrial? PoJing { get; init; }
    /// <summary>金丹九重天劫本次起始重数（1..9；开辟新道途为 1，同道途补劫为当前最高品阶 + 1）。</summary>
    public int? TribulationStartWave { get; init; }
    /// <summary>金丹九重天劫开局定格的渡劫者境界等级（用于跨波与离线恢复一致的期望基准倍数）。</summary>
    public int? TribulationRealmLevel { get; init; }
    /// <summary>
    /// 最近一次推进产生的基础战斗事件流（命中/闪避/破招/拆招/暴击），用于快照下发前端战场浮字与打击反馈。
    /// 仅作为快照下发的瞬时表现通道，不参与存档持久化与确定性状态比较。
    /// </summary>
    [property: JsonIgnore]
    public IReadOnlyList<CombatEvent>? RecentEvents { get; init; }
    /// <summary>搜寻窗口终点零秒入战前的战外气血基线（仅内存态瞬时标记，供同窗口 5s 自然回复按搜寻期真实缺口结算，不入存档）。</summary>
    [property: JsonIgnore]
    public double? EntryPreCombatHitpoints { get; init; }
    /// <summary>搜寻窗口终点零秒入战前的战外灵力基线（仅内存态瞬时标记，供同窗口 5s 自然回复按搜寻期真实缺口结算，不入存档）。</summary>
    [property: JsonIgnore]
    public double? EntryPreCombatManapoints { get; init; }

    /// <summary>按确定性持久化字段比较两个远征状态是否相等：忽略瞬时 <see cref="RecentEvents"/>，并对 <see cref="PlayerWaveAbilities"/> 执行深值比较。</summary>
    public bool Equals(CombatExpeditionState? other)
    {
        if (ReferenceEquals(this, other)) return true;
        if (other is null) return false;
        return EncounterId == other.EncounterId
            && Phase == other.Phase
            && PhaseElapsedSeconds.Equals(other.PhaseElapsedSeconds)
            && PhaseDurationSeconds.Equals(other.PhaseDurationSeconds)
            && Seed == other.Seed
            && BattleElapsedSeconds.Equals(other.BattleElapsedSeconds)
            && PlayerHitpoints.Equals(other.PlayerHitpoints)
            && PlayerManapoints.Equals(other.PlayerManapoints)
            && PlayerNextAttackAtSeconds.Equals(other.PlayerNextAttackAtSeconds)
            && PlayerAttackCount.Equals(other.PlayerAttackCount)
            && PlayerThreat.Equals(other.PlayerThreat)
            && Outcome == other.Outcome
            && WaveNumber == other.WaveNumber
            && EqualityComparer<IReadOnlyList<ExpeditionEnemyState>>.Default.Equals(Enemies, other.Enemies)
            && EqualityComparer<DuelPlaybackState>.Default.Equals(Duel, other.Duel)
            && DuelSeekFailed == other.DuelSeekFailed
            && EqualityComparer<CombatantSnapshot>.Default.Equals(PlayerState, other.PlayerState)
            && EqualityComparer<PlayerCombatBuffState>.Default.Equals(SoloConversionCarry, other.SoloConversionCarry)
            && CombatWaveAbility.Same(PlayerWaveAbilities, other.PlayerWaveAbilities)
            && Nullable.Equals(PlayerRespawnAtSeconds, other.PlayerRespawnAtSeconds)
            && IsPinned == other.IsPinned
            && OriginNodeId == other.OriginNodeId
            && SelfIndex == other.SelfIndex
            && EqualityComparer<IReadOnlyList<ExpeditionAllyState>>.Default.Equals(Allies, other.Allies)
            && DungeonId == other.DungeonId
            && DungeonTotalWaves == other.DungeonTotalWaves
            && DungeonEnergyCharged == other.DungeonEnergyCharged
            && PoJing == other.PoJing
            && TribulationPathId == other.TribulationPathId
            && TribulationStartWave == other.TribulationStartWave
            && TribulationRealmLevel == other.TribulationRealmLevel;
    }

    /// <summary>基于与 <see cref="Equals(CombatExpeditionState?)"/> 一致的确定性字段计算哈希码（排除瞬时 <see cref="RecentEvents"/>）。</summary>
    public override int GetHashCode()
    {
        var hash = new HashCode();
        hash.Add(EncounterId);
        hash.Add(Phase);
        hash.Add(PhaseElapsedSeconds);
        hash.Add(PhaseDurationSeconds);
        hash.Add(Seed);
        hash.Add(BattleElapsedSeconds);
        hash.Add(PlayerHitpoints);
        hash.Add(PlayerManapoints);
        hash.Add(PlayerNextAttackAtSeconds);
        hash.Add(PlayerAttackCount);
        hash.Add(PlayerThreat);
        hash.Add(Outcome);
        hash.Add(WaveNumber);
        hash.Add(Enemies);
        hash.Add(Duel);
        hash.Add(DuelSeekFailed);
        hash.Add(PlayerState);
        hash.Add(SoloConversionCarry);
        if (PlayerWaveAbilities is not null)
            foreach (var ability in PlayerWaveAbilities) hash.Add(ability.Slot);
        hash.Add(PlayerRespawnAtSeconds);
        hash.Add(IsPinned);
        hash.Add(OriginNodeId);
        hash.Add(SelfIndex);
        hash.Add(Allies);
        hash.Add(DungeonId);
        hash.Add(DungeonTotalWaves);
        hash.Add(DungeonEnergyCharged);
        hash.Add(PoJing);
        hash.Add(TribulationPathId);
        hash.Add(TribulationStartWave);
        hash.Add(TribulationRealmLevel);
        return hash.ToHashCode();
    }
    /// <summary>校验远征状态是否满足持久化不变量。</summary>
    public bool IsValid => !string.IsNullOrWhiteSpace(EncounterId) && EncounterId.Length <= 128
        && Enum.IsDefined(Phase)
        && double.IsFinite(PhaseElapsedSeconds) && PhaseElapsedSeconds >= 0
        && double.IsFinite(PhaseDurationSeconds) && (Phase is CombatExpeditionPhase.Combat or CombatExpeditionPhase.DuelPending or CombatExpeditionPhase.Duel ? PhaseDurationSeconds >= 0 : PhaseDurationSeconds > 0)
        && (Phase is CombatExpeditionPhase.Combat or CombatExpeditionPhase.DuelPending or CombatExpeditionPhase.Duel || PhaseElapsedSeconds <= PhaseDurationSeconds + 1e-9)
        && double.IsFinite(BattleElapsedSeconds) && BattleElapsedSeconds >= 0
        && double.IsFinite(PlayerHitpoints) && PlayerHitpoints >= 0
        && double.IsFinite(PlayerManapoints) && PlayerManapoints >= 0
        && double.IsFinite(PlayerNextAttackAtSeconds) && PlayerNextAttackAtSeconds >= 0
        && double.IsFinite(PlayerAttackCount) && PlayerAttackCount >= 0
        && double.IsFinite(PlayerThreat) && PlayerThreat >= 0
        && Enum.IsDefined(Outcome)
        && WaveNumber >= 1
        && (Enemies is null || (Enemies.Count <= EncounterWaveSelector.MaxAlliedWaveSize && Enemies.All(enemy => enemy is not null
            && !string.IsNullOrWhiteSpace(enemy.EnemyId) && enemy.EnemyId.Length <= 128
            && enemy.State is not null && enemy.State.IsValid
            && double.IsFinite(enemy.PendingActionDurationSeconds) && enemy.PendingActionDurationSeconds >= 0)))
        && (PlayerState is null || PlayerState.IsValid)
        && (SoloConversionCarry is null || (Phase != CombatExpeditionPhase.Combat && SoloConversionCarry.IsValid))
        && (Allies is null || (Allies.Count is >= 1 and <= 4 && Allies.All(ally => ally is not null
            && ally.MemberIndex >= 0 && ally.MemberIndex <= 4 && ally.State is not null && ally.State.IsValid
            && (ally.CombatBuffs is null || ally.CombatBuffs.IsValid)
            && double.IsFinite(ally.PendingActionDurationSeconds) && ally.PendingActionDurationSeconds >= 0)
            && Allies.Select(ally => ally.MemberIndex).Distinct().Count() == Allies.Count))
        && SelfIndex >= 0 && SelfIndex <= 4
        && (Allies is null || Allies.All(ally => ally.MemberIndex != SelfIndex))
        && (OriginNodeId is null || (OriginNodeId.Length is > 0 and <= 128))
        && (DungeonId is null || (DungeonId.Length is > 0 and <= 128))
        && (DungeonTotalWaves is null || DungeonTotalWaves >= 1)
        && (EncounterId == PoJingTrial.EncounterId
            ? PoJing is { Stage: PoJingTrial.SuiDan or PoJingTrial.JieYing or PoJingTrial.XinMo,
                Progress: >= 0 and <= 100, Threshold: 0 or 30 or 50 or 80, WindowSeconds: >= 0 and <= 10 }
                && PoJing.StageStart >= 0 && PoJing.StageStart <= BattleElapsedSeconds
                && (Phase == CombatExpeditionPhase.InitialSearch || Phase == CombatExpeditionPhase.Combat
                    && PoJing.OpeningStats is not null && Enemies is [{ EnemyId: PoJingTrial.EnemyId }])
            : PoJing is null)
        && (TribulationPathId is null || Domain.Player.JindanRules.IsKnownPath(TribulationPathId))
        && (TribulationStartWave is null || TribulationStartWave is >= 1 and <= JindanTribulationRules.TotalWaves)
        && (TribulationRealmLevel is null || TribulationRealmLevel >= 1)
        // 倒地复活读条：Combat 相位为战斗时钟绝对截止点；组队会话波间搜寻相位携带剩余秒数
        // 跨波续计（AdvancePreparationResources 逐段递减、入场时再折算回战斗时钟），
        // InitialSearch/Search 相位同样允许非空；Respawning/Duel 相位仍不得携带。
        && (PlayerRespawnAtSeconds is null || (double.IsFinite(PlayerRespawnAtSeconds.Value)
            && PlayerRespawnAtSeconds.Value > BattleElapsedSeconds - 1e-9
            && Phase is CombatExpeditionPhase.Combat or CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search))
        && Phase switch
        {
            CombatExpeditionPhase.DuelPending => Outcome == CombatOutcome.Running
                && (Enemies is null || Enemies.Count == 0) && Duel is null && Allies is null,
            CombatExpeditionPhase.Duel => Outcome == CombatOutcome.Running
                && Duel is { } duel && duel.IsValid
                && (Enemies is null || Enemies.Count == 0) && PhaseElapsedSeconds <= 1e-9 && Allies is null,
            // 组队会话的盟友镜像跨相位携带（波间搜索/复活读条期间保留气血灵力与技能冷却镜像）；
            // 斗法阵容由 Duel.SelfUnits / OpponentUnits 独立承载，不重复写入 PVE 盟友镜像。
            CombatExpeditionPhase.InitialSearch or CombatExpeditionPhase.Search or CombatExpeditionPhase.Respawning
                => Outcome == CombatOutcome.Running && (Enemies is null || Enemies.Count == 0) && Duel is null,
            // Combat 相位允许玩家气血为 0：倒地窗口存在（复活截止点非空）、或队战中有盟友仍存活/待复活；
            // 单人团灭即败遭遇不会留下该形态。
            _ => Enemies is { Count: > 0 } && PhaseElapsedSeconds <= 1e-9 && Duel is null
                && PlayerState is { }
                && (PlayerHitpoints > 1e-9 || PlayerRespawnAtSeconds is not null || PlayerState.Summons is not null
                    || (Allies is { } allies && allies.Any(ally =>
                        ally.State.Hitpoints > 1e-9 || ally.State.RespawnAtSeconds is not null || ally.State.Summons is not null)))
        };
}
