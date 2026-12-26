import { EquipmentStatOrderEditor } from '../EquipmentStatOrderEditor'
import { DropdownSelect } from '../DropdownSelect'
import { DEFAULT_EQUIPMENT_STAT_ORDER } from '../../game/equipmentStatOrder'
import { calculateGenjiCap } from '../../game/genjiCalculations'
import { FabaoEditor } from '../FabaoPanel'
import { fabaoConfig } from '../../game/loadoutPresets'
import { memo, useCallback, useMemo, useState } from 'react'
import { useT } from '../../i18n'
import { useGameStore } from '../../game/gameStore'
import { resolvePlayerActorId } from '../../game/avatarStore'
import { resolveAbilityDefaultTriggers } from '../../game/combatAbilityRules'
import {
  MAX_REALM_LEVEL,
  ROOT_LEVEL_CAP,
  TRAIT_DEFINITIONS,
  calculateAbilityLevelAndProgress,
  calculateRealmInfo,
  calculateTraitCapacity,
  getAbilityCumulativeExpForLevel,
  getRootCumulativeExpForLevel,
  getRootPointsForExp,
} from '../../game/combatConstants'
import { describeAbility, describeCombatTriggerList, formatAbilityCornerCost, formatNumber } from '../../game/format'
import { JINDAN_PATH_METAS, JINDAN_MAX_GRADE, JINDAN_REALM_LEVEL, formatJindanTitle, getJindanPathName, resolveJindanExtraTraitCapacity } from '../../game/jindanCalculations'
import { localeParens, resolveAssetName, resolveLocalizedEntityName } from '../../game/entityNames'
import { resolveCatalogItemMetadata, resolveItemCategoryLabel } from '../../game/ids'
import { resolveItemIconUrl } from '../../game/itemIcons'
import type {
  SimulatorAbilitySlotDto, SimulatorAutoUseSlotDto, SimulatorLinggenDto, SimulatorProfileDto,
} from '../../game/simulator/simulatorTypes'
import type { SimulatorProfileSubTab } from '../../game/simulator/simulatorStore'
import { ItemGridPicker, ItemUseSlot, type ItemPickerEntry } from '../ItemGridPicker'
import { AbilityGridPicker } from '../AbilityGridPicker'
import { hintDuplicate } from '../LoadoutHints'
import { CharacterAvatar } from '../CharacterAvatar'
import { ConditionedTile } from '../ConditionedTile'
import { resolveAbilityAsideCards } from '../EffectTooltip'
import { ItemIcon, ItemTile, ItemTooltipTarget } from '../ItemDisplay'
import { CombatTriggerEditor } from '../CombatTriggerEditor'
import { CombatAttributePanel } from '../CombatAttributePanel'
import { RealmBadge } from '../RealmBadge'
import { TraitBarItem } from '../TraitBarItem'
import { TraitConfigButton } from '../TraitConfigButton'
import { FloatingInfoCard, FloatingPopover } from '../FloatingPopover'
import { StatGlyph } from '../StatGlyph'
import type { CombatAttributes, CombatTrigger, EquipmentSlot } from '../../game/types'

interface Props {
  member: SimulatorProfileDto
  index: number
  disabled: boolean
  allMembers: readonly SimulatorProfileDto[]
  subTab?: SimulatorProfileSubTab
  onSubTabChange?: (next: SimulatorProfileSubTab) => void
  resolvedAttributes?: CombatAttributes | null
  resolvingPreview?: boolean
  onChange: (next: SimulatorProfileDto) => void
}

type TriggerTarget = { kind: 'ability' | 'consumable'; key: string } | null
type PickerTarget =
  | { kind: 'equipment'; match: readonly EquipmentSlot[]; replaceSlot?: EquipmentSlot; currentItemId?: string | null }
  | { kind: 'consumable'; slotIndex: number; group: 'potion' | 'general'; currentItemId?: string | null }

const MAX_TRAIT_LEVEL = 20
const ABILITY_SLOT_COUNT = 5
const MAX_ENHANCEMENT = 20
const DEFAULT_LINGGEN: SimulatorLinggenDto = { metal: 20, wood: 20, water: 20, fire: 20, earth: 20 }
const LINGGEN_KEYS: readonly (keyof SimulatorLinggenDto)[] = ['metal', 'wood', 'water', 'fire', 'earth']

const CORE_FIELDS = ['staminaExp', 'meridiansExp', 'attackExp', 'boneExp', 'agilityExp', 'consciousnessExp'] as const
const CORE_LABELS: Record<(typeof CORE_FIELDS)[number], string> = {
  staminaExp: 'combat.simulator.core.stamina',
  meridiansExp: 'combat.simulator.core.meridians',
  attackExp: 'combat.simulator.core.attack',
  boneExp: 'combat.simulator.core.bone',
  agilityExp: 'combat.simulator.core.agility',
  consciousnessExp: 'combat.simulator.core.consciousness',
}
const CORE_GLYPHS: Record<(typeof CORE_FIELDS)[number], string> = {
  staminaExp: 'stamina',
  meridiansExp: 'meridians',
  attackExp: 'attack',
  boneExp: 'bone',
  agilityExp: 'agility',
  consciousnessExp: 'consciousness',
}

const EQUIPMENT_SLOTS: readonly { slot: EquipmentSlot; labelKey: string; match: readonly EquipmentSlot[] }[] = [
  { slot: 'weapon', labelKey: 'app.equipmentPanel.slotWeapon', match: ['weapon', 'two-hand'] },
  { slot: 'off-hand', labelKey: 'app.equipmentPanel.slotOffHand', match: ['off-hand'] },
  { slot: 'head', labelKey: 'app.equipmentPanel.slotHead', match: ['head'] },
  { slot: 'armor', labelKey: 'app.equipmentPanel.slotArmor', match: ['armor'] },
  { slot: 'legs', labelKey: 'app.equipmentPanel.slotLegs', match: ['legs'] },
  { slot: 'qiwu', labelKey: 'app.equipmentPanel.slotQiwu', match: ['qiwu'] },
  { slot: 'trinket', labelKey: 'app.equipmentPanel.slotTrinket', match: ['ring', 'neck', 'trinket', 'talisman'] },
]

const LEFT_EQUIP_SLOTS: readonly EquipmentSlot[] = ['weapon', 'head', 'legs']
const RIGHT_EQUIP_SLOTS: readonly EquipmentSlot[] = ['off-hand', 'armor', 'trinket', 'qiwu']

