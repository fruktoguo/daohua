import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatNumber } from '../../game/format'
import { resolveAssetLabel } from '../../game/ids'
import { buildOrderChatMarkup } from '../../game/chatMarkup'
import { shareToChat } from '../../game/chatShare'
import {
  computeNpcOfferSettleProgress,
  computeNpcOfferTradePreview,
  countActiveNpcOffers,
  reconcileLocalNpcOffers,
  resolveEffectiveNpcOffers,
} from '../../game/marketNpcOffer'
import { useDocumentVisible } from '../../game/combatVfxStore'
import { isExternalLocaleActive } from '../../game/entityNames'
import { useMarketStore } from '../../game/marketStore'
import { ItemIcon, ItemReference } from '../ItemDisplay'
import { Icon } from '../Icon'
import { UnitNumber } from '../UnitNumber'
import { getT, useI18nStore, useT } from '../../i18n'
import { useGameStore } from '../../game/gameStore'
import type { MarketNpcOffer, MarketOrder } from '../../game/types'
import { ApiResponseError, acceptMarketNpcOffer, declineMarketNpcOffer, resolveApiErrorMessage, settleMarketNpcOffer } from '../../network/apiClient'
import { gameClient } from '../../network/gameClient'
import { getSessionGeneration } from '../../network/sessionState'
import { useMountedTimeout } from '../../hooks/useMountedTimeout'

function resolveNpcOfferErrorReason(error: unknown): string {
  const tr = getT()
  if (!isExternalLocaleActive()) {
    return resolveApiErrorMessage(error, undefined, 'market.npcOffer.errorUnavailable', tr)
  }
  const raw = error instanceof Error ? error.message : String(error)
  const code = error instanceof ApiResponseError ? error.code : undefined
  if (code === 'NOTFOUND') return tr('market.npcOffer.errorNotFound')
  if (code === 'MARKET_NOT_READY') return tr('market.npcOffer.errorMarketNotReady')
  if (code === 'INVALIDARGUMENT') {
    const match = raw.match(/补交\s*(\d+)\s*灵石/)
    return match ? tr('market.npcOffer.errorInsufficientSpirit', { amount: match[1] }) : tr('market.npcOffer.errorUnavailable')
  }
  if (code === 'CONFLICT' || code === 'OWNERORDEREXISTS' || code === 'DUPLICATE') {
    return tr('market.npcOffer.errorConflict')
  }
  return resolveApiErrorMessage(error, undefined, 'market.npcOffer.errorUnavailable', tr)
}

/** 个人订单管理面板 Props */
interface MarketOwnOrdersProps {
  /** 个人当前活跃挂单列表 */
  orders: readonly MarketOrder[]
  /** 订单状态变动刷新回调 */
  onChanged: () => void
}

