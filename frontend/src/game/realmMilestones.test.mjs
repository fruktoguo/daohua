import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const { crossedMilestones, crossedGuides } = await import('./realmMilestones.ts')

test('首帧、未晋升和普通小层不触发特殊关口说明', () => {
  for (const [from, to] of [[undefined, 43], [43, 43], [43, 42], [43, 44]]) {
    assert.deepEqual(crossedMilestones(from, to), [])
  }
})

test('跨级按序覆盖各关口，渡劫与真正进入金丹分开提示', () => {
  assert.deepEqual(crossedMilestones(17, 78).map(m => m.level), [18, 19, 30, 31, 42, 43, 54, 55, 66, 67, 78])
  assert.deepEqual(crossedMilestones(41, 42)[0].tips, ['tribulation'])
  assert.deepEqual(crossedMilestones(42, 43)[0].tips, ['conversion', 'artifact', 'reserve'])
})

const { levelGoal, featureLevel, helpTargetVisible, tabVisible, craftVisible, socialVisible, mapVisible, discoveryOf, readShowAll, writeShowAll } =
  await import('./featureGuide.ts')
const { hasTranslation } = await import('../i18n/index.ts')

test('晋升每层恰好一张引导，关口沿用专属说明，初次载入、同级和回退不补弹', () => {
  for (const [before, after] of [[undefined, 12], [10, 10], [3, 2]]) assert.deepEqual(crossedGuides(before, after), [])
  const guides = crossedGuides(1, 78)
  assert.deepEqual(guides.map(g => g.level), Array.from({ length: 77 }, (_, i) => i + 2))
  assert.deepEqual(guides.filter(g => g.tips.length), crossedMilestones(1, 78))
  for (const { level, tips } of guides) {
    if (tips.length) continue
    const { key, target } = levelGoal(level)
    for (const part of ['title', 'body', 'go']) assert.ok(hasTranslation(`app.guide.${key}.${part}`), `${level} / ${key} / ${part}`)
    assert.ok(helpTargetVisible(level, target), `Lv.${level} 死路`)
  }
  assert.equal(levelGoal(2).target.tab, 'market')
  assert.equal(levelGoal(7).target.page, 'loadout')
  assert.equal(levelGoal(12).key, 'dungeon')
})

test('导航、二级分类与帮助直达共享边界，全部显示只在当前角色生效', t => {
  for (const [check, id, level] of [
    [tabVisible, 'market', 2], [tabVisible, 'shop', 2], [tabVisible, 'codex', 3],
    [craftVisible, 'enhancement', 4], [craftVisible, 'formation', 5], [craftVisible, 'talisman', 5],
    [socialVisible, 'party', 3], [socialVisible, 'dongfu', 6], [mapVisible, 'buildings', 6],
    [tabVisible, 'auction', 8], [tabVisible, 'numbers', 9], [socialVisible, 'arena', 10],
  ]) {
    assert.equal(check(level - 1, id), false, id)
    assert.equal(check(level, id), true, id)
  }
  for (const tab of ['exploration', 'crafting', 'combat', 'map', 'settings', 'help', 'inventory', 'checkin']) {
    assert.equal(tabVisible(1, tab), true, tab)
  }
  assert.equal(helpTargetVisible(1, { tab: 'crafting', craftingMode: 'enhancement' }), false)
  const storage = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem: (k, v) => storage.set(k, v), getItem: k => storage.get(k),
  } })
  t.after(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage })
  writeShowAll('a', true)
  const level = id => featureLevel({ stats: { realmLevel: 1 }, showAllFeatures: readShowAll(id) })
  assert.equal(socialVisible(level('a'), 'arena'), true)
  assert.equal(tabVisible(level('b'), 'market'), false)
  writeShowAll('a', false)
  assert.equal(tabVisible(level('a'), 'market'), false)
})

test('新手物品提示区分秘籍、觉醒、装备和符阵，不误报空余额', () => {
  for (const [id, subCategory, kind] of [
    ['item.tome.foo', 'manual', 'manual'], ['item.awakening-stone-choice', '', 'awakening'],
    ['equipment.qingfeng-sword', '', 'equipment'], ['item.leiji-talisman', 'talisman', 'charm'],
  ]) {
    assert.equal(discoveryOf({ itemId: id, subCategory, amount: 1 }), kind)
    assert.equal(discoveryOf({ itemId: id, subCategory, amount: 0 }), undefined)
  }
})
