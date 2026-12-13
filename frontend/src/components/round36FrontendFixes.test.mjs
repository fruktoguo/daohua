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
  { addRanhunStacks, advanceCombatTo, interruptDeadUnits },
  { CombatEncounterState, CombatOutcome },
  { CombatRespawnPolicy, createCombatantStats },
  { hasOpenEscPopover, hasOpenModalLayer, isTopEscPopover, isTopModalLayer, popEscPopover, pushEscPopover },
  { resolveAssetName },
  { resolveQueueActionName, resolveQueueEntryWorldAnchor },
  { buildSimulatorEventRichLookup, formatSimulatorEventRichMessage },
  { getT, LOCALES, useI18nStore },
] = await Promise.all([
  import('../game/simulator/engine/combatEngine.ts'),
  import('../game/simulator/engine/combatModels.ts'),
  import('../game/simulator/engine/rules.ts'),
  import('./Modal.tsx'),
  import('../game/entityNames.ts'),
  import('../game/ids.ts'),
  import('../game/simulator/simulatorEventMarkup.ts'),
  import('../i18n/index.ts'),
])

function parseHexRgb(hex) {
  const clean = hex.replace('#', '').trim()
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function parseRgba(rgbaStr) {
  const m = rgbaStr.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([0-9.]+))?\s*\)/)
  assert.ok(m, `无法解析颜色 ${rgbaStr}`)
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

test('GA-FIX-20261211-19/21/22: 阵盘虚拟存活、PvE DoT 末位倒地原地复活与组队 WaitAll 防卡死、符箓击杀打断吟唱', () => {
  const ceSrc = readFileSync(
    path.resolve(FRONTEND_ROOT, 'src/game/simulator/engine/combatEngine.ts'),
    'utf8',
  )
  const partySrc = readFileSync(
    path.resolve(FRONTEND_ROOT, 'src/game/simulator/engine/partySessionEngine.ts'),
    'utf8',
  )
  const resSrc = readFileSync(
    path.resolve(FRONTEND_ROOT, 'src/game/simulator/engine/resourceBoundaries.ts'),
    'utf8',
  )
  assert.match(ceSrc, /if \(!isTargetAlive\(encounter, ally\) \|\| !isTargetAlive\(encounter, context\.target\)\) continue/)
  assert.match(ceSrc, /isTargetAlive\(encounter, defender\) &&\s*\r?\n\s*defender\.buffStacks\('formation\.zhenyue'\) > 0/)
  assert.match(partySrc, /interruptDeadUnits\(this\._battle\)/)
  assert.match(resSrc, /interruptDeadUnits\(liveBattle\)/)

  // 1) 单人 PvE 原地复活遭遇（playerRespawnSeconds=5, wipeEndsBattle=false）：DoT 在 1.0s 致死不得误判 EnemyWon
  const pStats = createCombatantStats(100, 50, 10, 0.2)
  const eStats = createCombatantStats(500, 50, 10, 0.2)
  const soloEnc = CombatEncounterState.create(
    'solo-dot-respawn',
    12345n,
    { stats: pStats, skills: [] },
    [{ stats: eStats, skills: [] }],
    5.0,
    false,
  )
  soloEnc.player.hitpoints = 1
  soloEnc.player.nextAttackAtSeconds = 50
  soloEnc.enemies[0].nextAttackAtSeconds = 50
  addRanhunStacks(soloEnc.enemies[0], soloEnc.player, 10, 0, soloEnc)

  const r1 = advanceCombatTo(soloEnc, 1.5)
  assert.equal(soloEnc.player.isAlive, false)
  assert.equal(soloEnc.outcome, CombatOutcome.Running, '单人 DoT 致死应进入倒地复活而非误判 EnemyWon')
  assert.equal(soloEnc.player.respawnAtSeconds, 6.0)
  assert.deepEqual(r1.playerDeathTimestamps, [1.0])

  const r2 = advanceCombatTo(soloEnc, 6.5)
  assert.equal(soloEnc.player.isAlive, true, '到达复活时刻应起身续战')
  assert.deepEqual(r2.playerRespawnTimestamps, [6.0])

  // 2) 组队 PvE WaitAll（对齐 C# CombatEventAdvanceSystem.Boundaries.cs:270-277, 385-393）：
  //    BuffTick 阵亡的可复活盟友留待复活相位与出手相位结束后的边界末尾倒地相位统一登记 RespawnAtSeconds，
  //    因此 1 号在 1.0s 被 DoT 击倒时，同拍 1.0s 复活相位不会提前放行 0 号起身（0 号顺延至 deadline=10.0s），
  //    而在倒地登记完成后的后续边界（如 2.0s < 6.0s）WaitAll 看到队友已有有限 respawnAtSeconds 即正常放行起身。
  const partyEnc = CombatEncounterState.createAllied(
    'party-waitall-dot',
    67890n,
    [
      { stats: pStats, skills: [] },
      { stats: pStats, skills: [] },
    ],
    0,
    [{ stats: eStats, skills: [] }],
    5.0,
    false,
  )
  partyEnc.playerAllies[0].hitpoints = 0
  partyEnc.playerAllies[0].respawnPolicy = CombatRespawnPolicy.WaitAll
  partyEnc.playerAllies[0].respawnAtSeconds = 1.0
  partyEnc.playerAllies[0].respawnDeadlineSeconds = 10.0
  partyEnc.playerAllies[1].hitpoints = 1
  partyEnc.playerAllies[1].nextAttackAtSeconds = 50
  partyEnc.enemies[0].nextAttackAtSeconds = 50
  partyEnc.notifyAliveCountsChanged()
  addRanhunStacks(partyEnc.enemies[0], partyEnc.playerAllies[1], 10, 0, partyEnc)

  const pr = advanceCombatTo(partyEnc, 1.5)
  assert.equal(partyEnc.playerAllies[1].respawnAtSeconds, 6.0)
  assert.equal(
    partyEnc.playerAllies[0].isAlive,
    false,
    '对齐 C# Boundaries.cs:270-277, 385-393：1.0s BuffTick 击倒延后至边界末尾登记倒地，同刻复活相位不提前放行 0 号起身',
  )
  assert.equal(partyEnc.playerAllies[0].respawnAtSeconds, 10.0)
  assert.deepEqual(pr.playerRespawnTimestamps ?? [], [])

  // 倒地相位完成登记后，处于复活读条中的队友具备有限 respawnAtSeconds，WaitAll 到点（2.0s）立即起身不卡 10s 超时
  partyEnc.playerAllies[0].respawnAtSeconds = 2.0
  const prAfterDowned = advanceCombatTo(partyEnc, 2.5)
  assert.equal(partyEnc.playerAllies[0].isAlive, true)
  assert.deepEqual(prAfterDowned.playerRespawnTimestamps, [2.0])

  // 3) interruptDeadUnits 清理多怪波次中被击杀敌怪残留的 pendingSkillIndex
  const multiEnc = CombatEncounterState.create(
    'talisman-interrupt-dead',
    111n,
    { stats: pStats, skills: [] },
    [
      {
        stats: eStats,
        skills: [
          {
            abilityId: 'ability.heavy-slash',
            level: 1,
            triggers: [],
            ability: { id: 'ability.heavy-slash', name: '重斩', castSeconds: 2, cooldownSeconds: 5 },
          },
        ],
      },
      { stats: eStats, skills: [] },
    ],
    5.0,
    false,
  )
  multiEnc.enemies[0].pendingSkillIndex = 0
  multiEnc.enemies[0].hitpoints = 0
  interruptDeadUnits(multiEnc)
  assert.equal(multiEnc.enemies[0].pendingSkillIndex, -1)
})

