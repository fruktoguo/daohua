import {
  HALF_STEP_HUASHEN_REALM_LEVEL, HALF_STEP_JINDAN_REALM_LEVEL,
  HALF_STEP_YUANYING_REALM_LEVEL, OPEN_REALM_CAP,
} from './combatConstants'
import { GENJI_REALM_LEVEL } from './genjiCalculations'
import { HEAVEN_GATE_REALM_LEVEL } from './linggenCalculations'

const milestones = [
  { level: HEAVEN_GATE_REALM_LEVEL, tips: ['gate'] },
  { level: HEAVEN_GATE_REALM_LEVEL + 1, tips: ['curio'] },
  { level: GENJI_REALM_LEVEL, tips: ['genji'] },
  { level: GENJI_REALM_LEVEL + 1, tips: ['foundation'] },
  { level: HALF_STEP_JINDAN_REALM_LEVEL, tips: ['tribulation'] },
  { level: HALF_STEP_JINDAN_REALM_LEVEL + 1, tips: ['conversion', 'artifact', 'reserve'] },
  { level: HALF_STEP_YUANYING_REALM_LEVEL, tips: ['shatter'] },
  { level: HALF_STEP_YUANYING_REALM_LEVEL + 1, tips: ['soul'] },
  { level: HALF_STEP_HUASHEN_REALM_LEVEL, tips: ['demon'] },
  { level: HALF_STEP_HUASHEN_REALM_LEVEL + 1, tips: ['spirit'] },
  { level: OPEN_REALM_CAP, tips: ['cap'] },
] as const

export type RealmMilestone = typeof milestones[number]

/** 只报告已观测到的晋升；合并到同一次刷新中的关键境界依次展示。 */
export function crossedMilestones(before?: number, after?: number): RealmMilestone[] {
  if (before == null || after == null || after <= before) return []
  return milestones.filter(({ level }) => before < level && level <= after)
}

/** 普通层与关口共用一个队列，关口在同一张卡内展示专属指引。 */
export function crossedGuides(before?: number, after?: number) {
  if (before == null || after == null || after <= before) return []
  const special = crossedMilestones(before, after)
  return Array.from({ length: after - before }, (_, index) => {
    const level = before + index + 1
    return { level, tips: special.find(m => m.level === level)?.tips ?? [] }
  })
}
