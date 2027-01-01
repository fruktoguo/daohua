import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import * as jsx from 'react/jsx-runtime'

// 只挂载商店页，手动投递真实购买回调；网络、余额、货架三条通道可独立推进。
const { code } = transformSync(readFileSync(new URL('./ShopPage.tsx', import.meta.url), 'utf8'), {
  loader: 'tsx', jsx: 'automatic', format: 'cjs',
})
const offer = { offerId: 'shop.open', itemId: 'item.stone', dailyLimit: null, unitPrice: 1000 }
function mountShop(window, sendCommand) {
  let index = 0
  const slots = []
  const update = (value, prev) => typeof value === 'function' ? value(prev) : value
  const hooks = {
    memo: fn => fn,
    useState(initial) {
      const i = index++
      if (!(i in slots)) slots[i] = update(initial)
      return [slots[i], next => { slots[i] = update(next, slots[i]) }]
    },
    useRef: initial => hooks.useState(() => ({ current: initial }))[0],
    useMemo(factory, deps) {
      const ref = hooks.useRef()
      if (!ref.current || deps.some((d, i) => d !== ref.current.deps[i])) ref.current = { deps, value: factory() }
      return ref.current.value
    },
    useCallback: (fn, deps) => hooks.useMemo(() => fn, deps),
    useEffect(effect, deps) {
      const previous = hooks.useRef()
      hooks.useMemo(() => { previous.current?.(); previous.current = effect() }, deps)
    },
  }
  const store = { playerId: 'a', items: [], inventory: [{ itemId: 'item.gongde', amount: 5000 }] }
  const modules = {
    react: hooks, 'react/jsx-runtime': jsx,
    '../game/gameStore': { useGameStore: selector => selector(store) },
    '../game/format': { formatNumber: String },
    '../i18n': { useT: () => key => key },
    '../network/protocol': { createRequestId: () => crypto.randomUUID() },
    '../network/gameClient': { gameClient: { sendCommand } },
    '../network/apiClient': { fetchShopState: async () => ({ offers: [offer] }) },
    '../network/sessionState': { getSessionGeneration: () => store.playerId },
  }
  const mod = { exports: {} }
  compileFunction(code, ['require', 'module', 'window'])(name => modules[name] ?? {}, mod, window)
  const render = () => { index = 0; return mod.exports.ShopPage().props.children }
  return {
    store,
    async open() {
      render()
      await Promise.resolve()
      render()[1].props.children.props.children[0].props.onSelect(offer)
    },
    dialog: () => render().at(-1).props,
    refresh: () => render()[0].props.children.at(-1).props.children.at(-1).props.onClick(),
  }
}

test('商店购买只按本次回执解锁：2.5 秒、钱包变动、货架刷新及切号前的旧回执不能结清新单', async () => {
  const commands = [], timers = []
  const shop = mountShop({ setTimeout: fn => timers.push(fn), clearTimeout() {} }, (_, __, ___, reply) => {
    commands.push(reply)
    return true
  })
  await shop.open()
  const first = shop.dialog().onConfirm(offer, 1)
  timers.forEach(tick => tick())
  shop.store.inventory[0].amount += 1
  shop.refresh()
  await Promise.resolve()
  assert.equal(shop.dialog().pending, true)
  await shop.dialog().onConfirm(offer, 1)
  assert.equal(commands.length, 1)
  shop.store.playerId = 'b'
  await shop.open()
  const second = shop.dialog().onConfirm(offer, 1)
  commands[0](true, 'OK')
  await first
  assert.equal(shop.dialog().pending, true)
  commands[1](false, 'SHOP_LIMIT_REACHED')
  await second
  assert.equal(shop.dialog().pending, false)
  assert.equal(shop.dialog().open, true)
})

test('商店未决购买按角色、商品、数量复用原请求号，断线、重载和发送失败不丢失，确认后允许新单', async () => {
  const saved = new Map(), ids = []
  const window = { sessionStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) } }
  const results = [[false], [false, 'MESSAGE_FAILED'], null, [false, 'INSUFFICIENT_RESOURCE'], [true, 'IDEMPOTENT_REPLAY'], [true, 'OK']]
  const send = (command, body, version, reply, id) => {
    assert.equal(command, 'shop.buy')
    ids.push(id)
    const result = results.shift()
    if (!result) return false
    reply(...result)
    return true
  }
  let shop = mountShop(window, send)
  await shop.open()
  await shop.dialog().onConfirm(offer, 2)
  assert.equal(shop.dialog().pending, false)
  shop = mountShop(window, send)
  await shop.open()
  for (const n of [2, 2, 1, 2]) await shop.dialog().onConfirm(offer, n)
  assert.equal(shop.dialog().open, false)
  await shop.open()
  await shop.dialog().onConfirm(offer, 2)
  assert.ok(ids[0])
  assert.deepEqual([ids[1], ids[2], ids[4]], [ids[0], ids[0], ids[0]])
  assert.notEqual(ids[3], ids[0])
  assert.notEqual(ids[5], ids[0])
  assert.equal(saved.size, 0)
})
