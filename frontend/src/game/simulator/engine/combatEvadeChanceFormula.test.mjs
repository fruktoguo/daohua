import '../../../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { calculateEvadeChance } from './combatEngine.ts'

// 闪避 vs 命中根号慢尾对抗概率边界门禁（总纲 §7.7.3 第 1 条）：
// 17 位有效数字字面量与服务端 C# CombatEvadeChanceFormulaTests 逐字共享，构成跨语言位级一致对拍。
const CASES = [
  [0, 0, 0],
  [0, 500, 0],
  [-50, 100, 0],
  [300, 100, 0.4], // r = 1 精确 40%
  [1000, 1000, 0.091028513389654814], // 中后期同等对抗压制在 ~9%~10%
  [150, 50, 0.25331073074903743],
  [50, 150, 0.0019439587274910110],
  [200, 100, 0.20050638144502012],
  [1e9, 1e9, 0.10301729414332253],
  [1e300, 1e300, 0.10301730706600562], // 等比放大 r→0.5 收敛，无 NaN
  [5, 10000, 1.5392949356467330e-11],
  [1e300, 0, 1.0], // r 巨大：直接三次方必溢出 Infinity/Infinity = NaN，倒数稳定式收敛 1
  [400, 0, 0.79012345679012341], // r = 4 高闪避端慢尾
]

test('闪避根号慢尾对抗概率与服务端 C# 逐位一致：r=1 精确 40%、超大数值无 NaN', () => {
  for (const [evasion, accuracy, expected] of CASES) {
    const actual = calculateEvadeChance(evasion, accuracy)
    assert.ok(!Number.isNaN(actual), `E=${evasion} A=${accuracy} 不得产出 NaN`)
    assert.equal(actual, expected, `E=${evasion} A=${accuracy}`)
  }
})

test('面板 calculateDodgeContestRate 与模拟器 calculateEvadeChance 同式同值', async () => {
  const { calculateDodgeContestRate } = await import('../../combatConstants.ts')
  for (const [evasion, accuracy] of CASES) {
    assert.equal(calculateDodgeContestRate(evasion, accuracy), calculateEvadeChance(evasion, accuracy))
  }
})
