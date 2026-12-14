import { memo, useEffect, useMemo, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { useSocialStore } from '../game/socialStore'
import { useUiStore } from '../uiStore'
import { gameClient } from '../network/gameClient'
import { useT } from '../i18n'
import {
  JINDAN_HONGJUN_PATH_ID,
  JINDAN_MAX_GRADE,
  JINDAN_PATH_METAS,
  JINDAN_VALUATION_PER_MAX_GRADE,
  canInitiateJindanTribulation,
  formatJindanGradeZh,
  getJindanPathMeta,
  getJindanPathName,
  getTribulationCloudName,
  resolveJindanDisplayTitle,
  resolveJindanExtraTraitCapacity,
  resolveJindanMaxGrade,
  type JindanPathMeta,
  type JindanPulseId,
} from '../game/jindanCalculations'
import { calculateTraitCapacity } from '../game/combatConstants'
import { displayTraitDefinition } from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { FloatingTooltip } from './FloatingPopover'
import { Modal } from './Modal'
import { OptionToggle } from './OptionToggle'
import { Icon } from './Icon'

type PulseFilter = 'all' | JindanPulseId

const DEFAULT_TRIBULATION_PATH_ID = 'jindan.wuji'

function formatJindanEffectText(t: ReturnType<typeof useT>, meta: JindanPathMeta, grade: number): string {
  const g = Math.max(0, Math.min(JINDAN_MAX_GRADE, Math.trunc(grade)))
  if (meta.id === JINDAN_HONGJUN_PATH_ID) {
    const bonus = g >= JINDAN_MAX_GRADE ? 20 : g * 2
    return t('insight.jindan.pathEffect.hongjun', { value: bonus })
  }
  const val = meta.perGradeAmount * g
  return t(`insight.jindan.pathEffect.${meta.slug}`, { value: val })
}

function formatJindanPerGradeText(t: ReturnType<typeof useT>, meta: JindanPathMeta): string {
  if (meta.id === JINDAN_HONGJUN_PATH_ID) {
    return t('insight.jindan.perGrade.hongjun')
  }
  return t(`insight.jindan.perGrade.${meta.slug}`, { per: meta.perGradeAmount, max: meta.maxGradeAmount })
}

/**
 * 金丹渡劫二次确认弹窗（突破按钮择道入口 & 金丹道途卡片共用）
 *
 * 当 `allowPathSelection` 为 true（从内视顶部突破按钮直接打开）时，支持在弹窗内择定 15 条金丹道途；
 * 确认后直接下发 `progression.jindan.tribulation` 并立即切入战斗舞台迎接天劫。
 */
export const JindanTribulationConfirmModal = memo(function JindanTribulationConfirmModal({
  open,
  initialPathId = null,
  allowPathSelection = false,
  expFull,
  onClose,
}: {
  open: boolean
  initialPathId?: string | null
  allowPathSelection?: boolean
  expFull: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const realmLevel = useGameStore(state => state.stats.realmLevel ?? 1)
  const activePathId = useGameStore(state => state.stats.jindanActivePathId ?? null)
  const pathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const serverCanTribulate = useGameStore(state => state.stats.jindanCanTribulate)
  const inDuel = useGameStore(state => {
    if (state.duel.activeDuelId) return true
    const headPhase = state.queue.entries[0]?.expedition?.phase
    return headPhase === 'duel' || headPhase === 'duel-pending'
  })
  const inTribulation = useGameStore(state =>
    state.queue.entries.some(entry => entry.executionKind === 'tribulation'),
  )
  const inParty = useSocialStore(state => state.party !== null)

  const [selectedPathId, setSelectedPathId] = useState<string>(initialPathId || DEFAULT_TRIBULATION_PATH_ID)
  const [modalPulseFilter, setModalPulseFilter] = useState<PulseFilter>('all')

  useEffect(() => {
    if (!open) return
    if (initialPathId && getJindanPathMeta(initialPathId)) {
      setSelectedPathId(initialPathId)
    } else if (activePathId && (pathGrades?.[activePathId] ?? 0) < JINDAN_MAX_GRADE) {
      setSelectedPathId(activePathId)
    } else {
      const firstUnmaxed = JINDAN_PATH_METAS.find(meta => (pathGrades?.[meta.id] ?? 0) < JINDAN_MAX_GRADE)
      setSelectedPathId(firstUnmaxed?.id ?? DEFAULT_TRIBULATION_PATH_ID)
    }
    setModalPulseFilter('all')
  }, [open, initialPathId, activePathId, pathGrades])

  const hasAnyGrade = useMemo(
    () => Boolean(pathGrades && Object.keys(pathGrades).length > 0),
    [pathGrades],
  )
  const canTribulateBase = serverCanTribulate !== undefined
    ? serverCanTribulate
    : canInitiateJindanTribulation(realmLevel, hasAnyGrade, expFull)

  const effectivePathId = allowPathSelection ? selectedPathId : (initialPathId || selectedPathId)
  const confirmMeta = getJindanPathMeta(effectivePathId)
  const confirmCurrentGrade = effectivePathId ? (pathGrades?.[effectivePathId] ?? 0) : 0
  const isTargetMaxed = confirmCurrentGrade >= JINDAN_MAX_GRADE
  const confirmStartWave = Math.min(JINDAN_MAX_GRADE, confirmCurrentGrade + 1)

  const blockReason: string | null = inParty
    ? t('insight.jindan.blockedInParty')
    : inDuel
      ? t('insight.jindan.blockedInDuel')
      : inTribulation
        ? t('insight.jindan.blockedInTribulation')
        : isTargetMaxed
          ? t('insight.jindan.maxedStatus')
          : !canTribulateBase
            ? t('insight.jindan.blockedNeedFullExp')
            : null

  const filteredModalPaths = useMemo(
    () => modalPulseFilter === 'all'
      ? JINDAN_PATH_METAS
      : JINDAN_PATH_METAS.filter(item => item.pulse === modalPulseFilter),
    [modalPulseFilter],
  )

  const handleConfirm = () => {
    if (!confirmMeta || blockReason !== null) return
    gameClient.sendCommand('progression.jindan.tribulation', { pathId: confirmMeta.id })
    onClose()
    // 确认渡劫后直接切到战斗舞台，立即迎接天劫降临
    useUiStore.getState().setActiveTab('combat')
  }

  return (
    <Modal
      className={`jindan-confirm-modal${allowPathSelection ? ' is-picker' : ''}`}
      labelledBy="jindan-tribulation-confirm-title"
      onClose={onClose}
      open={open && confirmMeta !== null}
      size={allowPathSelection ? 'large' : 'medium'}
    >
      {confirmMeta && (
        <div className="jindan-confirm-content">
          <div className="jindan-confirm-header">
            <Icon name="bolt" size={18} />
            <h3 id="jindan-tribulation-confirm-title">
              {t('insight.jindan.confirmTitle', { name: getJindanPathName(confirmMeta.id) })}
            </h3>
          </div>

          {allowPathSelection && (
            <div className="jindan-confirm-picker">
              <div className="jindan-confirm-picker-head">
                <span className="jindan-confirm-picker-label">{t('insight.jindan.confirmSelectPathLabel')}</span>
                <OptionToggle<PulseFilter>
                  ariaLabel={t('insight.jindan.pulseFilterAria')}
                  onChange={setModalPulseFilter}
                  options={[
                    { value: 'all', label: t('insight.jindan.pulse.all') },
                    { value: 'offense', label: t('insight.jindan.pulse.offense') },
                    { value: 'swift', label: t('insight.jindan.pulse.swift') },
                    { value: 'defense', label: t('insight.jindan.pulse.defense') },
                    { value: 'mystic', label: t('insight.jindan.pulse.mystic') },
                  ]}
                  value={modalPulseFilter}
                />
              </div>
              <div className="jindan-confirm-path-chips" role="radiogroup" aria-label={t('insight.jindan.confirmSelectPathLabel')}>
                {filteredModalPaths.map(meta => {
                  const grade = pathGrades?.[meta.id] ?? 0
                  const maxed = grade >= JINDAN_MAX_GRADE
                  const isSelected = meta.id === confirmMeta.id
                  return (
                    <button
                      aria-checked={isSelected}
                      className={`jindan-confirm-path-chip${isSelected ? ' is-selected' : ''}${maxed ? ' is-maxed' : ''}`}
                      disabled={maxed}
                      key={meta.id}
                      onClick={() => setSelectedPathId(meta.id)}
                      role="radio"
                      type="button"
                    >
                      <span className={`jindan-path-name pill-tone--${meta.tone}`}>{getJindanPathName(meta.id)}</span>
                      <span className="jindan-confirm-chip-sub">
                        {grade >= 1 ? formatJindanGradeZh(grade) : t(`insight.jindan.pulse.${meta.pulse}`)}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          <div className="jindan-confirm-summary">
            <div className="jindan-confirm-row">
              <span>{t('insight.jindan.confirmWaveLabel')}</span>
              <strong className="tone-gold">
                {t('insight.jindan.confirmWaveValue', {
                  start: confirmStartWave,
                  total: JINDAN_MAX_GRADE,
                  cloud: getTribulationCloudName(confirmStartWave),
                })}
              </strong>
            </div>
            <div className="jindan-confirm-row">
              <span>{t('insight.jindan.confirmBenefitLabel')}</span>
              <strong>{formatJindanEffectText(t, confirmMeta, JINDAN_MAX_GRADE)} ({formatJindanPerGradeText(t, confirmMeta)})</strong>
            </div>
            <div className="jindan-confirm-trial-box">
              <span className="jindan-confirm-trial-title">{t('insight.jindan.confirmTrialLabel')}</span>
              <p>{t(`insight.jindan.trial.${confirmMeta.slug}`)}</p>
            </div>
          </div>

          <div className="jindan-confirm-warning" role="alert">
            <strong>{blockReason ?? t('insight.jindan.confirmQueueWarningTitle')}</strong>
            <p>{t('insight.jindan.confirmQueueWarningBody')}</p>
          </div>

          <ul className="jindan-confirm-rules">
            <li>{t('insight.jindan.confirmRule1')}</li>
            <li>{t('insight.jindan.confirmRule2')}</li>
            <li>{t('insight.jindan.confirmRule3')}</li>
          </ul>

          <div className="jindan-confirm-footer">
            <button
              className="ghost-button"
              onClick={onClose}
              type="button"
            >
              {t('common.cancel')}
            </button>
            <button
              className="insight-breakthrough-btn"
              disabled={blockReason !== null}
              onClick={handleConfirm}
              type="button"
            >
              {t('insight.jindan.confirmStartBtn')}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
})

/**
 * 金丹十五道途主面板（内视 → 根基 → 金丹子页）
 *
 * 功能：
 * 1. 顶部道果概览卡：展示当前激活金丹称号（如「丹成九品·天诛」）、已证道途计数、道行加成及天劫规则摘要；
 * 2. 四脉筛选栏（全部 / 攻伐 / 疾行 / 镇守 / 奇道），复走通用 OptionToggle；
 * 3. 十五道途卡片网格：展示道号、品阶徽章、当前生效与满九品属性增益、专属天劫磨炼悬停说明、免渡劫一键切换与引动天劫入口；
 * 4. 引动天劫二次确认弹窗：复走 JindanTribulationConfirmModal，确认后直接进入战斗舞台迎接天劫。
 */
export const JindanPanel = memo(function JindanPanel({
  expFull,
}: {
  expFull: boolean
}): React.JSX.Element {
  const t = useT()
  const [pulseFilter, setPulseFilter] = useState<PulseFilter>('all')
  const [confirmPathId, setConfirmPathId] = useState<string | null>(null)

  const realmLevel = useGameStore(state => state.stats.realmLevel ?? 1)
  const activePathId = useGameStore(state => state.stats.jindanActivePathId ?? null)
  const pathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const serverActiveGrade = useGameStore(state => state.stats.jindanActiveGrade ?? 0)
  const serverTitle = useGameStore(state => state.stats.jindanTitle ?? '')
  const serverCanTribulate = useGameStore(state => state.stats.jindanCanTribulate)
  const traitIds = useGameStore(state => state.stats.traitIds ?? null)
  const inDuel = useGameStore(state => {
    if (state.duel.activeDuelId) return true
    const headPhase = state.queue.entries[0]?.expedition?.phase
    return headPhase === 'duel' || headPhase === 'duel-pending'
  })
  const inTribulation = useGameStore(state =>
    state.queue.entries.some(entry => entry.executionKind === 'tribulation'),
  )
  const inParty = useSocialStore(state => state.party !== null)
  const traitCatalog = useTraitCatalogValue(true)

  const hasAnyGrade = useMemo(
    () => Boolean(pathGrades && Object.keys(pathGrades).length > 0),
    [pathGrades],
  )
  const activeGrade = activePathId && pathGrades?.[activePathId]
    ? pathGrades[activePathId]
    : serverActiveGrade
  const activeTitle = resolveJindanDisplayTitle(activePathId, activeGrade, serverTitle)
  const maxGrade = resolveJindanMaxGrade(pathGrades)
  const provenCount = pathGrades ? Object.keys(pathGrades).length : 0
  const valuationGain = maxGrade * JINDAN_VALUATION_PER_MAX_GRADE
  const activeMeta = getJindanPathMeta(activePathId)

  const canTribulateBase = serverCanTribulate !== undefined
    ? serverCanTribulate
    : canInitiateJindanTribulation(realmLevel, hasAnyGrade, expFull)

  const equippedTraitCost = useMemo(() => {
    if (!traitIds || traitIds.length === 0) return 0
    return traitIds.reduce((sum, id) => sum + (displayTraitDefinition(traitCatalog, id)?.cost ?? 0), 0)
  }, [traitIds, traitCatalog])

  const pulseCounts = useMemo(() => {
    const counts: Record<PulseFilter, { proven: number; total: number }> = {
      all: { proven: 0, total: JINDAN_PATH_METAS.length },
      offense: { proven: 0, total: 0 },
      swift: { proven: 0, total: 0 },
      defense: { proven: 0, total: 0 },
      mystic: { proven: 0, total: 0 },
    }
    for (const meta of JINDAN_PATH_METAS) {
      counts[meta.pulse].total += 1
      if ((pathGrades?.[meta.id] ?? 0) >= 1) {
        counts[meta.pulse].proven += 1
        counts.all.proven += 1
      }
    }
    return counts
  }, [pathGrades])

  const filteredPaths = useMemo(
    () => pulseFilter === 'all'
      ? JINDAN_PATH_METAS
      : JINDAN_PATH_METAS.filter(item => item.pulse === pulseFilter),
    [pulseFilter],
  )

  const getSwitchBlockReason = (targetPathId: string): string | null => {
    if (targetPathId === activePathId) return null
    const nextExtra = resolveJindanExtraTraitCapacity(targetPathId, pathGrades)
    const nextCapacity = calculateTraitCapacity(realmLevel, nextExtra)
    if (equippedTraitCost > nextCapacity) {
      return t('insight.jindan.switchTraitCapBlocked', {
        spent: equippedTraitCost,
        cap: nextCapacity,
      })
    }
    return null
  }

  const getTribulationBlockReason = (): string | null => {
    if (inParty) return t('insight.jindan.blockedInParty')
    if (inDuel) return t('insight.jindan.blockedInDuel')
    if (inTribulation) return t('insight.jindan.blockedInTribulation')
    if (!canTribulateBase) return t('insight.jindan.blockedNeedFullExp')
    return null
  }

  const tribulationBlockReason = getTribulationBlockReason()

  const handleSelectPath = (pathId: string) => {
    gameClient.sendCommand('progression.jindan.select', { pathId })
  }

  return (
    <div className="jindan-panel">
      {/* 顶部道果概览卡 */}
      <div className="jindan-hero-card">
        <div className="jindan-hero-main">
          <div className="jindan-hero-title-row">
            <span className="jindan-hero-badge">{t('insight.jindan.sectionBadge')}</span>
            {activeTitle ? (
              <strong className={`jindan-active-title pill-tone--${activeMeta?.tone ?? 'gold'}`}>
                {activeTitle}
              </strong>
            ) : (
              <strong className="jindan-active-title is-unformed">
                {t('insight.jindan.unformedTitle')}
              </strong>
            )}
            <FloatingTooltip
              placement="top"
              title={<div style={{ whiteSpace: 'pre-line' }}>{t('insight.jindan.rulesTooltip')}</div>}
              tone="gold"
            >
              <span className="jindan-rules-hint enhancement-term" tabIndex={0}>
                {t('insight.jindan.rulesLabel')}
              </span>
            </FloatingTooltip>
          </div>
          <p className="jindan-hero-desc">
            {activeMeta && activeGrade > 0
              ? t('insight.jindan.activeEffectSummary', {
                  effect: formatJindanEffectText(t, activeMeta, activeGrade),
                })
              : t('insight.jindan.unformedDesc')}
          </p>
        </div>

        <div className="jindan-hero-metrics">
          <div className="jindan-metric-pill">
            <span className="jindan-metric-label">{t('insight.jindan.provenCountLabel')}</span>
            <strong className="jindan-metric-val">{provenCount} / {JINDAN_PATH_METAS.length}</strong>
          </div>
          <div className="jindan-metric-pill">
            <span className="jindan-metric-label">{t('insight.jindan.maxGradeLabel')}</span>
            <strong className="jindan-metric-val tone-gold">
              {maxGrade > 0 ? formatJindanGradeZh(maxGrade) : t('insight.jindan.unprovenShort')}
            </strong>
          </div>
          <div className="jindan-metric-pill">
            <span className="jindan-metric-label">{t('insight.jindan.valuationLabel')}</span>
            <strong className="jindan-metric-val tone-gold">+{valuationGain}</strong>
          </div>
        </div>
      </div>

      {/* 四脉筛选栏 */}
      <div className="jindan-filter-row">
        <OptionToggle<PulseFilter>
          ariaLabel={t('insight.jindan.pulseFilterAria')}
          onChange={setPulseFilter}
          options={[
            { value: 'all', label: t('insight.jindan.pulse.all'), count: `${pulseCounts.all.proven}/${pulseCounts.all.total}` },
            { value: 'offense', label: t('insight.jindan.pulse.offense'), count: `${pulseCounts.offense.proven}/${pulseCounts.offense.total}` },
            { value: 'swift', label: t('insight.jindan.pulse.swift'), count: `${pulseCounts.swift.proven}/${pulseCounts.swift.total}` },
            { value: 'defense', label: t('insight.jindan.pulse.defense'), count: `${pulseCounts.defense.proven}/${pulseCounts.defense.total}` },
            { value: 'mystic', label: t('insight.jindan.pulse.mystic'), count: `${pulseCounts.mystic.proven}/${pulseCounts.mystic.total}` },
          ]}
          value={pulseFilter}
        />
      </div>

      {/* 十五道途卡片网格 */}
      <div className="jindan-path-grid">
        {filteredPaths.map(meta => {
          const grade = pathGrades?.[meta.id] ?? 0
          const isProven = grade >= 1
          const isActive = activePathId === meta.id && isProven
          const isMaxed = grade >= JINDAN_MAX_GRADE
          const nextWave = Math.min(JINDAN_MAX_GRADE, grade + 1)
          const switchBlock = isProven && !isActive ? getSwitchBlockReason(meta.id) : null

          return (
            <article
              className={`jindan-path-card${isActive ? ' is-active' : ''}${isProven ? ' is-proven' : ''}${isMaxed ? ' is-maxed' : ''}`}
              key={meta.id}
            >
              <header className="jindan-path-head">
                <div className="jindan-path-title-wrap">
                  <span className={`jindan-path-pulse is-${meta.pulse}`}>
                    {t(`insight.jindan.pulse.${meta.pulse}`)}
                  </span>
                  <h4 className={`jindan-path-name pill-tone--${meta.tone}`}>{getJindanPathName(meta.id)}</h4>
                  {meta.isIndependentMultiplier && (
                    <span className="jindan-indep-tag">{t('insight.jindan.independentTag')}</span>
                  )}
                </div>
                <span className={`jindan-grade-badge${isMaxed ? ' is-nine' : isProven ? ' is-proven' : ''}`}>
                  {isProven ? formatJindanGradeZh(grade) : t('insight.jindan.unprovenShort')}
                </span>
              </header>

              <div className="jindan-path-body">
                <div className="jindan-path-effect">
                  {isProven ? (
                    <strong className="jindan-path-effect-cur">
                      {t('insight.jindan.currentEffectPrefix')} {formatJindanEffectText(t, meta, grade)}
                    </strong>
                  ) : (
                    <span className="jindan-path-effect-preview">
                      {t('insight.jindan.maxPreviewPrefix')} {formatJindanEffectText(t, meta, JINDAN_MAX_GRADE)}
                    </span>
                  )}
                  <span className="jindan-path-per-grade">{formatJindanPerGradeText(t, meta)}</span>
                </div>

                {/* 九品进度条 */}
                <div aria-hidden="true" className="jindan-grade-pips">
                  {Array.from({ length: JINDAN_MAX_GRADE }, (_, idx) => (
                    <span
                      className={`jindan-grade-pip${idx < grade ? ' is-filled' : ''}`}
                      key={idx}
                    />
                  ))}
                </div>

                <div className="jindan-trial-row">
                  <FloatingTooltip
                    placement="top"
                    title={<div style={{ whiteSpace: 'pre-line' }}>{t(`insight.jindan.trial.${meta.slug}`)}</div>}
                    tone="gold"
                  >
                    <span className="jindan-trial-hint enhancement-term" tabIndex={0}>
                      {t('insight.jindan.trialHintLabel')}
                    </span>
                  </FloatingTooltip>
                  <span className="jindan-trial-short">{t(`insight.jindan.trialShort.${meta.slug}`)}</span>
                </div>
              </div>

              <footer className="jindan-path-actions">
                {isActive ? (
                  <span className="jindan-active-pill">{t('insight.jindan.activeStatus')}</span>
                ) : isProven ? (
                  switchBlock ? (
                    <FloatingTooltip placement="top" title={switchBlock} tone="danger">
                      <span className="jindan-disabled-btn-anchor" tabIndex={0}>
                        <button className="ghost-button jindan-action-btn" disabled type="button">
                          {t('insight.jindan.switchBtn')}
                        </button>
                      </span>
                    </FloatingTooltip>
                  ) : (
                    <button
                      className="ghost-button jindan-action-btn"
                      onClick={() => handleSelectPath(meta.id)}
                      type="button"
                    >
                      {t('insight.jindan.switchBtn')}
                    </button>
                  )
                ) : null}

                {isMaxed ? (
                  <span className="jindan-maxed-pill">{t('insight.jindan.maxedStatus')}</span>
                ) : tribulationBlockReason ? (
                  <FloatingTooltip placement="top" title={tribulationBlockReason} tone="danger">
                    <span className="jindan-disabled-btn-anchor" tabIndex={0}>
                      <button
                        className="insight-breakthrough-btn jindan-tribulate-btn"
                        disabled
                        type="button"
                      >
                        {isProven
                          ? t('insight.jindan.continueTribulationBtn', { wave: nextWave })
                          : t('insight.jindan.startTribulationBtn')}
                      </button>
                    </span>
                  </FloatingTooltip>
                ) : (
                  <button
                    className="insight-breakthrough-btn jindan-tribulate-btn"
                    onClick={() => setConfirmPathId(meta.id)}
                    type="button"
                  >
                    {isProven
                      ? t('insight.jindan.continueTribulationBtn', { wave: nextWave })
                      : t('insight.jindan.startTribulationBtn')}
                  </button>
                )}
              </footer>
            </article>
          )
        })}
      </div>

      {/* 引动天劫二次确认弹窗 */}
      <JindanTribulationConfirmModal
        expFull={expFull}
        initialPathId={confirmPathId}
        onClose={() => setConfirmPathId(null)}
        open={confirmPathId !== null}
      />
    </div>
  )
})
