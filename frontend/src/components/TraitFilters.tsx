import { useState } from 'react'
import { normalizeTraitTagFilter, traitMainTagLabel, traitSecondaryTagLabel, type TraitCatalog } from '../game/traitCatalog'
import { useT } from '../i18n'
import '../styles/trait-config.css'

/** 配置与觉醒共享目录标签和搜索条件，配置只列出可用特质。 */
export function useTraitFilters(catalog: TraitCatalog | null) {
  const [query, setQuery] = useState('')
  const [main, setMain] = useState('all')
  const [secondary, setSecondary] = useState('all')
  const [state, setState] = useState('all')
  const { mainTag, secondaryTag } = normalizeTraitTagFilter(catalog, main, secondary)
  return { catalog, query, setQuery, mainTag, setMain, secondaryTag, setSecondary, state, setState, keyword: query.trim().toLowerCase() }
}

export function TraitFilters({ filters, showState }: { filters: ReturnType<typeof useTraitFilters>; showState?: boolean }) {
  const t = useT()
  const { catalog, query, setQuery, mainTag, setMain, secondaryTag, setSecondary, state, setState } = filters
  return <div className="trait-config-tools" role="group" aria-label={t('insight.traits.filterAria')}>
    <input type="search" value={query} placeholder={t('insight.traits.search')} aria-label={t('insight.traits.search')}
      onChange={event => setQuery(event.target.value)} />
    <button className="ghost-button" type="button" disabled={!query && mainTag === 'all' && secondaryTag === 'all' && state === 'all'}
      onClick={() => { setQuery(''); setMain('all'); setSecondary('all'); setState('all') }}>{t('insight.traits.resetFilterBtn')}</button>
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
    {showState && <label>{t('app.awakeningChoice.state')}
      <select className="filter-grade-select" value={state} onChange={event => setState(event.target.value)}>
        <option value="all">{t('insight.traits.filterAll')}</option>
        <option value="awakened">{t('app.awakeningChoice.awakened')}</option>
        <option value="locked">{t('app.awakeningChoice.locked')}</option>
      </select>
    </label>}
  </div>
}
