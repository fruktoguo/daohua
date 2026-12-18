/**
 * 道化太初 · 战斗核心常量与中文公式说明脚本
 * 集中管理技能消耗倍率、对抗概率系数、六维根基增益等全局配置。
 */

import { getT } from '../i18n'
import { isExternalLocaleActive, resolveLocalizedEntityName } from './entityNames'

// =========================================================================
// 1. 伤害与抗性减伤公式（权威实现在服务端，前端不重复实现）
// =========================================================================

// 抗性减伤由服务端 src/Ecs/Combat/DeterministicCombatEngine.cs 的 ResolveHit 结算：
//   R = 有效抗性 × K + 1，R_eff = max(R, 2 × √(原始伤害 × R))
//   实际伤害 = 原始伤害 × (原始伤害 / (原始伤害 + R_eff))
// K = 守方等阶的平方（Tier²，Tier = BaseAttributeCatalog.TierAt(level)，T1=1、T2=4 … T12=144），不是固定常数 5。
// 前端只渲染数值与公式说明（见 insight.combat.armorTooltip / magicResTooltip），不得再引入固定减伤系数。

// =========================================================================
// 2. 技能灵力消耗计算常量
// =========================================================================

/**
 * 功法技能灵力消耗换算倍率 (暂定为 10)
 * 
 * 【中文公式】：
 * 实际灵力消耗 = 基础消耗 * 消耗换算倍率
 * 
 * 示例：
 * - 基础消耗 2 -> 实际消耗 20 灵力
 * - 基础消耗 5 -> 实际消耗 50 灵力
 */
export const MANA_COST_MULTIPLIER = 10

/**
 * 计算技能实际灵力消耗的方法
 * @param baseCost 技能基础灵力消耗点数
 * @param multiplier 消耗换算倍率（默认为 MANA_COST_MULTIPLIER 即 10）
 * @returns 实际消耗的灵力数值（保底为 0）
 */
export function calculateManaCost(baseCost: number, multiplier = MANA_COST_MULTIPLIER): number {
  return Math.max(0, Math.round(baseCost * multiplier))
}

// =========================================================================
// 3. 对抗概率计算公式常量 (命中vs闪避, 暴击vs免爆, 破招vs化解)
// =========================================================================

/**
 * 对抗公式对方属性放大系数 (默认 1.0)
 */
export const CONTEST_OPPONENT_FACTOR = 1.0

/**
 * 对抗公式基础平滑常数 (默认 100.0)
 * 
 * 【中文公式说明】：
 * 1. 通用对抗成功概率 = 自身属性 / (自身属性 + 对方对抗属性 * 对抗放大系数 + 基础平滑常数 100.0)
 * 2. 闪避概率（根号慢尾曲线）：r = 守方闪避 / (2 × 攻方命中 + 100.0)，闪避率 = r³ / (1 + 0.5r²√r + r³)，守方闪避 <= 0 时为 0
 * 3. 命中概率 = 1.0 - 闪避概率；r = 1 精确 40%，半闪点 r ≈ 1.222
 * 4. 暴击概率 = 攻方暴击 / (攻方暴击 + 守方免暴 * 对抗放大系数 + 100.0)
 */
export const CONTEST_BASE_CONST = 100.0

/**
 * 通用对抗胜率计算方法
 */
export function calculateContestRate(
  selfAttr: number,
  opponentAttr: number,
  factor = CONTEST_OPPONENT_FACTOR,
  baseConst = CONTEST_BASE_CONST,
): number {
  const selfVal = Math.max(0, selfAttr)
  const opponentVal = Math.max(0, opponentAttr)
  const denom = selfVal + opponentVal * factor + baseConst
  if (denom <= 0) return 0
  return Math.max(0, Math.min(1, selfVal / denom))
}

/**
 * 闪避概率计算 (闪避 vs 命中，根号慢尾曲线，总纲 §7.7.3 第 1 条)
 * r = 守方闪避 / (2 × 攻方命中 + 100.0)，闪避率 = r³ / (1 + 0.5r²√r + r³)
 * 守方闪避 <= 0 时闪避率为 0% (即100%命中)；r = 1 精确 40%，半闪点 r ≈ 1.222，高闪避端 0.5/√r 慢尾逼近 100%。
 * 数学等价倒数稳定式：与服务端 CalculateEvadeChance / 模拟器 calculateEvadeChance 严格同操作次序。
 */
export function calculateDodgeContestRate(evasion: number, hit: number): number {
  if (evasion <= 0) return 0
  const hitTerm = 2.0 * hit + 100.0
  const r = evasion / hitTerm
  const sqrtR = Math.sqrt(r)
  const invR3 = 1.0 / (r * r * r)
  const denom = (1.0 + 0.5 / sqrtR) + invR3
  return 1.0 / denom
}

/**
 * 命中概率计算 (命中 vs 闪避)
 * 命中率 = 1.0 - 闪避率
 */
export function calculateHitContestRate(hit: number, evasion: number): number {
  return 1.0 - calculateDodgeContestRate(evasion, hit)
}

/**
 * 暴击概率计算 (暴击 vs 免爆)
 * 暴击率 = 攻方暴击 / (攻方暴击 + 守方免暴 * 系数 + 100.0)
 */
export function calculateCritContestRate(
  crit: number,
  critAvoid: number,
  factor = CONTEST_OPPONENT_FACTOR,
  baseConst = CONTEST_BASE_CONST,
): number {
  return calculateContestRate(crit, critAvoid, factor, baseConst)
}

// =========================================================================
// 4. 破招与化解 翻倍判定规则常量
// =========================================================================

/**
 * 破招成功后的属性放大倍率 (翻倍 = 2.0)
 * 
 * 【中文规则】：
 * 攻击者破招 > 被攻击者化解 时计算破招概率。
 * 若破招成功：本次攻击的【命中值】与【暴击值】实际计算效果翻倍 (× 2.0)。
 */
export const BREAK_SUCCESS_EFFECT_MULTIPLIER = 2.0

/**
 * 化解成功后的属性放大倍率 (翻倍 = 2.0)
 * 
 * 【中文规则】：
 * 被攻击者化解 > 攻击者破招 时计算化解概率。
 * 若化解成功：本次承伤的【双抗(护甲/法抗)】与【闪避值】实际计算效果翻倍 (× 2.0)。
 */
export const PARRY_SUCCESS_EFFECT_MULTIPLIER = 2.0

// =========================================================================
// 5. 暴击伤害基础倍率
// =========================================================================

/**
 * 基础暴击伤害倍率 (150% = 1.5)
 * 
 * 【中文公式】：
 * 最终暴击伤害 = 未暴击伤害 * (基础暴击倍率 + 额外暴击伤害加成比例)
 */
export const BASE_CRITICAL_DAMAGE_MULTIPLIER = 1.5

// =========================================================================
// 6. 六维根基换算系数
// =========================================================================

/**
 * 六维根基每级属性增益系数表（每点同时提供固定值与百分比；与服务端 PlayerAttributeResolver 口径一致）。
 * 六维的名称、拼音、描述与增益文案属展示文本，统一走 i18n（insight.root.*），此处仅保留数值系数。
 */
export const ROOT_ATTRIBUTES_CONFIG = {
  stamina: {
    hpFlatPerLevel: 12,
    hpRatioPerLevel: 0.01,
    armorFlatPerLevel: 1,
    armorRatioPerLevel: 0.01,
    hpRegenFlatPerLevel: 0.5,
    hpRegenRatioPerLevel: 0.01,
  },
  meridians: {
    mpFlatPerLevel: 7,
    mpRatioPerLevel: 0.01,
    magicResFlatPerLevel: 1,
    magicResRatioPerLevel: 0.01,
    mpRegenFlatPerLevel: 0,
    mpRegenRatioPerLevel: 0.02,
  },
  bone: {
    hpFlatPerLevel: 12,
    hpRatioPerLevel: 0.01,
    mpFlatPerLevel: 7,
    mpRatioPerLevel: 0.01,
    parryFlatPerLevel: 1,
    parryRatioPerLevel: 0.01,
  },
  strength: {
    physAtkFlatPerLevel: 1,
    physAtkRatioPerLevel: 0.01,
    critFlatPerLevel: 1,
    critRatioPerLevel: 0.01,
    breakFlatPerLevel: 1,
    breakRatioPerLevel: 0.01,
  },
  consciousness: {
    spellAtkFlatPerLevel: 2,
    spellAtkRatioPerLevel: 0.02,
    hitFlatPerLevel: 1,
    hitRatioPerLevel: 0.01,
  },
  agility: {
    evasionFlatPerLevel: 1,
    evasionRatioPerLevel: 0.01,
    critAvoidFlatPerLevel: 1,
    critAvoidRatioPerLevel: 0.01,
    parryFlatPerLevel: 1,
    parryRatioPerLevel: 0.01,
  },
} as const

/**
 * 初始六维点数（全 0 点/重，经验 0 起算）
 */
export const DEFAULT_ROOT_ATTRIBUTE_POINTS = 0.0

/**
 * 普通攻击 (Basic Attack) 规则常数
 * 行动速度默认为 0，不使用技能时普通攻击造成 100% 物理伤害，CD 为 0，引导为 1
 */
export const BASIC_ATTACK_CONFIG = {
  damageRatio: 1.0, // 100% 物理伤害
  cooldownMilliseconds: 0.0, // CD 0s
  castMilliseconds: 1000.0, // 引导 1.0s
  manaCost: 0.0, // 消耗 0
  defaultActionSpeedPoints: 0.0, // 行动速度 0 点 (0.0%)
} as const

// =========================================================================
// 7. 统一基准数值规范 (Baseline Attributes, 全量 double)
// =========================================================================

/**
 * 角色 1 级时的基础基准战斗属性（全量 double 浮点数设计）
 */
export const BASELINE_COMBAT_ATTRIBUTES = {
  maxHp: 100.0,
  maxMp: 50.0,
  physAtk: 10.0,
  spellAtk: 5.0,
  armor: 10.0,
  magicRes: 0.0,
  accuracy: 1.0,
  evasion: 1.0,
  criticalRating: 1.0,
  critAvoidance: 1.0,
  breakPower: 1.0,
  parryResolve: 1.0,
  hpRegen: 2.0, // 每五秒恢复 2.0 生命值
  mpRegen: 1.0, // 每五秒恢复 1.0 灵力值
  percentPoints: 0.0,
} as const

/**
 * 功法参悟累计经验到等级换算（经验累加不清空，与服务端 AbilityExpCurve 同式）。
 * 保持 1 基（习得即 1 级，0 经验对应 1 级），升级经验曲线为 floor(cbrt(exp/100)) + 1。
 * 每级累计所需经验 = 100 * ((level - 1) ^ 3)。
 * @param totalCumulativeExp 累计获得的总经验值
 * @returns 包含当前等级、本级当前进度经验、升至下一级所需经验的对象
 */
export function calculateAbilityLevelAndProgress(totalCumulativeExp: number): {
  level: number
  currentProgress: number
  levelRequirement: number
} {
  const exp = Math.max(0.0, totalCumulativeExp)
  let level = 1
  if (Number.isFinite(exp) && exp > 0.0) {
    const maxK = 126
    let k = Math.max(0, Math.min(maxK, Math.floor(Math.cbrt(exp / 100.0))))
    while (k < maxK && 100.0 * (k + 1) * (k + 1) * (k + 1) <= exp) k += 1
    while (k > 0 && 100.0 * k * k * k > exp) k -= 1
    level = k + 1
  }

  const currentLevelBaseExp = getAbilityCumulativeExpForLevel(level)
  const nextLevelBaseExp = getAbilityCumulativeExpForLevel(level + 1)
  const currentProgress = exp - currentLevelBaseExp
  const levelRequirement = nextLevelBaseExp - currentLevelBaseExp

  return {
    level,
    currentProgress,
    levelRequirement,
  }
}

/**
 * 功法参悟：升到指定等级所需的累计经验总和（立方曲线，1 级需 0 经验）
 * @param level 目标等级 (>= 1)
 */
export function getAbilityCumulativeExpForLevel(level: number): number {
  if (level <= 1.0) return 0.0
  return 100.0 * Math.pow(level - 1.0, 3.0)
}
// 单位生命层次显示名走 i18n（combat.nearby.rankMonster/rankElite/rankBoss），此处仅保留数值倍率。
/**
 * 非玩家单位生命层次量化定义（普通、精英、首领对应的全属性与生命倍率）
 */
export const NON_PLAYER_UNIT_TIERS = {
  normal: {
    allStatsMultiplier: 0.7,
    hpMultiplier: 1.0,
  },
  elite: {
    allStatsMultiplier: 0.9,
    hpMultiplier: 2.0,
  },
  boss: {
    allStatsMultiplier: 1.2,
    hpMultiplier: 5.0,
  },
} as const

// =========================================================================
// 8. 境界计算与境界阶段信息结构 (大境界 · 境界阶段 · 小境界)
// =========================================================================

/** 境界等级上限：Lv.127 飞升（18 级凡俗武道 + 9 大修真境界 × 12 层） */
export const MAX_REALM_LEVEL = 127