/** 5 秒持续进度交割条组件：以 50ms 节拍平滑填充并在到点时幂等触发结算 */
const MarketNpcOfferProgressBar = memo(function MarketNpcOfferProgressBar({
  order,
  offer,
  onOfferUpdated,
  onSettled,
}: {
  order: MarketOrder
  offer: MarketNpcOffer
  onOfferUpdated: (orderId: string, nextOffer: MarketNpcOffer | null) => void
  onSettled: () => void
}): React.JSX.Element {
  const t = useT()
  const documentVisible = useDocumentVisible()
  const setNotice = useGameStore(state => state.setNotice)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [retryTick, setRetryTick] = useState(0)
  const settleDispatchedRef = useRef(false)
  const settledRef = useRef(false)

  useEffect(() => {
    settleDispatchedRef.current = false
    settledRef.current = false
    setRetryTick(0)
    setNowMs(Date.now())
  }, [offer.orderId, offer.settleAt])

  const progress = computeNpcOfferSettleProgress(offer, nowMs)

  useEffect(() => {
    if (progress.readyToSettle) return undefined
    if (!documentVisible) {
      const snapshot = computeNpcOfferSettleProgress(
        {
          status: offer.status,
          acceptedAt: offer.acceptedAt,
          settleAt: offer.settleAt,
          serverNow: offer.serverNow,
          receivedAtMs: offer.receivedAtMs,
        },
        Date.now(),
      )
      const wakeDelayMs = Math.max(20, Math.ceil(snapshot.remainingSeconds * 1000) + 20)
      const timerId = window.setTimeout(() => setNowMs(Date.now()), wakeDelayMs)
      return () => window.clearTimeout(timerId)
    }
    setNowMs(Date.now())
    const id = window.setInterval(() => {
      setNowMs(Date.now())
    }, 50)
    return () => window.clearInterval(id)
  }, [documentVisible, progress.readyToSettle, offer.status, offer.acceptedAt, offer.settleAt, offer.serverNow, offer.receivedAtMs])

  useEffect(() => {
    if (!progress.readyToSettle || settleDispatchedRef.current || settledRef.current) return undefined
    settleDispatchedRef.current = true
    const generation = getSessionGeneration()
    let disposed = false
    let retryTimer: number | null = null
    void settleMarketNpcOffer(offer.orderId)
      .then(result => {
        if (disposed || generation !== getSessionGeneration()) return
        if (result.settled) {
          settledRef.current = true
          onOfferUpdated(offer.orderId, null)
          const tr = getT()
          const state = useGameStore.getState()
          const baseItemName = resolveAssetLabel(order.itemId, state.items, state.equipment)
          const itemLabel = order.enhancementLevel > 0 ? `${baseItemName} +${order.enhancementLevel}` : baseItemName
          setNotice(tr(
            order.side === 'buy' ? 'market.npcOffer.settledBuyNotice' : 'market.npcOffer.settledSellNotice',
            {
              item: itemLabel,
              quantity: formatNumber(Math.round(result.filledQuantity)),
              price: formatNumber(Math.round(result.executionPrice)),
            },
          ))
          onSettled()
        } else if (result.offer) {
          // 服务端尚未到达绝对时刻（极微小时钟偏移），短暂重试一次。
          onOfferUpdated(offer.orderId, result.offer)
          retryTimer = window.setTimeout(() => {
            if (!disposed && generation === getSessionGeneration()) {
              settleDispatchedRef.current = false
              setRetryTick(tick => tick + 1)
            }
          }, 250)
        } else {
          // 服务端已将该议价置为 invalidated（余额不足补差 / 额度已满 / 原单已变动）：释放本地锁定并提示原因。
          settledRef.current = true
          onOfferUpdated(offer.orderId, null)
          setNotice(!isExternalLocaleActive() && result.message ? result.message : getT()('market.npcOffer.settleInvalidatedNotice'))
          onSettled()
        }
      })
      .catch(() => {
        if (!disposed && generation === getSessionGeneration()) {
          // 后台 1s 循环也会自动结算，交回刷新同步最新状态。
          onOfferUpdated(offer.orderId, null)
          onSettled()
        }
      })
    return () => {
      disposed = true
      if (retryTimer !== null) window.clearTimeout(retryTimer)
    }
  }, [offer.orderId, onOfferUpdated, onSettled, order.enhancementLevel, order.itemId, order.side, progress.readyToSettle, retryTick, setNotice])

  const percent = Math.round(progress.ratio * 100)
  const npcDisplayName = t('market.npcOffer.npcName')
  return (
    <div className="market-npc-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className="market-npc-progress-head">
        <span>{t('market.npcOffer.settlingLabel', { npc: npcDisplayName })}</span>
        <span>
          {progress.readyToSettle
            ? t('market.npcOffer.settlingFinalizing')
            : t('market.npcOffer.settlingRemaining', { seconds: progress.remainingSeconds.toFixed(1) })}
        </span>
      </div>
      <div className="market-npc-progress-track">
        <div className="market-npc-progress-fill" style={{ width: `${Math.max(4, percent)}%` }} />
      </div>
    </div>
  )
})

