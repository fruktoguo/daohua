import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [output] } = await build({
  entryPoints: ['frontend/src/game/auction.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
})
const { auctionPageFor, bidSteps, minimumBid, canBid, countdown, validAmount, watchAuction } = await import(`data:text/javascript;base64,${Buffer.from(output.text).toString('base64')}`)
const end = Date.parse('2026-12-25T21:00:00+08:00')
const lot = { status: 'active', startingPrice: 16000, endsAt: new Date(end).toISOString() }

test('商会首价允许整包起拍价，截拍瞬间禁投', () => {
  assert.equal(minimumBid(lot), 16000)
  assert.equal(canBid(lot, 15999, end - 1), false)
  assert.equal(canBid(lot, 16000, end - 1), true)
  assert.equal(countdown(lot.endsAt, end - 1), '00:00:01')
  assert.equal(canBid(lot, 16000, end), false)
  assert.equal(countdown(lot.endsAt, end), '')
})

test('玩家拍品刷新后按最新整数价校验，卖家和领先者不重复竞拍', () => {
  const updated = { ...lot, currentPrice: 18000 }
  assert.equal(minimumBid(updated), 18500)
  for (const value of [18000, 18001, 18501, 18500.1, Number.MAX_SAFE_INTEGER + 1]) assert.equal(canBid(updated, value, end - 1), false)
  assert.equal(canBid({ ...updated, isSeller: true }, 18500, end - 1), false)
  assert.equal(canBid({ ...updated, isLeading: true }, 18500, end - 1), false)
  assert.equal(canBid(updated, 18500, end - 1), true)
  assert.equal(validAmount(49, 48), false)
})

test('档位跨区、非整档首价和刷新后的手动追价', () => {
  assert.deepEqual(bidSteps(30000, 16000), { '÷2': 16000, '−': 29500, '+': 31000, '×2': 60000 })
  assert.equal(bidSteps(2, 1)['−'], 1)
  assert.equal(bidSteps(16000, 19000)['+'], 19000)
  const opening = { ...lot, startingPrice: 18499 }
  assert.equal(canBid(opening, 18499, end - 1), true)
  assert.equal(canBid(opening, 18501, end - 1), false)
  assert.equal(minimumBid({ ...opening, currentPrice: opening.startingPrice }), 19000)
})

test('刷新失败保留当前拍品，切换来源、上架或更换角色时不带出旧列表和旧提示', () => {
  const failed = { source: 'guild', generation: 7, lots: [lot], loadFailed: true }
  assert.equal(auctionPageFor(failed, 'guild', 7), failed)
  assert.equal(auctionPageFor(failed, 'players', 7), null)
  assert.equal(auctionPageFor(failed, 'list', 7), null)
  assert.equal(auctionPageFor(failed, 'guild', 8), null)
})

test('拍卖不可见时暂停轮询与时钟，恢复立即同步且不会重复启动', t => {
  const previous = { window: globalThis.window, document: globalThis.document }
  t.after(() => Object.assign(globalThis, previous))
  const timers = new Map()
  const listeners = new Set()
  let next = 0
  globalThis.window = {
    setInterval(fn, delay) { timers.set(++next, { fn, delay }); return next },
    clearInterval(id) { timers.delete(id) },
  }
  globalThis.document = {
    hidden: true,
    addEventListener(name, fn) { assert.equal(name, 'visibilitychange'); listeners.add(fn) },
    removeEventListener(name, fn) { assert.equal(name, 'visibilitychange'); listeners.delete(fn) },
  }
  let ticks = 0
  let polls = 0
  let inflight = false
  const stop = watchAuction(() => ticks++, () => { polls++; inflight = true }, () => { inflight = false })
  const visibility = hidden => { document.hidden = hidden; for (const fn of listeners) fn() }
  assert.deepEqual([ticks, polls, timers.size], [0, 0, 0])
  visibility(false)
  visibility(false)
  assert.deepEqual([ticks, polls, timers.size, inflight], [1, 1, 2, true])
  assert.deepEqual([...timers.values()].map(timer => timer.delay), [1000, 5000])
  visibility(true)
  assert.deepEqual([timers.size, inflight], [0, false])
  visibility(false)
  assert.deepEqual([ticks, polls, timers.size, inflight], [2, 2, 2, true])
  stop()
  assert.deepEqual([listeners.size, timers.size, inflight], [0, 0, false])
})

test('拍卖列表和详情共用带实体标识、强化等级和整包数量的瓦片', async () => {
  const source = await readFile(new URL('../components/AuctionModal.tsx', import.meta.url), 'utf8')
  const tile = source.match(/<ItemTile\b[^>]*\/>/)?.[0]
  assert.match(tile, /itemId=\{itemId\}/)
  assert.match(tile, /enhancementLevel=\{enhancementLevel\}/)
  assert.match(tile, /amount=\{quantity\}/)
})

test('上架仅从通用单槽选取拍品，按物品与强化变体独立选择、提交', async () => {
  const source = await readFile(new URL('../components/AuctionModal.tsx', import.meta.url), 'utf8')
  assert.match(source, /<ItemUseSlot\b[^>]*item=\{item\}/)
  assert.match(source, /<ItemGridPicker\b[^>]*items=\{candidates\}/)
  assert.match(source, /itemPickerEntryKey\(entry\.itemId, entry\.variant\)/)
  assert.match(source, /onCreate\(\{ assetId: item\.itemId, variant: item\.variant/)
})
