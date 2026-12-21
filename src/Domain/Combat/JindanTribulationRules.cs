using System.Text.Json;
using Domain.Common;
using Domain.GameData;
using Domain.Player;

namespace Domain.Combat;

/// <summary>
/// 通用怪物血线转阶段与 0 冷却序列轮转规格（总纲 §7.9.5.4）：
/// 单位出手决策时按当前 <c>Hitpoints / MaxHitpoints</c> 匹配 <see cref="MaxHpRatio"/> 最小的生效阶段，
/// 切入新阶段时重置轮转游标并按 <see cref="SkillIndices"/> 依次循环施放技能。
/// </summary>
/// <param name="MaxHpRatio">触发该阶段的血线比例上限（如 1.0 表示常规段，0.30 表示 ≤30% 血线终段）。</param>
/// <param name="SkillIndices">该阶段按序循环施放的技能槽下标数组。</param>
/// <param name="BonusActionSpeedPoints">处于该阶段时的额外行动速度点数（如二重半血风助雷势 +40 点）。</param>
public sealed record CombatSkillPhase(
    double MaxHpRatio,
    IReadOnlyList<int> SkillIndices,
    double BonusActionSpeedPoints = 0);

/// <summary>
/// 单条金丹道途在渡劫期间生效的专属磨炼规则载荷（纯数据，常规战斗恒为 null 零开销）。
/// </summary>
public sealed record CombatTribulationTrial(
    string PathId,
    int WaveNumber,
    int RealmLevel,
    double ExpectedHpAtRealm,
    /// <summary>劫云开战自带「劫气消散」每秒最大生命流失比例（默认 0.01 即 1%/s；须弥道途提高至 0.02 即 2%/s）。</summary>
    double CloudSelfDecayRatioPerSecond = 0.01,
    /// <summary>万法道途：劫云承受非主动技能伤害（普攻/符箓/阵盘/反伤）时的终伤倍率（0.20 即 -80%）。</summary>
    double NonActiveSkillDamageTakenRatio = 1.0,
    /// <summary>天诛道途：劫云承受非暴击伤害的终伤倍率（0.20 即 -80%）。</summary>
    double NonCritDamageTakenRatio = 1.0,
    /// <summary>天诛道途：劫云承受暴击伤害的终伤倍率（1.20 即 +20%）。</summary>
    double CritDamageTakenRatio = 1.0,
    /// <summary>千刃道途：劫云承受主动技能与符阵伤害的终伤倍率（0.20 即 -80%）。</summary>
    double ActiveSkillAndConsumableDamageTakenRatio = 1.0,
    /// <summary>千刃道途：每次受到普攻叠加「碎云」易伤层数（每层 +2% 普攻承伤，上限 50）。</summary>
    bool ApplySuiyunOnBasicAttack = false,
    /// <summary>流光道途：每经过 10 秒劫云自身获得 1 层「疾雷」（+10 行动速度）。</summary>
    bool GainJileiEvery10Seconds = false,
    /// <summary>不朽道途：劫云攻击无视目标双抗比例（1.0 即无视全部护甲与法抗）。</summary>
    double EnemyDefensePenetrationRatio = 0.0,
    /// <summary>长生道途：每 5 秒对双方各降下的基准生命真实伤害量（0 表示未启用；1 重 1.0× 起步，每重 +0.25× 至 9 重 3.0×）。</summary>
    double PeriodicTrueDamageEvery5Seconds = 0.0,
    /// <summary>长生道途：对玩家造成的每 5 秒真实伤害在多少秒后全额直接返还气血（2.0 秒即第 7/12/17…秒；0 表示不返还）。</summary>
    double PeriodicTrueDamageReturnDelaySeconds = 0.0,
    /// <summary>青华道途：每 1 秒扣除玩家当前生命值的比例，并将实际扣除量等额同步扣除劫云生命（0.10 即 10%）。</summary>
    double PlayerCurrentHpMirrorDrainPerSecondRatio = 0.0,
    /// <summary>沧溟道途：当劫云当前灵力 &gt; 0 时，每 1 秒扣除玩家当前灵力的比例并等额同步扣除劫云灵力（0.10 即 10%）。</summary>
    double PlayerCurrentMpMirrorDrainPerSecondRatio = 0.0,
    /// <summary>沧溟道途：当劫云当前灵力 &gt; 0 且玩家当前灵力低于 10% 时承受最终伤害额外倍率（2.0 即 +100%）。</summary>
    double LowManaDamageTakenMultiplier = 1.0);

