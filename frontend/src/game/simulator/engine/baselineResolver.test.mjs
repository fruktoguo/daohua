import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BaseAttributeCatalog, buildGameDataCatalog } from './catalog.ts'
import { resolveExpectedBaselineAnchors } from './baselineResolver.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const liveCatalogJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../data/simulatorCatalog.json'), 'utf8'),
)
const expectedFileJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../../../../config/game-data/expected-attributes.json'), 'utf8'),
)

test('模块化期望基准（TS 求解器）：127 级全量展开与 expected-attributes.json 快照逐级对齐', () => {
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  assert.ok(liveCatalogJson.expectedConfig.baselineModel, 'simulatorCatalog.json 必须透传 baselineModel')
  assert.equal(expectedFileJson.levelExpected.length, 127)

  const baseAt = (lv) => liveCatalog.baseAttributes.at(lv)
  const anchors = resolveExpectedBaselineAnchors(
    baseAt,
    liveCatalogJson.expectedConfig.baselineModel,
  )
  assert.equal(anchors.length, 127)

  const resolvedCatalog = new BaseAttributeCatalog(anchors)
  for (const entry of expectedFileJson.levelExpected) {
    const lv = entry.level
    const fe = entry.finalExpected
    const actual = resolvedCatalog.at(lv)
    const fromCat = liveCatalog.expectedAttributes.at(lv)

    assert.ok(Math.abs(actual.hp - fromCat.hp) <= 1e-9, `Lv.${lv} hp 应与目录装载一致`)
    assert.ok(Math.abs(actual.mp - fromCat.mp) <= 1e-9, `Lv.${lv} mp 应与目录装载一致`)
    assert.ok(Math.abs(actual.hp - fe.maxHitpoints) <= 1e-3, `Lv.${lv} hp 误差过大`)
    assert.ok(Math.abs(actual.mp - fe.maxManapoints) <= 1e-3, `Lv.${lv} mp 误差过大`)
    assert.ok(Math.abs(actual.ad - fe.physicalAttack) <= 1e-3, `Lv.${lv} ad 误差过大`)
    assert.ok(Math.abs(actual.ap - fe.magicAttack) <= 1e-3, `Lv.${lv} ap 误差过大`)
    assert.ok(Math.abs(actual.armor - fe.armor) <= 1e-3, `Lv.${lv} armor 误差过大`)
    assert.ok(Math.abs(actual.mr - fe.magicResistance) <= 1e-3, `Lv.${lv} mr 误差过大`)
    assert.ok(Math.abs(actual.acc - fe.accuracyRating) <= 1e-3, `Lv.${lv} acc 误差过大`)
    assert.ok(Math.abs(actual.eva - fe.evasionRating) <= 1e-3, `Lv.${lv} eva 误差过大`)
    assert.ok(Math.abs(actual.crit - fe.criticalRating) <= 1e-3, `Lv.${lv} crit 误差过大`)
    assert.ok(Math.abs(actual.cavoid - fe.criticalAvoidance) <= 1e-3, `Lv.${lv} cavoid 误差过大`)
    assert.ok(Math.abs(actual.breakPt - fe.breakRating) <= 1e-3, `Lv.${lv} breakPt 误差过大`)
    assert.ok(Math.abs(actual.parry - fe.parryRating) <= 1e-3, `Lv.${lv} parry 误差过大`)
    assert.equal(actual.hpRegen, 0)
    assert.equal(actual.mpRegen, 0)
  }
})

