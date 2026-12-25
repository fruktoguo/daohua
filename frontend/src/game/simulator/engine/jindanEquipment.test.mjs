import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { advanceCombatTo, applyCombatDamage, decideInitialActions, triggerActiveFormations } from './combatEngine.ts'
import { CombatEncounterState as Battle } from './combatModels.ts'
import { applyCombatBuffsToCombatant, combatBuffsFromCombatant } from './simulationState.ts'
import { BuffIds, CombatDamageKind, createCombatantStats, resolveEquipmentPassives } from './rules.ts'
import { stun } from './fabaoCombat.ts'
import { trialBuff } from './jindanTrial.ts'

const stats = { ...createCombatantStats(10000, 100, 0, 1, 100, 0), maxManapoints: 1000 }
const enemy = { stats, skills: [] }
function hero(items, overrides) {
  const ability = { id: 'ability.test', category: 'martial', targetType: 'targetEnemy', castMilliseconds: 500,
    cooldownMilliseconds: 60000, damageRatio: 1, manaCost: 350, ...overrides }
  return {
    stats: { ...stats, equipmentPassives: resolveEquipmentPassives(items.map(id => `equipment.jindan-${id}`)) },
    skills: overrides ? [{ ability, abilityId: ability.id, level: 1, triggers: [] }] : [],
  }
}

function equipFabao(unit, mana = 0) {
  unit.fabao = { fabaoItemId: 'item.fabao-fantianyin', fabaoEnabled: false, fabaoEnhancementLevel: 0,
    fabaoThreshold: -1, fabaoMana: mana, maxFabaoMana: 1000, jindanThreshold: -1, jindanMana: 0, maxJindanMana: 1000 }
}

test('归潮、同心：吞日按起手实付充能和保高甘露，打断不撤销，不返灵', () => {
  const caster = hero([40, 43], { id: 'ability.tunri', manaCost: 0 })
  for (const [initial, expected] of [[0, 297], [920, 1000]]) {
    const b = Battle.createAllied('tunri', 1n, [caster, enemy], 0, [enemy])
    const ally = b.playerAllies[1]
    ally.hitpoints = 2000
    if (initial) ally.setBuff(trialBuff('buff.ganlu', '甘露', 100, [], 1))
    b.player.manapoints = 990
    equipFabao(b.player, initial)
    decideInitialActions(b)
    assert.equal(b.player.manapoints, 693)
    assert.equal(b.player.fabao.fabaoMana, expected)
    assert.equal(ally.buffStacks('buff.ganlu'), initial ? 100 : 89)
    assert.equal(ally.buffs.find(b => b.buffId === 'buff.ganlu').expiresAtSeconds, 10)
    assert.equal(b.player.buffStacks('buff.ganlu'), 0)
    stun(b, b.player)
    assert.equal(b.player.fabao.fabaoMana, expected)
  }
})

test('未佩戴归潮、同心时，普通技能扣灵不产生装备收益', () => {
  const b = Battle.create('bare', 1n, hero([], {}), [enemy])
  equipFabao(b.player)
  decideInitialActions(b)
  assert.equal(b.player.manapoints, 650)
  assert.equal(b.player.fabao.fabaoMana, 0)
  assert.equal(b.player.buffStacks('buff.ganlu'), 0)
})

test('镇海：逐段实扣严格超过 1%，自损、护盾和多次零头不计，后续双减生效', () => {
  const b = Battle.create('shield', 1n, hero([39]), [enemy])
  const u = b.player
  u.shield = 250
  for (const damage of [350, 60, 60]) applyCombatDamage(b, b.enemies[0], u, damage)
  applyCombatDamage(b, u, u, 500)
  assert.equal(u.buffStacks(BuffIds.Zhenhai), 0)
  applyCombatDamage(b, b.enemies[0], u, 560)
  assert.equal(u.effectiveStats.physicalDamageReductionPoints, 5)
  applyCombatDamage(b, b.enemies[0], u, 250)
  assert.equal(u.effectiveStats.spellDamageReductionPoints, 7)
})

