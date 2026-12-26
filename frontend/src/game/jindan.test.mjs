import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  resolveAttributesCore,
  createDefaultProfile,
  restoreToState,
} from './simulator/engine/attributeResolver.ts'
import { buildGameDataCatalog } from './simulator/engine/catalog.ts'
import { EMPTY_LINGGEN, resolveJindanExtraTraitCapacity } from './simulator/engine/rules.ts'
import { EMPTY_BUILDING_EFFECTS } from './simulator/engine/types.ts'
import { validateMember } from './simulator/engine/validator.ts'

const loadSimulatorCatalog = () =>
  buildGameDataCatalog(JSON.parse(readFileSync(new URL('./simulator/data/simulatorCatalog.json', import.meta.url), 'utf8')))

test('TS 模拟器金丹独立乘区（灵根 × 金丹累乘）与特殊点数通道与服务端严格同构', () => {
  const catalog = loadSimulatorCatalog()
  const linggen = { metal: 100, wood: 100, water: 100, fire: 100, earth: 100 }
  const core = { staminaExp: 0, meridiansExp: 0, attackExp: 0, boneExp: 0, agilityExp: 0, consciousnessExp: 0 }

  const resolve = pathId => resolveAttributesCore(42, [], [], [], null, core, [], catalog, EMPTY_BUILDING_EFFECTS,
    null, null, linggen, 0, null, pathId, pathId ? { [pathId]: 9 } : null)
  const base = resolve(null)
  const tianzhu = resolve('jindan.tianzhu')
  const xumi = resolve('jindan.xumi')
  const qianren = resolve('jindan.qianren')

  assert.ok(Math.abs(tianzhu.critical - base.critical * 1.45) < 1e-6, '天诛暴击必须与火灵根独立相乘 ×1.45')
  assert.equal(tianzhu.criticalDamagePoints, base.criticalDamagePoints + 45)
  assert.equal(tianzhu.independentMultiplierLayers?.map(l => l.sourceId).join(','), 'linggen,jindan')

  assert.ok(Math.abs(xumi.armor - base.armor * 1.36) < 1e-6)
  assert.ok(Math.abs(xumi.magicResistance - base.magicResistance * 1.36) < 1e-6)

  assert.equal(resolve('jindan.qisha').physicalDamageBonusPoints, base.physicalDamageBonusPoints + 90)
  assert.equal(resolve('jindan.taixu').spellDamageBonusPoints, base.spellDamageBonusPoints + 90)
  assert.equal(resolve('jindan.wanfa').skillBonusPoints, base.skillBonusPoints + 90)
  assert.equal(resolve('jindan.wuji').totalDamageBonusPoints, base.totalDamageBonusPoints + 72)
  assert.equal(resolve('jindan.liuguang').actionSpeedPoints, base.actionSpeedPoints + 72)
  assert.equal(qianren.basicAttackBonusPoints, base.basicAttackBonusPoints + 90)
  assert.equal(qianren.attackSpeedPoints, base.attackSpeedPoints + 90)
  assert.equal(resolve('jindan.buxiu').damageAbsorptionPoints, base.damageAbsorptionPoints + 72)
  assert.equal(resolve('jindan.qinghua').effects.healingBonusPoints, base.effects.healingBonusPoints + 108)
  assert.equal(resolve('jindan.tianshang').effects.damageReflectPoints, base.effects.damageReflectPoints + 90)
})