test('GA-FIX-20261211-26: CombatArena 纯静态冻结空哨兵、ArenaPhaseState 归零停表与子计时器 hidden 门控', () => {
  const arenaSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/CombatArena.tsx'), 'utf8')
  assert.equal(
    arenaSrc.includes('const frozenInitialState = useGameStore.getState()'),
    false,
    '不得在模块顶层调用 useGameStore.getState() 捕获实时快照',
  )
  assert.match(arenaSrc, /const FROZEN_COMBAT_RESOURCES = null/)
  assert.match(arenaSrc, /const FROZEN_COMBAT_ATTRIBUTES = null/)
  assert.match(arenaSrc, /const FROZEN_BUFFS = Object\.freeze\(\[\]\)/)
  assert.match(arenaSrc, /const FROZEN_QUEUE_ENTRIES = Object\.freeze\(\[\]\)/)
  assert.match(arenaSrc, /if \(rem <= 0 && id !== undefined\)\s*\{\s*window\.clearInterval\(id\)/)
  assert.match(arenaSrc, /<ArenaHiddenContext\.Provider value=\{hidden\}>/)
  assert.match(arenaSrc, /if \(!documentVisible \|\| hidden \|\| initialRemaining <= 0\) return undefined/)
  assert.match(arenaSrc, /if \(paused \|\| !documentVisible \|\| hidden \|\| baseRemaining <= 0\) return undefined/)
})

test('GA-FIX-20261211-27: 模态弹层栈顶 Enter 隔离、嵌套浮层栈顶 Escape 单层关闭与 Topbar/Tutorial 弹层检测', () => {
  assert.equal(hasOpenModalLayer(), false)
  assert.equal(isTopModalLayer(Symbol('probe')), false)
  assert.equal(hasOpenEscPopover(), false)

  // 验证嵌套 Esc 浮层栈严格只允许最内层栈顶响应并逐层出栈
  const outer = pushEscPopover()
  const inner = pushEscPopover()
  try {
    assert.equal(hasOpenEscPopover(), true)
    assert.equal(isTopEscPopover(outer), false)
    assert.equal(isTopEscPopover(inner), true)
    popEscPopover(inner)
    assert.equal(isTopEscPopover(outer), true)
  } finally {
    popEscPopover(inner)
    popEscPopover(outer)
  }
  assert.equal(hasOpenEscPopover(), false)

  const confirmSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/ConfirmDialog.tsx'), 'utf8')
  const popoverSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/FloatingPopover.tsx'), 'utf8')
  const topbarSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/TopbarActionsMenu.tsx'), 'utf8')
  const tutorialSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/tutorial/TutorialOverlay.tsx'), 'utf8')

  assert.match(confirmSrc, /event\.defaultPrevented/)
  assert.match(confirmSrc, /isImeComposingKeyEvent\(event\)|event\.isComposing/)
  assert.match(confirmSrc, /!isTopModalLayer\(layerTokenRef\.current\)/)
  assert.match(confirmSrc, /tag === 'INPUT'/)
  assert.match(popoverSrc, /!isTopEscPopover\(escToken\)/)
  assert.match(popoverSrc, /event\.stopImmediatePropagation\(\)/)
  assert.equal(topbarSrc.includes("querySelector('.modal-backdrop')"), false)
  assert.match(topbarSrc, /hasOpenModalLayer\(\)/)
  assert.match(tutorialSrc, /if \(event\.key !== 'Escape' \|\| hasOpenModalLayer\(\)\) return/)
})

test('GA-FIX-20261211-28 & 29: 斗地主八阶选场器层叠顺序 + 浅色主题坊市/对弈 Alpha 合成双底色对比度 >= 4.5:1', () => {
  const stylesCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles.css'), 'utf8')
  const themeCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles/theme.css'), 'utf8')

  const idxSelect = stylesCss.indexOf('.ddz-tier-select {')
  const idxOption = stylesCss.indexOf('.ddz-tier-option {')
  const idxTierQ2 = stylesCss.indexOf('.ddz-tier--q2 {')
  assert.ok(idxSelect > 0 && idxOption > 0 && idxTierQ2 > idxSelect && idxTierQ2 > idxOption, '.ddz-tier--q1..q8 须位于基础类之后')

  const lightBases = [parseHexRgb('#f9f5ea'), parseHexRgb('#e4dbc4')]
  const updatedTiers = new Set([2, 5, 6, 7, 8])

  // 校验对弈浅色 q1..q8：全 8 档在浮层底 #f9f5ea 叠加 glow 及次级底 #e4dbc4 上均 >= 4.5:1，且本轮加固的 5 档在 #e4dbc4 叠加 glow 上亦 >= 4.5:1
  for (let q = 1; q <= 8; q++) {
    const re = new RegExp(
      `:root\\[data-theme="light"\\] \\.ddz-tier--q${q}\\s*\\{\\s*--ddz-tier-accent:\\s*(#[0-9a-fA-F]{6});\\s*--ddz-tier-glow:\\s*(rgba\\([^)]+\\));`,
    )
    const m = stylesCss.match(re)
    assert.ok(m, `缺少浅色 .ddz-tier--q${q}`)
    const fg = parseHexRgb(m[1])
    const glow = parseRgba(m[2])
    const ratioLightGlow = contrastRatioRgb(fg, compositeOver(glow, lightBases[0]))
    const ratioSecondaryPlain = contrastRatioRgb(fg, lightBases[1])
    assert.ok(ratioLightGlow >= 4.5, `ddz-tier--q${q} (${m[1]}) 在 #f9f5ea 合成对比度 ${ratioLightGlow.toFixed(2)} < 4.5`)
    assert.ok(ratioSecondaryPlain >= 4.5, `ddz-tier--q${q} (${m[1]}) 在 #e4dbc4 对比度 ${ratioSecondaryPlain.toFixed(2)} < 4.5`)
    if (updatedTiers.has(q)) {
      const ratioSecondaryGlow = contrastRatioRgb(fg, compositeOver(glow, lightBases[1]))
      assert.ok(ratioSecondaryGlow >= 4.5, `ddz-tier--q${q} (${m[1]}) 在 #e4dbc4+glow 合成对比度 ${ratioSecondaryGlow.toFixed(2)} < 4.5`)
    }
  }

  // 校验坊市切换钮与悬浮行情副卡 4 类胶囊在双底色上 Alpha 合成对比度全部 >= 4.5:1
  const marketChecks = [
    { name: 'is-price', src: stylesCss, re: /:root\[data-theme="light"\] \.market-amount-toggle-option\.is-active\.is-price\s*\{[\s\S]*?color:\s*(#[0-9a-fA-F]{6});[\s\S]*?background:\s*(rgba\([^)]+\));/ },
    { name: 'is-bid', src: themeCss, re: /:root\[data-theme="light"\] \.market-amount-toggle-option\.is-active\.is-bid\s*\{[\s\S]*?color:\s*(#[0-9a-fA-F]{6});[\s\S]*?background:\s*(rgba\([^)]+\));/ },
    { name: 'badge--ask', src: themeCss, re: /:root\[data-theme="light"\] \.daohua-market-aside-badge--ask\s*\{[\s\S]*?color:\s*(#[0-9a-fA-F]{6});[\s\S]*?background:\s*(rgba\([^)]+\));/ },
    { name: 'badge--bid', src: themeCss, re: /:root\[data-theme="light"\] \.daohua-market-aside-badge--bid\s*\{[\s\S]*?color:\s*(#[0-9a-fA-F]{6});[\s\S]*?background:\s*(rgba\([^)]+\));/ },
    { name: 'badge--recycle', src: themeCss, re: /:root\[data-theme="light"\] \.daohua-market-aside-badge--recycle\s*\{[\s\S]*?color:\s*(#[0-9a-fA-F]{6});[\s\S]*?background:\s*(rgba\([^)]+\));/ },
    { name: 'badge--volume', src: themeCss, re: /:root\[data-theme="light"\] \.daohua-market-aside-badge--volume\s*\{[\s\S]*?color:\s*(#[0-9a-fA-F]{6});[\s\S]*?background:\s*(rgba\([^)]+\));/ },
  ]
  for (const item of marketChecks) {
    const m = item.src.match(item.re)
    assert.ok(m, `缺少浅色坊市样式 ${item.name}`)
    const fg = parseHexRgb(m[1])
    const bgOverlay = parseRgba(m[2])
    for (const base of lightBases) {
      const bg = compositeOver(bgOverlay, base)
      const ratio = contrastRatioRgb(fg, bg)
      assert.ok(ratio >= 4.5, `${item.name} (${m[1]}) 在底色 ${base} 上合成对比度 ${ratio.toFixed(2)} < 4.5`)
    }
  }
})

test('GA-FIX-20261211-30 & 31: 队列 targetItemId 双语防裸 ID、排队条目按 anchorNodeId 解析地点名与历史战报标题冻结', async () => {
  const appSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/App.tsx'), 'utf8')
  const recordsSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/RecordsPanel.tsx'), 'utf8')
  assert.match(appSrc, /const targetName = resolveAssetName\(\s*getT\(\),\s*entry\.targetItemId,/)
  assert.match(recordsSrc, /resolveQueueActionName\(\{\s*actionId:\s*report\.actionId,\s*actionName:\s*report\.actionName\s*\},\s*actions,\s*undefined,\s*maps\)/)

  const maps = [
    {
      mapId: 'map.qingyun-mountains',
      name: '青云仙山',
      nodes: [
        { nodeId: 'node.yunxi-village', name: '云溪村' },
        { nodeId: 'node.herb-valley', name: '百草谷' },
      ],
    },
  ]
  const actions = [
    {
      id: 'gather.test-regional',
      name: '青云仙山 · 采药',
      type: 'exploration',
      durationSeconds: 5,
    },
  ]
  const currentWorld = {
    mapId: 'map.qingyun-mountains',
    nodeId: 'node.yunxi-village',
    locationName: '云溪村',
  }
  const queuedAtHerbValley = {
    actionId: 'gather.test-regional',
    actionName: '青云仙山 · 采药',
    executionKind: 'timed',
    anchorNodeId: 'node.herb-valley',
  }
  assert.deepEqual(resolveQueueEntryWorldAnchor(queuedAtHerbValley, currentWorld, maps), {
    mapId: 'map.qingyun-mountains',
    nodeId: 'node.herb-valley',
    locationName: '百草谷',
  })
  assert.equal(resolveQueueActionName(queuedAtHerbValley, actions, currentWorld, maps), '百草谷 · 采药')
  // 历史战报不传 world：标题保持行动原名，不随角色驻留云溪村而改写
  assert.equal(
    resolveQueueActionName({ actionId: 'gather.test-regional', actionName: '青云仙山 · 采药' }, actions, undefined, maps),
    '青云仙山 · 采药',
  )

  // 目录尚未水合时 resolveAssetName 仍能返回内置中文/英文真名，绝不裸露 equipment.* ID
  assert.equal(resolveAssetName(getT(), 'equipment.qingfeng-sword', undefined, undefined), '青锋剑')
  const prevLocale = useI18nStore.getState().locale
  const prevFetch = globalThis.fetch
  try {
    if (!LOCALES.includes('en-US')) LOCALES.push('en-US')
    const csvRaw = readFileSync(path.resolve(FRONTEND_ROOT, 'public/locales/en-US.csv'), 'utf8')
    globalThis.fetch = async () => new Response(csvRaw, { status: 200 })
    await useI18nStore.getState().setLocale('en-US')
    const enSword = resolveAssetName(getT(), 'equipment.qingfeng-sword', '青锋剑', undefined)
    assert.notEqual(enSword, 'equipment.qingfeng-sword')
    assert.notEqual(enSword, '青锋剑')
  } finally {
    globalThis.fetch = prevFetch
    await useI18nStore.getState().setLocale(prevLocale)
  }
})

test('GA-FIX-20261211-32: simulatorEventMarkup 移除 actionsByName 误注 dungeon 并补齐 ASCII 英文短词边界守卫', () => {
  const lookup = buildSimulatorEventRichLookup({
    dungeons: [{ dungeonId: 'dungeon.qingyun-secret-gorge', name: 'Memory: Qingyun Gorge' }],
    buffs: [{ buffId: 'buff.ranhun', name: 'Burn' }],
    actions: [
      { actionId: 'cultivation.rest', name: 'Rest' },
      { actionId: 'gather.mine', name: 'Mine' },
    ],
  })
  assert.equal(lookup.actionsByName.has('追忆·青云古涧'), false)
  assert.equal(lookup.actionsByName.has('Memory: Qingyun Gorge'), false)
  assert.equal(lookup.dungeonsByName.get('追忆·青云古涧'), 'dungeon.qingyun-secret-gorge')

  const formatted = formatSimulatorEventRichMessage(
    {
      atUnixSeconds: 12,
      code: 'generic.info',
      message: 'Burning Restored Mineral while Burn, Rest and Mine triggered.',
    },
    lookup,
  )
  assert.match(formatted, /^Burning Restored Mineral while /)
  assert.match(formatted, /\{\{buff:buff\.ranhun\|Burn\}\}/)
  assert.match(formatted, /\{\{action:cultivation\.rest\|Rest\}\}/)
  assert.match(formatted, /\{\{action:gather\.mine\|Mine\}\}/)
})

test('GA-FIX-20261211-33: tools/config-editor 双极/多状态禁配旧单数 buff、强化 0 秒时长与停普攻比较器同向降级', () => {
  const abilitiesEd = readFileSync(
    path.resolve(REPO_ROOT, 'tools/config-editor/src/components/editors/AbilitiesEditor.tsx'),
    'utf8',
  )
  const actionsEd = readFileSync(
    path.resolve(REPO_ROOT, 'tools/config-editor/src/components/editors/ActionsEditor.tsx'),
    'utf8',
  )
  const triggerEd = readFileSync(
    path.resolve(REPO_ROOT, 'tools/config-editor/src/components/common/CombatTriggerEditor.tsx'),
    'utf8',
  )

  assert.match(abilitiesEd, /currentAbility\.attackConversion/)
  assert.match(abilitiesEd, /currentAbility\.channelingAttackedBuffs/)
  assert.match(abilitiesEd, /blocksSingleBuff/)
  assert.match(
    actionsEd,
    /currentAction\.type === 'enhancement' \|\| currentAction\.durationSeconds === 0 \? 0 : 5/,
  )
  assert.match(
    actionsEd,
    /min=\{currentAction\.type === 'enhancement' \|\| currentAction\.durationSeconds === 0 \? 0 : 0\.1\}/,
  )
  assert.match(triggerEd, /if \((?:trig\.)?comparator === 'is-inactive-hold-basic'\)/)
  assert.match(
    triggerEd,
    /condition === 'casting-ability' && canHold(?:\((?:trig\.)?dependency\))?\s*\?\s*'is-inactive-hold-basic'\s*:\s*'is-inactive'/,
  )
})
