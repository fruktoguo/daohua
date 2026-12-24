import assert from 'node:assert/strict'
import test from 'node:test'
import { combatSourceKind } from '../game/duelRecordFormatter.ts'
import { battleLog, battlePace, battleTimeline, resolveBattleEvents, toCombatEvent } from './battleViewerTimeline.ts'

const logFor = events => battleLog(resolveBattleEvents(events))

const a = { hp: 100, mp: 50 }, b = { hp: 80, mp: 40 }
const attack = { time: 1, fromA: true, toA: false, damage: 10, healing: 0, hit: true, critical: true,
  abilityId: 'ability.zhanyu', hp: 70, mp: 40, shield: 0, sourceMp: 20, sourceShield: 8 }
const regen = { ...attack, sync: true, fromA: false, damage: 0, healing: 5, hp: 75,
  buffs: [{ id: 'b', name: '护体', stacks: 2, until: 4 }] }
const game = { seconds: 5, winner: 'a', events: [attack, regen, { ...attack, time: 5, hp: 0, damage: 75 }] }

test('掌心雷后的反伤不算普攻；同刻真实普攻、带名反击和无对应命中的衍生伤害不误标', () => {
  const hit = { ...attack, abilityId: 'ability.palm-lightning', duration: 0.85, damage: 338348.9 }
  const reflect = { ...attack, fromA: false, toA: true, abilityId: null, duration: 0, critical: false, damage: 77964.19 }
  const basic = { ...reflect, duration: 1 }
  const events = [hit, regen, reflect, basic, { ...reflect, abilityId: 'item.zhenyue-formation-disk' }, { ...reflect, time: 2 }]
  const lines = logFor(events)(events.length)
  assert.deepEqual(lines.map(e => e.kind), ['skill', 'sync', 'reflect', 'basic', 'passive', 'unknown'])
  assert.equal(logFor([basic, { ...reflect, fromA: true, toA: false }])(2)[1].kind, 'reflect')
})

test('观战日志保留零伤害特质触发，并按实际来源区分特质、装备被动与功法', () => {
  const events = ['trait.ranhun', 'equipment.changhu-pendant', attack.abilityId]
    .map(abilityId => ({ ...attack, abilityId, damage: 0, critical: false }))
  assert.deepEqual(logFor(events)(events.length).map(e => combatSourceKind(e.abilityId)), ['trait', 'item', 'ability'])
})

test('文字战报显示动作和带状态的回血，跳过纯读条同步，回拖不留未来记录', () => {
  const events = [{ ...regen, healing: 0, buffs: null, time: 0, castEnd: 1 }, ...game.events]
  const frame = battleTimeline(a, b, { ...game, events })
  const log = logFor(events)
  assert.deepEqual(log(frame(5).count).map(e => e.time), [1, 1, 5])
  const [hit, healed] = log(frame(1).count)
  assert.equal(hit.damage, 10)
  assert.equal(healed.healing, 5)
  assert.deepEqual(healed.changes, [{ buff: regen.buffs[0], delta: 2, total: 2 }])
  assert.deepEqual(log(frame(0).count), [])
})