/** 半步金丹（Lv.42，突破至金丹一层需先证得任一道途金丹）。 */
export const HALF_STEP_JINDAN_REALM_LEVEL = 42

/**
 * 内测内容闸门：元婴及以上大境界内容未就绪，境界进度暂止于半步元婴（Lv.54），
 * 与服务端 `JindanRules.HalfStepYuanyingRealmLevel` 同源；元婴篇章内容就绪后同步移除。
 */
export const HALF_STEP_YUANYING_REALM_LEVEL = 54

/** 每级境界突破所需修为查表（索引 = 等级 - 1；末位 0 表示飞升后无下一级） */
export const REALM_LEVEL_EXP_TO_NEXT: readonly number[] = [
  10000, // Lv.1 凡胎
  12000, // Lv.2 炼皮
  15000, // Lv.3 锻骨
  20000, // Lv.4 易筋
  25000, // Lv.5 洗髓
  30000, // Lv.6 养气
  50000, // Lv.7 通脉
  60000, // Lv.8 瑶光
  70000, // Lv.9 开阳
  90000, // Lv.10 玉衡
  110000, // Lv.11 天权
  130000, // Lv.12 天玑
  160000, // Lv.13 天璇
  250000, // Lv.14 天枢
  300000, // Lv.15 宗师
  400000, // Lv.16 大宗师
  500000, // Lv.17 临渊
  800000, // Lv.18 叩天门
  1263000, // Lv.19 练气一层
  1516000, // Lv.20 练气二层
  1895000, // Lv.21 练气三层
  2274000, // Lv.22 练气四层
  2779000, // Lv.23 练气五层
  3789000, // Lv.24 练气六层
  4547000, // Lv.25 练气七层
  5432000, // Lv.26 练气八层
  6568000, // Lv.27 练气九层
  7832000, // Lv.28 练气巅峰
  9474000, // Lv.29 练气大圆满
  12631000, // Lv.30 半步筑基
  15158000, // Lv.31 筑基一层
  18316000, // Lv.32 筑基二层
  21979000, // Lv.33 筑基三层
  26526000, // Lv.34 筑基四层
  31579000, // Lv.35 筑基五层
  44211000, // Lv.36 筑基六层
  53053000, // Lv.37 筑基七层
  63158000, // Lv.38 筑基八层
  75789000, // Lv.39 筑基九层
  90947000, // Lv.40 筑基巅峰
  108632000, // Lv.41 筑基大圆满
  151578000, // Lv.42 半步金丹
  176842000, // Lv.43 金丹一层
  214737000, // Lv.44 金丹二层
  252632000, // Lv.45 金丹三层
  303158000, // Lv.46 金丹四层
  366316000, // Lv.47 金丹五层
  505263000, // Lv.48 金丹六层
  606316000, // Lv.49 金丹七层
  732632000, // Lv.50 金丹八层
  884211000, // Lv.51 金丹九层
  1061053000, // Lv.52 金丹巅峰
  1263158000, // Lv.53 金丹大圆满
  1768419000, // Lv.54 半步元婴
  2147368000, // Lv.55 元婴一层
  2526316000, // Lv.56 元婴二层
  3031579000, // Lv.57 元婴三层
  3663158000, // Lv.58 元婴四层
  4421053000, // Lv.59 元婴五层
  6315789000, // Lv.60 元婴六层
  7578947000, // Lv.61 元婴七层
  9094737000, // Lv.62 元婴八层
  10863158000, // Lv.63 元婴九层
  13010526000, // Lv.64 元婴巅峰
  15663158000, // Lv.65 元婴大圆满
  22736843000, // Lv.66 半步化神
  27789474000, // Lv.67 化神一层
  32842105000, // Lv.68 化神二层
  39157895000, // Lv.69 化神三层
  46736842000, // Lv.70 化神四层
  56842105000, // Lv.71 化神五层
  82105263000, // Lv.72 化神六层
  101052632000, // Lv.73 化神七层
  109136842000, // Lv.74 化神八层
  117852632000, // Lv.75 化神九层
  127326316000, // Lv.76 化神巅峰
  137557895000, // Lv.77 化神大圆满
  148547367000, // Lv.78 半步炼虚
  160421053000, // Lv.79 炼虚一层
  173305263000, // Lv.80 炼虚二层
  187200000000, // Lv.81 炼虚三层
  202231579000, // Lv.82 炼虚四层
  218400000000, // Lv.83 炼虚五层
  235831579000, // Lv.84 炼虚六层
  254652632000, // Lv.85 炼虚七层
  274989474000, // Lv.86 炼虚八层
  296968421000, // Lv.87 炼虚九层
  320715789000, // Lv.88 炼虚巅峰
  346357895000, // Lv.89 炼虚大圆满
  374021052000, // Lv.90 半步合体
  403957895000, // Lv.91 合体一层
  436294737000, // Lv.92 合体二层
  471157895000, // Lv.93 合体三层
  508800000000, // Lv.94 合体四层
  549473684000, // Lv.95 合体五层
  593431579000, // Lv.96 合体六层
  640926316000, // Lv.97 合体七层
  692210526000, // Lv.98 合体八层
  747536842000, // Lv.99 合体九层
  807284211000, // Lv.100 合体巅峰
  871831579000, // Lv.101 合体大圆满
  941557894000, // Lv.102 半步大乘
  1016842105000, // Lv.103 大乘一层
  1098189474000, // Lv.104 大乘二层
  1186105263000, // Lv.105 大乘三层
  1280968421000, // Lv.106 大乘四层
  1383410526000, // Lv.107 大乘五层
  1494063158000, // Lv.108 大乘六层
  1613557895000, // Lv.109 大乘七层
  1742652632000, // Lv.110 大乘八层
  1882105263000, // Lv.111 大乘九层
  2032673684000, // Lv.112 大乘巅峰
  2195242105000, // Lv.113 大乘大圆满
  2370821053000, // Lv.114 半步渡劫
  2560547368000, // Lv.115 渡劫一层
  2765431579000, // Lv.116 渡劫二层
  2986610526000, // Lv.117 渡劫三层
  3225600000000, // Lv.118 渡劫四层
  3483663158000, // Lv.119 渡劫五层
  3762315789000, // Lv.120 渡劫六层
  4063326316000, // Lv.121 渡劫七层
  4388336842000, // Lv.122 渡劫八层
  4739368421000, // Lv.123 渡劫九层
  5118568421000, // Lv.124 渡劫巅峰
  5528084211000, // Lv.125 渡劫大圆满
  5970315790000, // Lv.126 半步飞升
  0, // Lv.127 飞升
]

/** 升级需求线性削减覆盖的段目标等级数：段 1~30 按线性比例下调，30 级以上不削减（总纲 §3.2.2） */
export const REALM_EARLY_DISCOUNT_LEVELS = 30

/**
 * 升入指定段目标等级所需经验的削减比例（与服务端 RealmProgressionCatalog.EarlyUpgradeDiscountRatio 同式）：
 * 目标等级 1 → 95%，30 → 0%，中间 0.95 × (30 − L) / 29；超出 30 级或非法值返回 0。
 * 境界/六维/技艺三条升级曲线共用同一削减段表，产出端配表原值不变。
 */
export function earlyUpgradeDiscountRatio(targetLevel: number): number {
  if (!(targetLevel >= 1) || targetLevel > REALM_EARLY_DISCOUNT_LEVELS) return 0
  return (0.95 * (REALM_EARLY_DISCOUNT_LEVELS - targetLevel)) / (REALM_EARLY_DISCOUNT_LEVELS - 1)
}

/**
 * 削减后升级段表（索引 = 段序，与服务端 RealmProgressionCatalog.DiscountedExpToNext 同源）：
 * d[i] = round(REALM_LEVEL_EXP_TO_NEXT[i] × (1 − r(i+1)))，前 30 段线性削减、30 级以上与配表原值一致。
 * 仅用于升级需求侧（境界瓶颈/六维点成本/技艺段值）；产出端基准经验仍读 REALM_LEVEL_EXP_TO_NEXT 原表。
 */
export const REALM_LEVEL_UPGRADE_EXP_TO_NEXT: readonly number[] = REALM_LEVEL_EXP_TO_NEXT.map((value, index) => {
  const ratio = earlyUpgradeDiscountRatio(index + 1)
  if (value <= 0 || ratio <= 0) return value
  return Math.round(value * (1 - ratio))
})

/**
 * 境界等级累计所需修为查表缓存数组（索引即境界等级，按削减后升级需求累计）
 */
export const REALM_LEVEL_CUMULATIVE_EXP: readonly number[] = (() => {
  const cum = new Array<number>(MAX_REALM_LEVEL + 1)
  cum[0] = 0
  cum[1] = 0
  for (let i = 1; i < MAX_REALM_LEVEL; i++) {
    cum[i + 1] = cum[i] + REALM_LEVEL_UPGRADE_EXP_TO_NEXT[i - 1]
  }
  return cum
})()

/** 六维点数上限：每级境界对应 3 点，共 3×127 = 381 点（总纲 §3.2.2） */
export const ROOT_LEVEL_CAP = MAX_REALM_LEVEL * 3

/**
 * 六维累计经验查表（索引即六维点数），由削减后升级段表展开、与服务端
 * RealmProgressionCatalog 派生点成本表同源：记 B[i] = REALM_LEVEL_UPGRADE_EXP_TO_NEXT[max(0, i−1)]
 * （跨入第 i+1 级的那格削减后修为条），升至第 p 点成本 = B 在 t=(p−1)/3 处的线性插值；
 * 一级境界摊三点、相邻档间平滑过渡，前约 30 段（≈每维前 90 点）显著变便宜。
 */
export const ROOT_CUMULATIVE_EXP: readonly number[] = (() => {
  const cum = new Array<number>(ROOT_LEVEL_CAP + 1)
  cum[0] = 0
  for (let p = 1; p <= ROOT_LEVEL_CAP; p++) {
    const t = (p - 1) / 3.0
    const i0 = Math.floor(t)
    const i1 = Math.min(i0 + 1, MAX_REALM_LEVEL - 1)
    const b0 = REALM_LEVEL_UPGRADE_EXP_TO_NEXT[Math.max(0, i0 - 1)]
    const b1 = REALM_LEVEL_UPGRADE_EXP_TO_NEXT[i1 - 1]
    const stepCost = b0 + (b1 - b0) * (t - i0)
    cum[p] = cum[p - 1] + stepCost
  }
  return cum
})()

/**
 * 六维根基：升到指定点数所需的累计经验总和（查表）
 * @param level 目标点数（0..381）
 */
export function getRootCumulativeExpForLevel(level: number): number {
  return ROOT_CUMULATIVE_EXP[Math.max(0, Math.min(ROOT_LEVEL_CAP, Math.floor(level)))]
}

/**
 * 六维根基：根据累计经验反算当前点数（与引擎 RealmProgressionCatalog.rootLevelFor 同源二分查找）
 * @param exp 累计经验
 */
export function getRootPointsForExp(exp: number): number {
  if (!Number.isFinite(exp) || exp <= 0) return 0
  let lo = 0
  let hi = ROOT_CUMULATIVE_EXP.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const v = ROOT_CUMULATIVE_EXP[mid]
    if (v === exp) return Math.min(Math.max(mid, 0), ROOT_LEVEL_CAP)
    if (v < exp) lo = mid + 1
    else hi = mid - 1
  }
  return Math.min(Math.max(lo - 1, 0), ROOT_LEVEL_CAP)
}

/**
 * 服务端权威本层修为瓶颈（`progression.expToNextLinggen` 透传，已含灵根破镜乘区）。
 *
 * 入天门后瓶颈 = 配表值 × 灵根乘区（总纲 §7.7.5.1），本地静态曲线只有配表原值，
 * 因此只要服务端下发了正数就必须以它为准；缺失（老快照/满级）时返回 undefined 回退静态曲线。
 * @param expToNextLinggen 服务端下发的乘区后瓶颈
 * @param realmLevel 服务端权威境界等级（满级时服务端下发 0，视为无下一层）
 */
export function serverExpToNextCap(
  expToNextLinggen: number | undefined,
  realmLevel: number | undefined,
): number | undefined {
  if (typeof expToNextLinggen !== 'number' || !Number.isFinite(expToNextLinggen) || expToNextLinggen <= 0) return undefined
  if (typeof realmLevel === 'number' && Number.isFinite(realmLevel) && realmLevel >= MAX_REALM_LEVEL) return undefined
  return expToNextLinggen
}

/**
 * 根据总修为或当前层修为+显式境界等级计算境界进度与当前等级
 * @param totalExperience 角色累计获得的总修为（或当前层获得的修为）
 * @param explicitRealmLevel 可选的服务端权威境界等级 (1..127)
 * @param expToNextCap 可选的服务端权威本层修为瓶颈（含灵根乘区）；缺省时用本地静态曲线
 * @returns 包含当前等级、当前重进度、下一重所需修为、百分比与带小数精度的总等级
 */
