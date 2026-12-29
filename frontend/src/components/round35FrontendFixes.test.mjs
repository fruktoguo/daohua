import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_ROOT = path.resolve(__dirname, '..', '..')

const [
  { useGameStore },
  { captureWaveAbilities },
  { resolveSoloWaveSkills },
  { CombatantState },
  { createCombatantStats },
  { applyLoadoutPresetToSimulatorProfile, resolvePresetCandidateEquipment },
  { calculateTraitCapacity, TRAIT_DEFINITIONS },
  { buildSimulatorEventRichLookup, formatSimulatorEventRichMessage },
  { parseLogTemplate },
  { resolveEnhancedAssetDisplayLabel, resolveLocalizedEntityName },
  { getT, LOCALES, useI18nStore },
] = await Promise.all([
  import('../game/gameStore.ts'),
  import('../game/simulator/engine/simulationState.ts'),
  import('../game/simulator/engine/combatActionRules.ts'),
  import('../game/simulator/engine/combatModels.ts'),
  import('../game/simulator/engine/rules.ts'),
  import('../game/loadoutPresets.ts'),
  import('../game/combatConstants.ts'),
  import('../game/simulator/simulatorEventMarkup.ts'),
  import('../logging/gameLogService.ts'),
  import('../game/entityNames.ts'),
  import('../i18n/index.ts'),
])

function relativeLuminance(hex) {
  const clean = hex.replace('#', '')
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const hi = Math.max(l1, l2)
  const lo = Math.min(l1, l2)
  return (hi + 0.05) / (lo + 0.05)
}

test('GA-FIX-20261211-09: SnapshotDelta 同 StateVersion 按需 UnitInspect 分段/名称增量允许合入 Store', () => {
  const clientSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/network/gameClient.ts'), 'utf8')
  assert.match(
    clientSrc,
    /this\.acceptSnapshotPatch\(\s*patch,\s*Boolean\(dto\.changedAssets\?\.length\s*\|\|\s*dto\.changedSections\?\.length\s*\|\|\s*dto\.displayName\s*\|\|\s*dto\.avatarId\s*\|\|\s*dto\.fabao\s*\|\|\s*patch\.serverTimeUnixSeconds\s*>\s*current\.serverTimeUnixSeconds\),?\s*\)/,
  )

  const prevHasSnapshot = useGameStore.getState().hasReceivedSnapshot
  const prevVersion = useGameStore.getState().version
  const prevPlayerId = useGameStore.getState().playerId
  const prevName = useGameStore.getState().name
  try {
    useGameStore.setState({
      hasReceivedSnapshot: true,
      playerId: 'p-inspect-test',
      version: 42,
      name: '旧道号',
    })
    useGameStore.getState().applyPatch(
      { playerId: 'p-inspect-test', version: 42, serverTimeUnixSeconds: 1000, name: '新道号' },
      { allowSameVersion: false },
    )
    assert.equal(useGameStore.getState().name, '旧道号')

    useGameStore.getState().applyPatch(
      { playerId: 'p-inspect-test', version: 42, serverTimeUnixSeconds: 1000, name: '内视新道号' },
      { allowSameVersion: true },
    )
    assert.equal(useGameStore.getState().name, '内视新道号')
  } finally {
    useGameStore.setState({
      hasReceivedSnapshot: prevHasSnapshot,
      playerId: prevPlayerId,
      version: prevVersion,
      name: prevName,
    })
  }
})