export const SimulatorProfileEditor = memo(function SimulatorProfileEditor({
  member,
  index,
  disabled,
  allMembers,
  subTab: controlledSubTab,
  onSubTabChange,
  resolvedAttributes,
  resolvingPreview = false,
  onChange,
}: Props) {
  const t = useT()
  const items = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)
  const abilities = useGameStore(state => state.abilities)
  const triggerBuffs = useGameStore(state => state.triggerBuffs)

  const [internalSubTab, setInternalSubTab] = useState<SimulatorProfileSubTab>('profile')
  const subTab = controlledSubTab ?? internalSubTab
  const setSubTab = useCallback((next: SimulatorProfileSubTab) => {
    setInternalSubTab(next)
    onSubTabChange?.(next)
  }, [onSubTabChange])
  const [picker, setPicker] = useState<{ anchor: HTMLElement; target: PickerTarget } | null>(null)
  const [abilityAnchor, setAbilityAnchor] = useState<{ el: HTMLElement; slot: number } | null>(null)
  const [triggerTarget, setTriggerTarget] = useState<TriggerTarget>(null)

  const itemName = useCallback((id: string) =>
    resolveAssetName(
      t,
      id,
      items.find(item => item.itemId === id)?.name ?? equipmentCatalog.find(eq => eq.equipmentId === id)?.name,
    ), [equipmentCatalog, items, t])

  const abilityName = useCallback((id: string | null) =>
    id
      ? (id.startsWith('item.')
          ? resolveAssetName(t, id, items.find(i => i.itemId === id)?.name)
          : resolveLocalizedEntityName(t, 'ability', id, abilities.find(a => a.abilityId === id)?.name))
      : t('combat.simulator.emptySlot'), [abilities, items, t])

  const genjiCap = calculateGenjiCap(member.realmLevel)
  const activePath = member.jindanActivePathId
  const patch = useCallback((partial: Partial<SimulatorProfileDto>) => onChange({ ...member, ...partial }), [member, onChange])

  const num = (value: string, fallback: number) => {
    const v = Number(value)
    return Number.isFinite(v) ? v : fallback
  }

  const integerOr = (value: string, fallback: number) => {
    const v = Number(value)
    return Number.isInteger(v) ? v : fallback
  }

  // 无限制沙盒：展示所有战斗可用消耗品（丹药即时栏排除持续丹）
  const combatEligibleConsumables: ItemPickerEntry[] = useMemo(() =>
    items
      .filter(item => item.category === 'consumable' && (item.usableBars ?? []).includes('combat'))
      .map(item => {
        const meta = resolveCatalogItemMetadata(item.itemId, { itemDefinition: item, t })
        return {
          itemId: item.itemId,
          name: meta.label,
          description: meta.description || (item.description ?? ''),
          category: item.category ?? '',
          tier: item.tier ?? 1,
          amount: 1,
          definition: item,
        }
      })
      .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name)),
  [items, t])

  const slottedTalismanIds = useMemo(() => new Set(
    (member.abilitySlots ?? [])
      .map(s => s.abilityId)
      .filter((id): id is string => Boolean(id && id.startsWith('item.'))),
  ), [member.abilitySlots])

  const consumablePickerItems = useCallback((group: 'potion' | 'general'): ItemPickerEntry[] =>
    combatEligibleConsumables.filter(entry =>
      (group !== 'potion' || (entry.definition?.subCategory === 'pill' && !entry.definition?.isContinuous))
      && !slottedTalismanIds.has(entry.itemId),
    ),
  [combatEligibleConsumables, slottedTalismanIds])

  // 沙盒不限制持有，顺位装备仅在对应境界开放
  const equipmentPickerItems = useCallback((match: readonly EquipmentSlot[]): ItemPickerEntry[] =>
    equipmentCatalog
      .filter(eq => match.includes(eq.slot) && (!(eq.rankedFlatStats || eq.rankedBaseStatRatios) || member.realmLevel >= (eq.level ?? 43)))
      .map(eq => {
        const definition = items.find(i => i.itemId === eq.equipmentId)
        const meta = resolveCatalogItemMetadata(eq.equipmentId, { itemDefinition: definition, equipmentDefinition: eq, t })
        return {
          itemId: eq.equipmentId,
          name: meta.label,
          description: meta.description || (eq.description ?? ''),
          category: eq.slot,
          tier: eq.tier ?? 1,
          amount: 1,
          equipmentDefinition: eq,
          definition,
        }
      })
      .sort((a, b) => a.tier - b.tier || a.name.localeCompare(b.name)),
  [equipmentCatalog, items, member.realmLevel, t])

  const abilityTriggers = member.abilityTriggers ?? {}
  const consumableTriggers = member.consumableTriggers ?? {}
  const triggerMode = useCallback((dict: Record<string, unknown[]>, key: string): 'default' | 'none' | 'custom' =>
    !Object.prototype.hasOwnProperty.call(dict, key) ? 'default' : (dict[key]?.length ?? 0) === 0 ? 'none' : 'custom', [])

  const resolveDefaultTriggers = useCallback((kind: 'ability' | 'consumable', key: string): CombatTrigger[] => {
    if (kind === 'ability') return resolveAbilityDefaultTriggers(abilities.find(a => a.abilityId === key), member.traitIds)
    return (items.find(i => i.itemId === key)?.triggers ?? []) as CombatTrigger[]
  }, [abilities, items, member.traitIds])

  const resolveActiveTriggers = useCallback((kind: 'ability' | 'consumable', key: string): CombatTrigger[] => {
    const dict = kind === 'ability' ? abilityTriggers : consumableTriggers
    const mode = triggerMode(dict, key)
    if (mode === 'none') return []
    if (mode === 'custom') return (dict[key] ?? []) as CombatTrigger[]
    return resolveDefaultTriggers(kind, key)
  }, [abilityTriggers, consumableTriggers, resolveDefaultTriggers, triggerMode])

  const resolveTriggerSummary = useCallback((kind: 'ability' | 'consumable', key: string): string => {
    const dict = kind === 'ability' ? abilityTriggers : consumableTriggers
    const mode = triggerMode(dict, key)
    if (mode === 'none') return t('combat.simulator.triggerNone')
    const list = resolveActiveTriggers(kind, key)
    return list.length > 0
      ? describeCombatTriggerList(list, trigger => (trigger.condition === 'casting-ability' && trigger.abilityId
          ? abilityName(trigger.abilityId)
          : triggerBuffs.find(buff => buff.buffId === trigger.buffId)?.name))
      : t('combat.simulator.triggerDefault')
  }, [abilityName, abilityTriggers, consumableTriggers, resolveActiveTriggers, t, triggerBuffs, triggerMode])

  const saveTrigger = (target: NonNullable<TriggerTarget>, triggers: CombatTrigger[] | null) => {
    const dict = target.kind === 'ability' ? { ...abilityTriggers } : { ...consumableTriggers }
    dict[target.key] = triggers ?? []
    if (target.kind === 'ability') patch({ abilityTriggers: dict })
    else patch({ consumableTriggers: dict })
    setTriggerTarget(null)
  }

  const resetTriggerDefault = (target: NonNullable<TriggerTarget>) => {
    const dict = target.kind === 'ability' ? { ...abilityTriggers } : { ...consumableTriggers }
    delete dict[target.key]
    if (target.kind === 'ability') patch({ abilityTriggers: dict })
    else patch({ consumableTriggers: dict })
    setTriggerTarget(null)
  }

  const realmInfo = useMemo(
    () => calculateRealmInfo(member.experience, member.realmLevel),
    [member.experience, member.realmLevel, t],
  )

  const unlockedMap = useMemo(() =>
    new Map((member.unlockedTraits ?? []).map(tr => [tr.id, tr])), [member.unlockedTraits])
  const traitCapacity = useMemo(
    () =>
      calculateTraitCapacity(
        member.realmLevel,
        resolveJindanExtraTraitCapacity(member.jindanActivePathId, member.jindanPathGrades),
      ),
    [member.realmLevel, member.jindanActivePathId, member.jindanPathGrades],
  )
  const traitCost = useMemo(() =>
    (member.traitIds ?? []).reduce((sum, id) => sum + (TRAIT_DEFINITIONS[id]?.cost ?? 0), 0), [member.traitIds])

  const equippedTraits = useMemo(() =>
    (member.traitIds ?? [])
      .map(id => TRAIT_DEFINITIONS[id])
      .filter((def): def is NonNullable<typeof def> => Boolean(def)),
  [member.traitIds])

  const allTraitDefs = useMemo(() =>
    Object.values(TRAIT_DEFINITIONS).sort((a, b) => b.quality - a.quality || a.cost - b.cost || a.id.localeCompare(b.id)),
  [])

  // 无限制沙盒：特质自由装卸，不受道韵容量与解锁限制；卸下「符法·天命」时自动卸除术法槽内的符箓
  function saveTraits(traitIds: string[]) {
    const partial: Partial<SimulatorProfileDto> = { traitIds }
    if (member.traitIds?.includes('trait.fufatianming') && !traitIds.includes('trait.fufatianming')) {
      if (member.abilitySlots) {
        partial.abilitySlots = member.abilitySlots.map((s, idx) =>
          idx > 0 && s.abilityId?.startsWith('item.') ? { abilityId: null, level: 1 } : s,
        )
      }
      if (member.combatAutoUseSlots?.some(s => s.group === 'ability')) {
        partial.combatAutoUseSlots = member.combatAutoUseSlots.filter(s => s.group !== 'ability')
      }
    }
    const added = traitIds.filter(id => !unlockedMap.has(id)).map(id => ({ id, level: 1, exp: 0 }))
    if (added.length) partial.unlockedTraits = [...(member.unlockedTraits ?? []), ...added]
    patch(partial)
  }

  const updateTraitLevel = useCallback((id: string, level: number) => {
    const existing = member.unlockedTraits ?? []
    const found = existing.some(tr => tr.id === id)
    const nextUnlocked = found
      ? existing.map(tr => tr.id === id ? { ...tr, level } : tr)
      : [...existing, { id, level, exp: 0 }]
    patch({ unlockedTraits: nextUnlocked })
  }, [member.unlockedTraits, patch])

  const equipment = member.equipment ?? []
  const equipmentDefOf = useCallback((itemId: string) =>
    equipmentCatalog.find(eq => eq.equipmentId === itemId), [equipmentCatalog])
  const equippedFor = useCallback((match: readonly EquipmentSlot[]) =>
    equipment.filter(entry => {
      const def = equipmentDefOf(entry.itemId)
      return def ? match.includes(def.slot) : false
    }), [equipment, equipmentDefOf])

  const equipItem = useCallback((itemId: string, replaceSlot?: EquipmentSlot) => {
    const def = equipmentDefOf(itemId)
    if (!def) return
    const slot = replaceSlot ?? def.slot
    let next = equipment.filter(entry => {
      const entryDef = equipmentDefOf(entry.itemId)
      return entryDef && entryDef.slot !== slot
    })
    if (def.slot === 'two-hand')
      next = next.filter(entry => {
        const entryDef = equipmentDefOf(entry.itemId)
        return entryDef && entryDef.slot !== 'weapon' && entryDef.slot !== 'off-hand'
      })
    if (def.slot === 'weapon' || def.slot === 'off-hand')
      next = next.filter(entry => equipmentDefOf(entry.itemId)?.slot !== 'two-hand')
    patch({ equipment: [...next, { itemId, enhancementLevel: 0 }] })
  }, [equipment, equipmentDefOf, patch])

  const abilitySlots = useMemo(() => {
    const list: SimulatorAbilitySlotDto[] = []
    for (let i = 0; i < Math.max(ABILITY_SLOT_COUNT, member.abilitySlots.length); i++)
      list.push(member.abilitySlots?.[i] ?? { abilityId: null, level: 1 })
    return list
  }, [member.abilitySlots])

  const readLoadout = () => ({ slots: abilitySlots.map(s => s.abilityId), traits: member.traitIds, conditions: abilityTriggers as Record<string, CombatTrigger[]> })

  const writeAbilitySlot = useCallback((i: number, partial: Partial<SimulatorAbilitySlotDto>) => {
    const prevSlot = abilitySlots[i]
    const nextExpMap = { ...(member.abilityExperiences ?? {}) }
    const next = abilitySlots.map(slot => ({ ...slot }))
    if (partial.abilityId !== undefined) {
      const pickedId = partial.abilityId
      if (pickedId) {
        const isTalisman = pickedId.startsWith('item.')
        const dupIdx = next.findIndex((s, j) => j !== i && s.abilityId === pickedId)
        if (dupIdx >= 0 && dupIdx > 0 && i > 0) {
          // 功法或符箓若已在另一法术槽装配，则交换位置，避免产生重复槽位校验错误
          const dupLevel = next[dupIdx].level
          next[dupIdx] = { abilityId: prevSlot.abilityId, level: prevSlot.level }
          next[i] = {
            abilityId: pickedId,
            level: isTalisman ? 1 : (partial.level ?? Math.max(1, Math.min(127, dupLevel || calculateAbilityLevelAndProgress(nextExpMap[pickedId] ?? 0).level))),
          }
        } else {
          const savedLevel = isTalisman ? 1 : calculateAbilityLevelAndProgress(nextExpMap[pickedId] ?? 0).level
          next[i] = {
            abilityId: pickedId,
            level: isTalisman ? 1 : (partial.level ?? Math.max(1, Math.min(127, savedLevel || 1))),
          }
        }
      } else {
        next[i] = { abilityId: null, level: 1 }
      }
    } else if (partial.level !== undefined && !prevSlot.abilityId?.startsWith('item.')) {
      const safeLevel = Math.max(1, Math.min(127, partial.level))
      next[i] = { ...prevSlot, level: safeLevel }
    }
    const target = next[i]
    if (target.abilityId && !target.abilityId.startsWith('item.')) {
      if (target.level <= 1) delete nextExpMap[target.abilityId]
      else nextExpMap[target.abilityId] = getAbilityCumulativeExpForLevel(target.level)
    }
    let nextCombatAutoUse = member.combatAutoUseSlots
    if (partial.abilityId !== undefined && partial.abilityId?.startsWith('item.') && nextCombatAutoUse) {
      // 主动术法槽装配符箓时，与战斗消耗品栏同物品互斥
      nextCombatAutoUse = nextCombatAutoUse.map(s =>
        s.group !== 'ability' && s.itemId === partial.abilityId ? { ...s, itemId: null, enabled: false } : s,
      )
    }
    if (nextCombatAutoUse?.some(s => s.group === 'ability' && next[s.slotIndex]?.abilityId !== s.itemId)) {
      nextCombatAutoUse = nextCombatAutoUse.filter(
        s => s.group !== 'ability' || next[s.slotIndex]?.abilityId === s.itemId,
      )
    }
    const patchPayload: Partial<SimulatorProfileDto> = { abilitySlots: next, abilityExperiences: nextExpMap }
    if (nextCombatAutoUse !== member.combatAutoUseSlots) {
      patchPayload.combatAutoUseSlots = nextCombatAutoUse
    }
    patch(patchPayload)
  }, [abilitySlots, member.abilityExperiences, member.combatAutoUseSlots, patch])

  const consumableSlots = useMemo(() => {
    const real = member.combatAutoUseSlots ?? []
    const list: SimulatorAutoUseSlotDto[] = []
    for (let i = 0; i < 6; i++) {
      const group = i < 3 ? 'potion' : 'general'
      const slotIndex = i % 3
      const found = real.find(slot => slot.slotIndex === slotIndex && slot.group === group && slot.actionType === 'combat')
      list.push(found ?? {
        actionType: 'combat', slotIndex, itemId: null, quantity: 1, enabled: false,
        remainingDurationSeconds: 0, cooldownUntilUnixSeconds: 0, group,
      })
    }
    return list
  }, [member.combatAutoUseSlots])

  const writeConsumableSlot = useCallback((i: number, partial: Partial<SimulatorAutoUseSlotDto>) => {
    const slot = consumableSlots[i]
    const merged = { ...slot, ...partial }
    const real = member.combatAutoUseSlots ?? []
    const idx = real.findIndex(x => x.slotIndex === slot.slotIndex && x.group === slot.group && x.actionType === 'combat')
    const next = [...real]
    if (idx >= 0) next[idx] = merged
    else next.push(merged)
    const patchPayload: Partial<SimulatorProfileDto> = { combatAutoUseSlots: next }
    if (merged.itemId && member.abilitySlots?.some((s, sIdx) => sIdx > 0 && s.abilityId === merged.itemId)) {
      const nextAbSlots = member.abilitySlots.map((s, sIdx) =>
        sIdx > 0 && s.abilityId === merged.itemId ? { abilityId: null, level: 1 } : s,
      )
      patchPayload.abilitySlots = nextAbSlots
      patchPayload.combatAutoUseSlots = next.filter(
        s => s.group !== 'ability' || nextAbSlots[s.slotIndex]?.abilityId === s.itemId,
      )
    }
    patch(patchPayload)
  }, [consumableSlots, member.abilitySlots, member.combatAutoUseSlots, patch])

  const respawnTargets = allMembers.filter((m, i) => i !== index && m.sourcePlayerId)
  const slottedAbilitiesCount = abilitySlots.filter(s => s.abilityId !== null).length
  const enabledConsumablesCount = consumableSlots.filter(s => s.enabled && s.itemId !== null).length

  const realmOptions = useMemo(() => {
    const list: { id: string; label: string }[] = []
    for (let lv = 1; lv <= MAX_REALM_LEVEL; lv += 1) {
      const info = calculateRealmInfo(0, lv)
      const label = lv <= 18 ? `${info.stageName}·${info.minorName}` : info.minorName
      list.push({ id: String(lv), label: `Lv.${lv} ${label}` })
    }
    return list
  }, [t])

  const hasCarryState = (member.combatBuffCarry?.length ?? 0) > 0
    || (member.buffs?.length ?? 0) > 0
    || (member.combatSkills?.cooldowns?.length ?? 0) > 0
    || Boolean(member.combatSkills?.castingAbilityId)

  return (
    <div className="wasm-sim-editor">
      <div className="sim-sub-tabs">
        <button type="button" className={`sim-sub-tab-btn ${subTab === 'profile' ? 'is-active' : ''}`}
          onClick={() => setSubTab('profile')}>
          {t('combat.simulator.subTabProfile')}
        </button>
        <button type="button" className={`sim-sub-tab-btn ${subTab === 'realm' ? 'is-active' : ''}`}
          onClick={() => setSubTab('realm')}>
          {t('combat.simulator.subTabRealm')}
        </button>
        <button type="button" className={`sim-sub-tab-btn ${subTab === 'attributes' ? 'is-active' : ''}`}
          onClick={() => setSubTab('attributes')}>
          {t('combat.simulator.subTabAttributes')}
        </button>
        <button type="button" className={`sim-sub-tab-btn ${subTab === 'equipment' ? 'is-active' : ''}`}
          onClick={() => setSubTab('equipment')}>
          {t('combat.simulator.subTabEquipment')} ({equipment.length})
        </button>
        <button type="button" className={`sim-sub-tab-btn ${subTab === 'abilities' ? 'is-active' : ''}`}
          onClick={() => setSubTab('abilities')}>
          {t('combat.simulator.subTabAbilities')} ({slottedAbilitiesCount}/{ABILITY_SLOT_COUNT})
        </button>
        <button type="button" className={`sim-sub-tab-btn ${subTab === 'consumables' ? 'is-active' : ''}`}
          onClick={() => setSubTab('consumables')}>
          {t('combat.simulator.subTabConsumables')} ({enabledConsumablesCount}/6)
        </button>
      </div>

      {/* 1. 基础信息与战斗经验、六维点数、已装配特质 */}
      {subTab === 'profile' && (
        <div className="sim-stats-grid-container">
          <div className="sim-stats-category-block">
            <h5 className="sim-stats-category-title">{t('combat.simulator.basicInfoSection')}</h5>
            <div className="sim-stats-grid">
              <label className="sim-stat-field">
                <span className="sim-stat-name">{t('combat.simulator.fieldName')}</span>
                <input className="sim-input" disabled={disabled} value={member.displayName}
                  onChange={e => patch({ displayName: e.target.value })} />
              </label>
              <label className="sim-stat-field">
                <span className="sim-stat-name">
                  <StatGlyph glyph="combat-exp" /> {t('combat.simulator.combatExpField')}
                </span>
                <input type="number" className="sim-input" min={0} step={1} disabled={disabled}
                  value={Math.round(member.combatExperience)}
                  onChange={e => patch({ combatExperience: Math.max(0, Math.round(num(e.target.value, Math.round(member.combatExperience)))) })} />
              </label>
              <label className="sim-stat-field">
                <span className="sim-stat-name">{t('combat.simulator.respawn')}</span>
                <select className="sim-select" disabled={disabled} value={member.respawnPolicy}
                  onChange={e => patch({ respawnPolicy: integerOr(e.target.value, member.respawnPolicy) })}>
                  <option value={0}>{t('social.respawn.immediate')}</option>
                  <option value={1}>{t('social.respawn.allAlliesReady')}</option>
                  <option value={2}>{t('social.respawn.targetAllyAlive')}</option>
                </select>
              </label>
              {member.respawnPolicy === 2 && (
                <label className="sim-stat-field sim-stat-field--wide">
                  <span className="sim-stat-name">{t('combat.simulator.respawnTarget')}</span>
                  <select className="sim-select" disabled={disabled} value={member.respawnTargetPlayerId ?? ''}
                    onChange={e => patch({ respawnTargetPlayerId: e.target.value === '' ? null : e.target.value })}>
                    <option value="">{t('social.respawn.targetPlaceholder')}</option>
                    {respawnTargets.map(m => m.sourcePlayerId && (
                      <option key={m.sourcePlayerId} value={m.sourcePlayerId}>{m.displayName}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {hasCarryState && (
              <details className="wasm-sim-advanced">
                <summary>{t('combat.simulator.advancedState')}</summary>
                <div className="wasm-sim-advanced-body">
                  <div className="wasm-sim-state">
                    {(member.buffs ?? []).map((b, i) => (
                      <span key={`b${i}`} className="wasm-sim-tag">
                        {b.sourceItemId && <ItemIcon itemId={b.sourceItemId} />}{resolveLocalizedEntityName(t, 'buff', b.buffId, b.name)}×{formatNumber(b.stacks, { showDecimals: false })}{' '}
                        {Math.max(0, b.expiresAtUnixSeconds - member.capturedAtUnixSeconds).toFixed(1)}s
                      </span>
                    ))}
                    {(member.combatBuffCarry ?? []).map((b, i) => (
                      <span key={`c${i}`} className="wasm-sim-tag">
                        {resolveLocalizedEntityName(t, 'buff', b.buffId, b.name)}×{formatNumber(b.stacks, { showDecimals: false })} {b.remainingSeconds.toFixed(1)}s
                      </span>
                    ))}
                    {(member.combatSkills?.cooldowns ?? []).map((c, i) => (
                      <span key={`cd${i}`} className="wasm-sim-tag">
                        <ItemIcon itemId={c.abilityId} />{abilityName(c.abilityId)} {c.remainingSeconds.toFixed(1)}s
                      </span>
                    ))}
                    {member.combatSkills?.castingAbilityId && (
                      <span className="wasm-sim-tag">
                        {t('combat.simulator.casting')}
                        <ItemIcon itemId={member.combatSkills.castingAbilityId} />
                        {abilityName(member.combatSkills.castingAbilityId)}
                      </span>
                    )}
                  </div>
                </div>
              </details>
            )}
          </div>

          <div className="sim-stats-category-block">
            <h5 className="sim-stats-category-title">{t('combat.simulator.core')}</h5>
            <div className="sim-stats-grid">
              {CORE_FIELDS.map(field => {
                const currentPoints = getRootPointsForExp(member.coreAttributes[field])
                return (
                  <label key={field} className="sim-stat-field">
                    <span className="sim-stat-name">
                      <StatGlyph glyph={CORE_GLYPHS[field]} /> {t(CORE_LABELS[field])}
                    </span>
                    <input type="number" min={0} max={ROOT_LEVEL_CAP} step={1} className="sim-input" disabled={disabled}
                      value={currentPoints}
                      onChange={e => {
                        const raw = num(e.target.value, currentPoints)
                        const nextPoints = Math.max(0, Math.min(ROOT_LEVEL_CAP, Math.round(raw)))
                        patch({
                          coreAttributes: {
                            ...member.coreAttributes,
                            [field]: getRootCumulativeExpForLevel(nextPoints),
                          },
                        })
                      }} />
                  </label>
                )
              })}
            </div>
          </div>

          {/* 模拟器不限制解锁和点数，保留互斥约束。 */}
          <div className="sim-stats-category-block">
            <div className="wasm-sim-section-head">
              <h5 className="sim-stats-category-title">
                {t('combat.simulator.equippedTraits')}{localeParens(`${traitCost}/${traitCapacity}`)}
              </h5>
              <TraitConfigButton sandbox disabled={disabled} equippedIds={member.traitIds ?? []}
                readLoadout={readLoadout}
                capacity={traitCapacity} onSave={saveTraits}
                choices={allTraitDefs.map(def => ({ def, level: unlockedMap.get(def.id)?.level ?? 1 }))} />
            </div>
            {equippedTraits.length === 0 ? (
              <div className="wasm-sim-empty">{t('combat.simulator.noEquippedTraits')}</div>
            ) : (
              <div className="wasm-sim-equipped-traits">
                {equippedTraits.map(def => {
                  const level = unlockedMap.get(def.id)?.level ?? 1
                  return (
                    <div key={def.id} className="wasm-sim-trait-row">
                      <TraitBarItem
                        def={def}
                        level={level}
                        mode="insight"
                        isEquipped
                      />
                      <div className="wasm-sim-trait-actions">
                        <label className="wasm-sim-inline-level">
                          <span>{t('combat.simulator.traitLevelLabel')}</span>
                          <input type="number" className="sim-input wasm-sim-level-input"
                            min={1} max={MAX_TRAIT_LEVEL} disabled={disabled} value={level}
                            onChange={e => {
                              const v = integerOr(e.target.value, -1)
                              if (v >= 1 && v <= MAX_TRAIT_LEVEL) updateTraitLevel(def.id, v)
                            }} />
                        </label>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'realm' && (
        <div className="sim-stats-grid-container">
          <div className="sim-stats-category-block">
            <div className="sim-stats-grid">
              <div className="sim-stat-field">
                <span className="sim-stat-name"><StatGlyph glyph="realm" /> {t('combat.simulator.realmLevel')}</span>
                <DropdownSelect label={t('combat.simulator.realmLevel')} disabled={disabled} value={String(member.realmLevel)}
                  options={realmOptions} onSelect={id => {
                    const realmLevel = Number(id)
                    patch({
                      realmLevel,
                      genjiPoints: Math.min(member.genjiPoints ?? 0, calculateGenjiCap(realmLevel)),
                      ...(realmLevel < JINDAN_REALM_LEVEL && { jindanActivePathId: null }),
                      ...(realmLevel <= JINDAN_REALM_LEVEL && {
                        fabao: { ...fabaoConfig(member.fabao), fabaoItemId: '', fabaoEnhancementLevel: 0 },
                      }),
                    })
                  }} />
              </div>
              <label className="sim-stat-field">
                <span className="sim-stat-name">{t('combat.simulator.genjiPoints')} / {genjiCap}</span>
                <input type="number" className="sim-input" min={0} max={genjiCap} step={1} disabled={disabled || !genjiCap}
                  value={member.genjiPoints ?? 0} onChange={e => patch({
                    genjiPoints: Math.min(genjiCap, Math.max(0, Math.floor(num(e.target.value, member.genjiPoints ?? 0)))),
                  })} />
              </label>
              {member.realmLevel >= JINDAN_REALM_LEVEL && (
                <div className="sim-stat-field">
                  <span className="sim-stat-name">{t('app.loadout.jindanPathLabel')}</span>
                  <DropdownSelect label={t('app.loadout.jindanPathLabel')} disabled={disabled} value={activePath ?? ''}
                    options={[{ id: '', label: t('app.loadout.emptySlot') }, ...JINDAN_PATH_METAS.map(({ id }) => ({ id, label: getJindanPathName(id) }))]}
                    onSelect={id => patch({
                      jindanActivePathId: id || null,
                      jindanPathGrades: id ? { ...member.jindanPathGrades, [id]: member.jindanPathGrades?.[id] || 1 } : member.jindanPathGrades,
                    })} />
                </div>
              )}
              {activePath && member.realmLevel >= JINDAN_REALM_LEVEL && (
                <div className="sim-stat-field">
                  <span className="sim-stat-name">{t('combat.simulator.jindanGrade')}</span>
                  <DropdownSelect label={t('combat.simulator.jindanGrade')} disabled={disabled} value={String(member.jindanPathGrades?.[activePath])}
                    options={Array.from({ length: JINDAN_MAX_GRADE }, (_, i) => ({ id: String(i + 1), label: formatJindanTitle(activePath, i + 1) }))}
                    onSelect={id => patch({ jindanPathGrades: { ...member.jindanPathGrades, [activePath]: Number(id) } })} />
                </div>
              )}
            </div>
          </div>
          <div className="sim-stats-category-block">
            <h5 className="sim-stats-category-title">{t('combat.simulator.linggenTitle')}</h5>
            <label className="sim-consumable-toggle">
              <input type="checkbox" disabled={disabled} checked={member.confirmedLinggen !== null}
                onChange={e => patch({
                  confirmedLinggen: e.target.checked ? { ...DEFAULT_LINGGEN } : null,
                  heavenGateEntered: e.target.checked,
                })} />
              <span>{t('combat.simulator.linggenEnable')}</span>
            </label>
            {member.confirmedLinggen && (
              <div className="sim-stats-grid">
                {LINGGEN_KEYS.map(elem => (
                  <label key={elem} className="sim-stat-field">
                    <span className="sim-stat-name">
                      <StatGlyph glyph={`element-${elem}`} /> {t(`combat.simulator.linggen.${elem}`)}
                    </span>
                    <input type="number" step="any" min={0} className="sim-input" disabled={disabled}
                      value={member.confirmedLinggen![elem]}
                      onChange={e => patch({
                        confirmedLinggen: {
                          ...member.confirmedLinggen!,
                          [elem]: Math.max(0, num(e.target.value, member.confirmedLinggen![elem])),
                        },
                      })} />
                  </label>
                ))}
              </div>
            )}
          </div>
          {member.realmLevel > JINDAN_REALM_LEVEL && (
            <div className="sim-stats-category-block">
              <h5 className="sim-stats-category-title">{t('combat.simulator.statOrder')}</h5>
              <EquipmentStatOrderEditor order={member.equipmentStatOrder ?? [...DEFAULT_EQUIPMENT_STAT_ORDER]}
                worn={equipment} disabled={disabled} onChange={equipmentStatOrder => patch({ equipmentStatOrder })} />
            </div>
          )}
        </div>
      )}

      {/* 1.5. 详细属性（独立页签复用 CombatAttributePanel） */}
      {subTab === 'attributes' && (
        <div className="sim-attributes-panel">
          {resolvedAttributes ? (
            <CombatAttributePanel attributes={resolvedAttributes} referenceLevel={member.realmLevel} />
          ) : (
            <div className="sim-results-empty">
              {resolvingPreview
                ? t('combat.simulator.attributesResolvingHint')
                : t('combat.simulator.attributesEmptyHint')}
            </div>
          )}
        </div>
      )}

      {/* 2. 穿戴装备（复用角色六部位舞台 + 下方强化微调/多饰品条，无背包与境界限制） */}
      {subTab === 'equipment' && (
        <div className="sim-equipment-editor-panel">
          {member.realmLevel >= 43 && (
            <FabaoEditor simulation disabled={disabled} config={fabaoConfig(member.fabao)} onChange={fabao => patch({ fabao })} />
          )}
          <div className="equipment-stage sim-equipment-stage-wrap">
            {[
              { colClass: 'equipment-slot-col--left', slots: LEFT_EQUIP_SLOTS },
              null,
              { colClass: 'equipment-slot-col--right', slots: RIGHT_EQUIP_SLOTS },
            ].map((col, colIdx) => {
              if (!col) {
                return (
                  <div key="avatar-center" className="equipment-avatar-center">
                    <div className="equipment-avatar-phantom-halo" aria-hidden="true" />
                    <div className="equipment-avatar-phantom-stage">
                      <CharacterAvatar
                        actorId={resolvePlayerActorId(member.avatar || 'avatar.default')}
                        name={member.displayName}
                        role="player"
                      />
                    </div>
                    <div className="equipment-avatar-meta">
                      <strong className="equipment-avatar-name">{member.displayName}</strong>
                      <div className="equipment-avatar-badge-wrap">
                        <RealmBadge realmInfo={realmInfo} />
                      </div>
                    </div>
                  </div>
                )
              }

              return (
                <div key={col.colClass + colIdx} className={`equipment-slot-col ${col.colClass}`}>
                  {col.slots.map(slotKey => {
                    const conf = EQUIPMENT_SLOTS.find(s => s.slot === slotKey)!
                    const entries = equippedFor(conf.match)
                    const primary = entries[0]
                    const slotName = t(conf.labelKey)
                    const isPicking = picker?.target.kind === 'equipment' && picker.target.match === conf.match

                    if (primary) {
                      const eqDef = equipmentDefOf(primary.itemId)
                      const itemDef = items.find(i => i.itemId === primary.itemId)
                      const displayMeta = resolveCatalogItemMetadata(primary.itemId, {
                        itemDefinition: itemDef,
                        equipmentDefinition: eqDef,
                        name: itemName(primary.itemId),
                        category: eqDef?.slot ?? slotKey,
                        t,
                      })
                      const displayName = primary.enhancementLevel > 0
                        ? `${itemName(primary.itemId)} +${primary.enhancementLevel}`
                        : itemName(primary.itemId)

                      return (
                        <div key={slotKey} className="sim-stage-slot-holder">
                          <ItemTooltipTarget
                            itemId={primary.itemId}
                            className="equipment-slot-anchor"
                            definition={itemDef}
                            disableActionMenu
                            equipmentDefinition={eqDef}
                            enhancementLevel={primary.enhancementLevel}
                            metadata={displayMeta}
                          >
                            <button
                              type="button"
                              className={`equipment-slot-btn is-equipped${isPicking ? ' is-picking' : ''}`}
                              disabled={disabled}
                              aria-label={`${slotName}: ${displayName}`}
                              onClick={e => {
                                const anchor = e.currentTarget
                                setPicker(prev =>
                                  prev?.target.kind === 'equipment' && prev.target.match === conf.match
                                    ? null
                                    : {
                                        anchor,
                                        target: {
                                          kind: 'equipment',
                                          match: conf.match,
                                          replaceSlot: eqDef?.slot,
                                          currentItemId: primary.itemId,
                                        },
                                      },
                                )
                              }}
                            >
                              <ItemTile
                                itemId={primary.itemId}
                                name={displayName}
                                category={resolveItemCategoryLabel(eqDef?.slot ?? slotKey, t)}
                                className="inventory-cell"
                                enhancementLevel={primary.enhancementLevel}
                                level={displayMeta.level}
                                rarity={displayMeta.rarity}
                              />
                            </button>
                          </ItemTooltipTarget>
                          {slotKey === 'trinket' && entries.length > 1 && (
                            <span className="sim-trinket-extra-badge">×{entries.length}</span>
                          )}
                        </div>
                      )
                    }

                    return (
                      <button
                        key={slotKey}
                        type="button"
                        className={`equipment-slot-btn is-empty${isPicking ? ' is-picking' : ''}`}
                        disabled={disabled}
                        aria-label={slotName}
                        onClick={e => {
                          const anchor = e.currentTarget
                          setPicker(prev =>
                            prev?.target.kind === 'equipment' && prev.target.match === conf.match
                              ? null
                              : { anchor, target: { kind: 'equipment', match: conf.match, currentItemId: null } },
                          )
                        }}
                      >
                        <span className="equipment-slot-empty-label">{slotName}</span>
                      </button>
                    )
                  })}
                </div>
              )
            })}
          </div>

          {/* 舞台下方：当前全部穿戴强化微调（含多饰品管理）与增补饰品入口 */}
          <div className="sim-equipment-enhance-panel">
            <div className="sim-equipment-enhance-head">
              <span className="sim-section-sublabel">{t('combat.simulator.equipmentEnhancementStrip')}</span>
              <button
                type="button"
                className="sim-btn sim-btn--secondary wasm-sim-trinket-add"
                disabled={disabled}
                onClick={e => {
                  const trinketConf = EQUIPMENT_SLOTS.find(s => s.slot === 'trinket')!
                  const anchor = e.currentTarget
                  setPicker({ anchor, target: { kind: 'equipment', match: trinketConf.match, currentItemId: null } })
                }}
              >
                ＋ {t('app.equipmentPanel.slotTrinket')}
              </button>
            </div>
            {equipment.length === 0 ? (
              <p className="wasm-sim-hint">{t('combat.simulator.equipmentEmptyStageHint')}</p>
            ) : (
              <div className="sim-equipment-enhance-grid">
                {equipment.map((entry, idx) => {
                  const eqDef = equipmentDefOf(entry.itemId)
                  const slotLabel = resolveItemCategoryLabel(eqDef?.slot ?? 'equipment', t)
                  return (
                    <div key={`${entry.itemId}-${eqDef?.slot ?? idx}`} className="sim-equipment-enhance-card">
                      <button
                        type="button"
                        className="sim-equipment-enhance-item-btn"
                        disabled={disabled}
                        onClick={e => {
                          const anchor = e.currentTarget
                          const matchSlot = eqDef?.slot ?? 'weapon'
                          const matchedConf = EQUIPMENT_SLOTS.find(s => s.match.includes(matchSlot))
                          setPicker({
                            anchor,
                            target: {
                              kind: 'equipment',
                              match: matchedConf?.match ?? [matchSlot],
                              replaceSlot: eqDef?.slot,
                              currentItemId: entry.itemId,
                            },
                          })
                        }}
                      >
                        <ItemIcon itemId={entry.itemId} />
                        <span className="sim-equipment-enhance-meta">
                          <strong>{itemName(entry.itemId)}</strong>
                          <small>{slotLabel}{eqDef?.tier ? ` · T${eqDef.tier}` : ''}</small>
                        </span>
                      </button>
                      <div className="sim-stepper">
                        <button
                          type="button"
                          className="sim-stepper-btn"
                          disabled={disabled || entry.enhancementLevel <= 0}
                          onClick={() => patch({
                            equipment: equipment.map(x => x === entry ? { ...x, enhancementLevel: Math.max(0, x.enhancementLevel - 1) } : x),
                          })}
                          aria-label="-"
                        >-</button>
                        <span className="sim-enhance-prefix">+</span>
                        <input
                          type="number"
                          className="sim-input sim-enhance-input"
                          min={0}
                          max={MAX_ENHANCEMENT}
                          disabled={disabled}
                          value={entry.enhancementLevel}
                          onChange={e => {
                            const v = integerOr(e.target.value, -1)
                            if (v < 0 || v > MAX_ENHANCEMENT) return
                            patch({ equipment: equipment.map(x => x === entry ? { ...x, enhancementLevel: v } : x) })
                          }}
                        />
                        <button
                          type="button"
                          className="sim-stepper-btn"
                          disabled={disabled || entry.enhancementLevel >= MAX_ENHANCEMENT}
                          onClick={() => patch({
                            equipment: equipment.map(x => x === entry ? { ...x, enhancementLevel: Math.min(MAX_ENHANCEMENT, x.enhancementLevel + 1) } : x),
                          })}
                          aria-label="+"
                        >+</button>
                      </div>
                      <button
                        type="button"
                        className="sim-equip-remove-btn"
                        disabled={disabled}
                        onClick={() => patch({ equipment: equipment.filter(x => x !== entry) })}
                      >
                        {t('combat.simulator.unequipSlot')}
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 3. 功法槽（复用战斗详情 .combat-slot-tray 五槽布局 + 下方自定义等级/条件条，无学习限制） */}
      {subTab === 'abilities' && (
        <div className="sim-skills-editor-panel">
          <p className="wasm-sim-hint">{t('combat.simulator.abilityUnlimitedHint')}</p>
          <div className="combat-slot-tray sim-combat-slot-tray">
            <section className="slot-group combat-slot-section combat-slot-section--abilities" aria-label={t('app.combatPanel.abilitiesAria')}>
              <span className="slot-group-label">{t('app.combatPanel.abilitiesGroup')}</span>
              <div className="combat-slot-grid combat-slot-grid--abilities">
                {abilitySlots.slice(0, ABILITY_SLOT_COUNT).map((slot, i) => {
                  const isInternal = i === 0
                  const isTalismanSlot = !isInternal && Boolean(slot.abilityId?.startsWith('item.'))
                  const slotTypeTag = isInternal
                    ? t('app.combatPanel.slotInternal')
                    : t('app.combatPanel.slotSpell', { n: i })

                  if (isTalismanSlot && slot.abilityId) {
                    const talismanId = slot.abilityId
                    const talismanDef = items.find(it => it.itemId === talismanId)
                    const displayMeta = resolveCatalogItemMetadata(talismanId, {
                      itemDefinition: talismanDef,
                      name: itemName(talismanId),
                      category: talismanDef?.subCategory ?? talismanDef?.category ?? 'talisman',
                      glyph: '符',
                      tone: 'gold',
                      t,
                    })
                    const talismanName = itemName(talismanId)
                    const activeTriggers = resolveActiveTriggers('consumable', talismanId)
                    const triggerCount = activeTriggers.length
                    return (
                      <div
                        className={`conditioned-tile combat-slot-card${abilityAnchor?.slot === i ? ' is-picking' : ''}`}
                        key={i}
                      >
                        <ItemTooltipTarget
                          className="combat-ability-slot-shell"
                          definition={talismanDef}
                          disableActionMenu
                          fitAnchorSide
                          itemId={talismanId}
                          metadata={displayMeta}
                          tabIndex={-1}
                        >
                          <button
                            aria-label={t('app.combatPanel.currentAbilityAria', { name: talismanName })}
                            className="combat-ability-slot is-spell-slot"
                            disabled={disabled}
                            onClick={e => {
                              const anchor = e.currentTarget
                              setAbilityAnchor(prev => prev?.slot === i ? null : { el: anchor, slot: i })
                            }}
                            type="button"
                          >
                            <span className="abilities-slot-tag-badge">{slotTypeTag}</span>
                            <ItemTile
                              category={resolveItemCategoryLabel(talismanDef?.subCategory ?? talismanDef?.category ?? 'talisman', t)}
                              className="combat-ability-cell"
                              itemId={talismanId}
                              level={displayMeta.level}
                              name={talismanName}
                              rarity={displayMeta.rarity}
                            />
                          </button>
                        </ItemTooltipTarget>
                        <button
                          aria-label={t('app.combatPanel.editTriggersAria', { name: talismanName, count: triggerCount })}
                          className={`item-slot-inline-action item-slot-inline-action--condition${triggerCount > 0 ? ' has-triggers' : ''}`}
                          onClick={e => {
                            e.stopPropagation()
                            setTriggerTarget({ kind: 'consumable', key: talismanId })
                          }}
                          title={t('app.combatPanel.editTriggersTitle')}
                          type="button"
                        >
                          {t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? triggerCount : '' })}
                        </button>
                      </div>
                    )
                  }

                  const ability = slot.abilityId ? abilities.find(a => a.abilityId === slot.abilityId) : undefined
                  const abilityIconUrl = resolveItemIconUrl(ability?.abilityId)
                  const ribbonLabel = isInternal
                    ? t('app.combatPanel.internalRibbon')
                    : t('app.combatPanel.spellRibbon')
                  const emptyBtnLabel = isInternal
                    ? t('app.combatPanel.chooseInternal')
                    : t('app.combatPanel.chooseSpell')
                  const slotAriaLabel = ability
                    ? t('app.combatPanel.currentAbilityAria', { name: resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name) })
                    : isInternal
                      ? t('app.combatPanel.chooseInternalSlotAria')
                      : t('app.combatPanel.chooseSpellSlotAria', { slot: i })
                  const activeTriggers = ability && !isInternal ? resolveActiveTriggers('ability', ability.abilityId) : []
                  const triggerCount = activeTriggers.length
                  const abilityExp = getAbilityCumulativeExpForLevel(slot.level)
                  const slotAsideCards = ability ? resolveAbilityAsideCards(ability, abilityExp) : undefined

                  const slotButton = (
                    <button
                      aria-label={slotAriaLabel}
                      className={`combat-ability-slot${isInternal ? ' is-internal-slot' : ' is-spell-slot'}${ability ? '' : ' combat-ability-slot--empty'}`}
                      disabled={disabled}
                      onClick={e => {
                        const anchor = e.currentTarget
                        setAbilityAnchor(prev => prev?.slot === i ? null : { el: anchor, slot: i })
                      }}
                      type="button"
                    >
                      <span className={`abilities-slot-tag-badge${isInternal ? ' is-internal' : ''}`}>
                        {slotTypeTag}
                      </span>
                      {ability ? (
                        <span className="item-tile combat-ability-cell" data-rarity={isInternal ? 'emperor' : 'mystic'}>
                          <span className="item-type-ribbon" aria-hidden="true"><span>{ribbonLabel}</span></span>
                          {abilityIconUrl
                            ? <img alt={resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)} className="item-tile-icon" decoding="async" draggable={false} src={abilityIconUrl} />
                            : <strong className="item-tile-name">{resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)}</strong>}
                          {(() => {
                            const cornerCost = formatAbilityCornerCost(ability, t)
                            return cornerCost !== null ? <span className="item-corner item-corner--bottom-right">{cornerCost}</span> : null
                          })()}
                          <span aria-hidden="true" className="item-tile-glow" />
                        </span>
                      ) : (
                        <span className="abilities-slot-empty-label">{emptyBtnLabel}</span>
                      )}
                    </button>
                  )

                  return (
                    <ConditionedTile
                      conditionId={ability?.abilityId}
                      as="div"
                      asideCards={slotAsideCards}
                      className={`combat-slot-card${abilityAnchor?.slot === i ? ' is-picking' : ''}`}
                      condition={ability && !isInternal ? {
                        ariaLabel: t('app.combatPanel.editTriggersAria', { name: ability.name, count: triggerCount }),
                        hasTriggers: triggerCount > 0,
                        label: t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? triggerCount : '' }),
                        onClick: () => setTriggerTarget({ kind: 'ability', key: ability.abilityId }),
                        title: t('app.combatPanel.editTriggersTitle'),
                      } : null}
                      content={ability ? describeAbility(ability, slot.level) : null}
                      extras={ability && (
                        <span className="combat-ability-level-control">
                          <span aria-hidden="true">Lv.</span>
                          <span className="combat-ability-level-value">{slot.level}</span>
                        </span>
                      )}
                      key={i}
                      triggerClassName="combat-ability-slot-shell"
                      triggerTabIndex={-1}
                    >
                      {slotButton}
                    </ConditionedTile>
                  )
                })}
              </div>
            </section>
          </div>

          {/* 功法槽下方独立条：直接自定义等级 1~127 与查看/编辑施放条件 */}
          <div className="sim-ability-levels-bar">
            {abilitySlots.slice(0, ABILITY_SLOT_COUNT).map((slot, i) => {
              const isInternal = i === 0
              const abilityId = slot.abilityId
              const isTalisman = Boolean(abilityId?.startsWith('item.'))
              const triggerKind: 'ability' | 'consumable' = isTalisman ? 'consumable' : 'ability'
              return (
                <div key={i} className={`sim-ability-level-row ${isInternal ? 'is-internal' : ''}`}>
                  <span className="sim-skill-slot-badge">
                    {isInternal ? t('combat.simulator.internalSlot') : t('combat.simulator.spellSlotLabel', { n: i })}
                  </span>
                  <button
                    type="button"
                    className="wasm-sim-slot-picker-btn sim-slot-inline-pick"
                    disabled={disabled}
                    onClick={e => setAbilityAnchor({ el: e.currentTarget, slot: i })}
                  >
                    {abilityId && <ItemIcon itemId={abilityId} />}
                    <span>{abilityName(abilityId)}</span>
                  </button>
                  {abilityId && (
                    <>
                      {!isTalisman && (
                        <div className="sim-stepper">
                          <span className="sim-skill-level-label">{t('combat.simulator.abilityLevelLabel')}</span>
                          <button
                            type="button"
                            className="sim-stepper-btn"
                            disabled={disabled || slot.level <= 1}
                            onClick={() => writeAbilitySlot(i, { level: Math.max(1, slot.level - 1) })}
                            aria-label="-"
                          >-</button>
                          <input
                            type="number"
                            min={1}
                            max={127}
                            step={1}
                            disabled={disabled}
                            className="sim-input sim-skill-level-input"
                            value={slot.level}
                            onChange={e => {
                              const v = integerOr(e.target.value, -1)
                              if (v >= 1 && v <= 127) writeAbilitySlot(i, { level: v })
                            }}
                          />
                          <button
                            type="button"
                            className="sim-stepper-btn"
                            disabled={disabled || slot.level >= 127}
                            onClick={() => writeAbilitySlot(i, { level: Math.min(127, slot.level + 1) })}
                            aria-label="+"
                          >+</button>
                        </div>
                      )}
                      {!isInternal && (
                        <button
                          type="button"
                          disabled={disabled}
                          className={`sim-condition-pill-btn${resolveActiveTriggers(triggerKind, abilityId).length > 0 ? ' has-triggers' : ''}`}
                          onClick={() => setTriggerTarget({ kind: triggerKind, key: abilityId })}
                          title={resolveTriggerSummary(triggerKind, abilityId)}
                        >
                          {resolveTriggerSummary(triggerKind, abilityId)}
                        </button>
                      )}
                      <button
                        type="button"
                        className="sim-equip-remove-btn"
                        disabled={disabled}
                        onClick={() => writeAbilitySlot(i, { abilityId: null, level: 1 })}
                        aria-label={t('combat.simulator.remove')}
                      >×</button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 4. 消耗品栏（复用战斗详情 .combat-slot-row--consumables 六槽布局 + ignoreQuantity 无数量限制） */}
      {subTab === 'consumables' && (
        <div className="sim-consumables-editor-panel">
          <p className="wasm-sim-hint">{t('combat.simulator.consumablesUnlimitedHint')}</p>
          <div className="combat-slot-tray sim-combat-slot-tray">
            <div className="combat-slot-row combat-slot-row--consumables">
              {([
                { group: 'potion' as const, offset: 0, label: t('app.combatPanel.consumablesGroup'), hint: t('app.combatPanel.consumablesGroupHint') },
                { group: 'general' as const, offset: 3, label: t('app.combatPanel.generalGroup'), hint: t('app.combatPanel.generalGroupHint') },
              ]).map(sec => (
                <section key={sec.group} aria-label={sec.label} className="slot-group combat-slot-section">
                  <FloatingPopover
                    closeDelay={80}
                    content={<FloatingInfoCard description={sec.hint} title={sec.label} />}
                    displayContents
                    gap={6}
                    interactive={false}
                    openDelay={80}
                    placement="top"
                    size="small"
                    trigger="hover"
                  >
                    <span className="slot-group-label slot-group-label--hint">{sec.label}</span>
                  </FloatingPopover>
                  <div className="auto-use-slots">
                    {consumableSlots.slice(sec.offset, sec.offset + 3).map((slot, localIdx) => {
                      const slotIndex = sec.offset + localIdx
                      const def = slot.itemId ? items.find(i => i.itemId === slot.itemId) : undefined
                      const selectedItem: ItemPickerEntry | null = def ? {
                        itemId: def.itemId,
                        name: def.name,
                        description: def.description ?? '',
                        category: resolveItemCategoryLabel(def.subCategory ?? def.category ?? 'consumable', t),
                        tier: def.tier ?? 1,
                        amount: 1,
                        definition: def,
                      } : slot.itemId ? {
                        itemId: slot.itemId,
                        name: resolveAssetName(t, slot.itemId),
                        description: '',
                        category: resolveItemCategoryLabel('consumable', t),
                        tier: 1,
                        amount: 1,
                      } : null
                      const isPicking = picker?.target.kind === 'consumable' && picker.target.slotIndex === slotIndex
                      const activeCount = selectedItem ? resolveActiveTriggers('consumable', selectedItem.itemId).length : 0
                      return (
                        <div
                          key={slotIndex}
                          data-condition-id={slot.itemId}
                          className={`auto-use-slot${isPicking ? ' is-picking' : ''}${selectedItem && !slot.enabled ? ' is-sim-disabled' : ''}`}
                        >
                          <ItemUseSlot
                            bar="combat"
                            ignoreQuantity
                            item={selectedItem}
                            conditionCount={selectedItem ? activeCount : undefined}
                            onCondition={selectedItem ? () => setTriggerTarget({ kind: 'consumable', key: selectedItem.itemId }) : undefined}
                            onClick={e => {
                              if (disabled) return
                              const anchor = e.currentTarget
                              setPicker(prev =>
                                prev?.target.kind === 'consumable' && prev.target.slotIndex === slotIndex
                                  ? null
                                  : {
                                      anchor,
                                      target: {
                                        kind: 'consumable',
                                        slotIndex,
                                        group: sec.group,
                                        currentItemId: slot.itemId,
                                      },
                                    },
                              )
                            }}
                          />
                        </div>
                      )
                    })}
                  </div>
                </section>
              ))}
            </div>
          </div>

          {/* 消耗品槽下方控制条：自定义物品、启停开关、触发条件（无数量框） */}
          <div className="sim-consumables-control-strip">
            {consumableSlots.map((slot, i) => {
              const group = i < 3 ? 'potion' : 'general'
              const isPotion = group === 'potion'
              const prefix = isPotion
                ? t('combat.simulator.consumableSlotPotionPrefix')
                : t('combat.simulator.consumableSlotGeneralPrefix')
              const slotItemId = slot.itemId
              return (
                <div key={i} className={`sim-consumable-strip-row ${isPotion ? 'is-potion' : ''}`}>
                  <span className="sim-skill-slot-badge">{prefix}{i % 3 + 1}</span>
                  <button
                    type="button"
                    disabled={disabled}
                    className="wasm-sim-slot-picker-btn sim-slot-inline-pick"
                    onClick={e => setPicker({
                      anchor: e.currentTarget,
                      target: { kind: 'consumable', slotIndex: i, group, currentItemId: slotItemId },
                    })}
                  >
                    {slotItemId
                      ? <><ItemIcon itemId={slotItemId} /><span>{itemName(slotItemId)}</span></>
                      : <span className="text-dim">{t('combat.simulator.consumableEmptyHint')}</span>}
                  </button>
                  {slotItemId && (
                    <>
                      <button
                        type="button"
                        disabled={disabled}
                        className={`sim-preset-btn wasm-sim-tiny-btn${slot.enabled ? ' is-active' : ''}`}
                        onClick={() => writeConsumableSlot(i, { enabled: !slot.enabled })}
                      >
                        {slot.enabled ? t('combat.simulator.consumableSlotEnable') : t('combat.simulator.consumableSlotDisable')}
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        className={`sim-condition-pill-btn${resolveActiveTriggers('consumable', slotItemId).length > 0 ? ' has-triggers' : ''}`}
                        onClick={() => setTriggerTarget({ kind: 'consumable', key: slotItemId })}
                        title={resolveTriggerSummary('consumable', slotItemId)}
                      >
                        {resolveTriggerSummary('consumable', slotItemId)}
                      </button>
                      {slot.remainingDurationSeconds > 0 && (
                        <span className="wasm-sim-tag">{t('combat.simulator.slotRemaining')}{slot.remainingDurationSeconds.toFixed(1)}s</span>
                      )}
                      {slot.cooldownUntilUnixSeconds > member.capturedAtUnixSeconds && (
                        <span className="wasm-sim-tag">
                          {t('combat.simulator.slotCooldown')}{(slot.cooldownUntilUnixSeconds - member.capturedAtUnixSeconds).toFixed(1)}s
                        </span>
                      )}
                      <button
                        type="button"
                        className="sim-equip-remove-btn"
                        disabled={disabled}
                        onClick={() => writeConsumableSlot(i, { itemId: null, enabled: false })}
                        aria-label={t('combat.simulator.remove')}
                      >×</button>
                    </>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {picker && (
        <ItemGridPicker
          open
          ignoreQuantity
          allowEmpty
          anchor={picker.anchor}
          title={t('combat.simulator.pickItem')}
          items={picker.target.kind === 'equipment'
            ? equipmentPickerItems(picker.target.match)
            : consumablePickerItems(picker.target.group)}
          value={picker.target.currentItemId ?? null}
          triggerCount={picker.target.kind === 'consumable' && picker.target.currentItemId
            ? resolveActiveTriggers('consumable', picker.target.currentItemId).length
            : undefined}
          onEditCondition={picker.target.kind === 'consumable' && picker.target.currentItemId
            ? () => {
                const key = picker.target.kind === 'consumable' ? picker.target.currentItemId : null
                setPicker(null)
                if (key) setTriggerTarget({ kind: 'consumable', key })
              }
            : undefined}
          onClose={() => setPicker(null)}
          onSelect={itemId => {
            const target = picker.target
            setPicker(null)
            if (target.kind === 'consumable') {
              const item = items.find(it => it.itemId === itemId)
              if (item && target.currentItemId !== itemId && consumableSlots.some(s => s.itemId === itemId)) {
                hintDuplicate(item, picker.anchor.closest<HTMLElement>('.auto-use-slot') ?? picker.anchor, true)
              }
              writeConsumableSlot(target.slotIndex, { itemId, enabled: Boolean(itemId) })
            } else if (itemId) {
              equipItem(itemId, target.replaceSlot)
            } else if (target.currentItemId) {
              patch({ equipment: equipment.filter(entry => entry.itemId !== target.currentItemId) })
            } else if (target.replaceSlot) {
              patch({
                equipment: equipment.filter(entry => equipmentDefOf(entry.itemId)?.slot !== target.replaceSlot),
              })
            }
          }}
        />
      )}

      {abilityAnchor && (() => {
        const currentAbilityId = abilitySlots[abilityAnchor.slot]?.abilityId ?? null
        const canEditCond = Boolean(currentAbilityId && abilityAnchor.slot > 0)
        const currentTriggerKind: 'ability' | 'consumable' = currentAbilityId?.startsWith('item.') ? 'consumable' : 'ability'
        const pickerTalismans = member.traitIds?.includes('trait.fufatianming') && abilityAnchor.slot > 0
          ? items.filter(it =>
              it.category === 'consumable'
              && it.subCategory === 'talisman'
              && (it.usableBars ?? []).includes('combat')
              && !consumableSlots.some(cs => cs.itemId === it.itemId))
          : undefined
        return (
          <AbilityGridPicker
            readLoadout={readLoadout} swapSlots
            open
            allowEmpty
            anchor={abilityAnchor.el}
            title={t('combat.simulator.pickAbility')}
            abilities={abilities}
            talismanItems={pickerTalismans}
            abilityExperiences={null}
            slotIndex={abilityAnchor.slot}
            levelFor={id => {
              const slotMatch = abilitySlots.find(s => s.abilityId === id)
              if (slotMatch) return slotMatch.level
              const exp = member.abilityExperiences?.[id]
              return exp !== undefined ? calculateAbilityLevelAndProgress(exp).level : 1
            }}
            triggerCount={canEditCond && currentAbilityId ? resolveActiveTriggers(currentTriggerKind, currentAbilityId).length : 0}
            onEditCondition={canEditCond && currentAbilityId ? () => {
              setAbilityAnchor(null)
              setTriggerTarget({ kind: currentTriggerKind, key: currentAbilityId })
            } : undefined}
            value={currentAbilityId}
            onClose={() => setAbilityAnchor(null)}
            onSelect={abilityId => {
              writeAbilitySlot(abilityAnchor.slot, { abilityId })
              setAbilityAnchor(null)
            }}
          />
        )
      })()}

      {triggerTarget && (
        <CombatTriggerEditor
          entityId={triggerTarget.key} traits={member.traitIds}
          allowBasicAttackHold={triggerTarget.kind === 'ability'
            && abilities.find(ability => ability.abilityId === triggerTarget.key)?.discipline !== 'internal'}
          open
          title={triggerTarget.kind === 'ability' ? abilityName(triggerTarget.key) : itemName(triggerTarget.key)}
          initialTriggers={((triggerTarget.kind === 'ability' ? abilityTriggers : consumableTriggers)[triggerTarget.key] as CombatTrigger[] | undefined) ?? resolveDefaultTriggers(triggerTarget.kind, triggerTarget.key)}
          defaultTriggers={resolveDefaultTriggers(triggerTarget.kind, triggerTarget.key)}
          onClose={() => setTriggerTarget(null)}
          onUseDefaults={() => resetTriggerDefault(triggerTarget)}
          onSave={triggers => saveTrigger(triggerTarget, triggers)}
        />
      )}
    </div>
  )
})
