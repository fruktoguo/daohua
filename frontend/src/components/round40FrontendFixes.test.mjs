import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const frontendSrcDir = path.resolve(__dirname, '..')

const {
  outputFiles: [bundleOut],
} = await build({
  stdin: {
    resolveDir: __dirname,
    contents: `
      export { resolveEffectiveForumFilters, resolveBugStatusTag, resolveForumRead, nextForumOffset } from './GuidePage'
      export { clearGuideLocalDraft, createGuideDraftWriter } from './GuideEditorModal'
      export { createTradableInventorySelector } from './market/MarketBrowseGrid'
      export { GuideRichContent } from './GuideRichContent'
      export { ActionLoadoutGroup, resolveActionLoadoutGroup } from './ActionLoadoutSelect'
      export { LocationReference } from './EntityReference'
      export { ItemReference, extractEquipmentBonusItems } from './ItemDisplay'
      export { formatGuideExcerptPlainText, parseGuideBlocks, parseGuideInlines } from '../game/guideMarkup'
      export { resolveItemSources, resolveItemSourcesAsideCard } from '../game/itemSources'
      export { parseLogTemplate } from '../logging/gameLogService'
      export { COMMAND_ERROR_I18N_KEYS, WS_ERROR_I18N_KEYS, resolveWsErrorNotice } from '../network/gameClient'
      export { useCheckinStore } from '../game/checkinStore'
      export { useGameStore } from '../game/gameStore'
      export { isExternalLocaleActive } from '../game/entityNames'
      export { getT, LOCALES, useI18nStore } from '../i18n/index'
    `,
  },
  bundle: true,
  packages: 'external',
  platform: 'node',
  format: 'cjs',
  jsx: 'automatic',
  loader: {
    '.css': 'empty',
    '.webp': 'text',
    '.png': 'text',
    '.svg': 'text',
  },
  banner: { js: 'const __emptyGlob = () => ({});' },
  define: {
    'import.meta.env': '{}',
    'import.meta.glob': '__emptyGlob',
  },
  logOverride: { 'empty-import-meta': 'silent' },
  write: false,
})

const rawRequire = createRequire(import.meta.url)
const capturedFloatingContents = []
let captureFloating = false
const customRequire = id => {
  if (id === 'zustand') {
    const z = rawRequire('zustand')
    return {
      ...z,
      create: fn => {
        const store = z.create(fn)
        const wrapped = selector => (selector ? selector(store.getState()) : store.getState())
        return Object.assign(wrapped, store)
      },
    }
  }
  if (id === 'react/jsx-runtime') {
    const jsxMod = rawRequire('react/jsx-runtime')
    const wrapJsx = orig => (type, props, key) => {
      if (captureFloating && props && props.content && props.closeDelay !== undefined) {
        capturedFloatingContents.push(typeof props.content === 'function' ? props.content() : props.content)
      }
      return orig(type, props, key)
    }
    return { ...jsxMod, jsx: wrapJsx(jsxMod.jsx), jsxs: wrapJsx(jsxMod.jsxs) }
  }
  return rawRequire(id)
}

const bundledMod = { exports: {} }
compileFunction(bundleOut.text, ['require', 'module', 'exports'])(
  customRequire,
  bundledMod,
  bundledMod.exports,
)

test('讨伐默认沿用当前，普通与妖王独立；取消斗法和非讨伐同时隐藏并剔除记忆项', () => {
  const { ActionLoadoutGroup, resolveActionLoadoutGroup } = bundledMod.exports
  const selection = id => ({ id, payload: id ? { presetId: id } : {} })
  const group = (combat, duel) => resolveActionLoadoutGroup(selection('A'), selection('B'), selection('C'), combat, duel)
  const render = loadout => renderToStaticMarkup(React.createElement(ActionLoadoutGroup, { loadout }))
  const empty = resolveActionLoadoutGroup(selection(''), selection(''), selection(''), true, true)
  assert.deepEqual(empty.payload, {})
  assert.match(render(empty), /普通.*使用当前.*妖王.*不修改.*斗法.*不修改/)
  assert.deepEqual(group(true, true).payload, { presetId: 'A', bossPresetId: 'B', duelPresetId: 'C' })
  assert.deepEqual(group(true, false).payload, { presetId: 'A', bossPresetId: 'B' })
  assert.doesNotMatch(render(group(true, false)), /斗法/)
  assert.deepEqual(group(false, true).payload, { presetId: 'A' })
  assert.doesNotMatch(render(group(false, true)), /妖王|斗法/)
})

