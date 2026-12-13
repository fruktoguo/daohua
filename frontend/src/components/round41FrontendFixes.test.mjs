import '../../test-loader.mjs'
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(FRONTEND_ROOT, '..')

globalThis.__emptyGlob = (patterns) => {
  if (Array.isArray(patterns) && patterns[0] === '/public/locales/*.csv') {
    return { '/public/locales/en-US.csv': '/locales/en-US.csv' }
  }
  return {}
}
const enUsCsvRaw = readFileSync(path.join(FRONTEND_ROOT, 'public', 'locales', 'en-US.csv'), 'utf8')
const prevFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  if (String(url).endsWith('/locales/en-US.csv')) {
    return { ok: true, status: 200, statusText: 'OK', text: async () => enUsCsvRaw }
  }
  if (typeof prevFetch === 'function') return prevFetch(url)
  throw new Error(`Unexpected fetch in test: ${url}`)
}
const tempBundle = path.join(tmpdir(), `daohua-round41-ui-${Date.now()}.mjs`)
await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'ts',
    contents: `
      export { formatForumTitleText } from './GuidePage.tsx'
      export { buildRequiredMaterialSignature, parseRequiredMaterialSignature } from './NearbyPanel.tsx'
      export { resolveBuffCard } from './EntityReference.tsx'
      export {
        hasOpenEscPopover,
        isImeComposingKeyEvent,
        isTopEscPopover,
        popEscPopover,
        pushEscPopover,
      } from './Modal.tsx'
      export {
        buildActionModalInventorySignature,
        parseActionModalInventorySignature,
      } from '../game/actionCalculations.ts'
      export { formatDuelBattleRecord } from '../game/duelRecordFormatter.ts'
      export { WS_ERROR_I18N_KEYS } from '../network/gameClient.ts'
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
  globalThis.fetch = prevFetch
  rmSync(tempBundle, { force: true })
})

const {
  formatForumTitleText,
  buildRequiredMaterialSignature,
  parseRequiredMaterialSignature,
  resolveBuffCard,
  hasOpenEscPopover,
  isImeComposingKeyEvent,
  isTopEscPopover,
  popEscPopover,
  pushEscPopover,
  buildActionModalInventorySignature,
  parseActionModalInventorySignature,
  formatDuelBattleRecord,
  WS_ERROR_I18N_KEYS,
  getT,
  useI18nStore,
} = await import(pathToFileURL(tempBundle).href)

await useI18nStore.getState().setLocale('en-US')
await useI18nStore.getState().setLocale('zh-CN')

function withLocale(locale, fn) {
  const prev = useI18nStore.getState()
  useI18nStore.setState({ locale, loadedLocale: locale, error: null })
  try {
    return fn()
  } finally {
    useI18nStore.setState({
      locale: prev.locale,
      loadedLocale: prev.loadedLocale,
      error: prev.error,
    })
  }
}

function parseColorRgb(colorStr) {
  const trimmed = colorStr.trim()
  if (trimmed.startsWith('#')) {
    const clean = trimmed.slice(1)
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
      1,
    ]
  }
  const m = trimmed.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)/)
  assert.ok(m, `无法解析颜色: ${colorStr}`)
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1]
}

function compositeOver([r, g, b, a], [bgR, bgG, bgB]) {
  return [
    r * a + bgR * (1 - a),
    g * a + bgG * (1 - a),
    b * a + bgB * (1 - a),
  ]
}

function relativeLuminanceRgb([r255, g255, b255]) {
  const toLinear = c => {
    const s = c / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * toLinear(r255) + 0.7152 * toLinear(g255) + 0.0722 * toLinear(b255)
}

function contrastRatio(rgbA, rgbB) {
  const l1 = relativeLuminanceRgb(rgbA)
  const l2 = relativeLuminanceRgb(rgbB)
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

function extractCssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`)
  const match = css.match(re)
  assert.ok(match, `未找到 CSS 选择器块: ${selector}`)
  return match[1]
}

function extractProp(block, propName) {
  const re = new RegExp(`(?:^|;|\\s)${propName}\\s*:\\s*([^;]+);`)
  const match = block.match(re)
  return match ? match[1].trim() : null
}

