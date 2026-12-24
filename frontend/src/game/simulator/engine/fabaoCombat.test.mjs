import '../../../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { buildSimulatorCatalogPayload } from '../../../../../scripts/gen-simulator-catalog.mjs'
import { buildGameDataCatalog } from './catalog.ts'
import { addRanhunStacks, advanceCombatTo, applyCombatDamage, decideInitialActions, resolveUnitElement } from './combatEngine.ts'
import { CombatEncounterState as Battle } from './combatModels.ts'
import { tickFabao } from './fabaoCombat.ts'
import { carryAllies } from './resourceBoundaries.ts'
import { BuffIds, CombatElement, createCombatantStats, TraitIds } from './rules.ts'
import { validateAbility, validateMember } from './validator.ts'

import { createDefaultProfile, listCombatNodeIds, runSimulation } from './simulatorRunner.ts'
import { restoreToState } from './attributeResolver.ts'
import { buildActionParticipantSnapshot } from './partySessionEngine.ts'

const catalog = buildGameDataCatalog(buildSimulatorCatalogPayload())
const stats = createCombatantStats(1_000_000, 100, 0, 100, 10000, 0, undefined, { maxManapoints: 500_000, spellAttack: 200 })
const template = (ids = [], mods = {}) => ({ stats: { ...stats, ...mods }, skills: ids.map(id => {
  const ability = catalog.abilities.get(`ability.${id}`)
  validateAbility(ability)
  return { abilityId: ability.id, ability, level: 1, triggers: [] }
}) })
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`)
const equip = (unit, name, balance = 165000, threshold = -1, capacity = 165000) => {
  unit.fabao = { fabaoItemId: `item.fabao-${name}`, fabaoEnabled: true, fabaoEnhancementLevel: 0, fabaoThreshold: threshold,
    fabaoMana: balance, maxFabaoMana: capacity, jindanThreshold: 50, jindanMana: 300, maxJindanMana: 500_000 }
}
const battle = (hero = template(), enemy = template()) => Battle.create('fabao', 7n, hero, [enemy])

test('金丹连斩从首刀独立命中；力劈华山折半命中属性，命中必暴', () => {
  const cast = (id, seed) => {
    const hero = template([id], { accuracy: 100 })
    const b = Battle.create(id, seed, hero, [template([], { evasion: 230 })])
    decideInitialActions(b)
    return advanceCombatTo(b, hero.skills[0].ability.castMilliseconds / 1000).events.map(e => [e.damage, e.critical])
  }
  assert.deepEqual(cast('duanlangzhan', 2n), [[180, false], [0, false]])
  assert.deepEqual(cast('zhuifengwulianzhan', 2n), [[90, false], [0, false], [0, false], [90, false], [90, false]])
  // 种子 3 的施法判定在完整与折半命中率之间。
  assert.deepEqual(cast('lipihuashan', 3n), [[0, false]])
  assert.deepEqual(cast('lipihuashan', 1n), [[900, true]])
})

test('万剑归宗计入召唤物，逐剑按仇恨重选敌人，击杀不减剑数', () => {
  for (const lethal of [false, true]) {
    const b = Battle.createAllied('swords', 1n, [template(['wanjianguizong']), { ...template(), isSummon: true }], 0,
      [template(), template()])
    if (lethal) {
      b.enemies[0].threat = 1e9
      b.enemies[0].hitpoints = 1
    }
    decideInitialActions(b)
    const hits = advanceCombatTo(b, 4).events.filter(e => e.abilityId === 'ability.wanjianguizong')
    assert.deepEqual(hits.map(e => e.targetId), (lethal ? [0, 1, 1, 1] : [1, 0, 0, 0]).map(i => b.enemies[i].id))
    for (const hit of hits) close(hit.damage, 200)
  }
})

test('翻天印：供灵先于发动，实付只结算一次；五秒先回灵再供灵', () => {
  const b = battle(template([], { mpRegen: 100 }))
  equip(b.player, 'fantianyin', 0, 0, 10000)
  b.player.manapoints = 3000
  decideInitialActions(b)
  advanceCombatTo(b, 2)
  assert.equal(b.player.shield, 0)
  assert.equal(b.player.fabao.fabaoMana, 400)
  advanceCombatTo(b, 5)
  close(b.player.shield, 1500 * 1.5 * 600 / 5600)
  assert.equal(b.player.fabao.fabaoMana, 100)
  assert.equal(b.player.manapoints, 900)
  assert.equal(b.player.fabao.jindanMana, 100)
})

test('万剑匣满灵十二剑独立命中；嗜血幡只计实际损血，葫芦半血严格下界', () => {
  const b = battle()
  equip(b.player, 'wanjianxia', 156750, 60)
  equip(b.enemies[0], 'shixuefan')
  decideInitialActions(b)
  const hits = advanceCombatTo(b, 1).events.filter(e => e.abilityId === 'item.fabao-wanjianxia')
  assert.equal(hits.length, 12)
  assert.ok(hits.every(e => e.damage === 160))
  assert.equal(b.player.attackCount, 12)
  assert.equal(b.player.fabao.fabaoMana, 0)
  equip(b.player, 'zijinhulu', 333)
  b.player.hitpoints = 500000
  advanceCombatTo(b, 2)
  assert.equal(b.player.shield, 0)
  b.player.hitpoints--
  advanceCombatTo(b, 3)
  assert.equal(b.player.shield, 333)
  const hp = b.enemies[0].hitpoints
  applyCombatDamage(b, b.enemies[0], b.player, 433)
  close(b.enemies[0].hitpoints, hp + 100 * 0.15 * 9900 / 14900)
})

test('避火罩转化新旧燃烧，荡魔铃首拍即响，后续累计实付触发并保留余数', () => {
  const b = battle()
  equip(b.player, 'bihuozhao')
  b.player.hitpoints -= 5
  equip(b.enemies[0], 'dangmoling')
  addRanhunStacks(b.enemies[0], b.player, 5, 0, b)
  decideInitialActions(b)
  advanceCombatTo(b, 1)
  assert.equal(b.player.hitpoints, stats.maxHitpoints)
  assert.equal(b.player.buffStacks(BuffIds.Ranhun), 0)
  assert.equal(b.player.buffStacks('buff.ganlu'), 0)
  addRanhunStacks(b.enemies[0], b.player, 7, 1, b)
  advanceCombatTo(b, 4)
  assert.equal(b.player.buffStacks('buff.ganlu'), 7)
  assert.equal(b.enemies[0].fabaoBellCarry, 29700)
  advanceCombatTo(b, 5)
  assert.equal(b.enemies[0].fabaoBellCarry, 9600)
  assert.equal(b.player.buffStacks('buff.ganlu'), 0)
  assert.equal(b.player.effectiveStats.fireDamageReductionPoints, 100)
})

test('玄冰珠优先转水且护盾不叠层，满五十层再命中只暂停读条；截流斩打断不退吞日实付', () => {
  const b = battle(template([], { traits: [TraitIds.Huoshen] }), template(['tunri']))
  equip(b.player, 'xuanbingzhu')
  decideInitialActions(b)
  advanceCombatTo(b, 1)
  const enemy = b.enemies[0]
  assert.equal(resolveUnitElement(b.player, CombatElement.Fire), CombatElement.Water)
  enemy.shield = 1
  for (let i = 0; i < 51; i++) applyCombatDamage(b, b.player, enemy, 1)
  assert.equal(enemy.buffStacks('buff.jiansu'), 50)
  assert.equal(enemy.effectiveStats.actionSpeedPoints, -50)
  applyCombatDamage(b, b.player, enemy, 1)
  const cd = enemy.skillCooldownUntil[0]
  advanceCombatTo(b, 4)
  assert.equal(enemy.nextAttackAtSeconds, 6)
  assert.equal(enemy.skillCooldownUntil[0], cd)
  assert.equal(advanceCombatTo(b, 6).events.find(e => e.abilityId === 'ability.tunri').damage, 150600)
  const c = battle(template(['jieliuzhan']), template(['tunri']))
  decideInitialActions(c)
  advanceCombatTo(c, 2)
  assert.equal(c.enemies[0].manapoints, 350000)
  assert.equal(c.enemies[0].pendingSkillIndex, -1)
  assert.equal(c.enemies[0].skillCooldownUntil[0], cd)
  assert.equal(c.enemies[0].attackCount, 0)
})

test('三生镜、唤潮甲、唤影鸦共存，不混入组队携带，快照恢复后按原时刻退场', () => {
  const hero = template(['huanchaojia', 'zhaoyingya'], { attackIntervalSeconds: 2 })
  const b = battle(hero)
  equip(b.player, 'sanshengjing')
  decideInitialActions(b)
  const casts = advanceCombatTo(b, 3.1).events.filter(e => e.abilityId)
  assert.deepEqual(casts.map(e => e.abilityId), ['ability.huanchaojia', 'ability.zhaoyingya'])
  assert.equal(b.memberCount, 1)
  assert.deepEqual(carryAllies(b), [])
  assert.equal(b.playerAllies.length, 5)
  assert.deepEqual(b.player.summons.map(u => u.stats.attackPower), [100, 100, 25, 70])
  assert.ok(b.player.summons.every(u => u.isSummon && !u.skills.length && !u.fabao))
  const restored = Battle.restore(b.encounterId, b.seed, hero, Battle.snapshot(b.player), [template()],
    b.enemies.map(Battle.snapshot), b.elapsedSeconds, b.outcome, b.sequence)
  assert.deepEqual(advanceCombatTo(restored, 13).events, advanceCombatTo(b, 13).events)
  assert.equal(restored.playerAllies.length, 3)
  advanceCombatTo(restored, 15)
  assert.equal(restored.playerAllies.length, 1)
})

test('煨海诀命中耗旧燃烧，散华驱散才追击，沉碑掌取自身护甲，归澜印保护最低血比者', () => {
  const b = battle(template(['weihaijue', 'sanhua', 'chenbeizhang'], { defense: 200 }), template(['zhuyingjue']))
  addRanhunStacks(b.player, b.enemies[0], 10, 0, b)
  decideInitialActions(b)
  const events = advanceCombatTo(b, 5).events
  assert.equal(events.find(e => e.abilityId === 'ability.weihaijue').damage, 390)
  assert.equal(b.enemies[0].buffStacks(BuffIds.Ranhun), 0)
  assert.equal(events.filter(e => e.abilityId === 'ability.sanhua').length, 2)
  assert.equal(events.find(e => e.abilityId === 'ability.chenbeizhang').damage, 480)
  const c = Battle.createAllied('shield', 2n, [template(['guilanyin']), template()], 0, [template()])
  c.playerAllies[1].hitpoints = 123
  decideInitialActions(c)
  advanceCombatTo(c, 1)
  assert.equal(c.playerAllies[1].shield, 480)
})

const nodeId = listCombatNodeIds(catalog)[0]
const environment = { formatVersion: 1, gameDataFingerprint: catalog.fingerprint, capturedAtUnixSeconds: 1000,
  nodes: [...catalog.worldNodes.keys()].map(nodeId => ({ nodeId, buildings: [], effects: {}, usages: [] })) }
const profile = { ...createDefaultProfile(catalog), realmLevel: 54, manapoints: 1e7, hitpoints: 1e7 }

test('三门金丹内功经真实预演面板分别作用于灵力、双抗和命中暴击', () => {
  const panel = abilityId => {
    const state = restoreToState({ ...profile, abilitySlots: [{ abilityId, level: 1 }] },
      0, nodeId, environment.nodes.find(n => n.nodeId === nodeId), catalog, 1000)
    return buildActionParticipantSnapshot(state, catalog, 1000).stats
  }
  const base = panel(null), jingxi = panel('ability.jingxijing'), zhenhai = panel('ability.zhenhaijing'), zhaoye = panel('ability.zhaoyejing')
  assert.deepEqual([jingxi.maxManapoints - base.maxManapoints, jingxi.mpRegen - base.mpRegen], [48, 8])
  assert.deepEqual([zhenhai.defense - base.defense, zhenhai.magicResistance - base.magicResistance], [40, 40])
  assert.deepEqual([zhaoye.accuracy - base.accuracy, zhaoye.critical - base.critical], [40, 40])
})

test('真实预演寻怪和战斗都供灵，关闭发动不关闭供灵；组队不串用成员余额', () => {
  for (const count of [1, 2]) {
    const members = Array.from({ length: count }, (_, i) => ({ ...profile, sourcePlayerId: `51530000-0000-0000-0000-00000000430${i}` }))
    const run = members => runSimulation({ formatVersion: 1, nodeId, environment, durationSeconds: 10,
      seed: '919', difficulty: 0, members }, catalog).members.map(r => r.manapoints)
    const baseline = run(members)
    members.at(-1).fabao = { ...profile.fabao, fabaoEnabled: false, fabaoItemId: 'item.fabao-wanjianxia' }
    const result = run(members)
    assert.ok(result.at(-1) < baseline.at(-1))
    if (count === 2) assert.equal(result[0], baseline[0])
  }
})

test('金丹通用配表：群攻命中全体、双攻与护甲可净化、全队增益和献祭按实际面板生效', () => {
  const foe = template([], { defense: 135 })
  const b = Battle.create('group', 1n, template(['fenchaoshi', 'fuhai']), [template(), template(), template()])
  decideInitialActions(b)
  const events = advanceCombatTo(b, 4.5).events
  assert.deepEqual(events.filter(e => e.abilityId === 'ability.fenchaoshi').map(e => e.damage), [160, 160, 160])
  assert.deepEqual(events.filter(e => e.abilityId === 'ability.fuhai').map(e => e.damage), [600, 600, 600])
  const c = Battle.createAllied('support', 1n, [template(['zhaohaijue', 'liejiahou']),
    template(['mingmuzhou', 'xuandengyin']), template(['fenshenjue'])], 0, [foe])
  decideInitialActions(c)
  advanceCombatTo(c, 2.5)
  const enemy = c.enemies[0]
  assert.equal(enemy.effectiveStats.attackPower, 80)
  assert.equal(enemy.effectiveStats.spellAttack, 160)
  assert.equal(enemy.effectiveStats.defense, 100)
  assert.equal(enemy.cleanseDebuffs(2, false).length, 2)
  for (const u of c.playerAllies) {
    assert.equal(u.effectiveStats.accuracy, 12000)
    assert.equal(u.buffStacks('buff.xuandengyin'), 25)
  }
  assert.equal(c.playerAllies[2].hitpoints, 850000)
  assert.equal(c.playerAllies[2].effectiveStats.spellAttack, 280)
})

test('同刻波：逐影普攻汲取与嗜血幡按实际损血各自入账，召唤物不抢本波目标', () => {
  const b = Battle.createSymmetric('wave', 2n, [template(['zhuyingjue'], { attackIntervalSeconds: 1 }), template(['huanchaojia'])],
    [template([], { attackIntervalSeconds: 1.5 })])
  equip(b.player, 'shixuefan')
  b.player.hitpoints -= 1000
  decideInitialActions(b)
  const events = advanceCombatTo(b, 1.5).events
  assert.equal(events.find(e => e.attackerId === b.player.id && e.damage > 0).damage, 140)
  assert.equal(events.find(e => e.attackerId === b.player.id && e.healing && e.abilityId === null).healing, 14)
  close(events.filter(e => e.abilityId === 'item.fabao-shixuefan').reduce((n, e) => n + e.healing, 0), 240 * 0.15 * 9900 / 14900)
  assert.equal(b.playerAllies.length, 3)
  assert.equal(b.playerAllies[2].hitpoints, 400000)
})

test('档案 v3 按法宝物品等级而非角色等级取期望灵力，保留强化小数且拒绝越界', () => {
  const cfg = { ...profile.fabao, fabaoItemId: 'item.fabao-wanjianxia', fabaoEnhancementLevel: 20 }
  const member = { ...profile, fabao: cfg }
  assert.equal(member.formatVersion, 3)
  validateMember(member, 0, catalog)
  const state = restoreToState(member, 0, nodeId, environment.nodes.find(n => n.nodeId === nodeId), catalog, 1000)
  assert.equal(state.fabao.maxFabaoMana, 165000 * 1.05 ** 20)
  for (const level of [-1, 0.5, 21, undefined]) {
    assert.throws(() => validateMember({ ...member, fabao: { ...cfg, fabaoEnhancementLevel: level } }, 0, catalog), /法宝/)
  }
  assert.throws(() => validateMember({ ...member, fabao: { ...cfg, fabaoItemId: '' } }, 0, catalog), /法宝/)
})

test('两倍容量只经本拍实付放大效果：水火单层固定、减速封顶、甘露进位、剑与镜独立乘区', () => {
  const b = battle()
  const capacity = 330000
  const power = 39600 / 29800
  equip(b.player, 'xuanbingzhu', capacity, -1, capacity)
  equip(b.enemies[0], 'bihuozhao', capacity, -1, capacity)
  decideInitialActions(b)
  advanceCombatTo(b, 2)
  assert.equal(b.player.effectiveStats.waterDamageBonusPoints, Math.ceil(30 * power))
  assert.equal(b.enemies[0].effectiveStats.fireDamageReductionPoints, Math.ceil(100 * power))
  addRanhunStacks(b.player, b.enemies[0], 7, 2, b)
  assert.equal(b.enemies[0].buffStacks('buff.ganlu'), Math.ceil(7 * power))
  for (let i = 0; i < 25; i++) applyCombatDamage(b, b.player, b.enemies[0], 1)
  assert.equal(b.enemies[0].buffStacks('buff.jiansu'), 50)
  const c = battle(template([], { totalDamageBonusPoints: 50, damageAbsorptionPoints: 20 }))
  equip(c.player, 'sanshengjing', capacity, -1, capacity)
  equip(c.enemies[0], 'wanjianxia', capacity, -1, capacity)
  decideInitialActions(c)
  const hits = advanceCombatTo(c, 1).events.filter(e => e.abilityId === 'item.fabao-wanjianxia')
  const mirror = c.playerAllies[1]
  assert.equal(mirror.stats.totalDamageBonusPoints, 50)
  assert.equal(mirror.stats.damageAbsorptionPoints, 20)
  close(applyCombatDamage(c, mirror, c.enemies[0], 90).damage, 60)
  close(applyCombatDamage(c, c.enemies[0], mirror, 90).damage, 225)
  assert.ok(hits.some(hit => hit.targetId === c.player.id))
  for (const hit of hits) close(hit.damage, (160 * 4 / 3) / 1.2 * (hit.targetId === c.player.id ? 1 : 2.5))
})

test('所有强化等级的万剑匣均在第二十拍满灵，末拍按实际缺口扣款', () => {
  for (let level = 0; level <= 20; level++) {
    const b = battle()
    const capacity = 165000 * 1.05 ** level
    equip(b.player, 'wanjianxia', 0, 0, capacity)
    b.player.fabao.fabaoEnhancementLevel = level
    decideInitialActions(b)
    advanceCombatTo(b, 19)
    assert.equal(b.player.attackCount, 0)
    const last = capacity - b.player.fabao.fabaoMana
    const before = b.player.manapoints
    const hits = advanceCombatTo(b, 20).events.filter(e => e.abilityId === 'item.fabao-wanjianxia')
    assert.equal(hits.length, 12, `+${level}`)
    assert.equal(b.player.fabao.fabaoMana, 0)
    assert.equal(b.player.manapoints, before - last)
    close(hits[0].damage, 160 * (2 * capacity / (capacity + 165000)))
  }
})

test('满槽足额供灵的持续法宝在各强化等级均维持 95 拍，末拍定额实付且余额归零', () => {
  for (let level = 0; level <= 20; level++) {
    const b = battle(template([], { maxManapoints: 3_000_000 }))
    const capacity = 165000 * 1.05 ** level
    equip(b.player, 'dangmoling', capacity, 0, capacity)
    b.player.fabao.fabaoEnhancementLevel = level
    for (let tick = 1; tick <= 95; tick++) {
      tickFabao(b, b.player)
      assert.equal(b.player.fabaoPaidMana, capacity * 0.06, `+${level} 第${tick}拍`)
    }
    assert.equal(b.player.fabao.fabaoMana, 0)
    tickFabao(b, b.player)
    assert.equal(b.player.fabaoPaidMana, 0)
    assert.equal(b.player.fabaoBellCarry, 0)
  }
})

test('常驻元婴容量按同品金丹翻倍，不计丹体气血', async () => {
  const { jindanCapacity } = await import('./rules.ts')
  assert.equal(jindanCapacity(100, 9, 54), 300)
  assert.equal(jindanCapacity(100, 9, 55), 600)
  assert.equal(jindanCapacity(100, 1, 67), 200)
})
