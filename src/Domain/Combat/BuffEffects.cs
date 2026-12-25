using System.Text.Json;

namespace Domain.Combat;

/// <summary>Buff 数值效果的叠层方式：PerStack 值×层数线性放大；Instance 值即总值（状态型比率不随层数放大）。</summary>
public enum BuffEffectStackMode : byte
{
    /// <summary>按层数线性放大（层数承载数值的通道）。</summary>
    PerStack = 0,
    /// <summary>值即总值，不随层数放大（如双抗破防比率——比率是状态本身）。</summary>
    Instance = 1
}

/// <summary>Buff 效果的周期结算网格分组：驱动战斗自然边界调度（None 表示无周期结算点）。</summary>
public enum BuffEffectTickGroup : byte
{
    /// <summary>无周期结算（面板折叠/读条/乘区类通道）。</summary>
    None = 0,
    /// <summary>5 秒回复网格（hpRegen/mpRegen 与后段乘区）。</summary>
    Regen5s = 1,
    /// <summary>1 秒网格（每秒回血与每秒威胁成长）。</summary>
    Tick1s = 2
}

/// <summary>
/// 消耗品持续效果的时钟作用域（总纲 §6.2.3）：决定该效果在寻怪/波间/复活等待等非交战相位是否继续生效并扣减时长。
/// </summary>
public enum BuffClockScope : byte
{
    /// <summary>战斗时钟：仅在交战进行中生效与扣减，寻怪/波间/复活等待期间冻结。</summary>
    CombatClock = 0,
    /// <summary>墙钟/战外回复时钟：携带回血/回蓝通道，寻怪与战外期间照常生效并持续扣减。</summary>
    WallClock = 1
}

/// <summary>战外（脱战）面板折算目标：ActiveBuff 通道在属性解析中的落点；None 表示战外不折算（战内专属通道）。</summary>
public enum BuffOutOfCombatPanel : byte
{
    /// <summary>战内专属通道，不折算入战外属性面板。</summary>
    None = 0,
    /// <summary>每 5 秒固定气血回复加成。</summary>
    HpRegenFlat = 1,
    /// <summary>每 5 秒固定灵力回复加成。</summary>
    MpRegenFlat = 2,
    /// <summary>气血回复后段乘区比率。</summary>
    HpRegenPost = 3,
    /// <summary>灵力回复后段乘区比率。</summary>
    MpRegenPost = 4,
    /// <summary>攻击速度点数（并入普攻读条攻速除数通道）。</summary>
    AttackSpeedPoints = 5,
    /// <summary>免伤点数（并入面板免伤乘区）。</summary>
    DamageAbsorptionPoints = 6
}