test('GA-FIX-20261213-07: GuidePage formatForumTitleText 按需还原标题内联实体胶囊并支持双语本地化', () => {
  const catalogOptions = {
    isEquipmentItem: id => id.startsWith('equipment.'),
    resolveCatalogItemName: id => (id === 'item.spirit-herb' ? '青灵草' : undefined),
  }
  const plain = '筑基期剑修配装心得'
  assert.equal(formatForumTitleText(plain, getT(), catalogOptions), plain)

  const richTitle = '论 {{item:item.spirit-herb}} 与 {{linggen:fire}} 及 {{tip:极速流|攻速拉满}} 的搭配'
  withLocale('zh-CN', () => {
    const renderedZh = formatForumTitleText(richTitle, getT(), catalogOptions)
    assert.ok(!renderedZh.includes('{{'), `不应残留原始胶囊标记: ${renderedZh}`)
    assert.match(renderedZh, /青灵草/)
    assert.match(renderedZh, /极速流/)
  })
  withLocale('en-US', () => {
    const renderedEn = formatForumTitleText(richTitle, getT(), catalogOptions)
    assert.ok(!renderedEn.includes('{{'), `英文环境下不应残留原始胶囊标记: ${renderedEn}`)
    assert.doesNotMatch(renderedEn, /item\.spirit-herb/)
  })
})