test('鸿钧特质额外容量与模拟器档案校验边界', () => {
  assert.equal(resolveJindanExtraTraitCapacity('jindan.hongjun', 1), 2)
  assert.equal(resolveJindanExtraTraitCapacity('jindan.hongjun', 8), 16)
  assert.equal(resolveJindanExtraTraitCapacity('jindan.hongjun', 9), 20)
  assert.equal(resolveJindanExtraTraitCapacity('jindan.tianzhu', 9), 0)

  const catalog = loadSimulatorCatalog()
  const profile = {
    ...createDefaultProfile(catalog),
    realmLevel: 42,
    jindanActivePathId: 'jindan.changsheng',
    jindanPathGrades: { 'jindan.changsheng': 9 },
  }
  validateMember(profile, 0, catalog)
  const envNode = { nodeId: 'node.cloud-peak', buildings: [], effects: {}, usages: [] }
  const state = restoreToState(profile, 0, 'node.cloud-peak', envNode, catalog, 1000)
  const baseProfile = { ...createDefaultProfile(catalog), realmLevel: 42 }
  const baseState = restoreToState(baseProfile, 0, 'node.cloud-peak', envNode, catalog, 1000)
  assert.ok(Math.abs(state.maxHitpoints - baseState.maxHitpoints * 1.45) < 1e-6)

  // 未证得品阶却激活道途必须被模拟器校验拦截
  assert.throws(() => validateMember({
    ...createDefaultProfile(catalog),
    jindanActivePathId: 'jindan.tianzhu',
    jindanPathGrades: {},
  }, 0, catalog))
  assert.ok(EMPTY_LINGGEN.fire === 0)
})

test('金丹天劫严格隐藏于历练与战斗快捷列表，且半步金丹满修走「选择道途 → 重新选择道途+渡劫 → 击破首重后解锁突破凝丹」三阶段与双重二次确认', () => {
  const arenaSrc = readFileSync(new URL('../components/CombatArena.tsx', import.meta.url), 'utf8')
  const appSrc = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
  const insightSrc = readFileSync(new URL('../components/InsightPage.tsx', import.meta.url), 'utf8')
  const panelSrc = readFileSync(new URL('../components/JindanPanel.tsx', import.meta.url), 'utf8')

  assert.match(arenaSrc, /const availableActions = useMemo\(\(\) => actions\.filter\(action => \([\s\S]*?!action\.hiddenFromCatalog[\s\S]*?action\.executionKind !== 'tribulation'/)
  assert.match(appSrc, /const visibleActions = useMemo\(\(\) => actions\.filter\(action => \([\s\S]*?!action\.hiddenFromCatalog[\s\S]*?action\.executionKind !== 'tribulation'/)
  // 已开过劫但扣费后修为不足时，仍须保留重选与凝丹入口，只有开劫受限。
  assert.match(insightSrc, /const showJindanSubTab = realmLevel >= JINDAN_REALM_LEVEL && \(jindanHasStarted \|\| jindanCanTribulate\)/)
  assert.match(insightSrc, /const showCondenseJindanBtn = !showOpenGateBtn\s+&& showJindanSubTab && realmLevel === JINDAN_REALM_LEVEL && !hasAnyJindan/)
  assert.match(insightSrc, /const jindanExpCost = authoritativeExpToNext \* JINDAN_EXP_COST_RATIO/)
  assert.match(panelSrc, /state\.stats\.jindanCanTribulate === true[\s\S]*?blockedNeedHalfExp/)
  assert.equal(panelSrc.match(/<TribulationMetrics expCost=\{expCost\}/g)?.length, 2, '金丹页和开劫确认均须展示费用与增益')
  assert.match(insightSrc, /showCondenseJindanBtn && !jindanSelectedPathId/)
  assert.match(insightSrc, /insight\.jindan\.chooseBtn/)
  assert.match(insightSrc, /insight\.jindan\.reselectBtn[\s\S]*?insight\.jindan\.tribulateBtn[\s\S]*?jindanSelectedPendingWave >= 1[\s\S]*?insight\.breakthroughBtn/)
  assert.match(panelSrc, /export const JindanChoosePathModal/)
  assert.match(panelSrc, /export const JindanCondenseConfirmModal/)
  assert.match(panelSrc, /progression\.jindan\.choose/)
  assert.match(panelSrc, /progression\.jindan\.condense/)
  assert.match(panelSrc, /progression\.jindan\.tribulation/)
  assert.match(panelSrc, /useUiStore\.getState\(\)\.setActiveTab\('combat'\)/)
})