/// <summary>
/// Buff 数值效果通道（总纲 §7.9.5.3）：每种通道对应一种效果语义与固定结算接入点。
/// 通道顺序即注册表索引顺序；新增通道必须同步登记 <see cref="BuffEffectRegistry.Channels"/>。
/// </summary>
public enum BuffEffectChannel : byte
{
    /// <summary>每 5 秒结算点气血回复量（与面板回复同网格）。</summary>
    HpRegen = 0,
    /// <summary>每 5 秒结算点灵力回复量。</summary>
    MpRegen = 1,
    /// <summary>气血回复后段乘区比率：固定回复合并后再乘 (1+Σ)。</summary>
    HpRegenPostRatio = 2,
    /// <summary>灵力回复后段乘区比率。</summary>
    MpRegenPostRatio = 3,
    /// <summary>每 1 秒结算点气血回复量（独立于面板 5 秒通道，不折入面板值）。</summary>
    HpRegenPerSecond = 4,
    /// <summary>每秒威胁成长点数：每个 1 秒结算点增加最大气血×点数/100 的基础威胁。</summary>
    ThreatPerSecondMaxHpPoints = 5,
    /// <summary>攻击速度点数：并入普攻读条攻速除数通道（NonLinear）。</summary>
    AttackSpeedPoints = 6,
    /// <summary>每层物理攻击力加成（EffectiveStats 攻方折叠）。</summary>
    AttackPower = 7,
    /// <summary>每层命中点数加成。</summary>
    Accuracy = 8,
    /// <summary>每层暴击点数加成。</summary>
    Critical = 9,
    /// <summary>总增伤点数：与面板总增伤同乘区（Linear）合并。</summary>
    DamageBonusPoints = 10,
    /// <summary>免伤点数：与面板免伤同乘区（NonLinear 收口）合并。</summary>
    DamageAbsorptionPoints = 11,
    /// <summary>双抗点数（Instance 型）：正增负破防，逐实例累加后统一乘算，不随层数放大、不吃等级成长。</summary>
    ResistancePoints = 12,
    /// <summary>威胁增幅点数：叠加进有效威胁乘区（§7.8.1）。</summary>
    ThreatPoints = 13,
    /// <summary>每层闪避点数加成。</summary>
    Evasion = 14,
    /// <summary>闪避后段乘区比率。</summary>
    EvasionPostRatio = 15,
    /// <summary>行动速度点数：同时影响普攻与技能吟唱。</summary>
    ActionSpeedPoints = 16,
    /// <summary>暴击伤害点数。</summary>
    CriticalDamagePoints = 17,
    /// <summary>主动治疗与生命汲取的治疗增幅点数。</summary>
    HealingBonusPoints = 18,
    /// <summary>每层每秒火属性术法威力。</summary>
    FireSpellDamagePerSecond = 19,
    /// <summary>化解后段乘区比率（PerStack 型，走 SoftRatio 软着陆，正增负削）。</summary>
    ParryPostRatio = 20,
    /// <summary>每秒自动递减层数（Instance 型，Tick1s 结算后每 1 秒减去对应整数层，≤0 时移除）。</summary>
    DecayStacksPerSecond = 21,
    /// <summary>物理攻击后段乘区比率（PerStack 型，走 SoftRatio 软着陆，如剑意每层 +30%）。</summary>
    AttackPowerPostRatio = 22,
    /// <summary>暴击点数后段乘区比率（PerStack 型，走 SoftRatio 软着陆，如剑意每层 +30%）。</summary>
    CriticalPostRatio = 23,
    /// <summary>物理护甲后段乘区比率（PerStack 型，走 SoftRatio 软着陆，如坚决每层 +1%）。</summary>
    DefensePostRatio = 24,
    /// <summary>法术抗性后段乘区比率（PerStack 型，走 SoftRatio 软着陆，如坚决每层 +1%）。</summary>
    MagicResistancePostRatio = 25,
    /// <summary>普攻增幅点数（PerStack 型，Linear 乘区，如惊鸿每层 +1% 普攻伤害）。</summary>
    BasicAttackBonusPoints = 26,
    /// <summary>破招等级加成（PerStack 型，折叠进有效破招，如惊鸿每层 +1 破招）。</summary>
    BreakPower = 27,
    /// <summary>伤害反弹点数（PerStack 型，Linear 乘区，如负岳每层 +1% 反伤）。</summary>
    DamageReflectPoints = 28,
    /// <summary>符箓与阵法专属减伤点数（PerStack 型，NonLinear 独立乘区，仅抵御符箓或阵盘伤害时额外生效，如归虚每层 +1 点）。</summary>
    TalismanFormationDamageReductionPoints = 29,
    /// <summary>技能增幅点数（PerStack 型，Linear 乘区，折叠进有效技能增幅，如天枢每层 +5% 技能增幅）。</summary>
    SkillBonusPoints = 30,
    /// <summary>每层术法攻击固定值加成（PerStack 型，折叠进 EffectiveStats 术攻，如狱火每层 +1 术攻）。</summary>
    SpellAttackPower = 31,
    /// <summary>额外物攻固定值，不参与二次派生或通用技能威力加成。</summary>
    ConvertedAttackPower = 32,
    /// <summary>术攻后段乘区比率，负向走软除。</summary>
    SpellAttackPostRatio = 33,
    /// <summary>业火每秒灼伤系数（PerStack，Tick1s）：每层每秒按受击者实时有效 (AD+AP+护甲+法抗)×Value 结算火法伤害。</summary>
    YehuoBurnPerSecond = 34,
    /// <summary>受治疗削减点数（PerStack，NonLinear 收敛 100/(100+点数)，永不归零防死锁；业火每层 15 点）。</summary>
    HealingReceivedReductionPoints = 35,
    /// <summary>受击易伤点数（PerStack，Linear 独立易伤 1+点数/100；雷印每层 20 点）。</summary>
    DamageTakenBonusPoints = 36,
    /// <summary>通用单位级时间冻结开关（Instance，非零即生效）：冻结读条、全冷却、其余 Buff 到期与周期、自然回复与血气化盾。</summary>
    FreezeUnitClock = 37,
    /// <summary>每秒纯天象气血流失比例（Instance，Tick1s）：每秒扣除 Value×MaxHitpoints，不触发受击/反伤/蓄意。</summary>
    MaxHpDecayPerSecondRatio = 38,
    /// <summary>每秒灵力流失比例（Instance，Tick1s）：每秒扣除 Value×MaxManapoints（如沧溟噬灵雷域）。</summary>
    MaxMpDrainPerSecondRatio = 39,
    /// <summary>承受普攻易伤点数（PerStack，Linear 1+点数/100；如千刃碎云每层 2 点）。</summary>
    BasicAttackDamageTakenBonusPoints = 40,
    /// <summary>单次直接打击抵挡比率（Instance，[0, 1]；如天罡护体 0.80）：在最终待承伤落账扣盾扣血前截断，生效一次即消散。</summary>
    NextHitDamageBlockRatio = 41,
    /// <summary>单次直接打击抵挡上限系数（Instance，乘自身最大生命；如天罡护体 2.0 即 MaxHP×200%）。</summary>
    NextHitDamageBlockMaxHpRatio = 42,
    /// <summary>到期直接返还气血量（Instance，环境规则通道；如长生道途「长生返元」到期瞬间直接返还气血，不吃治疗增幅/减疗/生机绽放）。</summary>
    DelayedFlatHealOnExpire = 43,
    /// <summary>水系增伤点数（玄冰珠）。</summary>
    WaterDamageBonusPoints = 44,
    /// <summary>火系减伤点数（避火罩）。</summary>
    FireDamageReductionPoints = 45,
    /// <summary>仅阻止出手和起手；冷却与周期照常推进。</summary>
    PauseAction = 46,
    /// <summary>反应与周期阵盘激活时的增效，按阵盘独立读取，不跨阵盘汇总。</summary>
    FormationEffectPoints = 47,
    /// <summary>每层同时增加物理与术法减伤点数，先于适应装甲折算。</summary>
    PhysicalSpellDamageReductionPoints = 48
}

