import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { formatNumber } from '../../game/format'
import { resolveAssetLabel } from '../../game/ids'
import { buildOrderChatMarkup } from '../../game/chatMarkup'
import { shareToChat } from '../../game/chatShare'
import { computeNpcOfferSettleProgress, computeNpcOfferTradePreview } from '../../game/marketNpcOffer'
import { ItemIcon } from '../ItemDisplay'
import { Icon } from '../Icon'
import { UnitNumber } from '../UnitNumber'
import { getT, useI18nStore, useT } from '../../i18n'
import { useGameStore } from '../../game/gameStore'
import type { MarketNpcOffer, MarketOrder } from '../../game/types'
import { acceptMarketNpcOffer, declineMarketNpcOffer, settleMarketNpcOffer } from '../../network/apiClient'
import { gameClient } from '../../network/gameClient'
import { useMountedTimeout } from '../../hooks/useMountedTimeout'

/** 个人订单管理面板 Props */
interface MarketOwnOrdersProps {
  /** 个人当前活跃挂单列表 */
  orders: readonly MarketOrder[]
  /** 订单状态变动刷新回调 */
  onChanged: () => void
}

/** 5 秒持续进度交割条组件：以 50ms 节拍平滑填充并在到点时幂等触发结算 */
const MarketNpcOfferProgressBar = memo(function MarketNpcOfferProgressBar({
  offer,
  onSettled,
}: {
  offer: MarketNpcOffer
  onSettled: () => void
}): React.JSX.Element {
  const t = useT()
  const setNotice = useGameStore(state => state.setNotice)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const settleDispatchedRef = useRef(false)
  const settledRef = useRef(false)

  useEffect(() => {
    settleDispatchedRef.current = false
    settledRef.current = false
  }, [offer.orderId, offer.settleAt])

  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(Date.now())
    }, 50)
    return () => window.clearInterval(id)
  }, [])

  const progress = computeNpcOfferSettleProgress(offer, nowMs)

  useEffect(() => {
    if (!progress.readyToSettle || settleDispatchedRef.current || settledRef.current) return
    settleDispatchedRef.current = true
    let disposed = false
    void settleMarketNpcOffer(offer.orderId)
      .then(result => {
        if (disposed) return
        if (result.settled) {
          settledRef.current = true
          if (result.message) setNotice(result.message)
          onSettled()
        } else {
          // 服务端尚未到达绝对时刻（极微小时钟偏移），短暂重试一次。
          window.setTimeout(() => {
            if (!disposed) settleDispatchedRef.current = false
          }, 250)
        }
      })
      .catch(() => {
        if (!disposed) {
          // 后台 1s 循环也会自动结算，交回刷新同步最新状态。
          onSettled()
        }
      })
    return () => { disposed = true }
  }, [offer.orderId, onSettled, progress.readyToSettle, setNotice])

  const percent = Math.round(progress.ratio * 100)
  return (
    <div className="market-npc-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
      <div className="market-npc-progress-head">
        <span>{t('market.npcOffer.settlingLabel', { npc: offer.npcName })}</span>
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

  const handleAccept = useCallback(async () => {
    if (submitting !== null) return
    setSubmitting('accept')
    try {
      const updated = await acceptMarketNpcOffer(order.orderId)
      onOfferUpdated(order.orderId, updated)
      setNotice(getT()('market.npcOffer.acceptStartedNotice'))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      setNotice(getT()('market.npcOffer.failedNotice', { reason }))
      onChanged()
    } finally {
      setSubmitting(null)
    }
  }, [onChanged, onOfferUpdated, order.orderId, setNotice, submitting])

  const handleDecline = useCallback(async () => {
    if (submitting !== null) return
    setSubmitting('decline')
    try {
      await declineMarketNpcOffer(order.orderId)
      onOfferUpdated(order.orderId, null)
      setNotice(getT()('market.npcOffer.declinedNotice'))
      onChanged()
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      setNotice(getT()('market.npcOffer.failedNotice', { reason }))
      onChanged()
    } finally {
      setSubmitting(null)
    }
  }, [onChanged, onOfferUpdated, order.orderId, setNotice, submitting])

  return (
    <div className={`market-npc-panel${isAccepting ? ' is-accepting' : ''}`}>
      <div className="market-npc-header">
        <span className="market-npc-identity">
          <span className="market-npc-dot" aria-hidden="true" />
          <span>{offer.npcName}</span>
        </span>
        <span className="market-npc-status-pill">
          {isAccepting ? t('market.npcOffer.statusAccepting') : t('market.npcOffer.statusPending')}
        </span>
      </div>

      <p className="market-npc-message">{offer.message}</p>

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
        <MarketNpcOfferProgressBar offer={offer} onSettled={onChanged} />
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
  const catalog = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)
  const setNotice = useGameStore(state => state.setNotice)
  const [expandedOffers, setExpandedOffers] = useState<Record<string, boolean>>({})
  const [localOffers, setLocalOffers] = useState<Record<string, MarketNpcOffer | null>>({})

  // 当服务端轮询下发最新议价快照时同步清理过期本地覆盖，避免显示陈旧状态。
  useEffect(() => {
    setLocalOffers(prev => {
      if (Object.keys(prev).length === 0) return prev
      const next: Record<string, MarketNpcOffer | null> = {}
      for (const order of orders) {
        if (!(order.orderId in prev)) continue
        const local = prev[order.orderId]
        const remote = order.npcOffer ?? null
        if (local && local.status === 'accepting' && (!remote || remote.status === 'pending')) {
          next[order.orderId] = local
        }
      }
      return next
    })
  }, [orders])

  const handleOfferUpdated = useCallback((orderId: string, nextOffer: MarketNpcOffer | null) => {
    setLocalOffers(prev => ({ ...prev, [orderId]: nextOffer }))
    if (nextOffer) {
      setExpandedOffers(prev => ({ ...prev, [orderId]: true }))
    }
  }, [])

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
              // 强化变体订单展示 "名称 +N"；装备名走装备目录（物品目录查不到 equipment.*）。
              const baseName = resolveAssetLabel(order.itemId, catalog, equipmentCatalog)
              const displayName = order.enhancementLevel > 0 ? `${baseName} +${order.enhancementLevel}` : baseName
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
                    <strong><ItemIcon itemId={order.itemId} />{displayName}</strong>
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
