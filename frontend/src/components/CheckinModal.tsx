import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  CHECKIN_REWARD_ITEM_ID,
  formatCountdownClock,
  formatMonthlyCardRemaining,
  getChinaDayOfWeekIndexMonday,
  getNextChinaResetUnixSeconds,
  normalizeCheckinFortuneTier,
  resolveFortuneVisualTone,
  useCheckinStore,
} from '../game/checkinStore'
import { useDocumentVisible } from '../game/combatVfxStore'
import { formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { findItemInCatalog, resolveCatalogItemMetadata } from '../game/ids'
import { useI18nStore, useT } from '../i18n'
import { FloatingInfoCard, FloatingPopover } from './FloatingPopover'
import { Icon } from './Icon'
import { ItemIcon, ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Modal } from './Modal'

export interface CheckinModalProps {
  /** 弹窗开启状态 */
  open: boolean
  /** 关闭弹窗回调 */
  onClose: () => void
}

const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const
const NORMAL_MERIT_ITEM_ID = 'item.gongde'

/**
 * 每日签到独立高密度弹窗：
 * - 复用公共 Modal + ItemTile / ItemTooltipTarget / ItemIcon，适配深浅双主题与横竖屏自适应布局；
 * - 展示今日签到获得功德、当前持有功德、今日气运与本周气运（道劫签文）、连续与累计签到天数、本周/本月统计与跨日倒计时；
 * - 界面保持简洁清晰，不展示底层概率区间与数值公式细节。
 */
export function CheckinModal({ open, onClose }: CheckinModalProps): React.JSX.Element | null {
  const t = useT()
  const titleId = useId()
  const status = useCheckinStore(state => state.status)
  const summary = useCheckinStore(state => state.summary)
  const loading = useCheckinStore(state => state.loading)
  const claiming = useCheckinStore(state => state.claiming)
  const error = useCheckinStore(state => state.error)
  const lastClaimResult = useCheckinStore(state => state.lastClaimResult)
  const refreshStatus = useCheckinStore(state => state.refreshStatus)
  const claim = useCheckinStore(state => state.claim)
  const documentVisible = useDocumentVisible()

  const itemsCatalog = useGameStore(state => state.items)
  const boundMeritOwned = useGameStore(state =>
    open ? (state.inventory.find(entry => entry.itemId === CHECKIN_REWARD_ITEM_ID)?.amount ?? 0) : 0,
  )
  const normalMeritOwned = useGameStore(state =>
    open ? (state.inventory.find(entry => entry.itemId === NORMAL_MERIT_ITEM_ID)?.amount ?? 0) : 0,
  )
  const locale = useI18nStore(state => state.locale)

  // 打开弹窗时拉取最新权威签到状态；若恰好跨日则同步校正。
  useEffect(() => {
    if (!open) return
    void refreshStatus()
  }, [open, refreshStatus])

  // 每秒更新距离明日 UTC+8 零点的倒计时（以最近一次服务端基准时间校准）。
  const [nowSeconds, setNowSeconds] = useState(() => Math.floor(Date.now() / 1000))
  const autoResetRefreshedAtRef = useRef<number | null>(null)
  useEffect(() => {
    if (!open || !documentVisible) return undefined
    const computeServerNow = (): number => {
      const s = useGameStore.getState()
      if (s.serverTimeUnixSeconds > 0) {
        const elapsedSinceSync = Math.max(0, (performance.now() - s.lastSyncPerformanceTime) / 1000)
        return Math.floor(s.serverTimeUnixSeconds + elapsedSinceSync)
      }
      return Math.floor(Date.now() / 1000)
    }
    const syncNow = (): void => {
      const currentNow = computeServerNow()
      setNowSeconds(currentNow)
      const currentReset = useCheckinStore.getState().status?.nextResetUnixSeconds ?? null
      if (
        currentReset !== null &&
        currentNow >= currentReset &&
        autoResetRefreshedAtRef.current !== currentReset
      ) {
        autoResetRefreshedAtRef.current = currentReset
        void refreshStatus({ silent: true })
      }
    }
    syncNow()
    const timer = window.setInterval(syncNow, 1000)
    return () => window.clearInterval(timer)
  }, [documentVisible, open, refreshStatus])

  const rewardDef = useMemo(
    () => findItemInCatalog(itemsCatalog, CHECKIN_REWARD_ITEM_ID) ?? null,
    [itemsCatalog],
  )
  const rewardMeta = useMemo(
    () => resolveCatalogItemMetadata(CHECKIN_REWARD_ITEM_ID, { itemDefinition: rewardDef, t }),
    [rewardDef, t],
  )

  const totalMeritOwned = boundMeritOwned + normalMeritOwned

  if (!open) return null

  const canClaimToday = status?.canClaimToday ?? summary?.canClaimToday ?? false
  const todayDate = status?.todayDate ?? summary?.todayDate ?? '--'
  const streakDays = status?.streakDays ?? summary?.streakDays ?? 0
  const totalDays = status?.totalDays ?? summary?.totalDays ?? 0
  const lastRewardMerit = status?.lastRewardMerit ?? summary?.lastRewardMerit ?? null
  const todayRewardMerit = !canClaimToday
    ? (lastClaimResult?.rewardMerit ?? status?.todayRewardMerit ?? lastRewardMerit)
    : null
  const fourthMetricMerit = canClaimToday ? lastRewardMerit : todayRewardMerit
  const isFreshClaim = Boolean(lastClaimResult?.claimed && !canClaimToday)

  const todayFortuneTier = !canClaimToday ? normalizeCheckinFortuneTier(status?.todayFortuneTier) : null
  const weekFortuneTier = normalizeCheckinFortuneTier(status?.weekFortuneTier)
  const todayFortuneTone = resolveFortuneVisualTone(todayFortuneTier)
  const weekFortuneTone = resolveFortuneVisualTone(weekFortuneTier)

  const weekDays = status?.weekDays ?? 0
  const weekMerit = status?.weekMerit ?? 0
  const weekDaysMask = status?.weekDaysMask ?? 0
  const monthDays = status?.monthDays ?? 0
  const monthMerit = status?.monthMerit ?? 0

  const currentDowIndex = getChinaDayOfWeekIndexMonday(nowSeconds)
  const nextResetUnix = status?.nextResetUnixSeconds ?? getNextChinaResetUnixSeconds(nowSeconds)
  const countdownText = formatCountdownClock(nextResetUnix - nowSeconds)

  const monthlyCardExpiresAtUnix = status?.monthlyCardExpiresAtUnixSeconds ?? summary?.monthlyCardExpiresAtUnixSeconds ?? null
  const monthlyCardFreeAvatarAvailable = status?.monthlyCardFreeAvatarAvailable ?? summary?.monthlyCardFreeAvatarAvailable ?? false
  const monthlyCardRemainingSeconds = monthlyCardExpiresAtUnix !== null ? monthlyCardExpiresAtUnix - nowSeconds : 0
  const monthlyCardActive = monthlyCardRemainingSeconds > 0
  const monthlyCardRemainingText = monthlyCardActive ? formatMonthlyCardRemaining(monthlyCardRemainingSeconds, t) : null
  const monthlyCardExpiryDateText = monthlyCardActive && monthlyCardExpiresAtUnix !== null
    ? new Date(monthlyCardExpiresAtUnix * 1000).toLocaleString(locale, {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : null

  return (
    <Modal
      className="checkin-modal"
      labelledBy={titleId}
      onClose={onClose}
      open={open}
      size="medium"
    >
      <div className="checkin-modal-inner">
        <header className="checkin-header">
          <div className="checkin-header-brand">
            <span aria-hidden="true" className="checkin-title-icon">
              <Icon name="checkin" size={16} />
            </span>
            <h2 className="checkin-title" id={titleId}>{t('app.checkin.title')}</h2>
            <span className="checkin-date-pill">{t('app.checkin.dateBadge', { date: todayDate })}</span>
            <FloatingPopover
              content={(
                <FloatingInfoCard
                  badge={monthlyCardActive && monthlyCardRemainingText
                    ? t('app.checkin.monthlyCardStatusActive', { remaining: monthlyCardRemainingText })
                    : t('app.checkin.monthlyCardStatusInactive')}
                  lines={[
                    ...(monthlyCardExpiryDateText
                      ? [t('app.checkin.monthlyCardExpiresAt', { date: monthlyCardExpiryDateText })]
                      : []),
                    `· ${t('app.checkin.monthlyCardPerkShop')}`,
                    `· ${t('app.checkin.monthlyCardPerkMail')}`,
                    `· ${t('app.checkin.monthlyCardPerkOffline')}`,
                    `· ${t(monthlyCardFreeAvatarAvailable ? 'app.checkin.monthlyCardPerkAvatarAvailable' : 'app.checkin.monthlyCardPerkAvatarInactive')}`,
                  ]}
                  title={t('app.checkin.monthlyCardCardTitle')}
                  badgeTone={monthlyCardActive ? 'gold' : 'muted'}
                />
              )}
              displayContents
              openDelay={60}
              placement="bottom"
              size="medium"
            >
              <button
                className={`checkin-monthly-pill ${monthlyCardActive ? 'is-active' : 'is-inactive'}`}
                type="button"
              >
                <ItemIcon className="checkin-monthly-icon" itemId="item.monthly-card" />
                <span>
                  {monthlyCardActive && monthlyCardRemainingText
                    ? t('app.checkin.monthlyCardBadgeActive', { remaining: monthlyCardRemainingText })
                    : t('app.checkin.monthlyCardBadgeInactive')}
                </span>
              </button>
            </FloatingPopover>
          </div>
          <span className={`checkin-status-pill ${canClaimToday ? 'is-claimable' : 'is-claimed'}`}>
            {canClaimToday ? t('app.checkin.statusClaimable') : t('app.checkin.statusClaimed')}
          </span>
        </header>

        {loading && !status ? (
          <div className="checkin-loading-box">{t('app.checkin.loadingText')}</div>
        ) : error && !status ? (
          <div className="checkin-error-box">
            <p>{error}</p>
            <button className="checkin-retry-btn" onClick={() => void refreshStatus()} type="button">
              {t('app.checkin.retryButton')}
            </button>
          </div>
        ) : (
          <div className="checkin-body-grid">
            {/* 左栏：功德赏赐主卡、即时持仓、领取操作/今日收获回执 */}
            <section className="checkin-stage-col">
              <div className="checkin-hero-card">
                <div className="checkin-hero-top">
                  <ItemTooltipTarget
                    className="checkin-hero-anchor"
                    definition={rewardDef ?? undefined}
                    itemId={CHECKIN_REWARD_ITEM_ID}
                    metadata={rewardMeta}
                  >
                    <ItemTile
                      category={rewardMeta.category}
                      className="checkin-hero-tile"
                      enhancementLevel={0}
                      itemId={CHECKIN_REWARD_ITEM_ID}
                      level={rewardMeta.level}
                      name={rewardMeta.label}
                      rarity={rewardMeta.rarity}
                    />
                  </ItemTooltipTarget>
                  <div className="checkin-hero-meta">
                    <span className="checkin-hero-name">{t('app.checkin.rewardTitle')}</span>
                    <p className="checkin-hero-sub">{t('app.checkin.rewardSub')}</p>
                  </div>
                </div>

                <div className="checkin-wallet-strip">
                  <div className="checkin-wallet-cell">
                    <span className="checkin-wallet-label">{t('app.checkin.walletBoundLabel')}</span>
                    <span className="checkin-wallet-val">
                      <ItemIcon className="checkin-inline-icon" itemId={CHECKIN_REWARD_ITEM_ID} />
                      <span>{formatNumber(boundMeritOwned, { showDecimals: false })}</span>
                    </span>
                  </div>
                  <div className="checkin-wallet-divider" aria-hidden="true" />
                  <div className="checkin-wallet-cell">
                    <span className="checkin-wallet-label">{t('app.checkin.walletTotalLabel')}</span>
                    <span className="checkin-wallet-val">
                      <ItemIcon className="checkin-inline-icon" itemId={NORMAL_MERIT_ITEM_ID} />
                      <span>{formatNumber(totalMeritOwned, { showDecimals: false })}</span>
                    </span>
                  </div>
                </div>
              </div>

              {canClaimToday ? (
                <div className="checkin-action-card is-ready">
                  <p className="checkin-action-hint">{t('app.checkin.streakPrompt')}</p>
                  {error && status && (
                    <p className="checkin-inline-error" role="alert">{error}</p>
                  )}
                  <button
                    className="checkin-claim-btn"
                    disabled={claiming}
                    onClick={() => void claim()}
                    type="button"
                  >
                    <Icon name="checkin" size={16} />
                    <span>{claiming ? t('app.checkin.claimingButton') : t('app.checkin.claimButton')}</span>
                  </button>
                </div>
              ) : (
                <div className={`checkin-receipt-card${isFreshClaim ? ' is-fresh' : ''}`}>
                  {error && status && (
                    <p className="checkin-inline-error" role="alert">{error}</p>
                  )}
                  <div className="checkin-receipt-head">
                    <span className="checkin-receipt-title">{t('app.checkin.todayObtainedLabel')}</span>
                    {isFreshClaim && (
                      <span className="checkin-receipt-badge">{t('app.checkin.receiptFreshBadge')}</span>
                    )}
                  </div>
                  {todayRewardMerit !== null && (
                    <div className="checkin-receipt-amount">
                      <ItemIcon className="checkin-receipt-icon" itemId={CHECKIN_REWARD_ITEM_ID} />
                      <strong>{t('app.checkin.receiptAmount', { amount: formatNumber(todayRewardMerit, { showDecimals: false }) })}</strong>
                      {todayFortuneTier && (
                        <span className={`checkin-fortune-pill tone-${todayFortuneTone}`}>
                          {t(`app.checkin.fortune.${todayFortuneTier}`)}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="checkin-receipt-foot">
                    <span className="checkin-reset-row">
                      <Icon name="hourglass" size={13} />
                      <span>{t('app.checkin.nextResetLabel')}</span>
                      <strong className="checkin-countdown">{countdownText}</strong>
                    </span>
                    <button className="checkin-claim-btn is-done" disabled type="button">
                      {t('app.checkin.claimedButton')}
                    </button>
                  </div>
                </div>
              )}
            </section>

            {/* 右栏：气运/连签 2×2 宫格 + 本周7日条 + 本月统计 + 极简提示 */}
            <section className="checkin-stats-col">
              <div className="checkin-metrics-grid">
                <div className="checkin-metric-cell">
                  <span className="checkin-metric-label">{t('app.checkin.metricTodayFortuneLabel')}</span>
                  <strong className={`checkin-metric-value fortune-${todayFortuneTone}`}>
                    {todayFortuneTier
                      ? t(`app.checkin.fortune.${todayFortuneTier}`)
                      : t('app.checkin.fortunePending')}
                  </strong>
                </div>
                <div className="checkin-metric-cell">
                  <span className="checkin-metric-label">{t('app.checkin.metricWeekFortuneLabel')}</span>
                  <strong className={`checkin-metric-value fortune-${weekFortuneTone}`}>
                    {weekFortuneTier
                      ? t(`app.checkin.fortune.${weekFortuneTier}`)
                      : t('app.checkin.fortuneNone')}
                  </strong>
                </div>
                <div className="checkin-metric-cell">
                  <span className="checkin-metric-label">{t('app.checkin.metricStreakLabel')}</span>
                  <strong className="checkin-metric-value is-gold">
                    {t('app.checkin.metricDaysUnit', { days: streakDays })}
                  </strong>
                  <span className="checkin-metric-sub">
                    {t('app.checkin.metricTotalSub', { days: totalDays })}
                  </span>
                </div>
                <div className="checkin-metric-cell">
                  <span className="checkin-metric-label">
                    {canClaimToday ? t('app.checkin.metricLastLabel') : t('app.checkin.metricTodayGainLabel')}
                  </span>
                  <strong className="checkin-metric-value">
                    {fourthMetricMerit !== null
                      ? t('app.checkin.metricMeritUnit', { amount: formatNumber(fourthMetricMerit, { showDecimals: false }) })
                      : t('app.checkin.metricLastEmpty')}
                  </strong>
                </div>
              </div>

              <div className="checkin-period-card">
                <div className="checkin-period-head">
                  <span className="checkin-period-title">{t('app.checkin.weekTitle')}</span>
                  <span className="checkin-period-summary">
                    {t('app.checkin.periodSummary', {
                      days: weekDays,
                      merit: formatNumber(weekMerit, { showDecimals: false }),
                    })}
                  </span>
                </div>
                <div className="checkin-week-strip">
                  {WEEKDAY_KEYS.map((dayKey, index) => {
                    const signed = (weekDaysMask & (1 << index)) !== 0
                    const isToday = index === currentDowIndex
                    return (
                      <div
                        className={`checkin-week-day${signed ? ' is-signed' : ''}${isToday ? ' is-today' : ''}`}
                        key={dayKey}
                      >
                        <span className="checkin-week-label">{t(`app.checkin.weekdays.${dayKey}`)}</span>
                        <span className="checkin-week-mark" aria-hidden="true">
                          {signed ? '✓' : isToday ? '·' : ''}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="checkin-month-card">
                <span className="checkin-period-title">{t('app.checkin.monthTitle')}</span>
                <span className="checkin-period-summary">
                  {t('app.checkin.periodSummary', {
                    days: monthDays,
                    merit: formatNumber(monthMerit, { showDecimals: false }),
                  })}
                </span>
              </div>

              <p className="checkin-simple-hint">{t('app.checkin.simpleHint')}</p>
            </section>
          </div>
        )}
      </div>
    </Modal>
  )
}
