import type { AuctionLot } from './types'

/** 首次出价可按起拍价成交，之后必须超过当前最高价。 */
export function minimumBid(lot: AuctionLot): number {
  return lot.highestBidderId == null ? lot.startingPrice : lot.currentPrice + 1
}

export function validAmount(value: number, maximum = Number.MAX_SAFE_INTEGER): boolean {
  return Number.isSafeInteger(value) && value > 0 && value <= maximum
}

export function canBid(lot: AuctionLot, playerId: string, amount: number, now: number): boolean {
  return lot.status === 'active' && Date.parse(lot.endsAt) > now && lot.sellerPlayerId !== playerId
    && lot.highestBidderId !== playerId && validAmount(amount) && amount >= minimumBid(lot)
}

export function countdown(endsAt: string, now: number): string {
  const seconds = Math.ceil((Date.parse(endsAt) - now) / 1000)
  if (seconds <= 0) return ''
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':')
}
