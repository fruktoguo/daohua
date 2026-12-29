import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../i18n'
import { useUiStore } from '../uiStore'
import { useGameStore } from '../game/gameStore'
import { fabaoKey } from '../game/fabaoAssets'
import { getOccupiedEquipmentCounts, parseEnhancementVariant, resolveCatalogItemMetadata } from '../game/ids'
import { auctionPageFor, bidSteps, canBid, countdown, minimumBid, validAmount, watchAuction, type AuctionPage } from '../game/auction'
import type { AuctionLot, CombatEquipmentDefinition, ItemDefinition } from '../game/types'
import { bidAuctionLot, createAuctionLot, fetchAuctionLots, resolveApiErrorMessage } from '../network/apiClient'
import { createRequestId } from '../network/protocol'
import { getSessionGeneration } from '../network/sessionState'
import { Icon } from './Icon'
import { ItemIcon, ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { ItemGridPicker, ItemUseSlot, itemPickerEntryKey, type ItemPickerEntry } from './ItemGridPicker'
import { QuantitySelector } from './QuantitySelector'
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
  return <span className="auction-coins"><ItemIcon itemId="currency.spirit-stone" /><UnitNumber value={value} maxDecimals={4} showDecimals={false} /></span>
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

function BidPanel({ lot, busy, now, onBid }: {
  lot: AuctionLot; busy: boolean; now: number; onBid: (amount: number) => void
}) {
  const t = useT()
  const minimum = minimumBid(lot)
  // 报价只在选中拍品时初始化，行情更新不能替玩家抬价。
  const [amount, setAmount] = useState(minimum)
  const steps = bidSteps(amount, minimum)
  const adjust = (label: keyof typeof steps) => {
    const target = steps[label]
    const down = label === '÷2' || label === '−'
    return <button type="button" className="market-order-price-step-btn"
      disabled={busy || !validAmount(target) || (down ? target >= amount : target <= amount)}
      onClick={() => setAmount(target)}>{label}</button>
  }
  const remaining = countdown(lot.endsAt, now)
  const blocked = !remaining ? t('app.auction.ended') : lot.isSeller ? t('app.auction.own')
    : lot.isLeading ? t('app.auction.leading') : null
  return <>
    <div className="auction-line">{t('app.auction.remaining')}<time>{remaining || t('app.auction.ended')}</time></div>
    <div className="auction-line">{t('app.auction.startingPrice')}<Coins value={lot.startingPrice} /></div>
    <div className="auction-line">{t('app.auction.currentPrice')}{lot.currentPrice != null ? <Coins value={lot.currentPrice} /> : <span>{t('app.auction.first')}</span>}</div>
    {blocked ? <strong className="auction-state">{blocked}</strong> : <>
      <div className="auction-line">{t('app.auction.minimum')}<button type="button" onClick={() => setAmount(minimum)}>
        <ItemIcon itemId="currency.spirit-stone" />{minimum}
      </button></div>
      <div className="auction-line">{t('app.auction.bid')}<strong aria-live="polite">{amount}</strong></div>
      <div className="market-order-price-stepper" role="group" aria-label={t('app.auction.bid')}>
        {adjust('÷2')}{adjust('−')}{adjust('+')}{adjust('×2')}
      </div>
      <button type="button" className="auction-submit" disabled={busy || !canBid(lot, amount, now)}
        onClick={() => { if (canBid(lot, amount, serverNow())) onBid(amount) }}>
        {t('app.auction.submitBid')}
      </button>
    </>}
    <small>{t('app.auction.rules')}</small>
  </>
}

function ListingPanel({ candidates, busy, onCreate }: {
  candidates: ItemPickerEntry[]; busy: boolean; onCreate: (input: Listing) => void
}) {
  const t = useT()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [key, setKey] = useState<string | null>(null)
  const [quantity, setQuantity] = useState(1)
  const [price, setPrice] = useState('')
  const [durationHours, setHours] = useState(12)
  const item = candidates.find(entry => itemPickerEntryKey(entry.itemId, entry.variant) === key) ?? null
  const maximum = item ? Math.min(Math.floor(item.amount), 2147483647) : 1
  const startingPrice = Number(price)
  const proceeds = validAmount(startingPrice) ? Math.floor(startingPrice * 0.97) : null
  const valid = !!item && validAmount(quantity, maximum) && proceeds !== null && validAmount(durationHours, 48)
  return <div className="auction-listing">
    <section className="settings-group auction-target">
      <h3 className="settings-group-title">{t('app.auction.target')}</h3>
      <div className="enhancement-target">
        <ItemUseSlot item={item} disabled={busy || !candidates.length} onClick={event => setAnchor(anchor ? null : event.currentTarget)} />
        <div className="auction-target-name">
          <strong>{item?.name ?? t(candidates.length ? 'app.auction.select' : 'app.auction.noItems')}</strong>
          {item && <span>{item.category} · {t('app.auction.held')} <UnitNumber value={item.amount} showDecimals={false} /></span>}
        </div>
      </div>
      <ItemGridPicker open={!!anchor} anchor={anchor} value={key} items={candidates} allowEmpty={false}
        title={t('app.auction.target')} onClose={() => setAnchor(null)} onSelect={(id, entry) => {
          const next = id && itemPickerEntryKey(id, entry?.variant)
          if (next !== key) {
            setKey(next)
            setQuantity(1)
            setPrice('')
          }
          setAnchor(null)
        }} />
    </section>
    <section className="settings-group auction-terms">
      <h3 className="settings-group-title">{t('app.auction.conditions')}</h3>
      <div className="setting-row"><span className="setting-label">{t('app.auction.quantity')}</span>
        <QuantitySelector compact preserveInput maxShortcut ariaLabel={t('app.auction.quantity')} disabled={busy || !item}
          max={maximum} presets={[1, 10, 100].filter(n => n < maximum)} value={quantity} onChange={setQuantity} />
      </div>
      <label className="setting-row"><span className="setting-label">{t('app.auction.startingPrice')}</span>
        <span className="auction-price"><ItemIcon itemId="currency.spirit-stone" />
          <input type="number" inputMode="numeric" min={1} disabled={busy || !item} value={price} onChange={e => setPrice(e.target.value)} />
        </span>
      </label>
      <div className="setting-row"><span className="setting-label">{t('app.auction.duration')}</span>
        <QuantitySelector compact preserveInput ariaLabel={t('app.auction.duration')} disabled={busy} max={48}
          presets={[1, 12, 24, 48]} value={durationHours} onChange={setHours} />
      </div>
    </section>
    <section className="settings-group auction-notes">
      <h3 className="settings-group-title">{t('app.auction.instructions')}</h3>
      <div className="setting-row">{t('app.auction.listingFee')}<Coins value={listingFee} /></div>
      <div className="setting-row">{t('app.auction.fee')}{proceeds === null ? <span>—</span> : <Coins value={startingPrice - proceeds} />}</div>
      <div className="setting-row">{t('app.auction.proceeds')}{proceeds === null ? <span>—</span> : <Coins value={proceeds} />}</div>
      <p>{t('app.auction.package')}</p><p>{t('app.auction.refund')}</p>
      <button type="button" className="auction-submit" disabled={busy || !valid}
        onClick={() => item && onCreate({ assetId: item.itemId, variant: item.variant ?? '', quantity, startingPrice, durationHours })}>
        {t('app.auction.create')}
      </button>
    </section>
  </div>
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
  const generation = getSessionGeneration()
  const [page, setPage] = useState<AuctionPage | null>(null)
  const current = auctionPageFor(page, tab, generation)
  const lots = current?.lots
  const loadFailed = current?.loadFailed
  const [selection, setSelection] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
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
    if (tab === 'list' || document.hidden) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const result = await fetchAuctionLots(tab, controller.signal)
      if (!controller.signal.aborted && generation === getSessionGeneration()) {
        setPage(prev => {
          const last = auctionPageFor(prev, tab, generation)
          return last?.lots === result && !last.loadFailed ? last : { source: tab, generation, lots: result }
        })
      }
    } catch {
      if (!controller.signal.aborted && generation === getSessionGeneration()) {
        setPage(prev => ({ source: tab, generation, lots: auctionPageFor(prev, tab, generation)?.lots ?? null, loadFailed: true }))
      }
    } finally {
      if (request.current === controller) request.current = null
    }
  }, [generation, tab])

  useEffect(() => {
    if (tab === 'list' || busy) return
    return watchAuction(() => setNow(serverNow()), () => {
      if (!request.current) void refresh()
    }, () => {
      request.current?.abort()
      request.current = null
    })
  }, [refresh, tab, busy])

  const catalog = useMemo(() => ({
    items: new Map(items.map(item => [item.itemId, item])),
    equipment: new Map(equipment.map(item => [item.equipmentId, item])),
  }), [items, equipment])
  const listingInventory = tab === 'list' ? inventory : null
  const occupied = useGameStore(state => tab === 'list'
    ? getOccupiedEquipmentCounts(state.combat?.equipment, state.queue?.entries, fabaoKey(state.fabao)) : null)
  const candidates = useMemo(() => {
    const entries: ItemPickerEntry[] = []
    for (const entry of listingInventory ?? []) {
      const definition = catalog.items.get(entry.itemId)
      const equipmentDefinition = catalog.equipment.get(entry.itemId)
      if (entry.amount < 1 || !(definition?.isTradable ?? equipmentDefinition)) continue
      const { name, metadata, enhancementLevel } = describe(entry.itemId, entry.variant ?? '', entry.amount, definition, equipmentDefinition, t)
      const amount = entry.amount - (occupied?.get(`${entry.itemId}#${enhancementLevel}`) ?? 0)
      if (amount < 1) continue
      entries.push({ itemId: entry.itemId, variant: entry.variant, amount, name, enhancementLevel,
        tier: definition?.tier ?? equipmentDefinition!.tier, category: metadata.category, description: metadata.description ?? '', definition, equipmentDefinition })
    }
    return entries
  }, [catalog, listingInventory, occupied, t])
  const rows = useMemo(() => (lots ?? [])
    .map(lot => ({ id: lot.lotId, lot, asset: describe(lot.assetId, lot.variant, lot.quantity,
      catalog.items.get(lot.assetId), catalog.equipment.get(lot.assetId), t) })), [catalog, lots, t])
  const visible = useMemo(() => rows.filter(row => row.asset.name.toLowerCase().includes(search.trim().toLowerCase())), [rows, search])
  const selected = selection === null ? visible[0] : visible.find(row => row.id === selection)

  // 首次自动选中后锁定 ID，防止刷新重排把报价目标换成另一件拍品。
  useEffect(() => {
    if (tab !== 'list' && selection === null && selected) setSelection(selected.id)
  }, [selection, selected, tab])

  async function submit(action: () => Promise<AuctionLot>) {
    request.current?.abort()
    setBusy(true)
    setNotice('')
    const listing = tab === 'list'
    try {
      const result = await action()
      if (generation !== getSessionGeneration()) return
      const source = tab === 'list' ? 'players' : tab
      setPage({ source, generation, lots: [result, ...(lots ?? []).filter(lot => lot.lotId !== result.lotId)] })
      if (listing) {
        setTab('players')
        setSearch('')
      }
      setSelection(result.lotId)
      setNotice(t(listing ? 'app.auction.createSuccess' : 'app.auction.bidSuccess'))
    } catch (error) {
      if (generation !== getSessionGeneration()) return
      setNotice(resolveApiErrorMessage(error, { INSUFFICIENT_BALANCE: 'app.auction.insufficient' },
        listing ? 'app.auction.createFailed' : 'app.auction.bidFailed', t))
    } finally {
      setBusy(false)
    }
  }

  return <Modal open size="large" className={tab === 'list' ? 'auction-modal is-listing' : 'auction-modal'} labelledBy="auction-title" dismissible={!busy} onClose={() => close(false)}>
    <header className="auction-header">
      <h2 id="auction-title"><Icon name="auction" size={24} />{t('app.auction.title')}</h2>
      <span>{t('app.auction.balance')} <Coins value={balance} /></span>
      {tab !== 'list' && <button type="button" disabled={busy} onClick={() => void refresh()}><Icon name="loop" size={15} />{t('app.auction.refresh')}</button>}
    </header>
    <nav className="auction-tabs">
      {tabs.map(key => <button key={key} type="button" aria-pressed={tab === key} disabled={busy} onClick={() => {
        setTab(key); setSelection(null); setSearch(''); setNotice('')
      }}>{t(`app.auction.${key}`)}</button>)}
      {tab !== 'list' && <input type="search" disabled={busy} aria-label={t('app.auction.search')} placeholder={t('app.auction.search')} value={search}
        onChange={e => { setSearch(e.target.value); setSelection(null); setNotice('') }} />}
    </nav>
    {tab === 'guild' && <div className="auction-schedule"><Icon name="hourglass" size={15} />{t('app.auction.schedule')}</div>}
    {tab !== 'list' && loadFailed && <div role="alert">{t('app.auction.loadFailed')}</div>}
    {notice && <div role="status">{notice}</div>}
    {tab === 'list' ? <ListingPanel candidates={candidates} busy={busy} onCreate={input => void submit(() => list(input))} />
      : <div className="auction-body">
        <div className="auction-catalog" key={tab}>
          {!visible.length && <p>{rows.length ? t('app.auction.noMatch')
            : !lots && !loadFailed ? t('app.auction.loading') : t('app.auction.empty')}</p>}
          {visible.map(({ id, lot, asset }) => <button key={id} type="button" className="auction-card" disabled={busy}
            aria-pressed={id === selected?.id} onClick={() => { setSelection(id); setNotice('') }}>
            <AssetTile asset={asset} />
            <span className="auction-info">
              <strong>{asset.name}</strong>
              <span>{lot.currentPrice != null ? t('app.auction.currentPrice') : t('app.auction.startingPrice')}
                <Coins value={lot.currentPrice ?? lot.startingPrice} /></span>
              <span><Icon name="hourglass" size={13} />{countdown(lot.endsAt, now) || t('app.auction.ended')}
                {lot.isSeller ? t('app.auction.own') : lot.isLeading ? t('app.auction.leading') : ''}</span>
            </span>
          </button>)}
        </div>
        {selected && <section className="auction-detail" key={selected.id}>
          <div className="auction-item"><AssetTile asset={selected.asset} />
            <div><strong>{selected.asset.name}</strong><div>{selected.asset.metadata.rarityLabel} · ×{selected.asset.quantity}</div></div>
          </div>
          <BidPanel lot={selected.lot} busy={busy} now={now}
            onBid={amount => void submit(() => bidAuctionLot(selected.id, amount))} />
        </section>}
        {!selected && visible.length > 0 && <p>{t('app.auction.select')}</p>}
      </div>}
  </Modal>
}
