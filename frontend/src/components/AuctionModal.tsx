import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../i18n'
import { useUiStore } from '../uiStore'
import { useGameStore } from '../game/gameStore'
import { parseEnhancementVariant, resolveCatalogItemMetadata } from '../game/ids'
import { canBid, countdown, minimumBid, validAmount } from '../game/auction'
import type { AuctionLot, CombatEquipmentDefinition, ItemDefinition } from '../game/types'
import { bidAuctionLot, createAuctionLot, fetchAuctionLots, resolveApiErrorMessage } from '../network/apiClient'
import { createRequestId } from '../network/protocol'
import { Icon } from './Icon'
import { ItemIcon, ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Modal } from './Modal'
import { UnitNumber } from './UnitNumber'
import '../styles/auction.css'

const tabs = ['guild', 'players', 'list'] as const
type Tab = typeof tabs[number]
type Listing = Omit<Parameters<typeof createAuctionLot>[0], 'requestId'>
const listingFee = 1000

function serverNow() {
  const state = useGameStore.getState()
  return state.serverTimeUnixMilliseconds + Math.max(0, performance.now() - state.lastSyncPerformanceTime)
}

function Coins({ value }: { value: number }) {
  return <span className="auction-coins"><ItemIcon itemId="currency.spirit-stone" /><UnitNumber value={value} showDecimals={false} /></span>
}

function describe(itemId: string, variant: string, quantity: number, definition: ItemDefinition | undefined,
  equipmentDefinition: CombatEquipmentDefinition | undefined, t: ReturnType<typeof useT>) {
  const metadata = resolveCatalogItemMetadata(itemId, { itemDefinition: definition, equipmentDefinition, t })
  const enhancementLevel = parseEnhancementVariant(variant)
  const name = enhancementLevel ? `${metadata.label} +${enhancementLevel}` : metadata.label
  return { itemId, variant, quantity, definition, equipmentDefinition, metadata, enhancementLevel, name }
}

type Asset = ReturnType<typeof describe>
const AssetTile = memo(function AssetTile({ asset }: { asset: Asset }) {
  const { itemId, metadata, enhancementLevel, quantity, definition, equipmentDefinition } = asset
  return (
    <ItemTooltipTarget className="inventory-item-anchor" itemId={itemId} metadata={metadata} amount={quantity}
      definition={definition} equipmentDefinition={equipmentDefinition} enhancementLevel={enhancementLevel} disableActionMenu>
      <ItemTile itemId={itemId} className="inventory-cell" category={metadata.category} name={metadata.label}
        rarity={metadata.rarity} level={metadata.level} enhancementLevel={enhancementLevel} amount={quantity} />
    </ItemTooltipTarget>
  )
})

function BidPanel({ lot, playerId, busy, now, onBid }: {
  lot: AuctionLot; playerId: string; busy: boolean; now: number; onBid: (amount: number) => void
}) {
  const t = useT()
  const minimum = minimumBid(lot)
  // 报价只在选中拍品时初始化，行情更新不能替玩家抬价。
  const [amount, setAmount] = useState(String(minimum))
  const remaining = countdown(lot.endsAt, now)
  const blocked = !remaining ? t('app.auction.ended') : lot.sellerPlayerId === playerId ? t('app.auction.own')
    : lot.highestBidderId === playerId ? t('app.auction.leading') : null
  return <>
    <div className="auction-line">{t('app.auction.remaining')}<time>{remaining || t('app.auction.ended')}</time></div>
    <div className="auction-line">{t('app.auction.startingPrice')}<Coins value={lot.startingPrice} /></div>
    <div className="auction-line">{t('app.auction.currentPrice')}{lot.highestBidderId ? <Coins value={lot.currentPrice} /> : <span>{t('app.auction.first')}</span>}</div>
    {blocked ? <strong className="auction-state">{blocked}</strong> : <>
      <div className="auction-line">{t('app.auction.minimum')}<button type="button" onClick={() => setAmount(String(minimum))}>
        <ItemIcon itemId="currency.spirit-stone" />{minimum}
      </button></div>
      <label>{t('app.auction.bid')}<input type="number" inputMode="numeric" min={minimum} step={1} value={amount}
        onChange={event => setAmount(event.target.value)} /></label>
      <button type="button" className="auction-submit" disabled={busy || !canBid(lot, playerId, Number(amount), now)}
        onClick={() => { if (canBid(lot, playerId, Number(amount), serverNow())) onBid(Number(amount)) }}>
        {t('app.auction.submitBid')}
      </button>
    </>}
    <small>{t('app.auction.rules')}</small>
  </>
}

