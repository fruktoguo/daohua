import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  COMBAT_ATTACK_HIT_DELAY_MS,
  COMBAT_CAST_HIT_DELAY_MS,
  COMBAT_COMBO_STEP_MS,
  COMBAT_EVENT_REPLAY_BUDGET_MS,
  COMBAT_EVENT_REPLAY_LIMIT,
  collectScheduledCombatEvents,
  combatHitDelayMilliseconds,
  estimateCombatFloatWidth,
  markHandledCombatEvents,
  resolveCombatFloatPlacement,
} from './combatFeedback.ts'

function event(overrides = {}) {
  return {
    at: 10,
    attackerId: 'enemy:0',
    targetId: 'player',
    damage: 12,
    hit: true,
    abilityId: null,
    targetHp: 88,
    ...overrides,
  }
}

test('combatFeedback：稳定键不随数组窗口平移变化', () => {
  const first = event({ at: 10, damage: 12, targetHp: 88 })
  const second = event({ at: 10.2, damage: 15, targetHp: 73 })
  const third = event({ at: 10.4, damage: 9, targetHp: 64 })

  const handled = new Set()
  const initial = collectScheduledCombatEvents([first, second], () => true, handled)
  assert.equal(initial.length, 2)
  for (const entry of initial) handled.add(entry.key)

  // 斗法回放窗口滑动：同一事件的下标从 1 变成 0，仍必须按已消费跳过。
  const shifted = collectScheduledCombatEvents([second, third], () => true, handled)
  assert.equal(shifted.length, 1)
  assert.equal(shifted[0].event, third)
})

test('combatFeedback：批次跨度压缩到重放预算内且保持出手先后', () => {
  const events = [
    event({ at: 100, damage: 5, targetHp: 95 }),
    event({ at: 102, damage: 6, targetHp: 89 }),
    event({ at: 104, damage: 7, targetHp: 82 }),
  ]
  const scheduled = collectScheduledCombatEvents(events, () => true, new Set())
  assert.deepEqual(scheduled.map(entry => entry.delay), [
    0,
    Math.round(COMBAT_EVENT_REPLAY_BUDGET_MS / 2),
    COMBAT_EVENT_REPLAY_BUDGET_MS,
  ])
})

test('combatFeedback：同一时刻多段连击逐段错开', () => {
  const events = [
    event({ at: 20, damage: 3, targetHp: 97 }),
    event({ at: 20, damage: 4, targetHp: 93 }),
    event({ at: 20, damage: 5, targetHp: 88 }),
  ]
  const scheduled = collectScheduledCombatEvents(events, () => true, new Set())
  assert.deepEqual(scheduled.map(entry => entry.delay), [
    0,
    COMBAT_COMBO_STEP_MS,
    COMBAT_COMBO_STEP_MS * 2,
  ])
  assert.deepEqual(scheduled.map(entry => entry.comboIndex), [0, 1, 2])
})

test('combatFeedback：只返回匹配且未消费的事件', () => {
  const playerHit = event({ targetId: 'player', at: 30 })
  const enemyHit = event({ targetId: 'enemy:1', at: 31, attackerId: 'player' })
  const scheduled = collectScheduledCombatEvents(
    [playerHit, enemyHit],
    candidate => candidate.targetId === 'enemy:1',
    new Set(),
  )
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].event, enemyHit)
})

test('combatFeedback：空批次与全部已消费返回空数组', () => {
  assert.deepEqual(collectScheduledCombatEvents([], () => true, new Set()), [])
  const handled = new Set()
  const first = collectScheduledCombatEvents([event()], () => true, handled)
  for (const entry of first) handled.add(entry.key)
  assert.deepEqual(collectScheduledCombatEvents([event()], () => true, handled), [])
})

