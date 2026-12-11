import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(FRONTEND_ROOT, '..')

const [
  {
    GANWU_ITEM_ID,
    computeTechniqueFoundationGain,
    computeTechniqueGanwuGain,
    resolveActionFoundationCost,
  },
  { calculateQueueActionEstimate },
  { useGameStore },
  { resolveItemSources },
  { resolveItemUsages },
  { LOCALES, getT, useI18nStore },
  { zhCN },
] = await Promise.all([
  import('../game/actionCalculations.ts'),
  import('../game/queueTimeEstimate.ts'),
  import('../game/gameStore.ts'),
  import('../game/itemSources.tsx'),
  import('../game/itemUsages.ts'),
  import('../i18n/index.ts'),
  import('../i18n/locales/zh-CN.ts'),
])

function parseHexRgb(hex) {
  const clean = hex.replace('#', '').trim()
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function relativeLuminanceRgb([r255, g255, b255]) {
  const lin = (v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r255) + 0.7152 * lin(g255) + 0.0722 * lin(b255)
}

function contrastRatioRgb(fgRgb, bgRgb) {
  const l1 = relativeLuminanceRgb(fgRgb)
  const l2 = relativeLuminanceRgb(bgRgb)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

test('1. ITEM_NOT_DISCARDABLE 错误码映射与三端词典对齐', () => {
  const gameClientSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/network/gameClient.ts'), 'utf8')
  assert.match(
    gameClientSrc,
    /ITEM_NOT_DISCARDABLE:\s*'common\.net\.cmdError\.itemNotDiscardable'/,
    'COMMAND_ERROR_I18N_KEYS 必须映射 ITEM_NOT_DISCARDABLE',
  )
  assert.equal(zhCN.common.net.cmdError.itemNotDiscardable, '该物品不可丢弃。')

  const templateCsv = readFileSync(path.join(FRONTEND_ROOT, 'public/locales/template.csv'), 'utf8')
  const enUsCsv = readFileSync(path.join(FRONTEND_ROOT, 'public/locales/en-US.csv'), 'utf8')
  assert.match(templateCsv, /^common\.net\.cmdError\.itemNotDiscardable,.*该物品不可丢弃。/m)
  assert.match(enUsCsv, /^common\.net\.cmdError\.itemNotDiscardable,该物品不可丢弃。,This item cannot be discarded\.$/m)
})

test('2. 满级封顶 (expToNext <= 0) 感悟比例消耗 1:1 对齐服务端，且 ActionModal 锁态文案与订阅裁剪正确', () => {
  assert.equal(resolveActionFoundationCost(0, 0.25), 0)
  assert.equal(resolveActionFoundationCost(-50, 0.25), 0)
  assert.equal(resolveActionFoundationCost(Number.NaN, 0.25), 0)
  assert.equal(resolveActionFoundationCost(100_000, 0), 0)
  // AwayFromZero: 10 * 0.25 = 2.5 -> 3；正数保底 1
  assert.equal(resolveActionFoundationCost(10, 0.25), 3)
  assert.equal(resolveActionFoundationCost(1, 0.05), 1)

  const reverseFateAction = {
    id: 'alchemy.reverse-fate-pill',
    name: '炼制逆命丹',
    type: 'alchemy',
    technique: 'alchemy',
    level: 19,
    durationSeconds: 30,
    foundationCostRatio: 0.25,
    inputs: { 'item.reverse-herb': 2 },
    yields: [{ kind: 'item', id: 'item.reverse-fate-pill', amount: 1, per: 'repeat' }],
  }
  const entry = {
    entryId: 'q-rfp',
    actionId: 'alchemy.reverse-fate-pill',
    type: 'alchemy',
    executionKind: 'timed',
    progressSeconds: 0,
    durationSeconds: 30,
    remainingRepeats: -1,
    status: 'running',
  }

  // Lv.127 满级封顶 expToNext === 0 且背包 0 感悟、草药够 3 轮 -> 必须按 3 轮推算而非误截断为 0 轮
  const maxLevelEstimate = calculateQueueActionEstimate({
    entry,
    action: reverseFateAction,
    inventory: [{ itemId: 'item.reverse-herb', amount: 6 }],
    stats: { realmLevel: 127, expToNextLinggen: 0 },
  })
  assert.equal(maxLevelEstimate.effectiveCount, 3)

  // Lv.20 正常境界 expToNext > 0 且背包 0 感悟 -> 受感悟库存约束为 0 轮
  const normalLevelZeroGanwu = calculateQueueActionEstimate({
    entry,
    action: reverseFateAction,
    inventory: [{ itemId: 'item.reverse-herb', amount: 6 }],
    stats: { realmLevel: 20, expToNextLinggen: 100_000 },
  })
  assert.equal(normalLevelZeroGanwu.effectiveCount, 0)

  const appSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/App.tsx'), 'utf8')
  assert.doesNotMatch(
    appSrc,
    /const foundation = useGameStore\(state => \(deps\.needsFoundation/,
    'CurrentActionRepeatsLabel 不应订阅高频跳变的 stats.foundation',
  )
  assert.doesNotMatch(
    appSrc,
    /const experience = useGameStore\(state => \(deps\.needsFoundation/,
    'CurrentActionRepeatsLabel 不应订阅高频跳变的 stats.experience',
  )
  assert.match(appSrc, /action\.technique && !isGanwuCostAction\(action\)/)
  assert.match(appSrc, /requiredGanwu > 0 &&/)
  assert.match(appSrc, /action-detail-extra\$\{currentGanwu < requiredGanwu \? ' is-insufficient' : ''\}/)
})

test('3. 浅色主题 .action-stat-pill--ganwu 与 .action-detail-extra 对比度 >= 4.5:1 (WCAG AA)', () => {
  const themeCss = readFileSync(path.join(FRONTEND_ROOT, 'src/styles/theme.css'), 'utf8')
  assert.match(themeCss, /:root\[data-theme="light"\]\s+\.action-stat-pill--ganwu\s+strong/)
  assert.match(themeCss, /:root\[data-theme="light"\]\s+\.action-stat-pill--ganwu\s*\{[^}]*border-color:\s*rgba\(22,\s*92,\s*118,\s*0\.35\)/)
  assert.match(themeCss, /:root\[data-theme="light"\]\s+\.action-detail-extra\.is-insufficient/)

  // 浅色主题 --qi (#165c76) 在宣纸亮底 (#fdfbf7) 与次级面板底 (#f1ece1) 上的对比度均须 >= 4.5:1
  const lightQi = parseHexRgb('#165c76')
  const ratioOnCard = contrastRatioRgb(lightQi, parseHexRgb('#fdfbf7'))
  const ratioOnPanel = contrastRatioRgb(lightQi, parseHexRgb('#f1ece1'))
  assert.ok(ratioOnCard >= 4.5, `亮色纸底对比度不足: ${ratioOnCard.toFixed(2)}`)
  assert.ok(ratioOnPanel >= 4.5, `亮色面板底对比度不足: ${ratioOnPanel.toFixed(2)}`)
})

test('4 & 5. CombatArena 强化伴生底蕴 0.6× / 伴生感悟 / 动态感悟投入 & InsightPage 筑基丹跨页签状态保持', () => {
  // 强化经验 100 在温故知新 (+20%) 下变为 120：伴生底蕴与伴生感悟均为 72（而非漏乘 0.6 的 120）
  const boostedTechExp = Math.max(1, Math.round(100 * 1.2))
  assert.equal(computeTechniqueFoundationGain(boostedTechExp), 72)
  assert.equal(computeTechniqueGanwuGain(boostedTechExp), 72)

  const arenaSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/CombatArena.tsx'), 'utf8')
  assert.match(arenaSrc, /foundationGain:\s*computeTechniqueFoundationGain\(techniqueExp\)/)
  assert.match(arenaSrc, /ganwuGain:\s*computeTechniqueGanwuGain\(techniqueExp\)/)
  assert.match(arenaSrc, /if\s*\(dynamicGanwuCost\s*>\s*0\)\s*\{\s*nonEnhanceInputs\[GANWU_ITEM_ID\]/)

  const insightSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/InsightPage.tsx'), 'utf8')
  assert.match(insightSrc, /const shouldTrackZhujiPill = activeTab === 'roots' && rootsSubTab === 'sixDimensions'/)
  assert.match(insightSrc, /if\s*\(shouldTrackZhujiPill && !hasEnoughZhujiPill && useZhujiPill\)\s*setUseZhujiPill\(false\)/)
})

test('6. 图鉴来源/用途索引 foundationCostRatio 感悟配方，且 3 处旧版双语文案同步刷新', async () => {
  const prevState = useGameStore.getState()
  try {
    useGameStore.setState({
      actions: [
        {
          id: 'alchemy.reverse-fate-pill',
          name: '炼制逆命丹',
          description: '',
          type: 'alchemy',
          technique: 'alchemy',
          level: 19,
          durationSeconds: 30,
          foundationCostRatio: 0.25,
          inputs: { 'item.spirit-herb': 3 },
          yields: [{ kind: 'item', id: 'item.reverse-fate-pill', amount: 1, per: 'repeat' }],
        },
        {
          id: 'alchemy.zhuji-pill',
          name: '炼制筑基丹',
          description: '',
          type: 'alchemy',
          technique: 'alchemy',
          level: 30,
          durationSeconds: 60,
          foundationCostRatio: 0.05,
          inputs: { 'item.spirit-herb': 5 },
          yields: [{ kind: 'item', id: 'item.zhuji-pill', amount: 1, per: 'repeat' }],
        },
      ],
      items: [
        { itemId: 'item.ganwu', name: '感悟', description: '', kind: 'material', category: 'special', tier: 3, level: 1 },
        { itemId: 'item.spirit-herb', name: '灵草', description: '', kind: 'material', category: 'herb', tier: 1, level: 1 },
        { itemId: 'item.reverse-fate-pill', name: '逆命丹', description: '', kind: 'material', category: 'pill', tier: 3, level: 19 },
        { itemId: 'item.zhuji-pill', name: '筑基丹', description: '', kind: 'material', category: 'pill', tier: 4, level: 30 },
      ],
      equipment: [],
      encounters: [],
      dungeons: [],
      buildings: [],
      maps: [],
    })

    const rfpSources = resolveItemSources('item.reverse-fate-pill', { unlimited: true })
    assert.equal(rfpSources.crafting.length, 1)
    const ganwuInput = rfpSources.crafting[0].inputs?.find(i => i.itemId === GANWU_ITEM_ID)
    assert.ok(ganwuInput, '逆命丹来源配方必须包含 item.ganwu 原料芯片')
    assert.equal(ganwuInput.foundationCostRatio, 0.25)

    const ganwuUsages = resolveItemUsages(GANWU_ITEM_ID)
    const actionIds = ganwuUsages.crafting.map(c => c.actionId)
    assert.deepEqual(actionIds, ['alchemy.reverse-fate-pill', 'alchemy.zhuji-pill'])
    assert.equal(ganwuUsages.crafting[0].foundationCostRatio, 0.25)
    assert.equal(ganwuUsages.crafting[1].foundationCostRatio, 0.05)
  } finally {
    useGameStore.setState(prevState)
  }

  assert.equal(
    zhCN.app.action.bonusSlowCraftDurationDesc,
    '特质【慢工出细活】使最终制造耗时变为 3 倍（消耗感悟的配方不受影响）',
  )
  assert.equal(
    zhCN.app.action.pipelineNoInsightDesc,
    '特质【流水线】使制造不再产出任何感悟（技艺经验、伴生底蕴与感悟、六维经验及修为归零）',
  )
  assert.equal(
    zhCN.app.changelog.ref.actionFoundationCost,
    '消耗感悟（当前升级所需修为的 {percent}%）',
  )

  const enUsCsv = readFileSync(path.join(FRONTEND_ROOT, 'public/locales/en-US.csv'), 'utf8')
  if (!LOCALES.includes('en-US')) {
    LOCALES.push('en-US')
  }
  const prevFetch = globalThis.fetch
  globalThis.fetch = async () => ({
    ok: true,
    text: async () => enUsCsv,
  })
  await useI18nStore.getState().setLocale('en-US')
  try {
    const tEn = getT()
    assert.equal(
      tEn('app.action.bonusSlowCraftDurationDesc'),
      'Trait [Slow and Steady] triples final crafting duration (recipes consuming Insight are unaffected)',
    )
    assert.equal(
      tEn('app.action.pipelineNoInsightDesc'),
      'Trait [Assembly Line] suppresses all crafting gains (Art EXP, companion Foundation & Insight, Six-Dim EXP, and Cultivation reduced to 0)',
    )
    assert.equal(
      tEn('app.changelog.ref.actionFoundationCost', { percent: 25 }),
      'Consumes Insight equal to 25% of Cultivation needed to advance',
    )
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
    globalThis.fetch = prevFetch
  }
})

test('7 & 8. tools/config-editor 新字段/双通道互斥校验 & 总纲 08 文档单行 <= 400 字符门禁', () => {
  const configTypes = readFileSync(path.join(REPO_ROOT, 'tools/config-editor/src/types/config.ts'), 'utf8')
  const itemsEditor = readFileSync(path.join(REPO_ROOT, 'tools/config-editor/src/components/editors/ItemsEditor.tsx'), 'utf8')
  const actionsEditor = readFileSync(path.join(REPO_ROOT, 'tools/config-editor/src/components/editors/ActionsEditor.tsx'), 'utf8')
  const configCtx = readFileSync(path.join(REPO_ROOT, 'tools/config-editor/src/context/ConfigContext.tsx'), 'utf8')

  assert.match(configTypes, /isDiscardable\?:\s*boolean;/)
  assert.match(configTypes, /foundationCostRatio\?:\s*number;/)
  assert.match(itemsEditor, /允许丢弃 \(IsDiscardable\)/)
  assert.match(actionsEditor, /感悟修为比例消耗 \(FoundationCostRatio\)/)
  assert.match(configCtx, /act-\$\{act\.id\}-ganwu-mutex/)

  const doc08 = readFileSync(path.join(REPO_ROOT, 'docs/design/总纲/08-大世界地图与质量预算遇怪系统.md'), 'utf8')
  const lines = doc08.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    assert.ok(lines[i].length <= 400, `08-大世界地图与质量预算遇怪系统.md 第 ${i + 1} 行超过 400 字符 (${lines[i].length})`)
  }
})
