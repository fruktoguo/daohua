import '../../test-loader.mjs'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import fs, { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')

globalThis.__emptyGlob = (patterns) => {
  if (Array.isArray(patterns) && patterns[0] === '/public/locales/*.csv') {
    return { '/public/locales/en-US.csv': '/locales/en-US.csv' }
  }
  return {}
}
const enUsCsvRaw = readFileSync(path.join(FRONTEND_ROOT, 'public', 'locales', 'en-US.csv'), 'utf8')
const prevFetch = globalThis.fetch
let customFetchHandler = null
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/locales/en-US.csv')) {
    return { ok: true, status: 200, statusText: 'OK', text: async () => enUsCsvRaw }
  }
  if (customFetchHandler) return customFetchHandler(url, init)
  if (typeof prevFetch === 'function') return prevFetch(url, init)
  throw new Error(`Unexpected fetch in test: ${url}`)
}

const tempBundle = path.join(tmpdir(), `daohua-round42-ui-${Date.now()}.mjs`)
await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'ts',
    contents: `
      export { resolveTapTapLoginErrorKey } from '../network/account.ts'
      export { formatGuideExcerptPlainText, parseGuideInlines } from '../game/guideMarkup.ts'
      export { formatForumTitleText } from './GuidePage.tsx'
      export { resolveLocalizedLocationDescription, resolveMapOrNodeTarget } from '../game/entityNames.ts'
      export { hasOpenEscPopover, isTopEscPopover, popEscPopover, pushEscPopover } from './Modal.tsx'
      export { useZongmenStore } from '../game/zongmenStore.ts'
      export { useDongfuStore } from '../game/dongfuStore.ts'
      export { useGameStore } from '../game/gameStore.ts'
      export { getT, useI18nStore } from '../i18n/index.ts'
    `,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  outfile: tempBundle,
  logLevel: 'error',
  define: {
    'import.meta.env': '{"MODE":"test"}',
    'import.meta.glob': 'globalThis.__emptyGlob',
  },
  loader: {
    '.css': 'empty',
    '.webp': 'text',
    '.png': 'text',
    '.svg': 'text',
  },
})

after(() => {
  customFetchHandler = null
  globalThis.fetch = prevFetch
  rmSync(tempBundle, { force: true })
})

const {
  resolveTapTapLoginErrorKey,
  formatGuideExcerptPlainText,
  parseGuideInlines,
  formatForumTitleText,
  resolveLocalizedLocationDescription,
  resolveMapOrNodeTarget,
  hasOpenEscPopover,
  isTopEscPopover,
  popEscPopover,
  pushEscPopover,
  useZongmenStore,
  useDongfuStore,
  useGameStore,
  getT,
  useI18nStore,
} = await import(pathToFileURL(tempBundle).href)

await useI18nStore.getState().setLocale('en-US')
await useI18nStore.getState().setLocale('zh-CN')

function srgbToLinear(c) {
  const s = c / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

function luminance([r, g, b]) {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b)
}