test('GA-FIX-20261213-09: NearbyPanel 材料标量签名、切点清理、经验重渲染隔离与键盘无障碍契约', () => {
  const invA = [
    { itemId: 'item.wood', amount: 12 },
    { itemId: 'item.stone', amount: 5 },
    { itemId: 'item.unrelated', amount: 99 },
  ]
  const invB = [
    { itemId: 'item.wood', amount: 12 },
    { itemId: 'item.stone', amount: 5 },
    { itemId: 'item.unrelated', amount: 250 },
    { itemId: 'equipment.sword', variant: '+5', amount: 1 },
  ]
  const watched = new Set(['item.stone', 'item.wood'])
  const sigA = buildRequiredMaterialSignature(invA, watched)
  const sigB = buildRequiredMaterialSignature(invB, watched)
  assert.equal(sigA, sigB, '无关背包物品变化不应改变建设材料订阅签名')
  assert.deepEqual(
    parseRequiredMaterialSignature(sigA),
    new Map([
      ['item.stone', 5],
      ['item.wood', 12],
    ]),
  )

  const nearbySrc = readFileSync(path.join(__dirname, 'NearbyPanel.tsx'), 'utf8')
  assert.match(nearbySrc, /const SelfNearbyRealmBadge = memo\(/)
  assert.match(nearbySrc, /const isPeopleTab = tab === 'people'/)
  assert.match(nearbySrc, /isPeopleTab \? state\.nearbyPlayers : EMPTY_NEARBY_PLAYERS/)
  assert.match(nearbySrc, /const locationContextKey = `\$\{playerId\}\\0\$\{world\.nodeId \?\? ''\}`/)
  assert.match(nearbySrc, /isImeComposingKeyEvent\(/)
  assert.match(nearbySrc, /role="button"/)
  assert.match(nearbySrc, /tabIndex=\{0\}/)
})

test('GA-FIX-20261213-10: ActionModal 最小化按需订阅与触发器下拉/确认框 IME 229 及浮层栈防穿透', () => {
  const watched = ['currency.spirit-stone', 'item.ganwu', 'item.iron']
  const inv1 = [
    { itemId: 'item.iron', amount: 20 },
    { itemId: 'item.iron', variant: '+1', amount: 99 },
    { itemId: 'currency.spirit-stone', amount: 500 },
    { itemId: 'item.drop-junk', amount: 1 },
  ]
  const inv2 = [
    ...inv1.slice(0, 3),
    { itemId: 'item.drop-junk', amount: 888 },
  ]
  const sig1 = buildActionModalInventorySignature(inv1, watched)
  const sig2 = buildActionModalInventorySignature(inv2, watched)
  assert.equal(sig1, sig2, '无关掉落物变动不应改变 ActionModal 背包标量签名')
  assert.deepEqual(parseActionModalInventorySignature(sig1), {
    'currency.spirit-stone': 500,
    'item.ganwu': 0,
    'item.iron': 20,
  })

  const appSrc = readFileSync(path.join(FRONTEND_ROOT, 'src', 'App.tsx'), 'utf8')
  const modalBlockStart = appSrc.indexOf('const ActionModal = memo(')
  const modalBlockEnd = appSrc.indexOf('function readActionModalServerNowSeconds', modalBlockStart)
  const actionModalBlock = appSrc.slice(
    modalBlockStart,
    modalBlockEnd > modalBlockStart ? modalBlockEnd : modalBlockStart + 8000,
  )
  assert.doesNotMatch(actionModalBlock, /useGameStore\(state\s*=>\s*state\.inventory\)/)
  assert.doesNotMatch(actionModalBlock, /useGameStore\(state\s*=>\s*state\.stats\)/)
  assert.doesNotMatch(actionModalBlock, /useGameStore\(state\s*=>\s*state\.combat\)/)
  assert.match(actionModalBlock, /if \(startsImmediately\) return EMPTY_ACTION_YIELD_PREVIEW/)
  assert.match(appSrc, /hasOpenModalLayer\(\) \|\| hasOpenEscPopover\(\)/)

  // IME keyCode 229 识别与浮层栈运行态校验
  assert.equal(isImeComposingKeyEvent({ isComposing: false, keyCode: 229 }), true)
  assert.equal(isImeComposingKeyEvent({ isComposing: true, keyCode: 13 }), true)
  assert.equal(isImeComposingKeyEvent({ isComposing: false, keyCode: 13 }), false)

  assert.equal(hasOpenEscPopover(), false)
  const token = pushEscPopover()
  assert.equal(hasOpenEscPopover(), true)
  assert.equal(isTopEscPopover(token), true)
  popEscPopover(token)
  assert.equal(hasOpenEscPopover(), false)

  const triggerEditorSrc = readFileSync(path.join(__dirname, 'CombatTriggerEditor.tsx'), 'utf8')
  assert.match(triggerEditorSrc, /const escToken = pushEscPopover\(\)/)
  assert.match(triggerEditorSrc, /!isTopEscPopover\(escToken\)/)
  assert.match(triggerEditorSrc, /e\.stopImmediatePropagation\(\)/)
  assert.match(triggerEditorSrc, /popEscPopover\(escToken\)/)

  const confirmDialogSrc = readFileSync(path.join(__dirname, 'ConfirmDialog.tsx'), 'utf8')
  assert.match(confirmDialogSrc, /isImeComposingKeyEvent\(event\)/)
  assert.match(confirmDialogSrc, /hasOpenEscPopover\(\)/)
})

test('GA-FIX-20261213-11: CombatSimulatorModal 异步纪元防串改与后台标签页 10Hz 计时休眠对齐', () => {
  const simModalSrc = readFileSync(
    path.join(__dirname, 'simulator', 'CombatSimulatorModal.tsx'),
    'utf8',
  )
  assert.match(simModalSrc, /const configEpochRef = useRef\(0\)/)
  assert.match(simModalSrc, /const customSeqRef = useRef\(0\)/)
  assert.match(simModalSrc, /const abortAllImports = useCallback\(/)
  assert.match(simModalSrc, /const documentVisible = useDocumentVisible\(\)/)
  assert.match(simModalSrc, /if \(!documentVisible\) return undefined/)
  assert.match(simModalSrc, /Date\.now\(\) - runStartedAtRef\.current/)
})

test('GA-FIX-20261213-11: guide.css 与 theme.css 浅色主题灵根胶囊、提示词与名次徽章均满足 WCAG AA >= 4.5:1', () => {
  const guideCss = readFileSync(path.join(FRONTEND_ROOT, 'src', 'styles', 'guide.css'), 'utf8')
  const themeCss = readFileSync(path.join(FRONTEND_ROOT, 'src', 'styles', 'theme.css'), 'utf8')

  const surfaces = {
    panel: [249, 245, 234],
    bgRaised: [228, 219, 196],
    cardOnPanel: compositeOver([125, 82, 26, 0.07], [249, 245, 234]),
    cardOnRaised: compositeOver([125, 82, 26, 0.07], [228, 219, 196]),
    leaderboardRow: compositeOver([255, 255, 255, 0.68], [249, 245, 234]),
    leaderboardHover: compositeOver([125, 82, 26, 0.09], [249, 245, 234]),
  }

  const guideSelectors = [
    ":root[data-theme='light'] .guide-linggen-pill--metal",
    ":root[data-theme='light'] .guide-linggen-pill--wood",
    ":root[data-theme='light'] .guide-linggen-pill--water",
    ":root[data-theme='light'] .guide-linggen-pill--fire",
    ":root[data-theme='light'] .guide-linggen-pill--earth",
    ":root[data-theme='light'] .guide-tip-pill",
  ]
  for (const sel of guideSelectors) {
    const block = extractCssBlock(guideCss, sel)
    const fg = parseColorRgb(extractProp(block, 'color'))
    const bgProp = extractProp(block, 'background')
    const pillBg = bgProp ? parseColorRgb(bgProp) : [0, 0, 0, 0]
    for (const [surfName, surfRgb] of Object.entries(surfaces)) {
      const actualBg = compositeOver(pillBg, surfRgb)
      const ratio = contrastRatio(fg, actualBg)
      assert.ok(ratio >= 4.5, `${sel} 在 ${surfName} 底色上对比度不足: ${ratio.toFixed(2)}:1`)
    }
  }

  const themeSelectors = [
    ':root[data-theme="light"] .leaderboard-rank.is-top1',
    ':root[data-theme="light"] .leaderboard-rank.is-top2',
    ':root[data-theme="light"] .leaderboard-rank.is-top3',
    ':root[data-theme="light"] .chat-rank-capsule',
    ':root[data-theme="light"] .chat-rank-capsule.is-top1',
    ':root[data-theme="light"] .chat-rank-capsule.is-top2',
    ':root[data-theme="light"] .chat-rank-capsule.is-top3',
    ':root[data-theme="light"] .guide-rank-pill',
  ]
  for (const sel of themeSelectors) {
    const block = extractCssBlock(themeCss, sel)
    const fg = parseColorRgb(extractProp(block, 'color'))
    const bgProp = extractProp(block, 'background')
    assert.ok(bgProp, `${sel} 必须显式声明浅色背景以防特异性覆盖`)
    const pillBg = parseColorRgb(bgProp)
    for (const [surfName, surfRgb] of Object.entries(surfaces)) {
      const actualBg = compositeOver(pillBg, surfRgb)
      const ratio = contrastRatio(fg, actualBg)
      assert.ok(ratio >= 4.5, `${sel} 在 ${surfName} 底色上对比度不足: ${ratio.toFixed(2)}:1`)
    }
  }
})

test('GA-FIX-20261213-12: duelRecordFormatter 同目标多段连击不误合并且嵌套装备被动输出装备胶囊与触发者', () => {
  const catalog = {
    abilities: [{ abilityId: 'ability.wanjian-guizong', name: '万剑归宗' }],
    items: [],
    equipment: [
      { equipmentId: 'equipment.changhu-zhenhunpei', name: '长湖镇魂佩' },
      { equipmentId: 'equipment.jinbei-zhenshanjia', name: '金背震山甲' },
    ],
    buffs: [],
    traits: {},
  }
  const record = {
    id: 'duel-r41',
    at: 1000,
    dur: 5.0,
    out: 1,
    tr: false,
    u: [
      { n: '张三', ally: true },
      { n: '李四', ally: false },
      { n: '王五', ally: false },
    ],
    defs: [
      'ability.wanjian-guizong',
      'equipment.changhu-zhenhunpei',
      'equipment.jinbei-zhenshanjia',
    ],
    acts: [
      {
        // 单体多段同数值连击李四 3 次 + 长湖镇魂佩追击 + 金背震山甲反震
        t: 0.5,
        a: 0,
        k: 1,
        d: 0,
        fx: [
          { s: 0, tg: 1, ek: 0, dk: 0, el: 1, fl: 0, v: 100 },
          { s: 0, tg: 1, ek: 0, dk: 0, el: 1, fl: 0, v: 100 },
          { s: 0, tg: 1, ek: 0, dk: 0, el: 1, fl: 0, v: 100 },
          { s: 0, tg: 1, ek: 0, dk: 1, el: 0, fl: 0, v: 100, df: 1 },
          { s: 1, tg: 0, ek: 0, dk: 0, el: 5, fl: 0, v: 65, df: 2 },
        ],
      },
      {
        // 真 AoE 命中不同目标李四、王五仍正常合并，但不吞并随后的装备被动
        t: 1.5,
        a: 0,
        k: 1,
        d: 0,
        fx: [
          { s: 0, tg: 1, ek: 0, dk: 0, el: 1, fl: 0, v: 120 },
          { s: 0, tg: 2, ek: 0, dk: 0, el: 1, fl: 0, v: 120 },
          { s: 0, tg: 1, ek: 0, dk: 0, el: 1, fl: 0, v: 120, df: 1 },
        ],
      },
    ],
  }

  withLocale('zh-CN', () => {
    const formatted = formatDuelBattleRecord(record, catalog, getT())
    const text0 = formatted[0].segments.map(s => (s.type === 'text' ? s.value : `[${s.label}]`)).join('')
    assert.doesNotMatch(text0, /李四、李四/, `同目标多段连击禁止合并为重复名字: ${text0}`)
    const itemRefs0 = formatted[0].segments.filter(s => s.type === 'reference' && s.kind === 'item')
    assert.deepEqual(
      itemRefs0.map(r => r.id),
      ['equipment.changhu-zhenhunpei', 'equipment.jinbei-zhenshanjia'],
    )
    assert.match(text0, /李四 触发 \[金背震山甲\]/)

    const text1 = formatted[1].segments.map(s => (s.type === 'text' ? s.value : `[${s.label}]`)).join('')
    assert.match(text1, /李四、王五/)
    assert.ok(
      formatted[1].segments.some(
        s => s.type === 'reference' && s.kind === 'item' && s.id === 'equipment.changhu-zhenhunpei',
      ),
      '紧随真 AoE 之后的嵌套装备被动不得被并入主技能群伤而丢失装备胶囊',
    )
  })
})

test('GA-FIX-20261213-13: WS 与登录/注册/TapTap 新增错误码映射及中英文词条完整闭合', () => {
  assert.equal(WS_ERROR_I18N_KEYS.INVALID_RISK_SIGNALS, 'common.net.wsError.riskCheckFailed')

  const accountSrc = readFileSync(path.join(FRONTEND_ROOT, 'src', 'network', 'account.ts'), 'utf8')
  for (const code of [
    'ACCOUNT_DISABLED',
    'ACCOUNT_RISK_REJECTED',
    'DISPLAY_NAME_CONFLICT',
    'INVITE_CODE_CONFLICT',
    'TAPTAP_DUPLICATE',
  ]) {
    assert.ok(accountSrc.includes(`${code}:`), `account.ts 缺少错误码映射: ${code}`)
  }

  for (const key of [
    'app.login.errorAccountDisabled',
    'app.login.errorTapTapConflict',
    'app.login.errorTapTapDuplicate',
    'common.net.wsError.riskCheckFailed',
  ]) {
    withLocale('zh-CN', () => {
      const val = getT()(key)
      assert.notEqual(val, key, `中文词典缺失 ${key}`)
    })
    withLocale('en-US', () => {
      const val = getT()(key)
      assert.notEqual(val, key, `英文词典缺失 ${key}`)
      assert.doesNotMatch(val, /[\u4e00-\u9fff]/, `英文词条残留中文: ${key} -> ${val}`)
    })
  }
})

test('GA-FIX-20261213-14: EntityReference resolveBuffCard 精确命中隐式打击符箓减益副卡而非整张符箓主卡', () => {
  const strikeTalisman = {
    itemId: 'item.dingshen-talisman',
    name: '定神符',
    category: 'consumable',
    subCategory: 'talisman',
    usableInActionTypes: ['combat'],
    cooldownSeconds: 12,
    strike: {
      manaCostRatio: 0.05,
      spellAttackRatio: 1.2,
      flatDamage: 45,
      damageKind: 'spell',
      targetType: 'targetEnemy',
      element: 'metal',
      onHitBuff: {
        // 隐式符箓减益：配表不写 buffId，运行时 ID 为 ability-buff:item.dingshen-talisman
        name: '定神麻痹',
        durationSeconds: 6,
        attackSpeedPoints: -25,
      },
    },
  }

  withLocale('zh-CN', () => {
    const resolved = resolveBuffCard(
      'ability-buff:item.dingshen-talisman',
      [],
      [strikeTalisman],
      [],
      getT(),
    )
    assert.ok(resolved, '隐式打击符箓减益应成功解析出悬浮卡')
    assert.equal(resolved.durationSeconds, 6)
    assert.ok(resolved.content, '应命中减益副卡结构化 BonusAsideList content，而非回退到 describeItemEffects 纯文本行')
    assert.equal(resolved.cardLines, undefined)
  })
})
