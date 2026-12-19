import assert from 'node:assert/strict'
import test from 'node:test'
import { combatSourceKind } from '../game/duelRecordFormatter.ts'
import { battleLog, battlePace, battleTimeline, toCombatEvent } from './battleViewerTimeline.ts'

const a = { hp: 100, mp: 50 }, b = { hp: 80, mp: 40 }
const attack = { time: 1, fromA: true, toA: false, damage: 10, healing: 0, hit: true, critical: true,
  abilityId: 'ability.zhanyu', hp: 70, mp: 40, shield: 0, sourceMp: 20, sourceShield: 8 }
const regen = { ...attack, sync: true, fromA: false, damage: 0, healing: 5, hp: 75,
  buffs: [{ id: 'b', name: '护体', stacks: 2, until: 4 }] }
const game = { seconds: 5, winner: 'a', events: [attack, regen, { ...attack, time: 5, hp: 0, damage: 75 }] }

test('观战日志保留零伤害特质触发，并按实际来源区分特质、装备被动与功法', () => {
  const events = ['trait.ranhun', 'equipment.changhu-pendant', attack.abilityId]
    .map(abilityId => ({ ...attack, abilityId, damage: 0, critical: false }))
  assert.deepEqual(battleLog(events, events.length).map(e => combatSourceKind(e.abilityId)), ['trait', 'item', 'ability'])
})

test('文字战报只呈现当前时间前的动作和回血，跳过纯读条同步，回拖不留未来记录', () => {
  const events = [{ ...regen, healing: 0, time: 0, castEnd: 1 }, ...game.events]
  const frame = battleTimeline(a, b, { ...game, events })
  assert.deepEqual(battleLog(events, frame(5).count), game.events)
  assert.deepEqual(battleLog(events, frame(1).count), [attack, regen])
  assert.deepEqual(battleLog(events, frame(0).count), [])
})

test('首帧和回拖不泄露后续胜负；同刻同步资源按下发顺序生效，不重复累计出招', () => {
  const frame = battleTimeline(a, b, game)
  assert.equal(frame(20).winner, 'a')
  assert.equal(frame(5).a.damage, 85)
  assert.equal(frame(5).b.hp, 0)
  const mid = frame(1)
  assert.equal(mid.winner, '')
  assert.equal(mid.count, 2)
  assert.equal(mid.a.damage, 10)
  assert.equal(mid.a.critical, 1)
  assert.equal(mid.a.shield, 8)
  assert.equal(mid.a.mp, 20)
  assert.equal(mid.b.hp, 75)
  assert.equal(mid.b.healing, 5)
  assert.deepEqual(mid.b.buffs, regen.buffs)
  assert.equal(frame(-1).b.hp, 80)
  assert.equal(frame(0).a.damage, 0)
  assert.deepEqual(frame(1), mid)
  const live = battleTimeline(a, b, { ...game, seconds: 2, winner: '' })(180)
  assert.equal(live.count, 2)
  assert.equal(live.winner, '')
})

test('战速、增伤独立按每局现实秒计算，跨分钟和末段线性加速边界', () => {
  assert.deepEqual(battlePace(59.99), { speed: 1, bonus: 0 })
  assert.deepEqual(battlePace(60), { speed: 2, bonus: 50 })
  assert.deepEqual(battlePace(70), { speed: 2, bonus: 60 })
  assert.deepEqual(battlePace(120), { speed: 2, bonus: 110 })
  assert.deepEqual(battlePace(150), { speed: 3, bonus: 140 })
  assert.deepEqual(battlePace(180), { speed: 4, bonus: 170 })
})

test('观战特效以双方身份定位，右侧自疗不得飞向对手', () => {
  assert.equal(toCombatEvent(attack, 0).event.targetId, 'enemy:0')
  const heal = toCombatEvent({ ...regen, sync: false }, 1).event
  assert.equal(heal.attackerId, 'enemy:0')
  assert.equal(heal.targetId, heal.attackerId)
})
