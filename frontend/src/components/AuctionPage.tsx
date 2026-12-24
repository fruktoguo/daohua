import { memo, useEffect, useMemo, useState } from 'react'
import { useT } from '../i18n'
import { useGameStore } from '../game/gameStore'
import { resolveAssetName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import { fetchAuctionLots, fetchAuctionShop, bidAuctionLot, buyAuctionShopOffer, createAuctionLot } from '../network/apiClient'
import type { AuctionLot, AuctionShopOffer } from '../game/types'
import { ItemTile } from './ItemDisplay'

type AuctionTab = 'guild' | 'players'

function remainingText(endsAt: string): string {
  const seconds = Math.max(0, Math.floor((Date.parse(endsAt) - Date.now()) / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return `${hours}h ${minutes}m`
}

export const AuctionPage = memo(function AuctionPage(): React.JSX.Element {
  const t = useT()
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const setNotice = useGameStore(state => state.setNotice)
  const [tab, setTab] = useState<AuctionTab>('guild')
  const [lots, setLots] = useState<AuctionLot[]>([])
  const [offers, setOffers] = useState<AuctionShopOffer[]>([])
  const [selectedItem, setSelectedItem] = useState('')
  const [quantity, setQuantity] = useState(1)
  const [startPrice, setStartPrice] = useState(1000)
  const [duration, setDuration] = useState(12)
  const [variant, setVariant] = useState('')
  const [bidDrafts, setBidDrafts] = useState<Record<string, string>>({})
  const tradableItems = useMemo(() => items.filter(item => item.isTradable), [items])
  const listingOptions = useMemo(() => [
    ...tradableItems.map(item => ({ assetId: item.itemId, name: resolveAssetName(t, item.itemId, item.name) })),
    ...(equipment ?? []).map(item => ({ assetId: item.equipmentId, name: resolveAssetName(t, item.equipmentId, item.name) })),
  ], [equipment, t, tradableItems])

  const refresh = async () => {
    try {
      const [nextLots, nextOffers] = await Promise.all([fetchAuctionLots(), fetchAuctionShop()])
      setLots(nextLots)
      setOffers(nextOffers)
    } catch { setNotice(t('app.auction.loadFailed')) }
  }

  useEffect(() => { void refresh() }, [])

  const submitCreate = async () => {
    if (!selectedItem) return
    try {
      await createAuctionLot({ assetId: selectedItem, variant, quantity, startingPrice: startPrice, durationHours: duration })
      setNotice(t('app.auction.createSuccess'))
      await refresh()
    } catch { setNotice(t('app.auction.createFailed')) }
  }

  const submitBid = async (lot: AuctionLot) => {
    const amount = Number(bidDrafts[lot.lotId])
    if (!Number.isFinite(amount)) return
    try {
      await bidAuctionLot(lot.lotId, amount)
      setNotice(t('app.auction.bidSuccess'))
      await refresh()
    } catch { setNotice(t('app.auction.bidFailed')) }
  }

  const buy = async (offer: AuctionShopOffer) => {
    try {
      await buyAuctionShopOffer(offer.id, 1)
      setNotice(t('app.auction.buySuccess'))
      await refresh()
    } catch { setNotice(t('app.auction.buyFailed')) }
  }

  return (
    <section className="auction-page">
      <header className="auction-header">
        <div>
          <h1>{t('app.auction.title')}</h1>
          <p>{t('app.auction.listingFee')}</p>
        </div>
        <button type="button" className="secondary-btn" onClick={() => { void refresh() }}>{t('app.auction.refresh')}</button>
      </header>
      <div className="auction-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'guild'} className={tab === 'guild' ? 'active' : ''} onClick={() => setTab('guild')}>{t('app.auction.guild')}</button>
        <button type="button" role="tab" aria-selected={tab === 'players'} className={tab === 'players' ? 'active' : ''} onClick={() => setTab('players')}>{t('app.auction.players')}</button>
      </div>
      {tab === 'guild' ? (
        <div className="auction-shop-grid">
          {offers.length === 0 && <div className="auction-empty">{t('app.auction.shopEmpty')}</div>}
          {offers.map(offer => {
            const item = items.find(value => value.itemId === offer.itemId)
            if (!item) return null
            return <article className="auction-shop-card" key={offer.id}>
              <ItemTile itemId={item.itemId} className="inventory-cell" category={resolveItemCategoryLabel(resolveItemSubCategory(item.itemId, item), t)} name={resolveAssetName(t, item.itemId, item.name)} rarity={resolveCatalogItemMetadata(item.itemId, { itemDefinition: item, t }).rarity} level={item.level ?? 1} amount={offer.remaining} />
              <div className="auction-card-body"><strong>{resolveAssetName(t, item.itemId, item.name)}</strong><span>{t('app.auction.unitPrice')} {formatNumber(offer.unitPrice)} 灵石</span><span>{t('app.auction.stock')} {offer.remaining}/{offer.stock}</span></div>
              <button type="button" className="primary-btn" disabled={offer.remaining <= 0} onClick={() => { void buy(offer) }}>{offer.remaining > 0 ? t('app.auction.buy') : t('app.auction.soldOut')}</button>
            </article>
          })}
        </div>
      ) : (
        <>
          <div className="auction-create-panel">
            <h2>{t('app.auction.create')}</h2>
            <select value={selectedItem} onChange={event => setSelectedItem(event.target.value)} aria-label={t('app.auction.create')}>
              <option value="">{t('app.auction.selectItem')}</option>
              {listingOptions.map(item => <option key={item.assetId} value={item.assetId}>{item.name}</option>)}
            </select>
            <input type="text" placeholder={t('app.auction.variantPlaceholder')} value={variant} onChange={event => setVariant(event.target.value)} aria-label={t('app.auction.variantAria')} />
            <input type="number" min={1} value={quantity} onChange={event => setQuantity(Math.max(1, Number(event.target.value) || 1))} aria-label={t('app.auction.quantity')} />
            <input type="number" min={1} value={startPrice} onChange={event => setStartPrice(Math.max(1, Number(event.target.value) || 1))} aria-label={t('app.auction.start')} />
            <input type="number" min={1} max={48} value={duration} onChange={event => setDuration(Math.min(48, Math.max(1, Number(event.target.value) || 12)))} aria-label={t('app.auction.duration')} />
            <button type="button" className="primary-btn" disabled={!selectedItem} onClick={() => { void submitCreate() }}>{t('app.auction.create')}</button>
          </div>
          <div className="auction-lot-list">
            {lots.length === 0 && <div className="auction-empty">{t('app.auction.empty')}</div>}
            {lots.map(lot => {
              const item = items.find(value => value.itemId === lot.assetId)
              const name = item ? resolveAssetName(t, item.itemId, item.name) : lot.assetId
              return <article className="auction-lot-card" key={lot.lotId}>
                {item && <ItemTile itemId={item.itemId} className="inventory-cell" category={resolveItemCategoryLabel(resolveItemSubCategory(item.itemId, item), t)} name={name} rarity={resolveCatalogItemMetadata(item.itemId, { itemDefinition: item, t }).rarity} level={item.level ?? 1} amount={lot.quantity} />}
                <div className="auction-card-body"><strong>{name}</strong><span>{t('app.auction.currentPrice')} {formatNumber(lot.currentPrice)} 灵石</span><span>{t('app.auction.remaining')} {remainingText(lot.endsAt)}</span></div>
                <div className="auction-bid-controls"><input type="number" min={lot.currentPrice + 1} placeholder={t('app.auction.bidPlaceholder')} value={bidDrafts[lot.lotId] ?? ''} onChange={event => setBidDrafts(current => ({ ...current, [lot.lotId]: event.target.value }))} /><button type="button" className="primary-btn" onClick={() => { void submitBid(lot) }}>{t('app.auction.submitBid')}</button></div>
              </article>
            })}
          </div>
        </>
      )}
    </section>
  )
})