/// <summary>Buff 效果载荷条目：通道 + 每层基础值（Instance 型通道为总值）。</summary>
/// <param name="Channel">效果通道。</param>
/// <param name="Value">每层基础值（Instance 型为总值）；已折入授予期等级成长。</param>
public sealed record BuffEffect(BuffEffectChannel Channel, double Value);

/// <summary>效果通道注册表条目：通道的全部声明式元数据。</summary>
/// <param name="Channel">通道枚举值。</param>
/// <param name="ConfigKey">配表 JSON 键名（与协议字符串通道名同名；存量键保持不变，配表零改动）。</param>
/// <param name="StackMode">叠层方式。</param>
/// <param name="GrowsWithLevel">授予时是否乘等级成长（唯一例外：双抗破防比率不吃成长）。</param>
/// <param name="TickGroup">周期结算网格分组（驱动自然边界调度）。</param>
/// <param name="OutOfCombatPanel">战外面板折算目标。</param>
public sealed record BuffEffectChannelInfo(
    BuffEffectChannel Channel,
    string ConfigKey,
    BuffEffectStackMode StackMode,
    bool GrowsWithLevel,
    BuffEffectTickGroup TickGroup,
    BuffOutOfCombatPanel OutOfCombatPanel);

/// <summary>
/// Buff 效果通道注册表（单点真源，总纲 §7.9.5.3）：新增效果通道 = 枚举值 + 本表一行 + 对应结算点读一行聚合值，
/// 授予路径与词表校验经 <see cref="BuffEffectParser"/> 自动覆盖。
/// DataTool 的 <c>AbilityBuffKeys</c>/<c>ConsumableBuffKeys</c> 白名单为独立进程手工镜像，新增通道须同步登记。
/// </summary>
public static class BuffEffectRegistry
{
    /// <summary>全部通道声明（数组下标即通道枚举值，热路径 O(1) 索引）。</summary>
    public static readonly IReadOnlyList<BuffEffectChannelInfo> Channels =
    [
        new(BuffEffectChannel.HpRegen, "hpRegen",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Regen5s, BuffOutOfCombatPanel.HpRegenFlat),
        new(BuffEffectChannel.MpRegen, "mpRegen",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Regen5s, BuffOutOfCombatPanel.MpRegenFlat),
        new(BuffEffectChannel.HpRegenPostRatio, "hpRegenPostRatio",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Regen5s, BuffOutOfCombatPanel.HpRegenPost),
        new(BuffEffectChannel.MpRegenPostRatio, "mpRegenPostRatio",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Regen5s, BuffOutOfCombatPanel.MpRegenPost),
        new(BuffEffectChannel.HpRegenPerSecond, "hpRegenPerSecond",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.ThreatPerSecondMaxHpPoints, "threatPerSecondMaxHpPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.AttackSpeedPoints, "attackSpeedPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.AttackSpeedPoints),
        new(BuffEffectChannel.AttackPower, "attackPower",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.Accuracy, "accuracy",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.Critical, "critical",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DamageBonusPoints, "damageBonusPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DamageAbsorptionPoints, "damageAbsorptionPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.DamageAbsorptionPoints),
        new(BuffEffectChannel.ResistancePoints, "resistancePoints",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.ThreatPoints, "threatPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.Evasion, "evasion",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.EvasionPostRatio, "evasionPostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.ActionSpeedPoints, "actionSpeedPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.CriticalDamagePoints, "criticalDamagePoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.HealingBonusPoints, "healingBonusPoints",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.FireSpellDamagePerSecond, "fireSpellDamagePerSecond",
            BuffEffectStackMode.PerStack, true, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.ParryPostRatio, "parryPostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DecayStacksPerSecond, "decayStacksPerSecond",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.AttackPowerPostRatio, "attackPowerPostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.CriticalPostRatio, "criticalPostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DefensePostRatio, "defensePostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.MagicResistancePostRatio, "magicResistancePostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.BasicAttackBonusPoints, "basicAttackBonusPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.BreakPower, "breakPower",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DamageReflectPoints, "damageReflectPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.TalismanFormationDamageReductionPoints, "talismanFormationDamageReductionPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.SkillBonusPoints, "skillBonusPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.SpellAttackPower, "spellAttackPower",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.ConvertedAttackPower, "convertedAttackPower",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.SpellAttackPostRatio, "spellAttackPostRatio",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.YehuoBurnPerSecond, "yehuoBurnPerSecond",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.HealingReceivedReductionPoints, "healingReceivedReductionPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DamageTakenBonusPoints, "damageTakenBonusPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.FreezeUnitClock, "freezeUnitClock",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.MaxHpDecayPerSecondRatio, "maxHpDecayPerSecondRatio",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.MaxMpDrainPerSecondRatio, "maxMpDrainPerSecondRatio",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.Tick1s, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.BasicAttackDamageTakenBonusPoints, "basicAttackDamageTakenBonusPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.NextHitDamageBlockRatio, "nextHitDamageBlockRatio",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.NextHitDamageBlockMaxHpRatio, "nextHitDamageBlockMaxHpRatio",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.DelayedFlatHealOnExpire, "delayedFlatHealOnExpire",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.WaterDamageBonusPoints, "waterDamageBonusPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.FireDamageReductionPoints, "fireDamageReductionPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.PauseAction, "pauseAction",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.FormationEffectPoints, "formationEffectPoints",
            BuffEffectStackMode.Instance, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
        new(BuffEffectChannel.PhysicalSpellDamageReductionPoints, "physicalSpellDamageReductionPoints",
            BuffEffectStackMode.PerStack, false, BuffEffectTickGroup.None, BuffOutOfCombatPanel.None),
    ];

    private static readonly BuffEffectChannelInfo[] ChannelIndex = BuildChannelIndex();
    private static readonly Dictionary<string, BuffEffectChannelInfo> ConfigKeyMap = BuildConfigKeyMap();

    /// <summary>通道总数（聚合数组长度）。</summary>
    public static int ChannelCount => ChannelIndex.Length;

    /// <summary>按通道枚举取声明（数组索引，O(1)）。</summary>
    public static BuffEffectChannelInfo Info(BuffEffectChannel channel) => ChannelIndex[(int)channel];

    /// <summary>协议字符串通道名（与配表键同名，稳定不变）。</summary>
    public static string ChannelName(BuffEffectChannel channel) => ChannelIndex[(int)channel].ConfigKey;

    /// <summary>按配表 JSON 键查通道；未命中返回 false（生命周期键等非效果键走这里）。</summary>
    public static bool TryGetByConfigKey(string configKey, out BuffEffectChannelInfo info)
        => ConfigKeyMap.TryGetValue(configKey, out info!);

    /// <summary>判定效果载荷是否携带战外 5 秒回复通道（气血/灵力固定回复或后段回复乘区）。</summary>
    public static bool HasOutOfCombatRecovery(IReadOnlyList<BuffEffect>? effects)
    {
        if (effects is not { Count: > 0 }) return false;
        for (var i = 0; i < effects.Count; i++)
        {
            if (effects[i].Value != 0 && Info(effects[i].Channel).TickGroup == BuffEffectTickGroup.Regen5s)
                return true;
        }
        return false;
    }

    /// <summary>按效果载荷自动推导时钟作用域：携带回血/回蓝通道归 <see cref="BuffClockScope.WallClock"/>，其余归 <see cref="BuffClockScope.CombatClock"/>。</summary>
    public static BuffClockScope ResolveClockScope(IReadOnlyList<BuffEffect>? effects)
        => HasOutOfCombatRecovery(effects) ? BuffClockScope.WallClock : BuffClockScope.CombatClock;

    /// <summary>
    /// 解析配表 Buff 的时钟作用域：若显式声明 <c>clockScope</c>（<c>"wall"</c> / <c>"combat"</c>）则优先按显式口径；
    /// 缺省时由效果通道自动推导（含回血/回蓝通道归墙钟，纯战斗效果归战斗时钟）。
    /// </summary>
    public static BuffClockScope ResolveClockScope(JsonElement buffJson, IReadOnlyList<BuffEffect>? effects)
    {
        if (buffJson.ValueKind == JsonValueKind.Object
            && buffJson.TryGetProperty("clockScope", out var scopeProp)
            && scopeProp.ValueKind == JsonValueKind.String)
        {
            var text = scopeProp.GetString();
            if (string.Equals(text, "wall", StringComparison.OrdinalIgnoreCase))
                return BuffClockScope.WallClock;
            if (string.Equals(text, "combat", StringComparison.OrdinalIgnoreCase))
                return BuffClockScope.CombatClock;
        }
        return ResolveClockScope(effects);
    }

    /// <summary>
    /// 判定消耗品 Buff 是否每波清零（不跨波携带）：若配表显式声明 <c>resetOnWave</c> 则以显式为准；
    /// 缺省时仅单次消耗型挡伤通道（<see cref="BuffEffectChannel.NextHitDamageBlockRatio"/>）默认每波清零，其余战斗时钟 Buff 默认跨波冻结携带。
    /// </summary>
    public static bool IsResetOnWave(JsonElement buffJson, IReadOnlyList<BuffEffect>? effects)
    {
        if (buffJson.ValueKind == JsonValueKind.Object
            && buffJson.TryGetProperty("resetOnWave", out var resetProp)
            && resetProp.ValueKind is JsonValueKind.True or JsonValueKind.False)
        {
            return resetProp.GetBoolean();
        }
        if (effects is { Count: > 0 })
        {
            for (var i = 0; i < effects.Count; i++)
            {
                if (effects[i].Channel == BuffEffectChannel.NextHitDamageBlockRatio && effects[i].Value > 0)
                    return true;
            }
        }
        return false;
    }

    private static BuffEffectChannelInfo[] BuildChannelIndex()
    {
        var index = new BuffEffectChannelInfo[Channels.Count];
        foreach (var info in Channels)
        {
            if ((int)info.Channel >= index.Length || index[(int)info.Channel] is not null)
                throw new DomainException(DomainErrorCode.InvariantViolation, $"效果通道注册表枚举值冲突：{info.Channel}。");
            index[(int)info.Channel] = info;
        }
        for (var i = 0; i < index.Length; i++)
            if (index[i] is null)
                throw new DomainException(DomainErrorCode.InvariantViolation, $"效果通道注册表枚举值 {i} 缺少登记。");
        return index;
    }

    private static Dictionary<string, BuffEffectChannelInfo> BuildConfigKeyMap()
    {
        var map = new Dictionary<string, BuffEffectChannelInfo>(Channels.Count, StringComparer.Ordinal);
        foreach (var info in Channels)
            if (!map.TryAdd(info.ConfigKey, info))
                throw new DomainException(DomainErrorCode.InvariantViolation, $"效果通道配表键重复：{info.ConfigKey}。");
        return map;
    }
}

/// <summary>
/// 配表 Buff 效果解析器：按注册表 ConfigKey 匹配 buff JSON 对象键，产出通道载荷。
/// 消耗品、功法、行动产出等全部授予路径共用；非数字键值跳过（词表校验在装载期把门）。
/// </summary>
public static class BuffEffectParser
{
    /// <summary>定格消耗品的数值；无静态数值的阵盘在反应或周期结算时再读取点数。</summary>
    public static List<BuffEffect>? ParseSustained(JsonElement buff, double effectPoints)
    {
        var effects = Parse(buff, 1);
        if (effectPoints <= 0) return effects;
        if (effects is null)
            return buff.TryGetProperty("buffId", out var id) && id.GetString()!.StartsWith("formation.", StringComparison.Ordinal)
                ? [new BuffEffect(BuffEffectChannel.FormationEffectPoints, effectPoints)] : null;
        for (var i = 0; i < effects.Count; i++)
            effects[i] = Domain.Player.QiwuRules.ScaleEffect(effects[i], effectPoints);
        return effects;
    }

    /// <summary>
    /// 解析 buff JSON 对象中的全部效果通道键。
    /// </summary>
    /// <param name="buff">buff 规格对象（consumable.buffs[] 条目、功法 buff/buffs[] 条目或行动产出 modifiers）。</param>
    /// <param name="effectGrowth">授予期成长乘区（等级成长 × 技能增幅；Instance 型与不吃成长通道自动豁免）。</param>
    /// <returns>通道载荷；无任何效果键时为 null（免分配）。</returns>
    public static List<BuffEffect>? Parse(JsonElement buff, double effectGrowth)
    {
        List<BuffEffect>? effects = null;
        foreach (var property in buff.EnumerateObject())
        {
            if (!BuffEffectRegistry.TryGetByConfigKey(property.Name, out var info)) continue;
            if (property.Value.ValueKind != JsonValueKind.Number || !property.Value.TryGetDouble(out var value)) continue;
            var scaled = info.GrowsWithLevel ? value * effectGrowth : value;
            (effects ??= []).Add(new BuffEffect(info.Channel, scaled));
        }
        return effects;
    }
}
