import { useId, useMemo, useRef, useState } from 'react'
import { calculateTraitCapacity, TRAIT_DEFINITIONS } from '../game/combatConstants'
import { resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { describeAbility } from '../game/format'
import { COMBAT_ABILITY_SLOT_COUNT, useGameStore } from '../game/gameStore'
import { AUTO_USE_BARS, AUTO_USE_BAR_SLOT_COUNT, autoUseBarLabel, getOccupiedEquipmentCounts, learnedAbilityLevel, parseEnhancementVariant, resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import { arePresetConfigsEqual, captureCurrentLoadoutPresetConfig, configForSave } from '../game/loadoutPresets'
import { selectPartyLoadoutLocked, useSocialStore } from '../game/socialStore'
import type { AutoUseBarType, CombatTrigger, EquipmentSlot, LoadoutPreset, LoadoutPresetAutoUse, LoadoutPresetConfig, QueueEntry } from '../game/types'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { createRequestId } from '../network/protocol'
import { useUiStore, type LoadoutEditorDraft } from '../uiStore'
import { AbilityGridPicker } from './AbilityGridPicker'
import { CombatTriggerEditor } from './CombatTriggerEditor'
import { ConfirmDialog } from './ConfirmDialog'
import { DropdownSelect } from './DropdownSelect'
import { EffectTooltipTarget, resolveAbilityAsideCards } from './EffectTooltip'
import { FloatingPopover } from './FloatingPopover'
import { ItemGridPicker, itemPickerEntryKey, type ItemPickerEntry } from './ItemGridPicker'
import { ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Modal } from './Modal'
import { PartyLoadoutLock } from './PartyLoadoutLock'
import { TraitBarItem } from './TraitBarItem'
import { TraitSelectionList } from './TraitSelectionList'

const EMPTY_PRESETS: readonly LoadoutPreset[] = []
const EMPTY_TRAITS: readonly string[] = []
const EMPTY_QUEUE_ENTRIES: readonly QueueEntry[] = []
const GEAR_LABELS = {
  weapon: 'slotWeapon', 'off-hand': 'slotOffHand', head: 'slotHead', armor: 'slotArmor', legs: 'slotLegs',
  trinket: 'slotTrinket', ring: 'slotTrinket', neck: 'slotTrinket', talisman: 'slotTrinket',
  'tool-gathering': 'toolGathering', 'tool-mining': 'toolMining', 'tool-alchemy': 'toolAlchemy', 'tool-forging': 'toolForging',
  'tool-talisman': 'toolTalisman', 'tool-formation': 'toolFormation', 'tool-enhancement': 'toolEnhancement',
} as const satisfies Record<Exclude<EquipmentSlot, 'two-hand'>, string>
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
export function LoadoutPresetPanel(): React.JSX.Element {
  const t = useT()
  const presets = useGameStore(state => state.combat?.presets ?? EMPTY_PRESETS)
  const editor = useUiStore(state => state.loadoutEditorDraft)
  const setEditor = useUiStore(state => state.setLoadoutEditorDraft)
  const openEditor = (preset?: LoadoutPreset) => setEditor({
    key: createRequestId(), presetId: preset?.id ?? null, name: preset?.name ?? '', importCurrent: true, config: null, saving: false,
  })
  const nameField = useRef<HTMLInputElement>(null)
  const titleId = useId()
  const selected = presets.find(preset => preset.id === editor?.presetId)
  if (selected && editor) return <LoadoutPresetDetail key={editor.key} preset={selected} editor={editor} />
  const creation = editor?.presetId === null ? editor : null
  return (
    <div className="loadout-preset-page">
      <button className="confirm-primary" onClick={() => openEditor()} type="button">{t('app.loadout.create')}</button>
      <div className="loadout-preset-list">
        {presets.length === 0 && <p className="nearby-empty">{t('app.loadout.empty')}</p>}
        {presets.map(preset => <button className="ghost-button loadout-preset-list-row" key={preset.id}
          onClick={() => openEditor(preset)} type="button">{preset.name}</button>)}
      </div>
      {creation && <Modal initialFocusRef={nameField} labelledBy={titleId}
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
    </div>
  )
}

function LoadoutPresetDetail({ preset, editor }: { preset: LoadoutPreset; editor: LoadoutEditorDraft }): React.JSX.Element {
  const t = useT()
  const equippedItems = useGameStore(state => state.combat?.equipment)
  const learnedAbilityIds = useGameStore(state => state.combat?.learnedAbilityIds)
  const abilityExperiences = useGameStore(state => state.combat?.abilityExperiences)
  const equipment = useGameStore(state => state.equipment)
  const items = useGameStore(state => state.items)
  const abilities = useGameStore(state => state.abilities)
  const inventory = useGameStore(state => state.inventory)
  const unlockedTraits = useGameStore(state => state.stats.unlockedTraits)
  const realm = useGameStore(state => state.stats.realmLevel)
  const locked = useSocialStore(selectPartyLoadoutLocked)
  const { name, saving } = editor
  const draft = editor.config ?? preset.config
  const setDraft = (change: LoadoutPresetConfig | ((current: LoadoutPresetConfig) => LoadoutPresetConfig)) =>
    updateEditor(editor.key, current => current.saving ? current : ({
      ...current, config: typeof change === 'function' ? change(current.config ?? preset.config) : change,
    }))
  const [target, setTarget] = useState<Target | null>(null)
  const entries = useGameStore(state => target?.kind === 'equipment' ? state.queue.entries : EMPTY_QUEUE_ENTRIES)
  const [editingTrigger, setEditingTrigger] = useState<string | null>(null)
  const [bar, setBar] = useState<AutoUseBarType>('combat')
  const [applying, setApplying] = useState(false)
  const [confirmApplyOpen, setConfirmApplyOpen] = useState(false)
  const busy = saving || applying
  const equipmentById = useMemo(() => new Map(equipment.map(item => [item.equipmentId, item])), [equipment])
  const itemById = useMemo(() => new Map(items.map(item => [item.itemId, item])), [items])
  const abilityById = useMemo(() => new Map(abilities.map(ability => [ability.abilityId, ability])), [abilities])
  const amountById = useMemo(() => {
    const map = new Map<string, number>()
    inventory.forEach(row => map.set(row.itemId, (map.get(row.itemId) ?? 0) + row.amount))
    return map
  }, [inventory])
  const variantAmountByKey = useMemo(() => {
    const map = new Map<string, number>()
    inventory.forEach(row => {
      const key = `${row.itemId}#${parseEnhancementVariant(row.variant)}`
      map.set(key, (map.get(key) ?? 0) + row.amount)
    })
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
    const lockedCounts = getOccupiedEquipmentCounts(undefined, liveState.queue.entries)
    const captured = captureCurrentLoadoutPresetConfig({
      combat: liveState.combat,
      equipmentById,
      autoUseSlots: liveState.queue.autoUseSlots,
      traitIds: liveState.stats.traitIds ?? EMPTY_TRAITS,
      abilitySlotCount: COMBAT_ABILITY_SLOT_COUNT,
      availableEquipmentQuantity: (itemId, enhancementLevel) => {
        const key = `${itemId}#${enhancementLevel}`
        return (variantAmountByKey.get(key) ?? 0) - (lockedCounts.get(key) ?? 0)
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
  const levelFor = (id: string) => learnedAbilityLevel(abilityExperiences, id)
  const slots = Array.from({ length: Math.max(COMBAT_ABILITY_SLOT_COUNT, draft.abilitySlots.length) }, (_, i) => draft.abilitySlots[i] ?? null)
  const spent = draft.traitIds.reduce((sum, id) => sum + (TRAIT_DEFINITIONS[id]?.cost ?? 0), 0)
  const capacity = calculateTraitCapacity(realm)
  const hasTalismanTrait = draft.traitIds.includes('trait.fufatianming')
  const closePicker = () => setTarget(null)
  const gearSlots = (Object.keys(GEAR_LABELS) as DisplayGearSlot[]).filter(slot => equipment.some(item => visibleSlot(item.slot) === slot)
    || draft.equipment.some(item => visibleSlot(item.slot) === slot))
  const pickGear = target?.kind === 'equipment' ? draft.equipment.find(item => visibleSlot(item.slot) === target.slot) : undefined
  const pickItem = target?.kind === 'consumable' ? draft.autoUseSlots.find(slot => sameSlot(slot, target.slot)) : undefined
  const pickAbility = target?.kind === 'ability' ? slots[target.index] : null
  const labelForGear = (slot: DisplayGearSlot) => t(`app.equipmentPanel.${GEAR_LABELS[slot]}`)
  const abilityLabel = (i: number) => i === 0 ? t('app.combatPanel.slotInternal') : t('app.combatPanel.slotSpell', { n: i })
  const conditionFor = (id: string) => id.startsWith('item.') ? draft.consumableTriggers?.[id] : draft.abilityTriggers?.[id]
  const setCondition = (id: string, condition: CombatTrigger[] | undefined) => {
    const key = id.startsWith('item.') ? 'consumableTriggers' : 'abilityTriggers'
    setDraft(previous => {
      const map = { ...previous[key] }
      if (condition === undefined) delete map[id]
      else map[id] = condition
      return { ...previous, [key]: map }
    })
  }
  const pickerItems = useMemo<ItemPickerEntry[]>(() => {
    if (target?.kind === 'equipment') {
      const locked = getOccupiedEquipmentCounts(undefined, entries)
      return inventory.flatMap(entry => {
        const def = equipmentById.get(entry.itemId)
        const level = parseEnhancementVariant(entry.variant)
        const wearing = equippedItems?.some(item => item.itemId === entry.itemId && item.enhancementLevel === level)
        const amount = entry.amount - (locked.get(`${entry.itemId}#${level}`) ?? 0)
        if (!def || visibleSlot(def.slot) !== target.slot || amount <= 0 || (!wearing && (realm ?? 1) < (def.level ?? 1))) return []
        const localizedName = resolveAssetName(t, entry.itemId, def.name, entry.name)
        return [{ ...entry, name: localizedName, amount, description: def.description ?? '', category: resolveItemCategoryLabel(resolveItemSubCategory(entry.itemId, itemById.get(entry.itemId), def), t),
          tier: def.tier, enhancementLevel: level, equipmentDefinition: def, definition: itemById.get(entry.itemId) }]
      })
    }
    if (target?.kind !== 'consumable') return []
    return items.flatMap(item => item.category === 'consumable' && item.usableBars.includes(target.slot.actionType)
      && (target.slot.group === 'general' || (item.subCategory === 'pill' && !item.isContinuous)) && (amountById.get(item.itemId) ?? 0) > 0
      ? [{ itemId: item.itemId, name: resolveAssetName(t, item.itemId, item.name), amount: amountById.get(item.itemId)!, tier: item.tier,
        description: item.description, category: resolveItemCategoryLabel(resolveItemSubCategory(item.itemId, item), t), definition: item }] : [])
  }, [target, entries, inventory, equipmentById, equippedItems, realm, itemById, items, amountById, t])
  const slotButton = (key: string, label: string, id: string | null, onClick: (anchor: HTMLElement) => void, level?: number, enhancement = 0) => {
    const item = id ? itemById.get(id) : undefined
    const equip = id ? equipmentById.get(id) : undefined
    const ability = id ? abilityById.get(id) : undefined
    const title = !id ? t('app.loadout.emptySlot') : ability ? resolveLocalizedEntityName(t, 'ability', id, ability.name)
      : resolveAssetName(t, id, equip?.name, item?.name)
    const metadata = id ? resolveCatalogItemMetadata(id, { itemDefinition: item, equipmentDefinition: equip, t }) : null
    const button = <button aria-label={`${label}：${title}`} className="loadout-preset-slot" disabled={busy} onClick={event => onClick(event.currentTarget)} type="button">
      {id && metadata ? <ItemTile category={ability ? label : resolveItemCategoryLabel(resolveItemSubCategory(id, item, equip), t)} className="inventory-cell" itemId={id}
        enhancementLevel={enhancement} level={level ?? metadata.level} name={title} rarity={ability ? (ability.discipline === 'internal' ? 'emperor' : 'mystic') : metadata.rarity} />
        : <span className="item-tile loadout-preset-slot-empty">{t('app.loadout.emptySlot')}</span>}
      <small>{label}</small>
    </button>
    if (id && ability) return <EffectTooltipTarget asideCards={resolveAbilityAsideCards(ability, abilityExperiences?.[id], 'qi', levelFor(id))}
      content={describeAbility(ability, levelFor(id))} key={key} tabIndex={-1}>{button}</EffectTooltipTarget>
    return id && metadata ? <ItemTooltipTarget key={key} definition={item} enhancementLevel={enhancement}
      equipmentDefinition={equip} itemId={id} metadata={metadata}>{button}</ItemTooltipTarget> : <span key={key}>{button}</span>
  }

  function chooseItem(id: string | null, entry?: ItemPickerEntry | null) {
    if (!target || target.kind === 'ability') return
    if (target.kind === 'equipment') {
      const actualSlot = entry?.equipmentDefinition?.slot
      const rest = draft.equipment.filter(item => visibleSlot(item.slot) !== target.slot
        && !(actualSlot === 'two-hand' && item.slot === 'off-hand') && !(actualSlot === 'off-hand' && item.slot === 'two-hand'))
      setDraft({ ...draft, equipment: id && actualSlot ? [...rest, { slot: actualSlot, itemId: id, enhancementLevel: entry?.enhancementLevel ?? 0 }] : rest })
    } else {
      const def = id ? itemById.get(id) : undefined
      const unique = def?.uniqueEffectType ?? 0
      // 同物品多槽上限与独特效果互斥按物品栏域（actionType）独立计数，跨栏互不顶替
      const remaining = draft.autoUseSlots.filter(slot => !sameSlot(slot, target.slot)
        && (!unique || slot.actionType !== target.slot.actionType || itemById.get(slot.itemId)?.uniqueEffectType !== unique))
      const oldCopies = remaining.filter(slot => slot.actionType === target.slot.actionType && slot.itemId === id)
      const evicted = new Set(oldCopies.slice(0, Math.max(0, oldCopies.length + 1 - Math.max(1, def?.stackableSlotCount ?? 0))))
      setDraft({ ...draft, autoUseSlots: id ? [...remaining.filter(slot => !evicted.has(slot)), { ...target.slot, itemId: id, quantity: 1, enabled: true }] : remaining,
        abilitySlots: id ? slots.map(ability => ability === id ? null : ability) : slots })
    }
  }

  const triggerDefaults = editingTrigger ? itemById.get(editingTrigger)?.triggers ?? abilityById.get(editingTrigger)?.defaultTriggers : undefined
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
        <button
          className="ghost-button"
          disabled={busy || locked || hasUnsavedChanges}
          onClick={() => {
            closePicker()
            setConfirmApplyOpen(true)
          }}
          title={applyDisabledReason}
          type="button"
        >
          {t('app.loadout.applyThis')}
        </button>
      </div>
      <div className="insight-pill-group">
        <h4 className="insight-pill-group-title">{t('insight.combat.loadoutAbilities')}</h4>
        <div className="abilities-learned-grid">{slots.map((id, index) => slotButton(`ability:${index}`, abilityLabel(index), id,
          anchor => setTarget({ kind: 'ability', index, anchor }), id ? levelFor(id) : undefined))}</div>
      </div>
      <div className="insight-pill-group">
        <h4 className="insight-pill-group-title">{t('insight.combat.loadoutEquipment')}</h4>
        <div className="abilities-learned-grid">{gearSlots.map(slot => {
          const equipped = draft.equipment.find(item => visibleSlot(item.slot) === slot)
          return slotButton(slot, labelForGear(slot), equipped?.itemId ?? null, anchor => setTarget({ kind: 'equipment', slot, anchor }), undefined, equipped?.enhancementLevel)
        })}</div>
      </div>
      <div className="insight-pill-group">
        <div className="loadout-preset-toolbar"><h4 className="insight-pill-group-title">{t('insight.combat.loadoutTraits')}</h4>
          <FloatingPopover disabled={busy} interactive placement="bottom-start" trigger="click" content={
            <div className="wasm-sim-trait-popover"><TraitSelectionList
              empty={<p className="nearby-empty">{t('app.loadout.emptySlot')}</p>}
              choices={(unlockedTraits ?? []).flatMap(trait => {
                const def = TRAIT_DEFINITIONS[trait.id]
                if (!def) return []
                const isEquipped = draft.traitIds.includes(trait.id)
                return [{ def, level: trait.level, isEquipped, disabled: !isEquipped && spent + def.cost > capacity }]
              })} onToggle={id => {
                const traitIds = draft.traitIds.includes(id) ? draft.traitIds.filter(old => old !== id) : [...draft.traitIds, id]
                setDraft({ ...draft, traitIds, abilitySlots: traitIds.includes('trait.fufatianming') ? slots : slots.map(slot => slot?.startsWith('item.') ? null : slot) })
              }} /></div>}>
            <button className="ghost-button" disabled={busy} type="button">{t('app.loadout.editTraits')} · {spent}/{capacity}</button>
          </FloatingPopover>
        </div>
        <div className="insight-traits-bar-list">{draft.traitIds.map(id => TRAIT_DEFINITIONS[id] && <TraitBarItem def={TRAIT_DEFINITIONS[id]}
          isEquipped key={id} level={unlockedTraits?.find(trait => trait.id === id)?.level} mode="codex" />)}</div>
      </div>
      <div className="insight-pill-group">
        <div className="loadout-preset-toolbar"><h4 className="insight-pill-group-title">{t('app.combatPanel.consumablesGroup')}</h4>
          <DropdownSelect disabled={busy} label={t('app.action.autoUseLabel')} onSelect={value => { closePicker(); setBar(value as AutoUseBarType) }}
            options={AUTO_USE_BARS.map(id => ({ id, label: autoUseBarLabel(id) }))} value={bar} /></div>
        {(bar === 'combat' ? ['potion', 'general'] as const : ['general'] as const).map(group => (
          <div className="loadout-preset-consumables" key={group}>
            {bar === 'combat' && <small>{t(group === 'potion' ? 'app.combatPanel.consumablesGroup' : 'app.combatPanel.generalGroup')}</small>}
            <div className="abilities-learned-grid">{Array.from({ length: bar === 'combat' ? AUTO_USE_BAR_SLOT_COUNT.combat / 2 : AUTO_USE_BAR_SLOT_COUNT[bar] }, (_, slotIndex) => {
              const slot = { actionType: bar, slotIndex, group }
              const binding = draft.autoUseSlots.find(entry => sameSlot(entry, slot))
              return slotButton(`${bar}:${group}:${slotIndex}`, `${slotIndex + 1}`, binding?.itemId ?? null,
                anchor => setTarget({ kind: 'consumable', slot, anchor }))
            })}</div>
          </div>
        ))}
      </div>
      {target?.kind === 'ability' && <AbilityGridPicker abilities={abilities.filter(ability => learnedAbilityIds?.includes(ability.abilityId))}
        abilityExperiences={abilityExperiences} anchor={target.anchor} itemAmountFor={id => amountById.get(id) ?? 0} levelFor={levelFor}
        onClose={closePicker} onSelect={id => setDraft({ ...draft, abilitySlots: slots.map((old, index) => index === target.index ? id : old === id ? null : old),
          autoUseSlots: id ? draft.autoUseSlots.filter(slot => slot.itemId !== id) : draft.autoUseSlots })} open slotIndex={target.index}
        talismanItems={hasTalismanTrait ? items.filter(item => item.subCategory === 'talisman' && !item.isContinuous && !item.durable && item.usableBars.includes('combat')) : undefined}
        title={abilityLabel(target.index)} value={pickAbility}
        onEditCondition={pickAbility && target.index > 0 ? () => { setEditingTrigger(pickAbility); closePicker() } : undefined}
        triggerCount={pickAbility ? conditionFor(pickAbility)?.length : undefined} />}
      {target && target.kind !== 'ability' && <ItemGridPicker anchor={target.anchor} items={pickerItems} onClose={closePicker} onSelect={chooseItem} open
        title={target.kind === 'equipment' ? labelForGear(target.slot) : t('app.action.autoUseLabel')}
        value={pickGear ? itemPickerEntryKey(pickGear.itemId, variant(pickGear.enhancementLevel)) : pickItem?.itemId ?? null}
        onEditCondition={pickItem ? () => { setEditingTrigger(pickItem.itemId); closePicker() } : undefined}
        triggerCount={pickItem ? conditionFor(pickItem.itemId)?.length : undefined} />}
      {editingTrigger && <CombatTriggerEditor open onClose={() => setEditingTrigger(null)} title={resolveAssetName(t, editingTrigger)}
        initialTriggers={conditionFor(editingTrigger) ?? triggerDefaults ?? []} defaultTriggers={triggerDefaults}
        onUseDefaults={() => setCondition(editingTrigger, undefined)} onSave={triggers => setCondition(editingTrigger, triggers ?? [])} />}
      <ConfirmDialog
        confirmLabel={t('app.loadout.applyThis')}
        description={t('app.loadout.applyConfirmDescription')}
        onClose={() => setConfirmApplyOpen(false)}
        onConfirm={handleApplyPreset}
        open={confirmApplyOpen}
        title={t('app.loadout.applyConfirmTitle', { name: preset.name })}
      />
    </section>
  )
}
