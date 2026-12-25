import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const { crossedMilestones } = await import('./realmMilestones.ts')

test('首帧、未晋升和普通小层不触发破境指引', () => {
  for (const [from, to] of [[undefined, 43], [43, 43], [43, 42], [43, 44]]) {
    assert.deepEqual(crossedMilestones(from, to), [])
  }
})

test('跨级按序覆盖各关口，渡劫与真正进入金丹分开提示', () => {
  assert.deepEqual(crossedMilestones(17, 78).map(m => m.level), [18, 19, 30, 31, 42, 43, 54, 55, 66, 67, 78])
  assert.deepEqual(crossedMilestones(41, 42)[0].tips, ['tribulation'])
  assert.deepEqual(crossedMilestones(42, 43)[0].tips, ['conversion', 'artifact', 'reserve'])
})