const {
  resolveEffectiveForumFilters,
  resolveBugStatusTag,
  resolveForumRead,
  nextForumOffset,
  createTradableInventorySelector,
  GuideRichContent,
  LocationReference,
  ItemReference,
  extractEquipmentBonusItems,
  formatGuideExcerptPlainText,
  parseGuideBlocks,
  parseGuideInlines,
  resolveItemSources,
  resolveItemSourcesAsideCard,
  parseLogTemplate,
  COMMAND_ERROR_I18N_KEYS,
  WS_ERROR_I18N_KEYS,
  resolveWsErrorNotice,
  useCheckinStore,
  useGameStore,
  isExternalLocaleActive,
  getT,
  LOCALES,
  useI18nStore,
} = bundledMod.exports

test('攻略草稿只排一个写入任务，关闭和切号时写回原角色，发布或清空后不复活', () => {
  const { clearGuideLocalDraft, createGuideDraftWriter } = bundledMod.exports
  const originalWindow = globalThis.window
  const storage = new Map()
  const timers = new Map()
  let id = 0
  globalThis.window = {
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    setTimeout: fn => { timers.set(++id, fn); return id },
    clearTimeout: key => timers.delete(key),
  }
  try {
    const draft = createGuideDraftWriter('A')
    draft.update({ ...draft.initial })
    assert.equal(timers.size, 0)
    for (let i = 1; i <= 100; ++i) draft.update({ ...draft.initial, body: String(i) })
    assert.equal(timers.size, 1)
    assert.equal(storage.size, 0)
    draft.flush()
    assert.equal(timers.size, 0)
    assert.equal(createGuideDraftWriter('A').initial.body, '100')
    assert.equal(createGuideDraftWriter('B').initial.body, '')
    draft.update({ ...draft.initial, body: '可继续编辑' })
    timers.values().next().value()
    assert.equal(createGuideDraftWriter('A').initial.body, '可继续编辑')
    draft.update({ ...draft.initial, body: '待发布' })
    draft.flush()
    clearGuideLocalDraft('A')
    draft.flush()
    assert.equal(storage.size, 0)
    draft.update({ ...draft.initial, body: '撤销' })
    draft.clear()
    draft.update({ ...draft.initial })
    draft.flush()
    assert.equal(storage.size, 0)
    assert.equal(timers.size, 0)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('论坛只读取当前可见视图，定位胶囊时不预拉列表，重复条目与空页不会卡在同一偏移', () => {
  assert.equal(resolveForumRead(false, false, null, 'post'), null)
  assert.equal(resolveForumRead(false, false, null, null), null)
  assert.equal(resolveForumRead(true, true, null, 'post'), null)
  assert.equal(resolveForumRead(true, false, 'target', null), null)
  assert.equal(resolveForumRead(true, false, 'target', 'old'), null)
  assert.equal(resolveForumRead(true, false, null, 'target'), 'detail')
  assert.equal(resolveForumRead(true, false, null, null), 'list')
  assert.equal(nextForumOffset(50, 50, 130), 100)
  assert.equal(nextForumOffset(100, 0, 130), 130)
  assert.equal(nextForumOffset(100, 10, 107), 107)
})

test('GA-FIX-20261212-51: 论坛跨板块筛选消毒与 closed 反馈标签映射', () => {
  assert.deepEqual(resolveEffectiveForumFilters('guide', 'closed', 'sell'), { status: 'all', tradeSide: 'all' })
  assert.deepEqual(resolveEffectiveForumFilters('question', 'adopted', 'buy'), { status: 'all', tradeSide: 'all' })
  assert.deepEqual(resolveEffectiveForumFilters('question', 'resolved', 'sell'), { status: 'resolved', tradeSide: 'all' })
  assert.deepEqual(resolveEffectiveForumFilters('bug', 'closed', 'buy'), { status: 'all', tradeSide: 'all' })
  assert.deepEqual(resolveEffectiveForumFilters('bug', 'adopted', 'sell'), { status: 'adopted', tradeSide: 'all' })
  assert.deepEqual(resolveEffectiveForumFilters('bug', 'fixed', 'all'), { status: 'fixed', tradeSide: 'all' })
  assert.deepEqual(resolveEffectiveForumFilters('trade', 'adopted', 'buy'), { status: 'all', tradeSide: 'buy' })
  assert.deepEqual(resolveEffectiveForumFilters('trade', 'closed', 'sell'), { status: 'closed', tradeSide: 'sell' })

  const t = getT()
  const closedTag = resolveBugStatusTag('closed', t)
  assert.equal(closedTag.className, 'is-closed')
  assert.equal(closedTag.label, t('social.forum.badgeTradeClosed'))
})

test('GA-FIX-20261212-52: 坊市持有量隔离非交易资产更新、合并强化等级并复用未变化的结果', () => {
  const tradableIds = new Set(['item.herb-a', 'equipment.sword-b'])
  const inv1 = [
    { itemId: 'currency.spirit-stone', amount: 1000 },
    { itemId: 'item.herb-a', amount: 12 },
    { itemId: 'equipment.sword-b', amount: 1 },
    { itemId: 'equipment.sword-b', amount: 2 },
  ]
  const inv2 = [
    { itemId: 'currency.spirit-stone', amount: 99999 },
    { itemId: 'currency.insight', amount: 450 },
    { itemId: 'equipment.sword-b', amount: 3 },
    { itemId: 'item.herb-a', amount: 12 },
  ]
  let reads = 0
  const select = createTradableInventorySelector({ has: id => { reads++; return tradableIds.has(id) } })
  const first = select({ inventory: inv1 })
  assert.equal(first.get('item.herb-a'), 12)
  assert.equal(first.get('equipment.sword-b'), 3)
  assert.equal(first.has('currency.spirit-stone'), false)
  assert.equal(select({ inventory: inv1 }), first)
  assert.equal(reads, inv1.length, '背包引用未变时不应重复遍历')
  assert.equal(select({ inventory: inv2 }), first)
  const changed = select({ inventory: [...inv2, { itemId: 'item.herb-a', amount: 4 }] })
  assert.notEqual(changed, first)
  assert.equal(changed.get('item.herb-a'), 16)
  assert.equal(first.get('item.herb-a'), 12, '新结果不得原地改写上次的快照')
  const removed = select({ inventory: inv2.slice(2, 3) })
  assert.equal(removed.has('item.herb-a'), false)
  assert.equal(select({ inventory: [] }).size, 0)
  assert.equal(createTradableInventorySelector(new Set(['item.herb-a']))({ inventory: inv2 }).size, 1)
})

test('GA-FIX-20261212-52: 签到状态机 loading 不泄漏', async () => {
  useCheckinStore.getState().reset()
  const origFetch = globalThis.fetch
  let resolveStatusFetch
  globalThis.fetch = url => {
    const u = String(url)
    if (u.includes('/checkin') && !u.includes('/claim')) {
      return new Promise(res => {
        resolveStatusFetch = () =>
          res(
            new Response(
              JSON.stringify({
                canClaimToday: true,
                todayDate: '2026-12-12',
                dayIndex: 20800,
                streakDays: 3,
                totalDays: 10,
                lastRewardMerit: 10,
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            ),
          )
      })
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          claimed: true,
          rewardMerit: 20,
          status: {
            canClaimToday: false,
            todayDate: '2026-12-12',
            dayIndex: 20800,
            streakDays: 4,
            totalDays: 11,
            lastRewardMerit: 20,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
  }
  try {
    const silentP = useCheckinStore.getState().refreshStatus({ silent: true })
    assert.equal(useCheckinStore.getState().loading, false)
    const fgP = useCheckinStore.getState().refreshStatus()
    assert.equal(useCheckinStore.getState().loading, true, '前台打开弹窗复用静默在途请求时必须立刻置 loading=true')
    const claimRes = await useCheckinStore.getState().claim()
    assert.ok(claimRes?.claimed)
    assert.equal(useCheckinStore.getState().loading, false, 'claim 抢占 refreshStatus 后必须清理 loading=false')
    assert.equal(useCheckinStore.getState().claiming, false)
    resolveStatusFetch?.()
    await Promise.allSettled([silentP, fgP])
    assert.equal(useCheckinStore.getState().loading, false)
  } finally {
    globalThis.fetch = origFetch
    useCheckinStore.getState().reset()
  }
})

test('GA-FIX-20261212-54/55/56: 攻略物品数量与强化等级解耦、9类标准实体胶囊、外语灵根别名回退与地图节点建筑回退', async () => {
  const blocks = parseGuideBlocks(
    '奖励 {{item:currency.spirit-stone|灵石|2000}}、{{item:item.juqi-pill|聚气丹|×3}}、{{item:equipment.qingfeng-sword|青锋剑|+7}}、{{item:equipment.qingfeng-sword:99}} 与 {{ability:ability.palm-lightning|掌心雷}} {{building:building.peak-cottage|绝顶道庐}} {{mechanic:crit|暴击}}',
  )
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'paragraph')
  const nodes = blocks[0].lines[0]
  const items = nodes.filter(n => n.type === 'item')
  assert.deepEqual(items, [
    { type: 'item', itemId: 'currency.spirit-stone', enhancementLevel: 0, amount: 2000 },
    { type: 'item', itemId: 'item.juqi-pill', enhancementLevel: 0, amount: 3 },
    { type: 'item', itemId: 'equipment.qingfeng-sword', enhancementLevel: 7 },
    { type: 'item', itemId: 'equipment.qingfeng-sword', enhancementLevel: 20 },
  ])
  const entities = nodes.filter(n => n.type === 'entity')
  assert.deepEqual(entities, [
    { type: 'entity', entityType: 'ability', id: 'ability.palm-lightning', label: '掌心雷' },
    { type: 'entity', entityType: 'building', id: 'building.peak-cottage', label: '绝顶道庐' },
    { type: 'entity', entityType: 'mechanic', id: 'crit', label: '暴击' },
  ])

  const enCsv = fs.readFileSync(path.resolve(frontendSrcDir, '../public/locales/en-US.csv'), 'utf8')
  const origFetch = globalThis.fetch
  const pushedLocale = !LOCALES.includes('en-US')
  if (pushedLocale) LOCALES.push('en-US')
  globalThis.fetch = async () => new Response(enCsv)
  const prevMaps = useGameStore.getState().maps
  const prevBuildings = useGameStore.getState().buildings
  const prevItems = useGameStore.getState().items
  const origGameInitial = useGameStore.getInitialState
  const origI18nInitial = useI18nStore.getInitialState
  useGameStore.getInitialState = useGameStore.getState
  useI18nStore.getInitialState = useI18nStore.getState
  try {
    await useI18nStore.getState().setLocale('en-US')
    assert.equal(isExternalLocaleActive(), true)
    useGameStore.setState({
      buildings: [],
      items: [
        {
          itemId: 'currency.spirit-stone',
          name: 'Spirit Stone',
          category: 'currency',
          grade: 1,
          description: '',
        },
      ],
      maps: [
        {
          mapId: 'map.qingyun-mountains',
          name: '青云仙山',
          description: '',
          nodes: [
            {
              nodeId: 'node.cloud-peak',
              name: '青云绝顶',
              description: '',
              x: 0,
              y: 0,
              cultivationMultiplier: 1.25,
              availableActionIds: [],
              encounterIds: [],
              npcs: [],
              buildings: [
                {
                  entityId: 'building.peak-cottage',
                  name: '绝顶道庐',
                  description: '依悬崖古松而建的简朴茅庐，俯瞰茫茫云海与人间烟火。',
                  effect: '吐纳修炼效果提升 25%',
                },
              ],
            },
          ],
          edges: [],
        },
      ],
    })
    const html = renderToStaticMarkup(
      React.createElement(GuideRichContent, {
        body: '{{linggen:fire|火灵根}} · {{building:building.peak-cottage|绝顶道庐}} · {{item:currency.spirit-stone|灵石|2000}}',
      }),
    )
    assert.ok(!html.includes('火灵根'), `英文语境下灵根胶囊不得残留中文别名: ${html}`)
    assert.ok(html.includes('Fire'), `英文语境下灵根胶囊应渲染英文火灵根名称: ${html}`)
    assert.ok(html.includes('Summit Dao Cottage'), `英文语境下地图节点专属建筑应渲染英文译名: ${html}`)
    assert.ok(html.includes('2,000') || html.includes('2000'), `物品胶囊应渲染数量 2000 而非封顶强化等级: ${html}`)
    assert.ok(!html.includes('+20'), `物品数量 2000 不得被误解析为 +20 强化等级: ${html}`)
  } finally {
    useGameStore.getInitialState = origGameInitial
    useI18nStore.getInitialState = origI18nInitial
    await useI18nStore.getState().setLocale('zh-CN')
    if (pushedLocale) {
      const idx = LOCALES.indexOf('en-US')
      if (idx >= 0) LOCALES.splice(idx, 1)
    }
    globalThis.fetch = origFetch
    useGameStore.setState({ maps: prevMaps, buildings: prevBuildings, items: prevItems })
  }
})

test('GA-FIX-20261212-62/63/64/65/66: ability-buff 胶囊解析、论坛摘要多语言纯文本化、感悟丹药境界门槛、非装备禁强化特效与网络错误码双语闭环', async () => {
  // 1. GA-FIX-20261212-62: ability-buff:<sourceId> 三种写法完整保留带冒号 ID
  const buffInlines = parseGuideInlines(
    '状态 {{buff:ability-buff:item.zhixue-powder}} 与 {{buff:ability-buff:item.zhixue-powder|止血}} 及 {{buff:ability-buff:ability.palm-lightning:雷痕}}，非法 {{buff:ability-buff:}}',
  )
  assert.deepEqual(
    buffInlines.filter(n => n.type === 'entity'),
    [
      { type: 'entity', entityType: 'buff', id: 'ability-buff:item.zhixue-powder' },
      { type: 'entity', entityType: 'buff', id: 'ability-buff:item.zhixue-powder', label: '止血' },
      { type: 'entity', entityType: 'buff', id: 'ability-buff:ability.palm-lightning', label: '雷痕' },
    ],
  )
  assert.ok(buffInlines.some(n => n.type === 'text' && n.text.includes('{{buff:ability-buff:}}')))

  // 2. GA-FIX-20261212-65: 日志模板强化等级钳制 [0,20] & extractEquipmentBonusItems 防 +Infinity%
  const logSegs = parseLogTemplate(
    '锻成 {{item:equipment.qingfeng-sword|青锋剑 +99}} 与 {{item:equipment.qingfeng-sword|青锋剑}} +88 及消耗品 {{item:item.juqi-pill|聚气丹 +20}}',
  )
  const refSegs = logSegs.filter(s => s.type === 'reference')
  assert.equal(refSegs[0].enhancementLevel, 20)
  assert.equal(refSegs[1].enhancementLevel, 20)
  assert.equal(refSegs[2].enhancementLevel, undefined)

  const sampleEq = {
    equipmentId: 'equipment.qingfeng-sword',
    name: '青锋剑',
    slot: 'weapon',
    flatStats: { physicalAttack: 100 },
    baseStatRatios: { physicalAttack: 0.1 },
  }
  const bonusAt20 = extractEquipmentBonusItems(sampleEq, 20)
  const bonusAt9999 = extractEquipmentBonusItems(sampleEq, 9999)
  assert.deepEqual(bonusAt9999, bonusAt20, '超限强化等级属性预览必须钳制在 +20，禁止溢出 Infinity')
  assert.ok(bonusAt9999.every(it => !String(it.value).includes('Infinity') && !String(it.value).includes('NaN')))

  // 3. GA-FIX-20261212-66: WS / Command 错误码映射完整性
  assert.equal(WS_ERROR_I18N_KEYS.GAME_DATA_MISMATCH, 'common.net.catalogVersionMismatch')
  assert.equal(COMMAND_ERROR_I18N_KEYS.INVALID_AVATAR, 'common.net.cmdError.invalidAvatar')
  assert.equal(getT()('common.net.cmdError.invalidAvatar'), '未知的本命形象标识。')

  const enCsv = fs.readFileSync(path.resolve(frontendSrcDir, '../public/locales/en-US.csv'), 'utf8')
  const origFetch = globalThis.fetch
  const pushedLocale = !LOCALES.includes('en-US')
  if (pushedLocale) LOCALES.push('en-US')
  globalThis.fetch = async () => new Response(enCsv)

  const prevState = {
    maps: useGameStore.getState().maps,
    actions: useGameStore.getState().actions,
    items: useGameStore.getState().items,
    equipment: useGameStore.getState().equipment,
  }
  const origGameInitial = useGameStore.getInitialState
  const origI18nInitial = useI18nStore.getInitialState
  useGameStore.getInitialState = useGameStore.getState
  useI18nStore.getInitialState = useI18nStore.getState

  try {
    const mockActions = [
      {
        id: 'alchemy.nitian-pill',
        name: '炼制逆天改命丹',
        description: '',
        type: 'alchemy',
        technique: 'alchemy',
        level: 31,
        durationSeconds: 60,
        foundationCostRatio: 0.5,
        yields: [{ kind: 'item', id: 'item.nitian-pill', amount: 1 }],
      },
      {
        id: 'alchemy.juqi-pill',
        name: '炼制聚气丹',
        description: '',
        type: 'alchemy',
        technique: 'alchemy',
        level: 5,
        durationSeconds: 10,
        inputs: { 'item.herb-a': 2 },
        yields: [{ kind: 'item', id: 'item.juqi-pill', amount: 1 }],
      },
    ]
    const mockItems = [
      { itemId: 'currency.spirit-stone', name: '灵石', category: 'currency', tier: 1, description: '' },
      { itemId: 'item.juqi-pill', name: '聚气丹', category: 'consumable', tier: 1, description: '' },
      { itemId: 'item.nitian-pill', name: '逆天改命丹', category: 'consumable', tier: 5, description: '' },
      { itemId: 'item.zhixue-powder', name: '止血散', category: 'consumable', tier: 1, description: '' },
    ]
    const mockMaps = [
      {
        mapId: 'map.qingyun-mountains',
        name: '青云仙山',
        description: '',
        nodes: [
          {
            nodeId: 'node.cloud-peak',
            name: '青云绝顶',
            description: '云海之巅的修道绝顶。',
            x: 0,
            y: 0,
            cultivationMultiplier: 1.25,
            availableActionIds: [],
            encounterIds: [],
            npcs: [],
            buildings: [
              {
                entityId: 'building.peak-cottage',
                name: '绝顶道庐',
                description: '依悬崖古松而建的简朴茅庐。',
                effect: '吐纳修炼效果提升 25%',
              },
            ],
          },
        ],
        edges: [],
      },
    ]
    useGameStore.setState({
      actions: mockActions,
      items: mockItems,
      equipment: [sampleEq],
      maps: mockMaps,
    })

    // 4. GA-FIX-20261212-65: 非装备严禁 +N 与满强化流光，装备超限钳制在 +20
    const nonEquipHtml = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        React.createElement(ItemReference, { itemId: 'currency.spirit-stone', enhancementLevel: 20 }),
        React.createElement(ItemReference, { itemId: 'item.juqi-pill', enhancementLevel: 15, amount: 3 }),
      ),
    )
    assert.ok(!nonEquipHtml.includes('is-max-enhanced'), `非装备物品严禁出现满强化流光类名: ${nonEquipHtml}`)
    assert.ok(!nonEquipHtml.includes('item-ref-max-sheen'), `非装备物品严禁渲染满强化流光层: ${nonEquipHtml}`)
    assert.ok(!nonEquipHtml.includes('+20') && !nonEquipHtml.includes('+15'), `非装备物品严禁附加 +N 后缀: ${nonEquipHtml}`)

    const equipClampedHtml = renderToStaticMarkup(
      React.createElement(ItemReference, { itemId: 'equipment.qingfeng-sword', enhancementLevel: 99 }),
    )
    assert.ok(equipClampedHtml.includes('is-max-enhanced'))
    assert.ok(equipClampedHtml.includes('+20') && !equipClampedHtml.includes('+99'), `装备超限强化显示必须钳制为 +20: ${equipClampedHtml}`)

    // 5. GA-FIX-20261212-64 (zh-CN): 感悟消耗丹药显示「境界 Lv.31」而非「炼丹 Lv.31」
    const nitianSourcesZh = resolveItemSources('item.nitian-pill')
    assert.equal(nitianSourcesZh.crafting.length, 1)
    assert.equal(nitianSourcesZh.crafting[0].realmOnlyUnlock, true)
    const juqiSourcesZh = resolveItemSources('item.juqi-pill')
    assert.equal(juqiSourcesZh.crafting[0].realmOnlyUnlock, false)

    const nitianAsideZh = resolveItemSourcesAsideCard('item.nitian-pill')
    const nitianAsideHtmlZh = renderToStaticMarkup(nitianAsideZh.content)
    assert.ok(
      nitianAsideHtmlZh.includes('炼丹 · 境界 Lv.31'),
      `中文来源副卡应显示「炼丹 · 境界 Lv.31」: ${nitianAsideHtmlZh}`,
    )

    // 6. GA-FIX-20261212-63 (zh-CN): 论坛摘要纯文本化 + 截断半截标签剥离
    const rawExcerpt =
      '起手[微笑] **重点** {{item:equipment.qingfeng-sword|青锋剑|+7}} 配 {{item:currency.spirit-stone|灵石|2000}} 与 {{buff:ability-buff:item.zhixue-powder}} 在 {{building:building.peak-cottage|绝顶道庐}} ![图](https://img.example.com/a.png) {{item:equipment.broken-tail…'
    const excerptZh = formatGuideExcerptPlainText(rawExcerpt, getT())
    assert.ok(!excerptZh.includes('{{'), `摘要纯文本不得残留原始花括号标记: ${excerptZh}`)
    assert.ok(!excerptZh.includes('[微笑]') && !excerptZh.includes('https://'), `摘要应剥离图片与内置表情: ${excerptZh}`)
    assert.ok(excerptZh.includes('+7') && excerptZh.includes('×2000') && excerptZh.includes('绝顶道庐'))
    assert.ok(excerptZh.endsWith('…'), `带省略号的截断尾部应保留省略号: ${excerptZh}`)

    // 切换至 en-US 验证多语言闭环（重设未预本地化的原始目录快照，检验组件级 i18n 直译兜底）
    await useI18nStore.getState().setLocale('en-US')
    useGameStore.setState({
      actions: [...mockActions],
      items: [...mockItems],
      equipment: [sampleEq],
      maps: [...mockMaps],
    })
    assert.equal(isExternalLocaleActive(), true)
    assert.equal(getT()('common.net.cmdError.invalidAvatar'), 'Unknown avatar identifier.')
    assert.equal(
      resolveWsErrorNotice({ code: 'GAME_DATA_MISMATCH', message: '配表版本不一致' }),
      'Game catalog version mismatch. Please try again shortly.',
    )

    const nitianAsideEn = resolveItemSourcesAsideCard('item.nitian-pill')
    const nitianAsideHtmlEn = renderToStaticMarkup(nitianAsideEn.content)
    assert.ok(
      nitianAsideHtmlEn.includes('Alchemy · Realm Lv.31'),
      `英文来源副卡应显示「Alchemy · Realm Lv.31」: ${nitianAsideHtmlEn}`,
    )

    const excerptEn = formatGuideExcerptPlainText(rawExcerpt, getT())
    assert.ok(!excerptEn.includes('{{') && !excerptEn.includes('绝顶道庐'), `英文摘要必须翻译实体胶囊且无残留标记: ${excerptEn}`)
    assert.ok(excerptEn.includes('Summit Dao Cottage'), `英文摘要应渲染 Summit Dao Cottage: ${excerptEn}`)

    // LocationReference 悬浮卡在 en-US 下应翻译节点描述与静态设施（绝顶道庐 -> Summit Dao Cottage）
    capturedFloatingContents.length = 0
    captureFloating = true
    try {
      renderToStaticMarkup(React.createElement(LocationReference, { locationId: 'node.cloud-peak' }))
    } finally {
      captureFloating = false
    }
    assert.equal(capturedFloatingContents.length, 1)
    const locCardHtmlEn = renderToStaticMarkup(capturedFloatingContents[0])
    assert.ok(
      locCardHtmlEn.includes('Summit Dao Cottage') && !locCardHtmlEn.includes('绝顶道庐'),
      `英文地点悬浮卡静态设施必须本地化为 Summit Dao Cottage: ${locCardHtmlEn}`,
    )
    assert.ok(
      !locCardHtmlEn.includes('云海之巅的修道绝顶。'),
      `英文地点悬浮卡节点描述应命中英文词典而非服务端中文描述: ${locCardHtmlEn}`,
    )
  } finally {
    useGameStore.getInitialState = origGameInitial
    useI18nStore.getInitialState = origI18nInitial
    await useI18nStore.getState().setLocale('zh-CN')
    if (pushedLocale) {
      const idx = LOCALES.indexOf('en-US')
      if (idx >= 0) LOCALES.splice(idx, 1)
    }
    globalThis.fetch = origFetch
    useGameStore.setState(prevState)
  }
})
