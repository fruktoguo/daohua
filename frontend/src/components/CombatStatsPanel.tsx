import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatDuelBattleRecord, resolveDuelUnitName } from '../game/duelRecordFormatter'
import { resolveEntityName, resolveLocalizedEntityName } from '../game/entityNames'
import { useGameStore } from '../game/gameStore'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { useT } from '../i18n'
import { fetchPlayerDuelRecords } from '../network/apiClient'
import { getSessionGeneration } from '../network/sessionState'
import type { BattleReportCombatant, BattleReportDamageSource, BattleReportHealingSource, DuelBattleRecordDto } from '../game/types'
import { AbilityReference, BuffReference, RichContentSegmentView, TraitReference } from './EntityReference'
import { ItemReference } from './ItemDisplay'
import { UnitNumber } from './UnitNumber'

/**
 * 战斗统计面板 (CombatStatsPanel)
 *
 * 由战斗详情页头部「战斗统计」按钮打开的独立弹窗：
 * 1. 「数据统计」页签：展示当前行动账本的单位级战斗表现（duel.currentReport.combatants）；
 *    「我方/敌方」阵营页签 × 「输出/承伤/减免/治疗」指标页签；
 *    输出与治疗页签的单位行可点击展开，查看按技能/装备/阵盘/特质/符箓等来源拆分的构成明细。
 * 2. 「斗法记录」页签：按需从 `/api/v1/players/{id}/duel-records` 拉取当前行动内最近 20 场
 *    PVP 斗法的紧凑行动记录（单场上限 1000 次行动），并由前端结合本地配表动态拼装为带图元引用的行动流。
 */

/** 伤害/治疗来源的行内引用：按来源键前缀路由到对应实体引用组件（图标 + 图鉴悬浮卡），`$` 固定键走 i18n 纯文本。 */
export const SourceReferenceView = memo(function SourceReferenceView({ sourceKey }: { sourceKey: string }): React.JSX.Element {
  const t = useT()
  if (sourceKey.startsWith('ability.')) return <AbilityReference abilityId={sourceKey} />
  if (sourceKey.startsWith('item.') || sourceKey.startsWith('equipment.')) return <ItemReference itemId={sourceKey} />
  if (sourceKey.startsWith('trait.')) return <TraitReference traitId={sourceKey} />
  if (sourceKey.startsWith('buff.') || sourceKey.startsWith('formation.') || sourceKey.startsWith('ability-buff:')) {
    return <BuffReference buffId={sourceKey} />
  }
  const fixedLabel = sourceKey === '$basic' ? t('combat.stats.sourceBasic')
    : sourceKey === '$reflect' ? t('combat.stats.sourceReflect')
    : sourceKey === '$drain' ? t('combat.stats.sourceDrain')
    : t('combat.stats.sourceOther')
  return <span className="combat-stats-source-fixed">{fixedLabel}</span>
})

type PanelTabKey = 'stats' | 'records'
type MetricKey = 'dealt' | 'taken' | 'mitigated' | 'healing'
type SideKey = 'ally' | 'enemy'

const METRIC_TABS: ReadonlyArray<{ id: MetricKey; labelKey: string }> = [
  { id: 'dealt', labelKey: 'combat.stats.dealt' },
  { id: 'taken', labelKey: 'combat.stats.taken' },
  { id: 'mitigated', labelKey: 'combat.stats.mitigated' },
  { id: 'healing', labelKey: 'combat.stats.healing' },
]

const SIDE_TABS: ReadonlyArray<{ id: SideKey; labelKey: string }> = [
  { id: 'ally', labelKey: 'combat.stats.sideAlly' },
  { id: 'enemy', labelKey: 'combat.stats.sideEnemy' },
]

const EMPTY_COMBATANTS: readonly BattleReportCombatant[] = []

interface ExpandedSourcesCache {
  dealtSourceRows: Array<{ src: BattleReportDamageSource; total: number }>
  dealtRemainder: number
  healingSourceRows: BattleReportHealingSource[]
  healingRemainder: number
}

/** 指标 → 单位的双段数值抽取：前三项为物理/术法，治疗为自动回复/其他。 */
function metricPair(unit: BattleReportCombatant, metric: MetricKey): [number, number] {
  switch (metric) {
    case 'dealt': return [unit.damageDealtPhysical, unit.damageDealtSpell]
    case 'taken': return [unit.damageTakenPhysical, unit.damageTakenSpell]
    case 'mitigated': return [unit.damageMitigatedPhysical, unit.damageMitigatedSpell]
    case 'healing': return [unit.healingRegen, unit.healingOther]
  }
}

