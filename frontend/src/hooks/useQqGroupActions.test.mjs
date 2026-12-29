import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

test('群号复制和客户端唤起各自反馈真实结果，离开页面后不再追加提示', async t => {
  const React = createRequire(import.meta.url)('react')
  let mount
  t.mock.method(React, 'useRef', current => ({ current }))
  t.mock.method(React, 'useEffect', setup => { mount = setup })
  t.mock.method(React, 'useCallback', fn => fn)
  const { useQqGroupActions } = await import('./useQqGroupActions.ts')
  const { getT } = await import('../i18n/index.ts')
  const { useGameStore } = await import('../game/gameStore.ts')
  const { handleCopyQqOnly, handleOpenQq } = useQqGroupActions(getT())
  const queued = new Set()
  const nodes = new Set()
  let copied = false
  let opened = false
  for (const [name, value] of Object.entries({
    navigator: { userAgent: 'mobile' },
    HTMLElement: class {},
    HTMLInputElement: class {},
    HTMLTextAreaElement: class {},
    window: {
      setTimeout: fn => { queued.add(fn); return fn },
      clearTimeout: fn => queued.delete(fn),
    },
    document: {
      getSelection: () => null,
      visibilityState: 'visible',
      body: { appendChild: node => nodes.add(node) },
      createElement: () => ({
        style: {}, select() {}, setSelectionRange() {},
        click() { if (!opened) throw Error('浏览器拦截') },
        remove() { nodes.delete(this) },
      }),
      execCommand: () => copied,
    },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous)
      else delete globalThis[name]
    })
  }
  const notice = async action => {
    useGameStore.getState().setNotice(null)
    await action()
    for (const fn of [...queued]) fn()
    queued.clear()
    assert.equal(nodes.size, 0)
    return useGameStore.getState().notice
  }
  const unmount = mount()
  assert.match(await notice(handleCopyQqOnly), /复制失败/)
  assert.match(await notice(handleOpenQq), /手动搜索/)
  copied = true
  assert.match(await notice(handleCopyQqOnly), /已复制/)
  assert.match(await notice(handleOpenQq), /已拦截.*已复制/)
  opened = true
  assert.match(await notice(handleOpenQq), /粘贴群号/)
  document.visibilityState = 'hidden'
  assert.equal(await notice(handleOpenQq), null)
  document.visibilityState = 'visible'
  await handleOpenQq()
  const pending = handleCopyQqOnly()
  unmount()
  await pending
  assert.equal(queued.size, 0)
  const cleanup = mount()
  assert.match(await notice(handleCopyQqOnly), /已复制/)
  cleanup()
})
