import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles: [bundle] } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    contents: `export { calculateActionYieldPreview, resolveCultivationSpiritStoneState } from './actionCalculations'`,
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logOverride: { 'empty-import-meta': 'silent' },
  define: {
    'import.meta.env.DEV': 'true',
  },
})

const compiled = { exports: {} }
new Function('require', 'module', 'exports', bundle.text)(createRequire(import.meta.url), compiled, compiled.exports)
const { calculateActionYieldPreview, resolveCultivationSpiritStoneState } = compiled.exports

const lianjingAction = {
  id: 'cultivation.lianjing-huaqi',
  name: '炼精化气',
  type: 'cultivation',
  level: 18,
  durationSeconds: 10,
  yields: [
    { kind: 'experience', per: 'repeat', amount: 130 },
    { kind: 'mana', per: 'repeat', amount: 100 },
    { kind: 'rootexp', per: 'repeat', amount: 65, aspect: 'meridians' },
  ],
}

test('修炼灵石注灵：余额充足按档位倍率预览，余额不足降级为 1× 并输出降级状态', () => {
  // 炼精化气 Lv18 属 T2（系数 2×），高阶注灵每轮需 200 灵石（4× 倍率）
  const sufficient = resolveCultivationSpiritStoneState(
    lianjingAction,
    { spiritStone: 200 },
    [{ itemId: 'currency.spirit-stone', amount: 200 }],
  )
  assert.equal(sufficient.snappedCost, 200)
  assert.equal(sufficient.isSufficient, true)
  assert.equal(sufficient.isDegraded, false)
  assert.equal(sufficient.effectiveMultiplier, 4.0)

  const sufficientPreview = calculateActionYieldPreview({
    action: lianjingAction,
    inventory: [{ itemId: 'currency.spirit-stone', amount: 200 }],
    items: [],
    parameters: { spiritStone: 200 },
  })
  const sufficientExp = sufficientPreview.resourceYields.find(r => r.kind === 'experience')
  assert.equal(sufficientExp.finalAmount, 520)
  assert.equal(sufficientPreview.cultivation?.spiritStoneDegraded, false)
  assert.equal(sufficientPreview.bonuses.some(b => b.type === 'spiritStone' && b.tag === '+300%'), true)

  // 灵石余额不足（199 或 0）：按总纲 §6.4.3 自动回退 1.0×，不中断队列
  const degraded = resolveCultivationSpiritStoneState(
    lianjingAction,
    { spiritStone: 200 },
    [{ itemId: 'currency.spirit-stone', amount: 199 }],
  )
  assert.equal(degraded.snappedCost, 200)
  assert.equal(degraded.isSufficient, false)
  assert.equal(degraded.isDegraded, true)
  assert.equal(degraded.effectiveMultiplier, 1.0)

  const degradedPreview = calculateActionYieldPreview({
    action: lianjingAction,
    inventory: [{ itemId: 'currency.spirit-stone', amount: 0 }],
    items: [],
    parameters: { spiritStone: 200 },
  })
  const degradedExp = degradedPreview.resourceYields.find(r => r.kind === 'experience')
  assert.equal(degradedExp.finalAmount, 130)
  assert.equal(degradedPreview.cultivation?.spiritStoneDegraded, true)
  assert.equal(degradedPreview.cultivation?.spiritStoneInjectCost, 200)
  const degradedBonus = degradedPreview.bonuses.find(b => b.type === 'spiritStone')
  assert.ok(degradedBonus)
  assert.equal(degradedBonus.multiplier, 1.0)
  assert.match(degradedBonus.tag, /灵石不足/)
})

