import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { rm } from 'node:fs/promises'
import { build } from 'esbuild'

const tempOut = path.join(tmpdir(), `daohua-ops-ui-test-${Date.now()}.mjs`)

await build({
  stdin: {
    resolveDir: path.resolve('frontend/src/ops'),
    contents: "export * from './opsUi.tsx'; export { createHarness } from 'react'",
  },
  bundle: true,
  format: 'esm',
  outfile: tempOut,
  logLevel: 'error',
  jsx: 'automatic',
  plugins: [
    {
      name: 'minimal-react-hook-harness',
      setup(b) {
        b.onResolve({ filter: /^react(\/jsx-runtime)?$/ }, args => ({
          path: args.path,
          namespace: 'mock-react',
        }))
        b.onLoad({ filter: /.*/, namespace: 'mock-react' }, args => {
          if (args.path.endsWith('jsx-runtime')) {
            return {
              contents: `
                export const jsx = (type, props) => ({ type, props });
                export const jsxs = jsx;
                export const Fragment = Symbol.for('react.fragment');
              `,
              loader: 'js',
            }
          }
          return {
            contents: `
              export function createHarness(renderHook) {
                const states = [];
                const refs = [];
                const memos = [];
                const effects = [];
                let cursor = { state: 0, ref: 0, memo: 0, effect: 0 };
                let latest;
                let unmounted = false;

                function depsSame(a, b) {
                  if (!a || !b || a.length !== b.length) return false;
                  for (let i = 0; i < a.length; i++) {
                    if (!Object.is(a[i], b[i])) return false;
                  }
                  return true;
                }

                function flushRender() {
                  if (unmounted) return;
                  cursor = { state: 0, ref: 0, memo: 0, effect: 0 };
                  globalThis.__activeHarness = api;
                  latest = renderHook();
                  globalThis.__activeHarness = null;
                  for (const slot of effects) {
                    if (slot.pending) {
                      slot.pending = false;
                      if (typeof slot.cleanup === 'function') slot.cleanup();
                      slot.cleanup = slot.fn() || null;
                    }
                  }
                }

                const api = {
                  useState(initial) {
                    const idx = cursor.state++;
                    if (!(idx in states)) {
                      states[idx] = typeof initial === 'function' ? initial() : initial;
                    }
                    const setState = next => {
                      if (unmounted) return;
                      const val = typeof next === 'function' ? next(states[idx]) : next;
                      if (!Object.is(states[idx], val)) {
                        states[idx] = val;
                        flushRender();
                      }
                    };
                    return [states[idx], setState];
                  },
                  useRef(initial) {
                    const idx = cursor.ref++;
                    if (!(idx in refs)) refs[idx] = { current: initial };
                    return refs[idx];
                  },
                  useCallback(fn, deps) {
                    const idx = cursor.memo++;
                    const prev = memos[idx];
                    if (prev && depsSame(prev.deps, deps)) return prev.fn;
                    memos[idx] = { fn, deps };
                    return fn;
                  },
                  useEffect(fn, deps) {
                    const idx = cursor.effect++;
                    const prev = effects[idx];
                    if (!prev) {
                      effects[idx] = { fn, deps, cleanup: null, pending: true };
                    } else if (!depsSame(prev.deps, deps)) {
                      prev.fn = fn;
                      prev.deps = deps;
                      prev.pending = true;
                    }
                  },
                  rerender() {
                    flushRender();
                  },
                  unmount() {
                    unmounted = true;
                    for (const slot of effects) {
                      if (typeof slot?.cleanup === 'function') slot.cleanup();
                    }
                  },
                  current() {
                    return latest;
                  },
                };
                flushRender();
                return api;
              }
              export const useState = (...a) => globalThis.__activeHarness.useState(...a);
              export const useRef = (...a) => globalThis.__activeHarness.useRef(...a);
              export const useCallback = (...a) => globalThis.__activeHarness.useCallback(...a);
              export const useEffect = (...a) => globalThis.__activeHarness.useEffect(...a);
              export default { createHarness };
            `,
            loader: 'js',
          }
        })
      },
    },
  ],
})

const opsUiMod = await import(pathToFileURL(tempOut).href)
await rm(tempOut, { force: true })

test('概览首屏使用验证响应，重绘不重复取数，手动重试仍刷新', async () => {
  const first = { sessions: 1 }
  let reads = 0
  const hook = opsUiMod.createHarness(() =>
    opsUiMod.useOpsData(async () => ({ sessions: 1 + ++reads }), [], 0, first))
  try {
    hook.rerender()
    assert.equal(hook.current().data, first)
    assert.equal(hook.current().loading, false)
    assert.equal(reads, 0)
    hook.current().reload()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(reads, 1)
    assert.equal(hook.current().data.sessions, 2)
  } finally {
    hook.unmount()
  }
})

