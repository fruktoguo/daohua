import '../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'

const {
  MOBILE_NAV_GROUPS,
  MOBILE_NAV_GROUP_ORDER,
  MOBILE_NAV_GROUP_DEFS,
  TAB_ICON,
  mobileNavGroupById,
  mobileNavGroupIdOf,
} = await import('./mobileNav.ts')

test('移动端导航：一级分组恰好 7 项且覆盖全部页签，无重复无遗漏', () => {
  assert.equal(MOBILE_NAV_GROUPS.length, 7)
  assert.deepEqual(
    MOBILE_NAV_GROUPS.map(group => group.id),
    [...MOBILE_NAV_GROUP_ORDER],
  )
  const covered = MOBILE_NAV_GROUPS.flatMap(group => [...group.tabs])
  assert.equal(new Set(covered).size, covered.length, '同一页签不得出现在两个分组')
  // `alchemy` 是技艺别名；`log` 由全局聊天气泡打开，不再占用导航菜单项。
  const routable = Object.keys(TAB_ICON).filter(tab => tab !== 'alchemy')
  assert.deepEqual([...covered].sort(), routable.sort())
  assert.equal(mobileNavGroupIdOf('alchemy'), 'craft', '别名页签仍须归入技艺分组，避免记录落点丢失')
})

test('移动端聊天由全局气泡承载，日志不再占用更多菜单列表', () => {
  assert.equal(MOBILE_NAV_GROUP_DEFS.more.tabs.includes('log'), false)
  assert.deepEqual(MOBILE_NAV_GROUP_DEFS.more.tabs.slice(0, 1), ['social'])
})

test('移动端导航：组内首个页签是分组默认落点，单页签分组不渲染菜单', () => {
  for (const group of MOBILE_NAV_GROUPS) {
    assert.ok(group.tabs.length >= 1, `${group.id} 必须至少有一个页签`)
    if (group.subNav === 'none') assert.equal(group.tabs.length, 1, `${group.id} 无菜单时必须只有一个页签`)
    if (group.subNav === 'tabs') assert.ok(group.tabs.length > 1, `${group.id} 要渲染多页签菜单`)
  }
})

test('移动端导航：页签反查分组与分组取项一致', () => {
  for (const group of MOBILE_NAV_GROUPS) {
    for (const tab of group.tabs) {
      assert.equal(mobileNavGroupIdOf(tab), group.id)
    }
    assert.deepEqual(mobileNavGroupById(group.id), group)
  }
})

test('移动端导航：坊市/商店同组、历练/地图同组、帮助与同道归入更多组', () => {
  assert.equal(mobileNavGroupIdOf('market'), mobileNavGroupIdOf('shop'))
  assert.equal(mobileNavGroupIdOf('exploration'), mobileNavGroupIdOf('map'))
  assert.equal(mobileNavGroupIdOf('help'), 'more')
  assert.equal(mobileNavGroupIdOf('numbers'), 'more')
  assert.equal(mobileNavGroupIdOf('social'), 'more')
  assert.equal(mobileNavGroupIdOf('records'), 'more')
  // 详情是行动结算后的自动落点，必须保留一级直达
  assert.equal(mobileNavGroupIdOf('combat'), 'detail')
  assert.deepEqual(MOBILE_NAV_GROUP_DEFS.detail.tabs, ['combat'])
})