function ListingPanel({ asset, busy, onCreate }: {
  asset: Asset; busy: boolean; onCreate: (input: Listing) => void
}) {
  const t = useT()
  const [count, setCount] = useState('1')
  const [price, setPrice] = useState('')
  const [hours, setHours] = useState('12')
  const quantity = Number(count), startingPrice = Number(price), durationHours = Number(hours)
  const valid = validAmount(quantity, Math.min(asset.quantity, 2147483647)) && validAmount(startingPrice) && validAmount(durationHours, 48)
  return <>
    <label>{t('app.auction.quantity')}<input type="number" inputMode="numeric" min={1} max={asset.quantity} value={count} onChange={e => setCount(e.target.value)} /></label>
    <label>{t('app.auction.startingPrice')}<input type="number" inputMode="numeric" min={1} value={price} onChange={e => setPrice(e.target.value)} /></label>
    <label>{t('app.auction.duration')}<input type="number" inputMode="numeric" min={1} max={48} value={hours} onChange={e => setHours(e.target.value)} /></label>
    <div className="auction-line">{t('app.auction.listingFee')}<Coins value={listingFee} /></div>
    <div className="auction-line">{t('app.auction.proceeds')}{validAmount(startingPrice) ? <Coins value={Math.floor(startingPrice * 0.97)} /> : <span>—</span>}</div>
    <button type="button" className="auction-submit" disabled={busy || !valid}
      onClick={() => onCreate({ assetId: asset.itemId, variant: asset.variant, quantity, startingPrice, durationHours })}>
      {t('app.auction.create')}
    </button>
    <small>{t('app.auction.commission')}</small>
  </>
}

