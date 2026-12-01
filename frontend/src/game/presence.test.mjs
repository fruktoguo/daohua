import test from 'node:test'
import assert from 'node:assert/strict'
import { resolvePlayerPresenceStatus } from './presence.ts'

test('resolvePlayerPresenceStatus 在线位永远优先', () => {
  assert.equal(resolvePlayerPresenceStatus({ online: true, presenceStatus: 'offline' }, 2000), 'online')
  assert.equal(resolvePlayerPresenceStatus({ online: true, presenceStatus: 'idle' }, 2000), 'online')
})

test('resolvePlayerPresenceStatus 挂机按服务端截止时间翻转，不硬编码阈值', () => {
  const fields = { online: false, presenceStatus: 'idle', offlineIdleDeadlineUnixMilliseconds: 10_000 }
  assert.equal(resolvePlayerPresenceStatus(fields, 9_999), 'idle')
  assert.equal(resolvePlayerPresenceStatus(fields, 10_000), 'offline')
  // 即使服务端未来把上限调为任意值，只要截止时间未达仍是挂机。
  const extended = { ...fields, offlineIdleDeadlineUnixMilliseconds: 72 * 3600 * 1000 }
  assert.equal(resolvePlayerPresenceStatus(extended, 48 * 3600 * 1000), 'idle')
})

test('resolvePlayerPresenceStatus 缺失截止时间时保守沿用服务端快照态', () => {
  assert.equal(resolvePlayerPresenceStatus({ online: false, presenceStatus: 'idle' }, Number.MAX_SAFE_INTEGER), 'idle')
  assert.equal(resolvePlayerPresenceStatus({ online: false, presenceStatus: 'offline' }, 0), 'offline')
  assert.equal(resolvePlayerPresenceStatus({ online: false }, 0), 'offline')
})
