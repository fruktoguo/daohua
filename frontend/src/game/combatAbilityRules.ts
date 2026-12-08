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

/** 由双极方向投影两个同到期状态，供功法和富文本状态悬浮共同使用。 */
export function attackConversionPresentation(direction: CombatAbilityDefinition['attackConversion']): {
  from: 'physical' | 'spell'; to: 'physical' | 'spell'; percent: number; buffs: AbilityBuffSpec[]
} | null {
  if (!direction) return null
  const yin = direction === 'yin'
  const t = getT()
  const gain = yin
    ? { buffId: 'buff.shuangji-yin', name: t('combat.trigger.buff.buff.shuangji-yin'), spellAttackPower: 1 }
    : { buffId: 'buff.shuangji-yang', name: t('combat.trigger.buff.buff.shuangji-yang'), convertedAttackPower: 1 }
  const suppression = yin
    ? { buffId: 'buff.shuangji-yin-suppression', name: t('combat.trigger.buff.buff.shuangji-yin-suppression'), attackPowerPostRatio: -999.99 }
    : { buffId: 'buff.shuangji-yang-suppression', name: t('combat.trigger.buff.buff.shuangji-yang-suppression'), spellAttackPostRatio: -999.99 }
  return {
    from: yin ? 'physical' : 'spell', to: yin ? 'spell' : 'physical', percent: yin ? 30 : 15,
    buffs: [gain, suppression].map(buff => ({ ...buff, durationSeconds: 60, noLevelGrowth: true })),
  }
}