test('GA-FIX-20261211-05 & 10: 组队波间 buildSessionEvalCaster 重算派生层数 + 单人入波 playerWaveAbilities 定格快照', () => {
  const partySrc = readFileSync(
    path.resolve(FRONTEND_ROOT, 'src/game/simulator/engine/partySessionEngine.ts'),
    'utf8',
  )
  assert.match(partySrc, /caster\.syncDerivedStacks\(\)\s*\r?\n\s*return caster/)

  // 验证 CombatantState 在注入 missingHitpointsPerStack 携带 Buff 后调用 syncDerivedStacks 会按当前残血重算层数
  const caster = new CombatantState('member:0', createCombatantStats(100, 50, 10, 1.0))
  caster.hitpoints = 40
  caster.setBuff({
    buffId: 'buff.fenxue',
    expiresAtSeconds: 15,
    stacks: 1,
    name: '焚血',
    resetOnWave: false,
    missingHitpointsPerStack: 20,
    sourceUnitId: null,
  })
  caster.syncDerivedStacks()
  assert.equal(caster.buffs.find((b) => b.buffId === 'buff.fenxue')?.stacks, 3)

  const activeAbilityIds = ['ability.heavy-slash', 'ability.palm-lightning']
  const mockCatalog = {
    abilities: new Map([
      [
        'ability.heavy-slash',
        {
          id: 'ability.heavy-slash',
          name: '重斩',
          discipline: 'martial',
          cooldownSeconds: 5,
          castSeconds: 1,
        },
      ],
      [
        'ability.palm-lightning',
        {
          id: 'ability.palm-lightning',
          name: '掌心雷',
          discipline: 'spell',
          cooldownSeconds: 4,
          castSeconds: 1,
        },
      ],
    ]),
  }

  const customTrigger = [{ dependency: 'self', condition: 'hp-ratio', comparator: '<=', threshold: 0.8 }]
  const mockPlayer = {
    state: {
      abilitySlots: [
        { abilityId: null, level: 1 },
        { abilityId: activeAbilityIds[0], level: 3 },
      ],
      abilityTriggers: {
        [activeAbilityIds[0]]: customTrigger,
      },
      consumableTriggers: {
        'item.leiji-talisman': customTrigger,
      },
    },
  }
  const frozen = captureWaveAbilities({
    abilitySlots: [
      { abilityId: null, level: 1 },
      { abilityId: activeAbilityIds[0], level: 3 },
      { abilityId: 'item.leiji-talisman', level: 1 },
    ],
    abilityTriggers: mockPlayer.state.abilityTriggers,
    consumableTriggers: mockPlayer.state.consumableTriggers,
  })
  assert.equal(frozen.length, 2)
  assert.equal(frozen[0].slot.abilityId, activeAbilityIds[0])
  assert.equal(frozen[0].slot.level, 3)
  assert.equal(frozen[1].slot.abilityId, 'item.leiji-talisman')
  assert.deepEqual(frozen[1].triggers, customTrigger)

  // 波中玩家改动外部装配后，resolveSoloWaveSkills 仍绑定定格快照
  mockPlayer.state.abilitySlots = [
    { abilityId: null, level: 1 },
    { abilityId: activeAbilityIds[1], level: 9 },
  ]
  mockPlayer.state.abilityTriggers = {}

  const restoredSkills = resolveSoloWaveSkills(mockPlayer, mockCatalog, frozen, [])
  assert.equal(restoredSkills.length, 1)
  assert.equal(restoredSkills[0].abilityId, activeAbilityIds[0])
  assert.equal(restoredSkills[0].level, 3)
  assert.deepEqual(restoredSkills[0].triggers, customTrigger)
})

