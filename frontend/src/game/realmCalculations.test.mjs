import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

const {
  calculateRealmInfo,
  calculateRealmProgress,
  serverExpToNextCap,
  TECHNIQUE_EXP_TO_NEXT,
  calculateTechniqueProgress,
  techniqueEarlyDiscountRatio,
  REALM_LEVEL_UPGRADE_EXP_TO_NEXT,
  earlyUpgradeDiscountRatio,
  getRootCumulativeExpForLevel,
} = await import('./combatConstants.ts')

test('境界判定：Lv.18（叩天门）在有本层修为经验时不跃迁为修真段或飞升', () => {
  // 零经验 Lv.18
  const info0 = calculateRealmInfo(0, 18)
  assert.equal(info0.stageName, '凡俗')
  assert.equal(info0.phaseName, '天')
  assert.equal(info0.minorName, '叩天门')
  assert.equal(info0.rankChar, '天')
  assert.equal(info0.fullDisplayName, '凡俗 [天] 叩天门')

  // 有经验（如 0.3% 进度）的 Lv.18，绝不可因浮点数比较下溢成“飞升”与“game.realm.digit.0”
  const infoWithExp = calculateRealmInfo(2400, 18)
  assert.equal(infoWithExp.stageName, '凡俗')
  assert.equal(infoWithExp.phaseName, '天')
  assert.equal(infoWithExp.minorName, '叩天门')
  assert.equal(infoWithExp.rankChar, '天')
  assert.equal(infoWithExp.fullDisplayName, '凡俗 [天] 叩天门')
  assert.ok(!infoWithExp.minorName.includes('飞升'), '小境界不应包含飞升')
  assert.ok(!infoWithExp.minorName.includes('digit.0'), '小境界不应包含未本地化的 digit.0')
})

test('境界判定：凡俗段内（武/玄/天）阶段字不因本层有微量经验而提前跳段', () => {
  // Lv.6 凡俗（武阶段第 6 级，养气）：有经验时仍保持“武”，不能提前跳到“玄”
  const lv6 = calculateRealmInfo(100, 6)
  assert.equal(lv6.stageName, '凡俗')
  assert.equal(lv6.phaseName, '武')
  assert.equal(lv6.rankChar, '武')
  assert.equal(lv6.minorName, '养气')

  // Lv.7 凡俗（跨入玄阶段第 1 级，通脉）
  const lv7 = calculateRealmInfo(0, 7)
  assert.equal(lv7.phaseName, '玄')
  assert.equal(lv7.rankChar, '玄')
  assert.equal(lv7.minorName, '通脉')

  // Lv.12 凡俗（玄阶段第 6 级，天玑）：有经验时仍保持“玄”，不能提前跳到“天”
  const lv12 = calculateRealmInfo(100, 12)
  assert.equal(lv12.phaseName, '玄')
  assert.equal(lv12.rankChar, '玄')
  assert.equal(lv12.minorName, '天玑')

  // Lv.13 凡俗（跨入天阶段第 1 级，天璇）
  const lv13 = calculateRealmInfo(0, 13)
  assert.equal(lv13.phaseName, '天')
  assert.equal(lv13.rankChar, '天')
  assert.equal(lv13.minorName, '天璇')
})

test('境界判定：修真九大境界与终极飞升命名与阶段自洽', () => {
  // Lv.19 练气一层
  const lv19 = calculateRealmInfo(0, 19)
  assert.equal(lv19.stageName, '练气')
  assert.equal(lv19.minorName, '练气一层')
  assert.equal(lv19.phaseName, '初')
  assert.equal(lv19.rankChar, '初')

  // Lv.28 练气巅峰（第10层）
  const lv28 = calculateRealmInfo(0, 28)
  assert.equal(lv28.stageName, '练气')
  assert.equal(lv28.minorName, '练气巅峰')
  assert.equal(lv28.rankChar, '极')

  // Lv.29 练气大圆满（第11层）
  const lv29 = calculateRealmInfo(0, 29)
  assert.equal(lv29.stageName, '练气')
  assert.equal(lv29.minorName, '练气大圆满')
  assert.equal(lv29.rankChar, '极')

  // Lv.30 半步筑基（第12层）
  const lv30 = calculateRealmInfo(0, 30)
  assert.equal(lv30.stageName, '练气')
  assert.equal(lv30.minorName, '半步筑基')
  assert.equal(lv30.rankChar, '极')

  // Lv.31 筑基一层
  const lv31 = calculateRealmInfo(0, 31)
  assert.equal(lv31.stageName, '筑基')
  assert.equal(lv31.minorName, '筑基一层')
  assert.equal(lv31.rankChar, '初')

  // Lv.126 半步飞升
  const lv126 = calculateRealmInfo(0, 126)
  assert.equal(lv126.stageName, '渡劫')
  assert.equal(lv126.minorName, '半步飞升')
  assert.equal(lv126.rankChar, '极')

  // Lv.127 飞升
  const lv127 = calculateRealmInfo(0, 127)
  assert.equal(lv127.stageName, '飞升')
  assert.equal(lv127.minorName, '飞升')
  assert.equal(lv127.rankChar, '极')
  assert.equal(lv127.fullDisplayName, '飞升 [极] 飞升')
})

