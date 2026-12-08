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

/** 引导技能规格（总纲 §7.8.4）：ticks ≥ 2 且声明 buffId 才视为引导技能，与服务端 CombatBuffSpec.ReadChannel 同口径。 */
export function abilityChannel(ability: AbilityJson): { ticks: number; buffId: string; name: string } | null {
  const channel = ability.channel
  if (!channel || typeof channel !== 'object') return null
  const { ticks, buffId } = channel
  if (typeof buffId !== 'string' || buffId.trim() === '' || !Number.isInteger(ticks) || ticks < 2) return null
  return { ticks, buffId, name: typeof channel.name === 'string' ? channel.name : buffId }
}
