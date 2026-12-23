import type { ActionDefinition, CombatAbilityDefinition, CombatTrigger, QueueState } from './types'
import { isActionNodeAllowed } from './queueLocation'

export interface SkillContext {
  slots: readonly (string | null)[]
  traits?: readonly string[]
  conditions?: Readonly<Record<string, readonly CombatTrigger[]>>
}

function directHeal(skill: CombatAbilityDefinition) {
  return skill.effectType === 'heal' || (skill.healingRatio ?? 0) > 0 || (skill.flatHealing ?? 0) > 0
}

export function isHealingSkill(skill: CombatAbilityDefinition, traits?: readonly string[]) {
  if (directHeal(skill)) return !traits?.includes('trait.shengjizhanfang')
  return [skill.buff, ...(skill.buffs ?? [])].some(b => (b?.hpRegenPerSecond ?? 0) > 0 || (b?.hpRegen ?? 0) > 0)
}

/** 仅识别明确的攻击来源，符箓、反伤等独立输出不在主动功法序列中。 */
export function skillRisks(context: SkillContext, abilities: readonly CombatAbilityDefinition[]) {
  const { slots, traits = [], conditions } = context
  const spells = slots.map(id => id ? abilities.find(a => a.abilityId === id && a.discipline !== 'internal') : undefined)
  const attacks = spells.filter((a): a is CombatAbilityDefinition => !!a && (directHeal(a)
    ? traits.includes('trait.shengjizhanfang')
    : [a.damageRatio, a.flatDamage, a.maxHpDamageRatio, a.shieldDamageRatio].some(n => (n ?? 0) > 0)))
  const hidden = traits.includes('trait.cangfeng')
  const noAttack = hidden && attacks.length === 0
  const lastHp = hidden && traits.includes('trait.yusuzebuda') && attacks.length > 0 && attacks.every(a => {
    if (directHeal(a) && !conditions?.[a.abilityId]) return true
    const rules = conditions?.[a.abilityId] ?? a.defaultTriggers
    return rules?.length === 1 && rules[0].dependency === 'target-enemy' && rules[0].condition === 'current-hp'
      && rules[0].comparator === 'greater-than' && rules[0].value >= 1
  })
  const basic = !hidden && spells.some(a => (a?.buff?.basicAttackBonusPoints ?? 0) > 0 || a?.buffs?.some(b => (b.basicAttackBonusPoints ?? 0) > 0))
  const conversion = spells.some(a => a?.attackConversion === 'yin') && spells.some(a => a?.attackConversion === 'yang')
  const pipeline = traits.includes('trait.liushuixian') && traits.includes('trait.wenguzhixin')
  return { noAttack, lastHp, basic, conversion, pipeline, spells }
}

/** 条件按「或」分段，每个「且」组中的同一观测量必须有公共取值。 */
function range(rule: CombatTrigger, tolerance: number): [number, number, boolean, boolean] {
  const v = rule.value
  switch (rule.comparator) {
    case 'greater-than': return [v, Infinity, true, false]
    case 'greater-than-equal': return [v, Infinity, false, false]
    case 'less-than': return [-Infinity, v, false, true]
    case 'less-than-equal': return [-Infinity, v, false, false]
    case 'equal': return [v - tolerance, v + tolerance, false, false]
    case 'is-active': return [1, 1, false, false]
    default: return [0, 0, false, false]
  }
}

export function triggerConflict(rules: readonly CombatTrigger[], tolerance: number) {
  let start = 0
  for (const [i, rule] of rules.entries()) {
    if (rule.logic === 'or') start = i
    for (let j = start; j < i; j++) {
      const other = rules[j]
      if (rule.dependency !== other.dependency || rule.condition !== other.condition) continue
      if (rule.condition === 'buff-stacks' && rule.buffId !== other.buffId) continue
      if (rule.condition === 'casting-ability' && rule.abilityId !== other.abilityId) {
        if (rule.abilityId && other.abilityId && rule.comparator === 'is-active' && other.comparator === 'is-active') return [j, i]
        continue
      }
      const [lo, hi, openLo, openHi] = range(rule, tolerance)
      const [min, max, openMin, openMax] = range(other, tolerance)
      if (lo > max || hi < min || (lo === max && (openLo || openMax)) || (hi === min && (openHi || openMin))) return [j, i]
    }
  }
}

export function queueRisk(queue: QueueState, action: { priority?: boolean; repeatCount?: number; anchorNodeId?: string | null; actionId: string }, nodeId?: string | null, definition?: ActionDefinition) {
  const entries = queue.entries
  const blocker = action.priority ? undefined : entries.find(e => e.remainingRepeats < 0 && !e.participation)
  if (blocker || (action.repeatCount === -1 && (queue.loopEnabled || (action.priority && entries.length)))) {
    return { kind: queue.loopEnabled ? 'loop' : 'blocked', blocker } as const
  }
  let destination = nodeId
  if (!action.priority) for (const entry of entries) destination = entry.travelDestinationNodeId ?? destination
  if (!queue.autoTravelEnabled && action.anchorNodeId && action.anchorNodeId !== destination
    && !(destination && isActionNodeAllowed(definition, destination))) return { kind: 'remote' } as const
  if (queue.paused) return { kind: 'paused' } as const
}

/** 只提醒新形成的阻塞，不对本来就位于无限项后面的两项互换重复弹出。 */
export function movedBlocker(queue: QueueState, id: string, direction: number) {
  const from = queue.entries.findIndex(e => e.entryId === id)
  const to = from + direction
  const first = queue.entries[Math.min(from, to)]
  const last = queue.entries[Math.max(from, to)]
  if (first && last && first.remainingRepeats >= 0 && last.remainingRepeats < 0 && !last.participation) return last
}