function formatOutcomeLabel(record: DuelBattleRecordDto, t: ReturnType<typeof useT>): string {
  const base = (() => {
    switch (record.out) {
      case 0: return t('combat.stats.duelRecordOutcomeRunning')
      case 1: return t('combat.stats.duelRecordOutcomeWin')
      case 2: return t('combat.stats.duelRecordOutcomeLoss')
      default: return t('combat.stats.duelRecordOutcomeDraw')
    }
  })()
  return record.ff ? `${base}·${t('combat.stats.duelRecordOutcomeForfeit')}` : base
}

export const CombatStatsPanel = memo(function CombatStatsPanel(): React.JSX.Element {
  const t = useT()
  const [panelTab, setPanelTab] = useState<PanelTabKey>('stats')
  const [side, setSide] = useState<SideKey>('ally')
  const [metric, setMetric] = useState<MetricKey>('dealt')

  const playerId = useGameStore(state => state.playerId)
  const currentReportId = useGameStore(state => state.duel.currentReport?.reportId ?? '')
  const duelRecordCount = useGameStore(state => state.duel.currentReport?.duelRecordCount ?? 0)
  const rawCombatants = useGameStore(state =>
    panelTab === 'stats' ? (state.duel.currentReport?.combatants ?? EMPTY_COMBATANTS) : EMPTY_COMBATANTS,
  )
  const headPhase = useGameStore(state => state.queue.entries[0]?.expedition?.phase)
  const abilities = useGameStore(state => state.abilities)
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const buffs = useGameStore(state => state.triggerBuffs)
  const traitCatalog = useTraitCatalogValue(panelTab === 'records')

  const [duelRecords, setDuelRecords] = useState<DuelBattleRecordDto[]>([])
  const [selectedDuelId, setSelectedDuelId] = useState<string>('')
  const [recordsLoading, setRecordsLoading] = useState(false)
  const [recordsError, setRecordsError] = useState(false)
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const duelFetchRef = useRef<{ seq: number; ctl: AbortController | null }>({ seq: 0, ctl: null })

  useEffect(() => {
    return () => {
      duelFetchRef.current.seq += 1
      duelFetchRef.current.ctl?.abort()
      duelFetchRef.current.ctl = null
    }
  }, [])

  // 输出/治疗页签的单位行来源明细展开切换；键为单位键，重复点击收起。
  const toggleExpand = useCallback((unitKey: string) => {
    setExpandedKeys(prev => {
      const next = new Set(prev)
      if (next.has(unitKey)) next.delete(unitKey)
      else next.add(unitKey)
      return next
    })
  }, [])

  const isLiveDuel = headPhase === 'duel'
  const badgeCount = Math.max(duelRecordCount, duelRecords.length)

  useEffect(() => {
    duelFetchRef.current.seq += 1
    duelFetchRef.current.ctl?.abort()
    duelFetchRef.current.ctl = null
    setRecordsLoading(false)
    setDuelRecords([])
    setSelectedDuelId('')
    setRecordsError(false)
    setExpandedKeys(new Set())
  }, [currentReportId, playerId])

  const loadDuelRecords = useCallback(async () => {
    if (!playerId) return
    duelFetchRef.current.ctl?.abort()
    const ctl = new AbortController()
    const seq = duelFetchRef.current.seq + 1
    duelFetchRef.current = { seq, ctl }
    const sessionGen = getSessionGeneration()
    const isCurrent = () =>
      duelFetchRef.current.seq === seq && !ctl.signal.aborted && sessionGen === getSessionGeneration()
    setRecordsLoading(true)
    setRecordsError(false)
    try {
      const res = await fetchPlayerDuelRecords(playerId, ctl.signal)
      if (!isCurrent()) return
      setDuelRecords(res.records)
      setSelectedDuelId(prev => (
        prev && res.records.some(r => r.id === prev) ? prev : (res.records[0]?.id ?? '')
      ))
    } catch {
      if (isCurrent()) setRecordsError(true)
    } finally {
      if (isCurrent()) setRecordsLoading(false)
    }
  }, [playerId])

  useEffect(() => {
    if (panelTab !== 'records' || !playerId) {
      duelFetchRef.current.seq += 1
      duelFetchRef.current.ctl?.abort()
      duelFetchRef.current.ctl = null
      return undefined
    }
    void loadDuelRecords()
    return () => {
      duelFetchRef.current.ctl?.abort()
    }
  }, [panelTab, playerId, currentReportId, duelRecordCount, loadDuelRecords])

  const handleManualReloadRecords = useCallback(() => {
    void loadDuelRecords()
  }, [loadDuelRecords])

  const selectedRecord = useMemo(() => {
    if (duelRecords.length === 0) return null
    return duelRecords.find(r => r.id === selectedDuelId) ?? duelRecords[0]
  }, [duelRecords, selectedDuelId])

  const traitsMap = useMemo(
    () => (traitCatalog ? Object.fromEntries(traitCatalog.traits.map(tr => [tr.id, tr])) : undefined),
    [traitCatalog],
  )

  const formattedActions = useMemo(() => {
    if (!selectedRecord) return []
    return formatDuelBattleRecord(selectedRecord, { abilities, items, equipment, buffs, traits: traitsMap }, t)
  }, [selectedRecord, abilities, items, equipment, buffs, traitsMap, t])

  // 只渲染确有结算的单位行（全零注册行不占位）；敌我分侧，不混排。
  const { rows, maxTotal } = useMemo(() => {
    const combatants = rawCombatants.filter(unit =>
      unit.damageDealtPhysical > 0 || unit.damageDealtSpell > 0
      || unit.damageDealtTrue > 0 || unit.damageTakenTrue > 0
      || unit.damageTakenPhysical > 0 || unit.damageTakenSpell > 0
      || unit.damageMitigatedPhysical > 0 || unit.damageMitigatedSpell > 0
      || unit.healingRegen > 0 || unit.healingOther > 0)
    const sideUnits = combatants.filter(unit => side === 'enemy' ? unit.kind === 'monster' : unit.kind !== 'monster')
    const sorted = sideUnits
      .map(unit => ({
        unit,
        first: metricPair(unit, metric)[0],
        second: metricPair(unit, metric)[1],
        third: metric === 'dealt' ? unit.damageDealtTrue : metric === 'taken' ? unit.damageTakenTrue : 0,
      }))
      .filter(row => row.first + row.second + row.third > 0)
      .sort((left, right) => (right.first + right.second + right.third) - (left.first + left.second + left.third))
    const max = sorted.reduce((acc, row) => Math.max(acc, row.first + row.second + row.third), 0)
    return { rows: sorted, maxTotal: max }
  }, [rawCombatants, side, metric])

  const expandedSourcesByKey = useMemo(() => {
    const map = new Map<string, ExpandedSourcesCache>()
    if ((metric !== 'dealt' && metric !== 'healing') || expandedKeys.size === 0) return map
    for (const row of rows) {
      if (!expandedKeys.has(row.unit.unitKey)) continue
      const unitTotal = row.first + row.second + row.third
      if (metric === 'dealt') {
        const dealtSourceRows = (row.unit.damageSources ?? [])
          .map(src => ({ src, total: src.physical + src.spell + src.trueDamage }))
          .filter(entry => entry.total > 0)
          .sort((a, b) => b.total - a.total)
        const dealtSourceSum = dealtSourceRows.reduce((acc, entry) => acc + entry.total, 0)
        map.set(row.unit.unitKey, {
          dealtSourceRows,
          dealtRemainder: Math.max(0, unitTotal - dealtSourceSum),
          healingSourceRows: [],
          healingRemainder: 0,
        })
      } else {
        const healingBasis = row.unit.healingOther
        const healingSourceRows = [...(row.unit.healingSources ?? [])]
          .filter(src => src.amount > 0)
          .sort((a, b) => b.amount - a.amount)
        const healingSourceSum = healingSourceRows.reduce((acc, src) => acc + src.amount, 0)
        map.set(row.unit.unitKey, {
          dealtSourceRows: [],
          dealtRemainder: 0,
          healingSourceRows,
          healingRemainder: Math.max(0, healingBasis - healingSourceSum),
        })
      }
    }
    return map
  }, [rows, metric, expandedKeys])

  // 伤害指标先抽取物理/术法，输出与承伤另加真实伤害；治疗改为自动回复/其他。
  const isHealing = metric === 'healing'
  const firstLabel = isHealing ? t('combat.report.combatantRegenTag') : t('combat.encounter.damageCategory.physical')
  const secondLabel = isHealing ? t('combat.report.combatantOtherTag') : t('combat.encounter.damageCategory.spell')
  const firstSeg = isHealing ? 'combat-stats-seg--regen' : 'combat-stats-seg--physical'
  const secondSeg = isHealing ? 'combat-stats-seg--other' : 'combat-stats-seg--spell'

  return (
    <section aria-label={t('combat.stats.title')} className="battle-report-panel combat-stats-panel">
      <header className="battle-report-header">
        <div className="combat-stats-title-group">
          <span className="battle-report-title" id="combat-stats-panel-title">{t('combat.stats.title')}</span>
          <nav aria-label={t('combat.stats.tabAria')} className="expedition-tabs combat-stats-tabs" role="tablist">
            <button
              aria-selected={panelTab === 'stats'}
              className={panelTab === 'stats' ? 'active' : ''}
              onClick={() => setPanelTab('stats')}
              role="tab"
              type="button"
            >{t('combat.stats.tabStats')}</button>
            <button
              aria-selected={panelTab === 'records'}
              className={panelTab === 'records' ? 'active' : ''}
              onClick={() => setPanelTab('records')}
              role="tab"
              type="button"
            >
              {t('combat.stats.tabDuelRecords')}
              {(badgeCount > 0 || isLiveDuel) && (
                <em className="combat-stats-tab-badge">{isLiveDuel && badgeCount === 0 ? '•' : badgeCount}</em>
              )}
            </button>
          </nav>
        </div>

        {/* 敌我切换：仅数据统计页签显示 */}
        {panelTab === 'stats' && (
          <nav aria-label={t('combat.stats.sideAria')} className="expedition-tabs combat-stats-tabs" role="tablist">
            {SIDE_TABS.map(tab => (
              <button
                aria-selected={side === tab.id}
                className={side === tab.id ? 'active' : ''}
                key={tab.id}
                onClick={() => setSide(tab.id)}
                role="tab"
                type="button"
              >{t(tab.labelKey)}</button>
            ))}
          </nav>
        )}
      </header>

      {panelTab === 'stats' ? (
        <>
          <nav aria-label={t('combat.stats.metricAria')} className="expedition-tabs combat-stats-metric-tabs" role="tablist">
            {METRIC_TABS.map(tab => (
              <button
                aria-selected={metric === tab.id}
                className={metric === tab.id ? 'active' : ''}
                key={tab.id}
                onClick={() => setMetric(tab.id)}
                role="tab"
                type="button"
              >{t(tab.labelKey)}</button>
            ))}
          </nav>
          {rows.length === 0 ? (
            <p className="battle-report-empty">{t('combat.stats.empty')}</p>
          ) : (
            <div className="combat-stats-body">
              {rows.map((row, index) => {
                // 输出/治疗页签的单位行可展开来源明细；来源合计与单位总量的差额补一行「其他」保持对齐（升级前旧账无来源）。
                const isDealtMetric = metric === 'dealt'
                const isHealingMetric = metric === 'healing'
                const damageSources = isDealtMetric ? (row.unit.damageSources ?? []) : []
                const healingSources = isHealingMetric ? (row.unit.healingSources ?? []) : []
                const expandable = damageSources.length + healingSources.length > 0
                const expanded = expandable && expandedKeys.has(row.unit.unitKey)
                const unitTotal = row.first + row.second + row.third
                const cachedSources = expanded ? expandedSourcesByKey.get(row.unit.unitKey) : undefined
                const dealtSourceRows = cachedSources?.dealtSourceRows ?? []
                const dealtRemainder = cachedSources?.dealtRemainder ?? 0
                // 治疗来源仅覆盖非自动回复部分，占比与差额均以「其他治疗」口径为基准。
                const healingBasis = row.unit.healingOther
                const healingSourceRows = cachedSources?.healingSourceRows ?? []
                const healingRemainder = cachedSources?.healingRemainder ?? 0
                return (
                  <div className="combat-stats-row-wrap" key={row.unit.unitKey}>
                    <div
                      aria-expanded={expandable ? expanded : undefined}
                      className={`combat-stats-row${expandable ? ' combat-stats-row--expandable' : ''}`}
                      onClick={expandable ? () => toggleExpand(row.unit.unitKey) : undefined}
                      onKeyDown={expandable ? (event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          toggleExpand(row.unit.unitKey)
                        }
                      } : undefined}
                      role={expandable ? 'button' : undefined}
                      tabIndex={expandable ? 0 : undefined}
                    >
                      <span className="combat-stats-rank">{index + 1}</span>
                      <span className="combat-stats-name">
                        {row.unit.kind === 'monster'
                          ? resolveLocalizedEntityName(
                              t,
                              'enemy',
                              row.unit.unitKey.startsWith('monster:') ? row.unit.unitKey.slice(8) : row.unit.unitKey,
                              row.unit.displayName,
                            )
                          : resolveEntityName(t, 'character', row.unit.unitKey, row.unit.displayName)}
                        {row.unit.kind === 'ally' && <em className="combat-stats-tag">{t('combat.report.combatantAllyTag')}</em>}
                        {row.unit.kind === 'monster' && <em className="combat-stats-tag">{t('combat.report.combatantMonsterTag')}</em>}
                        {expandable && <em aria-hidden="true" className={`combat-stats-expand-arrow${expanded ? ' is-open' : ''}`}>{'\u25b8'}</em>}
                      </span>
                      <span className="combat-stats-bar">
                        {row.first > 0 && <i className={`combat-stats-seg ${firstSeg}`} style={{ width: `${(row.first / maxTotal) * 100}%` }} />}
                        {row.second > 0 && <i className={`combat-stats-seg ${secondSeg}`} style={{ width: `${(row.second / maxTotal) * 100}%` }} />}
                        {row.third > 0 && <i className="combat-stats-seg combat-stats-seg--true" style={{ width: `${(row.third / maxTotal) * 100}%` }} />}
                      </span>
                      <span className="combat-stats-value"><UnitNumber disableTooltip value={unitTotal} /></span>
                      <span className="combat-stats-split">
                        <em>{firstLabel} <UnitNumber disableTooltip value={row.first} /></em>
                        <em>{secondLabel} <UnitNumber disableTooltip value={row.second} /></em>
                        {row.third > 0 && <em>{t('combat.encounter.damageCategory.true')} <UnitNumber disableTooltip value={row.third} /></em>}
                      </span>
                    </div>
                    {expanded && isDealtMetric && (
                      <div className="combat-stats-sources">
                        {dealtSourceRows.map(({ src, total }) => (
                          <div className="combat-stats-source-row" key={src.sourceKey}>
                            <span className="combat-stats-source-name"><SourceReferenceView sourceKey={src.sourceKey} /></span>
                            <span className="combat-stats-bar combat-stats-source-bar">
                              {src.physical > 0 && unitTotal > 0 && <i className="combat-stats-seg combat-stats-seg--physical" style={{ width: `${(src.physical / unitTotal) * 100}%` }} />}
                              {src.spell > 0 && unitTotal > 0 && <i className="combat-stats-seg combat-stats-seg--spell" style={{ width: `${(src.spell / unitTotal) * 100}%` }} />}
                              {src.trueDamage > 0 && unitTotal > 0 && <i className="combat-stats-seg combat-stats-seg--true" style={{ width: `${(src.trueDamage / unitTotal) * 100}%` }} />}
                            </span>
                            <span className="combat-stats-source-value"><UnitNumber disableTooltip value={total} /></span>
                            <span className="combat-stats-source-pct">{unitTotal > 0 ? `${((total / unitTotal) * 100).toFixed(1)}%` : '-'}</span>
                          </div>
                        ))}
                        {dealtRemainder > 0.5 && (
                          <div className="combat-stats-source-row combat-stats-source-row--remainder" key="$remainder">
                            <span className="combat-stats-source-name">{t('combat.stats.sourceOther')}</span>
                            <span className="combat-stats-bar combat-stats-source-bar">
                              {unitTotal > 0 && <i className="combat-stats-seg combat-stats-seg--remainder" style={{ width: `${(dealtRemainder / unitTotal) * 100}%` }} />}
                            </span>
                            <span className="combat-stats-source-value"><UnitNumber disableTooltip value={dealtRemainder} /></span>
                            <span className="combat-stats-source-pct">{unitTotal > 0 ? `${((dealtRemainder / unitTotal) * 100).toFixed(1)}%` : '-'}</span>
                          </div>
                        )}
                      </div>
                    )}
                    {expanded && isHealingMetric && healingBasis > 0 && (
                      <div className="combat-stats-sources">
                        {healingSourceRows.map(src => (
                          <div className="combat-stats-source-row" key={src.sourceKey}>
                            <span className="combat-stats-source-name"><SourceReferenceView sourceKey={src.sourceKey} /></span>
                            <span className="combat-stats-bar combat-stats-source-bar">
                              <i className="combat-stats-seg combat-stats-seg--other" style={{ width: `${(src.amount / healingBasis) * 100}%` }} />
                            </span>
                            <span className="combat-stats-source-value"><UnitNumber disableTooltip value={src.amount} /></span>
                            <span className="combat-stats-source-pct">{`${((src.amount / healingBasis) * 100).toFixed(1)}%`}</span>
                          </div>
                        ))}
                        {healingRemainder > 0.5 && (
                          <div className="combat-stats-source-row combat-stats-source-row--remainder" key="$remainder">
                            <span className="combat-stats-source-name">{t('combat.stats.sourceOther')}</span>
                            <span className="combat-stats-bar combat-stats-source-bar">
                              <i className="combat-stats-seg combat-stats-seg--remainder" style={{ width: `${(healingRemainder / healingBasis) * 100}%` }} />
                            </span>
                            <span className="combat-stats-source-value"><UnitNumber disableTooltip value={healingRemainder} /></span>
                            <span className="combat-stats-source-pct">{`${((healingRemainder / healingBasis) * 100).toFixed(1)}%`}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
              <div className="combat-stats-legend" aria-hidden="true">
                <span><i className={`combat-stats-seg ${firstSeg}`} />{firstLabel}</span>
                <span><i className={`combat-stats-seg ${secondSeg}`} />{secondLabel}</span>
                {(metric === 'dealt' || metric === 'taken') && <span><i className="combat-stats-seg combat-stats-seg--true" />{t('combat.encounter.damageCategory.true')}</span>}
              </div>
            </div>
          )}
        </>
      ) : (
        <div className="duel-records-view">
          <div className="duel-records-toolbar">
            {duelRecords.length > 0 ? (
              <select
                aria-label={t('combat.stats.duelRecordSelectAria')}
                className="filter-grade-select duel-records-select"
                onChange={event => setSelectedDuelId(event.target.value)}
                value={selectedRecord?.id ?? ''}
              >
                {duelRecords.map((rec, idx) => {
                  const opponentUnit = rec.u.find(u => !u.ally) ?? rec.u[1] ?? rec.u[0]
                  const opponentName = opponentUnit ? resolveDuelUnitName(opponentUnit.n, t) : '-'
                  const outcomeLabel = formatOutcomeLabel(rec, t)
                  const countLabel = t('combat.stats.duelRecordActionCount', { count: rec.acts.length })
                  return (
                    <option key={rec.id} value={rec.id}>
                      {t('combat.stats.duelRecordMatchTitle', { index: idx + 1, opponent: opponentName })}
                      {` · ${outcomeLabel} · ${rec.dur.toFixed(1)}s · ${countLabel}`}
                    </option>
                  )
                })}
              </select>
            ) : (
              <span className="duel-records-placeholder" />
            )}
            <button
              className="ghost-button duel-records-refresh"
              disabled={recordsLoading}
              onClick={handleManualReloadRecords}
              type="button"
            >
              {t('combat.stats.duelRecordRefresh')}
            </button>
          </div>

          {recordsLoading && duelRecords.length === 0 ? (
            <p className="battle-report-empty">{t('combat.stats.duelRecordsLoading')}</p>
          ) : recordsError && duelRecords.length === 0 ? (
            <p className="battle-report-empty">
              {t('combat.stats.duelRecordsError')}{' '}
              <button className="ghost-button" onClick={handleManualReloadRecords} type="button">
                {t('app.mail.retry')}
              </button>
            </p>
          ) : !selectedRecord || formattedActions.length === 0 ? (
            <p className="battle-report-empty">{t('combat.stats.duelRecordsEmpty')}</p>
          ) : (
            <div className="duel-records-list-wrap">
              <ol className="duel-records-list">
                {formattedActions.map(item => (
                  <li className={`duel-record-row${item.isAllyActor ? ' is-ally' : ' is-enemy'}`} key={item.index}>
                    <span className="duel-record-time">[{item.atSeconds.toFixed(2)}s]</span>
                    <span className="duel-record-seq">#{item.index}</span>
                    <span className="duel-record-content">
                      {item.segments.map((seg, segIdx) => (
                        <RichContentSegmentView key={`${item.index}-${segIdx}`} segment={seg} />
                      ))}
                    </span>
                  </li>
                ))}
              </ol>
              {selectedRecord.tr && (
                <p className="duel-record-truncated">
                  {t('combat.stats.duelRecordTruncated', { limit: 1000 })}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
})
