import { formatNumber } from '../../game/format'
import type { SimulatorEnvironmentDto } from '../../game/simulator/simulatorTypes'
import type { TFunction } from '../../i18n'

// 驻地折算会产生小数百分比，选图和结果页共用同一显示精度。
export function formatNodeBonusLines(
  env: SimulatorEnvironmentDto['nodes'][number] | null | undefined,
  t: TFunction,
  forDungeon = false,
): string[] {
  if (!env) return []
  const parts: string[] = []
  if (env.effects.combatHitpointRegen) parts.push(t('combat.simulator.nodeHpRegen', { value: formatNumber(env.effects.combatHitpointRegen) }))
  if (env.effects.combatManapointRegen) parts.push(t('combat.simulator.nodeMpRegen', { value: formatNumber(env.effects.combatManapointRegen) }))
  if (env.effects.combatDamageReductionRatio) parts.push(`${t('combat.simulator.reduction')}${formatNumber(env.effects.combatDamageReductionRatio * 100)}%`)
  if (!forDungeon && env.effects.monsterWeakenRatio) parts.push(`${t('combat.simulator.weaken')}${formatNumber(env.effects.monsterWeakenRatio * 100)}%`)
  for (const u of env.usages) {
    if (u.efficiency < 1) parts.push(t('combat.simulator.crowdedEff', { pct: Math.round(u.efficiency * 100) }))
  }
  return parts
}