test('入天门乘区瓶颈：进度与满修判定必须用服务端权威 expToNextLinggen，而非本地曲线', () => {
  // 复现证据：Lv.18 削减后本地瓶颈 486000，五系齐全灵根乘区 3.0 取整后 → 权威瓶颈 1460000。
  // 修前前端只读本地静态表，486000/486000 就已显示圆满并允许点突破，服务端却回「修为未满」。
  const bare = calculateRealmProgress(486000, 18)
  assert.equal(bare.expToNext, 486000)
  assert.equal(bare.progressPercentage, 100)

  const cap = serverExpToNextCap(1460000, 18)
  assert.equal(cap, 1460000)
  const authoritative = calculateRealmProgress(486000, 18, cap)
  assert.equal(authoritative.expToNext, 1460000)
  assert.equal(authoritative.currentLayerExp, 486000)
  assert.ok(Math.abs(authoritative.progressPercentage - 486000 / 1460000 * 100) < 1e-9)
  assert.ok(authoritative.progressPercentage < 99.99, '满修误判会让按钮在未满时可用')

  // 达到权威瓶颈后才算圆满
  const full = calculateRealmProgress(1460000, 18, cap)
  assert.equal(full.currentLayerExp, 1460000)
  assert.equal(full.progressPercentage, 100)
  assert.equal(full.level, 18)
  assert.equal(full.totalLevel, 19)

  // 满修为未突破时，RealmInfo.level 仍保持真实等级 18（不得随 totalLevel 虚高为 19）
  const fullInfo = calculateRealmInfo(1460000, 18, cap)
  assert.equal(fullInfo.level, 18)
  assert.equal(fullInfo.totalLevel, 19)
  assert.equal(fullInfo.layerProgress, 100)
  assert.equal(fullInfo.minorName, '叩天门')

  // 无灵根显式边界下满修同样保持真实等级不虚高
  const bareFullInfo = calculateRealmInfo(500, 1)
  assert.equal(bareFullInfo.level, 1)
  assert.equal(bareFullInfo.totalLevel, 2)
  assert.equal(bareFullInfo.layerProgress, 100)

  // RealmBadge 悬浮提示必须读取真实整数境界 level，而非连续插值 totalLevel
  const testDir = dirname(fileURLToPath(import.meta.url))
  const badgeSource = readFileSync(resolve(testDir, '../components/RealmBadge.tsx'), 'utf8')
  assert.match(badgeSource, /realmInfo\.level/)
  assert.doesNotMatch(badgeSource, /realmInfo\.totalLevel/)

  // 缺省/非法授权值回退本地曲线：老快照或满级时不得把进度算成 0 或 NaN
  assert.equal(serverExpToNextCap(undefined, 18), undefined)
  assert.equal(serverExpToNextCap(0, 18), undefined)
  assert.equal(serverExpToNextCap(Number.NaN, 18), undefined)
  assert.equal(serverExpToNextCap(1460000, 127), undefined)
  assert.equal(calculateRealmProgress(486000, 18, undefined).progressPercentage, 100)
})

test('升级经验削减曲线：境界、六维与技艺前 30 段线性削减锚点严格对齐', () => {
  assert.equal(TECHNIQUE_EXP_TO_NEXT[0], 500)
  assert.equal(TECHNIQUE_EXP_TO_NEXT[1], 993)
  assert.equal(TECHNIQUE_EXP_TO_NEXT[17], 486000)
  assert.equal(TECHNIQUE_EXP_TO_NEXT[28], 9160000)
  assert.equal(TECHNIQUE_EXP_TO_NEXT[29], 12600000)
  assert.equal(TECHNIQUE_EXP_TO_NEXT[30], 15200000)
  assert.equal(techniqueEarlyDiscountRatio(1), 0.95)
  assert.equal(techniqueEarlyDiscountRatio(30), 0)
  assert.equal(techniqueEarlyDiscountRatio(31), 0)
  assert.equal(earlyUpgradeDiscountRatio(1), 0.95)
  assert.equal(earlyUpgradeDiscountRatio(15), 0.95 * 15 / 29)
  assert.equal(REALM_LEVEL_UPGRADE_EXP_TO_NEXT[0], 500)
  assert.equal(REALM_LEVEL_UPGRADE_EXP_TO_NEXT[17], 486000)
  assert.equal(REALM_LEVEL_UPGRADE_EXP_TO_NEXT[28], 9160000)
  assert.equal(REALM_LEVEL_UPGRADE_EXP_TO_NEXT[29], 12600000)
  assert.equal(calculateRealmProgress(499, 1).progressPercentage < 100, true)
  assert.equal(calculateRealmProgress(500, 1).expToNext, 500)
  assert.equal(getRootCumulativeExpForLevel(1), 500)
  assert.equal(getRootCumulativeExpForLevel(3), 1500)
  assert.equal(getRootCumulativeExpForLevel(4), 2000)
  assert.equal(getRootCumulativeExpForLevel(5), 2664)
  assert.equal(calculateRealmProgress(1526733).level, 19)
  assert.deepEqual(calculateTechniqueProgress(500), { level: 1, currentLayerExp: 0, expToNext: 993, progressPercentage: 0 })
  assert.equal(calculateTechniqueProgress(1526733).level, 18)
  assert.equal(calculateTechniqueProgress(1526732).level, 17)
})