/// <summary>
/// 战内 Debuff 权威判定与基础持续时长词表（总纲 §7.9.5.4）：
/// 供四阶「都天神雷」全 Debuff 叠层刷新与五阶「寂灭黑雷」按 Debuff 种类叠「因果」共用单点真源。
/// 天象不可驱散环境状态（劫气消散、枯荣劫气、噬灵雷域等）严格排除出 Debuff 集合，防自增爆表。
/// </summary>
public static class CombatDebuffRules
{
    /// <summary>麻痹 Buff 标识（一阶乙木神雷 / 天雷破 / 惊蛰 / 定神符）。</summary>
    public const string MabiBuffId = "buff.mabi";
    /// <summary>业火 Buff 标识（二阶丙火劫雷）。</summary>
    public const string YehuoBuffId = "buff.yehuo";
    /// <summary>雷印 Buff 标识（三阶九霄天雷）。</summary>
    public const string LeiyinBuffId = "buff.leiyin";
    /// <summary>因果 Buff 标识（五阶寂灭黑雷引导期劫云增益）。</summary>
    public const string YinguoBuffId = "buff.yinguo";
    /// <summary>归寂 Buff 标识（五阶寂灭黑雷 3 秒通用时间冻结）。</summary>
    public const string GuijiBuffId = "buff.guiji";
    /// <summary>寂灭黑雷 5 秒引导状态 Buff 标识。</summary>
    public const string JimieChannelBuffId = "buff.tribulation-jimie-channel";
    /// <summary>劫气消散天象 Buff 标识（劫云每秒 -1% 最大生命）。</summary>
    public const string JieyunDecayBuffId = "buff.jieyun-decay";
    /// <summary>碎云 Buff 标识（千刃磨炼：每层受普攻伤害 +2%，上限 50 层）。</summary>
    public const string SuiyunBuffId = "buff.suiyun";
    /// <summary>疾雷 Buff 标识（流光磨炼：每 10 秒劫云 +10 行动速度）。</summary>
    public const string JileiBuffId = "buff.jilei";
    /// <summary>枯荣劫气天象 Buff 标识（青华磨炼：每秒扣玩家 10% 当前气血并等额同步伤劫云）。</summary>
    public const string KurongJieqiBuffId = "buff.kurong-jieqi";
    /// <summary>噬灵雷域天象 Buff 标识（沧溟磨炼：劫云有蓝时每秒抽玩家 10% 当前灵力并同步抽劫云灵力）。</summary>
    public const string ShilingLeiyuBuffId = "buff.shiling-leiyu";
    /// <summary>长生返元天象 Buff 基础标识（长生磨炼：每 5 秒真伤扣血后 2 秒全额返还气血）。</summary>
    public const string ChangshengReturnBuffId = "buff.changsheng-return";
    /// <summary>天罡护体 Buff 标识（天罡护体符 5 秒单次直接打击挡伤状态）。</summary>
    public const string TiangangHutiBuffId = "buff.tiangang-huti";

    /// <summary>剥离 perCaster 独立槽附带的 <c>:casterId</c> 后缀，返回规范化基础 Buff 标识。</summary>
    public static string BaseBuffId(string? buffId)
    {
        if (string.IsNullOrEmpty(buffId)) return string.Empty;
        var colon = buffId.IndexOf(':');
        return colon > 0 ? buffId[..colon] : buffId;
    }

    /// <summary>判断 Buff 是否属于天象环境规则状态（不参与 Debuff 计数、不参与都天续命叠层、不被驱散）。</summary>
    public static bool IsEnvironmentRuleBuff(string buffId)
        => BaseBuffId(buffId) is JieyunDecayBuffId or KurongJieqiBuffId or ShilingLeiyuBuffId or ChangshengReturnBuffId;

