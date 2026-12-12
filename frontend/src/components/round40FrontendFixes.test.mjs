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
      export { resolveEffectiveForumFilters, resolveBugStatusTag } from './GuidePage'
      export { buildTradableInventorySignature, parseTradableInventorySignature } from './market/MarketBrowseGrid'
      export { GuideRichContent } from './GuideRichContent'
      export { parseGuideBlocks } from '../game/guideMarkup'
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
  return rawRequire(id)
}

const bundledMod = { exports: {} }
compileFunction(bundleOut.text, ['require', 'module', 'exports'])(
  customRequire,
  bundledMod,
  bundledMod.exports,
)

const {
  resolveEffectiveForumFilters,
  resolveBugStatusTag,
  buildTradableInventorySignature,
  parseTradableInventorySignature,
  GuideRichContent,
  parseGuideBlocks,
  useCheckinStore,
  useGameStore,
  isExternalLocaleActive,
  getT,
  LOCALES,
  useI18nStore,
} = bundledMod.exports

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

test('GA-FIX-20261212-52: 坊市可交易背包标量签名隔离非交易资产跳动 & 签到状态机 loading 不泄漏', async () => {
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
  const sig1 = buildTradableInventorySignature(inv1, tradableIds)
  const sig2 = buildTradableInventorySignature(inv2, tradableIds)
  assert.equal(sig1, 'equipment.sword-b:3|item.herb-a:12')
  assert.equal(sig1, sig2, '非交易灵石/感悟跳动及多变体行重排不得改变标量签名')
  const parsed = parseTradableInventorySignature(sig1)
  assert.equal(parsed.get('item.herb-a'), 12)
  assert.equal(parsed.get('equipment.sword-b'), 3)
  assert.equal(parsed.has('currency.spirit-stone'), false)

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