test('窃影：双方开场净行速，换波不再偷取，明灭与镇海跨波保留', () => {
  const holder = hero([39, 41, 44])
  const b = Battle.create('first', 1n, holder, [hero([41]), enemy, enemy])
  decideInitialActions(b)
  assert.equal(b.player.effectiveStats.actionSpeedPoints, 20)
  assert.deepEqual(b.enemies.map(u => u.effectiveStats.actionSpeedPoints), [0, -10, -10])
  assert.equal(b.enemies[0].buffStacks(BuffIds.Qieying), 1)
  advanceCombatTo(b, 1.2)
  applyCombatDamage(b, b.enemies[0], b.player, 250)
  const next = Battle.create('next', 2n, holder, [enemy])
  applyCombatBuffsToCombatant(combatBuffsFromCombatant(b.player, b.elapsedSeconds), next.player, 0)
  decideInitialActions(next)
  assert.equal(next.player.effectiveStats.actionSpeedPoints, 20)
  assert.equal(next.enemies[0].effectiveStats.actionSpeedPoints, 0)
  assert.equal(next.player.buffStacks(BuffIds.Zhenhai), 2)
  assert.equal(next.player.buffStacks(BuffIds.Mingmie), 30)
  assert.equal(Battle.create('new', 3n, holder, [enemy]).player.buffs.length, 0)
})

test('明灭：普攻逐次实扣取整，群攻、多段及辅助均只额外结算一次独立物伤', () => {
  for (const mode of ['multi', 'area', 'support']) {
    const template = hero([44], mode === 'area' ? { targetType: 'allEnemies' } : mode === 'multi'
      ? { hitCount: 2 } : { targetType: 'self', effectType: 'heal', flatHealing: 100, damageRatio: 0 })
    const b = Battle.create(mode, 2n, template, [enemy, enemy])
    b.player.skillCooldownUntil = [3]
    for (const foe of b.enemies) foe.shield = 100
    decideInitialActions(b)
    advanceCombatTo(b, 1)
    assert.equal(b.player.buffStacks(BuffIds.Mingmie), 0)
    for (let t = 2; t <= 3; t++) {
      for (const foe of b.enemies) foe.shield = 1
      advanceCombatTo(b, t)
    }
    assert.equal(b.player.buffStacks(BuffIds.Mingmie), 58)
    for (const foe of b.enemies) {
      foe.shield = 0
      foe.refreshStats({ ...stats, fixedPhysicalDamageReduction: 5 })
    }
    const events = advanceCombatTo(b, 3.5).events
    const extra = events.filter(e => e.abilityId === 'equipment.jindan-44')
    assert.deepEqual(extra.map(e => [e.damage, e.damageKind, e.critical]), [[53, CombatDamageKind.Physical, false]])
    const main = events.filter(e => e.abilityId === 'ability.test')
    assert.equal(extra[0].targetId, mode === 'support' ? b.enemies[0].id : main[0].targetId)
    if (mode !== 'support') assert.deepEqual(main.map(e => e.damage), [95, 95])
    assert.equal(b.player.buffStacks(BuffIds.Mingmie), 0)
  }
})

test('明灭：队友同拍先击杀最后一个敌人，无目标取消不消耗蓄层', () => {
  const b = Battle.createAllied('cancel', 1n, [hero([], { flatDamage: 20000 }), hero([44], {})], 1, [enemy])
  for (const u of b.playerAllies) u.skillCooldownUntil = [1]
  decideInitialActions(b)
  advanceCombatTo(b, 1)
  assert.equal(b.player.buffStacks(BuffIds.Mingmie), 30)
  const events = advanceCombatTo(b, 1.5).events
  assert.equal(b.enemies[0].hitpoints, 0)
  assert.ok(!events.some(e => e.abilityId === 'equipment.jindan-44'))
  assert.equal(b.player.buffStacks(BuffIds.Mingmie), 30)
})

test('同刻引导：双方各自实扣蓄层，首次扣灵仅补一次，明灭仅首跳出手消耗', () => {
  const caster = hero([40, 43, 44], { manaCost: 100, channel: { ticks: 3, buffId: 'buff.test-channel' } })
  const b = Battle.createSymmetric('duel', 3n, [caster], [caster])
  const units = [b.player, b.enemies[0]]
  for (const unit of units) {
    equipFabao(unit)
    unit.skillCooldownUntil = [2]
  }
  decideInitialActions(b)
  advanceCombatTo(b, 2)
  for (const unit of units) {
    assert.equal(unit.buffStacks(BuffIds.Mingmie), 60)
    assert.equal(unit.buffStacks('buff.ganlu'), 30)
  }
  const hits = advanceCombatTo(b, 3.5).events.filter(e => e.abilityId === 'equipment.jindan-44')
  assert.deepEqual(hits.map(e => [e.atSeconds, e.damage]), [[2.5, 60], [2.5, 60]])
  for (const unit of units) assert.equal(unit.fabao.fabaoMana, 100)
})