export function AuctionModal() {
  const t = useT()
  const close = useUiStore(state => state.setAuctionModalOpen)
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const inventory = useGameStore(state => state.inventory)
  const playerId = useGameStore(state => state.playerId)
  const balance = inventory.find(entry => entry.itemId === 'currency.spirit-stone' && !entry.variant)?.amount ?? 0
  const [tab, setTab] = useState<Tab>('guild')
  const [lots, setLots] = useState<AuctionLot[] | null>(null)
  const [selection, setSelection] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [notice, setNotice] = useState('')
  const [now, setNow] = useState(serverNow)
  const request = useRef<AbortController | null>(null)
  const intent = useRef<{ key: string; requestId: string } | null>(null)

  // 网络失败时成交状态未知，相同参数重试必须复用原请求号。
  async function list(input: Listing) {
    const key = JSON.stringify([playerId, input])
    if (intent.current?.key !== key) intent.current = { key, requestId: createRequestId() }
    const result = await createAuctionLot({ ...input, requestId: intent.current.requestId })
    intent.current = null
    return result
  }

  const refresh = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const result = await fetchAuctionLots(controller.signal)
      if (!controller.signal.aborted) {
        setLots(result)
        setLoadFailed(false)
      }
    } catch {
      if (!controller.signal.aborted) setLoadFailed(true)
    } finally {
      if (request.current === controller) request.current = null
    }
  }, [])

  useEffect(() => {
    if (tab === 'list' || busy) return
    const tick = () => setNow(serverNow())
    const sync = () => { if (!document.hidden && !request.current) void refresh() }
    tick()
    sync()
    const clock = window.setInterval(tick, 1000)
    const poll = window.setInterval(sync, 5000)
    document.addEventListener('visibilitychange', sync)
    return () => {
      request.current?.abort()
      request.current = null
      clearInterval(clock)
      clearInterval(poll)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [refresh, tab, busy])

  const catalog = useMemo(() => ({
    items: new Map(items.map(item => [item.itemId, item])),
    equipment: new Map(equipment.map(item => [item.equipmentId, item])),
  }), [items, equipment])
  const listingInventory = tab === 'list' ? inventory : null
  const rows = useMemo(() => {
    const asset = (id: string, variant: string, count: number) => describe(id, variant, count, catalog.items.get(id), catalog.equipment.get(id), t)
    if (listingInventory) return listingInventory.filter(entry => entry.amount >= 1 &&
      (catalog.items.get(entry.itemId)?.isTradable ?? catalog.equipment.has(entry.itemId)))
      .map(entry => ({ id: `${entry.itemId}|${entry.variant ?? ''}`, lot: null, asset: asset(entry.itemId, entry.variant ?? '', entry.amount) }))
    return (lots ?? []).filter(lot => (lot.sellerPlayerId == null) === (tab === 'guild'))
      .map(lot => ({ id: lot.lotId, lot, asset: asset(lot.assetId, lot.variant, lot.quantity) }))
  }, [catalog, listingInventory, lots, tab, t])
  const visible = useMemo(() => rows.filter(row => row.asset.name.toLowerCase().includes(search.trim().toLowerCase())), [rows, search])
  const selected = selection === null ? visible[0] : visible.find(row => row.id === selection)

  // 首次自动选中后锁定 ID，防止刷新重排把报价目标换成另一件拍品。
  useEffect(() => {
    if (selection === null && selected) setSelection(selected.id)
  }, [selection, selected])

  async function submit(action: () => Promise<AuctionLot>) {
    setBusy(true)
    setNotice('')
    const listing = tab === 'list'
    try {
      const result = await action()
      setLots(current => [result, ...(current ?? []).filter(lot => lot.lotId !== result.lotId)])
      if (listing) {
        setTab('players')
        setSearch('')
      }
      setSelection(result.lotId)
      setNotice(t(listing ? 'app.auction.createSuccess' : 'app.auction.bidSuccess'))
    } catch (error) {
      setNotice(resolveApiErrorMessage(error, { INSUFFICIENT_BALANCE: 'app.auction.insufficient' },
        listing ? 'app.auction.createFailed' : 'app.auction.bidFailed', t))
    } finally {
      setBusy(false)
    }
  }

  return <Modal open size="large" className="auction-modal" labelledBy="auction-title" dismissible={!busy} onClose={() => close(false)}>
    <header className="auction-header">
      <h2 id="auction-title"><Icon name="auction" size={24} />{t('app.auction.title')}</h2>
      <span>{t('app.auction.balance')} <Coins value={balance} /></span>
      {tab !== 'list' && <button type="button" disabled={busy} onClick={() => void refresh()}><Icon name="loop" size={15} />{t('app.auction.refresh')}</button>}
    </header>
    <nav className="auction-tabs">
      {tabs.map(key => <button key={key} type="button" aria-pressed={tab === key} disabled={busy} onClick={() => {
        setTab(key); setSelection(null); setSearch(''); setNotice('')
      }}>{t(`app.auction.${key}`)}</button>)}
      <input type="search" disabled={busy} aria-label={t('app.auction.search')} placeholder={t('app.auction.search')} value={search}
        onChange={e => { setSearch(e.target.value); setSelection(null); setNotice('') }} />
    </nav>
    {tab === 'guild' && <div className="auction-schedule"><Icon name="hourglass" size={15} />{t('app.auction.schedule')}</div>}
    {tab !== 'list' && loadFailed && <div role="alert">{t('app.auction.loadFailed')}</div>}
    {notice && <div role="status">{notice}</div>}
    <div className="auction-body">
      <div className="auction-catalog" key={tab}>
        {!visible.length && <p>{rows.length ? t('app.auction.noMatch') : tab === 'list' ? t('app.auction.noItems')
          : !lots && !loadFailed ? t('app.auction.loading') : t('app.auction.empty')}</p>}
        {visible.map(({ id, lot, asset }) => <button key={id} type="button" className="auction-card" disabled={busy}
          aria-pressed={id === selected?.id} onClick={() => { setSelection(id); setNotice('') }}>
          <AssetTile asset={asset} />
          <span className="auction-info">
            <strong>{asset.name}</strong>
            {lot ? <>
              <span>{lot.highestBidderId ? t('app.auction.currentPrice') : t('app.auction.startingPrice')}
                <Coins value={lot.highestBidderId ? lot.currentPrice : lot.startingPrice} /></span>
              <span><Icon name="hourglass" size={13} />{countdown(lot.endsAt, now) || t('app.auction.ended')}
                {lot.sellerPlayerId === playerId ? t('app.auction.own') : lot.highestBidderId === playerId ? t('app.auction.leading') : ''}</span>
            </> : <span>{asset.metadata.category} · {asset.metadata.rarityLabel}</span>}
          </span>
        </button>)}
      </div>
      {selected && <section className="auction-detail" key={selected.id}>
        <div className="auction-item"><AssetTile asset={selected.asset} />
          <div><strong>{selected.asset.name}</strong><div>{selected.asset.metadata.rarityLabel} · ×{selected.asset.quantity}</div></div>
        </div>
        {selected.lot ? <BidPanel lot={selected.lot} busy={busy} now={now} playerId={playerId}
          onBid={amount => void submit(() => bidAuctionLot(selected.id, amount))} />
          : <ListingPanel asset={selected.asset} busy={busy} onCreate={input => void submit(() => list(input))} />}
      </section>}
      {!selected && visible.length > 0 && <p>{t('app.auction.select')}</p>}
    </div>
  </Modal>
}
