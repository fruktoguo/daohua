/**
 * 坊市云游散修传音议价纯逻辑工具（进度条解算、差价与净收益核算）。
 * 抽离为无 React 依赖模块，供 MarketOwnOrders 组件与 node --test 单测共同验证。
 */

import type { MarketNpcOffer, MarketOrder } from './types'

/** 坊市卖方印花税率（与服务端 2% 口径一致） */
const SELLER_TAX_RATE = 0.02

/** 5 秒交割进度条实时快照 */
export interface NpcOfferSettleProgress {
  /** 归一化进度 [0, 1] */
  ratio: number
  /** 距离预计交割的剩余秒数（>= 0） */
  remainingSeconds: number
  /** 总交割时长（秒） */
  totalSeconds: number
  /** 是否已到达交割时刻 */
  readyToSettle: boolean
}

/** 议价前后数量与灵石收支预览 */
export interface NpcOfferTradePreview {
  /** 本次实际交割数量（受订单余量与议价上限双重钳制） */
  fillQuantity: number
  /** 交割完成后仍保留在坊市按原价挂单的剩余数量 */
  remainderQuantity: number
  /** 是否属于大额订单部分吃单 */
  isPartial: boolean
  /** 本次交割成交总额（quotedPrice * fillQuantity） */
  grossNotional: number
  /** 买单议价需要额外补足的灵石差价；卖单恒为 0 */
  extraCoinsNeeded: number
  /** 卖单议价扣除 2% 卖方税后的预计实得灵石；买单恒为 0 */
  estimatedNetProceeds: number
}

/**
 * 基于服务端时间锚点（serverNow / acceptedAt / settleAt）与本地接收时刻（receivedAtMs），
 * 无视客户端本机系统时间偏差，精准计算 5 秒持续交割进度。
 */
export function computeNpcOfferSettleProgress(
  offer: Pick<MarketNpcOffer, 'status' | 'acceptedAt' | 'settleAt' | 'serverNow' | 'receivedAtMs'>,
  nowMs: number,
): NpcOfferSettleProgress {
  if (offer.status !== 'accepting' || !offer.acceptedAt || !offer.settleAt) {
    return { ratio: 0, remainingSeconds: 0, totalSeconds: 5, readyToSettle: false }
  }

  const acceptedMs = Date.parse(offer.acceptedAt)
  const settleMs = Date.parse(offer.settleAt)
  const serverNowMs = Date.parse(offer.serverNow)
  if (!Number.isFinite(acceptedMs) || !Number.isFinite(settleMs) || settleMs <= acceptedMs) {
    return { ratio: 1, remainingSeconds: 0, totalSeconds: 5, readyToSettle: true }
  }

  const totalMs = settleMs - acceptedMs
  const elapsedSinceReceiveMs = Math.max(0, nowMs - offer.receivedAtMs)
  const estimatedServerNowMs = Number.isFinite(serverNowMs)
    ? serverNowMs + elapsedSinceReceiveMs
    : nowMs
  const elapsedMs = Math.max(0, estimatedServerNowMs - acceptedMs)
  const ratio = Math.min(1, Math.max(0, elapsedMs / totalMs))
  const remainingMs = Math.max(0, settleMs - estimatedServerNowMs)

  return {
    ratio,
    remainingSeconds: remainingMs / 1000,
    totalSeconds: totalMs / 1000,
    readyToSettle: remainingMs <= 0,
  }
}

/**
 * 核算玩家同意云游散修议价后的交割数量、余量、需补差价与预计净收益。
 */
export function computeNpcOfferTradePreview(
  order: Pick<MarketOrder, 'side' | 'price' | 'remainingQuantity'>,
  offer: Pick<MarketNpcOffer, 'quotedPrice' | 'maxQuantity'>,
): NpcOfferTradePreview {
  const remaining = Math.max(0, Math.floor(order.remainingQuantity))
  const fillQuantity = Math.max(0, Math.min(remaining, Math.floor(offer.maxQuantity)))
  const remainderQuantity = Math.max(0, remaining - fillQuantity)
  const grossNotional = fillQuantity * offer.quotedPrice
  const extraCoinsNeeded = order.side === 'buy'
    ? Math.max(0, (offer.quotedPrice - order.price) * fillQuantity)
    : 0
  const sellerTax = order.side === 'sell' ? Math.ceil(grossNotional * SELLER_TAX_RATE) : 0
  const estimatedNetProceeds = order.side === 'sell'
    ? Math.max(0, grossNotional - sellerTax)
    : 0

  return {
    fillQuantity,
    remainderQuantity,
    isPartial: remainderQuantity > 0,
    grossNotional,
    extraCoinsNeeded,
    estimatedNetProceeds,
  }
}

/** 汇总订单列表中带有活跃云游散修议价的数量（pending + accepting）。 */
export function countActiveNpcOffers(orders: readonly Pick<MarketOrder, 'npcOffer'>[]): number {
  let count = 0
  for (const order of orders) {
    if (order.npcOffer && (order.npcOffer.status === 'pending' || order.npcOffer.status === 'accepting')) {
      count += 1
    }
  }
  return count
}

/**
 * 对账本地乐观议价覆盖与服务端轮询快照：
 * 仅当本地刚切入 accepting 而服务端在途旧快照仍停留在 pending 时保留本地 accepting；
 * 一旦服务端返回 null（已交割完成或已判定失效）或已同步为 accepting，立即释放本地覆盖，防止进度条与撤单锁死。
 */
export function reconcileLocalNpcOffers(
  prev: Readonly<Record<string, MarketNpcOffer | null>>,
  orders: readonly Pick<MarketOrder, 'orderId' | 'npcOffer'>[],
): Record<string, MarketNpcOffer | null> {
  const prevKeys = Object.keys(prev)
  if (prevKeys.length === 0) return prev as Record<string, MarketNpcOffer | null>
  const next: Record<string, MarketNpcOffer | null> = {}
  for (const order of orders) {
    if (!(order.orderId in prev)) continue
    const local = prev[order.orderId]
    const remote = order.npcOffer ?? null
    if (local !== null && local.status === 'accepting' && remote !== null && remote.status === 'pending') {
      next[order.orderId] = local
    }
  }
  const nextKeys = Object.keys(next)
  if (nextKeys.length === prevKeys.length && nextKeys.every(key => next[key] === prev[key])) {
    return prev as Record<string, MarketNpcOffer | null>
  }
  return next
}

/** 合并本地乐观议价覆盖后的订单议价视图（用于即时刷新全局导航红点计数）。 */
export function resolveEffectiveNpcOffers(
  orders: readonly Pick<MarketOrder, 'orderId' | 'npcOffer'>[],
  localOffers: Readonly<Record<string, MarketNpcOffer | null>>,
): Array<{ npcOffer: MarketNpcOffer | null }> {
  return orders.map(order => ({
    npcOffer: order.orderId in localOffers ? localOffers[order.orderId] : (order.npcOffer ?? null),
  }))
}