    /// <summary>判定一条战内 Buff 是否属于负面状态（Debuff）。</summary>
    public static bool IsDebuff(CombatBuffState buff)
    {
        if (buff is null || buff.Stacks <= 0 || string.IsNullOrWhiteSpace(buff.BuffId))
            return false;
        var baseId = BaseBuffId(buff.BuffId);
        if (baseId is JieyunDecayBuffId or KurongJieqiBuffId or ShilingLeiyuBuffId or ChangshengReturnBuffId
            or AttackConversionRules.YinId or AttackConversionRules.YangId
            or CombatFormationRules.XuejiStackBuffId
            or "buff.yusuzebuda")
            return false;
        if (baseId is MabiBuffId or YehuoBuffId or LeiyinBuffId or GuijiBuffId or SuiyunBuffId
            or CombatTraitRules.RanhunBuffId or "buff.shanqing" or "buff.zhaohaijue" or "buff.liejiahou")
            return true;
        // 永续固有特质/全场被动状态（如 PositiveInfinity 或 BattleLifetimeSeconds）不属于负面异常状态
        if (!double.IsFinite(buff.ExpiresAtSeconds) || buff.ExpiresAtSeconds >= CombatTraitRules.BattleLifetimeSeconds)
            return false;
        if (buff.Effects is null) return false;
        for (var i = 0; i < buff.Effects.Count; i++)
        {
            var e = buff.Effects[i];
            switch (e.Channel)
            {
                case BuffEffectChannel.FireSpellDamagePerSecond:
                case BuffEffectChannel.YehuoBurnPerSecond:
                case BuffEffectChannel.HealingReceivedReductionPoints:
                case BuffEffectChannel.DamageTakenBonusPoints:
                case BuffEffectChannel.FreezeUnitClock:
                case BuffEffectChannel.PauseAction:
                case BuffEffectChannel.BasicAttackDamageTakenBonusPoints:
                    if (e.Value > 0) return true;
                    break;
                case BuffEffectChannel.ActionSpeedPoints:
                case BuffEffectChannel.AttackSpeedPoints:
                case BuffEffectChannel.EvasionPostRatio:
                case BuffEffectChannel.ParryPostRatio:
                case BuffEffectChannel.ResistancePoints:
                case BuffEffectChannel.DamageAbsorptionPoints:
                case BuffEffectChannel.DamageBonusPoints:
                case BuffEffectChannel.HealingBonusPoints:
                case BuffEffectChannel.DefensePostRatio:
                case BuffEffectChannel.MagicResistancePostRatio:
                    if (e.Value < 0) return true;
                    break;
            }
        }
        return false;
    }

    /// <summary>返回已知 Debuff 的标准单次刷新基础时长（秒）；未知负面默认 8.0 秒。</summary>
    public static double DefaultRefreshDurationSeconds(string buffId) => BaseBuffId(buffId) switch
    {
        "buff.xuanyun" => 1,
        "buff.bingdong" => 2,
        "buff.jiansu" => 5,
        MabiBuffId => 8.0,
        YehuoBuffId => 10.0,
        LeiyinBuffId => 15.0,
        GuijiBuffId => 3.0,
        CombatTraitRules.RanhunBuffId => 5.0,
        "buff.shanqing" => 8.0,
        _ => 8.0
    };

    /// <summary>返回已知 Debuff 的叠层上限（归寂锁定 1 层，常规上限 99）。</summary>
    public static double MaxStacksFor(string buffId) => BaseBuffId(buffId) switch
    {
        GuijiBuffId => 1.0,
        SuiyunBuffId => 50.0,
        _ => 99.0
    };
}

/// <summary>单重天劫的静态元数据、基准倍数与固有主题特质。</summary>
public sealed record TribulationCloudDefinition(
    int WaveNumber,
    string CloudId,
    string Name,
    double HpMultiplier,
    double StatMultiplier,
    IReadOnlyList<string> AbilityIds,
    IReadOnlyList<CombatSkillPhase> Phases,
    IReadOnlyList<string> BaseTraitIds);

/// <summary>
/// 金丹期「九重天劫」静态目录、动态劫云构建工厂与 15 道途磨炼真源（总纲 §3.2.5 / §7.9.5.4）。
/// </summary>
public static class JindanTribulationRules
{
    /// <summary>金丹天劫总重数（一重至九重）。</summary>
    public const int TotalWaves = 9;

    /// <summary>金丹渡劫隐藏行动 ID（配表 config/game-data/actions/combat.json）。</summary>
    public const string TribulationActionId = "combat.jindan-tribulation";

    /// <summary>渡劫波间劫云凝聚喘息时长（固定 10.0 秒）。</summary>
    public const double WaveRestSeconds = 10.0;

    /// <summary>开局首重凝聚时长（短暂 1.0 秒入场过渡）。</summary>
    public const double InitialSearchSeconds = 1.0;

    /// <summary>劫云每秒天象自损最大生命比例（1% / 秒）。</summary>
    public const double CloudSelfDecayRatioPerSecond = 0.01;

    /// <summary>五阶天劫雷技 ID 常量表。</summary>
    public const string AbilityYimu = "ability.tribulation-yimu";
    public const string AbilityBinghuo = "ability.tribulation-binghuo";
    public const string AbilityJiuxiao = "ability.tribulation-jiuxiao";
    public const string AbilityDutian = "ability.tribulation-dutian";
    public const string AbilityJimie = "ability.tribulation-jimie";

