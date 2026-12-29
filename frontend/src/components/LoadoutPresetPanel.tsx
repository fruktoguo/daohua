import { EquipmentExtraRows } from './EquipmentExtraRows'
import { EquipmentStatOrderEditor } from './EquipmentStatOrderEditor'
import { equipmentPosition } from '../game/qiwu'
import { FabaoEditor } from './FabaoPanel'
import { useId, useMemo, useRef, useState } from 'react'
import { resolveAbilityDefaultTriggers } from '../game/combatAbilityRules'
import { calculateTraitCapacity } from '../game/combatConstants'
import { formatJindanTitle, JINDAN_PATH_METAS, JINDAN_REALM_LEVEL, resolveJindanExtraTraitCapacity } from '../game/jindanCalculations'
import { meetsEquipmentRequirement } from '../game/equipmentRequirement'
import { displayTraitDefinition } from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { isExternalLocaleActive, resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { describeAbility } from '../game/format'
import { COMBAT_ABILITY_SLOT_COUNT, useGameStore } from '../game/gameStore'
import { AUTO_USE_BARS, AUTO_USE_BAR_SLOT_COUNT, autoUseBarLabel, getOccupiedEquipmentCounts, learnedAbilityLevel, parseEnhancementVariant, resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import { arePresetConfigsEqual, areTriggerListsEqual, captureCurrentLoadoutPresetConfig, configForSave } from '../game/loadoutPresets'
import type { AutoUseBarType, CombatTrigger, EquipmentSlot, InventoryItem, LoadoutPreset, LoadoutPresetAutoUse, LoadoutPresetConfig, QueueEntry } from '../game/types'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { createRequestId } from '../network/protocol'
import { useUiStore, type LoadoutEditorDraft } from '../uiStore'
import { AbilityGridPicker } from './AbilityGridPicker'
import { hintDuplicate, hintPreset } from './LoadoutHints'
import { CombatTriggerEditor } from './CombatTriggerEditor'
import { ConfirmDialog } from './ConfirmDialog'
import { DropdownSelect } from './DropdownSelect'
import { EffectTooltipTarget, resolveAbilityAsideCards } from './EffectTooltip'
import { FloatingInfoCard, FloatingPopover } from './FloatingPopover'
import { ItemGridPicker, itemPickerEntryKey, type ItemPickerEntry } from './ItemGridPicker'
import { ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Modal } from './Modal'
import { PartyLoadoutLock, useCombatLoadoutLocked } from './PartyLoadoutLock'
import { TraitBarItem } from './TraitBarItem'
import { TraitConfigButton } from './TraitConfigButton'

const EMPTY_PRESETS: readonly LoadoutPreset[] = []
const EMPTY_TRAITS: readonly string[] = []
const EMPTY_QUEUE_ENTRIES: readonly QueueEntry[] = []
const EMPTY_INVENTORY: readonly InventoryItem[] = []
const GEAR_LABELS = {
  weapon: 'slotWeapon', 'off-hand': 'slotOffHand', head: 'slotHead', armor: 'slotArmor', legs: 'slotLegs',
  zaiju: 'slotZaiju', qiwu: 'slotQiwu', trinket: 'slotTrinket', ring: 'slotTrinket', neck: 'slotTrinket', talisman: 'slotTrinket',
  'tool-gathering': 'toolGathering', 'tool-mining': 'toolMining', 'tool-alchemy': 'toolAlchemy', 'tool-forging': 'toolForging',
  'tool-talisman': 'toolTalisman', 'tool-formation': 'toolFormation', 'tool-enhancement': 'toolEnhancement',
} as const satisfies Record<Exclude<EquipmentSlot, 'two-hand'> | 'zaiju', string>
type DisplayGearSlot = keyof typeof GEAR_LABELS
type ItemSlot = Omit<LoadoutPresetAutoUse, 'itemId' | 'quantity' | 'enabled'>
type Target = ({ kind: 'ability'; index: number } | { kind: 'equipment'; slot: DisplayGearSlot }
  | { kind: 'consumable'; slot: ItemSlot }) & { anchor: HTMLElement }

function visibleSlot(slot: string) { return slot === 'two-hand' ? 'weapon' : slot }
function sameSlot(a: ItemSlot, b: ItemSlot) { return a.actionType === b.actionType && a.group === b.group && a.slotIndex === b.slotIndex }
function variant(level: number) { return level > 0 ? `+${level}` : null }

function updateEditor(key: string, change: (current: LoadoutEditorDraft) => LoadoutEditorDraft | null) {
  useUiStore.getState().setLoadoutEditorDraft(current => current?.key === key ? change(current) : current)
}

/** 仅收到成功回执才关闭表单；服务端拒绝或断线时保留草稿。 */
function savePreset(key: string) {
  const editor = useUiStore.getState().loadoutEditorDraft
  if (editor?.key !== key || editor.saving || !editor.name.trim()) return
  const payload = {
    name: editor.name.trim(),
    ...(editor.presetId
      ? { id: editor.presetId, ...(editor.config ? { config: configForSave(editor.config) } : {}) }
      : { createId: key, importCurrent: editor.importCurrent }),
  }
  updateEditor(key, current => ({ ...current, saving: true }))
  const sent = gameClient.sendCommand('loadout.preset.save', payload, 0, ok => {
    updateEditor(key, current => ok ? null : { ...current, saving: false })
  })
  if (!sent) updateEditor(key, current => ({ ...current, saving: false }))
}

/** 列表和整页详情互斥；离开未保存的详情不产生真实装配指令。 */
export function LoadoutPresetPanel({ mirrorOnly = false }: { mirrorOnly?: boolean } = {}): React.JSX.Element {
  const t = useT()
  const presets = useGameStore(state => state.combat?.presets ?? EMPTY_PRESETS)
  const editor = useUiStore(state => state.loadoutEditorDraft)
  const setEditor = useUiStore(state => state.setLoadoutEditorDraft)
  const [confirmDeletePreset, setConfirmDeletePreset] = useState<LoadoutPreset | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const openEditor = (preset?: LoadoutPreset) => setEditor({
    mirrorCreation: mirrorOnly && !preset,
    key: createRequestId(), presetId: preset?.id ?? null, name: preset?.name ?? '', importCurrent: true, config: null, saving: false,
  })
  const handleDeleteFromList = (preset: LoadoutPreset) => {
    if (deletingId) return
    setDeletingId(preset.id)
    const sent = gameClient.sendCommand('loadout.preset.delete', { id: preset.id }, 0, () => {
      setDeletingId(current => current === preset.id ? null : current)
    })
    if (!sent) setDeletingId(null)
  }
  const nameField = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const selected = presets.find(preset => preset.id === editor?.presetId)
  if (selected && editor) return <LoadoutPresetDetail key={editor.key} preset={selected} editor={editor} mirrorOnly={mirrorOnly} />
  const creation = editor?.presetId === null && Boolean(editor.mirrorCreation) === mirrorOnly ? editor : null
  return (
    <div className="loadout-preset-page">
      <button className="confirm-primary" onClick={() => openEditor()} type="button">{t('app.loadout.create')}</button>
      <div className="loadout-preset-list">
        {presets.length === 0 && <p className="nearby-empty">{t('app.loadout.empty')}</p>}
        {presets.map(preset => (
          <div className="loadout-preset-list-item" key={preset.id}>
            <button
              className="ghost-button loadout-preset-list-row"
              disabled={deletingId === preset.id}
              onClick={() => openEditor(preset)}
              type="button"
            >
              {preset.name}
            </button>
            <button
              aria-label={t('app.loadout.deleteAria', { name: preset.name })}
              className="ghost-button loadout-preset-list-delete"
              disabled={deletingId !== null}
              onClick={() => setConfirmDeletePreset(preset)}
              title={t('app.loadout.delete')}
              type="button"
            >
              {t('app.loadout.deleteShort')}
            </button>
          </div>
        ))}
      </div>
      {creation && <Modal dismissible={!creation.saving} initialFocusRef={nameField} labelledBy={titleId}
        onClose={() => updateEditor(creation.key, current => current.saving ? current : null)} open size="small">
        <form className="loadout-preset-page" onSubmit={event => {
          event.preventDefault()
          savePreset(creation.key)
        }}>
          <h2 id={titleId}>{t('app.loadout.create')}</h2>
          <label className="setting-row"><span>{t('app.loadout.name')}</span>
            <input disabled={creation.saving} maxLength={32} onChange={event => {
              const name = event.target.value
              updateEditor(creation.key, current => ({ ...current, name }))
            }} ref={nameField} required value={creation.name} />
          </label>
          <label className="loadout-preset-checkbox">
            <input
              checked={creation.importCurrent}
              disabled={creation.saving}
              onChange={event => {
                const importCurrent = event.target.checked
                updateEditor(creation.key, current => ({ ...current, importCurrent }))
              }}
              type="checkbox"
            />
            <span>{t('app.loadout.importCurrentOnCreate')}</span>
          </label>
          <button className="confirm-primary" disabled={creation.saving || !creation.name.trim()} type="submit">{t('app.loadout.create')}</button>
        </form>
      </Modal>}
      <ConfirmDialog
        confirmLabel={t('app.loadout.delete')}
        danger
        description={t('app.loadout.deleteConfirmDescription')}
        onClose={() => setConfirmDeletePreset(null)}
        onConfirm={() => {
          if (confirmDeletePreset) handleDeleteFromList(confirmDeletePreset)
        }}
        open={confirmDeletePreset !== null}
        title={t('app.loadout.deleteConfirmTitle', { name: confirmDeletePreset?.name ?? '' })}
      />
    </div>
  )
}

function LoadoutPresetDetail({ preset, editor, mirrorOnly }: { preset: LoadoutPreset; editor: LoadoutEditorDraft; mirrorOnly: boolean }): React.JSX.Element {
  const t = useT()
  const traitCatalog = useTraitCatalogValue()
  const equippedItems = useGameStore(state => state.combat?.equipment)
  const learnedAbilityIds = useGameStore(state => state.combat?.learnedAbilityIds)
  const currentAbilityTriggers = useGameStore(state => state.combat?.abilityTriggers)
  const currentConsumableTriggers = useGameStore(state => state.combat?.consumableTriggers)
  const equipment = useGameStore(state => state.equipment)
  const items = useGameStore(state => state.items)
  const abilities = useGameStore(state => state.abilities)
  const unlockedTraits = useGameStore(state => state.stats.unlockedTraits)
  const realm = useGameStore(state => state.stats.realmLevel)
  const currentStatOrder = useGameStore(state => state.equipmentStatOrder)
  const statOrderUnlocked = (realm ?? 1) >= JINDAN_REALM_LEVEL + 1
  const jindanActivePathId = useGameStore(state => state.stats.jindanActivePathId ?? null)
  const jindanPathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const locked = useCombatLoadoutLocked()
  const { name, saving } = editor
  const draft = editor.config ?? preset.config
  const learnedAbilityLevelsSig = useGameStore(state => {
    const learned = state.combat?.learnedAbilityIds
    const exps = state.combat?.abilityExperiences
    const seen = new Set<string>()
    let sig = ''
    const append = (abilityId: string | null | undefined) => {
      if (!abilityId || seen.has(abilityId)) return
      seen.add(abilityId)
      if (sig.length > 0) sig += ','
      sig += `${abilityId}:${learnedAbilityLevel(exps, abilityId)}`
    }
    if (learned) {
      for (let i = 0; i < learned.length; i++) append(learned[i])
    }
    for (let i = 0; i < draft.abilitySlots.length; i++) append(draft.abilitySlots[i])
    return sig
  })
  const learnedAbilityLevelMap = useMemo(() => {
    const map = new Map<string, number>()
    if (!learnedAbilityLevelsSig) return map
    for (const entry of learnedAbilityLevelsSig.split(',')) {
      const sep = entry.lastIndexOf(':')
      if (sep > 0) {
        map.set(entry.slice(0, sep), Number(entry.slice(sep + 1)) || 1)
      }
    }
    return map
  }, [learnedAbilityLevelsSig])
  const setDraft = (change: LoadoutPresetConfig | ((current: LoadoutPresetConfig) => LoadoutPresetConfig)) =>
    updateEditor(editor.key, current => current.saving ? current : ({
      ...current, config: typeof change === 'function' ? change(current.config ?? preset.config) : change,
    }))
  const [target, setTarget] = useState<Target | null>(null)
  const inventory = useGameStore(state => (target !== null ? state.inventory : EMPTY_INVENTORY))
  const entries = useGameStore(state => target?.kind === 'equipment' ? state.queue.entries : EMPTY_QUEUE_ENTRIES)
  const techniqueExperiences = useGameStore(state =>
    target?.kind === 'equipment' ? state.combat?.techniqueExperiences : undefined,
  )
  const pickerAbilityExperiences = useGameStore(state =>
    target?.kind === 'ability' ? state.combat?.abilityExperiences : undefined,
  )
  const [editingTrigger, setEditingTrigger] = useState<string | null>(null)
  const [bar, setBar] = useState<AutoUseBarType>('combat')
  const [applying, setApplying] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false)
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  const busy = saving || applying || deleting
  const equipmentById = useMemo(() => new Map(equipment.map(item => [item.equipmentId, item])), [equipment])
  const itemById = useMemo(() => new Map(items.map(item => [item.itemId, item])), [items])
  const abilityById = useMemo(() => new Map(abilities.map(ability => [ability.abilityId, ability])), [abilities])
  const amountById = useMemo(() => {
    const map = new Map<string, number>()
    inventory.forEach(row => map.set(row.itemId, (map.get(row.itemId) ?? 0) + row.amount))
    return map
  }, [inventory])
  const hasUnsavedChanges = useMemo(
    () => name.trim() !== preset.name || (editor.config !== null && !arePresetConfigsEqual(editor.config, preset.config)),
    [name, preset.name, editor.config, preset.config],
  )
  const handleImportCurrent = () => {
    if (busy) return
    closePicker()
    const liveState = useGameStore.getState()
    const liveVariantAmountByKey = new Map<string, number>()
    liveState.inventory.forEach(row => {
      const key = `${row.itemId}#${parseEnhancementVariant(row.variant)}`
      liveVariantAmountByKey.set(key, (liveVariantAmountByKey.get(key) ?? 0) + row.amount)
    })
    const lockedCounts = getOccupiedEquipmentCounts(undefined, liveState.queue.entries)
    const captured = captureCurrentLoadoutPresetConfig({
      combat: liveState.combat,
      fabao: liveState.fabao,
      equipmentById,
      autoUseSlots: liveState.queue.autoUseSlots,
      traitIds: liveState.stats.traitIds ?? EMPTY_TRAITS,
      abilitySlotCount: COMBAT_ABILITY_SLOT_COUNT,
      equipmentStatOrder: statOrderUnlocked ? liveState.equipmentStatOrder : null,
      availableEquipmentQuantity: (itemId, enhancementLevel) => {
        const key = `${itemId}#${enhancementLevel}`
        return (liveVariantAmountByKey.get(key) ?? 0) - (lockedCounts.get(key) ?? 0)
      },
    })
    setDraft(captured)
    useGameStore.getState().setNotice(t('app.loadout.importedNotice'))
  }
  const handleApplyPreset = () => {
    if (busy || locked || hasUnsavedChanges) return
    setApplying(true)
    const sent = gameClient.sendCommand('loadout.preset.apply', { id: preset.id }, 0, () => {
      setApplying(false)
    })
    if (!sent) setApplying(false)
  }
  const handleDeletePreset = () => {
    if (busy) return
    setDeleting(true)
    const sent = gameClient.sendCommand('loadout.preset.delete', { id: preset.id }, 0, ok => {
      setDeleting(false)
      if (ok) updateEditor(editor.key, () => null)
    })
    if (!sent) setDeleting(false)
  }
  const levelFor = (id: string) => learnedAbilityLevelMap.get(id) ?? 1
  const slots = Array.from({ length: Math.max(COMBAT_ABILITY_SLOT_COUNT, draft.abilitySlots.length) }, (_, i) => draft.abilitySlots[i] ?? null)
  const effectiveJindanPathId = draft.jindanPathId ?? jindanActivePathId
  const jindanExtraCap = resolveJindanExtraTraitCapacity(effectiveJindanPathId, jindanPathGrades)
  const provenJindanOptions = useMemo(() => {
    const opts: Array<{ id: string; label: string }> = [
      { id: '', label: t('app.loadout.jindanFollowCurrent') },
    ]
    if (!jindanPathGrades) return opts
    for (const meta of JINDAN_PATH_METAS) {
      const g = jindanPathGrades[meta.id] ?? 0
      if (g >= 1) {
        opts.push({ id: meta.id, label: formatJindanTitle(meta.id, g) })
      }
    }
    return opts
  }, [jindanPathGrades, t])
  const spent = draft.traitIds.reduce((sum, id) => sum + (displayTraitDefinition(traitCatalog, id)?.cost ?? 0), 0)
  const capacity = calculateTraitCapacity(realm, jindanExtraCap)
  const hasTalismanTrait = draft.traitIds.includes('trait.fufatianming')
  const readLoadout = () => ({ slots, traits: draft.traitIds, conditions: { ...currentAbilityTriggers, ...draft.abilityTriggers } })
  const closePicker = () => setTarget(null)
  const gearPosition = (item: LoadoutPresetConfig['equipment'][number]) => {
    const def = equipmentById.get(item.itemId)
    return visibleSlot(def ? equipmentPosition(def) : item.slot)
  }
  const gearSlots = (Object.keys(GEAR_LABELS) as DisplayGearSlot[]).filter(slot =>
    slot !== 'zaiju' && slot !== 'qiwu' && (equipment.some(item => visibleSlot(item.slot) === slot)
      || draft.equipment.some(item => gearPosition(item) === slot)))
  const pickGear = target?.kind === 'equipment' ? draft.equipment.find(item => gearPosition(item) === target.slot) : undefined
  const pickItem = target?.kind === 'consumable' ? draft.autoUseSlots.find(slot => sameSlot(slot, target.slot)) : undefined
  const pickAbility = target?.kind === 'ability' ? slots[target.index] : null
  const labelForGear = (slot: DisplayGearSlot) => t(`app.equipmentPanel.${GEAR_LABELS[slot]}`)
  const abilityLabel = (i: number) => i === 0 ? t('app.combatPanel.slotInternal') : t('app.combatPanel.slotSpell', { n: i })
  const hasCustomCondition = (id: string) => {
    const map = id.startsWith('item.') ? draft.consumableTriggers : draft.abilityTriggers
    return map !== undefined && Object.prototype.hasOwnProperty.call(map, id)
  }
  const conditionFor = (id: string): CombatTrigger[] | undefined => (
    hasCustomCondition(id) ? (id.startsWith('item.') ? draft.consumableTriggers?.[id] : draft.abilityTriggers?.[id]) : undefined
  )
  const currentEffectiveConditionFor = (id: string): CombatTrigger[] => (
    id.startsWith('item.')
      ? (currentConsumableTriggers?.[id] ?? itemById.get(id)?.triggers ?? [])
      : (currentAbilityTriggers?.[id] ?? resolveAbilityDefaultTriggers(abilityById.get(id), draft.traitIds))
  )
  const setCondition = (id: string, condition: CombatTrigger[] | undefined) => {
    const key = id.startsWith('item.') ? 'consumableTriggers' : 'abilityTriggers'
    setDraft(previous => {
      const map = { ...previous[key] }
      if (condition === undefined) delete map[id]
      else map[id] = condition
      return { ...previous, [key]: map }
    })
  }
  const openConditionEditor = (id: string) => {
    closePicker()
    setEditingTrigger(id)
  }
  const pickerItems = useMemo<ItemPickerEntry[]>(() => {
    if (target?.kind === 'equipment') {
      const locked = getOccupiedEquipmentCounts(undefined, entries)
      return inventory.flatMap(entry => {
        const def = equipmentById.get(entry.itemId)
        const level = parseEnhancementVariant(entry.variant)
        const wearing = equippedItems?.some(item => item.itemId === entry.itemId && item.enhancementLevel === level)
        const amount = entry.amount - (locked.get(`${entry.itemId}#${level}`) ?? 0)
        if (
          !def ||
          visibleSlot(equipmentPosition(def)) !== target.slot ||
          amount <= 0 ||
          (!wearing && !meetsEquipmentRequirement(def, realm ?? 1, techniqueExperiences))
        ) {
          return []
        }
        const localizedName = resolveAssetName(t, entry.itemId, def.name, entry.name)
        return [{ ...entry, name: localizedName, amount, description: def.description ?? '', category: resolveItemCategoryLabel(resolveItemSubCategory(entry.itemId, itemById.get(entry.itemId), def), t),
          tier: def.tier, enhancementLevel: level, equipmentDefinition: def, definition: itemById.get(entry.itemId) }]
      })
    }
    if (target?.kind !== 'consumable') return []
    return items.flatMap(item => item.category === 'consumable' && item.usableBars.includes(target.slot.actionType)
      && (target.slot.group === 'general' || (item.subCategory === 'pill' && !item.isContinuous))
      && (target.slot.actionType === 'combat' || (amountById.get(item.itemId) ?? 0) > 0)
      ? [{ itemId: item.itemId, name: resolveAssetName(t, item.itemId, item.name), amount: amountById.get(item.itemId) ?? 0, tier: item.tier,
        description: item.description, category: resolveItemCategoryLabel(resolveItemSubCategory(item.itemId, item), t), definition: item }] : [])
  }, [target, entries, inventory, equipmentById, equippedItems, realm, techniqueExperiences, itemById, items, amountById, t])
  const renderGear = (slot: DisplayGearSlot) => {
    const equipped = draft.equipment.find(item => gearPosition(item) === slot)
    return slotButton(slot, labelForGear(slot), equipped?.itemId ?? null, anchor => setTarget({ kind: 'equipment', slot, anchor }), undefined, equipped?.enhancementLevel)
  }

  const slotButton = (
    key: string,
    label: string,
    id: string | null,
    onClick: (anchor: HTMLElement) => void,
    level?: number,
    enhancement = 0,
    conditionId?: string,
  ) => {
    const item = id ? itemById.get(id) : undefined
    const equip = id ? equipmentById.get(id) : undefined
    const ability = id ? abilityById.get(id) : undefined
    const title = !id ? t('app.loadout.emptySlot') : ability ? resolveLocalizedEntityName(t, 'ability', id, ability.name)
      : resolveAssetName(t, id, equip?.name, item?.name)
    const metadata = id ? resolveCatalogItemMetadata(id, { itemDefinition: item, equipmentDefinition: equip, t }) : null
    const button = <button aria-label={`${label}${isExternalLocaleActive() ? ': ' : '：'}${title}`} className="loadout-preset-slot" disabled={busy} onClick={event => onClick(event.currentTarget)} type="button">
      {id && metadata ? <ItemTile category={ability ? label : resolveItemCategoryLabel(resolveItemSubCategory(id, item, equip), t)} className="inventory-cell" itemId={id}
        enhancementLevel={enhancement} level={level ?? metadata.level} name={title} rarity={ability ? (ability.discipline === 'internal' ? 'emperor' : 'mystic') : metadata.rarity} />
        : <span className="item-tile loadout-preset-slot-empty">{t('app.loadout.emptySlot')}</span>}
      <small>{label}</small>
    </button>
    const wrappedSlot = id && ability
      ? <EffectTooltipTarget asideCards={() => resolveAbilityAsideCards(ability, useGameStore.getState().combat?.abilityExperiences?.[id], 'qi', levelFor(id))}
          content={describeAbility(ability, levelFor(id))} tabIndex={-1}>{button}</EffectTooltipTarget>
      : (id && metadata
        ? <ItemTooltipTarget definition={item} disableActionMenu enhancementLevel={enhancement}
            equipmentDefinition={equip} itemId={id} metadata={metadata}>{button}</ItemTooltipTarget>
        : button)
    if (!conditionId) return <span className="loadout-preset-slot-cell" key={key}>{wrappedSlot}</span>
    const customRules = conditionFor(conditionId)
    const isCustom = customRules !== undefined
    const customCount = customRules?.length ?? 0
    const conditionText = !isCustom
      ? t('app.loadout.conditionFollowBtn')
      : customCount > 0
        ? t('app.loadout.conditionCustomBtn', { count: customCount })
        : t('app.loadout.conditionUnconditionalBtn')
    const conditionTitle = !isCustom
      ? t('app.loadout.conditionFollowTitle')
      : customCount > 0
        ? t('app.loadout.conditionCustomTitle', { count: customCount })
        : t('app.loadout.conditionUnconditionalTitle')
    return (
      <span data-condition-id={conditionId} className="loadout-preset-slot-cell" key={key}>
        {wrappedSlot}
        <button
          aria-label={`${title} ${conditionTitle}`}
          className={`loadout-preset-condition-btn${isCustom ? ' is-custom' : ''}`}
          disabled={busy}
          onClick={() => openConditionEditor(conditionId)}
          title={conditionTitle}
          type="button"
        >
          {conditionText}
        </button>
      </span>
    )
  }

  function chooseItem(id: string | null, entry?: ItemPickerEntry | null) {
    if (!target || target.kind === 'ability') return
    if (target.kind === 'equipment') {
      const actualSlot = entry?.equipmentDefinition?.slot
      const rest = draft.equipment.filter(item => gearPosition(item) !== target.slot
        && !(actualSlot === 'two-hand' && item.slot === 'off-hand') && !(actualSlot === 'off-hand' && item.slot === 'two-hand'))
      setDraft({ ...draft, equipment: id && actualSlot ? [...rest, { slot: actualSlot, itemId: id, enhancementLevel: entry?.enhancementLevel ?? 0 }] : rest })
    } else {
      const def = id ? itemById.get(id) : undefined
      const unique = def?.uniqueEffectType ?? 0
      // 同物品多槽上限与独特效果互斥按物品栏域（actionType）独立计数，跨栏互不顶替
      const remaining = draft.autoUseSlots.filter(slot => !sameSlot(slot, target.slot)
        && (!unique || slot.actionType !== target.slot.actionType || itemById.get(slot.itemId)?.uniqueEffectType !== unique))
      const oldCopies = remaining.filter(slot => slot.actionType === target.slot.actionType && slot.itemId === id)
      if (def && target.slot.actionType === 'combat' && oldCopies.length && pickItem?.itemId !== id) {
        hintDuplicate(def, target.anchor.closest<HTMLElement>('.loadout-preset-slot-cell') ?? target.anchor)
      }
      const evicted = new Set(oldCopies.slice(0, Math.max(0, oldCopies.length + 1 - Math.max(1, def?.stackableSlotCount ?? 0))))
      setDraft(configForSave({
        ...draft,
        autoUseSlots: id ? [...remaining.filter(slot => !evicted.has(slot)), { ...target.slot, itemId: id, quantity: 1, enabled: true }] : remaining,
        abilitySlots: id ? slots.map(ability => ability === id ? null : ability) : slots,
      }))
    }
  }

  const triggerDefaults = editingTrigger
    ? (itemById.get(editingTrigger)?.triggers ?? resolveAbilityDefaultTriggers(abilityById.get(editingTrigger), draft.traitIds))
    : undefined
  const editingCustomRules = editingTrigger ? conditionFor(editingTrigger) : undefined
  const editingIsCustom = editingCustomRules !== undefined
  const editingBaseline = editingTrigger ? currentEffectiveConditionFor(editingTrigger) : []
  const applyDisabledReason = hasUnsavedChanges ? t('app.loadout.saveBeforeApply') : locked ? t('app.partyLoadout.locked') : undefined
  return (
    <section className="loadout-preset-page">
      <PartyLoadoutLock />
      <header className="loadout-preset-toolbar">
        <button className="ghost-button" disabled={busy} onClick={() => updateEditor(editor.key, () => null)} type="button">{t('app.loadout.back')}</button>
        <input aria-label={t('app.loadout.name')} disabled={busy} maxLength={32} onChange={event => {
          const name = event.target.value
          updateEditor(editor.key, current => ({ ...current, name }))
        }} value={name} />
        <button className="confirm-primary" disabled={busy || !name.trim()} type="button" onClick={() => {
          closePicker()
          savePreset(editor.key)
        }}>{t('app.loadout.save')}</button>
      </header>
      <div className="loadout-preset-actions">
        <button className="ghost-button" disabled={busy} onClick={handleImportCurrent} type="button">
          {t('app.loadout.importCurrent')}
        </button>
        {!mirrorOnly && <button
          className="ghost-button"
          disabled={busy || locked || hasUnsavedChanges}
          onClick={event => {
            closePicker()
            const button = event.currentTarget
            setConfirmApplyOpen(true)
            requestAnimationFrame(() => hintPreset(preset, document.querySelector<HTMLElement>('.confirm-dialog') ?? button))
          }}
          title={applyDisabledReason}
          type="button"
        >
          {t('app.loadout.applyThis')}
        </button>}
        <button
          className="ghost-button loadout-preset-danger-btn"
          disabled={busy}
          onClick={() => {
            closePicker()
            setConfirmDeleteOpen(true)
          }}
          type="button"
        >
          {t('app.loadout.delete')}
        </button>
      </div>
      <div className="insight-pill-group">
        <h4 className="insight-pill-group-title">{t('insight.combat.loadoutAbilities')}</h4>
        <div className="abilities-learned-grid">{slots.map((id, index) => slotButton(
          `ability:${index}`,
          abilityLabel(index),
          id,
          anchor => setTarget({ kind: 'ability', index, anchor }),
          id && !id.startsWith('item.') ? levelFor(id) : undefined,
          0,
          id && index > 0 ? id : undefined,
        ))}</div>
      </div>
      <div className="insight-pill-group">
        <h4 className="insight-pill-group-title">{t('insight.combat.loadoutEquipment')}</h4>
        <div className="abilities-learned-grid">{gearSlots.map(renderGear)}</div>
      </div>
      <EquipmentExtraRows realm={realm ?? 1} renderQiwu={({ slot }) => renderGear(slot)}
        fabaoSlots={[<FabaoEditor key="fabao" config={draft} disabled={busy} onChange={value => setDraft({ ...draft, ...value })} />]} />
      {statOrderUnlocked && (
        <div className="insight-pill-group">
          <div className="loadout-preset-toolbar">
            <h4 className="insight-pill-group-title">{t('insight.statOrder.title')}</h4>
            <DropdownSelect disabled={busy} label={t('insight.statOrder.title')}
              options={[{ id: 'follow', label: t('app.loadout.jindanFollowCurrent') }, { id: 'custom', label: t('app.loadout.statOrderCustom') }]}
              value={draft.equipmentStatOrder ? 'custom' : 'follow'}
              onSelect={value => setDraft(current => ({ ...current, equipmentStatOrder: value === 'custom'
                ? [...(current.equipmentStatOrder ?? currentStatOrder)] : null }))} />
          </div>
          <EquipmentStatOrderEditor order={draft.equipmentStatOrder ?? currentStatOrder} worn={draft.equipment}
            disabled={busy || !draft.equipmentStatOrder}
            onChange={equipmentStatOrder => setDraft(current => ({ ...current, equipmentStatOrder }))} />
        </div>
      )}
      {provenJindanOptions.length > 1 && (
        <div className="insight-pill-group">
          <div className="loadout-preset-toolbar">
            <h4 className="insight-pill-group-title">{t('app.loadout.jindanPathLabel')}</h4>
            <DropdownSelect
              disabled={busy}
              label={t('app.loadout.jindanPathLabel')}
              onSelect={value => setDraft(configForSave({ ...draft, jindanPathId: value || null }))}
              options={provenJindanOptions}
              value={draft.jindanPathId ?? ''}
            />
          </div>
        </div>
      )}
      <div className="insight-pill-group">
        <div className="loadout-preset-toolbar"><h4 className="insight-pill-group-title">{t('insight.combat.loadoutTraits')}</h4>
          <span>{spent}/{capacity}</span>
          <TraitConfigButton disabled={busy} equippedIds={draft.traitIds} capacity={capacity}
              readLoadout={readLoadout}
              choices={(unlockedTraits ?? []).flatMap(trait => {
                const def = displayTraitDefinition(traitCatalog, trait.id)
                if (!def) return []
                return [{ def, level: trait.level, exp: trait.exp }]
              })} onSave={traitIds => {
                setDraft(configForSave({
                  ...draft,
                  traitIds,
                  abilitySlots: traitIds.includes('trait.fufatianming') ? slots : slots.map(slot => slot?.startsWith('item.') ? null : slot),
                }))
              }} />
        </div>
        <div className="insight-traits-bar-list">{draft.traitIds.map(id => {
          const def = displayTraitDefinition(traitCatalog, id)
          return def && <TraitBarItem def={def}
            isEquipped key={id} level={unlockedTraits?.find(trait => trait.id === id)?.level} mode="codex" />
        })}</div>
      </div>
      <div className="insight-pill-group">
        <div className="loadout-preset-toolbar">
          <FloatingPopover
            closeDelay={80}
            content={<FloatingInfoCard description={t('app.loadout.autoUseOverwriteHint')} title={t('app.action.autoUseLabel')} />}
            gap={6}
            interactive={false}
            openDelay={80}
            placement="top"
            size="small"
            trigger="hover"
            triggerClassName="enhancement-term-trigger"
          >
            <h4 className="insight-pill-group-title enhancement-term">{t('app.action.autoUseLabel')}</h4>
          </FloatingPopover>
          <DropdownSelect disabled={busy} label={t('app.action.autoUseLabel')} onSelect={value => { closePicker(); setBar(value as AutoUseBarType) }}
            options={AUTO_USE_BARS.map(id => ({ id, label: autoUseBarLabel(id) }))} value={bar} /></div>
        {(bar === 'combat' ? ['potion', 'general'] as const : ['general'] as const).map(group => {
          const groupLabel = t(group === 'potion' ? 'app.combatPanel.consumablesGroup' : 'app.combatPanel.generalGroup')
          const groupHint = t(group === 'potion' ? 'app.combatPanel.consumablesGroupHint' : 'app.combatPanel.generalGroupHint')
          return (
          <div className="loadout-preset-consumables" key={group}>
            {bar === 'combat' && (
              <FloatingPopover
                closeDelay={80}
                content={<FloatingInfoCard description={groupHint} title={groupLabel} />}
                gap={6}
                interactive={false}
                openDelay={80}
                placement="top"
                size="small"
                trigger="hover"
                triggerClassName="enhancement-term-trigger"
              >
                <small className="enhancement-term">{groupLabel}</small>
              </FloatingPopover>
            )}
            <div className="abilities-learned-grid">{Array.from({ length: bar === 'combat' ? AUTO_USE_BAR_SLOT_COUNT.combat / 2 : AUTO_USE_BAR_SLOT_COUNT[bar] }, (_, slotIndex) => {
              const slot = { actionType: bar, slotIndex, group }
              const binding = draft.autoUseSlots.find(entry => sameSlot(entry, slot))
              return slotButton(
                `${bar}:${group}:${slotIndex}`,
                `${slotIndex + 1}`,
                binding?.itemId ?? null,
                anchor => setTarget({ kind: 'consumable', slot, anchor }),
                undefined,
                0,
                bar === 'combat' && binding?.itemId ? binding.itemId : undefined,
              )
            })}</div>
          </div>
          )
        })}
      </div>
      {target?.kind === 'ability' && <AbilityGridPicker abilities={abilities.filter(ability => learnedAbilityIds?.includes(ability.abilityId))}
        readLoadout={readLoadout}
        abilityExperiences={pickerAbilityExperiences} anchor={target.anchor} levelFor={levelFor}
        onClose={closePicker} onSelect={id => setDraft(configForSave({
          ...draft,
          abilitySlots: slots.map((old, index) => index === target.index ? id : old === id ? null : old),
          autoUseSlots: id ? draft.autoUseSlots.filter(slot => slot.itemId !== id) : draft.autoUseSlots,
        }))} open slotIndex={target.index}
        talismanItems={hasTalismanTrait ? items.filter(item => item.subCategory === 'talisman' && !item.isContinuous && !item.durable && item.usableBars.includes('combat')) : undefined}
        title={abilityLabel(target.index)} value={pickAbility}
        onEditCondition={pickAbility && target.index > 0 ? () => openConditionEditor(pickAbility) : undefined}
        triggerCount={pickAbility ? conditionFor(pickAbility)?.length : undefined} />}
      {target && target.kind !== 'ability' && <ItemGridPicker anchor={target.anchor} items={pickerItems} onClose={closePicker} onSelect={chooseItem} open
        ignoreQuantity={target.kind === 'consumable' && target.slot.actionType === 'combat'}
        title={target.kind === 'equipment' ? labelForGear(target.slot) : t('app.action.autoUseLabel')}
        value={pickGear ? itemPickerEntryKey(pickGear.itemId, variant(pickGear.enhancementLevel)) : pickItem?.itemId ?? null}
        onEditCondition={target.kind === 'consumable' && target.slot.actionType === 'combat' && pickItem ? () => openConditionEditor(pickItem.itemId) : undefined}
        triggerCount={target.kind === 'consumable' && target.slot.actionType === 'combat' && pickItem ? conditionFor(pickItem.itemId)?.length : undefined} />}
      {editingTrigger && <CombatTriggerEditor
        entityId={editingTrigger} traits={draft.traitIds}
        allowBasicAttackHold={editingTrigger.startsWith('ability.') && abilityById.get(editingTrigger)?.discipline !== 'internal'}
        defaultTriggers={triggerDefaults}
        followCurrentLabel={t('app.loadout.conditionFollowCurrentBtn')}
        initialTriggers={editingCustomRules ?? editingBaseline}
        isFollowingCurrent={!editingIsCustom}
        modeHint={editingIsCustom ? t('app.loadout.conditionModeCustom') : t('app.loadout.conditionModeFollow')}
        modeHintTone={editingIsCustom ? 'custom' : 'follow'}
        onClose={() => setEditingTrigger(null)}
        onFollowCurrent={() => setCondition(editingTrigger, undefined)}
        onSave={triggers => {
          if (triggers === null) {
            setCondition(editingTrigger, [])
            return
          }
          if (!editingIsCustom && areTriggerListsEqual(triggers, editingBaseline)) {
            return
          }
          setCondition(editingTrigger, triggers)
        }}
        open
        title={t('app.combatPanel.triggerEditorTitle', {
          name: editingTrigger.startsWith('ability.')
            ? resolveLocalizedEntityName(t, 'ability', editingTrigger, abilityById.get(editingTrigger)?.name)
            : resolveAssetName(t, editingTrigger, itemById.get(editingTrigger)?.name),
        })}
      />}
      <ConfirmDialog
        confirmLabel={t('app.loadout.applyThis')}
        description={t('app.loadout.applyConfirmDescription')}
        onClose={() => setConfirmApplyOpen(false)}
        onConfirm={handleApplyPreset}
        open={confirmApplyOpen}
        title={t('app.loadout.applyConfirmTitle', { name: preset.name })}
      />
      <ConfirmDialog
        confirmLabel={t('app.loadout.delete')}
        danger
        description={t('app.loadout.deleteConfirmDescription')}
        onClose={() => setConfirmDeleteOpen(false)}
        onConfirm={handleDeletePreset}
        open={confirmDeleteOpen}
        title={t('app.loadout.deleteConfirmTitle', { name: preset.name })}
      />
    </section>
  )
}
