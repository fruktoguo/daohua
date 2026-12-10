import {
  TRAIT_DEFINITIONS,
  calculateAbilityLevelAndProgress,
  findMutuallyExclusiveTrait,
} from './combatConstants'
import type {
  SimulatorAbilitySlotDto,
  SimulatorAutoUseSlotDto,
  SimulatorEquipmentSlotDto,
  SimulatorProfileDto,
  SimulatorTraitProgressDto,
} from './simulator/simulatorTypes'
import type {
  AutoUseBarType,
  AutoUseSlot,
  CombatAbilityDefinition,
  CombatEquipmentDefinition,
  CombatLoadout,
  CombatTrigger,
  ItemDefinition,
  LoadoutPreset,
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

/**
 * 将玩家已保存的命名配装预设叠加应用到战斗模拟器角色快照：
 * - 保留快照原有的境界、六维经验、灵根、根基点、功法经验表与特质等级进度；
 * - 覆盖装备（含强化等级与双手/单手互斥校验）、特质（过滤互斥项）、功法/符箓槽（等级由快照功法经验推导）及战斗消耗品槽；
 * - 释放条件遵循总纲 §2.4.5：预设内显式配置的条目覆盖快照条件，标记「不修改（跟随当前）」的缺键条目保留快照当前条件；
 * - 清空跨战残留冷却与波内增益携带，确保以干净预设状态推演。
 */
export function applyLoadoutPresetToSimulatorProfile(
  profile: SimulatorProfileDto,
  preset: LoadoutPreset,
  catalogs: {
    items: readonly ItemDefinition[]
    equipment: readonly CombatEquipmentDefinition[]
    abilities: readonly CombatAbilityDefinition[]
  },
): SimulatorProfileDto {
  const config = preset.config
  const eqById = new Map(catalogs.equipment.map(eq => [eq.equipmentId, eq]))
  const itemById = new Map(catalogs.items.map(it => [it.itemId, it]))
  const abilityById = new Map(catalogs.abilities.map(ab => [ab.abilityId, ab]))

  const eqSlots = new Set<string>()
  const nextEquipment: SimulatorEquipmentSlotDto[] = []
  for (const entry of config.equipment ?? []) {
    const def = eqById.get(entry.itemId)
    if (!def?.slot) continue
    const slotId = def.slot
    if (
      eqSlots.has(slotId) ||
      (slotId === 'two-hand' && (eqSlots.has('weapon') || eqSlots.has('off-hand'))) ||
      ((slotId === 'weapon' || slotId === 'off-hand') && eqSlots.has('two-hand'))
    ) {
      continue
    }
    eqSlots.add(slotId)
    const enhancementLevel = Number.isFinite(entry.enhancementLevel)
      ? Math.max(0, Math.min(20, Math.floor(entry.enhancementLevel)))
      : 0
    nextEquipment.push({ itemId: entry.itemId, enhancementLevel })
  }

  const nextTraitIds: string[] = []
  for (const rawId of config.traitIds ?? []) {
    if (!rawId || !TRAIT_DEFINITIONS[rawId] || nextTraitIds.includes(rawId)) continue
    if (findMutuallyExclusiveTrait(nextTraitIds, rawId) !== null) continue
    nextTraitIds.push(rawId)
  }

  const unlockedById = new Map<string, SimulatorTraitProgressDto>()
  for (const tr of profile.unlockedTraits ?? []) {
    if (!tr?.id || !TRAIT_DEFINITIONS[tr.id]) continue
    unlockedById.set(tr.id, {
      id: tr.id,
      level: Math.max(1, Math.min(20, Math.floor(tr.level || 1))),
      exp: Number.isFinite(tr.exp) && tr.exp >= 0 ? tr.exp : 0,
    })
  }
  for (const tid of nextTraitIds) {
    if (!unlockedById.has(tid)) {
      unlockedById.set(tid, { id: tid, level: 1, exp: 0 })
    }
  }

  const allowAbilityTalismans = nextTraitIds.includes('trait.fufatianming')
  const slotCount = Math.min(
    16,
    Math.max(5, profile.abilitySlots?.length ?? 0, config.abilitySlots?.length ?? 0),
  )
  const slottedIds = new Set<string>()
  const abilitySlotTalismans = new Set<string>()
  const nextAbilitySlots: SimulatorAbilitySlotDto[] = []
  for (let slotIndex = 0; slotIndex < slotCount; slotIndex++) {
    const rawId = config.abilitySlots?.[slotIndex] ?? null
    if (!rawId || slottedIds.has(rawId)) {
      nextAbilitySlots.push({ abilityId: null, level: 1 })
      continue
    }
    if (rawId.startsWith('item.')) {
      const talisman = itemById.get(rawId)
      if (
        slotIndex > 0 &&
        allowAbilityTalismans &&
        talisman &&
        talisman.category === 'consumable' &&
        talisman.subCategory === 'talisman' &&
        !talisman.isContinuous &&
        !talisman.durable &&
        (talisman.usableBars ?? []).includes('combat')
      ) {
        slottedIds.add(rawId)
        abilitySlotTalismans.add(rawId)
        nextAbilitySlots.push({ abilityId: rawId, level: 1 })
      } else {
        nextAbilitySlots.push({ abilityId: null, level: 1 })
      }
      continue
    }
    const abilityDef = abilityById.get(rawId)
    const discipline = abilityDef?.discipline ?? 'spell'
    if (abilityDef && (slotIndex === 0) === (discipline === 'internal')) {
      const exp = profile.abilityExperiences?.[rawId] ?? 0
      const level = Math.max(1, Math.min(127, Math.floor(calculateAbilityLevelAndProgress(exp).level || 1)))
      slottedIds.add(rawId)
      nextAbilitySlots.push({ abilityId: rawId, level })
    } else {
      nextAbilitySlots.push({ abilityId: null, level: 1 })
    }
  }

  const seenAutoSlots = new Set<string>()
  const itemSlotCounts = new Map<string, number>()
  const seenUniqueEffects = new Set<number>()
  const nextCombatAutoUseSlots: SimulatorAutoUseSlotDto[] = []
  for (const slot of config.autoUseSlots ?? []) {
    if (!slot || slot.actionType !== 'combat' || (slot.group !== 'potion' && slot.group !== 'general')) continue
    if (!Number.isInteger(slot.slotIndex) || slot.slotIndex < 0 || slot.slotIndex >= 3) continue
    const slotKey = `${slot.group}:${slot.slotIndex}`
    if (seenAutoSlots.has(slotKey)) continue
    if (!slot.itemId || abilitySlotTalismans.has(slot.itemId)) continue
    const itemDef = itemById.get(slot.itemId)
    if (!itemDef || itemDef.category !== 'consumable' || !(itemDef.usableBars ?? []).includes('combat')) continue
    if (slot.group === 'potion' && (itemDef.subCategory !== 'pill' || itemDef.isContinuous)) continue
    const uniqueEffect = itemDef.uniqueEffectType ?? 0
    const maxSlots = uniqueEffect === 0 ? Math.max(1, itemDef.stackableSlotCount ?? 0) : 1
    const curCount = itemSlotCounts.get(slot.itemId) ?? 0
    if (curCount >= maxSlots || (uniqueEffect !== 0 && seenUniqueEffects.has(uniqueEffect))) continue
    seenAutoSlots.add(slotKey)
    itemSlotCounts.set(slot.itemId, curCount + 1)
    if (uniqueEffect !== 0) seenUniqueEffects.add(uniqueEffect)
    const quantity = Number.isFinite(slot.quantity) && slot.quantity > 0
      ? Math.max(1, Math.floor(slot.quantity))
      : 1
    nextCombatAutoUseSlots.push({
      actionType: 'combat',
      slotIndex: slot.slotIndex,
      group: slot.group,
      itemId: slot.itemId,
      quantity,
      enabled: slot.enabled === true,
      remainingDurationSeconds: 0,
      cooldownUntilUnixSeconds: 0,
    })
  }

  const nextAbilityTriggers: Record<string, unknown[]> = {}
  for (const [key, rules] of Object.entries(profile.abilityTriggers ?? {})) {
    if (abilityById.has(key) && Array.isArray(rules)) {
      nextAbilityTriggers[key] = rules.map(r => (r && typeof r === 'object' ? { ...(r as Record<string, unknown>) } : r))
    }
  }
  for (const slotId of config.abilitySlots ?? []) {
    if (!slotId || slotId.startsWith('item.') || !abilityById.has(slotId)) continue
    if (config.abilityTriggers && Object.prototype.hasOwnProperty.call(config.abilityTriggers, slotId)) {
      nextAbilityTriggers[slotId] = (config.abilityTriggers[slotId] ?? []).map(r => ({ ...r }))
    }
  }

  const nextConsumableTriggers: Record<string, unknown[]> = {}
  for (const [key, rules] of Object.entries(profile.consumableTriggers ?? {})) {
    const def = itemById.get(key)
    if (def && def.category === 'consumable' && !def.durable && Array.isArray(rules) && Object.keys(nextConsumableTriggers).length < 64) {
      nextConsumableTriggers[key] = rules.map(r => (r && typeof r === 'object' ? { ...(r as Record<string, unknown>) } : r))
    }
  }
  const managedConsumableIds = new Set<string>([
    ...(config.abilitySlots ?? []).filter((id): id is string => Boolean(id && id.startsWith('item.'))),
    ...(config.autoUseSlots ?? []).filter(s => s.actionType === 'combat' && Boolean(s.itemId)).map(s => s.itemId),
  ])
  for (const cid of managedConsumableIds) {
    const def = itemById.get(cid)
    if (!def || def.category !== 'consumable' || def.durable) continue
    if (config.consumableTriggers && Object.prototype.hasOwnProperty.call(config.consumableTriggers, cid)) {
      if (Object.prototype.hasOwnProperty.call(nextConsumableTriggers, cid) || Object.keys(nextConsumableTriggers).length < 64) {
        nextConsumableTriggers[cid] = (config.consumableTriggers[cid] ?? []).map(r => ({ ...r }))
      }
    }
  }

  return {
    ...profile,
    traitIds: nextTraitIds,
    unlockedTraits: [...unlockedById.values()],
    equipment: nextEquipment,
    abilitySlots: nextAbilitySlots,
    combatAutoUseSlots: nextCombatAutoUseSlots,
    abilityTriggers: nextAbilityTriggers,
    consumableTriggers: nextConsumableTriggers,
    combatBuffCarry: [],
    combatSkills: {
      cooldowns: [],
      castingAbilityId: null,
      castRemainingSeconds: 0,
      castCount: 0,
    },
  }
}