/** 单笔挂单下的云游散修传音议价面板 */
const MarketNpcOfferCard = memo(function MarketNpcOfferCard({
  order,
  offer,
  onOfferUpdated,
  onChanged,
}: {
  order: MarketOrder
  offer: MarketNpcOffer
  onOfferUpdated: (orderId: string, nextOffer: MarketNpcOffer | null) => void
  onChanged: () => void
}): React.JSX.Element {
  const t = useT()
  const setNotice = useGameStore(state => state.setNotice)
  const [submitting, setSubmitting] = useState<'accept' | 'decline' | null>(null)
  const preview = useMemo(() => computeNpcOfferTradePreview(order, offer), [order, offer])
  const isAccepting = offer.status === 'accepting'
  const mountedRef = useRef(true)

  useEffect(() => () => {
    mountedRef.current = false
  }, [])

  const handleAccept = useCallback(async () => {
    if (submitting !== null) return
    const generation = getSessionGeneration()
    setSubmitting('accept')
    try {
      const updated = await acceptMarketNpcOffer(order.orderId)
      if (!mountedRef.current || generation !== getSessionGeneration()) return
      onOfferUpdated(order.orderId, updated)
      setNotice(getT()('market.npcOffer.acceptStartedNotice'))
    } catch (error) {
      if (!mountedRef.current || generation !== getSessionGeneration()) return
      const reason = resolveNpcOfferErrorReason(error)
      setNotice(getT()('market.npcOffer.failedNotice', { reason }))
      onChanged()
    } finally {
      if (mountedRef.current && generation === getSessionGeneration()) setSubmitting(null)
    }
  }, [onChanged, onOfferUpdated, order.orderId, setNotice, submitting])

  const handleDecline = useCallback(async () => {
    if (submitting !== null) return
    const generation = getSessionGeneration()
    setSubmitting('decline')
    try {
      await declineMarketNpcOffer(order.orderId)
      if (!mountedRef.current || generation !== getSessionGeneration()) return
      onOfferUpdated(order.orderId, null)
      setNotice(getT()('market.npcOffer.declinedNotice'))
      onChanged()
    } catch (error) {
      if (!mountedRef.current || generation !== getSessionGeneration()) return
      const reason = resolveNpcOfferErrorReason(error)
      setNotice(getT()('market.npcOffer.failedNotice', { reason }))
      onChanged()
    } finally {
      if (mountedRef.current && generation === getSessionGeneration()) setSubmitting(null)
    }
  }, [onChanged, onOfferUpdated, order.orderId, setNotice, submitting])

  const msgKey = order.side === 'buy'
    ? (offer.maxQuantity < order.remainingQuantity ? 'market.npcOffer.msgBuyPartial' : 'market.npcOffer.msgBuyFull')
    : (offer.maxQuantity < order.remainingQuantity ? 'market.npcOffer.msgSellPartial' : 'market.npcOffer.msgSellFull')
  const [msgBeforeItem, msgAfterItem = ''] = t(msgKey, {
    item: '\u0000',
    origPrice: formatNumber(order.price),
    quotedPrice: formatNumber(offer.quotedPrice),
    qty: formatNumber(offer.maxQuantity),
  }).split('\u0000')

  return (
    <div className={`market-npc-panel${isAccepting ? ' is-accepting' : ''}`}>
      <div className="market-npc-header">
        <span className="market-npc-identity">
          <span className="market-npc-dot" aria-hidden="true" />
          <span>{t('market.npcOffer.npcName')}</span>
        </span>
        <span className="market-npc-status-pill">
          {isAccepting ? t('market.npcOffer.statusAccepting') : t('market.npcOffer.statusPending')}
        </span>
      </div>

      <p className="market-npc-message">
        {msgBeforeItem}
        <ItemReference enhancementLevel={order.enhancementLevel} itemId={order.itemId} />
        {msgAfterItem}
      </p>

      <div className="market-npc-metrics">
        <span className="market-npc-chip">
          <span className="market-npc-chip-label">{t('market.npcOffer.originalPriceLabel')}</span>
          <ItemIcon itemId="currency.spirit-stone" />
          <UnitNumber value={order.price} />
        </span>
        <span className="market-npc-chip market-npc-chip--highlight">
          <span className="market-npc-chip-label">{t('market.npcOffer.quotedPriceLabel')}</span>
          <ItemIcon itemId="currency.spirit-stone" />
          <UnitNumber value={offer.quotedPrice} />
        </span>
        <span className="market-npc-chip">
          <span className="market-npc-chip-label">{t('market.npcOffer.quantityLabel')}</span>
          <UnitNumber value={preview.fillQuantity} />
        </span>
        {order.side === 'buy' && preview.extraCoinsNeeded > 0 && (
          <span className="market-npc-chip">
            <span className="market-npc-chip-label">{t('market.npcOffer.extraCoinsLabel')}</span>
            <ItemIcon itemId="currency.spirit-stone" />
            <UnitNumber value={preview.extraCoinsNeeded} />
          </span>
        )}
        {order.side === 'sell' && preview.estimatedNetProceeds > 0 && (
          <span className="market-npc-chip">
            <span className="market-npc-chip-label">{t('market.npcOffer.netProceedsLabel')}</span>
            <ItemIcon itemId="currency.spirit-stone" />
            <UnitNumber value={preview.estimatedNetProceeds} />
          </span>
        )}
        {preview.isPartial && (
          <span className="market-npc-chip-note">
            {t('market.npcOffer.remainderHint', { count: formatNumber(preview.remainderQuantity) })}
          </span>
        )}
      </div>

      {isAccepting ? (
        <MarketNpcOfferProgressBar offer={offer} onOfferUpdated={onOfferUpdated} onSettled={onChanged} order={order} />
      ) : (
        <div className="market-npc-actions">
          <button
            className="market-npc-accept-btn"
            disabled={submitting !== null || preview.fillQuantity < 1}
            onClick={() => void handleAccept()}
            type="button"
          >
            {submitting === 'accept' ? t('market.npcOffer.acceptingAction') : t('market.npcOffer.acceptAction')}
          </button>
          <button
            className="market-npc-decline-btn"
            disabled={submitting !== null}
            onClick={() => void handleDecline()}
            type="button"
          >
            {t('market.npcOffer.declineAction')}
          </button>
        </div>
      )}
    </div>
  )
})

