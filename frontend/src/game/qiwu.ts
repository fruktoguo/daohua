interface EquipmentEntry {
  itemId: string
  enhancementLevel?: number
}

interface QiwuDefinition {
  equipmentId: string
  slot?: string
  level?: number
  flatStats?: Record<string, number>
}

/** 目录和预设都保留 qiwu 分类，只有穿戴互斥与展示区分载具。 */
export function equipmentPosition<T extends string | undefined>(def: { slot: T; flatStats?: Record<string, number> }): T | 'zaiju' {
  return def.slot === 'qiwu' && def.flatStats?.travelSpeedPoints !== undefined ? 'zaiju' : def.slot
}

/** 两个位置独立计入强化和穿戴等级。 */
export function resolveQiwu(
  equipped: readonly EquipmentEntry[] | undefined,
  catalog: readonly QiwuDefinition[] | undefined,
  realmLevel: number,
) {
  const points = { travelSpeedPoints: 0, consumableCooldownReductionPoints: 0, consumableEffectPoints: 0, consumableSavePoints: 0 }
  if (!equipped || !catalog || realmLevel < 19) return points
  let vehicle = false, ordinary = false
  for (const entry of equipped) {
    if (!entry.itemId.startsWith('equipment.qiwu-')) continue
    const def = catalog.find(item => item.equipmentId === entry.itemId)
    if (def?.slot !== 'qiwu' || realmLevel < (def.level ?? 19) || !def.flatStats) continue
    const scale = 1.05 ** (entry.enhancementLevel ?? 0)
    const stats = def.flatStats
    if (equipmentPosition({ slot: def.slot, flatStats: stats }) === 'zaiju') {
      if (vehicle) continue
      vehicle = true
      points.travelSpeedPoints = stats.travelSpeedPoints * scale
    } else {
      if (ordinary) continue
      ordinary = true
      points.consumableCooldownReductionPoints = (stats.consumableCooldownReductionPoints ?? 0) * scale
      points.consumableEffectPoints = (stats.consumableEffectPoints ?? 0) * scale
      points.consumableSavePoints = (stats.consumableSavePoints ?? 0) * scale
    }
    if (vehicle && ordinary) break
  }
  return points
}

/** 持续效果只跟随有效装备，剩余时间不锁定倍率。 */
export function sustainedEffectScale(points: number): number {
  return 1 + points / 100
}

export function consumableCooldown(seconds: number, points: number): number {
  return seconds * (100 / (100 + points))
}
