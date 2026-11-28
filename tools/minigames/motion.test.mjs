import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createMotion } from './motion.mjs'

const rect = { left: 14, top: 20, width: 260, height: 220 }

/** 用可中断的 Animation.finished 检查时序；实际坐标、绘制和点击另由浏览器验证。 */
function fixture() {
  const animations = []
  const timers = new Set()
  const media = Object.assign(new EventTarget(), { matches: false })
  const view = Object.assign(new EventTarget(), {
    setTimeout(callback) { timers.add(callback); return callback },
    clearTimeout(callback) { timers.delete(callback) },
    matchMedia: () => media,
    ResizeObserver: class {
      constructor(change) { this.change = change }
      observe() {}
      disconnect() {}
    },
  })
  const doc = Object.assign(new EventTarget(), { defaultView: view, hidden: false, createElement })

  function createElement() {
    const node = Object.assign(new EventTarget(), {
      ownerDocument: doc, clientWidth: rect.width, clientHeight: rect.height,
      children: [], style: {}, setAttribute() {}, getBoundingClientRect: () => rect,
      append(child) { child.parent = node; node.children.push(child) },
      remove() { node.parent.children = node.parent.children.filter(child => child !== node) },
      animate() {
        const { promise: finished, resolve: finish, reject } = Promise.withResolvers()
        const animation = { finished, finish, cancel: () => reject(new DOMException('已取消', 'AbortError')) }
        animations.push(animation)
        return animation
      },
    })
    return node
  }
  const field = createElement()
  const motion = createMotion(field)
  return { motion, field, doc, media, animations, timers }
}

test('滚动中断一整批飞行和延时，后续批次仍可完整播放', async () => {
  const { motion, field, doc, animations, timers } = fixture()
  const [layer] = field.children
  try {
    let applied = 0
    const action = motion.run(async fx => {
      await Promise.all([
        fx.fly(doc.createElement(), rect, rect, { delay: 80 }),
        fx.wait(60_000),
      ])
      assert.equal(fx.cancelled, true)
      await fx.fly(doc.createElement(), rect, rect)
      if (!motion.disposed) applied++
    })
    assert.equal(layer.children.length, 1)
    assert.equal(timers.size, 1)
    field.dispatchEvent(new Event('scroll'))
    await action
    assert.equal(applied, 1)
    assert.equal(animations.length, 1)
    assert.equal(layer.children.length, 0)
    assert.equal(timers.size, 0)

    const next = motion.run(fx => fx.fly(doc.createElement(), rect, rect))
    assert.equal(layer.children.length, 1)
    animations[1].finish()
    await next
    assert.equal(layer.children.length, 0)
  } finally {
    motion.dispose()
  }
})

test('启用减少动态效果时收束当局，重开丢弃旧局且不影响新局', async () => {
  const { motion, field, doc, media, animations } = fixture()
  let continueTurn = 0
  const drive = scope => scope.run(async fx => {
    await fx.fly(doc.createElement(), rect, rect)
    if (!scope.disposed) continueTurn++
  })
  const action = drive(motion)
  media.matches = true
  media.dispatchEvent(new Event('change'))
  await action
  await drive(motion)
  assert.equal(animations.length, 1)
  assert.equal(continueTurn, 2)

  media.matches = false
  const oldRound = drive(motion)
  motion.dispose()
  assert.equal(field.children.length, 0)
  const newMotion = createMotion(field)
  try {
    const newRound = drive(newMotion)
    await oldRound
    assert.equal(continueTurn, 2)
    assert.equal(field.children[0].children.length, 1)
    animations[2].finish()
    await newRound
    assert.equal(continueTurn, 3)
    assert.equal(field.children[0].children.length, 0)
  } finally {
    newMotion.dispose()
  }
})