test('符引诸阵：仅自身天雷、血煞、庚金、焚天、镇岳授盾，免耗灵且不改原冷却', () => {
  const b = Battle.createAllied('formations', 1n, [hero([42]), enemy], 0, [enemy, enemy])
  for (const u of b.playerAllies) {
    u.manapoints = 0
    u.hitpoints = 7000
    for (const name of ['tianlei', 'xuesha', 'gengjin', 'fentian', 'zhenyue', 'xueji']) {
      u.setBuff(trialBuff(`formation.${name}`, name, 1, []))
    }
    u.lastTianleiTriggerAtSeconds = 1
    u.lastXueshaTriggerAtSeconds = 1
  }
  b.elapsedSeconds = 1.6
  const events = []
  triggerActiveFormations(b, b.player, [b.enemies[1]], events)
  const hits = events.filter(e => e.damage > 0)
  assert.deepEqual(hits.map(e => e.abilityId), ['tianlei', 'xuesha', 'gengjin', 'fentian', 'fentian'].map(n => `item.${n}-formation-disk`))
  assert.ok(hits.every(e => e.attackerId === b.player.id))
  assert.ok(hits.slice(0, 2).every(e => e.targetId === b.enemies[1].id))
  assert.equal(b.player.hitpoints, 8000)
  assert.equal(b.player.shield, 500)
  assert.equal(b.playerAllies[1].shield, 0)
  assert.equal(b.player.manapoints, 0)
  assert.equal(b.player.lastTianleiTriggerAtSeconds, 1)
  assert.equal(b.player.lastXueshaTriggerAtSeconds, 1)
})

test('符箓实用：群攻与辅助各引阵一次，灵力不足不发动，扣灵不触发归潮、同心', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const { buildGameDataCatalog } = await import('./catalog.ts')
  const { createDefaultProfile } = await import('./simulatorRunner.ts')
  const { activateInstantConsumables } = await import('./resourceBoundaries.ts')
  const { restoreToState } = await import('./attributeResolver.ts')
  const { AssetWallet, CombatExpeditionPhase, SimEventTail, buildStartTicks, createSimPlayerRuntime } = await import('./simulationState.ts')
  const catalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const profile = createDefaultProfile(catalog)
  const items = ['item.jingtao-talisman', 'item.xuandun-talisman']
  profile.combatAutoUseSlots = items.map((itemId, slotIndex) => ({ actionType: 'combat', slotIndex,
    itemId, quantity: 1, enabled: true, cooldownUntilUnixSeconds: 0, remainingDurationSeconds: 0, group: 'general' }))
  const nodeId = 'node.start'
  const player = createSimPlayerRuntime(restoreToState(profile, 0, nodeId, { nodeId, buildings: [],
    effects: { combatHitpointRegen: 0, combatManapointRegen: 0, combatDamageReductionRatio: 0, monsterWeakenRatio: 0 },
    usages: [] }, catalog, 1000))
  const monster = { ...enemy, definitionId: [...catalog.monsters.keys()][0] }
  const b = Battle.create('talisman', 1n, hero([40, 42, 43]), [monster, monster])
  equipFabao(b.player)
  b.player.setBuff(trialBuff('formation.zhenyue', '镇岳', 1, []))
  player.actions.push({ id: 'act-1', actionId: [...catalog.actions.keys()][0], difficulty: 0, participation: null,
    expedition: { encounterId: b.encounterId, phase: CombatExpeditionPhase.Combat, seed: b.seed,
      playerAttackCount: 0, battleElapsedSeconds: 0, playerState: Battle.snapshot(b.player),
      enemies: b.enemies.map(u => ({ enemyId: u.definitionId, state: Battle.snapshot(u) })) } })
  const wallet = new AssetWallet(player.playerId)
  for (const item of items) wallet.apply(item, 1)
  const use = () => activateInstantConsumables(player, catalog, wallet, buildStartTicks(1000), new SimEventTail(), null, b)
  b.player.manapoints = 0
  assert.deepEqual(use(), [])
  assert.equal(b.player.shield, 0)
  b.player.manapoints = 1000
  assert.equal(use().length, 2)
  assert.equal(b.player.shield, 3000)
  assert.equal(b.player.fabao.fabaoMana, 0)
  assert.equal(b.player.buffStacks('buff.ganlu'), 0)
})
