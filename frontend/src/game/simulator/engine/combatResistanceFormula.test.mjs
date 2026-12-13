import '../../../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CombatantState } from './combatModels.ts'
import { resolveStrikeDamage } from './combatEngine.ts'
import { buildGameDataCatalog } from './catalog.ts'
import { createDefaultProfile, resolveProfilesResult } from './attributeResolver.ts'
import { createCombatantStats, resistanceScaleForTier } from './rules.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const catalogJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../__golden__/simulatorCatalog.json'), 'utf8'),
)
const parityCases = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../__golden__/parityCases.json'), 'utf8'),
)

test('第一层抗性重击阻尼边界与服务端 C# 同值：0.25R 原式、高额段 2√(DR)', () => {
  for (const [rawDamage, expected] of [
    [0, 0],
    [62.5, 12.5],
    [1000, 500],
  ]) {
    // R = 249 × 1 + 1 = 250；D=62.5 正好为 0.25R，D=1000 时 R_eff=2√(1000×250)=1000。
    const attack = createCombatantStats(1000, rawDamage, 0, 1, 1, 0)
    const target = new CombatantState('enemy:0', createCombatantStats(1000, 0, 249, 1, 1, 0))
    assert.equal(resolveStrikeDamage(attack, target), expected)
  }
})

test('动态抗性倍率等于等阶平方 Tier²：玩家与怪物与服务端 C# 同口径', () => {
  const catalog = buildGameDataCatalog(catalogJson)
  const baseProfile = createDefaultProfile(catalog)
  const { nodeId, environment } = parityCases.resolveCase.request

  for (const [level, tier, expectedScale] of [
    [1, 1, 1],
    [17, 1, 1],
    [18, 2, 4],
    [29, 2, 4],
    [30, 3, 9],
    [42, 4, 16],
    [66, 6, 36],
    [126, 11, 121],
    [127, 12, 144],
  ]) {
    assert.equal(catalog.baseAttributes.tierAt(level), tier)
    assert.equal(resistanceScaleForTier(tier), expectedScale)
    const resolved = resolveProfilesResult(
      {
        formatVersion: 1,
        nodeId,
        environment,
        members: [{ ...baseProfile, realmLevel: level }],
      },
      catalog,
    )
    assert.equal(resolved.members[0].attributes.resistanceScale, expectedScale)
    assert.equal(resolved.members[0].combatantStats.resistanceScale, expectedScale)
  }

  // 怪物全量校验：每个等阶怪物的 resistanceScale 均等于 Tier²。
  assert.ok(catalog.combatMonsters.size > 0)
  for (const monster of catalog.combatMonsters.values()) {
    const monsterTier = catalog.baseAttributes.tierAt(monster.level)
    assert.equal(monster.stats.resistanceScale, monsterTier * monsterTier)
  }
})