test('模块化期望基准（TS 求解器）：动态追加大境界模块支持全部 5 条通道且隔离低等级', () => {
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  const baseAt = (lv) => liveCatalog.baseAttributes.at(lv)
  const baseModel = liveCatalogJson.expectedConfig.baselineModel
  const baseline = new BaseAttributeCatalog(
    resolveExpectedBaselineAnchors(baseAt, baseModel),
  )

  const cases = [
    ['independentMult', 54, 25, 50],
    ['outerRatioAdd', 54, 20, 40],
    ['baseFlatAdd', 54, 5000, 10000],
    ['rootBoostPct', 54, 10, 20],
    ['buffRatioAdd', 54, 15, 30],
  ]

  for (const [channel, unlockLevel, startVal, maxVal] of cases) {
    const patched = structuredClone(baseModel)
    patched.realmModules.push({
      id: `custom-${channel}`,
      name: `测试大境界(${channel})`,
      enabled: true,
      unlockLevel,
      channel,
      curve: 'linear',
      startVal,
      maxVal,
      capLevel: unlockLevel + 12,
      weights: { hp: 1, mp: 1, atk: 1, def: 1, duel: 1 },
    })
    const expanded = new BaseAttributeCatalog(
      resolveExpectedBaselineAnchors(baseAt, patched),
    )

    assert.equal(expanded.at(unlockLevel - 1).hp, baseline.at(unlockLevel - 1).hp)
    assert.equal(expanded.at(unlockLevel - 1).ad, baseline.at(unlockLevel - 1).ad)
    assert.ok(expanded.at(unlockLevel).hp > baseline.at(unlockLevel).hp, `${channel} 解锁等级应抬升 HP`)
    assert.ok(expanded.at(unlockLevel).ad > baseline.at(unlockLevel).ad, `${channel} 解锁等级应抬升 AD`)

    if (channel === 'independentMult') {
      const capLv = unlockLevel + 12
      assert.ok(
        Math.abs(expanded.anchors[capLv - 1].hp - baseline.anchors[capLv - 1].hp * (1 + maxVal / 100)) <= 1e-6,
        '目录取整前 independentMult 满额等级应精确放大 (1 + maxVal / 100)',
      )
    }
  }
})

test('模块化期望基准（TS 求解器）：怪物生命层次采用 1.0× / 2.0× / 5.0× 且移除 18 级后线性补丁', () => {
  const liveCatalog = buildGameDataCatalog(liveCatalogJson)
  // 构造最小目录校验 18 级与 30 级同额期望输入下 1/2/5 推导结果一致
  const fakeJson = structuredClone(liveCatalogJson)
  delete fakeJson.expectedConfig.baselineModel
  const flatExpected = {
    maxHitpoints: 1000,
    maxManapoints: 1000,
    physicalAttack: 100,
    magicAttack: 100,
    armor: 100,
    magicResistance: 100,
    accuracyRating: 100,
    evasionRating: 100,
    criticalRating: 100,
    criticalAvoidance: 100,
    breakRating: 100,
    parryRating: 100,
  }
  fakeJson.expectedConfig.levelExpected = [
    { level: 18, finalExpected: flatExpected },
    { level: 30, finalExpected: flatExpected },
  ]
  fakeJson.monsters = {
    'enemy.t-lv18-m': { id: 'enemy.t-lv18-m', name: '18怪', level: 18, rank: 'minion' },
    'enemy.t-lv30-m': { id: 'enemy.t-lv30-m', name: '30怪', level: 30, rank: 'minion' },
    'enemy.t-lv30-e': { id: 'enemy.t-lv30-e', name: '30精', level: 30, rank: 'elite' },
    'enemy.t-lv30-b': { id: 'enemy.t-lv30-b', name: '30王', level: 30, rank: 'boss' },
  }
  const built = buildGameDataCatalog(fakeJson)
  assert.equal(built.combatMonsters.get('enemy.t-lv18-m').stats.maxHitpoints, 1000)
  assert.equal(built.combatMonsters.get('enemy.t-lv30-m').stats.maxHitpoints, 1000)
  assert.equal(built.combatMonsters.get('enemy.t-lv30-e').stats.maxHitpoints, 2000)
  assert.equal(built.combatMonsters.get('enemy.t-lv30-b').stats.maxHitpoints, 5000)
  assert.equal(built.combatMonsters.get('enemy.t-lv30-m').stats.defense, 70)
  assert.equal(built.combatMonsters.get('enemy.t-lv30-e').stats.defense, 90)
  assert.equal(built.combatMonsters.get('enemy.t-lv30-b').stats.defense, 120)

  // 非法通道快失败
  const badModel = structuredClone(liveCatalogJson.expectedConfig.baselineModel)
  badModel.realmModules.push({
    id: 'bad',
    enabled: true,
    unlockLevel: 42,
    channel: 'invalidChannel',
    curve: 'linear',
    startVal: 10,
    maxVal: 20,
    capLevel: 54,
  })
  assert.throws(() => resolveExpectedBaselineAnchors((lv) => liveCatalog.baseAttributes.at(lv), badModel))
})