/**
 * 坊市个人订单管理与结算收益提取面板 (MarketOwnOrders)
 *
 * 核心功能与交互流程：
 * 1. 活跃挂单列表：展示每笔订单的买卖方向、标的名称、挂单单价、未成交余量、订单状态（挂单中 / 部分成交）与过期时间；
 * 2. 云游散修传音议价：当落后新手的冷清订单价格偏离合理区时亮起红点，点击展开传音卡片，支持一键同意进入 5 秒持续进度交割或婉拒；
 * 3. 撤单交互：点击 × 按钮向服务端发送 market.cancel 撤回指定订单并解冻资产（5 秒交割期间锁定禁止撤单）；
 * 4. 结算提取 (Claim)：点击“提取结算”向服务端发送 market.claim 指令提取成交收入与退还押金。
 */
export const MarketOwnOrders = memo(function MarketOwnOrders({
  orders,
  onChanged,
}: MarketOwnOrdersProps): React.JSX.Element {
  const t = useT()
  const locale = useI18nStore(state => state.locale)
  const mountedTimeout = useMountedTimeout()
  const setNotice = useGameStore(state => state.setNotice)
  const [expandedOffers, setExpandedOffers] = useState<Record<string, boolean>>({})
  const [localOffers, setLocalOffers] = useState<Record<string, MarketNpcOffer | null>>({})

  // 当服务端轮询下发最新议价快照时同步清理过期本地覆盖，避免显示陈旧状态。
  useEffect(() => {
    setLocalOffers(prev => reconcileLocalNpcOffers(prev, orders))
  }, [orders])

  const handleOfferUpdated = useCallback((orderId: string, nextOffer: MarketNpcOffer | null) => {
    setLocalOffers(prev => {
      const merged = { ...prev, [orderId]: nextOffer }
      useMarketStore.getState().setNpcOfferBadgeCount(
        countActiveNpcOffers(resolveEffectiveNpcOffers(orders, merged)),
      )
      return merged
    })
    if (nextOffer) {
      setExpandedOffers(prev => (prev[orderId] ? prev : { ...prev, [orderId]: true }))
    }
  }, [orders])

  const toggleOfferExpanded = useCallback((orderId: string) => {
    setExpandedOffers(prev => ({ ...prev, [orderId]: !prev[orderId] }))
  }, [])

  const cancelOrder = useCallback((orderId: string) => {
    if (!gameClient.sendCommand('market.cancel', { orderId })) return
    setNotice(getT()('market.notice.cancelSubmitted'))
    // 延迟 120ms 再拉取：给服务端一个结算窗口消化撤单指令，避免立刻刷新读到旧快照。
    mountedTimeout(onChanged, 120)
  }, [mountedTimeout, onChanged, setNotice])

  const shareOrder = useCallback((order: MarketOrder) => {
    const markup = buildOrderChatMarkup({
      orderId: order.orderId,
      side: order.side,
      itemId: order.itemId,
      enhancementLevel: order.enhancementLevel,
      price: order.price,
      quantity: order.remainingQuantity,
    })
    shareToChat(markup)
  }, [])

  return (
    <div className="market-own-panel">
      <div className="market-own-toolbar">
        <span className="market-toolbar-label">{t('market.activeOrdersTotal', { count: formatNumber(orders.length) })}</span>
        <button className="market-claim" onClick={() => gameClient.sendCommand('market.claim', {})} type="button">{t('market.claimSettlement')}</button>
      </div>
      <section className="market-own-orders">
        {orders.length === 0
          ? <div className="market-own-empty">{t('market.noActiveOrders')}</div>
          : orders.map(order => {
              const isPartial = order.status === 'partially-filled'
              const effectiveOffer = order.orderId in localOffers ? localOffers[order.orderId] : (order.npcOffer ?? null)
              const isOfferAccepting = effectiveOffer?.status === 'accepting'
              const isOfferExpanded = Boolean(effectiveOffer && (isOfferAccepting || expandedOffers[order.orderId]))
              const progressDetail = isPartial
                ? t('market.status.partiallyFilledDetail', {
                    filled: formatNumber(order.filledQuantity),
                    total: formatNumber(order.originalQuantity),
                    remaining: formatNumber(order.remainingQuantity),
                  })
                : t('market.status.openDetail', { total: formatNumber(order.originalQuantity) })
              return (
                <div className={`market-own-order-wrap${effectiveOffer ? ' has-npc-offer' : ''}`} key={order.orderId}>
                  <div className="market-own-order">
                    <span className={`market-own-side market-own-side--${order.side}`}>{order.side === 'buy' ? t('market.side.buy') : t('market.side.sell')}</span>
                    <strong><ItemReference enhancementLevel={order.enhancementLevel} itemId={order.itemId} /></strong>
                    <span className="market-own-price-qty">
                      <span className="market-own-price-main"><UnitNumber value={order.price} /> × <UnitNumber value={order.remainingQuantity} /></span>
                      {isPartial && (
                        <span className="market-own-mobile-fill" title={progressDetail}>
                          {t('market.status.partiallyFilledPrefix')}{' '}
                          <UnitNumber disableTooltip value={order.filledQuantity} />/<UnitNumber disableTooltip value={order.originalQuantity} />
                        </span>
                      )}
                    </span>
                    <span
                      className={isPartial ? 'market-own-status--partial' : undefined}
                      title={progressDetail}
                    >
                      {isPartial ? (
                        <>
                          <span className="market-own-fill-label">{t('market.status.partiallyFilledPrefix')}</span>{' '}
                          <UnitNumber disableTooltip value={order.filledQuantity} /> / <UnitNumber disableTooltip value={order.originalQuantity} />
                        </>
                      ) : (
                        t('market.status.open')
                      )}
                    </span>
                    <time dateTime={order.expiresAt ?? order.createdAt} title={t('market.createdAt', { time: new Date(order.createdAt).toLocaleString(locale) })}>
                      {order.expiresAt ? t('market.expiresOn', { date: new Date(order.expiresAt).toLocaleDateString(locale) }) : t('market.noExpiry')}
                    </time>
                    <span className="market-own-actions">
                      {effectiveOffer && (
                        <button
                          aria-expanded={isOfferExpanded}
                          className={`market-npc-trigger${isOfferAccepting ? ' is-accepting' : ''}`}
                          onClick={() => toggleOfferExpanded(order.orderId)}
                          title={t('market.npcOffer.redDotTooltip')}
                          type="button"
                        >
                          <span className="market-npc-dot" aria-hidden="true" />
                          <span>{isOfferAccepting ? t('market.npcOffer.settlingBadgeLabel') : t('market.npcOffer.badgeLabel')}</span>
                        </button>
                      )}
                      <button
                        aria-label={t('market.shareOrder')}
                        className="market-share-btn"
                        onClick={() => shareOrder(order)}
                        title={t('market.shareOrder')}
                        type="button"
                      >
                        <Icon name="chat" size={12} />
                      </button>
                      <button
                        aria-label={t('market.cancelOrder')}
                        className="market-cancel-btn"
                        disabled={isOfferAccepting}
                        onClick={() => cancelOrder(order.orderId)}
                        title={isOfferAccepting ? t('market.npcOffer.cancelBlockedTitle') : t('market.cancelOrder')}
                        type="button"
                      >
                        ×
                      </button>
                    </span>
                  </div>
                  {effectiveOffer && isOfferExpanded && (
                    <MarketNpcOfferCard
                      offer={effectiveOffer}
                      onChanged={onChanged}
                      onOfferUpdated={handleOfferUpdated}
                      order={order}
                    />
                  )}
                </div>
              )
            })}
      </section>
      <footer className="market-footer">
        <span>{t('market.sellerTaxNote')}</span>
        <span>{t('market.singleOrderRule')}</span>
      </footer>
    </div>
  )
})