test('GA-FIX-20261211-11: CurrentActionCard 标量订阅、CombatLoadoutPanel 库存门控与地图/秘境 ActionLoadoutSelect 隐藏门控', () => {
  const appSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/App.tsx'), 'utf8')
  const mapSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/WorldMapPanel.tsx'), 'utf8')
  const dungeonSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/DungeonModal.tsx'), 'utf8')

  assert.match(appSrc, /const worldNodeId = useGameStore\(state => state\.world\.nodeId\)/)
  assert.match(appSrc, /const worldLocationName = useGameStore\(state => state\.world\.locationName\)/)
  assert.match(appSrc, /const inventory = useGameStoreWhenVisible\(\s*hidden \|\| !pickerOpen,/)
  assert.match(appSrc, /equippedTalismanStockKey = useGameStoreWhenVisible\(/)
  assert.match(mapSrc, /useActionLoadout\('travel',\s*hidden\)/)
  assert.match(mapSrc, /<ActionLoadoutSelect hidden=\{hidden\} id=\{loadout\.id\}/)
  assert.match(dungeonSrc, /useActionLoadout\('dungeon',\s*!open\)/)
  assert.match(dungeonSrc, /<ActionLoadoutSelect hidden=\{!open\} id=\{loadout\.id\}/)
})

test('GA-FIX-20261211-12: 预设候选穿戴装备解析对齐服务端（门槛/强化锁/武器组冲突回退）与模拟器特质容量约束', () => {
  const equipmentCatalog = [
    { equipmentId: 'equipment.sword-low', name: '青锋剑', slot: 'weapon', tier: 1, level: 1 },
    { equipmentId: 'equipment.sword-high', name: '太白神剑', slot: 'weapon', tier: 5, level: 50 },
    { equipmentId: 'equipment.shield-low', name: '玄铁盾', slot: 'off-hand', tier: 1, level: 1 },
    { equipmentId: 'equipment.halberd-low', name: '破军戟', slot: 'two-hand', tier: 2, level: 1 },
    { equipmentId: 'equipment.robe-low', name: '青云袍', slot: 'armor', tier: 1, level: 1 },
    {
      equipmentId: 'equipment.tool-ding',
      name: '赤铜丹鼎',
      slot: 'tool-alchemy',
      tier: 2,
      level: 10,
      techniqueBonus: { technique: 'alchemy', speedRatio: 0.2 },
    },
  ]

  // 1) 未达门槛的新主手回退当前主手；未在预设中出现的护甲视作卸下；技艺等级达标的丹鼎允许穿戴
  const resolved1 = resolvePresetCandidateEquipment({
    preset: {
      equipment: [
        { slot: 'weapon', itemId: 'equipment.sword-high', enhancementLevel: 0 },
        { slot: 'tool-alchemy', itemId: 'equipment.tool-ding', enhancementLevel: 0 },
      ],
      traitIds: [],
      abilitySlots: [],
      autoUseSlots: [],
    },
    currentEquipment: [
      { itemId: 'equipment.sword-low', enhancementLevel: 2 },
      { itemId: 'equipment.robe-low', enhancementLevel: 3 },
    ],
    equipmentCatalog,
    inventory: [
      { itemId: 'equipment.sword-high', amount: 1 },
      { itemId: 'equipment.sword-low', variant: '+2', amount: 1 },
      { itemId: 'equipment.robe-low', variant: '+3', amount: 1 },
      { itemId: 'equipment.tool-ding', amount: 1 },
    ],
    queueEntries: [],
    realmLevel: 5,
    techniqueExperiences: { alchemy: 1_000_000 },
  })
  assert.deepEqual(resolved1, [
    { itemId: 'equipment.sword-low', enhancementLevel: 2 },
    { itemId: 'equipment.tool-ding', enhancementLevel: 0 },
  ])

  // 2) 当前穿戴双手戟，预设主手因被强化锁占用回退到双手戟 + 预设副手盾合法 -> 触发双手与主副手冲突，整组武器回退双手戟
  const resolved2 = resolvePresetCandidateEquipment({
    preset: {
      equipment: [
        { slot: 'weapon', itemId: 'equipment.sword-low', enhancementLevel: 0 },
        { slot: 'off-hand', itemId: 'equipment.shield-low', enhancementLevel: 0 },
      ],
      traitIds: [],
      abilitySlots: [],
      autoUseSlots: [],
    },
    currentEquipment: [{ itemId: 'equipment.halberd-low', enhancementLevel: 1 }],
    equipmentCatalog,
    inventory: [
      { itemId: 'equipment.sword-low', amount: 1 },
      { itemId: 'equipment.shield-low', amount: 1 },
      { itemId: 'equipment.halberd-low', variant: '+1', amount: 1 },
    ],
    queueEntries: [
      {
        entryId: 'q1',
        actionId: 'enhance.equipment',
        targetItemId: 'equipment.sword-low',
        enhancementCurrentLevel: 0,
      },
    ],
    realmLevel: 10,
  })
  assert.deepEqual(resolved2, [{ itemId: 'equipment.halberd-low', enhancementLevel: 1 }])

  // 3) 模拟器应用预设：绝不凭空伪造未觉醒特质，且遵守特质容量回退/补位
  const allTraitEntries = Object.values(TRAIT_DEFINITIONS).filter((tr) => tr.cost > 0)
  assert.ok(allTraitEntries.length >= 4)
  const awakenedA = allTraitEntries[0]
  const unawakenedB = allTraitEntries[1]
  const capLv1 = calculateTraitCapacity(1)

  const baseProfile = {
    playerId: 'sim-1',
    displayName: '测试修士',
    realmLevel: 1,
    traitIds: [awakenedA.id],
    unlockedTraits: [{ id: awakenedA.id, level: 3, exp: 0 }],
    equipment: [{ itemId: 'equipment.sword-low', enhancementLevel: 1 }],
    abilitySlots: [{ abilityId: null, level: 1 }],
    abilityExperiences: {},
    techniqueExperiences: {},
    abilityTriggers: {},
    consumableTriggers: {},
    combatAutoUseSlots: [],
  }
  const applied = applyLoadoutPresetToSimulatorProfile(
    baseProfile,
    {
      id: 'preset-1',
      name: '测试方案',
      config: {
        equipment: [{ slot: 'weapon', itemId: 'equipment.sword-high', enhancementLevel: 0 }],
        traitIds: [unawakenedB.id],
        abilitySlots: [],
        autoUseSlots: [],
      },
    },
    { items: [], equipment: equipmentCatalog, abilities: [] },
  )
  assert.equal(
    applied.unlockedTraits.some((t) => t.id === unawakenedB.id),
    false,
    '不得向 unlockedTraits 凭空塞入未觉醒特质',
  )
  if (awakenedA.cost <= capLv1) {
    assert.deepEqual(applied.traitIds, [awakenedA.id], '预设特质被跳过时应在容量内回补当前已觉醒特质')
  }
  assert.deepEqual(applied.equipment, [{ itemId: 'equipment.sword-low', enhancementLevel: 1 }])
})

test('GA-FIX-20261211-13: 论坛切帖竞态守卫、灵市挂单弹窗重置、地图隐藏手势清理与浮层 ResizeObserver rAF 合并', () => {
  const guideSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/GuidePage.tsx'), 'utf8')
  const marketSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/MarketPage.tsx'), 'utf8')
  const mapSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/WorldMapPanel.tsx'), 'utf8')
  const popSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/FloatingPopover.tsx'), 'utf8')

  assert.match(guideSrc, /selectedPostIdRef\.current === targetPostId/)
  assert.match(guideSrc, /setUnlockConfirmOpen\(false\)/)
  assert.match(marketSrc, /useEffect\(\(\) => \{\s*setOrderModal\(null\)\s*\}, \[selectedItemId, detailLevel, playerId\]\)/)
  assert.match(mapSrc, /activePointersRef\.current\.clear\(\)/)
  assert.match(popSrc, /new ResizeObserver\(\(\) => \{\s*if \(repositionRafRef\.current === null\)/)
  assert.match(popSrc, /syncWrappedBonusLabels\(floatingRef\.current\)/)
})

test('GA-FIX-20261211-14 & 15: 浮层缩放视口算式与浅色主题/模拟器 11 档秘境难度标签对比度 >= 4.5:1', () => {
  const popoverCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles/floating-popover.css'), 'utf8')
  const themeCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles/theme.css'), 'utf8')
  const simCss = readFileSync(path.resolve(FRONTEND_ROOT, 'src/styles/wasm-simulator.css'), 'utf8')

  assert.equal(popoverCss.includes('calc(100vw - 24px)'), false, '桌面端浮层宽度均应除以 --floating-scale')
  assert.match(popoverCss, /\.daohua-floating-layer--composite \.daohua-floating-card\s*\{\s*width:\s*100%;/)
  assert.match(themeCss, /:root\[data-theme="light"\] \.daohua-effect-aside-val\.is-negative\s*\{\s*color:\s*#a12b20;/)
  assert.ok(contrastRatio('#a12b20', '#f9f5ec') >= 4.5)

  assert.match(simCss, /\.sim-modal\.modal-shell\s*\{[\s\S]*?--cs-phys:/)
  assert.match(simCss, /:root\[data-theme="light"\] \.sim-modal\s*\{[\s\S]*?--cs-spell:\s*#1d5fa7;/)

  const lightBg = '#f9f5ec'
  const tones = [
    'normal',
    'hard',
    'hell',
    'mundane',
    'yellow',
    'mystic',
    'earth',
    'heaven',
    'immortal',
    'divine',
    'chaos',
  ]
  for (const tone of tones) {
    const re = new RegExp(
      `:root\\[data-theme="light"\\] \\.sim-dungeon-diff-tag\\.is-tone-${tone}\\s*\\{\\s*color:\\s*(#[0-9a-fA-F]{6})`,
    )
    const match = simCss.match(re)
    assert.ok(match, `缺少浅色主题 .sim-dungeon-diff-tag.is-tone-${tone} 配色`)
    const ratio = contrastRatio(match[1], lightBg)
    assert.ok(ratio >= 4.5, `is-tone-${tone} (${match[1]}) 对浅色背景对比度 ${ratio.toFixed(2)} < 4.5`)
  }
})

test('GA-FIX-20261211-16 & 17: en-US 模拟器中文战报双索引 + dungeon 引用 + 装备强化 +N 后缀吸收与英文胶囊渲染', async () => {
  const lookup = buildSimulatorEventRichLookup({
    items: [{ itemId: 'item.ningxue-grass', name: 'Spirit Condensation Grass' }],
    equipment: [{ equipmentId: 'equipment.qingfeng-sword', name: 'Green Edge Sword' }],
    encounters: [
      {
        encounterId: 'encounter.qi-beast',
        name: 'Valley Forest',
        enemy: { enemyId: 'enemy.leiyan-qilin', name: 'Thunderflame Qilin' },
      },
    ],
    maps: [
      {
        mapId: 'map.cangwu-ruins',
        name: 'Cangwu Ruins',
        nodes: [
          {
            nodeId: 'node.tianshu-terrace',
            name: 'Tianshu Terrace',
            bossEnemies: [{ enemyId: 'enemy.zhenxu-guardian', name: 'Zhenxu Guardian' }],
          },
        ],
      },
    ],
    dungeons: [{ dungeonId: 'dungeon.qingyun-secret-gorge', name: 'Memory: Qingyun Gorge' }],
  })

  const formattedCombat = formatSimulatorEventRichMessage(
    {
      atUnixSeconds: 10,
      code: 'combat.started',
      message: '遭遇妖兽：雷炎麒麟、镇墟玄傀。',
      actionId: 'combat.hunt',
    },
    lookup,
  )
  assert.match(formattedCombat, /\{\{enemy:enemy\.leiyan-qilin\|雷炎麒麟\}\}/)
  assert.match(formattedCombat, /\{\{enemy:enemy\.zhenxu-guardian\|镇墟玄傀\}\}/)

  const formattedDungeon = formatSimulatorEventRichMessage(
    {
      atUnixSeconds: 20,
      code: 'dungeon.failed',
      message: '追忆副本挑战失败：追忆·青云古涧（普通，第 3/10 波）。',
      actionId: 'dungeon.qingyun-secret-gorge',
    },
    lookup,
  )
  assert.match(formattedDungeon, /\{\{dungeon:dungeon\.qingyun-secret-gorge\|追忆·青云古涧\}\}/)

  // parseLogTemplate 装备 +N 边界校验
  const segTrailing = parseLogTemplate('强化成功：{{item:equipment.qingfeng-sword|青锋剑}} +5，灵光大盛')
  assert.equal(segTrailing.length, 3)
  assert.equal(segTrailing[1].type, 'reference')
  assert.equal(segTrailing[1].enhancementLevel, 5)
  assert.equal(segTrailing[2].type === 'text' ? segTrailing[2].value : '', '，灵光大盛')

  const segInline = parseLogTemplate('穿戴 {{item:equipment.qingfeng-sword|青锋剑 +12}}')
  assert.equal(segInline[1].type, 'reference')
  assert.equal(segInline[1].enhancementLevel, 12)
  assert.equal(segInline[1].label, '青锋剑')

  const segVerbSeparated = parseLogTemplate('将 {{item:equipment.qingfeng-sword|青锋剑}} 提升至 +5')
  assert.equal(segVerbSeparated[1].type, 'reference')
  assert.equal(segVerbSeparated[1].enhancementLevel, undefined)
  assert.equal(segVerbSeparated[2].type === 'text' ? segVerbSeparated[2].value : '', ' 提升至 +5')

  const segPercent = parseLogTemplate('{{item:equipment.qingfeng-sword|青锋剑}} +5%')
  assert.equal(segPercent[0].type, 'reference')
  assert.equal(segPercent[0].enhancementLevel, undefined)

  const segNonEquip = parseLogTemplate('{{item:item.ningxue-grass|凝气草}} +5')
  assert.equal(segNonEquip[0].type, 'reference')
  assert.equal(segNonEquip[0].enhancementLevel, undefined)

  const segDungeon = parseLogTemplate('通关 {{dungeon:dungeon.qingyun-secret-gorge|追忆·青云古涧}}')
  assert.equal(segDungeon[1].type, 'reference')
  assert.equal(segDungeon[1].kind, 'dungeon')

  const entityRefSrc = readFileSync(path.resolve(FRONTEND_ROOT, 'src/components/EntityReference.tsx'), 'utf8')
  assert.match(entityRefSrc, /enhancementLevel=\{segment\.enhancementLevel\}/)
  assert.match(entityRefSrc, /case 'dungeon':\s*\r?\n\s*return <DungeonReference/)

  // en-US 下解析装备与秘境胶囊文本：装备应翻译为英文名并保留 +5，秘境应翻译为英文秘境名
  const prevLocale = useI18nStore.getState().locale
  const prevFetch = globalThis.fetch
  try {
    const enLocale = 'en-US'
    if (!LOCALES.includes(enLocale)) LOCALES.push(enLocale)
    const enCsvPath = path.resolve(FRONTEND_ROOT, 'public/locales/en-US.csv')
    const csvRaw = readFileSync(enCsvPath, 'utf8')
    globalThis.fetch = async () => new Response(csvRaw, { status: 200 })
    await useI18nStore.getState().setLocale(enLocale)
    assert.equal(useI18nStore.getState().loadedLocale, enLocale)
    const t = getT()

    const itemLabel = resolveEnhancedAssetDisplayLabel(
      t,
      segTrailing[1].id,
      segTrailing[1].enhancementLevel,
      segTrailing[1].label,
    )
    assert.match(itemLabel, /\+5$/)
    assert.doesNotMatch(itemLabel, /青锋剑/)
    assert.doesNotMatch(itemLabel, /\+5\s*\+5/)

    const inlineItemLabel = resolveEnhancedAssetDisplayLabel(
      t,
      segInline[1].id,
      segInline[1].enhancementLevel,
      segInline[1].label,
    )
    assert.match(inlineItemLabel, /\+12$/)
    assert.doesNotMatch(inlineItemLabel, /青锋剑/)

    const dungeonLabel = resolveLocalizedEntityName(
      t,
      'dungeon',
      segDungeon[1].id,
      segDungeon[1].label,
    )
    assert.notEqual(dungeonLabel, '追忆·青云古涧')
    assert.ok(dungeonLabel.length > 0)
  } finally {
    globalThis.fetch = prevFetch
    await useI18nStore.getState().setLocale(prevLocale)
  }
})
