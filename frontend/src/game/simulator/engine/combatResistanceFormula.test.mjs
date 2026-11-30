import '../../../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { CombatantState } from './combatModels.ts'
import { resolveStrikeDamage } from './combatEngine.ts'
import { createCombatantStats } from './rules.ts'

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
