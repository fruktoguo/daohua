import { isFabao } from '../game/fabaoAssets'
import { availableFabaoEntries, findItemInCatalog, getOccupiedEquipmentCounts } from '../game/ids'
import { resolveAssetName } from '../game/entityNames'
import { dismissHoverPopovers } from './FloatingPopover'
import { Modal } from './Modal'
import { useId, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { fabaoConfig } from '../game/loadoutPresets'
import { resolvePlayerActorId, useAvatarStore } from '../game/avatarStore'
import { CharacterAvatar } from './CharacterAvatar'
import type { ExpeditionProgress, FabaoConfig, FabaoResources } from '../game/types'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
import { ItemIcon, ItemReference } from './ItemDisplay'
import { ItemGridPicker, itemPickerEntryKey, ItemUseSlot } from './ItemGridPicker'
import { UnitNumber } from './UnitNumber'
import '../styles/fabao.css'

export function FabaoMeters({ state, showItem = true }: { state: FabaoResources; showItem?: boolean }) {
  const t = useT()
  const yuanying = useGameStore(s => (s.stats.realmLevel ?? 1) >= 55)
  return <div className="fabao-line">
    <strong>{t(yuanying ? 'insight.fabao.yuanying' : 'insight.fabao.jindan')} <UnitNumber value={state.jindanMana} /> / <UnitNumber value={state.maxJindanMana} /></strong>
    <span>{showItem && state.fabaoItemId ? <ItemReference itemId={state.fabaoItemId} enhancementLevel={state.fabaoEnhancementLevel} /> : t('insight.fabao.stored')} <UnitNumber value={state.fabaoMana} />
      {state.maxFabaoMana > 0 && <> / <UnitNumber value={state.maxFabaoMana} /></>}</span>
  </div>
}

export function JindanStorage() {
  const state = useGameStore(s => s.fabao)
  return state?.maxJindanMana ? <FabaoMeters state={state} /> : null
}

export function SummonStrip({ expedition }: { expedition: ExpeditionProgress }) {
  const actorId = useAvatarStore(s => resolvePlayerActorId(s.avatarId))
  const visual = useGameStore(s => s.visual)
  const friends = [
    ...(expedition.playerSummons ?? []).map(unit => ({ unit, owner: actorId, visual })),
    ...(expedition.allies ?? []).filter(a => a.memberIndex !== expedition.selfIndex)
      .flatMap(a => (a.summons ?? []).map(unit => ({ unit, owner: resolvePlayerActorId(a.avatar), visual: null }))),
  ]
  const enemies = (expedition.enemies ?? []).flatMap(e => (e.summons ?? []).map(unit => ({ unit, owner: e.enemyId, visual: e.visual })))
  if (!friends.length && !enemies.length) return null
  return <div className="fabao-line summon-strip">
    {[...friends, ...enemies].map(({ unit, owner, visual }, i) => <span key={unit.id} className={i < friends.length ? 'ally' : 'enemy'}>
      {unit.sourceId === 'item.fabao-sanshengjing'
        ? <CharacterAvatar actorId={owner} visual={visual} role={i < friends.length ? 'player' : 'enemy'} isFlipped={i >= friends.length} style={{ width: 24, height: 24 }} />
        : <ItemIcon itemId={unit.sourceId} size={16} />}{unit.name}
      <UnitNumber value={unit.hitpoints} /> / <UnitNumber value={unit.maxHitpoints} />
      {unit.shield > 0 && <> +<UnitNumber value={unit.shield} /></>}
      <small>{Math.max(0, Math.ceil(unit.expiresAtSeconds - (expedition.battleElapsedSeconds ?? 0)))}s</small>
    </span>)}
  </div>
}

type Conditions = Pick<FabaoConfig, 'fabaoEnabled' | 'jindanThreshold' | 'fabaoThreshold'>

function FabaoConditions({ config, title, onClose, onConfirm }: {
  config: FabaoConfig; title: string; onClose: () => void; onConfirm: (change: Conditions) => void
}) {
  const t = useT()
  const titleId = useId()
  const [draft, setDraft] = useState<Conditions>(() => ({ fabaoEnabled: config.fabaoEnabled,
    jindanThreshold: config.jindanThreshold, fabaoThreshold: config.fabaoThreshold }))
  const threshold = (key: 'jindanThreshold' | 'fabaoThreshold', label: string, initial: number) => (
    <div className="setting-row">
      <label><input type="checkbox" checked={draft[key] >= 0}
        onChange={e => setDraft({ ...draft, [key]: e.target.checked ? initial : -1 })} /> {label}</label>
      {draft[key] >= 0 && <span><input type="number" min={0} max={100} value={draft[key]} aria-label={label}
        onFocus={e => e.target.select()} onChange={e => setDraft({ ...draft, [key]: Math.min(100, Math.max(0, Number(e.target.value))) })} />%</span>}
    </div>
  )
  return <Modal open labelledBy={titleId} size="small" onClose={onClose}>
    <div className="loadout-preset-page fabao-conditions">
      <h2 id={titleId}>{title}</h2>
      <label className="setting-row"><span><input type="checkbox" checked={draft.fabaoEnabled}
        onChange={e => setDraft({ ...draft, fabaoEnabled: e.target.checked })} /> {t('insight.fabao.auto')}</span></label>
      {threshold('jindanThreshold', t('insight.fabao.refill'), 50)}
      {threshold('fabaoThreshold', t('insight.fabao.charge'), 60)}
      <div className="fabao-line">
        <button className="confirm-primary" type="button" onClick={() => onConfirm(draft)}>{t('common.confirm')}</button>
        <button className="ghost-button" type="button" onClick={onClose}>{t('common.cancel')}</button>
      </div>
    </div>
  </Modal>
}

export function FabaoEditor({ config, disabled, simulation, equipmentOnly, resources, onChange }: {
  config: FabaoConfig; disabled?: boolean; simulation?: boolean; equipmentOnly?: boolean
  resources?: FabaoResources; onChange: (value: FabaoConfig) => void
}) {
  const t = useT()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [editing, setEditing] = useState(false)
  const catalog = useGameStore(s => s.items)
  const inventory = useGameStore(s => anchor && !simulation ? s.inventory : null)
  const locked = useGameStore(s => anchor && !simulation ? getOccupiedEquipmentCounts(undefined, s.queue.entries) : null)
  const update = (change: Partial<FabaoConfig>) => onChange({ ...fabaoConfig(config), ...change })
  const selected = config.fabaoItemId ? findItemInCatalog(catalog, config.fabaoItemId) : undefined
  const label = t('app.equipmentPanel.slotFabao')
  const name = selected ? resolveAssetName(t, selected.itemId, selected.name) : label
  const title = t('app.combatPanel.triggerEditorTitle', { name })
  const openConditions = equipmentOnly || disabled ? undefined : () => {
    dismissHoverPopovers()
    setAnchor(null)
    setEditing(true)
  }
  const count = Number(config.fabaoEnabled) + Number(config.jindanThreshold >= 0) + Number(config.fabaoThreshold >= 0)
  const off = t('combat.simulator.slotDisabled')
  const percent = (value: number) => value >= 0 ? `${value}%` : off
  const mana = resources && resources.maxFabaoMana > 0 ? resources : null
  return <div className="fabao-slot-editor">
    <div className="fabao-slot-stack">
      {selected ? <ItemUseSlot ignoreQuantity disabled={disabled} onClick={e => setAnchor(e.currentTarget)}
        onCondition={anchor || editing ? undefined : openConditions} conditionCount={count}
        extraAsideCards={equipmentOnly ? undefined : [{ title, lines: [
          `${t('insight.fabao.auto')} · ${config.fabaoEnabled ? t('combat.simulator.slotEnabled') : off}`,
          `${t('insight.fabao.refill')} ${percent(config.jindanThreshold)}`,
          `${t('insight.fabao.charge')} ${percent(config.fabaoThreshold)}`,
        ] }]}
        item={{ ...selected, definition: selected, amount: 1, enhancementLevel: config.fabaoEnhancementLevel, name }} />
        : <button type="button" className="equipment-slot-btn is-empty" disabled={disabled}
          onClick={e => setAnchor(e.currentTarget)}><span className="equipment-slot-empty-label">{label}</span></button>}
      {mana && <progress className="fabao-mana" aria-label={t('insight.fabao.stored')}
        max={mana.maxFabaoMana} value={mana.fabaoMana} title={`${mana.fabaoMana} / ${mana.maxFabaoMana}`} />}
    </div>
    {simulation && config.fabaoItemId && <label>{t('app.enhancement.targetLevel')} +
      <input type="number" min={0} max={20} disabled={disabled} value={config.fabaoEnhancementLevel}
        onFocus={e => e.target.select()} onChange={e => update({ fabaoEnhancementLevel: Math.min(20, Math.max(0, Math.floor(Number(e.target.value)))) })} />
    </label>}
    {anchor && !disabled && <ItemGridPicker open anchor={anchor} title={t('insight.fabao.title')} allowEmpty ignoreQuantity={simulation}
      onEditCondition={openConditions} triggerCount={count}
      items={simulation ? catalog.filter(item => isFabao(item.itemId)).map(item => ({ ...item, definition: item, amount: 1 }))
        : inventory && locked ? availableFabaoEntries(catalog, inventory, locked) : []}
      value={itemPickerEntryKey(config.fabaoItemId, !simulation && config.fabaoEnhancementLevel ? `+${config.fabaoEnhancementLevel}` : null) || null}
      onClose={() => setAnchor(null)}
      onSelect={(id, entry) => { update({ fabaoItemId: id ?? '', fabaoEnhancementLevel: entry?.enhancementLevel ?? 0 }); setAnchor(null) }} />}
    {editing && !disabled && <FabaoConditions title={title} config={config} onClose={() => setEditing(false)}
      onConfirm={conditions => { update(conditions); setEditing(false) }} />}
  </div>
}

export function FabaoPanel({ locked, equipmentOnly = false }: { locked: boolean; equipmentOnly?: boolean }) {
  const t = useT()
  // 装备页只读角色本体，战斗详情展示本场储灵。
  const live = useGameStore(s => equipmentOnly ? s.fabao : s.queue.entries[0]?.expedition?.playerFabao ?? s.fabao)
  const [saving, setSaving] = useState(false)
  if (!live || (!equipmentOnly && !live.maxJindanMana)) return null
  const save = (value: FabaoConfig) => {
    setSaving(true)
    if (!gameClient.sendCommand('fabao.configure', value, 0, () => setSaving(false))) setSaving(false)
  }
  return <section className="fabao-panel">
    {!equipmentOnly && <span className="slot-group-label">{t('app.equipmentPanel.slotFabao')}</span>}
    <FabaoEditor equipmentOnly={equipmentOnly} resources={live} config={live} disabled={locked || saving} onChange={save} />
    {!equipmentOnly && <FabaoMeters state={live} showItem={false} />}
  </section>
}