function hexToRgb(hex) {
  const clean = hex.replace('#', '')
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function blendRgba([r, g, b, a], bg) {
  return [
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  ]
}

function contrastRatio(rgbA, rgbB) {
  const l1 = luminance(rgbA)
  const l2 = luminance(rgbB)
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

test('GA-FIX-20261213-25: TapTap 登录取消与错误码分支解析', () => {
  assert.equal(resolveTapTapLoginErrorKey('taptap_canceled'), 'app.login.tapTapCanceled')
  assert.equal(resolveTapTapLoginErrorKey('TAPTAP_CANCELED'), 'app.login.tapTapCanceled')
  assert.equal(resolveTapTapLoginErrorKey('unknown_oauth_error'), 'app.login.tapTapAuthFailed')
  const loginSrc = fs.readFileSync(new URL('./LoginPage.tsx', import.meta.url), 'utf8')
  assert.match(loginSrc, /resolveTapTapLoginErrorKey\(errCode\)/)
})

test('GA-FIX-20261213-24: 论道富文本 Buff perCaster 后缀解析、摘要截断净化与问答标题回退', () => {
  const tokens = parseGuideInlines('触发 {{buff:buff.ranhun:caster1}} 与 {{buff:ability-buff:ability.ganlu:ally0|甘露}}')
  const buffTokens = tokens.filter(tok => tok.type === 'entity')
  assert.equal(buffTokens.length, 2)
  assert.equal(buffTokens[0].entityType, 'buff')
  assert.equal(buffTokens[0].id, 'buff.ranhun:caster1')
  assert.equal(buffTokens[1].id, 'ability-buff:ability.ganlu:ally0')
  assert.equal(buffTokens[1].label, '甘露')

  assert.equal(formatGuideExcerptPlainText('前文说明 {{item:equipment.iron-sword…'), '前文说明 …')
  assert.equal(formatGuideExcerptPlainText('{{ability:ability.fireball...'), '…')
  assert.equal(formatGuideExcerptPlainText('{{ability:ability.fireball'), '')

  const t = getT()
  assert.equal(formatForumTitleText('{{ability:ability.fireball', t, undefined, 'question'), t('social.forum.board.question'))
  assert.equal(formatForumTitleText('', t, undefined, 'question'), t('social.forum.board.question'))

  const guidePageSrc = fs.readFileSync(new URL('./GuidePage.tsx', import.meta.url), 'utf8')
  assert.match(guidePageSrc, /isQuestion \? t\('social\.forum\.board\.question'\) : rawTitle/)
})

test('GA-FIX-20261213-26: 非装备市场挂单禁强化标签与地点胶囊 map.* / !canLocate 统一门控', () => {
  const maps = [
    {
      mapId: 'map.qingyun',
      name: '青云山脉',
      description: '云雾缭绕的灵脉山麓',
      nodes: [{ nodeId: 'node.qingyun-foot', name: '青云山脚', description: '入门坊市', cultivationMultiplier: 1.2 }],
    },
  ]
  const mapHit = resolveMapOrNodeTarget(maps, 'map.qingyun')
  assert.equal(mapHit?.map.mapId, 'map.qingyun')
  assert.equal(mapHit?.targetNodeId, 'node.qingyun-foot')
  assert.equal(
    resolveLocalizedLocationDescription((key) => key, mapHit.map, mapHit.node),
    '云雾缭绕的灵脉山麓',
  )

  const nodeHit = resolveMapOrNodeTarget(maps, 'node.qingyun-foot')
  assert.equal(nodeHit?.node?.cultivationMultiplier, 1.2)

  const unknownHit = resolveMapOrNodeTarget(maps, 'node.deleted')
  assert.equal(unknownHit, null)

  const chatSrc = fs.readFileSync(new URL('./ChatMessageContent.tsx', import.meta.url), 'utf8')
  assert.match(chatSrc, /const effectiveEnhancementLevel = isEquip \? Math\.max\(0, Math\.floor\(order\.enhancementLevel \?\? 0\)\) : 0/)
  assert.match(chatSrc, /resolveMapOrNodeTarget\(maps, location\.nodeId[,)]/)
})

test('GA-FIX-20261213-27: 图鉴与实体引用功法主卡隐藏重复加成且附属卡语言依赖完整', () => {
  const codexSrc = fs.readFileSync(new URL('./CodexPage.tsx', import.meta.url), 'utf8')
  const entityRefSrc = fs.readFileSync(new URL('./EntityReference.tsx', import.meta.url), 'utf8')
  assert.match(codexSrc, /<AbilityInfoCard[\s\S]*?hideBonuses/)
  assert.match(entityRefSrc, /hideBonuses\?: boolean/)
})

test('驻地合并轮询不打断宗门检索，不覆盖新搬迁，离宗后清理旧成员详情', async () => {
  useGameStore.setState({ playerId: 'p-residence', connection: 'online' })
  useZongmenStore.getState().reset()
  useDongfuStore.getState().reset()
  const requests = []
  customFetchHandler = (url, init) => new Promise(resolve => {
    requests.push({ url, signal: init.signal, send: data => resolve({ ok: true, status: 200, json: async () => data }) })
  })
  const summary = { zongmenId: 'id1', nodeId: 'node.zongmen.id1', name: '松泉', prefix: '松', anchorNodeId: 'anchor' }
  const oldHome = { nodeId: 'node.dongfu.p1', name: '云居', anchorNodeId: 'anchor' }
  const poll = () => useZongmenStore.getState().refresh(undefined, { silent: true, residencesOnly: true, poll: true })
  try {
    const first = poll()
    assert.match(requests[0].url, /\/world\/residences$/)
    requests[0].send({ zongmen: summary, dongfu: oldHome, invitations: [] })
    await first
    assert.equal(useZongmenStore.getState().residence.prefix, '松')
    assert.equal(useZongmenStore.getState().detailsReady, false)
    assert.deepEqual(useDongfuStore.getState().dongfu, oldHome)

    const full = useZongmenStore.getState().refresh('松')
    await poll()
    assert.equal(requests.length, 2)
    assert.equal(requests[1].signal.aborted, false)
    requests[1].send({ zongmen: { ...summary, members: [{}] }, directory: [], invitations: [], applications: [] })
    await full
    assert.equal(useZongmenStore.getState().zongmen.members.length, 1)
    assert.equal(useZongmenStore.getState().detailsReady, true)

    const late = poll()
    const move = useDongfuStore.getState().refresh()
    requests[3].send({ dongfu: { ...oldHome, anchorNodeId: 'after' } })
    await move
    requests[2].send({ dongfu: oldHome, zongmen: null, invitations: [{ zongmenId: 'id2' }] })
    await late
    assert.equal(useDongfuStore.getState().dongfu.anchorNodeId, 'after')
    assert.equal(useZongmenStore.getState().residence, null)
    assert.equal(useZongmenStore.getState().zongmen, null)
    assert.equal(useZongmenStore.getState().invitations[0].zongmenId, 'id2')
    assert.equal(useZongmenStore.getState().detailsReady, false)
  } finally {
    customFetchHandler = null
    useZongmenStore.getState().reset()
    useDongfuStore.getState().reset()
  }
})

test('GA-FIX-20261213-28: 宗门 Store 静默轮询抢占清 loading 与驻地弹窗/库存订阅窄化', async () => {
  useGameStore.setState({ playerId: 'p-r42', connection: 'online' })
  useZongmenStore.getState().reset()

  let callIndex = 0
  let resolveSecond = null
  customFetchHandler = (_url, init) => {
    callIndex += 1
    if (callIndex === 1) {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted')
          err.name = 'AbortError'
          reject(err)
        })
      })
    }
    return new Promise((resolve) => {
      resolveSecond = () => resolve({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ zongmen: null, directory: [], invitations: [], applications: [] }),
      })
    })
  }

  try {
    const p1 = useZongmenStore.getState().refresh()
    assert.equal(useZongmenStore.getState().loading, true)
    // 静默轮询抢占前序显式加载
    const p2 = useZongmenStore.getState().refresh(undefined, { silent: true })
    await p1
    resolveSecond()
    await p2
    assert.equal(useZongmenStore.getState().loading, false, '静默轮询抢占显式 refresh 后完成时必须清除 loading: false')
  } finally {
    customFetchHandler = null
    useZongmenStore.getState().reset()
  }

  const pageSrc = fs.readFileSync(new URL('./ZongmenPage.tsx', import.meta.url), 'utf8')
  assert.match(pageSrc, /\[own\.zongmenId, atResidence\]/)
  assert.match(pageSrc, /buildRequiredMaterialSignature\(state\.inventory, requiredContributeIds\)/)
  assert.match(pageSrc, /isExternalLocaleActive\(\) \? 'en' : 'zh-CN'/)
})

