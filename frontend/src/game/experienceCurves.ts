import { roundGameNumber } from './gameNumber.ts'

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

/** 境界和技艺共用的升级段，产出基数仍读原表。 */
export function upgradeSegmentCost(value: number, index: number): number {
  return roundGameNumber(value * (1 - earlyUpgradeDiscountRatio(index + 1)))
}

/** 每级展开三点，逐点对插值结果取整后再计入累计经验。 */
export function rootPointCost(segments: readonly number[], point: number): number {
  const t = (point - 1) / 3
  const i = Math.floor(t)
  const low = segments[Math.max(0, i - 1)]
  const high = segments[Math.min(i, segments.length - 2)]
  return roundGameNumber(low + (high - low) * (t - i))
}

const MAX_ABILITY_LEVEL = 127

// 原立方曲线只用于求相邻等级的差，累计值不再取整。
const abilityCumulativeExp = [0, 0]
for (let level = 2; level <= MAX_ABILITY_LEVEL; level++) {
  const cost = roundGameNumber(100 * ((level - 1) ** 3 - (level - 2) ** 3))
  abilityCumulativeExp.push(abilityCumulativeExp[level - 1] + cost)
}

export function getAbilityCumulativeExpForLevel(level: number): number {
  return abilityCumulativeExp[Math.max(1, Math.min(MAX_ABILITY_LEVEL, Math.floor(level)))]
}

/** 取累计门槛不超过已获经验的最高等级。 */
export function abilityLevelForExp(exp: number): number {
  if (!Number.isFinite(exp) || exp <= 0) return 1
  let lo = 1
  let hi = MAX_ABILITY_LEVEL
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (abilityCumulativeExp[mid] <= exp) lo = mid
    else hi = mid - 1
  }
  return lo
}
