export const CASTING_ABILITY_CONDITION = 'casting-ability'
export const CASTING_REMAINING_SECONDS_CONDITION = 'casting-remaining-seconds'
export const HOLD_BASIC_COMPARATOR = 'is-inactive-hold-basic'

/** 普攻、瞬发和被动心法没有可供观察的读条。正式编辑器和离线目录沿用同一筛选。 */
export function canObserveCasting(ability: { discipline?: string; castMilliseconds?: number }): boolean {
  const ms = ability.castMilliseconds
  return ability.discipline !== 'internal' && typeof ms === 'number' && Number.isFinite(ms) && ms > 0
}
