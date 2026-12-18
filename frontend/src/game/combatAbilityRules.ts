import { getT } from '../i18n'
import type { AbilityBuffSpec, CombatAbilityDefinition, CombatTrigger } from './types'

/** 仅覆盖未手调的生机绽放直疗条件；空自定义表仍由调用点保留。 */
export function resolveAbilityDefaultTriggers(ability: CombatAbilityDefinition | undefined, traitIds: readonly string[] | null | undefined): CombatTrigger[] {
  if (ability && traitIds?.includes('trait.shengjizhanfang')
    && (ability.effectType === 'heal' || (ability.healingRatio ?? 0) > 0 || (ability.flatHealing ?? 0) > 0)) {
    return [{ dependency: 'target-enemy', condition: 'current-hp', comparator: 'greater-than', value: 1 }]
  }
  return ability?.defaultTriggers ?? []
}

/** 双极只保留方向状态，额外攻基不作为每层数值展示。 */
export function attackConversionPresentation(direction: CombatAbilityDefinition['attackConversion']): {
  from: 'physical' | 'spell'; to: 'physical' | 'spell'; percent: number; buff: AbilityBuffSpec & { durationSeconds: number }
} | null {
  if (!direction) return null
  const yin = direction === 'yin'
  const t = getT()
  const buffId = yin ? 'buff.shuangji-yin' : 'buff.shuangji-yang'
  return {
    from: yin ? 'physical' : 'spell', to: yin ? 'spell' : 'physical', percent: yin ? 30 : 15,
    buff: { buffId, name: t(`combat.trigger.buff.${buffId}`), durationSeconds: 60 },
  }
}
