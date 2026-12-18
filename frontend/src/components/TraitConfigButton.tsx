import { useId, useState } from 'react'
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
  choices: readonly Choice[]
  equippedIds: readonly string[]
  spent: number
  capacity: number
  sandbox?: boolean
  disabled?: boolean
  onToggle: (id: string, cost: number) => void
}

/** 选择始终由调用处持有，关闭弹窗只清空搜索和筛选。 */
export function TraitConfigButton(props: Props) {
  const t = useT()
  const [open, setOpen] = useState(false)
  return <>
    <button className="ghost-button trait-config-button" type="button" disabled={props.disabled} onClick={() => setOpen(true)}>
      {t('insight.traits.modifyBtn')}
    </button>
    {open && <TraitConfigModal {...props} onClose={() => setOpen(false)} />}
  </>
}

function TraitConfigModal({ choices, equippedIds, spent, capacity, disabled, sandbox, onToggle, onClose }: Props & { onClose: () => void }) {
  const t = useT()
  const titleId = useId()
  const catalog = useTraitCatalogValue(true, true)
  const [query, setQuery] = useState('')
  const [main, setMain] = useState('all')
  const [secondary, setSecondary] = useState('all')
  const [showSummary, setShowSummary] = useState(false)
  const { mainTag, secondaryTag } = normalizeTraitTagFilter(catalog, main, secondary)
  const keyword = query.trim().toLowerCase()
  const name = (def: TraitMeta) => resolveLocalizedEntityName(t, 'trait', def.id, def.name)
  const filtered = choices.filter(({ def, level }) => {
    const tagged = catalog?.byId.get(def.id)
    if (!matchesTraitTags(tagged ?? {}, mainTag, secondaryTag)) return false
    return !keyword || name(def).toLowerCase().includes(keyword)
      || (formatTraitDescription(def.id, level) || def.description).toLowerCase().includes(keyword)
  })
  const equipped = choices.filter(({ def }) => equippedIds.includes(def.id))
  const summary = summarizeTraitEffects(equipped)
  const row = (choice: Choice) => {
    const { id, cost } = choice.def
    const active = equippedIds.includes(id)
    const blocked = !active && ((!sandbox && spent + cost > capacity) || findMutuallyExclusiveTrait(equippedIds, id) !== null)
    return <TraitBarItem key={id} {...choice} mode="insight" isEquipped={active} disabled={disabled || blocked}
      actionLabel={active ? t('insight.traits.unequipBtn') : t('insight.traits.equipBtn')} onToggleTrait={onToggle} />
  }
  return <Modal open size="large" className="trait-config" labelledBy={titleId} onClose={onClose}>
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
  </Modal>
}
