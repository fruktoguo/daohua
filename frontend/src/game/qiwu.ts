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

/** 与 QiwuRules 一致，只读当前独立槽位；倍率全精度参与耗时和产量计算。 */
export function resolveQiwu(
  equipped: readonly EquipmentEntry[] | undefined,
  catalog: readonly QiwuDefinition[] | undefined,
  realmLevel: number,
) {
  const entry = equipped?.find(item => item.itemId.startsWith('equipment.qiwu-'))
  const def = entry && catalog?.find(item => item.equipmentId === entry.itemId && item.slot === 'qiwu')
  const stats = def && realmLevel >= (def.level ?? 19) ? def.flatStats : undefined
  const scale = 1.05 ** (entry?.enhancementLevel ?? 0)
  return {
    travelSpeedPoints: (stats?.travelSpeedPoints ?? 0) * scale,
    consumableCooldownReductionPoints: (stats?.consumableCooldownReductionPoints ?? 0) * scale,
    consumableEffectPoints: (stats?.consumableEffectPoints ?? 0) * scale,
    consumableSavePoints: (stats?.consumableSavePoints ?? 0) * scale,
  }
}

/** 持续效果只跟随有效装备，剩余时间不锁定倍率。 */
export function sustainedEffectScale(points: number): number {
  return 1 + points / 100
}

export function consumableCooldown(seconds: number, points: number): number {
  return seconds * (100 / (100 + points))
}