    /// <summary>鸿钧道途磨炼下全场特质提升至的统一等级（正向效果 +45%，负面惩罚锁定不变）。</summary>
    public const int HongjunTraitLevel = 10;

    /// <summary>九重天劫有序清单（对齐 v2.0.0 模块化基准倍数、九重血线转阶段与每重固有主题特质）。</summary>
    public static readonly IReadOnlyList<TribulationCloudDefinition> Clouds =
    [
        // 1 重 · 震雷：全程 ① 乙木；特质：气感充盈 + 初见
        new(1, "tribulation.cloud-1", "震雷", 7.5, 1.00,
            [AbilityYimu],
            [new(1.0, [0])],
            ["trait.qiganchongying", CombatTraitRules.FirstSightTraitId]),

        // 2 重 · 罡风：100%->50% ①；<=50% 风助雷势（行速 +40）①；特质：风行步 + 闪身步
        new(2, "tribulation.cloud-2", "罡风", 11.0, 1.30,
            [AbilityYimu],
            [new(1.0, [0]), new(0.50, [0], BonusActionSpeedPoints: 40)],
            ["trait.fengxingbu", CombatTraitRules.ShanshenbuTraitId]),

        // 3 重 · 离火：100%->60% ①；60%->30% ①->②；<=30% 纯 ②；特质：火神 + 燃魂
        new(3, "tribulation.cloud-3", "离火", 16.0, 1.60,
            [AbilityYimu, AbilityBinghuo],
            [new(1.0, [0]), new(0.60, [0, 1]), new(0.30, [1])],
            [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId]),

        // 4 重 · 庚金：100%->50% ①->②；50%->25% ②->②->①；<=25% ②->②->①（行速 +30）；特质：铜浇铁铸 + 凝神法眼
        new(4, "tribulation.cloud-4", "庚金", 22.5, 1.90,
            [AbilityYimu, AbilityBinghuo],
            [new(1.0, [0, 1]), new(0.50, [1, 1, 0]), new(0.25, [1, 1, 0], BonusActionSpeedPoints: 30)],
            ["trait.tongjiaotiezhu", "trait.ningshenfayan"]),

        // 5 重 · 紫霄：100%->70% ①->②；70%->30% ②->③；<=30% 纯 ③；特质：太阴法魂 + 导管之王
        new(5, "tribulation.cloud-5", "紫霄", 30.0, 2.30,
            [AbilityYimu, AbilityBinghuo, AbilityJiuxiao],
            [new(1.0, [0, 1]), new(0.70, [1, 2]), new(0.30, [2])],
            ["trait.taiyinfahun", CombatTraitRules.DaoguanZhiwangTraitId]),

        // 6 重 · 阴阳：100%->60% ①->②->③；60%->25% ②->③；<=25% ③->③->②；特质：烈阳狂战骨 + 冥海噬魂体
        new(6, "tribulation.cloud-6", "阴阳", 40.0, 2.70,
            [AbilityYimu, AbilityBinghuo, AbilityJiuxiao],
            [new(1.0, [0, 1, 2]), new(0.60, [1, 2]), new(0.25, [2, 2, 1])],
            ["trait.lieyangkuangzhangu", "trait.minghaishihunti"]),

        // 7 重 · 太乙：100%->70% ①->②->③；70%->35% ②->③->①；<=35% ④->③；特质：磐石金刚 + 道心安和 + 导管之王
        new(7, "tribulation.cloud-7", "太乙", 55.0, 3.20,
            [AbilityYimu, AbilityBinghuo, AbilityJiuxiao, AbilityDutian],
            [new(1.0, [0, 1, 2]), new(0.70, [1, 2, 0]), new(0.35, [3, 2])],
            ["trait.panshijingang", "trait.daoxinanhe", CombatTraitRules.DaoguanZhiwangTraitId]),

        // 8 重 · 玄阴：100%->65% ①->②->③；65%->30% ③->④->②；<=30% ④->④->③；特质：玄阴灵窍 + 九幽噬灵 + 单挑王
        new(8, "tribulation.cloud-8", "玄阴", 75.0, 3.80,
            [AbilityYimu, AbilityBinghuo, AbilityJiuxiao, AbilityDutian],
            [new(1.0, [0, 1, 2]), new(0.65, [2, 3, 1]), new(0.30, [3, 3, 2])],
            ["trait.xuanyinlingqiao", "trait.jiuyoushiling", CombatTraitRules.DuelKingTraitId]),

        // 9 重 · 寂灭：100%->75% ①->②->③；75%->50% ②->③->④；50%->30% ③->④；<=30% ⑤寂灭黑雷 -> ④都天神雷；特质：天煞狂骨 + 单挑王 + 导管之王 + 藏锋
        new(9, "tribulation.cloud-9", "寂灭", 100.0, 4.50,
            [AbilityYimu, AbilityBinghuo, AbilityJiuxiao, AbilityDutian, AbilityJimie],
            [new(1.0, [0, 1, 2]), new(0.75, [1, 2, 3]), new(0.50, [2, 3]), new(0.30, [4, 3])],
            ["trait.tianshekuanggu", CombatTraitRules.DuelKingTraitId, CombatTraitRules.DaoguanZhiwangTraitId, CombatTraitRules.CangfengTraitId])
    ];

