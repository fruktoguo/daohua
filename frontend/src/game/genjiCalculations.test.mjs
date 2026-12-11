import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const {
  calculateGenjiCap,
  calculateMaxAffordableGenjiSteps,
  isGenjiUnlocked,
  resolveEffectiveRootPoints,
  resolveGenjiBonusPoints,
  resolveGenjiCondenseCost,
  resolveGenjiRelativeMultiplier,
  resolveRequiredZhujiPills,
  shouldShowCondenseGenjiForBreakthrough,
} = await import('./genjiCalculations.ts')

test('根基上限表与服务端档位覆盖规则逐位对齐', () => {
  assert.equal(calculateGenjiCap(29), 0)
  assert.equal(calculateGenjiCap(30), 30)
  assert.equal(calculateGenjiCap(31), 50)
  assert.equal(calculateGenjiCap(34), 66)
  assert.equal(calculateGenjiCap(40), 98)
  assert.equal(calculateGenjiCap(42), 106)
  assert.equal(calculateGenjiCap(43), 126)
  assert.equal(calculateGenjiCap(126), 638)
  assert.equal(calculateGenjiCap(127), 658)
})

test('根基六维加成向上取整与筑基 99 点门槛引导判定', () => {
  assert.equal(resolveGenjiBonusPoints(90, 0), 0)
  assert.equal(resolveGenjiBonusPoints(90, 10), 9)
  assert.equal(resolveGenjiBonusPoints(90, 11), 10)
  assert.equal(resolveGenjiBonusPoints(96, 33), 32)

  assert.equal(isGenjiUnlocked(29, false, 0, true), false)
  assert.equal(isGenjiUnlocked(30, false, 0, false), false)
  assert.equal(isGenjiUnlocked(30, false, 0, true), true)
  assert.equal(isGenjiUnlocked(30, true, 1, false), true)
  assert.equal(isGenjiUnlocked(31, false, 0, false), true)

  assert.equal(shouldShowCondenseGenjiForBreakthrough(30, 98, true), true)
  assert.equal(shouldShowCondenseGenjiForBreakthrough(30, 99, true), false)
  assert.equal(shouldShowCondenseGenjiForBreakthrough(31, 50, true), false)
})

test('根基消耗曲线前 50% 降费与后 50% 对称守恒一致', () => {
  const cap = 30
  assert.equal(resolveGenjiRelativeMultiplier(0, cap), 0.2)
  assert.equal(resolveGenjiRelativeMultiplier(15, cap), 1.0)

  let sum = 0
  for (let k = 0; k < cap; k++) {
    const m = resolveGenjiRelativeMultiplier(k, cap)
    assert.ok(m > 0 && m < 2.0)
    sum += m
  }
  assert.ok(Math.abs(sum - cap) < 1e-9)

  assert.equal(resolveGenjiCondenseCost(100000, 0, 30), 10000)
  assert.equal(resolveGenjiCondenseCost(100000, 15, 30), 50000)
})

test('resolveRequiredZhujiPills：严格对齐 GenjiRules.ResolveRequiredZhujiPills 的 80% 抵扣与 1000 万向上取整边界', () => {
  assert.equal(resolveRequiredZhujiPills(Number.NaN), 0)
  assert.equal(resolveRequiredZhujiPills(Number.POSITIVE_INFINITY), 0)
  assert.equal(resolveRequiredZhujiPills(0), 0)
  assert.equal(resolveRequiredZhujiPills(-100), 0)

  // 正修为最小保底 1 颗
  assert.equal(resolveRequiredZhujiPills(1), 1)
  assert.equal(resolveRequiredZhujiPills(500_000), 1)

  // 12,500,000 * 0.8 = 10,000,000 -> 恰好 1 颗；12,500,010 * 0.8 = 10,000,008 -> 进位 2 颗
  assert.equal(resolveRequiredZhujiPills(12_500_000), 1)
  assert.equal(resolveRequiredZhujiPills(12_500_010), 2)

  // 90,000,000 * 0.8 = 72,000,000 -> 8 颗；100,000,000 * 0.8 = 80,000,000 -> 8 颗；100,000,100 * 0.8 = 80,000,080 -> 9 颗
  assert.equal(resolveRequiredZhujiPills(90_000_000), 8)
  assert.equal(resolveRequiredZhujiPills(100_000_000), 8)
  assert.equal(resolveRequiredZhujiPills(100_000_100), 9)
})

