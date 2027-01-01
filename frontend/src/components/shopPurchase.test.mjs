import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import * as jsx from 'react/jsx-runtime'

// 只挂载商店页，手动投递真实购买回调；网络、余额、货架三条通道可独立推进。
const compile = file => compileFunction(transformSync(readFileSync(new URL(file, import.meta.url), 'utf8'), {
  loader: 'tsx', jsx: 'automatic', format: 'cjs',
}).code, ['require', 'module', 'window'])
const shopModule = compile('./ShopPage.tsx')
const selectorModule = compile('./QuantitySelector.tsx')
const offer = { offerId: 'shop.open', itemId: 'item.stone', dailyLimit: null, unitPrice: 1000 }
function mountShop(window, sendCommand) {
  let index = 0
  const slots = []
  const update = (value, prev) => typeof value === 'function' ? value(prev) : value
  const hooks = {
    memo: fn => fn,
    useId: () => 'shop',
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
    '../game/ids': { resolveCatalogItemMetadata: () => ({ label: '觉醒石' }) },
    '../i18n': { useT: () => key => key },
    '../network/protocol': { createRequestId: () => crypto.randomUUID() },
    '../network/gameClient': { gameClient: { sendCommand } },
    '../network/apiClient': { fetchShopState: async () => ({ offers: [offer] }) },
    '../network/sessionState': { getSessionGeneration: () => store.playerId },
  }
  const mod = { exports: {} }, selector = { exports: {} }
  const require = name => modules[name] ?? {}
  selectorModule(require, selector, window)
  modules['./QuantitySelector'] = selector.exports
  shopModule(require, mod, window)
  const render = () => { index = 0; return mod.exports.ShopPage().props.children }
  return {
    store,
    async open() {
      render()
      await Promise.resolve()
      render()[1].props.children.props.children[0].props.onSelect(offer)
    },
    dialog: () => render().at(-1).props,
    controls() {
      const dialog = render().at(-1)
      const [, , details, actions] = dialog.type(dialog.props).props.children.props.children
      const selector = details.props.children[1].props.children[1]
      const input = selector.type(selector.props).props.children.find(child => child?.type === 'input')
      return { input: input.props, confirm: actions.props.children[1].props }
    },
    refresh: () => render()[0].props.children.at(-1).props.children.at(-1).props.onClick(),
  }
}

test('商店重挂后手输原未决数量，功德不足或输入无效时失焦不能改成较小的新订单', async () => {
  const saved = new Map(), sent = []
  const window = { sessionStorage: { getItem: k => saved.get(k), setItem: (k, v) => saved.set(k, v), removeItem: k => saved.delete(k) } }
  const send = (_, payload, __, reply, id) => {
    sent.push([payload.quantity, id]); reply(false); return true
  }
  let shop = mountShop(window, send)
  await shop.open()
  await shop.dialog().onConfirm(offer, 4)
  shop = mountShop(window, send)
  shop.store.inventory[0].amount = 1000
  await shop.open()
  for (const n of [0, 4]) {
    const event = { currentTarget: { value: String(n), valueAsNumber: n } }
    shop.controls().input.onFocus()
    shop.controls().input.onChange(event)
    shop.controls().input.onBlur(event)
    const { input, confirm } = shop.controls()
    assert.equal(input.value, String(n))
    assert.equal(confirm.disabled, true)
    if (n === 4) assert.equal(confirm.children, 'shop.insufficient')
  }
  shop.store.inventory[0].amount = 5000
  const { confirm } = shop.controls()
  assert.equal(confirm.disabled, false)
  confirm.onClick()
  assert.equal(sent.length, 2)
  assert.deepEqual(sent[1], sent[0])
})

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