test('combatFeedback：离线补算的超长批次只保留最近一段', () => {
  const events = Array.from({ length: COMBAT_EVENT_REPLAY_LIMIT + 12 }, (_, index) => event({
    at: index,
    damage: 1 + index,
    targetHp: 10_000 - index * 10,
  }))
  const scheduled = collectScheduledCombatEvents(events, () => true, new Set())
  assert.equal(scheduled.length, COMBAT_EVENT_REPLAY_LIMIT)
  assert.equal(scheduled[0].event.at, 12)
  assert.equal(scheduled.at(-1).event.at, events.at(-1).at)
  assert.equal(scheduled[0].delay, 0)
  assert.equal(scheduled.at(-1).delay, COMBAT_EVENT_REPLAY_BUDGET_MS)
})

test('combatFeedback：命中帧按普攻/技能区分', () => {
  assert.equal(combatHitDelayMilliseconds({ abilityId: null }), COMBAT_ATTACK_HIT_DELAY_MS)
  assert.equal(combatHitDelayMilliseconds({ abilityId: 'ability.thunder' }), COMBAT_CAST_HIT_DELAY_MS)
})

test('combatFeedback：markHandledCombatEvents 静默消费切页期间积压事件，恢复后不重放', () => {
  const backlog = Array.from({ length: COMBAT_EVENT_REPLAY_LIMIT + 10 }, (_, index) => event({
    at: 100 + index * 0.2,
    damage: 10 + index,
    targetHp: 5000 - index * 10,
  }))
  const handled = new Set()
  markHandledCombatEvents(backlog, () => true, handled)
  assert.equal(handled.size, COMBAT_EVENT_REPLAY_LIMIT + 10)
  assert.deepEqual(collectScheduledCombatEvents(backlog, () => true, handled), [])

  const fresh = event({ at: 200, damage: 42, targetHp: 4500 })
  const scheduled = collectScheduledCombatEvents([...backlog, fresh], () => true, handled)
  assert.equal(scheduled.length, 1)
  assert.equal(scheduled[0].event, fresh)
})

test('combatFeedback：连续同锚点浮字避让活跃水平/纵向位置', () => {
  const active = []
  const placements = []
  for (let index = 0; index < 6; index += 1) {
    const now = 1_000 + index * 110
    const placement = resolveCombatFloatPlacement({
      anchorRatio: 0.5,
      containerWidth: 96,
      now,
      activePlacements: active,
      sequence: index + 1,
      direction: 'up',
      width: 40,
      height: 18,
    })
    placements.push(placement)
    active.push({ ...placement, anchorRatio: 0.5, createdAt: now })
  }

  assert.equal(placements[0].lane, 0)
  assert.equal(placements[0].spreadY, 0)
  for (let index = 1; index < placements.length; index += 1) {
    const dx = Math.abs(placements[index].lane - placements[index - 1].lane)
    const dy = Math.abs(placements[index].spreadY - placements[index - 1].spreadY)
    assert.ok(dx >= 28 || dy >= 11, `相邻浮字仍过近：dx=${dx}, dy=${dy}`)
  }
})

test('combatFeedback：浮字宽度估算随数字长度与特殊标签增长', () => {
  const short = estimateCombatFloatWidth('-12', 15)
  const long = estimateCombatFloatWidth('-123456', 15)
  const withBadge = estimateCombatFloatWidth('-12', 15, 1)
  assert.ok(long > short)
  assert.ok(withBadge > short)
})


test('combatArena：idle 出手时间线不得合成普攻行动条', () => {
  const source = readFileSync(new URL('../components/CombatArena.tsx', import.meta.url), 'utf8')
  assert.match(source, /if \(expedition\.playerPendingActionKind === 'idle'\) return null/, '玩家藏锋待机必须停止普攻条')
  assert.match(source, /if \(ally\.pendingActionKind === 'idle'\) return null/, '队友藏锋待机必须停止普攻条')
  assert.match(source, /if \(entry\.pendingActionKind === 'idle'\) return null/, '敌怪藏锋待机必须停止普攻条')
})
