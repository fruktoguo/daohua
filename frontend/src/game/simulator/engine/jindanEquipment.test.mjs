import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { advanceCombatTo, decideInitialActions } from './combatEngine.ts'
import { CombatEncounterState as Battle } from './combatModels.ts'
import { applyCombatBuffsToCombatant, combatBuffsFromCombatant } from './simulationState.ts'
import { BuffIds, createCombatantStats, resolveEquipmentPassives } from './rules.ts'
import { stun } from './fabaoCombat.ts'

const stats = { ...createCombatantStats(10000, 100, 0, 1, 100, 0), maxManapoints: 1000 }
const enemy = { stats, skills: [] }
function hero(overrides = {}) {
  const ability = { id: 'ability.test', category: 'martial', targetType: 'targetEnemy', castMilliseconds: 500,
    cooldownMilliseconds: 60000, damageRatio: 1, manaCost: 350, ...overrides }
  return {
    stats: { ...stats, equipmentPassives: resolveEquipmentPassives(['equipment.jindan-43', 'equipment.jindan-44']) },
    skills: [{ ability, abilityId: ability.id, level: 1, triggers: [] }],
  }
}

test('归潮：以起手实付后的余灵判定，治疗实回受上限与空位约束，跨波保留冷却', () => {
  assert.equal(hero().stats.equipmentPassives, (1 << 5) | (1 << 6))
  const healer = hero({ targetType: 'self', effectType: 'heal', flatHealing: 100 })
  for (const [initial, beforeFinish, expected] of [[650, 300, 350], [651, 100, 100], [600, 980, 1000], [600, 1000, 1000]]) {
    const b = Battle.create('heal', 1n, healer, [enemy])
    b.player.manapoints = initial
    decideInitialActions(b)
    assert.equal(b.player.manapoints, initial - 350)
    b.player.manapoints = beforeFinish
    advanceCombatTo(b, 0.5)
    assert.equal(b.player.manapoints, expected)
    const carry = combatBuffsFromCombatant(b.player, b.elapsedSeconds)
    assert.equal(carry.find(c => c.buffId === BuffIds.GuichaoCooldown)?.remainingSeconds, expected > beforeFinish ? 10 : undefined)
    const next = Battle.create('next', 2n, healer, [enemy])
    applyCombatBuffsToCombatant(carry, next.player, 0)
    next.player.manapoints = 600
    decideInitialActions(next)
    advanceCombatTo(next, 0.5)
    assert.equal(next.player.manapoints, expected > beforeFinish ? 250 : 300)
  }
})

test('归潮：吞日按起手灵力实付，完成同刻的法宝供灵不计入门槛或返还额', () => {
  for (const [initial, expected] of [[400, 254], [500, 300]]) {
    const b = Battle.create('tunri', 1n, hero({ id: 'ability.tunri', manaCost: 0, castMilliseconds: 1000 }), [enemy])
    b.player.manapoints = initial
    b.player.fabao = { fabaoItemId: 'item.fabao-fantianyin', fabaoEnabled: false, fabaoEnhancementLevel: 0,
      fabaoThreshold: 0, fabaoMana: 0, maxFabaoMana: 1000, jindanThreshold: -1, jindanMana: 0, maxJindanMana: 1000 }
    decideInitialActions(b)
    advanceCombatTo(b, 1)
    assert.equal(b.player.fabao.fabaoMana, 50)
    assert.equal(b.player.manapoints, expected)
  }
})

test('归潮：引导末跳仅返一次，读条快照恢复一致，打断不返', () => {
  const template = hero({ manaCost: 100, channel: { ticks: 3, buffId: 'buff.test-channel' } })
  const b = Battle.create('channel', 2n, template, [enemy])
  b.player.manapoints = 100
  decideInitialActions(b)
  advanceCombatTo(b, 1)
  assert.equal(b.player.manapoints, 0)
  const restore = () => Battle.restore(b.encounterId, b.seed, template, Battle.snapshot(b.player), [enemy],
    b.enemies.map(Battle.snapshot), b.elapsedSeconds, b.outcome, b.sequence)
  const restored = restore()
  const interrupted = restore()
  stun(interrupted, interrupted.player)
  advanceCombatTo(interrupted, 1.5)
  assert.equal(interrupted.player.manapoints, 0)
  assert.deepEqual(advanceCombatTo(restored, 1.5).events, advanceCombatTo(b, 1.5).events)
  assert.equal(restored.player.manapoints, 20)
})

test('明灭：护盾全挡不点灯，满灯只提高首目标首段威力，打空仍消耗并触发归潮', () => {
  for (const mode of ['multi', 'area', 'miss']) {
    const template = hero(mode === 'area' ? { targetType: 'allEnemies' } : { hitCount: 2 })
    const b = Battle.create(mode, 2n, template, [enemy, enemy])
    b.player.manapoints = 600
    b.player.skillCooldownUntil = [4]
    for (const foe of b.enemies) foe.shield = 100
    decideInitialActions(b)
    advanceCombatTo(b, 1)
    assert.equal(b.player.buffStacks(BuffIds.Mingmie), 0)
    for (const foe of b.enemies) foe.shield = 0
    advanceCombatTo(b, 4)
    assert.equal(b.player.buffStacks(BuffIds.Mingmie), 3)
    if (mode === 'miss') for (const foe of b.enemies) foe.refreshStats({ ...stats, evasion: 1e100 })
    const events = advanceCombatTo(b, 4.5).events.filter(e => e.abilityId === 'ability.test')
    assert.deepEqual(events.map(e => e.damage), mode === 'miss' ? [0, 0] : [118, 100])
    assert.equal(b.player.buffStacks(BuffIds.Mingmie), 0)
    assert.equal(b.player.manapoints, 300)
  }
})

test('同刻结算：双方独立点灯，互杀时清灯且死亡者不返灵', () => {
  for (const seed of [2n, 3n]) {
    const template = hero({ flatDamage: 20000 })
    const b = Battle.createSymmetric('duel', seed, [template], [template])
    const units = [b.player, b.enemies[0]]
    for (const unit of units) {
      unit.skillCooldownUntil = [2]
      unit.manapoints = 600
    }
    decideInitialActions(b)
    advanceCombatTo(b, 2)
    for (const unit of units) assert.equal(unit.buffStacks(BuffIds.Mingmie), 2)
    advanceCombatTo(b, 2.5)
    for (const unit of units) {
      assert.equal(unit.hitpoints, 0)
      assert.equal(unit.manapoints, 250)
      assert.equal(unit.buffStacks(BuffIds.Mingmie), 0)
    }
  }
})
