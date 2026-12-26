import { isFabao } from '../game/fabaoAssets'
import { findItemInCatalog, getOccupiedEquipmentCounts, parseEnhancementVariant } from '../game/ids'
import { resolveAssetName } from '../game/entityNames'
import { useState } from 'react'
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

export function FabaoMeters({ state }: { state: FabaoResources }) {
  const t = useT()
  const yuanying = useGameStore(s => (s.stats.realmLevel ?? 1) >= 55)
  return <div className="fabao-line">
    <strong>{t(yuanying ? 'insight.fabao.yuanying' : 'insight.fabao.jindan')} <UnitNumber value={state.jindanMana} /> / <UnitNumber value={state.maxJindanMana} /></strong>
    <span>{state.fabaoItemId ? <ItemReference itemId={state.fabaoItemId} enhancementLevel={state.fabaoEnhancementLevel} /> : t('insight.fabao.stored')} <UnitNumber value={state.fabaoMana} />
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

export function FabaoEditor({ config, disabled, simulation, slotMode, onChange }: {
  config: FabaoConfig; disabled?: boolean; simulation?: boolean; slotMode?: boolean; onChange: (value: FabaoConfig) => void
}) {
  const t = useT()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const catalog = useGameStore(s => s.items)
  const inventory = useGameStore(s => anchor && !simulation ? s.inventory : null)
  const locked = useGameStore(s => anchor && !simulation ? getOccupiedEquipmentCounts(undefined, s.queue.entries) : null)
  const update = (change: Partial<FabaoConfig>) => onChange({ ...fabaoConfig(config), ...change })
  const threshold = (key: 'jindanThreshold' | 'fabaoThreshold', label: string, initial: number) => (
    <label>
      <input type="checkbox" disabled={disabled} checked={config[key] >= 0}
        onChange={e => update({ [key]: e.target.checked ? initial : -1 })} />
      {label}
      {config[key] >= 0 && <><input type="number" min={0} max={100} disabled={disabled} value={config[key]}
        onFocus={e => e.target.select()} onChange={e => update({ [key]: Math.min(100, Math.max(0, Number(e.target.value))) })} />%</>}
    </label>
  )
  const title = t('insight.fabao.title')
  const selected = slotMode && config.fabaoItemId ? findItemInCatalog(catalog, config.fabaoItemId) : undefined
  const settings = <>
    <label><input type="checkbox" disabled={disabled} checked={config.fabaoEnabled}
      onChange={e => update({ fabaoEnabled: e.target.checked })} />{t('insight.fabao.auto')}</label>
    {threshold('jindanThreshold', t('insight.fabao.refill'), 50)}
    {threshold('fabaoThreshold', t('insight.fabao.charge'), 60)}
  </>
  return <div className={slotMode ? 'fabao-slot-editor' : 'fabao-line'}>
    {selected ? <ItemUseSlot ignoreQuantity disabled={disabled} onClick={e => setAnchor(e.currentTarget)}
      item={{ ...selected, definition: selected, amount: 1, enhancementLevel: config.fabaoEnhancementLevel,
        name: resolveAssetName(t, selected.itemId, selected.name) }} />
      : <button type="button" className={slotMode ? 'equipment-slot-btn is-empty' : 'ghost-button'} disabled={disabled}
        onClick={e => setAnchor(e.currentTarget)}>{slotMode ? <span className="equipment-slot-empty-label">{t('app.equipmentPanel.slotFabao')}</span> : title}</button>}
    {!slotMode && config.fabaoItemId && <ItemReference itemId={config.fabaoItemId} enhancementLevel={config.fabaoEnhancementLevel} />}
    {simulation && config.fabaoItemId && <label>{t('app.enhancement.targetLevel')} +
      <input type="number" min={0} max={20} disabled={disabled} value={config.fabaoEnhancementLevel}
        onFocus={e => e.target.select()} onChange={e => update({ fabaoEnhancementLevel: Math.min(20, Math.max(0, Math.floor(Number(e.target.value)))) })} />
    </label>}
    {slotMode ? <div className="fabao-line">{settings}</div> : settings}
    {anchor && !disabled && <ItemGridPicker open anchor={anchor} title={title} allowEmpty ignoreQuantity={simulation}
      items={catalog.filter(item => isFabao(item.itemId)).flatMap(item => {
        const rows = inventory?.filter(row => row.itemId === item.itemId)
        return (rows?.length ? rows : [{ amount: 0, variant: null }]).map(({ amount, variant }) => {
          const enhancementLevel = parseEnhancementVariant(variant)
          const reserved = locked?.get(`${item.itemId}#${enhancementLevel}`) ?? 0
          return { ...item, definition: item, amount: Math.max(0, amount - reserved), variant, enhancementLevel,
            name: enhancementLevel > 0 ? `${item.name} +${enhancementLevel}` : item.name }
        })
      })} value={itemPickerEntryKey(config.fabaoItemId, !simulation && config.fabaoEnhancementLevel ? `+${config.fabaoEnhancementLevel}` : null) || null} onClose={() => setAnchor(null)}
      onSelect={(id, entry) => { update({ fabaoItemId: id ?? '', fabaoEnhancementLevel: entry?.enhancementLevel ?? 0 }); setAnchor(null) }} />}
  </div>
}

export function FabaoPanel({ locked, slotMode }: { locked: boolean; slotMode?: boolean }) {
  const t = useT()
  // 装备页编辑角色穿戴，不把本场讨伐的独立配装写回角色。
  const live = useGameStore(s => slotMode ? s.fabao : s.queue.entries[0]?.expedition?.playerFabao ?? s.fabao)
  const [draft, setDraft] = useState<FabaoConfig | null>(null)
  const [saving, setSaving] = useState(false)
  if (!live || (!slotMode && !live.maxJindanMana)) return null
  const save = () => {
    if (!draft) return
    setSaving(true)
    if (!gameClient.sendCommand('fabao.configure', draft, 0, ok => {
      setSaving(false)
      if (ok) setDraft(null)
    })) setSaving(false)
  }
  return <section className="fabao-panel">
    {!slotMode && <FabaoMeters state={live} />}
    <div className="fabao-line">
      <FabaoEditor slotMode={slotMode} config={draft ?? live} disabled={locked || saving} onChange={setDraft} />
      {draft && <>
        <button type="button" className="confirm-primary" disabled={locked || saving} onClick={save}>{t('app.loadout.save')}</button>
        <button type="button" className="ghost-button" disabled={saving} onClick={() => setDraft(null)}>{t('insight.fabao.undo')}</button>
      </>}
    </div>
    {slotMode && <FabaoMeters state={live} />}
  </section>
}
