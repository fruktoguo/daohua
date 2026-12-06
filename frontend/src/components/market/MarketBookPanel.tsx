import { memo, useCallback, useMemo } from 'react'
import { formatNumber } from '../../game/format'
import { UnitNumber } from '../UnitNumber'
import { useT } from '../../i18n'
import type { MarketBook, MarketLevel, MarketOrder } from '../../game/types'

/** 盘口深度默认占位行数（确保盘口高度规整不跳动） */
const BOOK_PLACEHOLDER_ROWS = 8
const DEFAULT_SIDES: ReadonlyArray<'bid' | 'ask'> = ['bid', 'ask']
const EMPTY_LEVELS: readonly MarketLevel[] = []
const EMPTY_ORDER_MAP: ReadonlyMap<number, MarketOrder> = new Map()

/**
 * 盘口单向深度档位列表渲染组件 (MarketRows)
 *
 * 三列布局：单价、挂单总量、快捷交易按钮；快捷按钮只挂在最优档（买一/卖一）行上，
 * 买盘最优档对应「按买一价卖出」，卖盘最优档对应「按卖一价买入」。
 */
const MarketRows = memo(function MarketRows({ levels, side, onQuickTrade, ownOrdersByPrice, onCancelOrder }: {
  levels: readonly MarketLevel[]
  side: 'ask' | 'bid'
  onQuickTrade?: (price: number) => void
  ownOrdersByPrice?: ReadonlyMap<number, MarketOrder>
  onCancelOrder?: (orderId: string) => void
}): React.JSX.Element {
  const t = useT()
  const placeholders = Math.max(0, BOOK_PLACEHOLDER_ROWS - levels.length)
  return (
    <div className="market-levels" role="table" aria-label={side === 'ask' ? t('market.book.askRowsAria') : t('market.book.bidRowsAria')}>
      <div className="market-level market-level--header" role="row">
        <span role="columnheader">{t('market.book.priceColumn')}</span>
        <span role="columnheader">{t('market.quantity')}</span>
        <span role="columnheader">{t('market.book.actionColumn')}</span>
      </div>
      {levels.map((level, index) => {
        const ownOrder = ownOrdersByPrice?.get(level.price)
        const isOfferAccepting = ownOrder?.npcOffer?.status === 'accepting'
        return (
          <div className={`market-level market-level--${side}${ownOrder ? ' market-level--own' : ''}`} key={level.price} role="row">
            <strong role="cell"><UnitNumber tooltipLabel={t('market.unitPrice')} value={level.price} tone={side === 'bid' ? 'jade' : 'crimson'} /></strong>
            <span role="cell"><UnitNumber value={level.quantity} /></span>
            <span role="cell" className="market-level-action">
              {ownOrder ? (
                <button
                  aria-label={t('market.book.cancelOwnOrderAria', { price: formatNumber(level.price) })}
                  className="market-level-trade-btn market-level-cancel-btn"
                  disabled={isOfferAccepting}
                  onClick={() => onCancelOrder?.(ownOrder.orderId)}
                  title={isOfferAccepting ? t('market.npcOffer.cancelBlockedTitle') : t('market.cancelOrder')}
                  type="button"
                >
                  {t('common.cancel')}
                </button>
              ) : index === 0 && onQuickTrade ? (
                <button
                  aria-label={side === 'bid'
                    ? t('market.book.quickSellAria', { price: formatNumber(level.price) })
                    : t('market.book.quickBuyAria', { price: formatNumber(level.price) })}
                  className={`market-level-trade-btn market-level-trade-btn--${side}`}
                  onClick={() => onQuickTrade(level.price)}
                  type="button"
                >
                  {side === 'bid' ? t('market.book.quickSell') : t('market.book.quickBuy')}
                </button>
              ) : null}
            </span>
          </div>
        )
      })}
      {levels.length === 0
        ? <div className="market-empty">{t('market.book.noOrders')}</div>
        : Array.from({ length: placeholders }, (_, index) => (
            <div className="market-level market-level--placeholder" key={`placeholder-${index}`} role="row" aria-hidden="true" />
          ))}
    </div>
  )
})