export function calculateRealmProgress(totalExperience = 0, explicitRealmLevel?: number, expToNextCap?: number): {
  level: number
  currentLayerExp: number
  expToNext: number
  progressPercentage: number
  totalLevel: number
} {
  const experience = Math.max(0, totalExperience)
  let level = 1
  const capOverride = typeof expToNextCap === 'number' && Number.isFinite(expToNextCap) && expToNextCap > 0
    ? expToNextCap
    : 0

  if (typeof explicitRealmLevel === 'number' && Number.isFinite(explicitRealmLevel) && explicitRealmLevel >= 1) {
    level = Math.min(MAX_REALM_LEVEL, Math.floor(explicitRealmLevel))
    const expToNext = capOverride > 0 ? capOverride : level < MAX_REALM_LEVEL ? REALM_LEVEL_UPGRADE_EXP_TO_NEXT[level - 1] : 0
    const currentLayerExp = expToNext > 0 ? Math.min(expToNext, experience) : 0

    if (expToNext <= 0 || level >= MAX_REALM_LEVEL) {
      return {
        level: MAX_REALM_LEVEL,
        currentLayerExp: 0,
        expToNext: 0,
        progressPercentage: 100,
        totalLevel: MAX_REALM_LEVEL,
      }
    }

    const progressPercentage = Math.max(0, Math.min(100, (currentLayerExp / expToNext) * 100.0))
    const totalLevel = level + Math.max(0, Math.min(1, currentLayerExp / expToNext))

    return {
      level,
      currentLayerExp,
      expToNext,
      progressPercentage,
      totalLevel,
    }
  }

  while (level < MAX_REALM_LEVEL && experience >= REALM_LEVEL_CUMULATIVE_EXP[level + 1]) {
    level++
  }

  const baseExp = REALM_LEVEL_CUMULATIVE_EXP[level]
  const expToNext = capOverride > 0 ? capOverride : level < MAX_REALM_LEVEL ? REALM_LEVEL_UPGRADE_EXP_TO_NEXT[level - 1] : 0
  const currentLayerExp = expToNext > 0 ? Math.min(expToNext, experience - baseExp) : 0

  if (expToNext <= 0 || level >= MAX_REALM_LEVEL) {
    return {
      level: MAX_REALM_LEVEL,
      currentLayerExp: 0,
      expToNext: 0,
      progressPercentage: 100,
      totalLevel: MAX_REALM_LEVEL,
    }
  }

  const progressPercentage = Math.max(0, Math.min(100, (currentLayerExp / expToNext) * 100.0))
  const totalLevel = level + Math.max(0, Math.min(1, currentLayerExp / expToNext))

  return {
    level,
    currentLayerExp,
    expToNext,
    progressPercentage,
    totalLevel,
  }
}

/**
 * 生活技艺体系（七技）：技艺升级消费与境界/六维共享的削减段表
 * （REALM_LEVEL_UPGRADE_EXP_TO_NEXT，段目标 1 级削减 95% → 段目标 30 级削减 0%，30 级以上与修为曲线完全一致），
 * 技艺默认 0 级起步；削减只作用于升级需求侧，产出端配表原值不变。
 */

/** 技艺标识固定展示顺序：炼丹、炼器、符箓、强化、阵法、采集、挖掘 */
export const TECHNIQUE_IDS = ['alchemy', 'forging', 'talisman', 'enhancement', 'formation', 'gathering', 'mining'] as const

/** 每级技艺提供的行动速度加成比率：actual = base / (1 + 0.05×level) */
export const TECHNIQUE_SPEED_RATIO_PER_LEVEL = 0.05

/** 符箓/阵法技艺每级提供的对应伤害增幅点数（Linear：1 点 = +1%，仅作用于伤害型符/阵，与服务端 TechniqueCatalog.DamageBonusPointsPerLevel 镜像） */
export const TECHNIQUE_DAMAGE_BONUS_POINTS_PER_LEVEL = 1

/** 符箓或阵法技艺等级换算对应的伤害增幅点数（每级 +1 点） */
export function calculateTechniqueDamageBonusPoints(level: number): number {
  return TECHNIQUE_DAMAGE_BONUS_POINTS_PER_LEVEL * Math.max(0, Number.isFinite(level) ? level : 0)
}

/** 技艺前期经验削减覆盖的目标等级数：1~30 级线性下调，30 级以上不削减（与共享削减段表同值） */
export const TECHNIQUE_EARLY_DISCOUNT_LEVELS = REALM_EARLY_DISCOUNT_LEVELS

/**
 * 升入指定等级所需经验的削减比例（与服务端 TechniqueCatalog.EarlyDiscountRatio / RealmProgressionCatalog.EarlyUpgradeDiscountRatio 同式）：
 * 目标等级 1 → 95%，30 → 0%，中间 0.95 × (30 − L) / 29；超出 30 级或非法值返回 0。
 */
export function techniqueEarlyDiscountRatio(targetLevel: number): number {
  return earlyUpgradeDiscountRatio(targetLevel)
}

/** 技艺升级所需经验查表（索引 = 当前等级；共享削减段表，末位 0 表示封顶） */
export const TECHNIQUE_EXP_TO_NEXT: readonly number[] = REALM_LEVEL_UPGRADE_EXP_TO_NEXT

/** 技艺等级上限（查表长度，末段为 0 即封顶） */
export const MAX_TECHNIQUE_LEVEL = TECHNIQUE_EXP_TO_NEXT.length

/**
 * 技艺等级与经验进度（累计经验 → 0 级起步的技艺等级 + 本级进度）。
 * 逐段消费 TECHNIQUE_EXP_TO_NEXT，与服务端 TechniqueCatalog.LevelFor 同口径。
 */
export function calculateTechniqueProgress(totalExperience = 0): {
  /** 技艺等级（0 起步） */
  level: number
  /** 本级已积累的经验值 */
  currentLayerExp: number
  /** 升下一级所需经验值（满级为 0） */
  expToNext: number
  /** 本级进度百分比 (0 - 100) */
  progressPercentage: number
} {
  const experience = Number.isFinite(totalExperience) ? Math.max(0, totalExperience) : 0
  let level = 0
  let remaining = experience
  while (level < MAX_TECHNIQUE_LEVEL) {
    const need = TECHNIQUE_EXP_TO_NEXT[level]
    if (need <= 0 || remaining + 1e-9 < need) break
    remaining -= need
    level += 1
  }
  const expToNext = level < MAX_TECHNIQUE_LEVEL ? TECHNIQUE_EXP_TO_NEXT[level] : 0
  const maxed = expToNext <= 0
  return {
    level,
    currentLayerExp: maxed ? 0 : remaining,
    expToNext,
    progressPercentage: maxed ? 100 : Math.max(0, Math.min(100, (remaining / expToNext) * 100)),
  }
}

/**
 * 境界等级标准基准经验（总纲 §7.10.3 / §20.1.4）：
 * 等级 <= 1 为 10 点，等级 18 为 133.417 点。
 * 作为 10 秒行动 100% 经验产出的统一数值基准。
 */
export function calculateBaseExperienceForLevel(level: number): number {
  if (level <= 1) return 10.0
  const capLevel = Math.max(1, Math.min(level, REALM_LEVEL_EXP_TO_NEXT.length - 1))
  const expCap = REALM_LEVEL_EXP_TO_NEXT[capLevel - 1]
  return (expCap / 1000) * Math.pow(0.9, Math.max(1, level) - 1)
}

/**
 * 装备强化规则常量（与服务端结算口径对齐，前端仅作预览镜像；权威结算以服务端为准）。
 */

/** 装备强化行动 ID */
export const ENHANCE_ACTION_ID = 'enhance.equipment'
/** 物品化灵行动 ID */
export const LIQUEFY_ACTION_ID = 'secret_art.liquefy'
/** 装备分解行动 ID */
export const DISASSEMBLE_ACTION_ID = 'secret_art.disassemble'
/** 残卷转化行动 ID */
export const CONVERT_ACTION_ID = 'secret_art.convert'
/** 物品化灵基础单次耗时基数 (秒)：实际 = 基数 + 每级耗时 × (物品等级−1) */
export const LIQUEFY_BASE_DURATION = 5
/** 化灵目标物品等级每提升 1 级的额外耗时 (秒) */
export const LIQUEFY_DURATION_PER_LEVEL = 0.3
/** 秘法技艺等级每低于物品等级 1 级的化灵成功率衰减点数 */
export const LIQUEFY_SUCCESS_PENALTY_PER_LEVEL = 0.05
/** 化灵成功率下限 */
export const LIQUEFY_MIN_SUCCESS_RATE = 0.2
/** 化灵单轮基础耗时（与服务端 SecretArtRules.LiquefyDurationSeconds 镜像）：物品等级取配表显式 level（不含强化 +N） */
export function liquefyDurationSeconds(itemLevel: number): number {
  return LIQUEFY_BASE_DURATION + LIQUEFY_DURATION_PER_LEVEL * Math.max(0, Math.floor(itemLevel) - 1)
}
/** 化灵成功率（与服务端 SecretArtRules.LiquefySuccessChance 镜像）：秘法等级 ≥ 物品等级恒 100%，每低 1 级 −5%，下限 20% */
export function liquefySuccessRate(itemLevel: number, techniqueLevel: number): number {
  const deficit = Math.max(0, Math.floor(itemLevel) - Math.floor(Math.max(0, techniqueLevel)))
  return Math.max(LIQUEFY_MIN_SUCCESS_RATE, Math.min(1, 1 - LIQUEFY_SUCCESS_PENALTY_PER_LEVEL * deficit))
}
/** 物品分解基础单次耗时基数 (秒)：与化灵同构，实际 = 基数 + 每级耗时 × (物品等级−1) */
export const DISASSEMBLE_BASE_DURATION = 5
/** 分解目标物品等级每提升 1 级的额外耗时 (秒) */
export const DISASSEMBLE_DURATION_PER_LEVEL = 0.3
/** 秘法技艺等级每低于物品等级 1 级的分解成功率衰减点数 */
export const DISASSEMBLE_SUCCESS_PENALTY_PER_LEVEL = 0.05
/** 分解成功率下限 */
export const DISASSEMBLE_MIN_SUCCESS_RATE = 0.2
/** 分解单轮基础耗时（与服务端 SecretArtRules.DisassembleDurationSeconds 镜像）：物品等级取配表显式 level（不含强化 +N） */
export function disassembleDurationSeconds(itemLevel: number): number {
  return DISASSEMBLE_BASE_DURATION + DISASSEMBLE_DURATION_PER_LEVEL * Math.max(0, Math.floor(itemLevel) - 1)
}
/** 分解成功率（与服务端 SecretArtRules.DisassembleSuccessChance 镜像）：秘法等级 ≥ 物品等级恒 100%，每低 1 级 −5%，下限 20% */
export function disassembleSuccessRate(itemLevel: number, techniqueLevel: number): number {
  const deficit = Math.max(0, Math.floor(itemLevel) - Math.floor(Math.max(0, techniqueLevel)))
  return Math.max(DISASSEMBLE_MIN_SUCCESS_RATE, Math.min(1, 1 - DISASSEMBLE_SUCCESS_PENALTY_PER_LEVEL * deficit))
}
/** 残卷转化基础单次耗时 (秒) */
export const CONVERT_BASE_DURATION = 8
/** 判断是否为秘法体系行动 */
export function isSecretArtAction(actionId: string): boolean {
  return actionId === ENHANCE_ACTION_ID
    || actionId === LIQUEFY_ACTION_ID
    || actionId === DISASSEMBLE_ACTION_ID
    || actionId === CONVERT_ACTION_ID
}
/** 灵石货币物品 ID（按目标等级线性消耗） */
export const SPIRIT_STONE_ITEM_ID = 'currency.spirit-stone'
/** 强化等级上限 +N */
export const ENHANCE_MAX_LEVEL = 20
/** 目标等级 t≤20 的基础成功率表（下标 = t-1）：+1 为 50%，+2..+3 为 45%，+4..+6 为 40%，+7..+10 为 35%，+11..+20 统一为 30% */
export const ENHANCE_BASE_SUCCESS_RATES = [
  0.5, 0.45, 0.45, 0.4, 0.4, 0.4, 0.35, 0.35, 0.35, 0.35,
  0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3,
] as const
/** 目标等级 t≥11 的基础成功率基数（固定 0.3） */
export const ENHANCE_HIGH_TIER_BASE = 0.3
/** 高阶强化成功率封顶起算目标等级（t≥11 即 +10→+11 起硬封顶 45%） */
export const ENHANCE_HIGH_TIER_CAP_LEVEL = 11
/** 高阶强化（t≥11）单次成功率硬上限（45%） */
export const ENHANCE_HIGH_TIER_MAX_SUCCESS_RATE = 0.45
/** 秘法等级超出目标等级（L>t）时每超 1 级的线性乘算提升比率（0.5%） */
export const ENHANCE_OVERLEVEL_SUCCESS_RATIO = 0.005
/** 单轮强化基础耗时 = ENHANCE_DURATION_BASE + targetLevel */
export const ENHANCE_DURATION_BASE = 5
/** 强化起护等级最低阈值：最低从 +2 开始保护 */
export const ENHANCE_MIN_PROTECT_LEVEL = 2


