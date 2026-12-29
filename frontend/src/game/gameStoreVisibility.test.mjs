import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'

test('隐藏面板解除游戏订阅，保留含 undefined 的快照，重新显示时同步读取最新值', async t => {
  // 用真实 Zustand 状态驱动同一 Hook 实例，只模拟 React 按订阅函数身份切换监听的时序。
  const React = createRequire(import.meta.url)('react')
  let ref, subscribed, unsubscribe
  const notify = t.mock.fn()
  t.mock.method(React, 'useRef', initial => ref ??= { current: initial })
  t.mock.method(React, 'useSyncExternalStore', (subscribe, read) => {
    if (subscribed !== subscribe) {
      unsubscribe?.()
      subscribed = subscribe
      unsubscribe = subscribe(notify)
    }
    return read()
  })
  const { useGameStore, useGameStoreWhenVisible } = await import('./gameStore.ts')
  const initial = useGameStore.getState().noticeSeq
  t.after(() => {
    unsubscribe?.()
    useGameStore.setState({ noticeSeq: initial })
  })
  const select = t.mock.fn(state => state.noticeSeq === initial ? undefined : state.noticeSeq)
  const render = hidden => useGameStoreWhenVisible(hidden, select)

  assert.equal(render(true), undefined)
  useGameStore.setState({ noticeSeq: initial + 1 })
  assert.equal(render(true), undefined)
  assert.equal(select.mock.callCount(), 1)
  assert.equal(notify.mock.callCount(), 0)

  assert.equal(render(false), initial + 1)
  useGameStore.setState({ noticeSeq: initial + 2 })
  assert.equal(notify.mock.callCount(), 1)
  assert.equal(render(false), initial + 2)
  assert.equal(render(true), initial + 2)
  useGameStore.setState({ noticeSeq: initial + 3 })
  assert.equal(render(true), initial + 2)
  assert.equal(select.mock.callCount(), 3)
  assert.equal(notify.mock.callCount(), 1)
  assert.equal(render(false), initial + 3)
  assert.equal(select.mock.callCount(), 4)

  // 战斗页隐藏必须清空动态快照，不能因空值、零值或布尔值被当成「留用旧值」。
  for (const frozen of [null, 0, false]) {
    assert.equal(useGameStoreWhenVisible(true, select, frozen), frozen)
  }
  assert.equal(select.mock.callCount(), 4)
  useGameStore.setState({ noticeSeq: initial + 4 })
  assert.equal(notify.mock.callCount(), 1)
  assert.equal(render(false), initial + 4)
})
