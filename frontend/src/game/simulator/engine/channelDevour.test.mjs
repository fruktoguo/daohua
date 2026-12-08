import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSimulatorCatalogPayload } from '../../../../../scripts/gen-simulator-catalog.mjs'
import { buildGameDataCatalog } from './catalog.ts'
import { advanceCombatTo, decideInitialActions } from './combatEngine.ts'
import { CombatEncounterState } from './combatModels.ts'
import { BuffEffectChannel, BuffIds, TraitIds, createCombatantStats } from './rules.ts'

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

test('第 26 轮回归：对称波次吞噬与同刻新挂燃烧奇偶种子一致、引导自毙断读条及蓄意友伤零仇恨', () => {
  const fastFire = {
    id: 'ability.test-fast-fire',
    name: '瞬焰',
    category: 'spell',
    element: 'fire',
    castMilliseconds: 500,
    cooldownMilliseconds: 5000,
    targetType: 'targetEnemy',
    damageRatio: 0.5,
    flatDamage: 20,
    ranhunBaseStacks: 12,
  }
  for (const seed of [20261208n, 20261209n]) {
    const enc = CombatEncounterState.createSymmetric(
      `ts-sym-devour-${seed}`,
      seed,
      [{ stats, skills: [slot(yuhuo)] }],
      [{ stats, skills: [{ ability: fastFire, abilityId: fastFire.id, level: 1, triggers: [] }] }],
    )
    decideInitialActions(enc)
    const existingBurn = (srcId) => ({
      buffId: BuffIds.Ranhun,
      expiresAtSeconds: 100,
      stacks: 15,
      name: '燃烧',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [{ channel: BuffEffectChannel.FireSpellDamagePerSecond, value: 1 }],
      statRatios: null,
      sourceUnitId: srcId,
    })
    enc.sideA[0].setBuff(existingBurn(enc.sideB[0].id))
    enc.sideB[0].setBuff(existingBurn(enc.sideA[0].id))
    advanceCombatTo(enc, 0.5)
    assert.equal(enc.sideA[0].buffStacks('buff.yuhuo'), 30, `seed=${seed} 应仅吞噬波初 30 层燃烧`)
    assert.equal(enc.sideB[0].buffStacks(BuffIds.Ranhun), 0)
    assert.equal(enc.sideA[0].buffStacks(BuffIds.Ranhun), 12, `seed=${seed} 同刻新挂 12 层燃烧不得被 Remove 误清`)
  }

  // PvE 雷劫首跳自毙：必须清除 buff.leijie 且 pendingSkillIndex 置 -1，跳过尸体续排
  let foundSelfKill = false
  for (let s = 1n; s <= 32n; s++) {
    const b = CombatEncounterState.create(
      'ts-leijie-selfkill',
      s,
      { stats: { ...stats, maxHitpoints: 100, spellAttack: 5_000 }, skills: [slot(leijie)] },
      [{ stats: { ...stats, attackIntervalSeconds: 10 }, skills: [] }],
      0,
    )
    decideInitialActions(b)
    b.player.hitpoints = 10
    const r = advanceCombatTo(b, 0.5)
    if (!b.player.isAlive && r.events.some(e => e.abilityId === leijie && e.targetId === b.player.id)) {
      assert.equal(b.player.buffStacks('buff.leijie'), 0)
      assert.equal(b.player.pendingSkillIndex, -1)
      foundSelfKill = true
      break
    }
  }
  assert.ok(foundSelfKill, '应命中首跳自毙种子并完成尸体断读条断言')

  // 雷劫命中自身触发蓄意爆发：自身真伤不计入仇恨
  let foundXuyiSelf = false
  for (let s = 1n; s <= 32n; s++) {
    const b = CombatEncounterState.create(
      'ts-xuyi-friendly',
      s,
      { stats: { ...stats, maxHitpoints: 1_000, spellAttack: 100, traits: [TraitIds.Xuyi] }, skills: [slot(leijie)] },
      [{ stats: { ...stats, attackPower: 0, attackIntervalSeconds: 10 }, skills: [] }],
    )
    decideInitialActions(b)
    b.player.setBuff({
      buffId: BuffIds.Xuyi,
      expiresAtSeconds: 100,
      stacks: 1_500,
      name: '蓄意',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: null,
      statRatios: null,
      sourceUnitId: null,
    })
    const r = advanceCombatTo(b, 0.5)
    const first = r.events.find(e => e.abilityId === leijie)
    if (!first || first.targetId !== b.player.id) continue
    const enemySplash = r.events
      .filter(e => e.abilityId === TraitIds.Xuyi && e.targetId === b.enemies[0].id)
      .reduce((sum, e) => sum + e.damage, 0)
    assert.ok(Math.abs(b.player.threat - (100 + enemySplash)) < 1e-6, '蓄意友伤爆发不得累加威胁')
    foundXuyiSelf = true
    break
  }
  assert.ok(foundXuyiSelf, '应命中首跳触发蓄意友伤爆发的种子')
})
