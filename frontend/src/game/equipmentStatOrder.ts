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

interface RankedStats {
  rankedFlatStats?: readonly number[]
  rankedBaseStatRatios?: readonly number[]
  universalFlatStat?: number
  universalBaseStatRatio?: number
}

/** 固定或比例任一列非零即独占该顺位。返回未换权重、未强化的单件点数。 */
export function rankedStatAt(item: RankedStats, index: number) {
  const flat = item.rankedFlatStats?.[index] ?? 0
  const ratio = item.rankedBaseStatRatios?.[index] ?? 0
  return flat || ratio ? { flat, ratio, universal: false }
    : { flat: item.universalFlatStat ?? 0, ratio: item.universalBaseStatRatio ?? 0, universal: true }
}

export function formatRankedBonus(flat: number, ratio: number) {
  const signed = (n: number) => `${n > 0 ? '+' : ''}${+n.toFixed(2)}`
  return [flat && signed(flat), ratio && `${signed(ratio * 100)}%`].filter(Boolean).join('、')
}

/** 坊市按专属方向筛选，不因通用全覆盖误判为术攻。 */
export function resolveEquipmentStats(
  equipment: RankedStats & { flatStats?: Record<string, number>; baseStatRatios?: Record<string, number> },
  order: readonly string[] = DEFAULT_EQUIPMENT_STAT_ORDER,
  scope: 'all' | 'specialized' = 'all',
) {
  if (!equipment.rankedFlatStats && !equipment.rankedBaseStatRatios && !equipment.universalFlatStat && !equipment.universalBaseStatRatio) return equipment
  const flatStats = { ...equipment.flatStats }
  const baseStatRatios = { ...equipment.baseStatRatios }
  order.forEach((key, i) => {
    const { flat, ratio, universal } = rankedStatAt(equipment, i)
    if (universal && scope === 'specialized') return
    if (flat) flatStats[key] = (flatStats[key] ?? 0) + flat * equipmentStatWeight(key)
    if (ratio) baseStatRatios[key] = (baseStatRatios[key] ?? 0) + ratio
  })
  return { flatStats, baseStatRatios }
}
