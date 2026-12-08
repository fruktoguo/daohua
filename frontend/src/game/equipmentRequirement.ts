import { calculateTechniqueProgress } from './combatConstants'

/** 技艺工具专属槽位前缀（与服务端 TechniqueCatalog.ToolSlotPrefix 一致） */
const TOOL_SLOT_PREFIX = 'tool-'

/** 装备穿戴要求判定所需的最小装备定义字段 */
interface EquipmentRequirementDef {
  slot?: string
  level?: number
  techniqueBonus?: { technique?: string } | null
}

/** 解析技艺工具所绑定的技艺标识；非工具装备返回 undefined（与服务端 ResolveEquipmentTechnique 同口径） */
export function resolveEquipmentTechnique(def: EquipmentRequirementDef | undefined): string | undefined {
  const slot = def?.slot
  if (!slot || !slot.startsWith(TOOL_SLOT_PREFIX)) return undefined
  return slot.slice(TOOL_SLOT_PREFIX.length) || def?.techniqueBonus?.technique || undefined
}

/**
 * 判定装备穿戴要求是否达标：普通装备仅看境界等级；
 * 技艺工具（tool-* 槽位）境界等级与对应技艺等级任一达到装备等级即可穿戴。
 */
export function meetsEquipmentRequirement(
  def: EquipmentRequirementDef | undefined,
  realmLevel: number,
  techniqueExperiences?: Record<string, number>,
): boolean {
  const requiredLevel = def?.level ?? 1
  if (realmLevel >= requiredLevel) return true
  const technique = resolveEquipmentTechnique(def)
  if (!technique) return false
  return calculateTechniqueProgress(techniqueExperiences?.[technique] ?? 0).level >= requiredLevel
}
