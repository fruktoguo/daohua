/** 与总纲 §7.5、服务端初始排序一致。六维权重只换算固定值。 */
export const DEFAULT_EQUIPMENT_STAT_ORDER: readonly string[] = [
  'physicalAttack', 'accuracy', 'criticalChance', 'break', 'spellAttack', 'physicalArmor',
  'spellResistance', 'maxHitpoints', 'maxManapoints', 'evasion', 'criticalAvoidance', 'parry',
]

export function isEquipmentStatOrder(value: unknown): value is string[] {
  return Array.isArray(value) && value.length === DEFAULT_EQUIPMENT_STAT_ORDER.length
    && DEFAULT_EQUIPMENT_STAT_ORDER.every(key => value.includes(key))
}

function equipmentStatWeight(key: string): number {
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

export function scaledRankedStat(item: RankedStats, index: number, key: string) {
  const { flat, ratio, universal } = rankedStatAt(item, index)
  const scale = key === 'physicalArmor' || key === 'maxHitpoints' ? 2 : 1
  return { flat: flat * equipmentStatWeight(key) * scale, ratio: ratio * scale, universal }
}

export function formatRankedBonus(flat: number, ratio: number) {
  const integer = (n: number) => Math.abs(n) < 1 ? '<1' : String(Math.round(Math.abs(n)))
  const percent = ratio ? `${ratio < 0 ? '-' : ''}${integer(ratio * 100)}%` : ''
  return flat ? `${percent}${flat < 0 ? '-' : '+'}${integer(flat)}` : percent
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
    const { flat, ratio, universal } = scaledRankedStat(equipment, i, key)
    if (universal && scope === 'specialized') return
    if (flat) flatStats[key] = (flatStats[key] ?? 0) + flat
    if (ratio) baseStatRatios[key] = (baseStatRatios[key] ?? 0) + ratio
  })
  return { flatStats, baseStatRatios }
}
