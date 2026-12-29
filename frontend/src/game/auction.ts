import type { AuctionLot } from './types'

import { getMarketPriceIncrement, normalizeMarketPrice } from './marketPricing'

export interface AuctionPage {
  source: 'guild' | 'players'
  generation: number
  lots: AuctionLot[] | null
  loadFailed?: boolean
}

/** 失败提示与拍品属于同一页。仅同一会话、同一来源的刷新失败时可以保留上次拍品。 */
export function auctionPageFor(page: AuctionPage | null, tab: AuctionPage['source'] | 'list', generation: number) {
  return page?.source === tab && page.generation === generation ? page : null
}

/** 非整档起拍价也必须加足一档，再向上对齐。 */
function nextBid(price: number): number {
  return normalizeMarketPrice(price + getMarketPriceIncrement(price), 0, true)
}

export function bidSteps(price: number, minimum: number) {
  const lower = (target: number) => Math.max(minimum, target < 2 ? 1 : normalizeMarketPrice(target, 0, false))
  return {
    '÷2': lower(price / 2),
    '−': lower(price - getMarketPriceIncrement(price - 1)),
    '+': Math.max(minimum, nextBid(price)),
    '×2': Math.max(minimum, normalizeMarketPrice(price * 2, 0, true)),
  }
}
export function minimumBid(lot: AuctionLot): number {
  return lot.currentPrice == null ? lot.startingPrice : nextBid(lot.currentPrice)
}

export function validAmount(value: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum
}

export function canBid(lot: AuctionLot, amount: number, now: number): boolean {
  return lot.status === 'active' && Date.parse(lot.endsAt) > now && !lot.isSeller
    && !lot.isLeading && validAmount(amount) && amount >= minimumBid(lot)
    && ((lot.currentPrice == null && amount === lot.startingPrice) || amount % getMarketPriceIncrement(amount) === 0)
}

export function countdown(endsAt: string, now: number): string {
  const seconds = Math.ceil((Date.parse(endsAt) - now) / 1000)
  if (seconds <= 0) return ''
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':')
}

/** 隐藏时取消在途读取并停止倒计时，重新可见先校准时钟和拍品，再恢复定时刷新。 */
export function watchAuction(tick: () => void, sync: () => void, abort: () => void): () => void {
  let clock: number | undefined
  let poll: number | undefined
  const stop = () => {
    window.clearInterval(clock)
    window.clearInterval(poll)
    clock = poll = undefined
    abort()
  }
  const visibility = () => {
    if (document.hidden) return stop()
    if (clock !== undefined) return
    tick()
    sync()
    clock = window.setInterval(tick, 1000)
    poll = window.setInterval(sync, 5000)
  }
  visibility()
  document.addEventListener('visibilitychange', visibility)
  return () => {
    document.removeEventListener('visibilitychange', visibility)
    stop()
  }
}
