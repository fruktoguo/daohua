import { BuffEffectChannel, BuffIds, TraitIds, containsTrait } from './rules.ts'
import type { AbilityBuffJson, AbilityJson } from './types.ts'

export function hasDirectHealing(ability: AbilityJson): boolean {
  return ability.effectType === 'heal' ||
    (typeof ability.healingRatio === 'number' && ability.healingRatio > 0) ||
    (typeof ability.flatHealing === 'number' && ability.flatHealing > 0)
}

export function convertsDirectHealing(ability: AbilityJson, traits: readonly string[] | null | undefined): boolean {
  return containsTrait(traits, TraitIds.Shengjizhanfang) && hasDirectHealing(ability)
}

/** 对应服务端 AttackConversionRules：数值由机制固定，配表只选方向。 */
const ATTACK_CONVERSIONS = {
  yin: {
    fromPhysical: true,
    ratio: 0.30,
    gainId: BuffIds.ShuangjiYin,
    gainName: '双极·阴',
    gainChannel: BuffEffectChannel.SpellAttackPower,
    suppressionId: BuffIds.ShuangjiYinSuppression,
    suppressionName: '双极·物攻压制',
    suppressionChannel: BuffEffectChannel.AttackPowerPostRatio,
  },
  yang: {
    fromPhysical: false,
    ratio: 0.15,
    gainId: BuffIds.ShuangjiYang,
    gainName: '双极·阳',
    gainChannel: BuffEffectChannel.ConvertedAttackPower,
    suppressionId: BuffIds.ShuangjiYangSuppression,
    suppressionName: '双极·术攻压制',
    suppressionChannel: BuffEffectChannel.SpellAttackPostRatio,
  },
} as const

export function abilityAttackConversion(ability: AbilityJson) {
  const direction = ability.attackConversion
  return direction === 'yin' || direction === 'yang' ? ATTACK_CONVERSIONS[direction] : null
}

/** 结算与离线候选共用数组覆盖、单项回退的授予规格。 */
export function abilityBuffSpecs(
  ability: AbilityJson,
  singleKey: 'buff' | 'onHitBuff' | 'selfBuff' | 'channelingAttackedBuff' = 'buff',
  arrayKey: 'buffs' | 'onHitBuffs' | 'selfBuffs' | 'channelingAttackedBuffs' = 'buffs',
): AbilityBuffJson[] {
  const arr = ability[arrayKey]
  if (Array.isArray(arr)) {
    return arr.filter((b): b is AbilityBuffJson => b !== null && typeof b === 'object')
  }
  const single = ability[singleKey]
  return single && typeof single === 'object' ? [single] : []
}

export function usesSupportBranch(targetType: string | null | undefined, hasOffensivePayload: boolean): boolean {
  return targetType === 'self' || (!hasOffensivePayload && targetType !== 'targetEnemy' && targetType !== 'allEnemies')
}

/** 引导技能规格（总纲 §7.8.4）：ticks ≥ 2 且声明 buffId 才视为引导技能，与服务端 CombatBuffSpec.ReadChannel 同口径。 */
export function abilityChannel(ability: AbilityJson): { ticks: number; buffId: string; name: string } | null {
  const channel = ability.channel
  if (!channel || typeof channel !== 'object') return null
  const { ticks, buffId } = channel
  if (typeof buffId !== 'string' || buffId.trim() === '' || !Number.isInteger(ticks) || ticks < 2) return null
  return { ticks, buffId, name: typeof channel.name === 'string' ? channel.name : buffId }
}
