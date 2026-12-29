import { equipmentPosition } from './qiwu'
import { JINDAN_REALM_LEVEL } from './jindanCalculations'
import {
  TRAIT_DEFINITIONS,
  calculateAbilityLevelAndProgress,
  calculateTraitCapacity,
  findMutuallyExclusiveTrait,
} from './combatConstants'
import { meetsEquipmentRequirement } from './equipmentRequirement'
import { collectOccupiedEquipmentCounts, parseEnhancementVariant } from './ids'
import { resolveJindanExtraTraitCapacity } from './jindanCalculations'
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
  EquippedItem,
  FabaoConfig,
  InventoryItem,
  ItemDefinition,
  LoadoutPreset,
  LoadoutPresetAutoUse,
  LoadoutPresetConfig,
  LoadoutPresetEquipment,
  QueueEntry,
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
    const ll = i > 0 && l.logic === 'or' ? 'or' : 'and'
    const rl = i > 0 && r.logic === 'or' ? 'or' : 'and'
    if (ll !== rl) return false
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
    jindanPathId: typeof config.jindanPathId === 'string' ? (config.jindanPathId.trim() || null) : null,
    equipmentStatOrder: config.equipmentStatOrder ? [...config.equipmentStatOrder] : null,
  }
}

export function fabaoConfig(value?: FabaoConfig): FabaoConfig {
  const { fabaoItemId = '', fabaoEnhancementLevel = 0, jindanThreshold = 50, fabaoThreshold = 60, fabaoEnabled = true } = value ?? {}
  return { fabaoItemId, fabaoEnhancementLevel, jindanThreshold, fabaoThreshold, fabaoEnabled }
}

export interface CaptureCurrentLoadoutInput {
  fabao?: FabaoConfig
  combat: CombatLoadout | null | undefined
  equipmentById: ReadonlyMap<string, Pick<CombatEquipmentDefinition, 'slot'>>
  autoUseSlots: Partial<Record<AutoUseBarType, readonly AutoUseSlot[]>> | null | undefined
  traitIds: readonly string[] | null | undefined
  abilitySlotCount: number
  /** 可选：当前激活金丹道途 ID（null/undefined 表示默认不覆写，跟随当前） */
  jindanPathId?: string | null
  /** 已解锁炼化时传入当前顺位；未解锁或空白配装保持跟随当前。 */
  equipmentStatOrder?: readonly string[] | null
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
    ...fabaoConfig(input.fabao),
    ...(input.fabao?.fabaoItemId && input.availableEquipmentQuantity &&
      input.availableEquipmentQuantity(input.fabao.fabaoItemId, input.fabao.fabaoEnhancementLevel) < 1
      ? { fabaoItemId: '', fabaoEnhancementLevel: 0 } : {}),
    jindanPathId: input.jindanPathId ?? null,
    equipmentStatOrder: input.equipmentStatOrder ? [...input.equipmentStatOrder] : null,
  })
}

