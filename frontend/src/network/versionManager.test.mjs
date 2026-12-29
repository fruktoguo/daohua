import '../../test-loader.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const {
  _resetVersionStateForTest, checkVersionFromApi, installChunkLoadErrorWatcher, startVersionWatcher,
} = await import('./versionManager.ts')

function browser(t, replies = []) {
  const previous = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch }
  const calls = []
  const timers = new Map()
  let now = 100_000
  let id = 0
  const window = Object.assign(new EventTarget(), {
    location: { origin: 'http://localhost' },
    setInterval(fn, delay) { timers.set(++id, { fn, delay }); return id },
    clearInterval(key) { timers.delete(key) },
    setTimeout(fn, delay) { timers.set(++id, { fn, delay }); return id },
  })
  const document = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const fetch = async (url, init) => {
    calls.push({ url, tag: init.headers['If-None-Match'], credentials: init.credentials, cache: init.cache })
    return replies.shift() ?? new Response(null, { status: 304 })
  }
  Object.assign(globalThis, { window, document, fetch })
  t.mock.method(Date, 'now', () => now)
  _resetVersionStateForTest()
  t.after(() => { _resetVersionStateForTest(); Object.assign(globalThis, previous) })
  return {
    calls, timers, window, next() { now += 45_000 },
    visible(value) {
      document.visibilityState = value ? 'visible' : 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    },
  }
}

test('只用已解码的版本确认 ETag，无标签的新正文使旧验证器失效，公开探针不带 Cookie', async t => {
  const env = browser(t, [
    new Response('{', { headers: { ETag: '"broken"' } }),
    Response.json({ version: 'dev' }, { headers: { ETag: '"ok"' } }),
    Response.json({ version: 'unknown' }, { headers: { ETag: '"other"' } }),
    new Response(null, { status: 304 }),
    Response.json({ version: 'dev' }),
    new Response(null, { status: 500 }),
  ])
  for (let i = 0; i < 6; i++) {
    await checkVersionFromApi()
    await checkVersionFromApi()
    env.next()
  }
  assert.deepEqual(env.calls.map(call => call.tag), [undefined, undefined, '"ok"', '"ok"', '"ok"', undefined])
  assert.ok(env.calls.every(call => call.url.endsWith('/api/v1/version') && call.credentials === 'omit' && call.cache === 'no-store'))
})

test('隐藏启动、失焦和关闭后不保留版本探针，恢复时只启一个计时器', t => {
  const env = browser(t)
  const dispose = startVersionWatcher()
  env.window.dispatchEvent(new Event('focus'))
  assert.equal(env.calls.length, 0)
  assert.equal(env.timers.size, 0)
  env.visible(true)
  env.visible(true)
  env.window.dispatchEvent(new Event('focus'))
  assert.equal(env.calls.length, 1)
  assert.deepEqual([...env.timers.values()].map(timer => timer.delay), [45_000])
  env.visible(false)
  assert.equal(env.timers.size, 0)
  env.next()
  env.visible(true)
  assert.equal(env.calls.length, 2)
  dispose()
  env.next()
  env.visible(true)
  assert.equal(env.timers.size, 0)
  assert.equal(env.calls.length, 2)
})

test('禁用会话存储时不自动反复刷新，动态分包错误交给顶层错误边界', t => {
  const env = browser(t)
  t.mock.method(console, 'warn', () => {})
  Object.defineProperty(env.window, 'sessionStorage', { get() { throw new Error('存储被禁用') } })
  let stopped = 0
  env.window.addEventListener('daohua:version-circuit-broken', () => stopped++)
  installChunkLoadErrorWatcher()
  const error = new Event('vite:preloadError', { cancelable: true })
  env.window.dispatchEvent(error)
  assert.equal(error.defaultPrevented, false)
  assert.equal(stopped, 1)
  assert.equal(env.timers.size, 0)
})
