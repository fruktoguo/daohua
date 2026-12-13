import { calculateTechniqueProgress } from './combatConstants'

/** 技艺工具专属槽位前缀（与服务端 TechniqueCatalog.ToolSlotPrefix 一致） */
const TOOL_SLOT_PREFIX = 'tool-'

/** 已知七大生活技艺集合（与服务端 TechniqueCatalog.All 严格对齐） */
const KNOWN_TECHNIQUES = new Set([
  'gathering',
  'mining',
  'alchemy',
  'forging',
  'talisman',
  'formation',
  'enhancement',
])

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
  const suffix = slot.slice(TOOL_SLOT_PREFIX.length)
  if (KNOWN_TECHNIQUES.has(suffix)) return suffix
  const bonusTechnique = def?.techniqueBonus?.technique
  if (bonusTechnique && KNOWN_TECHNIQUES.has(bonusTechnique)) return bonusTechnique
  return undefined
}

/** 归一化装备要求等级：缺省或非正数按 1 级处理（与服务端 CraftingRecipeRules.ResolveEquipmentRequiredLevel 同口径） */
export function resolveEquipmentRequiredLevel(def: EquipmentRequirementDef | undefined): number {
  const raw = def?.level
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 1
}

/**
 * 判定装备穿戴要求是否达标：普通装备仅看境界等级；
 * 技艺工具（tool-* 槽位）境界等级与对应技艺等级任一达到装备等级即可穿戴。
 */
export function meetsEquipmentRequirement(
  def: EquipmentRequirementDef | undefined,
  realmLevel: number,
  techniqueExperiences?: Readonly<Record<string, number>>,
  techniqueLevels?: Readonly<Record<string, number>>,
): boolean {
  const requiredLevel = resolveEquipmentRequiredLevel(def)
  if (realmLevel >= requiredLevel) return true
  const technique = resolveEquipmentTechnique(def)
  if (!technique) return false
  const techLevel =
    techniqueLevels && typeof techniqueLevels[technique] === 'number'
      ? techniqueLevels[technique]
      : calculateTechniqueProgress(techniqueExperiences?.[technique] ?? 0).level
  return techLevel >= requiredLevel
}