    /// <summary>鸿钧道途磨炼在每重固有特质之上额外追加的高阶机制特质谱系（1~3 重 +1 项，4~6 重 +2 项，7~9 重 +3 项，均与固有特质零重复）。</summary>
    private static readonly string[][] HongjunExtraTraitsByWave =
    [
        [CombatTraitRules.DuelKingTraitId],
        [CombatTraitRules.DuelKingTraitId],
        [CombatTraitRules.DuelKingTraitId],
        [CombatTraitRules.DuelKingTraitId, CombatTraitRules.FirstSightTraitId],
        [CombatTraitRules.DuelKingTraitId, CombatTraitRules.FirstSightTraitId],
        [CombatTraitRules.DuelKingTraitId, CombatTraitRules.FirstSightTraitId],
        [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId, CombatTraitRules.ShanshenbuTraitId],
        [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId, CombatTraitRules.ShanshenbuTraitId],
        [CombatTraitRules.HuoshenTraitId, CombatTraitRules.RanhunTraitId, CombatTraitRules.ShanshenbuTraitId],
    ];

    /// <summary>按重数（1..9）读取劫云定义。</summary>
    public static TribulationCloudDefinition CloudForWave(int waveNumber)
        => Clouds[Math.Clamp(waveNumber, 1, TotalWaves) - 1];

    /// <summary>按劫云定义 ID（如 `tribulation.cloud-9`）查询劫云展示名。</summary>
    public static bool TryGetCloudName(string? cloudId, out string name)
    {
        if (!string.IsNullOrWhiteSpace(cloudId))
        {
            for (var i = 0; i < Clouds.Count; i++)
            {
                if (string.Equals(Clouds[i].CloudId, cloudId, StringComparison.Ordinal))
                {
                    name = Clouds[i].Name;
                    return true;
                }
            }
        }
        name = string.Empty;
        return false;
    }

    /// <summary>从渡劫行动意图中读取所选金丹道途 ID（存于 TargetItemId）。</summary>
    public static string ResolvePathIdFromIntent(ActionIntent intent)
    {
        var pathId = intent.TargetItemId?.Trim();
        if (!JindanRules.IsKnownPath(pathId))
            throw new DomainException(DomainErrorCode.InvalidArgument, "渡劫行动缺少有效的金丹道途标识。");
        return pathId!;
    }

    /// <summary>判定远征或遭遇 ID 是否为金丹天劫遭遇。</summary>
    public static bool IsTribulationEncounterId(string? encounterId)
        => encounterId is { Length: > 0 } && encounterId.StartsWith("tribulation.", StringComparison.Ordinal);

    /// <summary>拼装指定道途与重数的天劫遭遇标识（如 `tribulation.jindan.tianzhu`）。</summary>
    public static string EncounterIdForPath(string pathId) => $"tribulation.{pathId}";

    /// <summary>构造渡劫专用的虚拟遭遇壳（总计 9 重、波间 10 秒、阵亡即终止）。</summary>
    public static CombatEncounterDefinition CreateEncounterShell(string pathId)
    {
        var pathName = JindanRules.TryGetPath(pathId, out var def) ? def.Name : "金丹";
        return new CombatEncounterDefinition(
            EncounterIdForPath(pathId),
            $"九重天劫·{pathName}",
            1, 1, 1,
            InitialSearchSeconds,
            WaveRestSeconds,
            0,
            [], [], [],
            TotalWaves,
            3,
            PartyWipeRule.Defeat);
    }

