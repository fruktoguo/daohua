/** 与总纲 §7.5、服务端初始排序一致。六维只换算固定值，不缩放百分比。 */
export const DEFAULT_EQUIPMENT_STAT_ORDER: readonly string[] = [
  'physicalAttack', 'accuracy', 'criticalChance', 'break', 'spellAttack', 'physicalArmor',
  'spellResistance', 'maxHitpoints', 'maxManapoints', 'evasion', 'criticalAvoidance', 'parry',
]

export function isEquipmentStatOrder(value: unknown): value is string[] {
  return Array.isArray(value) && value.length === DEFAULT_EQUIPMENT_STAT_ORDER.length
    && DEFAULT_EQUIPMENT_STAT_ORDER.every(key => value.includes(key))
}

export function equipmentStatWeight(key: string): number {
  switch (key) {
    case 'maxHitpoints': return 12
    case 'maxManapoints': return 7
    case 'physicalArmor': case 'spellResistance': case 'spellAttack': return 2
    default: return 1
  }
}

/** 未配置顺位的装备保留原对象；不能把某一角色的映射写回全局静态目录。 */
export function resolveEquipmentStats(
  equipment: { flatStats?: Record<string, number>; baseStatRatios?: Record<string, number>;
    rankedFlatStats?: readonly number[]; rankedBaseStatRatios?: readonly number[] },
  order: readonly string[] = DEFAULT_EQUIPMENT_STAT_ORDER,
) {
  if (!equipment.rankedFlatStats && !equipment.rankedBaseStatRatios) return equipment
  const flatStats = { ...equipment.flatStats }
  const baseStatRatios = { ...equipment.baseStatRatios }
  equipment.rankedFlatStats?.forEach((value, i) => {
    const key = order[i]
    flatStats[key] = (flatStats[key] ?? 0) + value * equipmentStatWeight(key)
  })
  equipment.rankedBaseStatRatios?.forEach((value, i) => {
    const key = order[i]
    baseStatRatios[key] = (baseStatRatios[key] ?? 0) + value
  })
  return { flatStats, baseStatRatios }
}
