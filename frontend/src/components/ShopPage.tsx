import '../styles/shop.css'
import { memo, useCallback, useEffect, useMemo, useRef, useState, useId } from 'react'
import { formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolveCatalogItemMetadata } from '../game/ids'
import type { ItemDefinition, ShopOffer, ShopState } from '../game/types'
import { useT } from '../i18n'
import { fetchShopState, resolveApiErrorMessage } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import { FloatingMenuItem } from './FloatingPopover'
import { ItemActionMenuPopover } from './ItemActionMenu'
import { ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Modal } from './Modal'
import { QuantitySelector } from './QuantitySelector'

/** 绑定功德与流通功德资产 ID */
const BOUND_MERIT_ITEM_ID = 'item.gongde-bound'
const NORMAL_MERIT_ITEM_ID = 'item.gongde'

/** 单次购买件数硬上限：与服务端 ShopPurchaseRules.MaxQuantityPerPurchase 对齐 */
const MAX_PURCHASE_QUANTITY = 999
/** 购买成功后等待钱包增量回流的兜底重拉间隔（毫秒）：余额未变化时仍能在该窗口后对账限购进度 */
const PURCHASE_FALLBACK_REFRESH_MS = 2_500

interface ShopItemSlotProps {
  /** 商品定义与当日限购进度 */
  offer: ShopOffer
  /** 服务端物品定义（用于悬浮详情与品类丝带） */
  definition: ItemDefinition | undefined
  /** 点击条目呼出购买弹窗 */
  onSelect: (offer: ShopOffer) => void
}

/**
 * 紧凑商品格子条目：
 * 上部为物品 Item 格子（支持 Hover 触发标准物品效果详情卡片与限购角标），
 * 底部为等宽金色功德价格。
 */
const ShopItemSlot = memo(function ShopItemSlot({
  offer,
  definition,
  onSelect,
}: ShopItemSlotProps): React.JSX.Element {
  const t = useT()
  const metadata = resolveCatalogItemMetadata(offer.itemId, {
    itemDefinition: definition,
    t,
  })
  const name = metadata.label
  const dailyLimited = offer.dailyLimit !== null
  const weeklyLimited = !dailyLimited && offer.weeklyLimit !== null && offer.weeklyLimit !== undefined
  const limited = dailyLimited || weeklyLimited
  const limit = dailyLimited ? offer.dailyLimit ?? 0 : offer.weeklyLimit ?? 0
  const purchased = dailyLimited ? offer.purchasedToday : offer.purchasedThisWeek ?? 0
  const remaining = limited ? Math.max(0, limit - purchased) : Number.POSITIVE_INFINITY
  const soldOut = limited && remaining <= 0

  return (
    <ItemActionMenuPopover
      definition={definition}
      displayContents
      itemId={offer.itemId}
      leadingItems={
        <FloatingMenuItem
          disabled={soldOut}
          hint={soldOut ? t('shop.soldOut') : `${formatNumber(offer.unitPrice)} ${t('shop.meritUnit')}`}
          label={t('common.itemMenu.buy')}
          onClick={() => onSelect(offer)}
          tone="jade"
        />
      }
    >
      <div
        aria-label={`${name} ${formatNumber(offer.unitPrice)} ${t('shop.meritUnit')}`}
        className={`shop-item-slot${soldOut ? ' is-sold-out' : ''}`}
        role="button"
        tabIndex={0}
      >
        <div className="shop-slot-visual">
          <ItemTooltipTarget
            className="shop-item-target"
            definition={definition}
            disableActionMenu
            itemId={offer.itemId}
            metadata={metadata}
          >
            <div className="shop-item-tile-wrap">
              <ItemTile
                category={metadata.category}
                className="inventory-cell"
                itemId={offer.itemId}
                level={metadata.level}
                name={name}
                rarity={metadata.rarity}
              />
              {limited && (
                <span className={`shop-slot-badge${soldOut ? ' is-sold-out' : ''}`}>
                  {soldOut ? t(weeklyLimited ? 'shop.weeklySoldOut' : 'shop.soldOut') : t(weeklyLimited ? 'shop.weeklyLimitTag' : 'shop.dailyLimitTag', { limit })}
                </span>
              )}
            </div>
          </ItemTooltipTarget>
        </div>

        <div className="shop-slot-price">
          <span className="shop-price-glyph" aria-hidden="true">功</span>
          <span className="shop-price-val">{formatNumber(offer.unitPrice)}</span>
        </div>
      </div>
    </ItemActionMenuPopover>
  )
})

