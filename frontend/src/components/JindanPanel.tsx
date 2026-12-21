import { JindanStorage } from './FabaoPanel'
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
  JINDAN_REALM_LEVEL,
  JINDAN_VALUATION_PER_MAX_GRADE,
  JINDAN_FAILURE_POINTS_PER_STACK,
  formatJindanGradeZh,
  formatJindanTitle,
  getJindanPathMeta,
  getJindanPathName,
  getTribulationCloudName,
  resolveJindanDisplayTitle,
  resolveJindanEffectiveWave,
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
import { UnitNumber } from './UnitNumber'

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
 * 首次凝丹前「选择道途 / 重新选择道途」弹窗（内置选道 → 二次确认两步流）
 *
 * 选定后仅持久化备劫道途（`progression.jindan.choose`），不清空任何道途已渡重数，也不立即开打；
 * 确认后再点击顶部「渡劫」按钮并经渡劫二次确认置顶入队迎雷。
 */
export const JindanChoosePathModal = memo(function JindanChoosePathModal({
  open,
  isReselect = false,
  onClose,
}: {
  open: boolean
  isReselect?: boolean
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const currentSelectedPathId = useGameStore(state => state.stats.jindanSelectedPathId ?? null)
  const pendingWaves = useGameStore(state => state.stats.jindanPendingWaves ?? null)
  const inTribulation = useGameStore(state =>
    state.queue.entries.some(entry => entry.executionKind === 'tribulation'),
  )

  const [pulseFilter, setPulseFilter] = useState<PulseFilter>('all')
  const [pickedPathId, setPickedPathId] = useState<string>(currentSelectedPathId || DEFAULT_TRIBULATION_PATH_ID)
  const [confirmStep, setConfirmStep] = useState<boolean>(false)

  useEffect(() => {
    if (!open) return
    if (currentSelectedPathId && getJindanPathMeta(currentSelectedPathId)) {
      setPickedPathId(currentSelectedPathId)
    } else {
      setPickedPathId(DEFAULT_TRIBULATION_PATH_ID)
    }
    setPulseFilter('all')
    setConfirmStep(false)
  }, [open, currentSelectedPathId])

  const filteredPaths = useMemo(
    () => pulseFilter === 'all'
      ? JINDAN_PATH_METAS
      : JINDAN_PATH_METAS.filter(item => item.pulse === pulseFilter),
    [pulseFilter],
  )

  const pickedMeta = getJindanPathMeta(pickedPathId)
  const pickedPendingWave = pickedMeta ? (pendingWaves?.[pickedMeta.id] ?? 0) : 0
  const pickedStartWave = Math.min(JINDAN_MAX_GRADE, pickedPendingWave + 1)
  const currentPendingWave = currentSelectedPathId ? (pendingWaves?.[currentSelectedPathId] ?? 0) : 0
  const hasOtherPendingProgress = Boolean(
    currentSelectedPathId
      && pickedMeta
      && currentSelectedPathId !== pickedMeta.id
      && currentPendingWave >= 1,
  )

  const handleConfirmChoose = () => {
    if (!pickedMeta || inTribulation) return
    gameClient.sendCommand('progression.jindan.choose', { pathId: pickedMeta.id })
    onClose()
  }

  return (
    <Modal
      className="jindan-confirm-modal is-picker"
      labelledBy="jindan-choose-path-title"
      onClose={onClose}
      open={open && pickedMeta !== null}
      size={confirmStep ? 'medium' : 'large'}
    >
      {pickedMeta && (
        <div className="jindan-confirm-content">
          <div className="jindan-confirm-header">
            <Icon name="bolt" size={18} />
            <h3 id="jindan-choose-path-title">
              {confirmStep
                ? t(isReselect ? 'insight.jindan.chooseConfirmReselectTitle' : 'insight.jindan.chooseConfirmTitle', {
                    name: getJindanPathName(pickedMeta.id),
                  })
                : t(isReselect ? 'insight.jindan.reselectModalTitle' : 'insight.jindan.chooseModalTitle')}
            </h3>
          </div>

          {!confirmStep ? (
            <>
              <div className="jindan-confirm-picker">
                <div className="jindan-confirm-picker-head">
                  <span className="jindan-confirm-picker-label">{t('insight.jindan.confirmSelectPathLabel')}</span>
                  <OptionToggle<PulseFilter>
                    ariaLabel={t('insight.jindan.pulseFilterAria')}
                    onChange={setPulseFilter}
                    options={[
                      { value: 'all', label: t('insight.jindan.pulse.all') },
                      { value: 'offense', label: t('insight.jindan.pulse.offense') },
                      { value: 'swift', label: t('insight.jindan.pulse.swift') },
                      { value: 'defense', label: t('insight.jindan.pulse.defense') },
                      { value: 'mystic', label: t('insight.jindan.pulse.mystic') },
                    ]}
                    value={pulseFilter}
                  />
                </div>
                <div className="jindan-confirm-path-chips" role="radiogroup" aria-label={t('insight.jindan.confirmSelectPathLabel')}>
                  {filteredPaths.map(meta => {
                    const pending = pendingWaves?.[meta.id] ?? 0
                    const isPicked = meta.id === pickedMeta.id
                    const isCurrent = meta.id === currentSelectedPathId
                    return (
                      <button
                        aria-checked={isPicked}
                        className={`jindan-confirm-path-chip${isPicked ? ' is-selected' : ''}${isCurrent ? ' is-current' : ''}`}
                        key={meta.id}
                        onClick={() => setPickedPathId(meta.id)}
                        role="radio"
                        type="button"
                      >
                        <span className={`jindan-path-name pill-tone--${meta.tone}`}>{getJindanPathName(meta.id)}</span>
                        <span className="jindan-confirm-chip-sub">
                          {pending >= 1
                            ? t('insight.jindan.pendingWaveShort', { wave: pending })
                            : isCurrent
                              ? t('insight.jindan.currentSelectedShort')
                              : t(`insight.jindan.pulse.${meta.pulse}`)}
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="jindan-confirm-summary">
                <div className="jindan-confirm-row">
                  <span>{t('insight.jindan.choosePreviewPathLabel')}</span>
                  <strong className={`pill-tone--${pickedMeta.tone}`}>
                    {getJindanPathName(pickedMeta.id)}
                    {pickedPendingWave >= 1
                      ? ` · ${t('insight.jindan.pendingWaveCount', { wave: pickedPendingWave, total: JINDAN_MAX_GRADE })}`
                      : ''}
                  </strong>
                </div>
                <div className="jindan-confirm-row">
                  <span>{t('insight.jindan.confirmBenefitLabel')}</span>
                  <strong>{formatJindanEffectText(t, pickedMeta, JINDAN_MAX_GRADE)} ({formatJindanPerGradeText(t, pickedMeta)})</strong>
                </div>
                <div className="jindan-confirm-trial-box">
                  <span className="jindan-confirm-trial-title">{t('insight.jindan.confirmTrialLabel')}</span>
                  <p>{t(`insight.jindan.trial.${pickedMeta.slug}`)}</p>
                </div>
              </div>

              {inTribulation && (
                <div className="jindan-confirm-warning" role="alert">
                  <strong>{t('insight.jindan.blockedChooseInTribulation')}</strong>
                </div>
              )}

              <div className="jindan-confirm-footer">
                <button className="ghost-button" onClick={onClose} type="button">
                  {t('common.cancel')}
                </button>
                <button
                  className="insight-breakthrough-btn"
                  disabled={inTribulation}
                  onClick={() => setConfirmStep(true)}
                  type="button"
                >
                  {t('insight.jindan.chooseNextStepBtn')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="jindan-confirm-summary">
                <div className="jindan-confirm-row">
                  <span>{t('insight.jindan.choosePreviewPathLabel')}</span>
                  <strong className={`pill-tone--${pickedMeta.tone}`}>{getJindanPathName(pickedMeta.id)}</strong>
                </div>
                <div className="jindan-confirm-row">
                  <span>{t('insight.jindan.chooseProgressLabel')}</span>
                  <strong className="tone-gold">
                    {pickedPendingWave >= JINDAN_MAX_GRADE
                      ? t('insight.jindan.pendingMaxedLabel')
                      : pickedPendingWave >= 1
                        ? t('insight.jindan.chooseResumeWaveValue', {
                            cleared: pickedPendingWave,
                            next: pickedStartWave,
                            cloud: getTribulationCloudName(pickedStartWave),
                          })
                        : t('insight.jindan.confirmWaveValue', {
                            start: 1,
                            total: JINDAN_MAX_GRADE,
                            cloud: getTribulationCloudName(1),
                          })}
                  </strong>
                </div>
                <div className="jindan-confirm-row">
                  <span>{t('insight.jindan.confirmBenefitLabel')}</span>
                  <strong>{formatJindanEffectText(t, pickedMeta, JINDAN_MAX_GRADE)}</strong>
                </div>
                <div className="jindan-confirm-trial-box">
                  <span className="jindan-confirm-trial-title">{t('insight.jindan.confirmTrialLabel')}</span>
                  <p>{t(`insight.jindan.trial.${pickedMeta.slug}`)}</p>
                </div>
              </div>

              <div className="jindan-confirm-info" role="note">
                <strong>{t('insight.jindan.chooseConfirmInfoTitle')}</strong>
                <p>
                  {hasOtherPendingProgress && currentSelectedPathId
                    ? t('insight.jindan.chooseConfirmKeepProgressBody', {
                        prevName: getJindanPathName(currentSelectedPathId),
                        prevWave: currentPendingWave,
                      })
                    : t('insight.jindan.chooseConfirmInfoBody')}
                </p>
              </div>

              {inTribulation && (
                <div className="jindan-confirm-warning" role="alert">
                  <strong>{t('insight.jindan.blockedChooseInTribulation')}</strong>
                </div>
              )}

              <div className="jindan-confirm-footer">
                <button className="ghost-button" onClick={() => setConfirmStep(false)} type="button">
                  {t('insight.jindan.chooseBackBtn')}
                </button>
                <button
                  className="insight-breakthrough-btn"
                  disabled={inTribulation}
                  onClick={handleConfirmChoose}
                  type="button"
                >
                  {t('insight.jindan.chooseConfirmBtn')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </Modal>
  )
})

/** 面板与确认弹窗共用开劫限制，不影响择道和凝丹。 */
function useTribulationStatus() {
  const t = useT()
  const canTribulate = useGameStore(state => state.stats.jindanCanTribulate === true)
  const hasStarted = useGameStore(state => state.stats.jindanHasStarted === true)
  const inDuel = useGameStore(state => {
    if (state.duel.activeDuelId) return true
    const headPhase = state.queue.entries[0]?.expedition?.phase
    return headPhase === 'duel' || headPhase === 'duel-pending'
  })
  const inTribulation = useGameStore(state =>
    state.queue.entries.some(entry => entry.executionKind === 'tribulation'),
  )
  const inParty = useSocialStore(state => state.party !== null)
  const tribulationBlockReason = inParty
    ? t('insight.jindan.blockedInParty')
    : inDuel
      ? t('insight.jindan.blockedInDuel')
      : inTribulation
        ? t('insight.jindan.blockedInTribulation')
        : canTribulate
          ? null
          : t(hasStarted ? 'insight.jindan.blockedNeedHalfExp' : 'insight.jindan.blockedNeedFullExp')
  return { inTribulation, tribulationBlockReason }
}

function TribulationMetrics({ expCost }: { expCost: number }) {
  const t = useT()
  const stacks = useGameStore(state => state.stats.jindanFailureStacks ?? 0)
  return (
    <div className="jindan-tribulation-metrics">
      <span><Icon name="cultivation" size={14} />{t('insight.jindan.expCost')} <UnitNumber tone="gold" value={expCost} /></span>
      <span><Icon name="bolt" size={14} />{t('insight.jindan.failureStacks', { stacks })}</span>
      <span>{t('insight.jindan.failurePoints')} <UnitNumber prefix="+" tone="gold" value={stacks * JINDAN_FAILURE_POINTS_PER_STACK} /></span>
    </div>
  )
}

/**
 * 金丹渡劫二次确认弹窗（顶部「渡劫」按钮 & 金丹道途卡片共用）
 *
 * 告知目标道途、起打重数与劫云、九品圆满加成、专属磨炼及「置顶插队不清空原队列」规则；
 * 确认后下发 `progression.jindan.tribulation` 并立即切入战斗舞台迎接天劫。
 */
export const JindanTribulationConfirmModal = memo(function JindanTribulationConfirmModal({
  open,
  initialPathId = null,
  expCost,
  onClose,
}: {
  open: boolean
  initialPathId?: string | null
  expCost: number
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const pathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const pendingWaves = useGameStore(state => state.stats.jindanPendingWaves ?? null)
  const { tribulationBlockReason } = useTribulationStatus()

  const hasAnyGrade = useMemo(
    () => Boolean(pathGrades && Object.keys(pathGrades).length > 0),
    [pathGrades],
  )

  const confirmMeta = getJindanPathMeta(initialPathId)
  const confirmEffectiveWave = resolveJindanEffectiveWave(initialPathId, pathGrades, pendingWaves)
  const isTargetMaxed = confirmEffectiveWave >= JINDAN_MAX_GRADE
  const confirmStartWave = Math.min(JINDAN_MAX_GRADE, confirmEffectiveWave + 1)

  const blockReason = isTargetMaxed ? t('insight.jindan.maxedStatus') : tribulationBlockReason

  const handleConfirm = () => {
    if (!confirmMeta || blockReason !== null) return
    gameClient.sendCommand('progression.jindan.tribulation', { pathId: confirmMeta.id })
    onClose()
    // 确认渡劫后直接切到战斗舞台，立即迎接天劫降临
    useUiStore.getState().setActiveTab('combat')
  }

  return (
    <Modal
      className="jindan-confirm-modal"
      labelledBy="jindan-tribulation-confirm-title"
      onClose={onClose}
      open={open && confirmMeta !== null}
      size="medium"
    >
      {confirmMeta && (
        <div className="jindan-confirm-content">
          <div className="jindan-confirm-header">
            <Icon name="bolt" size={18} />
            <h3 id="jindan-tribulation-confirm-title">
              {t('insight.jindan.confirmTitle', { name: getJindanPathName(confirmMeta.id) })}
            </h3>
          </div>

          <div className="jindan-confirm-summary">
            <TribulationMetrics expCost={expCost} />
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

          {blockReason ? (
            <div className="jindan-confirm-warning" role="alert">
              <strong>{blockReason}</strong>
            </div>
          ) : (
            <div className="jindan-confirm-info" role="note">
              <strong>{t('insight.jindan.confirmQueuePreserveTitle')}</strong>
              <p>{t('insight.jindan.confirmQueuePreserveBody')}</p>
            </div>
          )}

          <ul className="jindan-confirm-rules">
            <li>{t('insight.jindan.costRule')}</li>
            <li>{t('insight.jindan.failureRule')}</li>
            <li>{t('insight.jindan.confirmRule1')}</li>
            <li>{t('insight.jindan.confirmRule2')}</li>
            <li>{hasAnyGrade ? t('insight.jindan.confirmRule3Formed') : t('insight.jindan.confirmRule3Pending')}</li>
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
 * 突破凝丹二次确认弹窗（击破至少 1 重天劫后解锁的「突破」入口 & 金丹面板待凝丹卡片共用）
 *
 * 确认后发送 `progression.jindan.condense`，将目标道途已积蓄的待凝丹重数正式凝成金丹并立即生效。
 */
export const JindanCondenseConfirmModal = memo(function JindanCondenseConfirmModal({
  open,
  pathId,
  onClose,
}: {
  open: boolean
  pathId: string | null
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const realmLevel = useGameStore(state => state.stats.realmLevel ?? 1)
  const pathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const pendingWaves = useGameStore(state => state.stats.jindanPendingWaves ?? null)
  const inTribulation = useGameStore(state =>
    state.queue.entries.some(entry => entry.executionKind === 'tribulation'),
  )

  const meta = getJindanPathMeta(pathId)
  const pendingWave = meta ? (pendingWaves?.[meta.id] ?? 0) : 0
  const hasAnyGrade = Boolean(pathGrades && Object.keys(pathGrades).length > 0)
  const isNineGrade = pendingWave >= JINDAN_MAX_GRADE
  const targetTitle = meta && pendingWave >= 1 ? formatJindanTitle(meta.id, pendingWave) : ''

  const blockReason: string | null = inTribulation
    ? t('insight.jindan.blockedCondenseInTribulation')
    : pendingWave < 1
      ? t('insight.jindan.blockedNeedWaveOne')
      : null

  const handleConfirm = () => {
    if (!meta || blockReason !== null) return
    gameClient.sendCommand('progression.jindan.condense', { pathId: meta.id })
    onClose()
  }

  return (
    <Modal
      className="jindan-confirm-modal"
      labelledBy="jindan-condense-confirm-title"
      onClose={onClose}
      open={open && meta !== null}
      size="medium"
    >
      {meta && (
        <div className="jindan-confirm-content">
          <div className="jindan-confirm-header">
            <Icon name="bolt" size={18} />
            <h3 id="jindan-condense-confirm-title">
              {t('insight.jindan.condenseConfirmTitle', { title: targetTitle || getJindanPathName(meta.id) })}
            </h3>
          </div>

          <div className="jindan-confirm-summary">
            <div className="jindan-confirm-row">
              <span>{t('insight.jindan.condenseResultLabel')}</span>
              <strong className={`pill-tone--${meta.tone}`}>{targetTitle}</strong>
            </div>
            <div className="jindan-confirm-row">
              <span>{t('insight.jindan.condenseImmediateEffectLabel')}</span>
              <strong>{formatJindanEffectText(t, meta, pendingWave)}</strong>
            </div>
            {!isNineGrade && (
              <div className="jindan-confirm-row">
                <span>{t('insight.jindan.confirmBenefitLabel')}</span>
                <span>{formatJindanEffectText(t, meta, JINDAN_MAX_GRADE)}</span>
              </div>
            )}
          </div>

          {blockReason ? (
            <div className="jindan-confirm-warning" role="alert">
              <strong>{blockReason}</strong>
            </div>
          ) : (
            <div className="jindan-confirm-info" role="note">
              <strong>
                {isNineGrade
                  ? t('insight.jindan.condenseNineGradeNoteTitle')
                  : t('insight.jindan.condensePartialNoteTitle', { wave: pendingWave, total: JINDAN_MAX_GRADE })}
              </strong>
              <p>
                {!hasAnyGrade && realmLevel === JINDAN_REALM_LEVEL
                  ? t('insight.jindan.condenseBreakthroughBody')
                  : t('insight.jindan.condenseFollowupBody')}
              </p>
            </div>
          )}

          <div className="jindan-confirm-footer">
            <button className="ghost-button" onClick={onClose} type="button">
              {t('common.cancel')}
            </button>
            <button
              className="insight-breakthrough-btn"
              disabled={blockReason !== null}
              onClick={handleConfirm}
              type="button"
            >
              {t('insight.jindan.condenseConfirmBtn')}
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
 * 1. 顶部道果概览卡：展示当前激活金丹称号（或首次凝丹前的当前择道与待凝丹重数）、已证道途计数、道行加成及天劫规则摘要；
 * 2. 四脉筛选栏（全部 / 攻伐 / 疾行 / 镇守 / 奇道），复走通用 OptionToggle；
 * 3. 十五道途卡片网格：展示道号、品阶/待凝丹徽章、当前生效与满九品属性增益、专属天劫磨炼悬停说明、免渡劫一键切换、凝丹与引动天劫入口；
 * 4. 渡劫二次确认弹窗 & 凝丹确认弹窗：均走置顶插队不清空原队列语义。
 */
export const JindanPanel = memo(function JindanPanel({
  expCost,
}: {
  expCost: number
}): React.JSX.Element {
  const t = useT()
  const [pulseFilter, setPulseFilter] = useState<PulseFilter>('all')
  const [confirmPathId, setConfirmPathId] = useState<string | null>(null)
  const [condensePathId, setCondensePathId] = useState<string | null>(null)

  const realmLevel = useGameStore(state => state.stats.realmLevel ?? 1)
  const activePathId = useGameStore(state => state.stats.jindanActivePathId ?? null)
  const pathGrades = useGameStore(state => state.stats.jindanPathGrades ?? null)
  const selectedPathId = useGameStore(state => state.stats.jindanSelectedPathId ?? null)
  const pendingWaves = useGameStore(state => state.stats.jindanPendingWaves ?? null)
  const serverActiveGrade = useGameStore(state => state.stats.jindanActiveGrade ?? 0)
  const serverTitle = useGameStore(state => state.stats.jindanTitle ?? '')
  const traitIds = useGameStore(state => state.stats.traitIds ?? null)
  const { inTribulation, tribulationBlockReason } = useTribulationStatus()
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
  const selectedMeta = !hasAnyGrade ? getJindanPathMeta(selectedPathId) : null
  const selectedPendingWave = selectedMeta ? (pendingWaves?.[selectedMeta.id] ?? 0) : 0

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

  const handleSelectPath = (pathId: string) => {
    gameClient.sendCommand('progression.jindan.select', { pathId })
  }

  return (
    <div className="jindan-panel">
      <JindanStorage />
      {/* 顶部道果概览卡 */}
      <div className="jindan-hero-card">
        <div className="jindan-hero-main">
          <div className="jindan-hero-title-row">
            <span className="jindan-hero-badge">{t('insight.jindan.sectionBadge')}</span>
            {activeTitle ? (
              <strong className={`jindan-active-title pill-tone--${activeMeta?.tone ?? 'gold'}`}>
                {activeTitle}
              </strong>
            ) : selectedMeta ? (
              <strong className={`jindan-active-title pill-tone--${selectedMeta.tone}`}>
                {selectedPendingWave >= 1
                  ? t('insight.jindan.heroPendingWithWave', {
                      name: getJindanPathName(selectedMeta.id),
                      wave: selectedPendingWave,
                      total: JINDAN_MAX_GRADE,
                    })
                  : t('insight.jindan.heroSelectedNoWave', {
                      name: getJindanPathName(selectedMeta.id),
                    })}
              </strong>
            ) : (
              <strong className="jindan-active-title is-unformed">
                {t('insight.jindan.unformedTitle')}
              </strong>
            )}
            <FloatingTooltip
              placement="top"
              title={<div style={{ whiteSpace: 'pre-line' }}>{[t('insight.jindan.costRule'), t('insight.jindan.failureRule'), t('insight.jindan.rulesTooltip')].join('\n')}</div>}
              tone="gold"
            >
              <span className="jindan-rules-hint enhancement-term" tabIndex={0}>
                {t('insight.jindan.rulesLabel')}
              </span>
            </FloatingTooltip>
          </div>
          <TribulationMetrics expCost={expCost} />
          <p className="jindan-hero-desc">
            {activeMeta && activeGrade > 0
              ? t('insight.jindan.activeEffectSummary', {
                  effect: formatJindanEffectText(t, activeMeta, activeGrade),
                })
              : selectedMeta && selectedPendingWave >= 1
                ? t('insight.jindan.heroPendingDesc', {
                    title: formatJindanTitle(selectedMeta.id, selectedPendingWave),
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
          const pendingWave = pendingWaves?.[meta.id] ?? 0
          const effectiveWave = Math.max(grade, pendingWave)
          const isProven = grade >= 1
          const hasPending = !isProven && pendingWave >= 1
          const isActive = activePathId === meta.id && isProven
          const isSelected = !hasAnyGrade && selectedPathId === meta.id
          const isMaxed = effectiveWave >= JINDAN_MAX_GRADE
          const nextWave = Math.min(JINDAN_MAX_GRADE, effectiveWave + 1)
          const switchBlock = isProven && !isActive ? getSwitchBlockReason(meta.id) : null

          return (
            <article
              className={`jindan-path-card${isActive ? ' is-active' : ''}${isProven ? ' is-proven' : ''}${hasPending ? ' is-pending' : ''}${isMaxed ? ' is-maxed' : ''}`}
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
                  {isSelected && (
                    <span className="jindan-pending-pill">{t('insight.jindan.currentSelectedShort')}</span>
                  )}
                </div>
                <span className={`jindan-grade-badge${isProven && isMaxed ? ' is-nine' : isProven ? ' is-proven' : hasPending ? ' is-pending' : ''}`}>
                  {isProven
                    ? formatJindanGradeZh(grade)
                    : hasPending
                      ? t('insight.jindan.pendingBadge', { wave: pendingWave })
                      : t('insight.jindan.unprovenShort')}
                </span>
              </header>

              <div className="jindan-path-body">
                <div className="jindan-path-effect">
                  {isProven ? (
                    <strong className="jindan-path-effect-cur">
                      {t('insight.jindan.currentEffectPrefix')} {formatJindanEffectText(t, meta, grade)}
                    </strong>
                  ) : hasPending ? (
                    <strong className="jindan-path-effect-cur">
                      {t('insight.jindan.pendingEffectPrefix')} {formatJindanEffectText(t, meta, pendingWave)}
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
                      className={`jindan-grade-pip${idx < grade ? ' is-filled' : idx < pendingWave ? ' is-pending' : ''}`}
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
                ) : hasPending ? (
                  <button
                    className="ghost-button jindan-action-btn"
                    disabled={inTribulation}
                    onClick={() => setCondensePathId(meta.id)}
                    type="button"
                  >
                    {t('insight.jindan.condenseCardBtn')}
                  </button>
                ) : null}

                {isMaxed ? (
                  <span className="jindan-maxed-pill">
                    {isProven ? t('insight.jindan.maxedStatus') : t('insight.jindan.pendingMaxedShort')}
                  </span>
                ) : tribulationBlockReason ? (
                  <FloatingTooltip placement="top" title={tribulationBlockReason} tone="danger">
                    <span className="jindan-disabled-btn-anchor" tabIndex={0}>
                      <button
                        className="insight-breakthrough-btn jindan-tribulate-btn"
                        disabled
                        type="button"
                      >
                        {effectiveWave >= 1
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
                    {effectiveWave >= 1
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
        expCost={expCost}
        initialPathId={confirmPathId}
        onClose={() => setConfirmPathId(null)}
        open={confirmPathId !== null}
      />

      {/* 待凝丹道途确认凝丹弹窗 */}
      <JindanCondenseConfirmModal
        onClose={() => setCondensePathId(null)}
        open={condensePathId !== null}
        pathId={condensePathId}
      />
    </div>
  )
})
