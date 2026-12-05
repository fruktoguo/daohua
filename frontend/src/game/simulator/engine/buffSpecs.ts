import type { AbilityBuffJson, AbilityJson } from './types.ts'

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
