import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { build } from 'esbuild'

const { outputFiles: [output] } = await build({
  entryPoints: ['frontend/src/game/auction.ts'], bundle: true, platform: 'node', format: 'esm', write: false,
})
const { bidSteps, minimumBid, canBid, countdown, validAmount } = await import(`data:text/javascript;base64,${Buffer.from(output.text).toString('base64')}`)
const end = Date.parse('2026-12-25T21:00:00+08:00')
const lot = { status: 'active', startingPrice: 16000, currentPrice: 16000, highestBidderId: null, sellerPlayerId: null, endsAt: new Date(end).toISOString() }

test('商会首价允许整包起拍价，截拍瞬间禁投', () => {
  assert.equal(minimumBid(lot), 16000)
  assert.equal(canBid(lot, '甲', 15999, end - 1), false)
  assert.equal(canBid(lot, '甲', 16000, end - 1), true)
  assert.equal(countdown(lot.endsAt, end - 1), '00:00:01')
  assert.equal(canBid(lot, '甲', 16000, end), false)
  assert.equal(countdown(lot.endsAt, end), '')
})

test('玩家拍品刷新后按最新整数价校验，卖家和领先者不重复竞拍', () => {
  const updated = { ...lot, sellerPlayerId: '甲', highestBidderId: '乙', currentPrice: 18000 }
  assert.equal(minimumBid(updated), 18500)
  for (const value of [18000, 18001, 18501, 18500.1, Number.MAX_SAFE_INTEGER + 1]) assert.equal(canBid(updated, '丙', value, end - 1), false)
  for (const player of ['甲', '乙']) assert.equal(canBid(updated, player, 18500, end - 1), false)
  assert.equal(canBid(updated, '丙', 18500, end - 1), true)
  assert.equal(validAmount(49, 48), false)
})

test('档位跨区、非整档首价和刷新后的手动追价', () => {
  assert.deepEqual(bidSteps(30000, 16000), { '÷2': 16000, '−': 29500, '+': 31000, '×2': 60000 })
  assert.equal(bidSteps(2, 1)['−'], 1)
  assert.equal(bidSteps(16000, 19000)['+'], 19000)
  const opening = { ...lot, startingPrice: 18499, currentPrice: 18499 }
  assert.equal(canBid(opening, '甲', 18499, end - 1), true)
  assert.equal(canBid(opening, '甲', 18501, end - 1), false)
  assert.equal(minimumBid({ ...opening, highestBidderId: '乙' }), 19000)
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