/** 计算某目标等级 t 的单次强化成功率（与 EnhancementRules 镜像：L≥t 仅超出部分 ×(1+0.005×(L-t))，叠加消耗品与强化工具固定加成后 t≤10 clamp [0,0.99]、t≥11 clamp [0,0.45]） */
export function enhanceSuccessRate(targetLevel: number, techniqueLevel: number, successBonus = 0): number {
  const t = Math.max(1, Math.floor(targetLevel))
  const base = t <= ENHANCE_BASE_SUCCESS_RATES.length
    ? ENHANCE_BASE_SUCCESS_RATES[t - 1]
    : ENHANCE_HIGH_TIER_BASE
  const clampedBase = Math.max(0.01, Math.min(0.5, base))
  const L = Math.max(0, techniqueLevel)
  const rate = L >= t ? clampedBase * (1 + ENHANCE_OVERLEVEL_SUCCESS_RATIO * (L - t)) : clampedBase * Math.pow(0.9, t - L)
  const bonus = Number.isFinite(successBonus) && successBonus > 0 ? successBonus : 0
  const maxRate = t >= ENHANCE_HIGH_TIER_CAP_LEVEL ? ENHANCE_HIGH_TIER_MAX_SUCCESS_RATE : 0.99
  return Math.max(0, Math.min(maxRate, rate + bonus))
}

/** 单轮灵石消耗 = t × 10（携带万机之神的赐福时翻倍） */
export function enhanceSpiritStoneCost(targetLevel: number, multiplier = 1): number {
  return Math.max(1, Math.floor(targetLevel)) * 10 * Math.max(0, multiplier)
}

/** 单轮强化基础耗时（秒）= 5 + t；技艺经验入账同此值 */
export function enhanceBaseDurationSeconds(targetLevel: number): number {
  return ENHANCE_DURATION_BASE + Math.max(1, Math.floor(targetLevel))
}
/** 全技艺经验全局乘数：基于行动等级与基础耗时公式整体翻倍 */
export const TECHNIQUE_GLOBAL_EXP_MULTIPLIER = 2.0
/** 消耗上级装备锻造时的炼器额外乘数（与全局乘数叠算为 4× 原基准） */
export const FORGING_UPGRADE_EXP_MULTIPLIER = 2.0

/**
 * 判定行动是否属于「消耗上级装备进行锻造」的炼器配方：
 * 行动归属 forging 技艺且配方输入中至少包含 1 件数量 > 0 的 equipment.* 装备
 * （精确覆盖 Lv.12/16/18/20/22/24 升阶锻造，排除无上级消耗的 Lv.1 装备/工具、Lv.9 散件与精炼材料）。
 */
export function isEquipmentUpgradeForgingAction(
  action?: { technique?: string | null; inputs?: Record<string, number> | null } | null,
): boolean {
  if (!action || action.technique !== 'forging' || !action.inputs) return false
  for (const [itemId, amount] of Object.entries(action.inputs)) {
    if (amount > 0 && itemId.startsWith('equipment.')) {
      return true
    }
  }
  return false
}

/**
 * 计算单轮生活行动、装备强化或秘法操作的技艺经验（同时也是伴生等额底蕴数量）：
 * 与服务端 TechniqueCatalog.ComputeTechniqueExperience 保持 1:1 镜像。
 */
export function calculateTechniqueExperience(
  itemLevel: number,
  durationSeconds: number,
  action?: { technique?: string | null; inputs?: Record<string, number> | null } | null,
): number {
  const baseExp = calculateBaseExperienceForLevel(itemLevel)
  const multiplier = TECHNIQUE_GLOBAL_EXP_MULTIPLIER
    * (isEquipmentUpgradeForgingAction(action) ? FORGING_UPGRADE_EXP_MULTIPLIER : 1.0)
  return Math.max(1, Math.round(baseExp * (durationSeconds / 10.0) * multiplier))
}

/**
 * 装备强化单轮感悟结算（与服务端 CompleteEnhancementRepeat 镜像）：
 * - 强化技艺经验与等额底蕴：走 calculateTechniqueExperience（全局 2×）
 * - 六维·神识经验：维持原 1× 基准公式不变
 */
export function calculateEnhancementYields(itemLevel: number, targetLevel: number): {
  baseExp: number
  duration: number
  techniqueExp: number
  consciousnessExp: number
  foundationGain: number
} {
  const baseExp = calculateBaseExperienceForLevel(itemLevel)
  const duration = enhanceBaseDurationSeconds(targetLevel)
  const techniqueExp = calculateTechniqueExperience(itemLevel, duration)
  const consciousnessExp = Math.round(baseExp * (duration / 10.0))
  return { baseExp, duration, techniqueExp, consciousnessExp, foundationGain: techniqueExp }
}

/**
 * 秘法生活行动（化灵、分解、转化）单轮感悟结算（与服务端 SecretArtRules.ComputeYieldExperience 镜像）：
 * - 技艺经验与等额底蕴：走 calculateTechniqueExperience（全局 2×）
 * - 六维·神识经验：维持原 2× 基准公式不变
 */
export function calculateSecretArtYields(itemLevel: number, durationSeconds: number): {
  baseExp: number
  techniqueExp: number
  consciousnessExp: number
  foundationGain: number
} {
  const baseExp = calculateBaseExperienceForLevel(itemLevel)
  const techniqueExp = calculateTechniqueExperience(itemLevel, durationSeconds)
  const consciousnessExp = Math.max(1, Math.round(baseExp * (durationSeconds / 10.0))) * 2.0
  return { baseExp, techniqueExp, consciousnessExp, foundationGain: techniqueExp }
}


/**
 * 境界展示信息结构体（用于 UI 渲染境界文本、颜色与徽章字形）
 */
export interface RealmInfo {
  /** 真实整数境界等级 (1..127)，满修未破境前保持当前层不变 */
  level: number
  /** 境界精确总等级 (带小数位，如 19.3；满修时为 level + 1) */
  totalLevel: number
  /** 当前层进度百分比 (0 - 100) */
  layerProgress: number
  /** 大境界名称 (如 "练气期", "筑基期") */
  stageName: string
  /** 境界阶段名 (如 "武", "玄", "初", "中", "后", "极") */
  phaseName: string
  /** 小境界/层数名称 (如 "练气一层", "筑基圆满") */
  minorName: string
  /** 子阶段展示文案 (如 "练气期 · 练气一层") */
  subStage: string
  /** 徽章展示字形单字 (如 "初", "中", "后", "极", "武", "玄", "天") */
  rankChar: string
  /** 大境界专属主题色 HEX/CSS 变量 */
  stageColor: string
  /** 完整境界展示名称 */
  fullDisplayName: string
}

/**
 * 根据总修为值与显式境界等级计算当前的 大境界、境界阶段、小境界 及专属棱形徽章信息
 * @param experience 角色累计修为（或当前层修为）
 * @param explicitRealmLevel 可选的服务端权威境界等级
 * @param expToNextCap 可选的服务端权威本层修为瓶颈（含灵根乘区）；缺省时用本地静态曲线
 * @returns 境界展示数据
 */
export function calculateRealmInfo(experience = 0, explicitRealmLevel?: number, expToNextCap?: number): RealmInfo {
  const progress = calculateRealmProgress(experience, explicitRealmLevel, expToNextCap)
  const level = progress.level
  const totalLevel = progress.totalLevel
  const layerProgress = progress.progressPercentage
  // 境界名属展示文本，统一走 i18n；rankChar 为徽章单字字形，双语共用。
  const t = getT()

  let stageName = t('game.realm.stageFallback')
  let phaseName = t('game.realm.phaseMortal1')
  let minorName = t('game.realm.minorFallback')
  let rankChar = '武'
  let stageColor = '#9ca3af'

  if (level <= 18) {
    stageName = t('game.realm.stageFallback')
    const mortalIndex = Math.max(1, Math.min(18, level))
    minorName = t(`game.realm.mortal.${mortalIndex}`)

    if (level <= 6) {
      phaseName = t('game.realm.phaseMortal1')
      rankChar = '武'
      stageColor = '#9ca3af'
    } else if (level <= 12) {
      phaseName = t('game.realm.phaseMortal2')
      rankChar = '玄'
      stageColor = '#4ade80'
    } else {
      phaseName = t('game.realm.phaseMortal3')
      rankChar = '天'
      stageColor = '#38bdf8'
    }
  } else {
    // Lv.19 起为修真段：每 12 层为一个大境界，档内 1~9 层冠名「层」，
    // 第 10/11/12 层分别为巅峰、大圆满与下一境界的「半步」过渡档。
    const cultivationLevel = level - 18
    const majorIndex = Math.floor((cultivationLevel - 1) / 12) + 1
    const layerInMajor = ((cultivationLevel - 1) % 12) + 1
    const majorCount = 9
    const majorColors = ['var(--gold)', '#38bdf8', '#f59e0b', '#c084fc', '#e879f9', '#f43f5e', '#fb7185', '#fb923c', '#facc15']

    const rawMajorName = majorIndex >= 1 && majorIndex <= majorCount
      ? t(`game.realm.major.${majorIndex}`)
      : t('game.realm.ascension')
    stageName = rawMajorName
    stageColor = majorIndex >= 1 && majorIndex <= majorCount ? majorColors[majorIndex - 1] : '#facc15'

    const nextMajorName = majorIndex + 1 >= 1 && majorIndex + 1 <= majorCount
      ? t(`game.realm.major.${majorIndex + 1}`)
      : t('game.realm.ascension')
    if (majorIndex > majorCount) {
      // 飞升（Lv.127）越出九大修真境界档，小境界名即大境界本名
      minorName = rawMajorName
    } else if (layerInMajor <= 9) {
      minorName = t('game.realm.layer', {
        major: rawMajorName,
        digit: t(`game.realm.digit.${layerInMajor}`),
        n: layerInMajor,
      })
    } else if (layerInMajor === 10) {
      minorName = t('game.realm.peak', { major: rawMajorName })
    } else if (layerInMajor === 11) {
      minorName = t('game.realm.greatPerfection', { major: rawMajorName })
    } else {
      minorName = t('game.realm.halfStep', { next: nextMajorName })
    }

    if (majorIndex > majorCount) {
      // 飞升（Lv.127）越出九大修真境界档，无档内分层，境界阶段固定为「极」
      phaseName = t('game.realm.phasePeak')
      rankChar = '极'
    } else if (layerInMajor <= 3) {
      phaseName = t('game.realm.phaseEarly')
      rankChar = '初'
    } else if (layerInMajor <= 6) {
      phaseName = t('game.realm.phaseMiddle')
      rankChar = '中'
    } else if (layerInMajor <= 9) {
      phaseName = t('game.realm.phaseLate')
      rankChar = '后'
    } else {
      phaseName = t('game.realm.phasePeak')
      rankChar = '极'
    }
  }

  const subStage = t('game.realm.subStage', { phase: phaseName, minor: minorName })
  const fullDisplayName = t('game.realm.fullDisplay', { stage: stageName, rank: rankChar, minor: minorName })

  return {
    level,
    totalLevel,
    layerProgress,
    stageName,
    phaseName,
    minorName,
    subStage,
    rankChar,
    stageColor,
    fullDisplayName,
  }
}

/**
 * 境界基础属性池结构（包含通过境界等级线性插值得到的所有攻防恢复基础值）
 */
export interface BaseAttributePool {
  level: number
  baseHp: number
  baseMp: number
  baseAd: number
  baseAp: number
  baseArmor: number
  baseMagicRes: number
  baseAccuracy: number
  baseEvasion: number
  baseCrit: number
  baseCritAvoid: number
  baseBreak: number
  baseParry: number
  baseHpRegen: number
  baseMpRegen: number
}

/**
 * 境界各关键等级锚点基础数值表（用于不同境界等级区间的线性插值计算）
 */
export interface BaseAttributeAnchor {
  /** 锚点对应的境界等级 */
  level: number
  /** 气血上限 */
  hp: number
  /** 灵力上限 */
  mp: number
  /** 物理攻击 */
  ad: number
  /** 术法攻击 */
  ap: number
  /** 护甲 */
  armor: number
  /** 法术抗性 */
  mr: number
  /** 命中值 */
  acc: number
  /** 闪避值 */
  eva: number
  /** 暴击值 */
  crit: number
  /** 免爆值 */
  cavoid: number
  /** 破招值 */
  breakPt: number
  /** 化解值 */
  parry: number
  /** 每五秒气血回复 */
  hpRegen: number
  /** 每五秒灵力回复 */
  mpRegen: number
}

let BASE_FLAT_ANCHORS: readonly BaseAttributeAnchor[] = []

/**
 * 注册服务端 catalog 下发的基础属性锚点表（按 level 严格递增）。
 * 启动时由 fetchGameCatalog 调用一次；表未注册前 calculateBaseAttributes 会快速失败。
 * @param anchors 锚点数组，字段必须全为非负有限数且 level 单调递增
 */
