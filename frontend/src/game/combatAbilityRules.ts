import { getT } from '../i18n'
import { attackConversionStacks } from './attackConversion'
import type { AbilityBuffSpec, CombatAbilityDefinition, CombatTrigger } from './types'

/** 仅覆盖未手调的生机绽放直疗条件；空自定义表仍由调用点保留。 */
export function resolveAbilityDefaultTriggers(ability: CombatAbilityDefinition | undefined, traitIds: readonly string[] | null | undefined): CombatTrigger[] {
  if (ability && traitIds?.includes('trait.shengjizhanfang')
    && (ability.effectType === 'heal' || (ability.healingRatio ?? 0) > 0 || (ability.flatHealing ?? 0) > 0)) {
    return [{ dependency: 'target-enemy', condition: 'current-hp', comparator: 'greater-than', value: 1 }]
  }
  return ability?.defaultTriggers ?? []
}

/** 按功法等级预览双极；实战详情直接读取已授予的层数。 */
export function attackConversionPresentation(direction: CombatAbilityDefinition['attackConversion'], level = 1): {
  from: 'physical' | 'spell'; to: 'physical' | 'spell'; percent: number; buff: AbilityBuffSpec & { durationSeconds: number; stacks: number }
} | null {
  if (!direction) return null
  const yin = direction === 'yin'
  const t = getT()
  const buffId = yin ? 'buff.shuangji-yin' : 'buff.shuangji-yang'
  const stacks = attackConversionStacks(yin, level)
  return {
    from: yin ? 'physical' : 'spell', to: yin ? 'spell' : 'physical', percent: stacks / 2,
    buff: { buffId, name: t(`combat.trigger.buff.${buffId}`), durationSeconds: 60, stacks },
  }
}
