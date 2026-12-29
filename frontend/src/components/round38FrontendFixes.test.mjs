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

globalThis.__emptyGlob = () => ({})
const tempSimBundle = path.join(tmpdir(), `daohua-round38-sim-${Date.now()}.mjs`)
await build({
  stdin: {
    resolveDir: __dirname,
    loader: 'ts',
    contents: `
      export { computeConsumedByItem, resolveDisplayCombatSlots } from './simulator/SimulatorResults.tsx'
      export { formatSimulatorWorkerError, withoutSimulatorWallets, withSimulatedConsumableStock } from './simulator/CombatSimulatorModal.tsx'
      export { LOCALES, getT, useI18nStore } from '../i18n/index.ts'
    `,
  },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  outfile: tempSimBundle,
  logLevel: 'error',
  define: {
    'import.meta.env': '{}',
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
  rmSync(tempSimBundle, { force: true })
})

const [
  { SimultaneousCombatWave },
  { CombatEncounterState },
  { BuffIds, CombatDamageKind, EquipmentPassives, createCombatantStats },
  { buildGameDataCatalog },
  { generateRandomDaoName, RANDOM_DAO_NAMES_EN },
  { resolvePartyLinkDisplay },
  { computeConsumedByItem, resolveDisplayCombatSlots, formatSimulatorWorkerError, withoutSimulatorWallets, withSimulatedConsumableStock, LOCALES, getT, useI18nStore },
] = await Promise.all([
  import('../game/simulator/engine/simultaneousWave.ts'),
  import('../game/simulator/engine/combatModels.ts'),
  import('../game/simulator/engine/rules.ts'),
  import('../game/simulator/engine/catalog.ts'),
  import('./LoginPage.tsx'),
  import('../game/entityNames.ts'),
  import(pathToFileURL(tempSimBundle).href),
])

test('分享预演不携带真实余额，导入后按战斗栏和主动符箓重建虚拟库存', () => {
  const member = {
    assets: [{ itemId: 'item.gongde', variant: '', quantity: 314 }, { itemId: 'item.zhixue-powder', variant: '', quantity: 7 }],
    combatAutoUseSlots: [{ enabled: true, itemId: 'item.zhixue-powder', quantity: 1 }],
    abilitySlots: [{}, { abilityId: 'item.talisman' }],
  }
  const exported = withoutSimulatorWallets([member])
  assert.deepEqual(exported[0].assets, [])
  assert.equal(member.assets.length, 2)
  const [simulated] = withSimulatedConsumableStock(JSON.parse(JSON.stringify(exported)))
  assert.deepEqual(simulated.assets.map(a => a.itemId), ['item.zhixue-powder', 'item.talisman'])
  assert.ok(simulated.assets.every(a => a.quantity > 7))
})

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

test('GA-FIX-20261212-16: SimultaneousCombatWave.commit 先执行 _buffRemoveOps 再落账本波新受击 xuyiGains 与 jianjueHits', () => {
  const pStats = createCombatantStats(1000, 200, 50, 0.5)
  pStats.traits = ['trait.xuyi']
  pStats.equipmentPassives = EquipmentPassives.Jianjue
  const eStats = createCombatantStats(1000, 200, 50, 0.5)
  const encounter = CombatEncounterState.create(
    'wave-commit-order',
    12345n,
    { stats: pStats, skills: [] },
    [{ stats: eStats, skills: [] }],
    5.0,
    true,
  )
  const unitA = encounter.player
  unitA.traits = ['trait.xuyi']
  const unitB = encounter.enemies[0]

  unitA.setBuff({
    buffId: BuffIds.Xuyi,
    expiresAtSeconds: Number.MAX_VALUE,
    stacks: 1200,
    name: '蓄意',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  unitA.setBuff({
    buffId: BuffIds.Jianjue,
    expiresAtSeconds: Number.MAX_VALUE,
    stacks: 4,
    name: '剑诀',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })

  const events = []
  const wave = new SimultaneousCombatWave(0)

  // 模拟同波次内：甲主动出手触发蓄意爆发 / 吞噬剑诀（记入 _buffRemoveOps），同时被乙命中产生新的蓄意与剑诀受击层数
  wave.deferBuffOp(() => unitA.removeBuffsWhere((b) => b.buffId === BuffIds.Xuyi), 'remove')
  wave.deferBuffOp(() => unitA.removeBuffsWhere((b) => b.buffId === BuffIds.Jianjue), 'remove')
  wave.recordDamage(unitB, unitA, 150, true, false, { qingtianHit: { counted: false }, rage: false })
  wave.commit(encounter, events)

  const xuyiAfter = unitA.buffs.find((b) => b.buffId === BuffIds.Xuyi)
  const jianjueAfter = unitA.buffs.find((b) => b.buffId === BuffIds.Jianjue)
  assert.equal(xuyiAfter?.stacks, 150, '本波新受击获得的蓄意层数不得被同波 _buffRemoveOps 误清空')
  assert.equal(jianjueAfter?.stacks, 1, '本波新受击获得的剑诀层数不得被同波 _buffRemoveOps 误清空')
})

test('GA-FIX-20261212-21: combatEngine 移形击杀冷却归零守卫、catalog 打击 damageKind 解析与 SimulatorResults 消耗守恒/符法天命无限槽展示', () => {
  const engineSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/game/simulator/engine/combatEngine.ts'), 'utf8')
  assert.match(
    engineSrc,
    /if\s*\(\s*hasYixing\s*&&\s*killedAnyTarget\s*&&\s*abilityFlag\(ability,\s*'resetCooldownOnYixingKill'\)/,
  )

  const rawCatalogJson = JSON.parse(
    readFileSync(path.join(FRONTEND_ROOT, 'src/game/simulator/data/simulatorCatalog.json'), 'utf8'),
  )
  const rawItems = {
    ...rawCatalogJson.rawItems,
    'item.test-phys-strike': {
      id: 'item.test-phys-strike',
      name: '测试物理符',
      kind: 'consumable',
      category: 'consumable',
      subCategory: 'talisman',
      level: 1,
      consumable: {
        usableInActionTypes: ['combat'],
        cooldownSeconds: 5,
        strike: { damageKind: ' PHYSICAL ', physicalAttackRatio: 1.0 },
      },
    },
    'item.test-default-strike': {
      id: 'item.test-default-strike',
      name: '测试缺省术法符',
      kind: 'consumable',
      category: 'consumable',
      subCategory: 'talisman',
      level: 1,
      consumable: {
        usableInActionTypes: ['combat'],
        cooldownSeconds: 5,
        strike: { damageKind: '', spellAttackRatio: 1.0 },
      },
    },
  }
  const catalog = buildGameDataCatalog({ ...rawCatalogJson, rawItems })
  assert.equal(catalog.items.get('item.test-phys-strike')?.consumable?.strike?.damageKind, CombatDamageKind.Physical)
  assert.equal(catalog.items.get('item.test-default-strike')?.consumable?.strike?.damageKind, CombatDamageKind.Spell)

  // 怪物掉落 3 个止血散、死亡遗失 1 个止血散、真实消耗 5 个止血散 -> 净变动 netDelta = 3 - 1 - 5 = -3；
  // 另有普通材料死亡遗失 2 个（0 消耗）与术法位雷击符消耗 12 张（cdUntil === 0 未进入 combatAutoUseSlots）
  const mockMember = {
    items: [{ itemId: 'item.zhixue-powder', variant: '', quantity: 3 }],
    itemsLost: [
      { itemId: 'item.zhixue-powder', variant: '', quantity: 1 },
      { itemId: 'item.wolf-fang', variant: '', quantity: 2 },
    ],
    assetDeltas: [
      { itemId: 'item.zhixue-powder', variant: '', quantity: -3 },
      { itemId: 'item.wolf-fang', variant: '', quantity: -2 },
      { itemId: 'item.leiji-talisman', variant: '', quantity: -12 },
    ],
    combatAutoUseSlots: [],
    remainingConsumableBalances: [
      { itemId: 'item.leiji-talisman', variant: '', quantity: 999_999_988 },
    ],
  }
  const consumed = computeConsumedByItem(mockMember)
  assert.equal(consumed.get('item.zhixue-powder'), 5, '怪物掉落同款消耗品与死亡遗失不得抵消或污染真实消耗统计')
  assert.equal(consumed.has('item.wolf-fang'), false, '纯死亡遗失不得被误计为消耗品消耗')
  assert.equal(consumed.get('item.leiji-talisman'), 12)

  const display = resolveDisplayCombatSlots(mockMember, consumed)
  assert.equal(display.slots.length, 1, 'cdUntil === 0 未进 combatAutoUseSlots 的虚拟无限术法符箓应自动补入概览槽位条')
  assert.equal(display.slots[0].itemId, 'item.leiji-talisman')
  assert.equal(display.slots[0].group, 'ability')
})

test('GA-FIX-20261212-19, 22 & 24: SocialPage/富文本隐藏地点神识门控、挂机终端底层门控与按键守卫、ChatPartyReference 同源解析', () => {
  const socialSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/SocialPage.tsx'), 'utf8')
  assert.match(socialSrc, /isWorldNodePerceived\(node,\s*consciousnessLevel,\s*currentWorldNodeId\)/)
  assert.match(socialSrc, /!isResidenceNodeId\(node\.nodeId\)/)
  assert.match(socialSrc, /if\s*\(game\s*!==\s*null\s*\|\|\s*idleModeOpen\)\s*return undefined/)

  const appSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/App.tsx'), 'utf8')
  assert.match(appSrc, /<ExplorationPage hidden=\{showIdleOverlay \|\| activeTab !== 'exploration'\} \/>/)
  assert.match(appSrc, /<CraftingPage hidden=\{showIdleOverlay \|\| activeTab !== 'crafting'\} \/>/)
  assert.match(appSrc, /<MapPage hidden=\{showIdleOverlay \|\| activeTab !== 'map'\} \/>/)
  assert.match(appSrc, /<CombatDetailsPage hidden=\{showIdleOverlay \|\| activeTab !== 'combat'\} \/>/)

  const marketSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/MarketPage.tsx'), 'utf8')
  assert.match(marketSrc, /const needPolling = !idleModeOpen && \(selectedItemId !== null \|\| needOrders\)/)

  const termSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/TerminalIdleOverlay.tsx'), 'utf8')
  assert.match(termSrc, /if\s*\(event\.isComposing \|\| event\.keyCode === 229\)\s*return/)
  assert.match(termSrc, /if\s*\(hasOpenModalLayer\(\) \|\| hasOpenEscPopover\(\)\)\s*return/)

  const chatMsgSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/ChatMessageContent.tsx'), 'utf8')
  const guideRichSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/GuideRichContent.tsx'), 'utf8')
  const entityRefSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/EntityReference.tsx'), 'utf8')
  assert.match(chatMsgSrc, /resolvePartyLinkDisplay\(t,\s*party,\s*maps\)/)
  for (const [label, src] of [
    ['ChatMessageContent', chatMsgSrc],
    ['GuideRichContent', guideRichSrc],
    ['EntityReference', entityRefSrc],
  ]) {
    assert.match(src, /isWorldNodePerceived\(/, `${label} 必须接入 isWorldNodePerceived 隐藏地点门控`)
    assert.match(src, /common\.net\.cmdError\.consciousnessTooLow/, `${label} 未感知隐藏节点必须提示神识不足`)
  }

  // 验证未知 activityKind 与纯空白队名经 resolvePartyLinkDisplay 后零裸键泄漏
  const t = getT()
  const display = resolvePartyLinkDisplay(
    t,
    { partyId: 'p1', name: '   ', activityKind: 'unknown_future_kind', nodeId: '' },
    [],
  )
  assert.ok(!display.activityLabel.includes('social.activity.'), `不得泄露裸翻译键: ${display.activityLabel}`)
  assert.ok(display.partyTitle.trim().length > 0, '纯空白队名必须回退未命名默认文案')
})

test('GA-FIX-20261212-23: checkin.css 与 dungeon.css 暗/亮双主题 Alpha 合成对比度 >= 4.5:1 且锁定行仅淡化图标', () => {
  const checkinCss = readFileSync(path.join(FRONTEND_ROOT, 'src/styles/checkin.css'), 'utf8')
  const dungeonCss = readFileSync(path.join(FRONTEND_ROOT, 'src/styles/dungeon.css'), 'utf8')

  assert.match(checkinCss, /:root\[data-theme="light"\]\s+\.checkin-inline-error/)
  assert.doesNotMatch(dungeonCss, /\.dungeon-loot-row\.is-locked\s*\{/)
  assert.match(dungeonCss, /\.dungeon-loot-row\.is-locked\s+\.dungeon-loot-tile\s*\{\s*opacity:\s*0\.65;/)

  const darkSurfaces = [parseColorRgb('#12161e'), parseColorRgb('#1a202c')]
  const lightSurfaces = [parseColorRgb('#fdfbf7'), parseColorRgb('#f1ece1')]

  // 暗色主题：checkin 凶/报错与 dungeon 5 档提亮难度色 + 波次/保底标签对比度校验
  const darkPairs = [
    ['checkin dark error', '#ff6b6b', 'rgba(224, 82, 82, 0.10)'],
    ['dungeon dark hell', '#f28b7b', 'rgba(217, 107, 89, 0.15)'],
    ['dungeon dark yellow', '#66cc8a', 'rgba(58, 156, 96, 0.15)'],
    ['dungeon dark mystic', '#7cb6f5', 'rgba(79, 143, 216, 0.16)'],
    ['dungeon dark earth', '#b79ef8', 'rgba(123, 97, 209, 0.18)'],
    ['dungeon dark divine', '#f78888', 'rgba(217, 74, 74, 0.18)'],
    ['dungeon wave normal', '#c4ced8', 'rgba(183, 194, 204, 0.14)'],
    ['dungeon wave elite', '#d6b4fc', 'rgba(192, 132, 252, 0.18)'],
    ['dungeon wave boss', '#ff9488', 'rgba(200, 82, 63, 0.22)'],
    ['dungeon loot guaranteed', '#8cd4ad', 'rgba(114, 169, 140, 0.16)'],
  ]
  for (const [label, fg, bg] of darkPairs) {
    const fgRgb = parseColorRgb(fg)
    const bgRgba = parseColorRgb(bg)
    for (const surface of darkSurfaces) {
      const compBg = compositeOver(bgRgba, surface)
      const ratio = contrastRatioRgb(fgRgb, compBg)
      assert.ok(ratio >= 4.5, `${label} 暗色底对比度不足 4.5:1 (实测 ${ratio.toFixed(2)})`)
    }
  }

  // 亮色主题：checkin --seal-deep 与 dungeon mystic / 波次 / 保底标签对比度校验
  const lightPairs = [
    ['checkin light error', '#8c2418', 'rgba(224, 82, 82, 0.10)'],
    ['dungeon light mystic', '#1d5285', 'rgba(29, 82, 133, 0.10)'],
    ['dungeon light wave normal', '#3b4654', 'rgba(76, 88, 104, 0.12)'],
    ['dungeon light wave elite', '#5b327d', 'rgba(105, 64, 140, 0.14)'],
    ['dungeon light wave boss', '#8c2418', 'rgba(155, 52, 40, 0.14)'],
    ['dungeon light loot guaranteed', '#15593d', 'rgba(23, 96, 67, 0.12)'],
  ]
  for (const [label, fg, bg] of lightPairs) {
    const fgRgb = parseColorRgb(fg)
    const bgRgba = parseColorRgb(bg)
    for (const surface of lightSurfaces) {
      const compBg = compositeOver(bgRgba, surface)
      const ratio = contrastRatioRgb(fgRgb, compBg)
      assert.ok(ratio >= 4.5, `${label} 亮色底对比度不足 4.5:1 (实测 ${ratio.toFixed(2)})`)
    }
  }
})

test('GA-FIX-20261212-25: en-US 模拟器互斥特质与成员校验零中文穿透 + 注册页英文随机道号合规', async () => {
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
    assert.equal(tEn('combat.simulator.error.invalidJson'), 'Invalid JSON configuration file.')
    assert.equal(tEn('combat.simulator.error.validationFailed'), 'Simulation validation failed.')

    const mutualCombatMsg = formatSimulatorWorkerError(
      new Error('预演档案第 1 名成员特质「我不导了」与「别停止引导」互斥，无法同时装配。'),
      tEn,
    )
    assert.ok(!/[\u4e00-\u9fff]/.test(mutualCombatMsg), `en-US 互斥特质报错不得残留中文: ${mutualCombatMsg}`)
    assert.match(mutualCombatMsg, /No More Channeling/)
    assert.match(mutualCombatMsg, /Never Stop Channeling/)

    const mutualCraftMsg = formatSimulatorWorkerError(
      new Error('预演档案第 1 名成员特质「流水线」与「慢工出细活」互斥，无法同时装配。'),
      tEn,
    )
    assert.ok(!/[\u4e00-\u9fff]/.test(mutualCraftMsg), `en-US 技艺互斥特质报错不得残留中文: ${mutualCraftMsg}`)

    const memberClauseMsg = formatSimulatorWorkerError(
      new Error('预演档案第 2 名成员术法位只能装配神通术法。'),
      tEn,
    )
    assert.equal(memberClauseMsg, 'Member #2: Active slots can only equip active abilities.')

    const nonMemberUnknown = formatSimulatorWorkerError(new Error('未知全局预演错误。'), tEn)
    assert.equal(nonMemberUnknown, 'Simulation validation failed.')

    const nameRegex = /^[\u4e00-\u9fa5a-zA-Z0-9_]+$/
    for (let i = 0; i < RANDOM_DAO_NAMES_EN.length; i++) {
      assert.ok(RANDOM_DAO_NAMES_EN[i].length <= 10, `英文道号词根不得超过 10 字母: ${RANDOM_DAO_NAMES_EN[i]}`)
      const generated = generateRandomDaoName(true, () => i / RANDOM_DAO_NAMES_EN.length)
      assert.match(generated, /^[A-Za-z]+[0-9]{2}$/)
      assert.ok(generated.length >= 7 && generated.length <= 12, `英文随机道号长度须在 7..12: ${generated}`)
      assert.match(generated, nameRegex)
    }
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
    globalThis.fetch = prevFetch
  }
})

test('GA-FIX-20261212-26 & 27: ChatPanel 粘贴图片 flushSync 解锁、ChatRichInput 光标回滚与 config-editor 行动新控件', () => {
  const chatPanelSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/ChatPanel.tsx'), 'utf8')
  assert.equal(
    (chatPanelSrc.match(/flushSync\(\(\) => setUploading\(false\)\)\s*handleInsertToken\(/g) ?? []).length,
    1,
    'ChatPanel 粘贴临时图片上传分支须在 handleInsertToken 前通过 flushSync 同步解除 uploading 禁用态',
  )

  const richInputSrc = readFileSync(path.join(FRONTEND_ROOT, 'src/components/ChatRichInput.tsx'), 'utf8')
  assert.match(richInputSrc, /units \+= measureSubtreeLogicalUnits\(parent\.childNodes\[i\]\)/)
  assert.match(richInputSrc, /mapCaretOffsetAfterClamp\(parsed,\s*clamped,\s*caretOffset\)/)
  assert.match(richInputSrc, /placeCaretAtLogicalOffset\(editor,\s*caretOffsetBeforeInsert\)/)

  const enumsSrc = readFileSync(path.join(REPO_ROOT, 'tools/config-editor/src/types/enums.ts'), 'utf8')
  const actionsEditorSrc = readFileSync(
    path.join(REPO_ROOT, 'tools/config-editor/src/components/editors/ActionsEditor.tsx'),
    'utf8',
  )
  assert.match(enumsSrc, /export const ACTION_TECHNIQUES:\s*EnumOption\[\]/)
  assert.match(actionsEditorSrc, /v !== undefined && v >= 0 \? v : undefined/)
  assert.match(actionsEditorSrc, /需求境界 \/ 技艺等级 \(Level\)/)
  assert.match(actionsEditorSrc, /关联生活技艺 \(Technique\)/)
  assert.match(actionsEditorSrc, /排除禁用的地图节点 \(ExcludedNodeIds\)/)
})
