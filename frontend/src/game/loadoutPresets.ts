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

const BOOL_COMPARATORS = new Set(['is-active', 'is-inactive', 'is-inactive-hold-basic'])

function normalizeTriggerDependency(dependency: CombatTrigger['dependency']): string {
  if (dependency === 'target') return 'target-enemy'
  if (dependency === 'ally') return 'allies'
  if (dependency === 'enemy') return 'enemies'
  return dependency
}

/** 比较两组触发条件在语义上是否完全一致（规范化依赖别名与布尔比较器阈值）。 */
export function areTriggerListsEqual(
  a: readonly CombatTrigger[] | undefined | null,
  b: readonly CombatTrigger[] | undefined | null,
): boolean {
  const left = a ?? []
  const right = b ?? []
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    const l = left[i]
    const r = right[i]
    if (normalizeTriggerDependency(l.dependency) !== normalizeTriggerDependency(r.dependency)) return false
    if (l.condition !== r.condition) return false
    if (l.comparator !== r.comparator) return false
    if (!BOOL_COMPARATORS.has(l.comparator)) {
      const lv = Number.isFinite(l.value) ? l.value : 0
      const rv = Number.isFinite(r.value) ? r.value : 0
      if (lv !== rv) return false
    }
    if ((l.buffId ?? null) !== (r.buffId ?? null)) return false
    if ((l.abilityId ?? null) !== (r.abilityId ?? null)) return false
  }
  return true
}

/** 只保存当前预设引用的条件；缺键表示「不修改（跟随当前）」，空数组表示显式无条件。 */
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

  // 导入当前装配时条件一律保持「不修改（跟随当前）」，避免把玩家当前条件写死进配装。
  return configForSave({
    equipment,
    abilitySlots,
    traitIds,
    autoUseSlots,
    abilityTriggers: {},
    consumableTriggers: {},
  })
}

function canonicalTriggerEntries(map: Record<string, CombatTrigger[]> | undefined): [string, CombatTrigger[]][] {
  return Object.entries(map ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, rules]) => [
      id,
      rules.map(rule => ({
        dependency: normalizeTriggerDependency(rule.dependency) as CombatTrigger['dependency'],
        condition: rule.condition,
        comparator: rule.comparator,
        value: BOOL_COMPARATORS.has(rule.comparator) ? 0 : (Number.isFinite(rule.value) ? rule.value : 0),
        buffId: rule.buffId ?? null,
        abilityId: rule.abilityId ?? null,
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
