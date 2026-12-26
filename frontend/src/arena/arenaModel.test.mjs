import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
const { entryRequest, schedule, standings, startTime, watchable, liveStream, profileQuery, spotlight } = await import('./arenaModel.ts')
const { buildDraw, swissTable } = await import('./arenaBracket.ts')

test('关闭自动参赛不撤销本届，更新备份不覆盖长期设置', () => {
  const entry = { realm: true, date: '2026-12-19', auto: true, presetId: 'a', enrolled: true }
  const settings = entryRequest(entry, { kind: 'entry', auto: false, presetId: 'b' })
  assert.equal(settings.path, '/api/v1/arena/entry')
  assert.deepEqual(JSON.parse(settings.body), { realm: true, date: entry.date, auto: false, presetId: 'b' })
  const backup = entryRequest(entry, { kind: 'backup', presetId: '' })
  assert.equal(backup.path, '/api/v1/arena/backup')
  assert.deepEqual(JSON.parse(backup.body), { realm: true, date: entry.date, presetId: '' })
})

test('角色卡区分本届备份、当前配装、指定预设和历史对阵', () => {
  assert.equal(profileQuery({ realm: false }), 'realm=false')
  assert.equal(profileQuery({ realm: false, presetId: '' }), 'realm=false&presetId=')
  assert.equal(profileQuery({ realm: true, presetId: 'a&b' }), 'realm=true&presetId=a%26b')
  assert.equal(profileQuery({ cup: 'a', match: 'b' }), 'cup=a&match=b')
})

test('焦点优先本人待赛而非旁人直播或本人回放，轮空不入选', () => {
  const live = { a: 'a', b: 'b', live: true }, next = { a: 'c', b: 'd' }
  const cups = [{ matches: [live, next, { a: 'c', b: '', live: true }, { ...next, winner: 'c' }] }]
  assert.equal(spotlight(cups, 'c').match, next)
  assert.equal(spotlight(cups, 'e').match, live)
})

const players = n => Array.from({ length: n }, (_, i) => ({ id: String(i) }))
test('境界单败高种子轮空晋级，天下双败交叉落位、胜组夺冠不重置', () => {
  const single = buildDraw({ realm: true, players: players(24), matches: [] })
  assert.equal(single.filter(n => n.bye).length, 8)
  assert.equal(single.find(n => n.key === 's16-0').slots[0].id, '0')
  assert.equal(single.at(-1).key, 's2-0')
  const cup = { players: players(8), matches: [] }
  assert.deepEqual(buildDraw(cup).find(n => n.key === 'l2-0').slots.map(s => s.source), ['l1-0', 'w2-1'])
  const final = { key: 'f-0', a: '1', b: '0', winner: '1' }
  assert.equal(buildDraw({ ...cup, matches: [final] }).at(-1).key, 'f-0')
  assert.equal(buildDraw({ ...cup, matches: [{ ...final, winner: '0' }] }).at(-1).key, 'r-0')
})

test('海选轮空积分，附加赛不重复加分，未晋级不预填正赛', () => {
  const cup = { players: players(129), matches: Array.from({ length: 64 }, (_, i) => ({ key: `q1-${i}`, a: String(i), b: String(i+64), winner: String(i) })) }
  cup.matches.push({ key: 't-0', a: '0', b: '1', winner: '0' })
  const rows = swissTable(cup)
  assert.equal(rows.find(r => r.player.id === '128').byes, 1)
  assert.equal(rows.reduce((s, r) => s + r.points, 0), 65)
  assert.equal(buildDraw(cup)[0].slots[0].id, undefined)
})

test('直播跨局增量保留上一局所有事件，游标包含已完赛小局', () => {
  const previous = { games: [{ events: [1, 2] }] }
  const next = liveStream.merge(previous, { games: [{ events: [3], winner: 'a' }, { events: [4] }] })
  assert.equal(liveStream.cursor(next), 4)
  assert.deepEqual(next.games, [{ events: [1, 2, 3], winner: 'a' }, { events: [4] }])
})

test('备份时间按北京时间显示', () => {
  assert.equal(startTime(Date.parse('2026-12-19T10:00:00Z')), '18:00')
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