export function registerBaseAttributeAnchors(anchors: readonly BaseAttributeAnchor[]): void {
  const fields = ['level', 'hp', 'mp', 'ad', 'ap', 'armor', 'mr', 'acc', 'eva', 'crit', 'cavoid', 'breakPt', 'parry', 'hpRegen', 'mpRegen'] as const
  if (!Array.isArray(anchors) || anchors.length === 0 || anchors.some((anchor, index) =>
    fields.some(field => typeof anchor[field] !== 'number' || !Number.isFinite(anchor[field]) || anchor[field] < 0)
    || (index > 0 && anchor.level <= anchors[index - 1].level))) {
    throw new Error('基础属性目录锚点无效。')
  }
  BASE_FLAT_ANCHORS = anchors
}

/**
 * 根据角色累计修为与显式境界等级计算基础战斗属性池（通过分段线性插值）
 * @param experience 累计修为（或当前层修为）
 * @param explicitRealmLevel 可选的服务端权威境界等级
 * @returns 角色当前境界对应的基础属性池
 */
/**
 * 固定气血回复中境界阶梯倍率（总纲 §7.9.2，与服务端 CombatGrowthCurve.HitpointRegenLadderMultiplier 同式）：
 * ×1 起步；凡俗 Lv7 / Lv13 各 +1；修真后每大境界第 4 / 7 / 10 层各 +1，大境界入口不加档。
 */
export function hitpointRegenLadderMultiplier(level = 1): number {
  const realmLevel = Math.max(1, Math.floor(Number.isFinite(level) ? level : 1))
  if (realmLevel <= 18) return 1 + Math.floor((realmLevel - 1) / 6)
  const layerIndex = realmLevel - 19
  return 3 + Math.floor(layerIndex / 12) * 3 + Math.floor((layerIndex % 12) / 3)
}

export function calculateBaseAttributes(experience = 0, explicitRealmLevel?: number): BaseAttributePool {
  if (BASE_FLAT_ANCHORS.length === 0) throw new Error('基础属性目录尚未加载。')
  const progress = calculateRealmProgress(experience, explicitRealmLevel)
  const level = Math.max(1.0, progress.totalLevel)

  let lowIndex = 0
  for (let i = 0; i < BASE_FLAT_ANCHORS.length - 1; i++) {
    if (level >= BASE_FLAT_ANCHORS[i].level && level <= BASE_FLAT_ANCHORS[i + 1].level) {
      lowIndex = i
      break
    }
    if (level > BASE_FLAT_ANCHORS[i + 1].level) {
      lowIndex = i + 1
    }
  }

  const low = BASE_FLAT_ANCHORS[lowIndex]
  const high = lowIndex < BASE_FLAT_ANCHORS.length - 1 ? BASE_FLAT_ANCHORS[lowIndex + 1] : low
  const span = Math.max(1e-6, high.level - low.level)
  const t = lowIndex < BASE_FLAT_ANCHORS.length - 1 ? Math.min(1.0, Math.max(0.0, (level - low.level) / span)) : 0.0

  const baseHp = Math.floor(low.hp + (high.hp - low.hp) * t)
  const baseMp = Math.floor(low.mp + (high.mp - low.mp) * t)
  const baseAd = Math.floor(low.ad + (high.ad - low.ad) * t)
  const baseAp = Math.floor(low.ap + (high.ap - low.ap) * t)
  const baseArmor = Math.floor((low.armor + (high.armor - low.armor) * t) * 2)
  const baseMagicRes = Math.floor((low.mr + (high.mr - low.mr) * t) * 2)
  const baseAccuracy = Math.floor(low.acc + (high.acc - low.acc) * t)
  const baseEvasion = Math.floor(low.eva + (high.eva - low.eva) * t)
  const baseCrit = Math.floor(low.crit + (high.crit - low.crit) * t)
  const baseCritAvoid = Math.floor(low.cavoid + (high.cavoid - low.cavoid) * t)
  const baseBreak = Math.floor(low.breakPt + (high.breakPt - low.breakPt) * t)
  const baseParry = Math.floor(low.parry + (high.parry - low.parry) * t)

  // 回复点数由目录提供；角色基础气血回复随整数境界等级乘中境界阶梯（总纲 §7.9.2），灵力回复不参与。
  const baseHpRegen = (low.hpRegen + (high.hpRegen - low.hpRegen) * t)
    * hitpointRegenLadderMultiplier(progress.level)
  const baseMpRegen = low.mpRegen + (high.mpRegen - low.mpRegen) * t

  return {
    level,
    baseHp,
    baseMp,
    baseAd,
    baseAp,
    baseArmor,
    baseMagicRes,
    baseAccuracy,
    baseEvasion,
    baseCrit,
    baseCritAvoid,
    baseBreak,
    baseParry,
    baseHpRegen,
    baseMpRegen,
  }
}

/**
 * 特质品质元数据
 */
export interface TraitMeta {
  id: string
  name: string
  quality: number // 1~6（凡黄玄地天灵）
  cost: number
  /** 古风韵文一句：意境点缀，不书写机制条款 */
  flavor: string
  /** 已接词典的特质按当前语言重算完整描述，包含一级。 */
  localizedDescription?: boolean
  /** 属性百分比加成镜像（与服务端 CombatTraitRules / 模拟器 TRAIT_LIST 逐位一致）：正值随特质等级每级 +5% 线性成长，负向惩罚锁定不变 */
  statRatios?: Readonly<Record<string, number>>
  /** 点数通道加成镜像：成长与锁定规则同 statRatios */
  points?: Readonly<Record<string, number>>
  /** 代码硬编码机制的机制句模板（scale = 正向等级缩放倍率，level = 特质等级）；拼于属性句之前 */
  mechanics?: (scale: number, level: number) => string
  /** 特质附带或激活的战内 Buff 效果定义（若有） */
  buff?: {
    buffId: string
    name: string
    durationSeconds?: number
    threatPoints?: number
    [key: string]: unknown
  }
  /** 一级完整描述（韵文 + 机制，由 buildTraitDescription 自动生成，禁止手工填写） */
  description: string
}

/** 特质属性百分比键 → 面板中文名（与内视面板术语一致） */
const TRAIT_STAT_RATIO_NAMES: Readonly<Record<string, string>> = {
  physicalAttack: '物理攻击',
  spellAttack: '术法攻击',
  maxHitpoints: '最大生命',
  maxManapoints: '最大灵力',
  physicalArmor: '物理护甲',
  spellResistance: '法术抗性',
  evasion: '闪避',
  accuracy: '命中',
  criticalChance: '暴击',
  criticalAvoidance: '免爆',
  parry: '拆招',
  break: '破招',
  hitpointRegen: '生命自动回复',
  manapointRegen: '灵力自动回复',
}

/** 特质点数通道键 → 面板中文名（与斗法「特殊」面板增减对一致） */
const TRAIT_POINTS_CHANNEL_NAMES: Readonly<Record<string, string>> = {
  totalDamageBonusPoints: '增伤',
  physicalDamageReductionPoints: '物理减伤',
  spellDamageReductionPoints: '术法减伤',
  fireDamageBonusPoints: '火属性增伤',
  formationDamageBonusPoints: '阵法增伤',
  skillBonusPoints: '技能增幅',
  basicAttackBonusPoints: '普攻增幅',
  talismanDamageBonusPoints: '符箓增伤',
  criticalDamageBonusPoints: '暴击伤害',
  damageAbsorptionPoints: '免伤',
  actionSpeedPoints: '行动速度',
  healingBonusPoints: '治疗增幅',
}

/** 减伤/免伤类通道（NonLinear 收敛：正点数按 点数/(100+点数) 折算减伤，负点数按承伤精确放大） */
const TRAIT_REDUCTION_CHANNELS: ReadonlySet<string> = new Set([
  'physicalDamageReductionPoints',
  'spellDamageReductionPoints',
  'damageAbsorptionPoints',
])

/** 减伤类通道负向时的「承伤增加」短名（物理减伤 → 物理伤害） */
const TRAIT_REDUCTION_NEGATIVE_NAMES: Readonly<Record<string, string>> = {
  physicalDamageReductionPoints: '物理',
  spellDamageReductionPoints: '术法',
  damageAbsorptionPoints: '',
}

/**
 * 点数 → 玩家向效果百分比折算（总纲 §7.12 文案规约：禁止暴露「点」口径）：
 * 增伤/速度类 Linear 通道正点数与百分比严格相等，负点数按 100/(100+|p|) 渐近收敛；
 * 减伤/免伤类 NonLinear 通道正点数按 p/(100+p) 收敛，负点数承伤精确放大 |p|%。
 */
function convertTraitPointsToEffectPercent(channel: string, points: number): number {
  if (TRAIT_REDUCTION_CHANNELS.has(channel)) {
    return points >= 0 ? (points / (100 + points)) * 100 : Math.abs(points)
  }
  return points >= 0 ? points : (Math.abs(points) / (100 + Math.abs(points))) * 100
}