test('useOpsData: 慢请求跨过轮询周期不会自我 abort 活锁，后台隐藏时跳过轮询且手动 reload 可正常中止旧请求', async () => {
  const intervals = new Map()
  let nextTimerId = 1
  const listeners = new Map()
  let visibility = 'visible'

  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  globalThis.window = {
    setInterval(fn) {
      const id = nextTimerId++
      intervals.set(id, fn)
      return id
    },
    clearInterval(id) {
      intervals.delete(id)
    },
  }
  globalThis.document = {
    get visibilityState() {
      return visibility
    },
    addEventListener(type, fn) {
      listeners.set(type, fn)
    },
    removeEventListener(type) {
      listeners.delete(type)
    },
  }

  try {
    const calls = []
    // 借由 useOpsData 内部已绑定的 mock-react 创建轻量 hook 驱动器
    const states = []
    const refs = []
    const memos = []
    const effects = []
    let cursor = { state: 0, ref: 0, memo: 0, effect: 0 }
    let latest = null
    const depsSame = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
    const render = () => {
      cursor = { state: 0, ref: 0, memo: 0, effect: 0 }
      globalThis.__activeHarness = {
        useState(init) {
          const i = cursor.state++
          if (!(i in states)) states[i] = typeof init === 'function' ? init() : init
          return [
            states[i],
            next => {
              const v = typeof next === 'function' ? next(states[i]) : next
              if (!Object.is(states[i], v)) {
                states[i] = v
                render()
              }
            },
          ]
        },
        useRef(init) {
          const i = cursor.ref++
          if (!(i in refs)) refs[i] = { current: init }
          return refs[i]
        },
        useCallback(fn, deps) {
          const i = cursor.memo++
          if (memos[i] && depsSame(memos[i].deps, deps)) return memos[i].fn
          memos[i] = { fn, deps }
          return fn
        },
        useEffect(fn, deps) {
          const i = cursor.effect++
          if (!effects[i]) effects[i] = { fn, deps, cleanup: null, pending: true }
          else if (!depsSame(effects[i].deps, deps)) {
            effects[i].fn = fn
            effects[i].deps = deps
            effects[i].pending = true
          }
        },
      }
      latest = opsUiMod.useOpsData(
        signal =>
          new Promise((resolve, reject) => {
            const entry = { signal, resolve, reject, aborted: false }
            signal.addEventListener('abort', () => {
              entry.aborted = true
              reject(new Error('aborted'))
            })
            calls.push(entry)
          }),
        [],
        3000,
      )
      globalThis.__activeHarness = null
      for (const slot of effects) {
        if (slot.pending) {
          slot.pending = false
          if (slot.cleanup) slot.cleanup()
          slot.cleanup = slot.fn() || null
        }
      }
    }

    render()
    assert.equal(calls.length, 1, '首次挂载发起第 1 次请求')
    assert.equal(latest.loading, true)

    // 第 1 次请求仍在途时，3s 轮询触发：不得 abort 在途慢请求，也不得重复并发堆积
    for (const tick of intervals.values()) tick()
    assert.equal(calls.length, 1)
    assert.equal(calls[0].aborted, false)

    // 慢请求正常完成
    calls[0].resolve({ ok: 1 })
    await new Promise(r => setTimeout(r, 0))
    assert.deepEqual(latest.data, { ok: 1 })
    assert.equal(latest.loading, false)

    // 后台隐藏态：轮询应跳过
    visibility = 'hidden'
    for (const tick of intervals.values()) tick()
    assert.equal(calls.length, 1)

    // 回到前台：visibilitychange 立即补拉第 2 次请求
    visibility = 'visible'
    listeners.get('visibilitychange')?.()
    assert.equal(calls.length, 2)

    // 手动 reload() 仍强制中止在途第 2 次请求并发起第 3 次请求
    latest.reload()
    assert.equal(calls.length, 3)
    assert.equal(calls[1].aborted, true)

    for (const slot of effects) slot.cleanup?.()
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDocument
  }
})

test('Ops 与引导/帮助样式防退化：无低对比度硬编码 #6fc9a8，且局部按钮 :hover 具备 :not(:disabled) 门控', () => {
  const redeemSrc = fs.readFileSync(path.resolve(process.cwd(), 'frontend/src/ops/views/RedeemView.tsx'), 'utf8')
  assert.equal(redeemSrc.includes('#6fc9a8'), false, 'RedeemView 不得硬编码浅色主题低对比度色值 #6fc9a8')
  assert.ok(redeemSrc.includes('ops-notice-text'))

  const tutorialCss = fs.readFileSync(path.resolve(process.cwd(), 'frontend/src/styles/tutorial.css'), 'utf8')
  assert.equal(/\.tutorial-btn(?:--primary)?:hover(?!:not\(:disabled\))/.test(tutorialCss), false)

  const helpCss = fs.readFileSync(path.resolve(process.cwd(), 'frontend/src/styles/help.css'), 'utf8')
  assert.equal(/\.help-(?:jump-btn|btn--secondary|btn--primary):hover(?!:not\(:disabled\))/.test(helpCss), false)
})
