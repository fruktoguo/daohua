import '../../../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCloud } from './jindanTrial.ts'
import { CombatantState, scaleMonsterStats } from './combatModels.ts'
import { resolveStrikeDamage } from './combatEngine.ts'
import { buildGameDataCatalog } from './catalog.ts'
import { createDefaultProfile, resolveProfilesResult } from './attributeResolver.ts'
import { CombatDamageKind, createCombatantStats } from './rules.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const catalogJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../__golden__/simulatorCatalog.json'), 'utf8'),
)
const parityCases = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../__golden__/parityCases.json'), 'utf8'),
)

test('第一层物法共用攻方基数，按守方对应抗性等比例减伤，零抗全额生效', () => {
  const target = new CombatantState('enemy:0', createCombatantStats(1000, 0, 100, 1, 1, 0,
    CombatDamageKind.Physical, { magicResistance: 300, resistanceBase: 999 }))
  for (const rawDamage of [0, 25, 1000]) {
    const attack = createCombatantStats(1000, rawDamage, 0, 1, 1, 0,
      CombatDamageKind.Physical, { resistanceBase: 100 })
    assert.equal(resolveStrikeDamage(attack, target), rawDamage / 2)
    assert.equal(resolveStrikeDamage({ ...attack, damageKind: CombatDamageKind.Spell }, target), rawDamage / 4)
  }
  const manual = createCombatantStats(1000, 500, 0, 1, 1, 0)
  assert.equal(manual.resistanceBase, 1)
  assert.equal(resolveStrikeDamage(manual, new CombatantState('enemy:1', manual)), 500)
})

test('玩家与怪物基数按自身等级取期望护甲，不随难度缩放', () => {
  const catalog = buildGameDataCatalog(catalogJson)
  const baseProfile = createDefaultProfile(catalog)
  const { nodeId, environment } = parityCases.resolveCase.request

  for (const level of [1, 17, 18, 29, 30, 42, 66, 126, 127]) {
    const expectedBase = catalog.expectedAttributes.at(level).armor
    const resolved = resolveProfilesResult(
      {
        formatVersion: 1,
        nodeId,
        environment,
        members: [{ ...baseProfile, realmLevel: level }],
      },
      catalog,
    )
    assert.equal(resolved.members[0].attributes.resistanceBase, expectedBase)
    assert.equal(resolved.members[0].combatantStats.resistanceBase, expectedBase)
  }

  assert.ok(catalog.combatMonsters.size > 0)
  for (const monster of catalog.combatMonsters.values()) {
    const expectedBase = catalog.expectedAttributes.at(monster.level).armor
    assert.equal(monster.stats.resistanceBase, expectedBase)
    assert.equal(scaleMonsterStats(monster.stats, 5).resistanceBase, expectedBase)
  }
})

test('劫云基数不乘重数和道途倍率', async () => {
  const { buildSimulatorCatalogPayload } = await import('../../../../../scripts/gen-simulator-catalog.mjs')
  const live = buildGameDataCatalog(buildSimulatorCatalogPayload())
  const cloud = buildCloud(live, 30, 9, 'jindan.wuji')
  assert.equal(cloud.stats.resistanceBase, live.expectedAttributes.at(30).armor)
})