/** 特质数值格式化：最多两位小数并去尾零 */
function fmtTraitNumber(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** 名称并列连接：两名用「与」，三名及以上顿号相连 */
function joinTraitNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]}与${names[1]}`
  return `${names.slice(0, -1).join('、')}与${names[names.length - 1]}`
}

/**
 * 属性/点数修饰子句生成：按声明顺序保序，同值合并为「A与B各提升 N」，
 * 正向数值随特质等级缩放、负向惩罚锁定不变（与服务端 AccumulateModifiers 同口径）。
 */
function buildTraitModifierClauses(
  entries: Readonly<Record<string, number>> | undefined,
  names: Readonly<Record<string, string>>,
  scale: number,
  unit: '%' | ' 点',
): string[] {
  if (!entries) return []
  const grouped: { value: number; names: string[] }[] = []
  for (const [key, raw] of Object.entries(entries)) {
    const label = names[key]
    if (!label) continue
    // 双攻负向比率按面板软着陆折算，其余属性沿用原有展示口径。
    const ratio = raw < 0 && (key === 'physicalAttack' || key === 'spellAttack') ? raw / (1 - raw) : raw
    const magnitude = unit === '%' ? ratio * 100 : raw
    const value = raw > 0 ? magnitude * scale : magnitude
    const existing = grouped.find(group => Math.abs(group.value - value) < 1e-9)
    if (existing) existing.names.push(label)
    else grouped.push({ value, names: [label] })
  }
  return grouped.map(group => {
    const verb = group.value > 0 ? '提升' : '降低'
    const magnitude = fmtTraitNumber(Math.abs(group.value))
    const subject = joinTraitNames(group.names)
    return group.names.length > 1
      ? `${subject}各${verb} ${magnitude}${unit}`
      : `${subject}${verb} ${magnitude}${unit}`
  })
}

/**
 * 点数通道修饰子句生成：数值先折算为玩家向效果百分比再按同值分组，
 * 负向减伤类通道改写为「受到的×伤害增加 N%」的承伤口径。
 */
function buildTraitPointsClauses(
  entries: Readonly<Record<string, number>> | undefined,
  scale: number,
): string[] {
  if (!entries) return []
  const grouped: { key: string; channelKeys: string[]; names: string[]; percent: number; negative: boolean; reduction: boolean }[] = []
  for (const [key, raw] of Object.entries(entries)) {
    const label = TRAIT_POINTS_CHANNEL_NAMES[key]
    if (!label) continue
    const points = raw > 0 ? raw * scale : raw
    const percent = convertTraitPointsToEffectPercent(key, points)
    const negative = raw < 0
    const reduction = TRAIT_REDUCTION_CHANNELS.has(key)
    const groupKey = `${negative}:${reduction}:${percent.toFixed(6)}`
    const existing = grouped.find(group => group.key === groupKey)
    if (existing) {
      existing.names.push(label)
      existing.channelKeys.push(key)
    } else {
      grouped.push({ key: groupKey, channelKeys: [key], names: [label], percent, negative, reduction })
    }
  }
  return grouped.map(group => {
    const magnitude = fmtTraitNumber(group.percent)
    if (group.negative && group.reduction) {
      // 负向减伤 = 承伤精确放大：改用「受到的×伤害增加 N%」口径（短名取自组内通道）
      const shortNames = group.channelKeys.map(key => TRAIT_REDUCTION_NEGATIVE_NAMES[key] ?? '')
      const joined = shortNames.length > 1 ? joinTraitNames(shortNames) : (shortNames[0] ?? '')
      return `受到的${joined}伤害增加 ${magnitude}%`
    }
    const verb = group.negative ? '降低' : '提升'
    const subject = joinTraitNames(group.names)
    return group.names.length > 1
      ? `${subject}各${verb} ${magnitude}%`
      : `${subject}${verb} ${magnitude}%`
  })
}

/** 只汇总常驻修饰；先按等级累加原值，再统一折算非线性通道。 */
export function summarizeTraitEffects(equipped: readonly { def: TraitMeta; level: number }[]) {
  const ratios: Record<string, number> = {}
  const points: Record<string, number> = {}
  const mechanisms: TraitMeta[] = []
  const techniqueBonuses: string[] = []
  const levels = new Map(equipped.map(({ def, level }) => [def.id, level]))
  const speedTraits = new Set<string>()
  const speeds: Record<string, number> = {}
  const speedNames: Record<string, string> = {}
  for (const id of TECHNIQUE_IDS) {
    const { totalRatio, entries } = resolveTechniqueTraitSpeedBonuses(levels, id)
    if (!totalRatio) continue
    speeds[id] = totalRatio
    speedNames[id] = getT()('insight.traits.techniqueSpeed', { name: getT()(`insight.technique.${id}`) })
    for (const entry of entries) speedTraits.add(entry.traitId)
  }
  for (const { def, level } of equipped) {
    const scale = getTraitLevelScale(level)
    for (const [target, modifiers] of [[ratios, def.statRatios], [points, def.points]] as const) {
      for (const [key, value] of Object.entries(modifiers ?? {})) {
        const total = (target[key] ?? 0) + (value > 0 ? value * scale : value)
        if (Math.abs(total) < 1e-9) delete target[key]
        else target[key] = total
      }
    }
    // 流水线除速度外还会阻断感悟，需同时列名。
    if (speedTraits.has(def.id) && def.id !== TRAIT_PIPELINE_ID) continue
    if (def.id === TRAIT_WENGUZHIXIN_ID && def.mechanics) {
      techniqueBonuses.push(def.mechanics(scale, level))
      continue
    }
    if (def.mechanics || def.buff || (!def.statRatios && !def.points)) mechanisms.push(def)
  }
  return {
    modifiers: [
      ...buildTraitModifierClauses(ratios, TRAIT_STAT_RATIO_NAMES, 1, '%'),
      ...buildTraitPointsClauses(points, 1),
      ...buildTraitModifierClauses(speeds, speedNames, 1, '%'),
      ...techniqueBonuses,
    ],
    mechanisms,
  }
}

type TraitDefInput = Omit<TraitMeta, 'description'>

/**
 * 特质完整描述生成：古风韵文一句 + 机制完整叙述。
 * 机制顺序为「硬编码机制句 → 属性/点数修饰句」，修饰句内部按配表声明顺序并列。
 */
function buildTraitDescription(def: TraitDefInput, level: number): string {
  const scale = getTraitLevelScale(level)
  const external = def.localizedDescription && isExternalLocaleActive()
  const sentences: string[] = [external ? getT()(`game.trait.${def.id}.flavor`) : def.flavor]
  const mechanics = def.mechanics?.(scale, level)
  if (mechanics) sentences.push(mechanics)
  const modifierClauses = [
    ...buildTraitModifierClauses(def.statRatios, TRAIT_STAT_RATIO_NAMES, scale, '%'),
    ...buildTraitPointsClauses(def.points, scale),
  ]
  if (modifierClauses.length > 0) sentences.push(modifierClauses.join('、'))
  return sentences.join(external ? '. ' : '。')
}

const TRAIT_DEFINITION_INPUTS: Readonly<Record<string, TraitDefInput>> = {
  // Q1 凡品 (白) · 消耗 2 点
  'trait.tianshengmanli': { id: 'trait.tianshengmanli', name: '天生蛮力', quality: 1, cost: 2, flavor: '骨壮筋强撼岳峦', statRatios: { physicalAttack: 0.05 } },
  'trait.qiganchongying': { id: 'trait.qiganchongying', name: '气感充盈', quality: 1, cost: 2, flavor: '灵机微动感清微', statRatios: { spellAttack: 0.05 } },
  'trait.jinqiangguijan': { id: 'trait.jinqiangguijan', name: '筋强骨健', quality: 1, cost: 2, flavor: '气血充盈根基厚', statRatios: { maxHitpoints: 0.12 } },
  'trait.jingluoweitong': { id: 'trait.jingluoweitong', name: '经络微通', quality: 1, cost: 2, flavor: '百脉舒张蕴流泉', statRatios: { maxManapoints: 0.15 } },
  'trait.tiepihoujian': { id: 'trait.tiepihoujian', name: '铁皮厚茧', quality: 1, cost: 2, flavor: '肌若坚韧抗锋芒', statRatios: { physicalArmor: 0.12 } },
  'trait.bihankangre': { id: 'trait.bihankangre', name: '避寒抗热', quality: 1, cost: 2, flavor: '万毒难侵避水火', statRatios: { spellResistance: 0.12 } },
  'trait.qinglingxiaobu': { id: 'trait.qinglingxiaobu', name: '轻灵小步', quality: 1, cost: 2, flavor: '足踏轻风移寸影', statRatios: { evasion: 0.08, accuracy: 0.08 } },

  // Q2 黄品 (绿) · 消耗 5 点
  'trait.tianshengjiangu': { id: 'trait.tianshengjiangu', name: '天生剑骨', quality: 2, cost: 5, flavor: '骨若青锋藏绝壁', statRatios: { physicalAttack: 0.125, criticalChance: 0.15 } },
  'trait.xuanyinlingqiao': { id: 'trait.xuanyinlingqiao', name: '玄阴灵窍', quality: 2, cost: 5, flavor: '窍引玄阴涵浩渺', statRatios: { spellAttack: 0.125, maxManapoints: 0.20 } },
  'trait.tongjiaotiezhu': { id: 'trait.tongjiaotiezhu', name: '铜浇铁铸', quality: 2, cost: 5, flavor: '身铸精铜百劫牢', statRatios: { maxHitpoints: 0.22, physicalArmor: 0.22 } },
  'trait.daoxinanhe': { id: 'trait.daoxinanhe', name: '道心安和', quality: 2, cost: 5, flavor: '心沉似水不惊澜', statRatios: { spellResistance: 0.22, criticalAvoidance: 0.20 } },
  'trait.fengxingbu': { id: 'trait.fengxingbu', name: '风行步', quality: 2, cost: 5, flavor: '身化游风捕不捉', statRatios: { evasion: 0.25, parry: 0.20 } },
  'trait.ningshenfayan': { id: 'trait.ningshenfayan', name: '凝神法眼', quality: 2, cost: 5, flavor: '慧眼如炬破微芒', statRatios: { accuracy: 0.25, break: 0.20 } },
  'trait.tunamianchang': { id: 'trait.tunamianchang', name: '吐纳绵长', quality: 2, cost: 5, flavor: '呼吸绵绵归造化', statRatios: { hitpointRegen: 0.30, manapointRegen: 0.30 } },

  // Q3 玄品 (蓝) · 消耗 10 点
  'trait.chunyangzhenmai': { id: 'trait.chunyangzhenmai', name: '纯阳真脉', quality: 3, cost: 10, flavor: '纯阳炽烈焚百邪', statRatios: { physicalAttack: 0.275, break: 0.30 } },
  'trait.taiyinfahun': { id: 'trait.taiyinfahun', name: '太阴法魂', quality: 3, cost: 10, flavor: '寒月凝魂照太虚', statRatios: { spellAttack: 0.275, criticalChance: 0.30 } },
  'trait.panshijingang': { id: 'trait.panshijingang', name: '磐石金刚', quality: 3, cost: 10, flavor: '擎天巨岳立玄黄', statRatios: { maxHitpoints: 0.40, physicalArmor: 0.40, spellResistance: 0.35 } },
  'trait.taxuewuying': { id: 'trait.taxuewuying', name: '踏雪无影', quality: 3, cost: 10, flavor: '踏雪无痕踏月行', statRatios: { evasion: 0.45, parry: 0.35, accuracy: 0.25 } },
  'trait.shengjiyongdong': { id: 'trait.shengjiyongdong', name: '生机涌动', quality: 3, cost: 10, flavor: '春风化雨润灵根', statRatios: { maxHitpoints: 0.35, hitpointRegen: 0.65, manapointRegen: 0.65 } },

  // Q4 地品 (紫) · 消耗 15 点
  'trait.houtukunyushen': { id: 'trait.houtukunyushen', name: '厚土坤舆身', quality: 4, cost: 15, flavor: '坤舆厚德载千钧', statRatios: { physicalArmor: 0.70, spellResistance: 0.70, maxHitpoints: 0.55, physicalAttack: -30 / 85, spellAttack: -30 / 85 } },
  'trait.lieyangkuangzhangu': { id: 'trait.lieyangkuangzhangu', name: '烈阳狂战骨', quality: 4, cost: 15, flavor: '烈阳燃尽生与死', statRatios: { physicalAttack: 0.425, criticalChance: 0.35, break: 0.35, maxHitpoints: -0.15 } },
  'trait.minghaishihunti': { id: 'trait.minghaishihunti', name: '冥海噬魂体', quality: 4, cost: 15, flavor: '冥海无涯纳万川', statRatios: { spellAttack: 0.425, maxManapoints: 0.50, criticalChance: 0.30, physicalArmor: -0.20 } },
  'trait.kurongchangqingjue': { id: 'trait.kurongchangqingjue', name: '枯荣长青诀', quality: 4, cost: 15, flavor: '一枯一荣皆生机', statRatios: { hitpointRegen: 1.10, manapointRegen: 1.10, maxHitpoints: 0.50 }, points: { totalDamageBonusPoints: -15 } },
  // Q5 天品 (金) · 消耗 20 点
  'trait.yaodutongyuan': { id: 'trait.yaodutongyuan', name: '药毒同源', quality: 5, cost: 20, flavor: '药毒归一逆生死', statRatios: { hitpointRegen: 1.60, manapointRegen: 1.60, maxHitpoints: 0.75 }, points: { totalDamageBonusPoints: -25 } },
  'trait.wanjianguiyi': { id: 'trait.wanjianguiyi', name: '万剑归一', quality: 5, cost: 20, flavor: '绝意一剑无死生', statRatios: { physicalAttack: 0.6, criticalChance: 0.50, break: 0.45, maxHitpoints: -0.25 }, points: { physicalDamageReductionPoints: -15, spellDamageReductionPoints: -15 } },
  'trait.jiuyoushiling': { id: 'trait.jiuyoushiling', name: '九幽噬灵', quality: 5, cost: 20, flavor: '九幽吞噬逆天穹', statRatios: { spellAttack: 0.6, maxManapoints: 0.75, criticalChance: 0.40, physicalArmor: -0.30, evasion: -0.25 } },
  'trait.budongmingwang': { id: 'trait.budongmingwang', name: '不动明王', quality: 5, cost: 20, flavor: '明王镇世不动尊', statRatios: { physicalArmor: 1.10, spellResistance: 1.10, maxHitpoints: 0.85, physicalAttack: -60 / 70, spellAttack: -60 / 70 } },
  'trait.tianshekuanggu': { id: 'trait.tianshekuanggu', name: '天煞狂骨', quality: 5, cost: 20, flavor: '天煞孤星命入骨', statRatios: { physicalAttack: 0.45, spellAttack: 0.45, criticalChance: 0.60, hitpointRegen: -0.50, criticalAvoidance: -0.25 } },

  // 机制特质
  'trait.chujian': {
    id: 'trait.chujian', name: '初见', quality: 3, cost: 8,
    flavor: '惊鸿一瞥占先机',
    mechanics: scale => `开战后闪避提升 ${fmtTraitNumber(600 * scale)}%，持续 2 秒`,
    buff: { buffId: 'buff.chujian', name: '初见', durationSeconds: 2, evasionPostRatio: 6 },
  },
  'trait.yusuzebuda': {
    id: 'trait.yusuzebuda', name: '欲速则不达', quality: 4, cost: 10,
    flavor: '疾行易蹶，躁进难终',
    mechanics: scale => `开战常驻：行动速度提升 ${fmtTraitNumber(100 * scale)}%，增伤与治疗增幅各降低 50%（惩罚不随等级成长）；攻击无法击杀生命值大于 1 的目标，至多将其气血压至 1`,
    buff: { buffId: 'buff.yusuzebuda', name: '欲速则不达', actionSpeedPoints: 100, damageBonusPoints: -100, healingBonusPoints: -100 },
  },
  'trait.woyaodashige': {
    id: 'trait.woyaodashige', name: '我要打十个', quality: 4, cost: 12,
    flavor: '一夫当关，万夫莫开',
    mechanics: scale => {
      const bonus = 10 * scale
      const absorb = (bonus / (100 + bonus)) * 100
      return `敌方存活单位超过 1 名时，每超出 1 名，自身增伤提升 ${fmtTraitNumber(bonus)}%、免伤提升 ${fmtTraitNumber(absorb)}%`
    },
    buff: { buffId: 'buff.woyaodashige', name: '我要打十个', damageBonusPoints: 10, damageAbsorptionPoints: 10 },
  },
  'trait.dantiaowang': {
    id: 'trait.dantiaowang', name: '单挑王', quality: 5, cost: 16,
    flavor: '孤锋所向，舍我其谁',
    mechanics: scale => {
      const bonus = 20 * scale
      const absorb = (bonus / (100 + bonus)) * 100
      return `双方各仅剩 1 名存活单位时，自身增伤提升 ${fmtTraitNumber(bonus)}%、免伤提升 ${fmtTraitNumber(absorb)}%、暴击伤害提升 ${fmtTraitNumber(bonus)}%、行动速度提升 ${fmtTraitNumber(bonus)}%`
    },
    buff: { buffId: 'buff.dantiaowang', name: '单挑王', damageBonusPoints: 20, damageAbsorptionPoints: 20, criticalDamagePoints: 20, actionSpeedPoints: 20 },
  },
  'trait.xuyi': {
    id: 'trait.xuyi', name: '蓄意', quality: 6, cost: 25,
    flavor: '蓄锐千重，一发千钧',
    mechanics: scale => `受到的实际伤害按 ${fmtTraitNumber(100 * scale)}% 积为「蓄意」层数（向下取整）；自身攻击命中时，若层数超过最大生命，消耗全部层数爆发：对主目标造成等同层数的真实伤害，对其余敌方单位各造成等同层数威力的物理伤害，爆发不重新积蓄`,
    buff: { buffId: 'buff.xuyi', name: '蓄意' },
  },
  'trait.ranhun': {
    id: 'trait.ranhun', name: '燃魂', quality: 5, cost: 16,
    flavor: '焚魂煮血，星火燎原',
    mechanics: scale => `造成的直接火属性伤害按实际伤害的 ${fmtTraitNumber(2 * scale)}% 为目标施加「燃烧」（向下取整，至少 1 层）：每层每秒造成 1 点火属性术法威力伤害，持续 5 秒，叠层刷新持续时间`,
    buff: { buffId: 'buff.ranhun', name: '燃烧', durationSeconds: 5, fireSpellDamagePerSecond: 1 },
  },
  'trait.bukandaowo': {
    id: 'trait.bukandaowo', name: '看不到我', quality: 3, cost: 8,
    flavor: '身遁虚无匿形迹',
    mechanics: scale => `开战后获得「隐身」，持续 ${fmtTraitNumber(10 * scale)} 秒：自身有效威胁归零，敌方几乎不再将你选为攻击目标`,
    buff: {
      buffId: 'buff.yinshen',
      name: '隐身',
      durationSeconds: 10,
      threatPoints: -100,
    },
  },
  'trait.liweifanfou': {
    id: 'trait.liweifanfou', name: '力微饭否', quality: 3, cost: 8,
    flavor: '不动如山撼未动',
    mechanics: scale => `受到伤害时，按该次攻击原始伤害（减免前）的 ${fmtTraitNumber(100 * scale)}% 累积自身威胁`,
  },
  'trait.jianyuxin': {
    id: 'trait.jianyuxin', name: '剑与心', quality: 5, cost: 12,
    flavor: '剑随意动，心御其锋',
    statRatios: { physicalAttack: 0.05, spellAttack: 0.05 },
    mechanics: () => '拥有「移形」时，伤害型技能的主要目标无视威胁随机选取',
    buff: {
      buffId: 'buff.yixing',
      name: '移形',
      durationSeconds: 5,
      evasionPostRatio: 1,
    },
  },
  'trait.huoshen': {
    id: 'trait.huoshen', name: '火神', quality: 5, cost: 12,
    flavor: '火焰尊主，万法归炎',
    points: { fireDamageBonusPoints: 10 },
    mechanics: () => '自身造成的所有伤害转为火属性（保留物理、术法与真实伤害类别）',
  },
  'trait.zhenfadashi': {
    id: 'trait.zhenfadashi', name: '阵法大师', quality: 5, cost: 16,
    flavor: '阵眼通玄御万象',
    points: { formationDamageBonusPoints: 200, skillBonusPoints: -500, basicAttackBonusPoints: -500 },
  },
  'trait.fufaji': {
    id: 'trait.fufaji', name: '符法·疾', quality: 5, cost: 16,
    flavor: '疾书神符若惊电',
    points: { skillBonusPoints: -500, basicAttackBonusPoints: -500 },
    mechanics: scale => {
      const pts = 400 * scale
      const cdPct = fmtTraitNumber((pts / (100 + pts)) * 100)
      return `符箓冷却时间缩短 ${cdPct}%，符箓灵力消耗变为 400%（不随等级成长）`
    },
  },
  'trait.fufapozhen': {
    id: 'trait.fufapozhen', name: '符法·破阵', quality: 4, cost: 12,
    flavor: '符芒破阵贯玄关',
    statRatios: { criticalChance: 0.10 },
    points: { criticalDamageBonusPoints: 10 },
    mechanics: () => '符箓造成的伤害可触发暴击',
  },
  'trait.fufatiangang': {
    id: 'trait.fufatiangang', name: '符法·天罡', quality: 3, cost: 8,
    flavor: '天罡凝笔镇邪祟',
    points: { talismanDamageBonusPoints: 30 },
  },
  'trait.fufatianming': {
    id: 'trait.fufatianming', name: '符法·天命', quality: 5, cost: 16,
    flavor: '符应天命化神通',
    points: { talismanDamageBonusPoints: 10 },
    mechanics: () => '主动术法槽位可装配符箓（全栏同名互斥、无吟唱瞬发）',
  },
  'trait.yangjianshu': {
    id: 'trait.yangjianshu', name: '养剑术', quality: 5, cost: 16,
    flavor: '匣中养剑蓄绝锋',
    mechanics: scale => {
      const val = fmtTraitNumber(30 * scale)
      return `战斗中每 1 秒未造成直接伤害即获得 1 层「剑意」（持续 10 秒，叠层刷新）：每层使物理攻击提升 ${val}%、暴击提升 ${val}%、暴击伤害提升 ${val}%；造成直接伤害后散去全部剑意`
    },
    buff: {
      buffId: 'buff.jianyi',
      name: '剑意',
      durationSeconds: 10,
      attackPowerPostRatio: 0.3,
      criticalPostRatio: 0.3,
      criticalDamagePoints: 30,
    },
  },
  'trait.cangfeng': {
    id: 'trait.cangfeng', name: '藏锋', quality: 4, cost: 8,
    flavor: '敛锷藏锋待天时',
    points: { skillBonusPoints: 10 },
    mechanics: () => '战斗中不再施展普通攻击',
  },
  'trait.xueqihuadun': {
    id: 'trait.xueqihuadun', name: '血气化盾', quality: 6, cost: 20,
    flavor: '燃血凝罡铸坚壁',
    mechanics: scale => `开战及战斗中每 5 秒，将当前气血超出 20% 最大生命的部分视作受击伤害扣除（计入受击反应），并按 ${fmtTraitNumber(100 * scale)}% 转化为战内永久护盾；每波战斗结束时，剩余护盾等量转化为治疗（不受治疗增幅加成）`,
  },
  'trait.shanshenbu': {
    id: 'trait.shanshenbu', name: '闪身步', quality: 5, cost: 15,
    flavor: '足踏虚空避寒芒',
    mechanics: (_scale, level) => {
      const clampedLv = Math.max(1, Math.min(20, Math.floor(level)))
      const cd = Number((3.0 / (1.0 + (clampedLv - 1) / 19.0)).toFixed(2))
      return `闪避攻击时获得 1 层「移形」（持续 5 秒），每 ${cd} 秒最多触发一次（随特质等级反比例缩短，20 级缩至 1.5 秒）`
    },
    buff: {
      buffId: 'buff.yixing',
      name: '移形',
      durationSeconds: 5,
      evasionPostRatio: 1,
    },
  },
  // ==================== 技艺特质（主标签：technique） ====================
  'trait.xunhuo': {
    id: 'trait.xunhuo', name: '循火', quality: 1, cost: 2,
    flavor: '文武火候了然于胸',
    mechanics: scale => `炼丹速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.tingchui': {
    id: 'trait.tingchui', name: '听锤', quality: 1, cost: 2,
    flavor: '闻铁辨音落锤不虚',
    mechanics: scale => `炼器速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.wenhao': {
    id: 'trait.wenhao', name: '稳毫', quality: 1, cost: 2,
    flavor: '悬腕落墨一气呵成',
    mechanics: scale => `符箓速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.bianzhen': {
    id: 'trait.bianzhen', name: '辨阵', quality: 1, cost: 2,
    flavor: '眼观八门阵纹自明',
    mechanics: scale => `阵法速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.shicao': {
    id: 'trait.shicao', name: '识草', quality: 1, cost: 2,
    flavor: '穿林识药顺手采撷',
    mechanics: scale => `采集速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.xunkuang': {
    id: 'trait.xunkuang', name: '寻矿', quality: 1, cost: 2,
    flavor: '寻脉辨石下镐有神',
    mechanics: scale => `挖掘速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.wencui': {
    id: 'trait.wencui', name: '稳淬', quality: 1, cost: 2,
    flavor: '真火稳淬凝而不散',
    mechanics: scale => `秘法速度提升 ${fmtTraitNumber(10 * scale)}%`,
  },
  'trait.luhuochunshu': {
    id: 'trait.luhuochunshu', name: '炉火纯熟', quality: 2, cost: 5,
    flavor: '丹炉器鼎一脉相通',
    mechanics: scale => `炼丹与炼器速度提升 ${fmtTraitNumber(27.5 * scale)}%`,
  },
  'trait.fuzhentongxiu': {
    id: 'trait.fuzhentongxiu', name: '符阵同修', quality: 2, cost: 5,
    flavor: '符纹阵眼互参互融',
    mechanics: scale => `符箓与阵法速度提升 ${fmtTraitNumber(27.5 * scale)}%`,
  },
  'trait.shanyeshulu': {
    id: 'trait.shanyeshulu', name: '山野熟路', quality: 2, cost: 5,
    flavor: '踏遍青山采掘如风',
    mechanics: scale => `采集与挖掘速度提升 ${fmtTraitNumber(27.5 * scale)}%`,
  },
  'trait.baigongxianshu': {
    id: 'trait.baigongxianshu', name: '百工娴熟', quality: 3, cost: 10,
    flavor: '百工巧艺熟极生巧',
    mechanics: scale => `炼丹、炼器、符箓与阵法制造速度提升 ${fmtTraitNumber(65 * scale)}%`,
  },
  'trait.wenguzhixin': {
    id: 'trait.wenguzhixin', name: '温故知新', quality: 3, cost: 10,
    flavor: '温习旧艺每有新得',
    mechanics: scale => `七项技艺经验与伴生底蕴获取提升 ${fmtTraitNumber(40 * scale)}%（不增加六维经验）`,
  },
  'trait.baiyitongming': {
    id: 'trait.baiyitongming', name: '百艺通明', quality: 4, cost: 15,
    flavor: '触类旁通万艺皆明',
    mechanics: scale => `全部七项技艺速度提升 ${fmtTraitNumber(105 * scale)}%`,
  },
  'trait.manggongchuxihuo': {
    id: 'trait.manggongchuxihuo', name: '慢工出细活', quality: 4, cost: 12,
    flavor: '慢火细琢方成上品',
    mechanics: scale => `炼丹、炼器、符箓与阵法制造（不含消耗底蕴配方）最终耗时变为 3 倍（锁定），期望成品数量提升 ${fmtTraitNumber(20 * scale)}%（整数必得、小数为额外产出 1 件的概率）；与「流水线」互斥`,
  },
  'trait.liushuixian': {
    id: 'trait.liushuixian', name: '流水线', quality: 5, cost: 16,
    flavor: '分工疾造日成千器',
    mechanics: scale => `炼丹、炼器、符箓与阵法制造速度提升 ${fmtTraitNumber(200 * scale)}%，但制造不再获得任何感悟（技艺经验、伴生底蕴、六维经验与修为归零，锁定）；与「慢工出细活」互斥`,
  },
  'trait.wanjizhishendecifu': {
    id: 'trait.wanjizhishendecifu', name: '万机之神的赐福', quality: 6, cost: 20,
    flavor: '机枢垂恩，巧夺天工',
    mechanics: scale => `装备强化灵石消耗翻倍（锁定）；有保护强化失败时有 10% 概率（锁定）消耗 3 倍保护材料保留等级不掉级（余量不足则回退普通保护）；强化成功时有 ${fmtTraitNumber(1 * scale)}% 概率改为直接提升 2 级（受 +20 上限截断）`,
  },
  'trait.shenhuawuyue': {
    id: 'trait.shenhuawuyue', name: '身化五岳', quality: 6, cost: 20,
    flavor: '血肉凝岩，筋骨成峰。此身不动，便是一山', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.shenhuawuyue', {
      pct: fmtTraitNumber(100 * scale), hp: fmtTraitNumber(20 * scale), mp: fmtTraitNumber(10 * scale),
    }),
  },
  'trait.shiyingzhuangjia': {
    id: 'trait.shiyingzhuangjia', name: '适应装甲', quality: 5, cost: 12,
    flavor: '万法归甲，百术如刃', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.shiyingzhuangjia', { pct: fmtTraitNumber(100 * scale) }),
  },
  'trait.shengjizhanfang': {
    id: 'trait.shengjizhanfang', name: '生机绽放', quality: 6, cost: 20,
    flavor: '枯荣一脉，春生亦可夺生', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.shengjizhanfang', { pct: fmtTraitNumber(100 * scale) }),
    buff: { buffId: 'buff.shengjizhanfang', name: '生机绽放' },
  },
  'trait.wobudaole': {
    id: 'trait.wobudaole', name: '我不导了', quality: 5, cost: 15,
    flavor: '咒未出口，雷已到眼前', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.wobudaole', { pct: fmtTraitNumber(500 * scale) }),
  },
  'trait.bietingzhiyindao': {
    id: 'trait.bietingzhiyindao', name: '别停止引导', quality: 5, cost: 15,
    flavor: '一息绵长，百转相续', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.bietingzhiyindao', { pct: fmtTraitNumber(200 * scale) }),
  },
  'trait.daoguanzhiwang': {
    id: 'trait.daoguanzhiwang', name: '导管之王', quality: 5, cost: 15,
    flavor: '吟足九转，群山应声', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.daoguanzhiwang', { pct: fmtTraitNumber(10 * scale) }),
  },
  'trait.zhenzhengdezhandou': {
    id: 'trait.zhenzhengdezhandou', name: '真正的战斗', quality: 5, cost: 10,
    flavor: '不斗洪荒兽，焉知一身功', localizedDescription: true,
    mechanics: scale => getT()('game.traitMechanics.zhenzhengdezhandou', { pct: fmtTraitNumber(100 * scale) }),
  },
  'trait.qingtianzhinu': {
    id: 'trait.qingtianzhinu', name: '擎天之怒', quality: 6, cost: 25,
    flavor: '万刃不移，掣天反击', localizedDescription: true,
    mechanics: () => getT()('game.traitMechanics.qingtianzhinu'),
  },
}

/** 技艺特质关键 ID 常量（与服务端 CombatTraitRules 严格一致） */
export const TRAIT_PIPELINE_ID = 'trait.liushuixian'
export const TRAIT_SLOW_CRAFT_ID = 'trait.manggongchuxihuo'
export const TRAIT_MACHINE_GOD_BLESSING_ID = 'trait.wanjizhishendecifu'
export const TRAIT_WENGUZHIXIN_ID = 'trait.wenguzhixin'

const CRAFTING_TECHNIQUE_SET = new Set<string>(['alchemy', 'forging', 'talisman', 'formation'])

/** 判断两项特质是否装配互斥，正式内视、预设和浏览器预演共用。 */
export function areTraitsMutuallyExclusive(firstId: string, secondId: string): boolean {
  return (firstId === TRAIT_PIPELINE_ID && secondId === TRAIT_SLOW_CRAFT_ID)
    || (firstId === TRAIT_SLOW_CRAFT_ID && secondId === TRAIT_PIPELINE_ID)
    || (firstId === 'trait.wobudaole' && secondId === 'trait.bietingzhiyindao')
    || (firstId === 'trait.bietingzhiyindao' && secondId === 'trait.wobudaole')
}

/** 在已装配特质列表中查找与候选特质互斥的首项 ID；无冲突返回 null。 */
export function findMutuallyExclusiveTrait(equippedIds: readonly string[], candidateId: string): string | null {
  for (const id of equippedIds) {
    if (areTraitsMutuallyExclusive(id, candidateId)) return id
  }
  return null
}

/** 提取角色当前已装配特质的等级映射（仅关注已装配项）。 */
export function resolveEquippedTraitLevels(
  traitIds: readonly string[] | null | undefined,
  unlockedTraits: readonly { id: string; level: number }[] | null | undefined,
): ReadonlyMap<string, number> {
  const map = new Map<string, number>()
  if (!traitIds || traitIds.length === 0) return map
  const levelLookup = new Map<string, number>()
  for (const entry of unlockedTraits ?? []) {
    levelLookup.set(entry.id, Math.max(1, Math.floor(entry.level)))
  }
  for (const id of traitIds) {
    map.set(id, levelLookup.get(id) ?? 1)
  }
  return map
}

function traitGrowthScale(level: number): number {
  return 1 + 0.05 * (Math.max(1, Math.floor(level)) - 1)
}

/** 解析已装配技艺特质对指定技艺的速度池加成明细与总和（与服务端 CombatTraitRules.ResolveTechniqueSpeedRatio 同口径）。 */
export function resolveTechniqueTraitSpeedBonuses(
  equippedTraitLevels: ReadonlyMap<string, number>,
  techniqueId: string | null | undefined,
): { totalRatio: number; entries: Array<{ traitId: string; name: string; ratio: number }> } {
  if (!techniqueId || !(TECHNIQUE_IDS as readonly string[]).includes(techniqueId) || equippedTraitLevels.size === 0) {
    return { totalRatio: 0, entries: [] }
  }
  const isCrafting = CRAFTING_TECHNIQUE_SET.has(techniqueId)
  const entries: Array<{ traitId: string; name: string; ratio: number }> = []
  let totalRatio = 0
  for (const [id, level] of equippedTraitLevels.entries()) {
    let baseRatio = 0
    switch (id) {
      case 'trait.xunhuo': if (techniqueId === 'alchemy') baseRatio = 0.10; break
      case 'trait.tingchui': if (techniqueId === 'forging') baseRatio = 0.10; break
      case 'trait.wenhao': if (techniqueId === 'talisman') baseRatio = 0.10; break
      case 'trait.bianzhen': if (techniqueId === 'formation') baseRatio = 0.10; break
      case 'trait.shicao': if (techniqueId === 'gathering') baseRatio = 0.10; break
      case 'trait.xunkuang': if (techniqueId === 'mining') baseRatio = 0.10; break
      case 'trait.wencui': if (techniqueId === 'enhancement') baseRatio = 0.10; break
      case 'trait.luhuochunshu': if (techniqueId === 'alchemy' || techniqueId === 'forging') baseRatio = 0.275; break
      case 'trait.fuzhentongxiu': if (techniqueId === 'talisman' || techniqueId === 'formation') baseRatio = 0.275; break
      case 'trait.shanyeshulu': if (techniqueId === 'gathering' || techniqueId === 'mining') baseRatio = 0.275; break
      case 'trait.baigongxianshu': if (isCrafting) baseRatio = 0.65; break
      case 'trait.baiyitongming': baseRatio = 1.05; break
      case TRAIT_PIPELINE_ID: if (isCrafting) baseRatio = 2.00; break
      default: break
    }
    if (baseRatio > 0) {
      const ratio = baseRatio * traitGrowthScale(level)
      totalRatio += ratio
      entries.push({
        traitId: id,
        name: resolveLocalizedEntityName(getT(), 'trait', id, TRAIT_DEFINITION_INPUTS[id]?.name),
        ratio,
      })
    }
  }
  return { totalRatio, entries }
}

/** 判断「慢工出细活」是否对当前技艺配方生效（仅四制造且非感悟成本配方）。 */
export function isSlowCraftTraitEffective(
  equippedTraitLevels: ReadonlyMap<string, number>,
  techniqueId: string | null | undefined,
  foundationCostRatio = 0,
  excludeSpecialCost = false,
): boolean {
  return Boolean(techniqueId && CRAFTING_TECHNIQUE_SET.has(techniqueId)
    && foundationCostRatio <= 0
    && !excludeSpecialCost
    && equippedTraitLevels.has(TRAIT_SLOW_CRAFT_ID))
}

/** 解析「慢工出细活」额外产出比率（Lv.1 +20%，每级 +5%）；未生效或感悟成本配方返回 0。 */
export function resolveSlowCraftExtraOutputRatio(
  equippedTraitLevels: ReadonlyMap<string, number>,
  techniqueId: string | null | undefined,
  foundationCostRatio = 0,
  excludeSpecialCost = false,
): number {
  if (!isSlowCraftTraitEffective(equippedTraitLevels, techniqueId, foundationCostRatio, excludeSpecialCost)) return 0
  return 0.20 * traitGrowthScale(equippedTraitLevels.get(TRAIT_SLOW_CRAFT_ID) ?? 1)
}

/** 判断「流水线」是否压制当前制造行动整栏感悟（四制造生效）。 */
export function isCraftingInsightSuppressedByTraits(
  equippedTraitLevels: ReadonlyMap<string, number>,
  techniqueId: string | null | undefined,
): boolean {
  return Boolean(techniqueId && CRAFTING_TECHNIQUE_SET.has(techniqueId) && equippedTraitLevels.has(TRAIT_PIPELINE_ID))
}

/** 解析「温故知新」技艺经验与伴生底蕴加成比率（Lv.1 +40%，每级 +5%）。 */
export function resolveTechniqueExpBonusRatioByTraits(
  equippedTraitLevels: ReadonlyMap<string, number>,
  techniqueId: string | null | undefined,
): number {
  if (!techniqueId || !(TECHNIQUE_IDS as readonly string[]).includes(techniqueId)) return 0
  const level = equippedTraitLevels.get(TRAIT_WENGUZHIXIN_ID)
  return level !== undefined ? 0.40 * traitGrowthScale(level) : 0
}

/** 解析「万机之神的赐福」在装备强化工作台的预览参数。 */
export function resolveEnhancementBlessingPreview(equippedTraitLevels: ReadonlyMap<string, number>): {
  active: boolean
  spiritStoneMultiplier: number
  protectNoDropRate: number
  doubleUpgradeRate: number
} {
  const level = equippedTraitLevels.get(TRAIT_MACHINE_GOD_BLESSING_ID)
  if (level === undefined) {
    return { active: false, spiritStoneMultiplier: 1, protectNoDropRate: 0, doubleUpgradeRate: 0 }
  }
  return {
    active: true,
    spiritStoneMultiplier: 2,
    protectNoDropRate: 0.10,
    doubleUpgradeRate: 0.01 * traitGrowthScale(level),
  }
}

/**
 * 前端特质定义字典（结构镜像与服务端 CombatTraitRules、模拟器 TRAIT_LIST 逐位一致；
 * description 由 buildTraitDescription 按一级数值自动生成，高等级经 formatTraitDescription 重算）。
 */
export const TRAIT_DEFINITIONS: Readonly<Record<string, TraitMeta>> = Object.freeze(
  Object.fromEntries(
    Object.entries(TRAIT_DEFINITION_INPUTS).map(([id, def]) => [
      id,
      Object.freeze({ ...def, description: buildTraitDescription(def, 1) }),
    ]),
  ),
)
/**
 * 根据角色境界等级与额外容量（如鸿钧金丹）计算当前特质点数容量上限（总纲 §7.12.1 / §3.2.5）：
 * 初始底座 5 点 + 每小境界 1 点 + 每境界阶段额外 1 点 + 每大境界额外 1 点 + 额外上限。
 */
export function calculateTraitCapacity(realmLevel = 1, extraCapacity = 0): number {
  if (realmLevel < 1) return 0
  let pts = 5
  pts += realmLevel - 1

  // 凡俗期阶段晋级：武(1~6), 玄(7~12), 天(13~18)
  if (realmLevel >= 7) pts++
  if (realmLevel >= 13) pts++

  // 修真期阶段晋级：Lv 19 起，每 12 级一个大境界（初/中/后/极）
  if (realmLevel >= 19) {
    const cultLevel = realmLevel - 18
    const majorIndex = Math.floor((cultLevel - 1) / 12)
    const layerInMajor = Math.floor(((cultLevel - 1) % 12) + 1)

    // 过去已完整渡过的大境界阶段（每个大境界 4 阶段）
    pts += majorIndex * 4

    // 当前大境界阶段
    if (layerInMajor >= 1) pts++
    if (layerInMajor >= 4) pts++
    if (layerInMajor >= 7) pts++
    if (layerInMajor >= 10) pts++

    // 飞升（Lv 127）额外阶段
    if (realmLevel >= 127) pts++
  }

  // 大境界突破奖励（凡俗→练气、练气→筑基……）
  if (realmLevel >= 19) {
    const majorBreaks = Math.floor((realmLevel - 19) / 12) + 1
    pts += majorBreaks
    if (realmLevel >= 127) pts++
  }

  return pts + Math.max(0, Math.trunc(extraCapacity || 0))
}

/** 特质升至下一级所需经验点数：Lv N -> N+1 需 N 点经验 */
export function getExpForNextTraitLevel(level: number): number {
  return Math.max(1, Math.floor(level))
}

/** 特质等级属性缩放倍率：每级提升 5% 线性成长 */
export function getTraitLevelScale(level: number): number {
  return 1.0 + 0.05 * Math.max(0, Math.floor(level) - 1)
}

/**
 * 格式化特质当前等级的效果描述：韵文 + 机制数值按等级缩放重算
 * （通常正向属性每级 +5% 线性成长，负向惩罚锁定；机制特质以自己的双端规则为准）。
 */
export function formatTraitDescription(id: string, level = 1): string {
  const meta = TRAIT_DEFINITIONS[id]
  if (!meta) return ''
  if (level <= 1 && !meta.localizedDescription) return meta.description
  return buildTraitDescription(meta, level)
}


/**
 * 已装配特质展示视图：attributes.traits（装配 ID 序）× traitLevels（已解锁等级表）
 * 解析为只读展示条目；未知 ID 防御性过滤，等级缺省按 1 级。
 */
export interface EquippedTraitView {
  id: string
  level: number
  def: TraitMeta
}

export function resolveEquippedTraitViews(
  traits: readonly string[] | null | undefined,
  traitLevels: Readonly<Record<string, number>> | null | undefined,
): EquippedTraitView[] {
  if (!traits || traits.length === 0) return []
  const views: EquippedTraitView[] = []
  for (const id of traits) {
    const def = TRAIT_DEFINITIONS[id]
    if (!def) continue
    const rawLevel = traitLevels?.[id]
    views.push({ id, level: rawLevel !== undefined ? Math.max(1, Math.floor(rawLevel)) : 1, def })
  }
  return views
}