interface ShopBuyModalProps {
  /** 弹窗是否开启 */
  open: boolean
  /** 当前选中的商品 */
  offer: ShopOffer | null
  /** 服务端物品定义 */
  definition: ItemDefinition | undefined
  /** 当前已拥有件数 */
  ownedAmount: number
  /** 玩家功德总余额 */
  totalMerit: number
  /** 绑定功德余额 */
  boundMerit: number
  /** 流通功德余额 */
  normalMerit: number
  /** 是否正在发送购买请求 */
  pending: boolean
  /** 关闭弹窗 */
  onClose: () => void
  /** 确认购买 */
  onConfirm: (offer: ShopOffer, quantity: number) => void
}

/**
 * 独立二次确认购买弹窗 (ShopBuyModal)
 *
 * 点击物品格子后弹出：展示物品完整信息与悬浮详情、限购进度、单价、数量选择器、
 * 功德余额对比与确认购买操作。
 */
const ShopBuyModal = memo(function ShopBuyModal({
  open,
  offer,
  definition,
  ownedAmount,
  totalMerit,
  boundMerit,
  normalMerit,
  pending,
  onClose,
  onConfirm,
}: ShopBuyModalProps): React.JSX.Element | null {
  const t = useT()
  const titleId = useId()
  const [quantity, setQuantity] = useState(1)

  // 当弹窗打开或切换商品时，重置购买数量为 1
  useEffect(() => {
    if (open && offer) {
      setQuantity(1)
    }
  }, [open, offer?.offerId])

  if (!open || !offer) return null

  const metadata = resolveCatalogItemMetadata(offer.itemId, {
    itemDefinition: definition,
    t,
  })
  const name = metadata.label
  const dailyLimited = offer.dailyLimit !== null
  const weeklyLimited = !dailyLimited && offer.weeklyLimit !== null && offer.weeklyLimit !== undefined
  const limited = dailyLimited || weeklyLimited
  const limit = dailyLimited ? offer.dailyLimit ?? 0 : offer.weeklyLimit ?? 0
  const purchased = dailyLimited ? offer.purchasedToday : offer.purchasedThisWeek ?? 0
  const remaining = limited ? Math.max(0, limit - purchased) : Number.POSITIVE_INFINITY
  const soldOut = limited && remaining <= 0

  const maxQuota = limited ? remaining : MAX_PURCHASE_QUANTITY
  const maxAffordable = Math.floor(totalMerit / Math.max(1, offer.unitPrice))
  const buyableQuantity = Math.max(1, Math.min(maxQuota, maxAffordable))
  const effectiveQuantity = Math.max(1, Math.min(quantity, buyableQuantity))
  const totalPrice = offer.unitPrice * effectiveQuantity
  const insufficient = totalPrice > totalMerit
  const disabled = pending || soldOut || insufficient || maxAffordable < 1

  return (
    <Modal dismissible={!pending} labelledBy={titleId} onClose={onClose} open={open} size="small">
      <div className="shop-buy-modal">
        <header className="shop-modal-header">
          <h2 id={titleId} className="shop-modal-title">{t('shop.confirmModalTitle')}</h2>
        </header>

        <div className="shop-modal-item-showcase">
          <ItemTooltipTarget
            className="shop-item-target"
            definition={definition}
            itemId={offer.itemId}
            metadata={metadata}
          >
            <div className="shop-item-tile-wrap">
              <ItemTile
                category={metadata.category}
                className="inventory-cell"
                itemId={offer.itemId}
                level={metadata.level}
                name={name}
                rarity={metadata.rarity}
              />
            </div>
          </ItemTooltipTarget>

          <span className="shop-modal-item-name">{name}</span>
          <div className="shop-modal-item-sub">
            <span>{t('shop.owned', { amount: formatNumber(ownedAmount) })}</span>
            {limited && (
              <span className={`shop-modal-limit-note${soldOut ? ' is-exhausted' : ''}`}>
                {soldOut
                  ? t(weeklyLimited ? 'shop.weeklySoldOut' : 'shop.soldOut')
                  : t(weeklyLimited ? 'shop.weeklyProgress' : 'shop.dailyProgress', { purchased, limit })}
              </span>
            )}
          </div>
        </div>

        <div className="shop-modal-details">
          <div className="shop-modal-row">
            <span className="shop-modal-row-label">{t('shop.unitPrice')}</span>
            <span className="shop-modal-row-val">{formatNumber(offer.unitPrice)} {t('shop.meritUnit')}</span>
          </div>

          {maxQuota <= 1 ? null : (
            <div className="shop-modal-row">
              <span className="shop-modal-row-label">{t('shop.quantity')}</span>
              <QuantitySelector
                ariaLabel={t('shop.quantityAria')}
                compact
                disabled={pending || soldOut}
                max={buyableQuantity}
                maxShortcut
                onChange={setQuantity}
                presets={(limited ? [1, 2, 3] : [1, 5, 10]).filter(p => p <= buyableQuantity)}
                value={effectiveQuantity}
              />
            </div>
          )}

          <div className="shop-modal-row is-total">
            <span className="shop-modal-row-label">{t('shop.payable')}</span>
            <span className={`shop-modal-row-val${insufficient ? ' is-insufficient' : ''}`}>
              {formatNumber(totalPrice)} {t('shop.meritUnit')}
            </span>
          </div>

          <div className="shop-modal-row">
            <span className="shop-modal-row-label">{t('shop.meritBalance')}</span>
            <span
              className={`shop-modal-row-val${insufficient ? ' is-insufficient' : ''}`}
              title={t('shop.meritDetails', { bound: formatNumber(boundMerit), normal: formatNumber(normalMerit) })}
            >
              {formatNumber(totalMerit)} {t('shop.meritUnit')}
            </span>
          </div>
        </div>

        <div className="shop-modal-actions">
          <button disabled={pending} onClick={onClose} type="button">
            {t('common.cancel')}
          </button>
          <button
            className="shop-modal-confirm-btn"
            disabled={disabled}
            onClick={() => onConfirm(offer, effectiveQuantity)}
            type="button"
          >
            {pending ? t('shop.buying') : soldOut ? t('shop.soldOut') : insufficient ? t('shop.insufficient') : t('shop.confirmBuy')}
          </button>
        </div>
      </div>
    </Modal>
  )
})