function canonicalTriggerEntries(map: Record<string, CombatTrigger[]> | undefined): [string, CombatTrigger[]][] {
  return Object.entries(map ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, rules]) => [
      id,
      rules.map((rule, index) => ({
        dependency: normalizeTriggerDependency(rule.dependency) as CombatTrigger['dependency'],
        condition: rule.condition,
        comparator: rule.comparator,
        value: BOOL_COMPARATORS.has(rule.comparator) ? 0 : (Number.isFinite(rule.value) ? rule.value : 0),
        buffId: rule.buffId ?? null,
        abilityId: rule.abilityId ?? null,
        logic: index > 0 && rule.logic === 'or' ? 'or' as const : 'and' as const,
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
    ...fabaoConfig(clean),
    jindanPathId: clean.jindanPathId ?? null,
    equipmentStatOrder: clean.equipmentStatOrder ?? null,
  })
}

/** 判断两份配装配置在落盘语义上是否完全一致（忽略尾部空术法槽与无关触发条件）。 */
export function arePresetConfigsEqual(a: LoadoutPresetConfig, b: LoadoutPresetConfig): boolean {
  return canonicalConfig(a) === canonicalConfig(b)
}

function isWeaponEquipmentSlot(slot: string): boolean {
  return slot === 'weapon' || slot === 'off-hand' || slot === 'two-hand'
}

function calculateTraitListCost(traitIds: readonly string[]): number {
  let total = 0
  for (const id of traitIds) {
    total += TRAIT_DEFINITIONS[id]?.cost ?? 0
  }
  return total
}

function hasMutuallyExclusivePair(traitIds: readonly string[]): boolean {
  const seen: string[] = []
  for (const id of traitIds) {
    if (findMutuallyExclusiveTrait(seen, id) !== null) return true
    seen.push(id)
  }
  return false
}

/** 非战斗预览按开场预设重绑，只有原槽同物且启用才保留剩余时长。 */
export function previewSustainedSlots(
  bar: AutoUseBarType,
  current: AutoUseSlot[] | undefined,
  preset: LoadoutPreset | undefined | null,
): AutoUseSlot[] | undefined {
  if (!preset) return current
  return preset.config.autoUseSlots
    .filter(slot => slot.actionType === bar)
    .sort((a, b) => a.slotIndex - b.slotIndex)
    .map(slot => {
      const old = current?.[slot.slotIndex]
      return {
        ...slot,
        remainingDurationSeconds: slot.enabled && old?.itemId === slot.itemId ? old.remainingDurationSeconds : 0,
      }
    })
}

export interface ResolvePresetCandidateEquipmentOptions {
  preset: LoadoutPreset | LoadoutPresetConfig
  currentEquipment?: readonly EquippedItem[]
  equipmentCatalog: readonly CombatEquipmentDefinition[]
  /** 提供时校验背包持存减去强化锁定后的可用件数；模拟器离线档案不传则跳过库存检查。 */
  inventory?: readonly InventoryItem[]
  queueEntries?: readonly QueueEntry[]
  /** 引用稳定的队列强化锁定件数快照；提供时优先于 `queueEntries` 避免常规进度帧重复扫描。 */
  queueLockedCounts?: ReadonlyMap<string, number>
  realmLevel?: number
  techniqueExperiences?: Record<string, number>
  /** 已折算的整数技艺等级映射；提供时免去订阅高频 `techniqueExperiences` 原始经验表。 */
  techniqueLevels?: Readonly<Record<string, number>>
}

/**
 * 合并预设解析后的穿戴装备与队列强化锁定件数，返回完整占用计数表（对齐 `collectOccupiedEquipmentCounts` 键格式 `itemId#level`）。
 */
export function mergeWornAndQueueOccupiedCounts(
  wornEquipment?: readonly EquippedItem[],
  queueLockedCounts?: ReadonlyMap<string, number>,
): Map<string, number> {
  const counts = new Map<string, number>()
  if (queueLockedCounts) {
    for (const [key, count] of queueLockedCounts) {
      if (count > 0) counts.set(key, count)
    }
  }
  for (const eq of wornEquipment ?? []) {
    if (!eq?.itemId) continue
    const lvl = Number.isFinite(eq.enhancementLevel)
      ? Math.max(0, Math.floor(eq.enhancementLevel))
      : 0
    const key = `${eq.itemId}#${lvl}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

/**
 * 严格对齐服务端 `PlayerLoadoutPresets.Resolve` 的候选穿戴装备解析：
 * - 校验槽位合法性、库存减去强化锁后的可用件数（≥ 1），以及境界/技艺穿戴门槛（已穿戴原件豁免）；
 * - 单槽不合法时回退当前穿戴的同槽（或主副手/双手互斥武器槽）；
 * - 最终若同时出现双手与主/副手（或重复槽位），整组武器回退当前全部武器槽；
 * - 预设未包含的槽位视作卸下（不再保留当前穿戴）。
 */
export function resolvePresetCandidateEquipment(
  options: ResolvePresetCandidateEquipmentOptions,
): EquippedItem[] {
  const config = 'config' in options.preset ? options.preset.config : options.preset
  const eqById = new Map(options.equipmentCatalog.map(eq => [eq.equipmentId, eq]))
  const realmLevel = Math.max(1, Math.floor(options.realmLevel ?? 1))
  const currentWithSlots: Array<{ slot: string; itemId: string; enhancementLevel: number }> = []
  for (const item of options.currentEquipment ?? []) {
    const def = eqById.get(item.itemId)
    if (!def) continue
    const slot = equipmentPosition(def)
    const enhancementLevel = Number.isFinite(item.enhancementLevel)
      ? Math.max(0, Math.min(20, Math.floor(item.enhancementLevel)))
      : 0
    currentWithSlots.push({ slot, itemId: item.itemId, enhancementLevel })
  }

  const hasInventoryCheck = options.inventory !== undefined
  const inventoryBalances = new Map<string, number>()
  if (hasInventoryCheck) {
    for (const entry of options.inventory ?? []) {
      if (entry.amount <= 0) continue
      const lvl = parseEnhancementVariant(entry.variant)
      const key = `${entry.itemId}#${lvl}`
      inventoryBalances.set(key, (inventoryBalances.get(key) ?? 0) + entry.amount)
    }
  }
  const enhanceLocked = hasInventoryCheck
    ? (options.queueLockedCounts ?? collectOccupiedEquipmentCounts(undefined, options.queueEntries))
    : null

  const resolved: Array<{ slot: string; itemId: string; enhancementLevel: number }> = []
  const seenSlots = new Set<string>()
  for (const wanted of config.equipment ?? []) {
    const def = eqById.get(wanted.itemId)
    const category = wanted.slot || def?.slot
    const slot = def && def.slot === category ? equipmentPosition(def) : category
    if (!slot || seenSlots.has(slot)) continue
    seenSlots.add(slot)
    const wantedLevel = Number.isFinite(wanted.enhancementLevel)
      ? Math.max(0, Math.min(20, Math.floor(wanted.enhancementLevel)))
      : 0
    const alreadyWorn = currentWithSlots.some(
      item =>
        item.itemId === wanted.itemId &&
        item.enhancementLevel === wantedLevel &&
        item.slot === slot,
    )
    const key = `${wanted.itemId}#${wantedLevel}`
    const stockAvailable =
      !hasInventoryCheck ||
      (inventoryBalances.get(key) ?? 0) - (enhanceLocked?.get(key) ?? 0) >= 1
    if (
      def && def.slot === category &&
      stockAvailable &&
      (alreadyWorn ||
        meetsEquipmentRequirement(
          def,
          realmLevel,
          options.techniqueExperiences,
          options.techniqueLevels,
        ))
    ) {
      resolved.push({ slot, itemId: wanted.itemId, enhancementLevel: wantedLevel })
      continue
    }
    for (const item of currentWithSlots) {
      if (
        (item.slot === slot ||
          (slot === 'two-hand' && item.slot === 'weapon') ||
          (isWeaponEquipmentSlot(slot) && item.slot === 'two-hand')) &&
        !resolved.some(
          existing =>
            existing.itemId === item.itemId &&
            existing.enhancementLevel === item.enhancementLevel &&
            existing.slot === item.slot,
        )
      ) {
        resolved.push(item)
      }
    }
  }

  const hasTwoHand = resolved.some(e => e.slot === 'two-hand')
  const hasOneHand = resolved.some(e => e.slot === 'weapon' || e.slot === 'off-hand')
  const distinctSlotCount = new Set(resolved.map(e => e.slot)).size
  if ((hasTwoHand && hasOneHand) || distinctSlotCount !== resolved.length) {
    const nonWeapons = resolved.filter(e => !isWeaponEquipmentSlot(e.slot))
    const currentWeapons = currentWithSlots.filter(e => isWeaponEquipmentSlot(e.slot))
    resolved.length = 0
    resolved.push(...nonWeapons, ...currentWeapons)
  }

  return resolved.map(({ itemId, enhancementLevel }) => ({ itemId, enhancementLevel }))
}

