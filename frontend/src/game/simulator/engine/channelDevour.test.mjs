import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSimulatorCatalogPayload } from '../../../../../scripts/gen-simulator-catalog.mjs'
import { buildGameDataCatalog } from './catalog.ts'
import { advanceCombatTo, decideInitialActions } from './combatEngine.ts'
import { CombatEncounterState } from './combatModels.ts'
import { BuffEffectChannel, createCombatantStats } from './rules.ts'

const leijie = 'ability.leijie'
const yuhuo = 'ability.yuhuo-zhiwang'
const catalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
const stats = { ...createCombatantStats(1_000_000_000, 20, 50, 1, 1, 0), maxManapoints: 10_000_000, spellAttack: 1_000 }
const slot = (abilityId) => ({ ability: catalog.abilities.get(abilityId), abilityId, level: 1, triggers: [] })

test('离线模拟：雷劫引导 10 跳、友伤减半且不累积威胁，结束后不再续跳', () => {
  const battle = CombatEncounterState.create('channel-leijie', 3n, { stats, skills: [slot(leijie)] }, [{ stats, skills: [] }])
  decideInitialActions(battle)
  const player = battle.player
  const enemy = battle.enemies[0]
  const result = advanceCombatTo(battle, 5.4)

  const ticks = result.events.filter(e => e.attackerId === player.id && e.abilityId === leijie)
  assert.equal(ticks.length, 10)
  assert.equal(player.buffStacks('buff.leijie'), 0)
  assert.ok(ticks.some(e => e.targetId === player.id))
  assert.ok(ticks.some(e => e.targetId === enemy.id))
  const enemyHit = ticks.find(e => e.targetId === enemy.id && e.hit).damage
  for (const self of ticks.filter(e => e.targetId === player.id && e.hit)) {
    assert.ok(Math.abs(self.damage - enemyHit * 0.5) < 1e-6)
  }
  const threatFromEnemyHits = ticks.filter(e => e.targetId === enemy.id).reduce((sum, e) => sum + e.damage, 0)
  assert.ok(Math.abs(player.threat - (100 + threatFromEnemyHits)) < 1e-6)
})

test('离线模拟：狱火之王吞噬全场燃烧并以新层数覆盖旧狱火', () => {
  const battle = CombatEncounterState.create('devour-yuhuo', 5n, { stats, skills: [slot(yuhuo)] }, [{ stats, skills: [] }])
  decideInitialActions(battle)
  const player = battle.player
  const enemy = battle.enemies[0]
  const burn = (source, stacks) => ({
    buffId: 'buff.ranhun', expiresAtSeconds: 100, stacks, name: '燃烧', resetOnWave: true,
    missingHitpointsPerStack: 0, effects: [{ channel: BuffEffectChannel.FireSpellDamagePerSecond, value: 1 }],
    statRatios: null, sourceUnitId: source.id,
  })
  enemy.setBuff(burn(player, 30))
  player.setBuff(burn(enemy, 10))
  player.setBuff({
    buffId: 'buff.yuhuo', expiresAtSeconds: 100, stacks: 100, name: '狱火', resetOnWave: false,
    missingHitpointsPerStack: 0, effects: [{ channel: BuffEffectChannel.SpellAttackPower, value: 1 }],
    statRatios: null, sourceUnitId: null,
  })
  const baseSpellAttack = player.effectiveStats.spellAttack - 100

  advanceCombatTo(battle, 0.6)

  assert.equal(enemy.buffStacks('buff.ranhun'), 0)
  assert.equal(player.buffStacks('buff.ranhun'), 0)
  assert.equal(player.buffStacks('buff.yuhuo'), 40)
  assert.ok(Math.abs(player.effectiveStats.spellAttack - (baseSpellAttack + 40)) < 1e-6)
})

test('离线怪物目录：雷炎麒麟携带火神与燃魂并折入火属性增伤', () => {
  const qilin = catalog.monsters.get('enemy.leiyan-qilin')
  assert.deepEqual([...qilin.stats.traits].sort(), ['trait.huoshen', 'trait.ranhun'])
  assert.equal(qilin.stats.fireDamageBonusPoints, 10)
})