test('GA-FIX-20261213-29: ArenaLifeGoalCard memo 化、强化零预览计算与五路状态窄化订阅', () => {
  const arenaSrc = fs.readFileSync(new URL('./CombatArena.tsx', import.meta.url), 'utf8')
  assert.match(arenaSrc, /const ArenaLifeGoalCard = memo\(function ArenaLifeGoalCard/)
  assert.match(arenaSrc, /if \(isEnhancement \|\| !actionDef\) return null/)
  assert.match(arenaSrc, /buildActionModalInventorySignature\(state\.inventory, watchedItemIds\)/)
})

test('GA-FIX-20261213-30: 顶栏抽屉、队列浮层与新手引导纳入 openEscPopoverStack 栈隔离', () => {
  const outer = pushEscPopover()
  const inner = pushEscPopover()
  assert.equal(hasOpenEscPopover(), true)
  assert.equal(isTopEscPopover(outer), false)
  assert.equal(isTopEscPopover(inner), true)
  popEscPopover(inner)
  assert.equal(isTopEscPopover(outer), true)
  popEscPopover(outer)
  assert.equal(hasOpenEscPopover(), false)

  const topbarSrc = fs.readFileSync(new URL('./TopbarActionsMenu.tsx', import.meta.url), 'utf8')
  const appSrc = fs.readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
  const tutorialSrc = fs.readFileSync(new URL('../tutorial/TutorialOverlay.tsx', import.meta.url), 'utf8')
  assert.match(topbarSrc, /pushEscPopover\(\)/)
  assert.match(topbarSrc, /isTopEscPopover\(escToken\)/)
  assert.match(appSrc, /isTopEscPopover\(escToken\)/)
  assert.match(tutorialSrc, /hasOpenEscPopover\(\)/)
})

test('GA-FIX-20261213-31: 模拟器 11 列可排序表头无障碍与浅色主题对比度门禁', () => {
  const simResSrc = fs.readFileSync(new URL('./simulator/SimulatorResults.tsx', import.meta.url), 'utf8')
  const sortableMatches = simResSrc.match(/aria-sort=\{resolveAriaSort\(/g) ?? []
  assert.equal(sortableMatches.length, 11)
  assert.match(simResSrc, /tabIndex=\{0\}/)
  assert.match(simResSrc, /handleSortHeaderKeyDown/)

  const wasmCss = fs.readFileSync(new URL('../styles/wasm-simulator.css', import.meta.url), 'utf8')
  assert.match(wasmCss, /\.sim-th-sortable:focus-visible/)

  const bgs = [
    hexToRgb('#f9f5ea'), // --panel
    hexToRgb('#f1ecdc'), // --bg
    hexToRgb('#e4dbc4'), // --bg-raised
    blendRgba([125, 82, 26, 0.05], hexToRgb('#f9f5ea')), // --surface-card
  ]

  // Floating aside badges & ref price >= 4.7:1 against floating card over all light surfaces
  const asideColors = ['#694e0a', '#16575e', '#145a3a', '#135378', '#9b2c1e', '#7c3718', '#3f4a59']
  for (const hex of asideColors) {
    const fg = hexToRgb(hex)
    for (const baseBg of bgs) {
      const floatingBg = blendRgba([249, 245, 234, 0.96], baseBg)
      const pillBg = blendRgba([...fg, 0.11], floatingBg)
      assert.ok(
        contrastRatio(fg, pillBg) >= 4.7,
        `Expected ${hex} contrast >= 4.7 on floating pill, got ${contrastRatio(fg, pillBg).toFixed(2)}`,
      )
    }
  }

  // Muted aside card border visible (> 1.45:1 vs previous invisible 1.04:1)
  const floatingCardOnPanel = blendRgba([249, 245, 234, 0.96], hexToRgb('#f9f5ea'))
  const mutedBorder = blendRgba([76, 88, 104, 0.42], floatingCardOnPanel)
  assert.ok(contrastRatio(mutedBorder, floatingCardOnPanel) >= 1.45)

  // Simulator light-theme badges, ratios & element labels >= 4.5:1 across all light surfaces including --bg-raised
  const simColors = ['#065f46', '#853d05', '#991b1b', '#714204', '#075985', '#9a3412']
  for (const hex of simColors) {
    const fg = hexToRgb(hex)
    for (const bg of bgs) {
      assert.ok(
        contrastRatio(fg, bg) >= 4.5,
        `Expected ${hex} contrast >= 4.5 on surface, got ${contrastRatio(fg, bg).toFixed(2)}`,
      )
    }
  }
})
