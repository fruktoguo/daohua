import '../styles/shop.css'
import { memo, useCallback, useEffect, useMemo, useRef, useState, useId } from 'react'
import { formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolveCatalogItemMetadata } from '../game/ids'
import type { ItemDefinition, ShopOffer, ShopState } from '../game/types'
import { useT } from '../i18n'
import { fetchShopState, resolveApiErrorMessage } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { createRequestId } from '../network/protocol'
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

type PurchaseResult = { ok: boolean; code?: string } | null
// 重开弹窗或返回商店时共享在途结果。未确认的请求号另存于本标签页，刷新后仍可幂等重试。
const purchases = new Map<string, { requestId: string; inFlight?: Promise<PurchaseResult> }>()

function purchaseOffer(playerId: string, offerId: string, quantity: number): Promise<PurchaseResult> {
  const key = `daohua:shop-buy:${playerId}:${offerId}:${quantity}`
  const previous = purchases.get(key)
  if (previous?.inFlight) return previous.inFlight

  let retryId = previous?.requestId
  if (!retryId) {
    try {
      const saved = window.sessionStorage.getItem(key)
      if (saved && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(saved)) retryId = saved
    } catch { /* 禁用浏览器存储时仍由本页记录未决请求。 */ }
  }
  const requestId = retryId ?? createRequestId()
  const inFlight = new Promise<PurchaseResult>(resolve => {
    const sent = gameClient.sendCommand('shop.buy', { offerId, quantity }, 0, (ok, code) => resolve({ ok, code }), requestId)
    if (!sent) {
      resolve(null)
      return
    }
    try { window.sessionStorage.setItem(key, requestId) } catch { /* 本页仍可重试。 */ }
  }).then(result => {
    // 超时、断线和处理异常都不能证明事务未提交；重试未发出也不能丢失原请求号。
    const uncertain = result === null
      ? !!retryId
      : !result.ok && (!result.code || result.code === 'MESSAGE_FAILED' || result.code === 'SESSION_CLOSED'
        || (retryId && (result.code === 'HANDSHAKE_REQUIRED' || result.code === 'INVALID_SEQUENCE')))
    if (uncertain) {
      purchases.set(key, { requestId })
    } else {
      purchases.delete(key)
      try { window.sessionStorage.removeItem(key) } catch { /* 浏览器存储不可用。 */ }
    }
    return result
  })
  purchases.set(key, { requestId, inFlight })
  return inFlight
}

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
  // 余额或配额变化只能阻止提交，不能把原本的重试自动改成另一笔购买。
  const totalPrice = offer.unitPrice * quantity
  const insufficient = totalPrice > totalMerit
  const disabled = pending || insufficient || soldOut || quantity < 1 || quantity > maxQuota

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

          {maxQuota <= 1 && quantity === 1 ? null : (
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
                preserveInput
                value={quantity}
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
            onClick={() => onConfirm(offer, quantity)}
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
  const pendingRef = useRef<Promise<PurchaseResult> | null>(null)
  const controllerRef = useRef<AbortController | null>(null)
  const loadSeqRef = useRef(0)
  const lastPlayerIdRef = useRef(playerId)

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
      setState(null)
      setActiveOffer(null)
      setPendingOfferId(null)
      setError(null)
    }
    void load()
    return () => {
      pendingRef.current = null
      controllerRef.current?.abort()
    }
  }, [load, playerId])

  const handleBuy = useCallback(async (offer: ShopOffer, quantity: number) => {
    if (!playerId || pendingRef.current) return
    const generation = getSessionGeneration()
    const request = purchaseOffer(playerId, offer.offerId, quantity)
    pendingRef.current = request
    setPendingOfferId(offer.offerId)

    // 仅当前发送尝试的回调能解除等待；钱包推送和货架刷新都不是这笔购买的回执。
    const result = await request
    if (pendingRef.current !== request) return
    pendingRef.current = null
    setPendingOfferId(null)
    if (!result || generation !== getSessionGeneration()) return
    if (result.ok) setActiveOffer(prev => prev?.offerId === offer.offerId ? null : prev)
    void load()
  }, [load, playerId])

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