    /// <summary>
    /// 构造指定道途与重数的磨炼规则对象（同时服务服务端构建劫云与遭遇结算）。
    /// </summary>
    public static CombatTribulationTrial BuildTrial(string pathId, int waveNumber, int realmLevel, double expectedHp)
    {
        var w = Math.Clamp(waveNumber, 1, TotalWaves);
        return pathId switch
        {
            JindanRules.PathWanfa => new(pathId, w, realmLevel, expectedHp, NonActiveSkillDamageTakenRatio: 0.20),
            JindanRules.PathTianzhu => new(pathId, w, realmLevel, expectedHp, NonCritDamageTakenRatio: 0.20, CritDamageTakenRatio: 1.20),
            JindanRules.PathQianren => new(pathId, w, realmLevel, expectedHp, ActiveSkillAndConsumableDamageTakenRatio: 0.20, ApplySuiyunOnBasicAttack: true),
            JindanRules.PathLiuguang => new(pathId, w, realmLevel, expectedHp, GainJileiEvery10Seconds: true),
            JindanRules.PathXumi => new(pathId, w, realmLevel, expectedHp, CloudSelfDecayRatioPerSecond: 0.02),
            JindanRules.PathBuxiu => new(pathId, w, realmLevel, expectedHp, EnemyDefensePenetrationRatio: 1.0),
            JindanRules.PathChangsheng => new(pathId, w, realmLevel, expectedHp,
                PeriodicTrueDamageEvery5Seconds: expectedHp * (1.0 + 0.25 * (w - 1)),
                PeriodicTrueDamageReturnDelaySeconds: 2.0),
            JindanRules.PathQinghua => new(pathId, w, realmLevel, expectedHp, PlayerCurrentHpMirrorDrainPerSecondRatio: 0.10),
            JindanRules.PathCangming => new(pathId, w, realmLevel, expectedHp,
                PlayerCurrentMpMirrorDrainPerSecondRatio: 0.10,
                LowManaDamageTakenMultiplier: 2.0),
            _ => new(pathId, w, realmLevel, expectedHp)
        };
    }

