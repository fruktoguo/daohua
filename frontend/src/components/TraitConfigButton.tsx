import { useId, useRef, useState } from 'react'
import { hintSkillChange } from './SkillHints'
import { useGameStore } from '../game/gameStore'
import type { SkillContext } from '../game/operationHints'
import { findMutuallyExclusiveTrait, formatTraitDescription, summarizeTraitEffects, type TraitMeta } from '../game/combatConstants'
import { resolveLocalizedEntityName } from '../game/entityNames'
import { matchesTraitTags, normalizeTraitTagFilter, traitMainTagLabel, traitSecondaryTagLabel } from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { useT } from '../i18n'
import { Modal } from './Modal'
import { TraitBarItem } from './TraitBarItem'
import { ValueText } from './ValueText'
import '../styles/trait-config.css'

type Choice = { def: TraitMeta; level: number; exp?: number }
interface Props {
  readLoadout: () => SkillContext
  choices: readonly Choice[]
  equippedIds: readonly string[]
  capacity: number
  sandbox?: boolean
  disabled?: boolean
  onSave: (ids: string[]) => void | Promise<boolean>
}

/** 每次打开从当前装配创建草稿，关闭时丢弃未提交的选择。 */
export function TraitConfigButton(props: Props) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return <>
    <button ref={button} className="ghost-button trait-config-button" type="button" disabled={props.disabled} onClick={() => setOpen(true)}>
      {t('insight.traits.modifyBtn')}
    </button>
    {open && <TraitConfigModal {...props} onSave={async traits => {
      const before = props.readLoadout()
      if (await props.onSave(traits) === false) return false
      hintSkillChange(before, { ...before, traits }, useGameStore.getState().abilities, button.current)
      return true
    }} onClose={() => setOpen(false)} />}
  </>
}