test('燃烧分侧叠加、跳伤、刷新与狱火转换按快照净变化记账，回拖不泄露后续层数', () => {
  const burn = { id: 'buff.ranhun', name: '燃烧', stacks: 20, until: 6 }
  const sync = (time, toA, buffs) => ({ ...regen, time, fromA: toA, toA, buffs, healing: 0 })
  const events = [sync(1, false, [burn]), sync(1, true, [burn]), sync(2, false, [{ ...burn, stacks: 32 }]),
    { ...attack, time: 3, abilityId: 'trait.ranhun' }, sync(3, false, undefined),
    sync(3, false, [{ ...burn, stacks: 32, until: 8 }]),
    { ...attack, time: 4, toA: true, abilityId: 'ability.yuhuo-zhiwang', damage: 0 },
    sync(4, true, [{ id: 'buff.yuhuo', name: '狱火', stacks: 61, until: 24 }]), sync(4, false, [])]
  const frame = battleTimeline(a, b, { ...game, events })
  const log = logFor(events)
  const lines = log(frame(4).count)
  assert.deepEqual(lines.flatMap(e => e.changes?.map(c => [e.toA, c.buff.id, c.delta, c.total]) ?? []), [
    [false, burn.id, 20, 20], [true, burn.id, 20, 20], [false, burn.id, 12, 32], [false, burn.id, 0, 32],
    [true, 'buff.yuhuo', 61, 61], [true, burn.id, -20, 0], [false, burn.id, -32, 0],
  ])
  assert.equal(lines[3].burning.stacks, 32)
  assert.equal(frame(4).b.buffs.length, 0)
  assert.equal(log(frame(2).count).length, 3)
  assert.equal(frame(2).b.buffs[0].duration, 5)
  assert.equal(frame(3).b.buffs[0].until, 8)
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
  assert.deepEqual(mid.b.buffs, [{ ...regen.buffs[0], duration: 3 }])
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

test('新事件以明确来源优先，读条公开后才关联代价，零伤害、净盾变化与汲取不丢失', () => {
  const cost = { ...regen, kind: 'hpCost', sync: false, abilityId: null, hpCost: 5, healing: 0, buffs: null, shield: 30 }
  const hit = { ...attack, time: 2, kind: 'skill', damage: 0, break: true, hpLost: 0, shieldAbsorbed: 0, shield: 30 }
  const events = [cost, { ...cost, kind: 'sync', sync: true, hpCost: null, castingId: 'ability.benglie' }, hit,
    { ...hit, kind: 'mpDrain', manaDrained: 10, abilityId: null },
    { ...regen, time: 2, kind: 'hpDrain', sync: false, abilityId: null, healing: 7, shield: 30 },
    { ...hit, kind: 'reflect', abilityId: null, damage: 87, hpLost: 50, shieldAbsorbed: 30, shield: 0 }]
  assert.equal(resolveBattleEvents([cost])[0].abilityId, null)
  assert.equal(resolveBattleEvents([cost, { ...events[1], time: 2 }])[0].abilityId, null)
  const lines = logFor(events)(events.length)
  assert.deepEqual(lines.map(e => e.kind), ['hpCost', 'skill', 'mpDrain', 'hpDrain', 'reflect'])
  assert.equal(lines[0].abilityId, 'ability.benglie')
  assert.equal(cost.abilityId, null)
  assert.equal(lines[0].shieldDelta, 30)
  assert.equal(lines[1].hpLost, 0)
  assert.equal(lines[1].critical, true)
  assert.equal(lines[2].manaDrained, 10)
  assert.equal(lines[4].hpDelta, undefined)
})

test('同刻多段共用落账盾值，已抵扣部分不重复报失盾，主动耗盾归施法者', () => {
  const guard = { ...regen, kind: 'sync', shield: 30, sourceShield: 30, healing: 0 }
  const hit = { ...attack, time: 2, kind: 'skill', shield: 0, sourceShield: 0, hpLost: 0 }
  const lines = resolveBattleEvents([guard, { ...hit, shieldAbsorbed: 20 }, { ...hit, shieldAbsorbed: 10 }])
  assert.deepEqual(lines.map(e => e.shieldDelta), [30, undefined, undefined])
  const spend = resolveBattleEvents([guard, { ...hit, fromA: false, toA: true, abilityId: 'ability.benglie' }])[1]
  assert.equal(spend.sourceShieldDelta, -30)
  assert.equal(spend.shieldDelta, undefined)
})

test('历史移形只作用于自身有效期内的斩玉，明确的原招不推断为变招，阵盘反击不刷新物品', () => {
  const buff = { ...regen, fromA: true, toA: true, buffs: [{ id: 'buff.yixing', stacks: 1, until: 6 }] }
  const disk = { ...attack, abilityId: 'item.zhenyue-formation-disk' }
  const events = resolveBattleEvents([buff, attack, { ...attack, fromA: false, toA: true },
    { ...attack, kind: 'skill' }, { ...attack, time: 6 }, { ...disk, time: 7, toA: true, damage: 0 }, { ...disk, time: 9 }])
  assert.deepEqual(events.slice(1, 5).map(e => !!e.morphed), [true, false, false, false])
  const frame = battleTimeline(a, b, { ...game, events, seconds: 10 })
  assert.equal(frame(7).a.itemUntil, 8.5)
  assert.equal(frame(9).a.itemUntil, 8.5)
})

test('召唤物出手和承伤不覆盖本体资源；同步帧可以明确归零储灵', () => {
  const at = battleTimeline(a, b, { ...game, events: [
    { ...attack, attackerUnitIndex: 1, sourceMp: 0 },
    { ...attack, time: 2, targetUnitIndex: 1, hp: 0, mp: 0 },
    { ...regen, time: 3, jindanManaAfter: 300, fabaoManaAfter: 0 },
  ] })
  assert.equal(at(1).a.mp, 50)
  assert.equal(at(2).b.hp, 70)
  assert.equal(at(2).b.mp, 40)
  assert.equal(at(3).b.jindanMana, 300)
  assert.equal(at(3).b.fabaoMana, 0)
})

test('双方元神独立受击和施法，本体倒下后继续参战，回拖不污染前帧', () => {
  const left = { ...a, yuanshenHp: 50, yuanshenMp: 25 }, right = { ...b, yuanshenHp: 40, yuanshenMp: 20 }
  const events = resolveBattleEvents([
    { ...attack, hp: 0 },
    { ...attack, fromA: false, toA: true, time: 2, attackerUnitIndex: 1, targetUnitIndex: 1, hp: 30, mp: 10, sourceMp: 8 },
    { ...attack, time: 3, targetUnitIndex: 2, hp: 0 },
  ], left, right)
  const at = battleTimeline(left, right, { ...game, events })
  assert.equal(at(3).b.hp, 0)
  assert.equal(at(3).b.yuanshen.hp, 40)
  assert.equal(at(3).b.yuanshen.mp, 8)
  assert.equal(at(2).a.hp, 100)
  assert.equal(at(2).a.yuanshen.hp, 30)
  assert.equal(at(1).a.yuanshen.hp, 50)
  assert.equal(toCombatEvent(events[1], 1).event.attackerId, 'enemy:1')
  assert.equal(toCombatEvent(events[1], 1).event.targetId, 'ally:1')
})