/**
 * 将玩家已保存的命名配装预设叠加应用到战斗模拟器角色快照：
 * - 保留快照原有的境界、六维经验、灵根、根基点、功法经验表与特质等级进度；
 * - 覆盖装备（含穿戴门槛与冲突回退校验）、特质（仅限已觉醒特质并遵守境界特质容量上限）、功法/符箓槽及战斗消耗品槽；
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
  const itemById = new Map(catalogs.items.map(it => [it.itemId, it]))
  const abilityById = new Map(catalogs.abilities.map(ab => [ab.abilityId, ab]))

  const nextEquipment: SimulatorEquipmentSlotDto[] = resolvePresetCandidateEquipment({
    preset,
    currentEquipment: profile.equipment,
    equipmentCatalog: catalogs.equipment,
    realmLevel: profile.realmLevel ?? 1,
    techniqueExperiences: profile.techniqueExperiences,
  })

  const unlockedById = new Map<string, SimulatorTraitProgressDto>()
  for (const tr of profile.unlockedTraits ?? []) {
    if (!tr?.id || !TRAIT_DEFINITIONS[tr.id]) continue
    unlockedById.set(tr.id, {
      id: tr.id,
      level: Math.max(1, Math.min(20, Math.floor(tr.level || 1))),
      exp: Number.isFinite(tr.exp) && tr.exp >= 0 ? tr.exp : 0,
    })
  }

  const traitAllowed = (id: string | null | undefined): id is string =>
    Boolean(id && TRAIT_DEFINITIONS[id] && unlockedById.has(id))
  const configTraits = config.traitIds ?? []
  const rawTraits: string[] = []
  for (const rawId of configTraits) {
    if (!traitAllowed(rawId) || rawTraits.includes(rawId)) continue
    rawTraits.push(rawId)
  }
  let nextTraitIds: string[] = []
  for (const id of rawTraits) {
    if (findMutuallyExclusiveTrait(nextTraitIds, id) !== null) continue
    nextTraitIds.push(id)
  }
  const requestedJindanPathId =
    typeof config.jindanPathId === 'string' ? config.jindanPathId.trim() : ''
  const nextJindanActivePathId =
    requestedJindanPathId &&
    profile.jindanPathGrades &&
    (profile.jindanPathGrades[requestedJindanPathId] ?? 0) >= 1
      ? requestedJindanPathId
      : (profile.jindanActivePathId ?? null)
  const jindanExtraCap = resolveJindanExtraTraitCapacity(nextJindanActivePathId, profile.jindanPathGrades)
  const capacity = calculateTraitCapacity(Math.max(1, Math.floor(profile.realmLevel ?? 1)), jindanExtraCap)
  const allowedCurrentTraits: string[] = []
  for (const current of profile.traitIds ?? []) {
    if (traitAllowed(current) && !allowedCurrentTraits.includes(current)) {
      allowedCurrentTraits.push(current)
    }
  }
  if (calculateTraitListCost(nextTraitIds) > capacity) {
    nextTraitIds =
      calculateTraitListCost(allowedCurrentTraits) > capacity ||
      hasMutuallyExclusivePair(allowedCurrentTraits)
        ? []
        : allowedCurrentTraits
  } else if (nextTraitIds.length !== configTraits.length) {
    for (const current of allowedCurrentTraits) {
      if (
        !nextTraitIds.includes(current) &&
        findMutuallyExclusiveTrait(nextTraitIds, current) === null &&
        calculateTraitListCost([...nextTraitIds, current]) <= capacity
      ) {
        nextTraitIds.push(current)
      }
    }
  }

  const allowAbilityTalismans = nextTraitIds.includes('trait.fufatianming')
  const slotCount = Math.min(
    16,
    Math.max(5, profile.abilitySlots?.length ?? 0, config.abilitySlots?.length ?? 0),
  )
  const slottedIds = new Set<string>()
  const abilitySlotTalismans = new Set<string>()
  const tryResolveAbilityCandidate = (
    slotIndex: number,
    rawId: string,
  ): { abilityId: string; level: number; isTalisman: boolean } | null => {
    if (!rawId || slottedIds.has(rawId)) return null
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
        return { abilityId: rawId, level: 1, isTalisman: true }
      }
      return null
    }
    const abilityDef = abilityById.get(rawId)
    const discipline = abilityDef?.discipline ?? 'spell'
    if (abilityDef && (slotIndex === 0) === (discipline === 'internal')) {
      const exp = profile.abilityExperiences?.[rawId] ?? 0
      const level = Math.max(1, Math.min(127, Math.floor(calculateAbilityLevelAndProgress(exp).level || 1)))
      return { abilityId: rawId, level, isTalisman: false }
    }
    return null
  }

  const nextAbilitySlots: SimulatorAbilitySlotDto[] = Array.from(
    { length: slotCount },
    () => ({ abilityId: null, level: 1 }),
  )
  const badAbilitySlots: number[] = []
  for (let slotIndex = 0; slotIndex < slotCount; slotIndex++) {
    const rawId = config.abilitySlots?.[slotIndex] ?? null
    if (!rawId) continue
    const resolved = tryResolveAbilityCandidate(slotIndex, rawId)
    if (resolved) {
      slottedIds.add(resolved.abilityId)
      if (resolved.isTalisman) abilitySlotTalismans.add(resolved.abilityId)
      nextAbilitySlots[slotIndex] = { abilityId: resolved.abilityId, level: resolved.level }
    } else {
      badAbilitySlots.push(slotIndex)
    }
  }
  for (const slotIndex of badAbilitySlots) {
    const fallbackId = profile.abilitySlots?.[slotIndex]?.abilityId ?? null
    if (!fallbackId) continue
    const resolved = tryResolveAbilityCandidate(slotIndex, fallbackId)
    if (resolved) {
      slottedIds.add(resolved.abilityId)
      if (resolved.isTalisman) abilitySlotTalismans.add(resolved.abilityId)
      nextAbilitySlots[slotIndex] = { abilityId: resolved.abilityId, level: resolved.level }
    }
  }

  const prevDurationBySlotItem = new Map<string, number>()
  const maxCooldownByItemId = new Map<string, number>()
  const maxCooldownByUniqueEffect = new Map<number, number>()
  const prevCombatSlotsByKey = new Map<string, SimulatorAutoUseSlotDto>()
  for (const prev of profile.combatAutoUseSlots ?? []) {
    if (!prev || prev.actionType !== 'combat' || !prev.itemId) continue
    if (
      (prev.group === 'potion' || prev.group === 'general') &&
      Number.isInteger(prev.slotIndex) &&
      prev.slotIndex >= 0 &&
      prev.slotIndex < 3
    ) {
      const prevKey = `${prev.group}:${prev.slotIndex}`
      if (!prevCombatSlotsByKey.has(prevKey)) {
        prevCombatSlotsByKey.set(prevKey, prev)
      }
      if (Number.isFinite(prev.remainingDurationSeconds) && prev.remainingDurationSeconds > 0) {
        const durKey = `${prev.group}:${prev.slotIndex}:${prev.itemId}`
        prevDurationBySlotItem.set(
          durKey,
          Math.max(prevDurationBySlotItem.get(durKey) ?? 0, prev.remainingDurationSeconds),
        )
      }
    }
    if (
      (prev.group === 'potion' || prev.group === 'general' || prev.group === 'ability') &&
      Number.isFinite(prev.cooldownUntilUnixSeconds) &&
      prev.cooldownUntilUnixSeconds > 0
    ) {
      const cd = prev.cooldownUntilUnixSeconds
      maxCooldownByItemId.set(prev.itemId, Math.max(maxCooldownByItemId.get(prev.itemId) ?? 0, cd))
      const prevDef = itemById.get(prev.itemId)
      const uType = prevDef?.uniqueEffectType ?? 0
      if (uType !== 0) {
        maxCooldownByUniqueEffect.set(uType, Math.max(maxCooldownByUniqueEffect.get(uType) ?? 0, cd))
      }
    }
  }

  const resolveInheritedCooldown = (itemId: string, itemDef: ItemDefinition | undefined): number => {
    const byItem = maxCooldownByItemId.get(itemId) ?? 0
    const uType = itemDef?.uniqueEffectType ?? 0
    const byUnique = uType !== 0 ? (maxCooldownByUniqueEffect.get(uType) ?? 0) : 0
    return Math.max(byItem, byUnique)
  }

  const seenAutoSlots = new Set<string>()
  const itemSlotCounts = new Map<string, number>()
  const seenUniqueEffects = new Set<number>()
  const nextCombatAutoUseSlots: SimulatorAutoUseSlotDto[] = []
  const badAutoSlots: Array<{ group: 'potion' | 'general'; slotIndex: number }> = []
  const tryAcceptCombatAutoSlot = (
    group: 'potion' | 'general',
    slotIndex: number,
    itemId: string,
    rawQuantity: number,
    enabled: boolean,
  ): boolean => {
    if (!itemId || abilitySlotTalismans.has(itemId)) return false
    if (!Number.isFinite(rawQuantity) || !(rawQuantity > 0 && rawQuantity <= 1_000_000)) return false
    const itemDef = itemById.get(itemId)
    if (!itemDef || itemDef.category !== 'consumable' || !(itemDef.usableBars ?? []).includes('combat')) return false
    if (group === 'potion' && (itemDef.subCategory !== 'pill' || itemDef.isContinuous)) return false
    const uniqueEffect = itemDef.uniqueEffectType ?? 0
    const maxSlots = uniqueEffect === 0 ? Math.max(1, itemDef.stackableSlotCount ?? 0) : 1
    const curCount = itemSlotCounts.get(itemId) ?? 0
    if (curCount >= maxSlots || (uniqueEffect !== 0 && seenUniqueEffects.has(uniqueEffect))) return false
    itemSlotCounts.set(itemId, curCount + 1)
    if (uniqueEffect !== 0) seenUniqueEffects.add(uniqueEffect)
    const quantity = Math.max(1, Math.floor(rawQuantity))
    const isSustained = Boolean(itemDef.isContinuous && (itemDef.durationSeconds ?? 0) > 0 && !itemDef.durable)
    const remainingDurationSeconds = isSustained
      ? (prevDurationBySlotItem.get(`${group}:${slotIndex}:${itemId}`) ?? 0)
      : 0
    const cooldownUntilUnixSeconds = resolveInheritedCooldown(itemId, itemDef)
    nextCombatAutoUseSlots.push({
      actionType: 'combat',
      slotIndex,
      group,
      itemId,
      quantity,
      enabled,
      remainingDurationSeconds,
      consumableEffectPoints: remainingDurationSeconds > 0 ? prevCombatSlotsByKey.get(`${group}:${slotIndex}`)?.consumableEffectPoints ?? 0 : 0,
      cooldownUntilUnixSeconds,
    })
    return true
  }

  for (const slot of config.autoUseSlots ?? []) {
    if (!slot || slot.actionType !== 'combat' || (slot.group !== 'potion' && slot.group !== 'general')) continue
    if (!Number.isInteger(slot.slotIndex) || slot.slotIndex < 0 || slot.slotIndex >= 3) continue
    const slotKey = `${slot.group}:${slot.slotIndex}`
    if (seenAutoSlots.has(slotKey)) continue
    seenAutoSlots.add(slotKey)
    if (!slot.itemId) continue
    if (!tryAcceptCombatAutoSlot(slot.group, slot.slotIndex, slot.itemId, slot.quantity, slot.enabled === true)) {
      badAutoSlots.push({ group: slot.group, slotIndex: slot.slotIndex })
    }
  }
  for (const failed of badAutoSlots) {
    const prev = prevCombatSlotsByKey.get(`${failed.group}:${failed.slotIndex}`)
    if (!prev || !prev.itemId) continue
    tryAcceptCombatAutoSlot(failed.group, failed.slotIndex, prev.itemId, prev.quantity, prev.enabled === true)
  }
  for (let slotIndex = 1; slotIndex < nextAbilitySlots.length; slotIndex++) {
    const itemId = nextAbilitySlots[slotIndex]?.abilityId
    if (!itemId || !itemId.startsWith('item.')) continue
    const cdUntil = resolveInheritedCooldown(itemId, itemById.get(itemId))
    if (cdUntil > 0) {
      nextCombatAutoUseSlots.push({
        actionType: 'combat',
        slotIndex,
        group: 'ability',
        itemId,
        quantity: 1,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: cdUntil,
      })
    }
  }

  const effectiveSlottedAbilities = new Set<string>()
  for (let slotIndex = 1; slotIndex < nextAbilitySlots.length; slotIndex++) {
    const id = nextAbilitySlots[slotIndex]?.abilityId
    if (id && !id.startsWith('item.')) effectiveSlottedAbilities.add(id)
  }
  const presetRequestedAbilities = new Set<string>(
    (config.abilitySlots ?? []).slice(1).filter((id): id is string => Boolean(id && !id.startsWith('item.'))),
  )

  const nextAbilityTriggers: Record<string, unknown[]> = {}
  for (const [key, rules] of Object.entries(profile.abilityTriggers ?? {})) {
    if (abilityById.has(key) && Array.isArray(rules)) {
      nextAbilityTriggers[key] = rules.map(r => (r && typeof r === 'object' ? { ...(r as Record<string, unknown>) } : r))
    }
  }
  for (const slotId of presetRequestedAbilities) {
    if (!effectiveSlottedAbilities.has(slotId) || !abilityById.has(slotId)) continue
    if (config.abilityTriggers && Object.prototype.hasOwnProperty.call(config.abilityTriggers, slotId)) {
      nextAbilityTriggers[slotId] = (config.abilityTriggers[slotId] ?? []).map(r => ({ ...r }))
    }
  }

  const effectiveSlottedConsumables = new Set<string>(abilitySlotTalismans)
  for (const slot of nextCombatAutoUseSlots) {
    if ((slot.group === 'potion' || slot.group === 'general') && slot.itemId) {
      effectiveSlottedConsumables.add(slot.itemId)
    }
  }
  const presetRequestedConsumables = new Set<string>([
    ...(config.abilitySlots ?? []).slice(1).filter((id): id is string => Boolean(id && id.startsWith('item.'))),
    ...(config.autoUseSlots ?? [])
      .filter(
        s =>
          s &&
          s.actionType === 'combat' &&
          (s.group === 'potion' || s.group === 'general') &&
          Number.isInteger(s.slotIndex) &&
          s.slotIndex >= 0 &&
          s.slotIndex < 3 &&
          Boolean(s.itemId),
      )
      .map(s => s.itemId),
  ])

  const nextConsumableTriggers: Record<string, unknown[]> = {}
  for (const [key, rules] of Object.entries(profile.consumableTriggers ?? {})) {
    const def = itemById.get(key)
    if (def && def.category === 'consumable' && !def.durable && Array.isArray(rules) && Object.keys(nextConsumableTriggers).length < 64) {
      nextConsumableTriggers[key] = rules.map(r => (r && typeof r === 'object' ? { ...(r as Record<string, unknown>) } : r))
    }
  }
  for (const cid of presetRequestedConsumables) {
    if (!effectiveSlottedConsumables.has(cid)) continue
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
    fabao: fabaoConfig(config),
    jindanActivePathId: nextJindanActivePathId,
    traitIds: nextTraitIds,
    unlockedTraits: [...unlockedById.values()],
    equipment: nextEquipment,
    equipmentStatOrder: (profile.realmLevel ?? 1) >= JINDAN_REALM_LEVEL + 1 && config.equipmentStatOrder
      ? [...config.equipmentStatOrder] : profile.equipmentStatOrder,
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