    /// <summary>
    /// 基于渡劫者当前境界的 v2.0.0 模块化期望基准动态构建第 <paramref name="waveNumber"/> 重劫云模板，
    /// 并叠加所选道途的专属磨炼属性与特质（总纲 §3.2.5 / §7.9.5.4）。
    /// </summary>
    public static (CombatantTemplate CloudTemplate, CombatTribulationTrial Trial) BuildCloudTemplate(
        string pathId,
        int waveNumber,
        int realmLevel,
        GameDataCatalog catalog)
    {
        ArgumentNullException.ThrowIfNull(catalog);
        var cloud = CloudForWave(waveNumber);
        var level = Math.Max(1, realmLevel);
        var baseline = catalog.ExpectedAttributes ?? catalog.BaseAttributes
            ?? throw new DomainException(DomainErrorCode.InvariantViolation, "缺少期望基准属性目录，无法构造天劫劫云。");
        var anchor = baseline.At(level);

        var hp = anchor.Hp * cloud.HpMultiplier;
        var mp = anchor.Mp * cloud.StatMultiplier;
        var ad = anchor.Ad * cloud.StatMultiplier;
        var ap = anchor.Ap * cloud.StatMultiplier;
        var armor = anchor.Armor * cloud.StatMultiplier;
        var mr = anchor.Mr * cloud.StatMultiplier;
        var acc = anchor.Acc * cloud.StatMultiplier;
        var eva = anchor.Eva * cloud.StatMultiplier * 0.5;
        var crit = anchor.Crit * cloud.StatMultiplier;
        var cavoid = anchor.Cavoid * cloud.StatMultiplier * 0.5;
        var breakPt = anchor.BreakPt * cloud.StatMultiplier;
        var parry = anchor.Parry * cloud.StatMultiplier;

        double physRed = 0, spellRed = 0, totalAbsorb = 0, actionSpeed = 0, cooldownRed = 0;
        var traitList = new List<string>(cloud.BaseTraitIds);
        Dictionary<string, int>? traitLevels = null;

        // 按 15 道途磨炼注入天劫静态属性修饰与特质（镇守/奇道不再硬加 +900 全面伤，全部按推荐流派精准构筑考题）
        switch (pathId)
        {
            case JindanRules.PathQisha:
                spellRed += 400;
                armor *= 1.25;
                break;
            case JindanRules.PathTaixu:
                physRed += 400;
                mr *= 1.25;
                break;
            case JindanRules.PathWuji:
                totalAbsorb += 50;
                hp *= 1.10; ad *= 1.10; ap *= 1.10; armor *= 1.10; mr *= 1.10;
                acc *= 1.10; eva *= 1.10; crit *= 1.10; cavoid *= 1.10; breakPt *= 1.10; parry *= 1.10;
                break;
            case JindanRules.PathLiuguang:
                actionSpeed += 30;
                break;
            case JindanRules.PathXumi:
                // 须弥（双抗）：双攻不变、读条与冷却耗时减半（+100 点）、劫气消散 2%/s
                actionSpeed += 100;
                cooldownRed += 100;
                break;
            case JindanRules.PathBuxiu:
                // 不朽（减伤）：无视玩家全部护甲与法抗，双攻降低 50%
                ad *= 0.50;
                ap *= 0.50;
                break;
            case JindanRules.PathTaxu:
                // 踏虚（闪避）：读条与冷却耗时减半（+100 点）、命中降至 50%
                actionSpeed += 100;
                cooldownRed += 100;
                acc *= 0.50;
                break;
            case JindanRules.PathQinghua:
                // 青华（治疗）：劫云获 200 点全减伤，每秒 10% 当前血镜像同步伤劫云
                totalAbsorb += 200;
                break;
            case JindanRules.PathTianshang:
                // 天殇（反伤）：劫云行动速度 10 倍（+900 点，耗时 ÷10）、双攻减少 75%
                actionSpeed += 900;
                ad *= 0.25;
                ap *= 0.25;
                break;
            case JindanRules.PathHongjun:
                // 鸿钧磨炼：在固有主题特质之上按重数额外追加 1~3 项高阶机制特质，并将本场全特质等级升至 Lv.10
                foreach (var extra in HongjunExtraTraitsByWave[cloud.WaveNumber - 1])
                {
                    if (!traitList.Contains(extra, StringComparer.Ordinal))
                        traitList.Add(extra);
                }
                traitLevels = new Dictionary<string, int>(traitList.Count, StringComparer.Ordinal);
                for (var i = 0; i < traitList.Count; i++)
                    traitLevels[traitList[i]] = HongjunTraitLevel;
                break;
        }

        // 汇总本重固有主题特质与鸿钧追加特质的属性比率和点数加成（与玩家/普通怪物同构）
        var traits = traitList.Count > 0 ? traitList.ToArray() : null;
        var traitPoints = new Dictionary<string, double>(StringComparer.Ordinal);
        if (traits is { Length: > 0 })
        {
            var traitRatios = new Dictionary<string, double>(StringComparer.Ordinal);
            CombatTraitRules.AccumulateModifiers(traits, traitLevels, traitRatios, traitPoints);
            hp *= Math.Max(0.10, 1 + traitRatios.GetValueOrDefault("maxHitpoints"));
            mp *= Math.Max(0.10, 1 + traitRatios.GetValueOrDefault("maxManapoints"));
            ad *= Math.Max(0.10, 1 + traitRatios.GetValueOrDefault("physicalAttack"));
            ap *= Math.Max(0.10, 1 + traitRatios.GetValueOrDefault("spellAttack"));
            armor *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("physicalArmor"));
            mr *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("spellResistance"));
            acc *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("accuracy"));
            eva *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("evasion"));
            crit *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("criticalChance"));
            cavoid *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("criticalAvoidance"));
            breakPt *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("break"));
            parry *= Math.Max(0.0, 1 + traitRatios.GetValueOrDefault("parry"));
        }

        var skills = new List<SkillSlot>(cloud.AbilityIds.Count);
        for (var i = 0; i < cloud.AbilityIds.Count; i++)
        {
            var abId = cloud.AbilityIds[i];
            if (!catalog.Abilities.TryGetValue(abId, out var abJson))
                throw new DomainException(DomainErrorCode.NotFound, $"天劫缺少技能配表：{abId}。");
            skills.Add(new SkillSlot(abJson.Clone(), 1, []));
        }

        var combatExp = catalog.RealmProgression?.CumulativeExpFor(level) ?? 0d;
        var stats = CombatantStats.Create(hp, ad, armor, 1.0, acc, eva, CombatDamageKind.Spell) with
        {
            SpellAttack = ap,
            MaxManapoints = mp,
            MagicResistance = mr,
            ResistanceBase = anchor.Armor,
            Critical = crit,
            CriticalResistance = cavoid,
            CriticalDamagePoints = CombatGrowthCurve.CriticalDamageBasePoints + traitPoints.GetValueOrDefault("criticalDamageBonusPoints"),
            BreakPower = breakPt,
            ParryResolve = parry,
            Element = CombatElement.Wood,
            PhysicalDamageReductionPoints = physRed + traitPoints.GetValueOrDefault("physicalDamageReductionPoints"),
            SpellDamageReductionPoints = spellRed + traitPoints.GetValueOrDefault("spellDamageReductionPoints"),
            DamageAbsorptionPoints = totalAbsorb + traitPoints.GetValueOrDefault("damageAbsorptionPoints"),
            FireDamageBonusPoints = traitPoints.GetValueOrDefault("fireDamageBonusPoints"),
            TotalDamageBonusPoints = traitPoints.GetValueOrDefault("totalDamageBonusPoints"),
            SkillBonusPoints = traitPoints.GetValueOrDefault("skillBonusPoints"),
            ActionSpeedPoints = actionSpeed + traitPoints.GetValueOrDefault("actionSpeedPoints"),
            CooldownReductionPoints = cooldownRed + traitPoints.GetValueOrDefault("cooldownReductionPoints"),
            Traits = traits,
            TraitLevels = traitLevels,
            CombatExperience = combatExp
        };

        var trial = BuildTrial(pathId, cloud.WaveNumber, level, anchor.Hp);
        var template = new CombatantTemplate(
            stats,
            skills,
            DefinitionId: cloud.CloudId,
            Name: cloud.Name,
            Rank: CombatMonsterRank.Boss,
            Kind: CombatantKind.Monster,
            SkillPhases: cloud.Phases);
        return (template, trial);
    }

    /// <summary>创建劫云开战自带的「劫气消散」天象状态（常规 1%/s，须弥道途 2%/s）。</summary>
    public static CombatBuffState CreateCloudSelfDecayBuff(double decayRatioPerSecond = CloudSelfDecayRatioPerSecond) => new(
        CombatDebuffRules.JieyunDecayBuffId,
        1_000_000,
        1,
        "劫气消散",
        ResetOnWave: true,
        Effects: [new BuffEffect(BuffEffectChannel.MaxHpDecayPerSecondRatio, decayRatioPerSecond)]);

    /// <summary>若道途需要玩家侧天象环境状态（青华枯荣劫气 / 沧溟噬灵雷域），创建并挂到玩家身上（仅标示环境态，具体同步扣血/抽蓝由道途周期逻辑结算）。</summary>
    public static CombatBuffState? CreatePlayerEnvironmentBuff(CombatTribulationTrial trial)
    {
        if (trial.PlayerCurrentHpMirrorDrainPerSecondRatio > 0)
        {
            return new CombatBuffState(
                CombatDebuffRules.KurongJieqiBuffId,
                1_000_000,
                1,
                "枯荣劫气",
                ResetOnWave: true);
        }
        if (trial.PlayerCurrentMpMirrorDrainPerSecondRatio > 0)
        {
            return new CombatBuffState(
                CombatDebuffRules.ShilingLeiyuBuffId,
                1_000_000,
                1,
                "噬灵雷域",
                ResetOnWave: true);
        }
        return null;
    }

    /// <summary>每重重新注入，离开本重即清除，不进入战外增益。</summary>
    public static CombatBuffState CreateFailureBuff(double stacks) => new(
        "buff.jindan.lijie", 1_000_000, stacks, "历劫", ResetOnWave: true,
        Effects:
        [
            new BuffEffect(BuffEffectChannel.DamageBonusPoints, 25),
            new BuffEffect(BuffEffectChannel.DamageAbsorptionPoints, 25)
        ]);

    /// <summary>构造长生道途「长生返元」延迟返还气血环境状态（2.0s 到期瞬间直接返还等额气血）。</summary>
    public static CombatBuffState CreateChangshengReturnBuff(double healAmount, double expiresAtSeconds, int sequence) => new(
        $"{CombatDebuffRules.ChangshengReturnBuffId}:{sequence}",
        expiresAtSeconds,
        1,
        "长生返元",
        ResetOnWave: true,
        Effects: [new BuffEffect(BuffEffectChannel.DelayedFlatHealOnExpire, healAmount)]);

    /// <summary>构造寂灭黑雷引导期劫云叠加的「因果」Buff（每层 +10% 双攻、+10% 暴伤）。</summary>
    public static CombatBuffState CreateKarmaBuff(double stacks, double nowSeconds) => new(
        CombatDebuffRules.YinguoBuffId,
        nowSeconds + 60.0,
        stacks,
        "因果",
        ResetOnWave: true,
        Effects:
        [
            new BuffEffect(BuffEffectChannel.AttackPowerPostRatio, 0.10),
            new BuffEffect(BuffEffectChannel.SpellAttackPostRatio, 0.10),
            new BuffEffect(BuffEffectChannel.CriticalDamagePoints, 10.0)
        ]);
}