test('技艺特质行动预览：流水线速度+200%且零感悟、慢工×3耗时且排除底蕴配方、温故知新+40%经验', () => {
  const alchemyAction = {
    id: 'alchemy.refine-normal-pill',
    name: '普通炼丹',
    type: 'alchemy',
    technique: 'alchemy',
    level: 10,
    durationSeconds: 12,
    yields: [
      { kind: 'item', per: 'repeat', id: 'item.test-pill', amount: 1 },
      { kind: 'rootexp', per: 'repeat', amount: 20, aspect: 'consciousness' },
    ],
  }
  const foundationAlchemy = {
    ...alchemyAction,
    id: 'alchemy.refine-zhuji-pill',
    name: '筑基丹',
    inputs: { 'item.ganwu': 12_000_000 },
  }

  // 1. 流水线 + 温故知新：速度除 3（12 -> 4s），整栏感悟归零（零感悟优先于温故知新）
  const pipelinePreview = calculateActionYieldPreview({
    action: alchemyAction,
    inventory: [],
    items: [],
    stats: {
      traitIds: ['trait.liushuixian', 'trait.wenguzhixin'],
      unlockedTraits: [
        { id: 'trait.liushuixian', level: 1 },
        { id: 'trait.wenguzhixin', level: 1 },
      ],
    },
  })
  assert.ok(Math.abs(pipelinePreview.actualDurationSeconds - 4) < 1e-9)
  assert.equal(pipelinePreview.suppressInsights, true)
  assert.equal(pipelinePreview.rootExpYields.length, 0)
  assert.equal(pipelinePreview.techniqueExpBonusRatio, 0)

  // 2. 慢工出细活 + 循火（+10%）：普通配方先除 1.1 再乘 3，期望增产 +20%
  const slowPreview = calculateActionYieldPreview({
    action: alchemyAction,
    inventory: [],
    items: [],
    stats: {
      traitIds: ['trait.manggongchuxihuo', 'trait.xunhuo'],
      unlockedTraits: [
        { id: 'trait.manggongchuxihuo', level: 1 },
        { id: 'trait.xunhuo', level: 1 },
      ],
    },
  })
  assert.ok(Math.abs(slowPreview.actualDurationSeconds - (12 / 1.1) * 3) < 1e-9)
  assert.ok(Math.abs((slowPreview.slowCraftExtraOutputRatio ?? 0) - 0.2) < 1e-9)

  // 3. 底蕴配方（筑基丹）：慢工整体不生效（耗时保持 12s，额外产出为 0）
  const foundationPreview = calculateActionYieldPreview({
    action: foundationAlchemy,
    inventory: [],
    items: [],
    stats: {
      traitIds: ['trait.manggongchuxihuo', 'trait.wenguzhixin'],
      unlockedTraits: [
        { id: 'trait.manggongchuxihuo', level: 20 },
        { id: 'trait.wenguzhixin', level: 1 },
      ],
    },
  })
  assert.ok(Math.abs(foundationPreview.actualDurationSeconds - 12) < 1e-9)
  assert.equal(foundationPreview.slowCraftExtraOutputRatio, 0)
  assert.ok(Math.abs((foundationPreview.techniqueExpBonusRatio ?? 0) - 0.4) < 1e-9)
})

test('持续消耗品：采集速度和制造增产只读取当前装备，不沿用充能时点数', () => {
  const itemId = 'item.test'
  const qiwu = 'equipment.qiwu-test'
  const preview = (gather, worn) => {
    const bar = gather ? 'exploration' : 'alchemy'
    return calculateActionYieldPreview({
      action: { id: 'test', type: bar, technique: gather ? 'gathering' : bar, durationSeconds: 10, yields: [] },
      inventory: [], stats: { realmLevel: 54 },
      items: [{ itemId, name: '测试', isContinuous: true, durationSeconds: 300, usableBars: [bar],
        techniqueSpeedRatio: 0.3, alchemyMultiplier: 1.2 }],
      autoUseSlots: { [bar]: [{ enabled: true, itemId, remainingDurationSeconds: 120, consumableEffectPoints: 12 }] },
      combat: { equipment: worn ? [{ itemId: qiwu }] : [] },
      equipmentCatalog: [{ equipmentId: qiwu, slot: 'qiwu', flatStats: { consumableEffectPoints: 6 } }],
    })
  }
  const boosted = preview(true, true)
  assert.ok(boosted.bonuses.some(b => b.tag.includes('31.8%')))
  assert.ok(boosted.actualDurationSeconds < preview(true, false).actualDurationSeconds)
  assert.equal(preview(false, true).bonuses.find(b => b.type === 'pill').tag, '+21.2%')
  assert.equal(preview(false, false).bonuses.find(b => b.type === 'pill').tag, '+20%')
})
