import { resolveQiwu } from './qiwu.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyWorldTravelSpeed,
  calculateWorldTravelSpeed,
} from './worldTravelSpeed.ts'

test('奇物双槽独立强化，调换顺序不影响赶路与增效', () => {
  const gear = ['wenyuyaochu', 'chengfengzhuye'].map((name, i) => ({ itemId: 'equipment.qiwu-' + name, enhancementLevel: i + 1 }))
  const catalog = gear.map(({ itemId }, i) => ({ equipmentId: itemId, slot: 'qiwu',
    flatStats: i ? { travelSpeedPoints: 100 } : { consumableEffectPoints: 6 } }))
  const result = resolveQiwu(gear, catalog, 19)
  assert.equal(result.travelSpeedPoints, 100 * 1.05 ** 2)
  assert.equal(result.consumableEffectPoints, 6 * 1.05)
  assert.deepEqual(resolveQiwu(gear.reverse(), catalog, 19), result)
})

test('奇物移速与境界加算，强化小数仅在展示时舍入，未达穿戴等级不计入', () => {
  const itemId = 'equipment.qiwu-zhaohaikunyi'
  const catalog = [{ equipmentId: itemId, slot: 'qiwu', level: 54, flatStats: { travelSpeedPoints: 250 } }]
  const gear = [{ itemId, enhancementLevel: 20 }]
  assert.equal(resolveQiwu(gear, catalog, 53).travelSpeedPoints, 0)
  const speed = calculateWorldTravelSpeed(54, resolveQiwu(gear, catalog, 54).travelSpeedPoints)
  assert.equal(speed.speedPercent, 908.32)
  assert.equal(applyWorldTravelSpeed(60, speed.multiplier), 60 / ((245 + 250 * 1.05 ** 20) / 100))
})

test('大地图境界移速：凡俗段与修真段各档位与服务端 WorldTravelRules 逐位对齐', () => {
  const cases = [
    // [level, midBreaks, majorBreaks, bonusPoints, speedPercent, multiplier]
    [0, 0, 0, 0, 100, 1.0],
    [1, 0, 0, 0, 100, 1.0],
    [6, 0, 0, 0, 100, 1.0],
    [7, 1, 0, 5, 105, 1.05],
    [12, 1, 0, 5, 105, 1.05],
    [13, 2, 0, 10, 110, 1.1],
    [18, 2, 0, 10, 110, 1.1],
    [19, 2, 1, 40, 140, 1.4],     // 练气·初（大境界入口不叠加中境界）
    [22, 3, 1, 45, 145, 1.45],    // 练气·中
    [25, 4, 1, 50, 150, 1.5],     // 练气·后
    [28, 5, 1, 55, 155, 1.55],    // 练气·极
    [30, 5, 1, 55, 155, 1.55],    // 半步筑基
    [31, 5, 2, 85, 185, 1.85],    // 筑基·初（不重复计中境界）
    [43, 8, 3, 130, 230, 2.3],    // 金丹·初
    [67, 14, 5, 220, 320, 3.2],   // 化神·初
    [126, 29, 9, 415, 515, 5.15], // 半步飞升
    [127, 29, 10, 445, 545, 5.45], // 飞升满级
    [999, 29, 10, 445, 545, 5.45], // 越界钳制
  ]

  for (const [level, midBreaks, majorBreaks, bonusPoints, speedPercent, multiplier] of cases) {
    const info = calculateWorldTravelSpeed(level)
    assert.deepEqual(info, {
      midBreaks,
      majorBreaks,
      bonusPoints,
      speedPercent,
      multiplier,
    }, `境界 Lv.${level} 移速结果不匹配`)
  }
})

test('大地图耗时折算：按移速倍率精确缩放并正确处理零值边界', () => {
  assert.equal(applyWorldTravelSpeed(14, calculateWorldTravelSpeed(19).multiplier), 10)
  assert.equal(applyWorldTravelSpeed(37, calculateWorldTravelSpeed(31).multiplier), 20)
  assert.equal(applyWorldTravelSpeed(0, 1.4), 0)
  assert.equal(applyWorldTravelSpeed(-5, 1.4), 0)
})
