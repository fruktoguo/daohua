import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import config from '../../../config/game-data/expected-attributes.json' with { type: 'json' }

const { getT } = await import('../i18n/index.ts')
const { resistanceTooltip } = await import('./resistancePreview.ts')

test('半步金丹双抗预览共用同级期望护甲，适应装甲按转化后的护甲说明术法减免', () => {
  const level = 42
  const k = config.levelExpected.find(row => row.level === level).finalExpected.armor
  const t = getT()
  assert.equal(resistanceTooltip(t, level, 'armor', k), '承受来自【半步金丹】的敌人的物理伤害减免 50%')
  assert.equal(resistanceTooltip(t, level, 'magicRes', k / 3), '承受来自【半步金丹】的敌人的术法伤害减免 25%')
  assert.match(resistanceTooltip(t, level, 'magicRes', k, true), /按护甲结算。.*术法伤害减免 50%/)
})