function TraitConfigModal({ choices, equippedIds, capacity, disabled, sandbox, onSave, onClose }: Props & { onClose: () => void }) {
  const t = useT()
  const titleId = useId()
  const catalog = useTraitCatalogValue(true, true)
  const [query, setQuery] = useState('')
  const [main, setMain] = useState('all')
  const [secondary, setSecondary] = useState('all')
  const [showSummary, setShowSummary] = useState(false)
  const [draft, setDraft] = useState(() => [...equippedIds])
  const [saving, setSaving] = useState(false)
  const { mainTag, secondaryTag } = normalizeTraitTagFilter(catalog, main, secondary)
  const keyword = query.trim().toLowerCase()
  const name = (def: TraitMeta) => resolveLocalizedEntityName(t, 'trait', def.id, def.name)
  const filtered = choices.filter(({ def, level }) => {
    const tagged = catalog?.byId.get(def.id)
    if (!matchesTraitTags(tagged ?? {}, mainTag, secondaryTag)) return false
    return !keyword || name(def).toLowerCase().includes(keyword)
      || (formatTraitDescription(def.id, level) || def.description).toLowerCase().includes(keyword)
  })
  const equipped = choices.filter(({ def }) => draft.includes(def.id))
  const spent = equipped.reduce((sum, { def }) => sum + def.cost, 0)
  const changed = draft.length !== equippedIds.length || draft.some(id => !equippedIds.includes(id))
  const canSave = changed && !disabled && !saving && (sandbox || spent <= capacity)
  async function save() {
    if (!canSave) return
    setSaving(true)
    try {
      if (await onSave(draft) !== false) onClose()
    } finally {
      setSaving(false)
    }
  }
  function onToggle(id: string) {
    setDraft(ids => ids.includes(id) ? ids.filter(old => old !== id) : [...ids, id])
  }
  const summary = summarizeTraitEffects(equipped)
  const row = (choice: Choice) => {
    const { id, cost } = choice.def
    const active = draft.includes(id)
    const blocked = !active && ((!sandbox && spent + cost > capacity) || findMutuallyExclusiveTrait(draft, id) !== null)
    return <TraitBarItem key={id} {...choice} mode="insight" isEquipped={active} disabled={disabled || saving || blocked}
      actionLabel={active ? t('insight.traits.unequipBtn') : t('insight.traits.equipBtn')} onToggleTrait={onToggle} />
  }
  return <Modal open size="large" className="trait-config" labelledBy={titleId} onClose={onClose} dismissible={!saving}>
    <header>
      <h2 id={titleId}>{t('insight.traits.modifyBtn')}</h2>
      <strong className={spent > capacity ? 'tone-danger' : 'tone-gold'}>{spent} / {capacity} {t('insight.traits.pointUnit')}</strong>
      {spent <= capacity && <small>{t('insight.traits.remainLabel', { count: capacity - spent })}</small>}
    </header>
    <div className="trait-config-body">
      <section className={`trait-config-current ${showSummary ? 'show-summary' : ''}`}>
        <div className="insight-sub-tabs">
          <button type="button" className={`insight-sub-tab-btn ${showSummary ? '' : 'active'}`}
            aria-pressed={!showSummary} onClick={() => setShowSummary(false)}>{t('insight.traits.equipped')} · {equipped.length}</button>
          <button type="button" className={`insight-sub-tab-btn ${showSummary ? 'active' : ''}`}
            aria-pressed={showSummary} onClick={() => setShowSummary(true)}>{t('insight.traits.summary')}</button>
        </div>
        <h3>{t('insight.traits.equippedListTitle')} · {equipped.length}</h3>
        <div className="trait-config-grid">
          {equipped.length ? equipped.map(row) : <small>{t('insight.traits.noneEquippedTip')}</small>}
        </div>
        <h3>{t('insight.traits.summary')}</h3>
        <div className="trait-config-effects" aria-live="polite">
          {summary.modifiers.map(text => <span key={text}><ValueText text={text} /></span>)}
          {summary.mechanisms.map(def => <span className="tone-gold" key={def.id}>{name(def)}</span>)}
          {!summary.modifiers.length && !summary.mechanisms.length && '—'}
        </div>
      </section>
      <section className="trait-config-library">
        <h3>{t('insight.traits.list')} · {filtered.length}/{choices.length}</h3>
        <div className="trait-config-tools" role="group" aria-label={t('insight.traits.filterAria')}>
          <input type="search" value={query} placeholder={t('insight.traits.search')} aria-label={t('insight.traits.search')}
            onChange={event => setQuery(event.target.value)} />
          <button className="ghost-button" type="button" disabled={!query && mainTag === 'all' && secondaryTag === 'all'}
            onClick={() => { setQuery(''); setMain('all'); setSecondary('all') }}>{t('insight.traits.resetFilterBtn')}</button>
          <label>{t('app.traitTags.mainLabel')}
            <select className="filter-grade-select" disabled={!catalog} value={mainTag} onChange={event => setMain(event.target.value)}>
              <option value="all">{t('insight.traits.filterAll')}</option>
              {catalog?.activeMainTagIds.map(id => <option key={id} value={id}>{traitMainTagLabel(t, id)}</option>)}
            </select>
          </label>
          <label>{t('app.traitTags.secondaryLabel')}
            <select className="filter-grade-select" disabled={!catalog} value={secondaryTag} onChange={event => setSecondary(event.target.value)}>
              <option value="all">{t('insight.traits.filterAll')}</option>
              {catalog?.secondaryTags.map(tag => <option key={tag.id} value={tag.id}>{traitSecondaryTagLabel(t, tag)}</option>)}
            </select>
          </label>
        </div>
        <div className="trait-config-grid" key={`${keyword}:${mainTag}:${secondaryTag}`}>
          {filtered.map(row)}
          {!filtered.length && <small>{choices.length ? t('insight.traits.noMatchedTip') : t('insight.traits.noneUnlockedTip')}</small>}
        </div>
      </section>
    </div>
    <footer className="trait-config-actions">
      <button className="ghost-button" type="button" disabled={saving} onClick={onClose}>{t('common.cancel')}</button>
      <button type="button" disabled={!canSave} onClick={save}>{t('insight.traits.saveBtn')}</button>
    </footer>
  </Modal>
}
