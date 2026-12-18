import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
const { canEnter, schedule, standings, startTime, watchable, liveStream } = await import('./arenaModel.ts')

test('直播跨局增量保留上一局所有事件，游标包含已完赛小局', () => {
  const previous = { games: [{ events: [1, 2] }] }
  const next = liveStream.merge(previous, { games: [{ events: [3], winner: 'a' }, { events: [4] }] })
  assert.equal(liveStream.cursor(next), 4)
  assert.deepEqual(next.games, [{ events: [1, 2, 3], winner: 'a' }, { events: [4] }])
})

test('报名按北京时间周一或比赛当日开放，18 点整截止', () => {
  for (const [realm, date] of [[true, '2026-12-19'], [false, '2026-12-20']]) {
    const cutoffMs = Date.parse(`${date}T18:00:00+08:00`)
    const open = Date.parse(`${realm ? date : '2026-12-14'}T00:00:00+08:00`)
    const entry = { realm, cutoffMs }
    assert.equal(canEnter(entry, open - 1), false)
    assert.equal(canEnter(entry, open), true)
    assert.equal(canEnter(entry, cutoffMs - 1), true)
    assert.equal(canEnter(entry, cutoffMs), false)
    assert.equal(startTime(cutoffMs), '18:00')
  }
})

test('双报名的个人赛程涵盖双方签位，切场仅可进入已开赛的真实对阵', () => {
  const cups = [{ matches: [
    { a: 'a', b: 'b', startMs: 4 }, { a: 'b', b: 'c', startMs: 3, live: true },
    { a: 'a', b: '', startMs: 1, winner: 'a' },
  ] }, { matches: [{ a: 'c', b: 'a', startMs: 2, winner: 'c' }, { a: 'a', b: 'd', startMs: 3, live: true }] }]
  const mine = schedule(cups, 'a').map(f => f.match)
  assert.deepEqual(mine.map(m => m.startMs), [1, 2, 3, 4])
  assert.deepEqual(mine.filter(watchable).map(m => m.startMs), [2, 3])
})

test('并列第三不被覆写，未公布名次者不提前排位', () => {
  const players = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id }))
  const places = { a: 3, b: 2, c: 1, d: 3 }
  assert.deepEqual(standings({ players, places }).map(p => p.id), ['c', 'b', 'a', 'd'])
})