/**
 * 系统商店页：官价直售货架与每日限购进度。
 *
 * 价格、限购额度与发货全部由服务端裁决：本页只拉取货架状态、展示可购量与提交 `shop.buy`，
 * 购买成功后以服务端返回的当日已购件数为准重拉，不在本地自增限购计数。
 */
export const ShopPage = memo(function ShopPage(): React.JSX.Element {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const catalogItems = useGameStore(state => state.items)
  const [state, setState] = useState<ShopState | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [activeOffer, setActiveOffer] = useState<ShopOffer | null>(null)
  const [pendingOfferId, setPendingOfferId] = useState<string | null>(null)
  const pendingRef = useRef<string | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const fallbackTimerRef = useRef<number | null>(null)
  const loadSeqRef = useRef(0)
  const lastPlayerIdRef = useRef(playerId)

  const clearFallbackTimer = useCallback(() => {
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current)
      fallbackTimerRef.current = null
    }
  }, [])

  const boundMerit = useGameStore(state =>
    state.inventory.find(item => item.itemId === BOUND_MERIT_ITEM_ID && !item.variant)?.amount ?? 0,
  )
  const normalMerit = useGameStore(state =>
    state.inventory.find(item => item.itemId === NORMAL_MERIT_ITEM_ID && !item.variant)?.amount ?? 0,
  )
  const totalMerit = boundMerit + normalMerit
  const selectedOfferItemId = activeOffer?.itemId ?? null
  const selectedOfferOwnedAmount = useGameStore(state =>
    selectedOfferItemId
      ? state.inventory.reduce((sum, item) => (item.itemId === selectedOfferItemId && !item.variant ? sum + item.amount : sum), 0)
      : 0,
  )

  const definitions = useMemo(() => {
    const map = new Map<string, ItemDefinition>()
    for (const definition of catalogItems) map.set(definition.itemId, definition)
    return map
  }, [catalogItems])

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current
    controllerRef.current?.abort()
    if (!playerId) {
      controllerRef.current = null
      setLoading(false)
      return
    }
    const sessionGen = getSessionGeneration()
    const controller = new AbortController()
    controllerRef.current = controller
    setLoading(true)
    try {
      const next = await fetchShopState(playerId, controller.signal)
      if (controller.signal.aborted || seq !== loadSeqRef.current || getSessionGeneration() !== sessionGen) return
      setState(next)
      setError(null)
    } catch (loadError) {
      if (controller.signal.aborted || seq !== loadSeqRef.current || getSessionGeneration() !== sessionGen) return
      setError(resolveApiErrorMessage(loadError, undefined, 'shop.loadFailed'))
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [playerId])

  useEffect(() => {
    if (lastPlayerIdRef.current !== playerId) {
      lastPlayerIdRef.current = playerId
      clearFallbackTimer()
      pendingRef.current = null
      setState(null)
      setActiveOffer(null)
      setPendingOfferId(null)
      setError(null)
    }
    void load()
    return () => {
      controllerRef.current?.abort()
      clearFallbackTimer()
    }
  }, [clearFallbackTimer, load, playerId])

  // 购买已发出后，功德余额变动落地即视为服务端已提交，立即重拉限购进度并关闭弹窗；
  // 失败（余额不足等）不会改变余额，由兜底定时器清理等待态并再对账一次。
  useEffect(() => {
    const settledOfferId = pendingRef.current
    if (settledOfferId === null) return
    clearFallbackTimer()
    pendingRef.current = null
    setPendingOfferId(null)
    setActiveOffer(prev => (prev?.offerId === settledOfferId ? null : prev))
    void load()
  }, [clearFallbackTimer, totalMerit, load])

  const handleBuy = useCallback((offer: ShopOffer, quantity: number) => {
    if (pendingRef.current !== null) return
    const targetOfferId = offer.offerId
    let settledSync = false
    const sent = gameClient.sendCommand(
      'shop.buy',
      { offerId: targetOfferId, quantity },
      0,
      (ok) => {
        settledSync = true
        clearFallbackTimer()
        if (pendingRef.current === targetOfferId) {
          pendingRef.current = null
          setPendingOfferId(null)
        }
        if (ok) {
          setActiveOffer(prev => (prev?.offerId === targetOfferId ? null : prev))
          void load()
        }
      },
    )
    if (!sent) {
      clearFallbackTimer()
      if (pendingRef.current === targetOfferId) {
        pendingRef.current = null
        setPendingOfferId(null)
      }
      return
    }
    if (settledSync) return
    pendingRef.current = targetOfferId
    setPendingOfferId(targetOfferId)
    clearFallbackTimer()
    fallbackTimerRef.current = window.setTimeout(() => {
      fallbackTimerRef.current = null
      if (pendingRef.current !== targetOfferId) return
      pendingRef.current = null
      setPendingOfferId(null)
      void load()
    }, PURCHASE_FALLBACK_REFRESH_MS)
  }, [clearFallbackTimer, load])

  const offers = state?.offers ?? []

  // 同步更新 activeOffer 引用以反映最新的已购数量
  const currentSelectedOffer = useMemo(() => {
    if (!activeOffer) return null
    return offers.find(o => o.offerId === activeOffer.offerId) ?? activeOffer
  }, [activeOffer, offers])

  return (
    <section className="panel shop-page">
      <header className="panel-header shop-header">
        <h2>{t('shop.title')}</h2>
        <span className="shop-subtitle">
          {t('shop.subtitle')}
          {state?.monthlyCardActive ? ` · ${t('shop.monthlyCardBonusActive')}` : ''}
        </span>
        <div className="shop-header-actions">
          {error ? (
            <span className="shop-header-status is-error" role="alert" title={error}>{error}</span>
          ) : loading ? (
            <span className="shop-header-status is-loading" role="status">{t('shop.syncing')}</span>
          ) : null}
          <span
            aria-label={t('shop.walletAria')}
            className="shop-wallet"
            title={t('shop.meritDetails', { bound: formatNumber(boundMerit), normal: formatNumber(normalMerit) })}
          >
            <span className="shop-wallet-glyph" aria-hidden="true">功</span>
            <span className="shop-wallet-value">{formatNumber(totalMerit)}</span>
            <span className="shop-wallet-unit">{t('shop.meritUnit')}</span>
          </span>
          <button
            aria-label={t('shop.refresh')}
            className="shop-refresh"
            disabled={loading}
            onClick={() => void load()}
            title={t('shop.refresh')}
            type="button"
          >↻</button>
        </div>
      </header>

      <div className="shop-board">
        {offers.length === 0 ? (
          <p className="shop-empty">{loading ? t('shop.syncing') : t('shop.empty')}</p>
        ) : (
          <div className="shop-shelf-grid">
            {offers.map(offer => (
              <ShopItemSlot
                definition={definitions.get(offer.itemId)}
                key={offer.offerId}
                offer={offer}
                onSelect={setActiveOffer}
              />
            ))}
          </div>
        )}
      </div>

      <ShopBuyModal
        boundMerit={boundMerit}
        definition={currentSelectedOffer ? definitions.get(currentSelectedOffer.itemId) : undefined}
        normalMerit={normalMerit}
        offer={currentSelectedOffer}
        onClose={() => setActiveOffer(null)}
        onConfirm={handleBuy}
        open={currentSelectedOffer !== null}
        ownedAmount={currentSelectedOffer ? selectedOfferOwnedAmount : 0}
        pending={currentSelectedOffer !== null && pendingOfferId === currentSelectedOffer.offerId}
        totalMerit={totalMerit}
      />
    </section>
  )
})
