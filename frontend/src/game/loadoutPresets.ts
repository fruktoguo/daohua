import type {
  AutoUseBarType,
  AutoUseSlot,
  CombatEquipmentDefinition,
  CombatLoadout,
  CombatTrigger,
  LoadoutPresetAutoUse,
  LoadoutPresetConfig,
  LoadoutPresetEquipment,
} from './types'

const PRESET_AUTO_USE_BARS: readonly AutoUseBarType[] = [
  'exploration',
  'alchemy',
  'forging',
  'talisman',
  'formation',
  'enhancement',
  'combat',
]

function cloneTriggerMap(
  map: Record<string, CombatTrigger[]> | undefined,
  ids: ReadonlySet<string | null>,
): Record<string, CombatTrigger[]> {
  const result: Record<string, CombatTrigger[]> = {}
  for (const [id, triggers] of Object.entries(map ?? {})) {
    if (!ids.has(id)) continue
    result[id] = triggers.map(rule => ({ ...rule }))
  }
  return result
}

/** 只保存当前预设引用的条件；留空与显式无条件仍然有别。 */
export function configForSave(config: LoadoutPresetConfig): LoadoutPresetConfig {
  const abilities = new Set(config.abilitySlots.filter(id => id && !id.startsWith('item.')))
  const items = new Set([
    ...config.autoUseSlots.map(slot => slot.itemId),
    ...config.abilitySlots.filter(id => id?.startsWith('item.')),
  ])
  return {
    ...config,
    abilityTriggers: cloneTriggerMap(config.abilityTriggers, abilities),
    consumableTriggers: cloneTriggerMap(config.consumableTriggers, items),
  }
}

export interface CaptureCurrentLoadoutInput {
  combat: CombatLoadout | null | undefined
  equipmentById: ReadonlyMap<string, Pick<CombatEquipmentDefinition, 'slot'>>
  autoUseSlots: Partial<Record<AutoUseBarType, readonly AutoUseSlot[]>> | null | undefined
  traitIds: readonly string[] | null | undefined
  abilitySlotCount: number
  /** 可选：物品库存总量与强化锁定数，用于跳过已锁定无法保存的装备。 */
  availableEquipmentQuantity?: (itemId: string, enhancementLevel: number) => number
}

/**
 * 从当前角色快照抓取一份与服务端 `PlayerLoadoutPresets.Capture` 同构的配装草稿。
 * 战斗栏前 3 槽映射为 `potion` 组（slotIndex 0..2），后 3 槽映射为 `general` 组（slotIndex 0..2）。
 */
export function captureCurrentLoadoutPresetConfig(input: CaptureCurrentLoadoutInput): LoadoutPresetConfig {
  const equipment: LoadoutPresetEquipment[] = []
  for (const worn of input.combat?.equipment ?? []) {
    const def = input.equipmentById.get(worn.itemId)
    if (!def?.slot) continue
    if (input.availableEquipmentQuantity && input.availableEquipmentQuantity(worn.itemId, worn.enhancementLevel) < 1) {
      continue
    }
    equipment.push({
      slot: def.slot,
      itemId: worn.itemId,
      enhancementLevel: worn.enhancementLevel,
    })
  }

  const rawAbilities = input.combat?.abilitySlots ?? []
  const slotLength = Math.max(input.abilitySlotCount, rawAbilities.length)
  const abilitySlots: (string | null)[] = Array.from(
    { length: slotLength },
    (_, index) => rawAbilities[index]?.abilityId ?? null,
  )

  const traitIds = [...(input.traitIds ?? [])]

  const autoUseSlots: LoadoutPresetAutoUse[] = []
  for (const bar of PRESET_AUTO_USE_BARS) {
    const slots = input.autoUseSlots?.[bar] ?? []
    for (let index = 0; index < slots.length; index++) {
      const slot = slots[index]
      if (!slot?.itemId) continue
      const isCombatGeneral = bar === 'combat' && (slot.group === 'general' || index >= 3)
      const group: 'general' | 'potion' = bar === 'combat' ? (isCombatGeneral ? 'general' : 'potion') : 'general'
      const slotIndex = bar === 'combat' ? (isCombatGeneral ? index - 3 : index) : index
      if (slotIndex < 0) continue
      autoUseSlots.push({
        actionType: bar,
        slotIndex,
        group,
        itemId: slot.itemId,
        quantity: Number.isFinite(slot.quantity) && slot.quantity > 0 ? slot.quantity : 1,
        enabled: slot.enabled === true,
      })
    }
  }

  return configForSave({
    equipment,
    abilitySlots,
    traitIds,
    autoUseSlots,
    abilityTriggers: input.combat?.abilityTriggers,
    consumableTriggers: input.combat?.consumableTriggers,
  })
}

function canonicalTriggerEntries(map: Record<string, CombatTrigger[]> | undefined): [string, CombatTrigger[]][] {
  return Object.entries(map ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, rules]) => [
      id,
      rules.map(rule => ({
        dependency: rule.dependency,
        condition: rule.condition,
        comparator: rule.comparator,
        value: rule.value,
        ...(rule.buffId !== undefined ? { buffId: rule.buffId } : {}),
      })),
    ])
}

function canonicalConfig(config: LoadoutPresetConfig): string {
  const clean = configForSave(config)
  const abilities = [...clean.abilitySlots]
  while (abilities.length > 0 && abilities[abilities.length - 1] === null) abilities.pop()
  return JSON.stringify({
    equipment: [...clean.equipment].sort((a, b) => a.slot.localeCompare(b.slot) || a.itemId.localeCompare(b.itemId) || a.enhancementLevel - b.enhancementLevel),
    abilitySlots: abilities,
    traitIds: clean.traitIds,
    autoUseSlots: [...clean.autoUseSlots].sort(
      (a, b) => a.actionType.localeCompare(b.actionType) || a.group.localeCompare(b.group) || a.slotIndex - b.slotIndex,
    ),
    abilityTriggers: canonicalTriggerEntries(clean.abilityTriggers),
    consumableTriggers: canonicalTriggerEntries(clean.consumableTriggers),
  })
}

/** 判断两份配装配置在落盘语义上是否完全一致（忽略尾部空术法槽与无关触发条件）。 */
export function arePresetConfigsEqual(a: LoadoutPresetConfig, b: LoadoutPresetConfig): boolean {
  return canonicalConfig(a) === canonicalConfig(b)
}