test('calculateMaxAffordableGenjiSteps：覆盖零值/满上限守卫、纯修为推算、满丹抵扣及中途丹尽无缝回落原价', () => {
  assert.deepEqual(
    calculateMaxAffordableGenjiSteps(0, 200_000_000, 0, 20, true, 10),
    { steps: 0, totalExpCost: 0, pillsConsumed: 0, pillDiscountedSteps: 0, plainSteps: 0 },
  )
  assert.deepEqual(
    calculateMaxAffordableGenjiSteps(500_000_000, 200_000_000, 20, 20, true, 10),
    { steps: 0, totalExpCost: 0, pillsConsumed: 0, pillDiscountedSteps: 0, plainSteps: 0 },
  )

  // expCap = 200,000,000, maxCap = 40 (half = 20)：
  // pt = 20 时 mult = 1.0 -> plainCost = 100,000,000 (需 8 颗丹，折后 20,000,000)
  // pt = 21 时 plainCost = round(100,000,000 * (1 + 16.8 / 380)) = 104,421,053 (需 9 颗丹，折后 20,884,211)
  const step20Plain = resolveGenjiCondenseCost(200_000_000, 20, 40, false)
  const step20Pill = resolveGenjiCondenseCost(200_000_000, 20, 40, true)
  const step21Plain = resolveGenjiCondenseCost(200_000_000, 21, 40, false)
  const step21Pill = resolveGenjiCondenseCost(200_000_000, 21, 40, true)
  assert.equal(step20Plain, 100_000_000)
  assert.equal(step20Pill, 20_000_000)
  assert.equal(step21Plain, 104_421_053)
  assert.equal(step21Pill, 20_884_211)

  // 1) 未勾选筑基丹：即使背包有 20 颗也不消耗，150M 修为仅够凝练第 20 点（100M），不够第 21 点（104.42M）
  const plainOnly = calculateMaxAffordableGenjiSteps(150_000_000, 200_000_000, 20, 40, false, 20)
  assert.deepEqual(plainOnly, {
    steps: 1,
    totalExpCost: 100_000_000,
    pillsConsumed: 0,
    pillDiscountedSteps: 0,
    plainSteps: 1,
  })

  // 2) 勾选筑基丹且丹药充足（20 颗 >= 8 + 9 = 17 颗）：41M 修为可连续折后凝练 2 步（20M + 20.88M = 40.88M）
  const fullPill = calculateMaxAffordableGenjiSteps(41_000_000, 200_000_000, 20, 40, true, 20)
  assert.deepEqual(fullPill, {
    steps: 2,
    totalExpCost: step20Pill + step21Pill,
    pillsConsumed: 17,
    pillDiscountedSteps: 2,
    plainSteps: 0,
  })

  // 3) 混合跨界边界：勾选筑基丹但仅有 12 颗（第 1 步耗 8 颗剩 4 颗 < 第 2 步所需的 9 颗），
  //    第 2 步必须无缝回退为原价 104,421,053 修为继续推算，总耗 20,000,000 + 104,421,053 = 124,421,053 <= 150,000,000
  const mixedSteps = calculateMaxAffordableGenjiSteps(150_000_000, 200_000_000, 20, 40, true, 12)
  assert.deepEqual(mixedSteps, {
    steps: 2,
    totalExpCost: step20Pill + step21Plain,
    pillsConsumed: 8,
    pillDiscountedSteps: 1,
    plainSteps: 1,
  })

  // 顺带校验境界上限与有效六维向上取整基础关系
  assert.equal(calculateGenjiCap(30), 30)
  assert.equal(resolveGenjiBonusPoints(80, 20), 16)
  assert.equal(resolveEffectiveRootPoints(83, 20), 100)
})
