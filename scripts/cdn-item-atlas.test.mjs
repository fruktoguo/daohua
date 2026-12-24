import test from 'node:test'
import assert from 'node:assert/strict'
import { planPages, manifestEntries, packItemPages } from './cdn-item-atlas.mjs'

test('增删仅填空槽，不挤移后页，功法与装备不混页', () => {
  const items = Array.from({ length: 32 }, (_, i) => ({ key: `item:equipment.sword-${100 + i}` }))
  const first = planPages(items, {})
  const previous = Object.fromEntries(first.map(([key, slots]) => [key, { slots }]))
  const next = planPages([{ key: 'item:equipment.axe' }, { key: 'item:ability.a' }, ...items.slice(1)], previous)
  assert.deepEqual(next[1], first[1])
  assert.equal(next[0][1][0], 'item:equipment.axe')
  assert.deepEqual(next[0][1].slice(1), first[0][1].slice(1))
  assert.equal(next[2][1][0], 'item:ability.a')
  assert.equal(planPages(items.slice(16), previous).length, 1)
})

test('同页清单共享物理地址，变更仅重编对应页，标清单图不参与拼图', () => {
  const items = Array.from({ length: 17 }, (_, i) => ({
    key: `item:ability.test-${100 + i}`, tier: 3, sha256: `${i}`,
    abs: 'frontend/src/assets/items/ability.heavy-slash.webp',
  }))
  const small = { key: 'item:item.small', tier: 1 }
  const names = new Set([...items, small].map(item => item.key.slice(5)))
  const [single, a, b] = packItemPages([...items, small], {}, names)
  assert.equal(single, small)
  const lock = { [a.key]: { ...a, url: '/a.webp' }, [b.key]: { ...b, url: '/b.webp' } }
  const entries = manifestEntries(lock)
  assert.equal(entries[items[15].key], '/a.webp#dh-slot-15')
  assert.equal(entries[items[16].key], '/b.webp#dh-slot-0')
  items[0].sha256 = '已替换'
  items[0].abs = 'frontend/src/assets/items/ability.tide.webp'
  const [changed, reused] = packItemPages(items, lock, names)
  assert.notEqual(changed.sha256, a.sha256)
  assert.equal(reused.sha256, b.sha256)
  assert.equal(reused.bytes, undefined)
})