/** 盘口深度面板 Props */
interface MarketBookPanelProps {
  /** 当前标的订单簿数据（含 bids 买盘与 asks 卖盘） */
  book: MarketBook | null
  /** 显示的方向侧（默认同时显示买盘与卖盘） */
  sides?: readonly ('ask' | 'bid')[]
  /**
   * 最优档快捷交易回调：买盘买一触发 ('sell', 买一价)，卖盘卖一触发 ('buy', 卖一价)；
   * 传入后买一/卖一行尾渲染对应快捷交易按钮。
   */
  onQuickTrade?: (side: 'buy' | 'sell', price: number) => void
  /** 玩家当前在坊市的全部活动挂单（用于识别在当前标的盘口所处价格档位的自身订单） */
  orders?: readonly MarketOrder[]
  /** 撤销自身订单回调 */
  onCancelOrder?: (orderId: string) => void
}

/**
 * 坊市订单簿盘口深度面板组件 (MarketBookPanel)
 *
 * 左右双列或单向展示指定标的的买一至买N、卖一至卖N档位价格、累计挂单总量与笔数；
 * 最优档行尾提供快捷交易入口（买一卖出/卖一买入），由宿主打开挂单弹窗并预填对手价。
 */
export const MarketBookPanel = memo(function MarketBookPanel({
  book,
  sides = DEFAULT_SIDES,
  onQuickTrade,
  orders,
  onCancelOrder,
}: MarketBookPanelProps): React.JSX.Element {
  const t = useT()
  const handleQuickSell = useCallback(
    (price: number) => { onQuickTrade?.('sell', price) },
    [onQuickTrade],
  )
  const handleQuickBuy = useCallback(
    (price: number) => { onQuickTrade?.('buy', price) },
    [onQuickTrade],
  )

  const ownBidsByPrice = useMemo(() => {
    if (!book || !orders || orders.length === 0) return EMPTY_ORDER_MAP
    const map = new Map<number, MarketOrder>()
    for (const order of orders) {
      if (order.itemId === book.itemId && order.enhancementLevel === book.enhancementLevel && order.side === 'buy') {
        map.set(order.price, order)
      }
    }
    return map.size === 0 ? EMPTY_ORDER_MAP : map
  }, [book, orders])

  const ownAsksByPrice = useMemo(() => {
    if (!book || !orders || orders.length === 0) return EMPTY_ORDER_MAP
    const map = new Map<number, MarketOrder>()
    for (const order of orders) {
      if (order.itemId === book.itemId && order.enhancementLevel === book.enhancementLevel && order.side === 'sell') {
        map.set(order.price, order)
      }
    }
    return map.size === 0 ? EMPTY_ORDER_MAP : map
  }, [book, orders])
  return (
    <div className="market-book-panel">
      <div className="market-book">
        {sides.includes('bid') && (
          <section className="market-book-side market-book-side--bid">
            <div className="market-book-side-title">
              <h3>{t('market.book.bidsTitle')}</h3>
              <span className="market-book-side-tag market-book-side-tag--bid">{t('market.book.bidTag')}</span>
            </div>
            <MarketRows
              levels={book?.bids ?? EMPTY_LEVELS}
              onCancelOrder={onCancelOrder}
              onQuickTrade={onQuickTrade ? handleQuickSell : undefined}
              ownOrdersByPrice={ownBidsByPrice}
              side="bid"
            />
          </section>
        )}
        {sides.includes('ask') && (
          <section className="market-book-side market-book-side--ask">
            <div className="market-book-side-title">
              <h3>{t('market.book.asksTitle')}</h3>
              <span className="market-book-side-tag market-book-side-tag--ask">{t('market.book.askTag')}</span>
            </div>
            <MarketRows
              levels={book?.asks ?? EMPTY_LEVELS}
              onCancelOrder={onCancelOrder}
              onQuickTrade={onQuickTrade ? handleQuickBuy : undefined}
              ownOrdersByPrice={ownAsksByPrice}
              side="ask"
            />
          </section>
        )}
      </div>
    </div>
  )
})
