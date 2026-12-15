import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const [
  { resolveQueueActionName, resolveWorldLocationName, localizeActionDisplayText, projectWorldAnchorToNode },
  { resolveLocalizedEntityName },
  { localizeTriggerBuffs, localizeWorldState },
  { resolveTriggerBuffName },
  { getT, LOCALES, useI18nStore },
  { resolveCommandResultNotice },
] = await Promise.all([
  import('./ids.ts'),
  import('./entityNames.ts'),
  import('./catalogLocalization.ts'),
  import('./format.ts'),
  import('../i18n/index.ts'),
  import('../network/gameClient.ts'),
])

test('运行态中文快照在英文态复用现有实体译名，语言切换后仍保留权威原值', async () => {
  const csv = fs.readFileSync(path.join(root, 'frontend/public/locales/en-US.csv'), 'utf8')
  const testCsv = `${csv.trimEnd()}\ngame.trait.trait.xunhuo.name,循火,Flame Tracking\ngame.trait.trait.liushuixian.name,流水线,Assembly Line\n`
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(testCsv)
  // Node 取证没有 Vite 的构建期 CSV 注册表；显式注册仓库现有英文实包。
  LOCALES.push('en-US')
  const entry = Object.freeze({ actionId: 'explore.gather-ningxue-grass', actionName: '采摘 凝气草' })
  const world = Object.freeze({ mapId: 'map.qingyun-mountains', nodeId: 'node.yunxi-village', locationName: '云溪村' })
  try {
    assert.equal(resolveQueueActionName(entry), '采摘 凝气草')
    assert.equal(resolveWorldLocationName(world), '云溪村')
    await useI18nStore.getState().setLocale('en-US')
    assert.equal(resolveQueueActionName(entry), 'Gather: Qi-Condensing Grass')
    assert.equal(resolveWorldLocationName(world), 'Yunxi Village')
    assert.equal(resolveLocalizedEntityName(getT(), 'enemy', 'enemy.wood-spirit', '木灵'), 'Wood Spirit')
    assert.equal(resolveLocalizedEntityName(getT(), 'enemy', 'player.test', '木灵'), '木灵')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'formation.juling', '聚灵'), 'Spirit-Gathering')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.ranhun', '燃烧'), 'Burning')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.xuyi', '蓄意'), 'Haymaker')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.shengjizhanfang', '生机绽放'), 'Vital Bloom')
    assert.equal(resolveLocalizedEntityName(getT(), 'buff', 'buff.cantian-jueyi', '参天决意'), 'Sky-Reaching Resolve')
    assert.notEqual(resolveLocalizedEntityName(getT(), 'buff', 'ability-buff:item.zhixue-powder'), 'Unknown Status')
    assert.equal(resolveTriggerBuffName('buff.unregistered-test'), 'Unknown Status')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'break', '破招'), 'Break')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'parry', '化解'), 'Parry')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'crit', '暴击'), 'Crit')
    assert.equal(resolveLocalizedEntityName(getT(), 'mechanic', 'dodge', '闪避'), 'Dodge')
    assert.equal(
      resolveLocalizedEntityName(getT(), 'building', 'building.peak-cottage', '绝顶道庐'),
      'Summit Dao Cottage',
    )
    const localizedBuffs = localizeTriggerBuffs([{ buffId: 'buff.ranhun', name: '燃烧' }], getT())
    assert.equal(localizedBuffs[0].name, 'Burning')
    const rawWorldState = Object.freeze({
      mapId: 'map.qingyun-mountains',
      nodeId: 'node.yunxi-village',
      edgeId: null,
      edgeProgress: 0,
      x: 0,
      y: 0,
      locationName: '云溪村',
      cultivationMultiplier: 1,
      availableActionIds: [],
      encounterIds: [],
      npcs: [{ entityId: 'npc.village-chief', name: '云溪老村长', description: '村长', effect: '指引' }],
      buildings: [
        {
          entityId: 'building.peak-cottage',
          name: '绝顶道庐',
          description: '依悬崖古松而建的简朴茅庐，俯瞰茫茫云海与人间烟火。',
          effect: '吐纳修炼效果提升 25%',
        },
      ],
      monsters: [{ monsterId: 'enemy.wood-spirit', name: '木灵', level: 1, tier: 1, rank: 'normal', budgetCost: 1, maxHitpoints: 100, physicalAttack: 10, armor: 0, drops: [] }],
      teleportAnchorSlots: 1,
      teleportAnchors: [
        Object.freeze({
          slotIndex: 0,
          nodeId: 'node.yunxi-village',
          nodeName: '云溪村',
          mapId: 'map.qingyun-mountains',
          inscribedAtUnixSeconds: 1_796_638_769,
        }),
      ],
    })
    const enWorld = localizeWorldState(rawWorldState, getT())
    assert.equal(enWorld.locationName, 'Yunxi Village')
    assert.equal(enWorld.monsters[0].name, 'Wood Spirit')
    assert.equal(enWorld.buildings[0].name, 'Summit Dao Cottage')
    assert.equal(enWorld.buildings[0].effect, 'Increases Meditation cultivation yield by 25%')
    assert.equal(enWorld.teleportAnchors[0].nodeName, 'Yunxi Village')
    assert.equal(rawWorldState.teleportAnchors[0].nodeName, '云溪村')

    // 命石成功通知与命令错误码在 en-US 下必须映射为英文，不泄露后端硬编码中文
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '已将「云溪村」刻印至命石。',
        data: { mingshi: { mode: 'inscribe', slotIndex: 0, nodeId: 'node.yunxi-village', nodeName: '云溪村' } },
      }),
      'Inscribed "Yunxi Village" onto your Fate Stone.',
    )
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '已借助命石瞬息传送至「云溪村」。',
        data: { mingshi: { mode: 'teleport', slotIndex: 0, nodeId: 'node.yunxi-village', nodeName: '云溪村' } },
      }),
      'Teleported to "Yunxi Village" via Fate Stone.',
    )

    const errorCodes = [
      'IN_COMBAT',
      'TELEPORT_ANCHOR_EMPTY',
      'COOLDOWN_ACTIVE',
      'ALREADY_AT_TARGET',
      'WRONG_LOCATION',
      'SLOT_LOCKED',
      'INSUFFICIENT_RESOURCE',
      'CONSCIOUSNESS_TOO_LOW',
      'NODE_ACTION_UNAVAILABLE',
      'IN_PARTY_EXPEDITION',
      'NODE_NOT_FOUND',
      'ACTION_NOT_FOUND',
      'STATE_VERSION_CONFLICT',
      'REALM_TOO_LOW',
      'HEAVEN_GATE_NOT_ROLLED',
      'AWAKENING_CATALOG_CHANGED',
      'AWAKENING_NOT_APPLIED',
      'SHOP_OFFER_NOT_FOUND',
      'SHOP_LIMIT_REACHED',
      'RECIPE_LOCKED',
      'ACTION_LOCKED',
      'ITEM_EQUIPPED',
      'ITEM_ENHANCE_LOCKED',
      'INSUFFICIENT_ITEM',
      'INSUFFICIENT_MERIT',
      'INSUFFICIENT_TILI',
      'TRANSACTION_REJECTED',
      'INVALID_QUANTITY',
      'INVALIDARGUMENT',
      'INVALIDTRANSITION',
      'NOTFOUND',
      'CONFLICT',
      'INSUFFICIENTBALANCE',
    ]
    for (const code of errorCodes) {
      const enMsg = resolveCommandResultNotice({
        succeeded: false,
        code,
        message: '后端中文错误提示',
        data: null,
      })
      assert.ok(enMsg && !/[\u4e00-\u9fff]/.test(enMsg), `错误码 ${code} 在 en-US 下不应残留中文: ${enMsg}`)
      assert.notEqual(enMsg, code, `错误码 ${code} 在 en-US 下不得原样裸出错误码 ID`)
    }

    // 未知错误码在 en-US 下必须安全回退为 common.net.invalidCommand，严禁裸出全大写 ID
    const unknownErrMsg = resolveCommandResultNotice({
      succeeded: false,
      code: 'FUTURE_UNMAPPED_ERROR_CODE',
      message: '未来新增未映射中文错误',
      data: null,
    })
    assert.equal(unknownErrMsg, 'Invalid command format.')

    // 结构化 data（碎灵丹/筑基丹/月卡/特质觉醒）与无载荷成功命令（trait.set / shop.buy / heaven_gate / genji）在 en-US 下全双语化
    assert.ok(
      !/[\u4e00-\u9fff]/.test(
        resolveCommandResultNotice({
          succeeded: true,
          code: 'OK',
          message: '碎灵丹已服用：灵根已碎',
          data: { suilingPill: { itemId: 'item.suiling-pill', previousRerollCount: 3 } },
        }) ?? '',
      ),
    )
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '服用 2 枚筑基丹成功',
        data: { zhujiPill: { itemId: 'item.zhuji-pill', quantity: 2, foundationGain: 10_000_000 } },
      }),
      'Consumed 2 Foundation Establishment Pills and gained 1000万 Dao Foundation.',
    )
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '服用筑基丹成功',
        data: { zhujiPill: { itemId: 'item.zhuji-pill', quantity: 1, foundationGain: 5_000_000 } },
      }),
      'Consumed Foundation Establishment Pill and gained 500万 Dao Foundation.',
    )
    assert.ok(
      !/[\u4e00-\u9fff]/.test(
        resolveCommandResultNotice({
          succeeded: true,
          code: 'OK',
          message: '已开启太初月令',
          data: { monthlyCard: { addDays: 30, expiresAtUnixSeconds: 1800000000, grantedFreeAvatar: true } },
        }) ?? '',
      ),
    )
    assert.ok(
      !/[\u4e00-\u9fff]/.test(
        resolveCommandResultNotice({
          succeeded: true,
          code: 'OK',
          message: '觉醒请求已处理。',
          data: { awakenedTraits: [{ traitId: 'trait.xunhuo', level: 1, exp: 0, leveledUp: false, isNew: true }] },
        }) ?? '',
      ),
    )
    for (const cmd of ['trait.set', 'shop.buy', 'progression.heaven_gate', 'progression.genji']) {
      const okNotice = resolveCommandResultNotice(
        { succeeded: true, code: 'OK', message: '服务端中文成功回执', data: null },
        cmd,
      )
      assert.ok(okNotice && !/[\u4e00-\u9fff]/.test(okNotice), `命令 ${cmd} 成功通知在 en-US 下不应残留中文: ${okNotice}`)
    }

    // 技艺速度特质名在 en-US 下必须本地化（严禁回退中文或裸 trait.* ID）
    const { resolveTechniqueTraitSpeedBonuses } = await import('./combatConstants.ts')
    const speedRes = resolveTechniqueTraitSpeedBonuses(
      new Map([
        ['trait.xunhuo', 1],
        ['trait.liushuixian', 1],
      ]),
      'alchemy',
    )
    assert.equal(speedRes.entries.length, 2)
    assert.deepEqual(
      speedRes.entries.map(e => e.name),
      ['Flame Tracking', 'Assembly Line'],
    )
    for (const entry of speedRes.entries) {
      assert.ok(!/[\u4e00-\u9fff]/.test(entry.name), `en-US 技艺速度特质名不应残留中文: ${entry.name}`)
      assert.ok(!entry.name.startsWith('trait.'), `en-US 技艺速度特质名不得裸出 ID: ${entry.name}`)
    }
    assert.equal(
      localizeActionDisplayText('Crusade: Qingyun Immortal Mountain', world, [{ mapId: world.mapId, name: 'Qingyun Immortal Mountain' }]),
      'Crusade: Yunxi Village',
    )
    assert.equal(resolveWorldLocationName({ nodeId: null, locationName: '途中状态' }), '途中状态')
    assert.equal(resolveWorldLocationName({ nodeId: null, locationName: '旅途中' }), 'Traveling')
    assert.equal(resolveWorldLocationName({ nodeId: 'node.zongmen.00000000-0000-0000-0000-000000000001', locationName: '宗门驻地' }), 'Sect Grounds')
    assert.equal(resolveLocalizedEntityName(getT(), 'location', 'node.zongmen.00000000-0000-0000-0000-000000000001'), 'Sect Grounds')
    assert.equal(resolveQueueActionName({ actionId: 'action.retired', actionName: 'action.retired' }), 'Unknown Action')
    assert.equal(entry.actionName, '采摘 凝气草')
    assert.equal(world.locationName, '云溪村')
    await useI18nStore.getState().setLocale('zh-CN')
    assert.equal(resolveQueueActionName(entry), '采摘 凝气草')
    assert.equal(resolveWorldLocationName(world), '云溪村')
    assert.equal(resolveLocalizedEntityName(getT(), 'enemy', 'enemy.wood-spirit', '木灵'), '木灵')
    assert.equal(localizeWorldState(rawWorldState, getT()).monsters[0].name, '木灵')
    assert.equal(localizeWorldState(rawWorldState, getT()).teleportAnchors[0].nodeName, '云溪村')
    assert.equal(
      resolveCommandResultNotice({
        succeeded: true,
        code: 'OK',
        message: '已借助命石瞬息传送至「云溪村」。',
        data: { mingshi: { mode: 'teleport', slotIndex: 0, nodeId: 'node.yunxi-village', nodeName: '云溪村' } },
      }),
      '已借助命石瞬息传送至「云溪村」。',
    )
    assert.equal(resolveTriggerBuffName('buff.unregistered-test'), '未知状态')
  } finally {
    globalThis.fetch = originalFetch
    await useI18nStore.getState().setLocale('zh-CN')
  }
})

test('第22轮前端静态契约：MingshiModal/ForumPostEditorModal 订阅降噪与全仓无兜底 CSS 变量完整性', () => {
  const mingshiSrc = fs.readFileSync(path.join(root, 'frontend/src/components/MingshiModal.tsx'), 'utf8')
  assert.ok(mingshiSrc.includes('selectIsPlayerInCombat'), 'MingshiModal 必须复用布尔选择器 selectIsPlayerInCombat')
  assert.ok(mingshiSrc.includes('useGameStore.getState()'), 'MingshiModal 必须通过 getState() 按需估算服务器时钟')
  assert.ok(mingshiSrc.includes('visibilitychange'), 'MingshiModal 冷却定时器必须感知页面可见性')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.world\s*\)/.test(mingshiSrc), '禁止整块订阅 state.world')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.queue\s*\)/.test(mingshiSrc), '禁止整块订阅 state.queue')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.duel\s*\)/.test(mingshiSrc), '禁止整块订阅 state.duel')
  assert.ok(!/useGameStore\(\s*s(?:tate)?\s*=>\s*s(?:tate)?\.serverTimeUnixSeconds\s*\)/.test(mingshiSrc), '禁止高频订阅 serverTimeUnixSeconds')

  const editorSrc = fs.readFileSync(path.join(root, 'frontend/src/components/ForumPostEditorModal.tsx'), 'utf8')
  assert.ok(/if\s*\(\s*!open\s*\)\s*return\s+null/.test(editorSrc), 'ForumPostEditorModal 关闭态必须短路返回 null')
  assert.ok(editorSrc.includes('AbortError'), 'ForumPostEditorModal 上传必须忽略 AbortError')
  assert.ok(editorSrc.includes('IMAGE_TOO_LARGE'), 'ForumPostEditorModal 上传必须本地化 IMAGE_TOO_LARGE')

  // 扫描全仓所有 CSS 文件中的无 fallback var(--foo) 与带 fallback var(--foo, ...)：
  // 除局部 JSX 行内/WAAPI 动态样式变量白名单外，全部自定义属性必须在全站 CSS 中有定义，阻断暗色兜底值在浅色主题下隐形穿透
  const walkCss = dir =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap(e =>
      e.isDirectory() ? walkCss(path.join(dir, e.name)) : e.name.endsWith('.css') ? [path.join(dir, e.name)] : [],
    )
  const cssFiles = walkCss(path.join(root, 'frontend/src'))
  const definedVars = new Set([
    '--arena-scale',
    '--condition-enter-y',
    '--cooldown-ratio',
    '--corpse-fade-ms',
    '--count',
    '--dg-accent',
    '--dg-bg',
    '--from-x',
    '--from-y',
    '--hand-zone',
    '--i',
    '--item-accent',
    '--item-glow',
    '--item-slot-size',
    '--item-surface',
    '--item-tile-size',
    '--mobile-nav-offset',
    '--particle-color',
    '--realm-accent',
    '--ring-phase',
    '--taiji-spin',
  ])
  const allVarRefs = []
  for (const file of cssFiles) {
    const clean = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of clean.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) definedVars.add(m[1])
    for (const m of clean.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,|\))/g)) {
      allVarRefs.push({ token: m[1], file: path.relative(root, file) })
    }
  }
  const missing = allVarRefs.filter(r => !definedVars.has(r.token))
  assert.deepEqual(missing, [], `发现未定义的 CSS 自定义属性（含带 fallback 引用）: ${JSON.stringify(missing)}`)

  // 第 23 轮静态契约：GuidePage 门控订阅、InsightPage 退天门子页签自愈、CodexPage 常驻特质总收集度与浅色主题对比度
  const guideSrc = fs.readFileSync(path.join(root, 'frontend/src/components/GuidePage.tsx'), 'utf8')
  assert.ok(guideSrc.includes('needSpiritStones'), 'GuidePage 灵石余额订阅必须按攻略详情可见态门控')
  assert.ok(guideSrc.includes('needTradableMerit'), 'GuidePage 流通功德余额订阅必须按采纳/打赏弹窗打开态门控')

  const insightSrc = fs.readFileSync(path.join(root, 'frontend/src/components/InsightPage.tsx'), 'utf8')
  assert.ok(
    insightSrc.includes("stats.heavenGateEntered !== true && rootsSubTab === 'linggen'")
      || (insightSrc.includes('state => state.stats.heavenGateEntered === true')
        && insightSrc.includes("!heavenGateEntered && rootsSubTab === 'linggen'")),
    'InsightPage 服用碎灵丹退回未入天门时必须自动切回 sixDimensions',
  )
  assert.ok(
    insightSrc.includes("rootsSubTab === 'linggen' && stats.heavenGateEntered === true")
      || (insightSrc.includes('state => state.stats.heavenGateEntered === true')
        && insightSrc.includes("rootsSubTab === 'linggen' && heavenGateEntered")),
    'InsightPage 灵根渲染分支必须双保险校验 heavenGateEntered',
  )

  const codexSrc = fs.readFileSync(path.join(root, 'frontend/src/components/CodexPage.tsx'), 'utf8')
  assert.ok(
    /useTraitCatalog\(\s*true\s*,/.test(codexSrc),
    'CodexPage 必须在非特质页签首次打开时也拉取特质目录以准确计算总收集进度',
  )

  const themeSrc = fs.readFileSync(path.join(root, 'frontend/src/styles/theme.css'), 'utf8')
  assert.ok(themeSrc.includes('--text-muted: var(--text-dim)'), '浅色主题必须定义 --text-muted 高对比度映射')
  assert.ok(themeSrc.includes(':root[data-theme="light"] .guide-price-tag.is-free'), '浅色主题必须覆盖 .guide-price-tag 对比度')

  // 第 24 轮静态与行为契约：保活定时器自停、大面板订阅降噪、切号道貌/兑换码隔离、模拟器错误本地化与隐身/阵盘副卡
  const appSrc = fs.readFileSync(path.join(root, 'frontend/src/App.tsx'), 'utf8')
  assert.ok(appSrc.includes('if (!active || !documentVisible) return undefined'), 'TiliBadge 必须结合页面可见性暂停定时器')
  assert.ok(appSrc.includes('window.clearInterval(timer)'), 'TiliBadge 满体力后必须在 syncNow 内自停定时器')
  assert.ok(appSrc.includes('hidden={hidden}'), 'AutoUseSlotGroup 必须向 ItemUseSlot 透传 hidden')
  assert.ok(appSrc.includes('buildCombatAbilityLevelsKey'), 'CombatLoadoutPanel 必须订阅稳定等级签名串而非整块 state.combat')
  assert.ok(!/useGameStoreWhenVisible\(\s*hidden\s*,\s*state\s*=>\s*state\.combat\s*\)/.test(appSrc), 'CombatLoadoutPanel 严禁整块订阅 state.combat')

  const pickerSrc = fs.readFileSync(path.join(root, 'frontend/src/components/ItemGridPicker.tsx'), 'utf8')
  assert.ok(pickerSrc.includes('!hidden && isContinuousActive && !cooldownOverlay'), 'ItemUseSlot 在 hidden 保活态下必须跳过挂载 SustainedDurationOverlay')
  assert.ok(pickerSrc.includes('progress >= remainingDurationSeconds'), 'SustainedDurationOverlay 必须在战斗阵盘倒计时归零后清除 250ms 定时器')

  const worldMapSrc = fs.readFileSync(path.join(root, 'frontend/src/components/WorldMapPanel.tsx'), 'utf8')
  assert.ok(!/useGameStoreWhenVisible\(\s*hidden\s*,\s*state\s*=>\s*state\.queue\.entries\s*\)/.test(worldMapSrc), 'WorldMapPanel 严禁直接订阅高频重建的 state.queue.entries 数组')
  assert.ok(worldMapSrc.includes("state.queue.entries.find(entry => entry.executionKind === 'travel')"), 'WorldMapPanel 必须精确收敛订阅 travel 行动条目')

  const abilitiesSrc = fs.readFileSync(path.join(root, 'frontend/src/components/AbilitiesPanel.tsx'), 'utf8')
  assert.ok(abilitiesSrc.includes('buildAbilityLevelsKey'), 'AbilitiesPanel 主网格必须改订稳定等级签名串')
  assert.ok(abilitiesSrc.includes('hoveredAbilityId'), 'AbilitiesPanel 悬浮副卡实时熟练度必须按 hoveredAbilityId 单键订阅')
  assert.ok(!/useGameStore\(\s*state\s*=>\s*state\.combat\?\.abilityExperiences\s*\)/.test(abilitiesSrc), 'AbilitiesPanel 严禁顶层无条件直订 abilityExperiences')

  const avatarStoreSrc = fs.readFileSync(path.join(root, 'frontend/src/game/avatarStore.ts'), 'utf8')
  const accountSrc = fs.readFileSync(path.join(root, 'frontend/src/network/account.ts'), 'utf8')
  const settingsSrc = fs.readFileSync(path.join(root, 'frontend/src/components/SettingsPage.tsx'), 'utf8')
  assert.ok(avatarStoreSrc.includes('reset: (clearStorage = false)'), 'useAvatarStore 必须提供 reset(clearStorage) 方法')
  assert.ok(accountSrc.includes('useAvatarStore.getState().reset(true)'), 'activateSession 与 resetAllLocalData 必须重置 useAvatarStore')
  assert.ok(settingsSrc.includes("setRedeemInput('')") && settingsSrc.includes('sessionGen === getSessionGeneration()'), 'SettingsPage 切号必须清空兑换码并在 finally 守卫 sessionGen')

  const zongmenCss = fs.readFileSync(path.join(root, 'frontend/src/styles/zongmen.css'), 'utf8')
  for (const deadToken of ['--text-color', '--color-gold', '--color-jade', '--color-danger', '--bg-surface-sunken']) {
    assert.ok(!zongmenCss.includes(deadToken), `zongmen.css 不得残留未定义暗色兜底令牌 ${deadToken}`)
  }
  assert.ok(themeSrc.includes(':root[data-theme="light"] .shop-item-slot'), '浅色主题必须覆盖仙坊商品格背景对比度')
  assert.ok(themeSrc.includes(':root[data-theme="light"] .chat-picker-sticker-check.is-checked'), '浅色主题必须覆盖表情包已勾选框对比度')

  const simModalSrc = fs.readFileSync(path.join(root, 'frontend/src/components/simulator/CombatSimulatorModal.tsx'), 'utf8')
  const resolveErrCount = (simModalSrc.match(/resolveApiErrorMessage\(err,\s*undefined,\s*'combat\.simulator\.importTeammateOffline',\s*t\)/g) ?? []).length
  assert.equal(resolveErrCount, 6, `CombatSimulatorModal 全部 6 处 REST catch 必须接入 resolveApiErrorMessage，实际=${resolveErrCount}`)
  assert.ok(simModalSrc.includes('if (isAbortError(err)) return'), 'CombatSimulatorModal 首开 Promise.all 必须过滤 AbortError')

  const itemDisplaySrc = fs.readFileSync(path.join(root, 'frontend/src/components/ItemDisplay.tsx'), 'utf8')
  const entityRefSrc = fs.readFileSync(path.join(root, 'frontend/src/components/EntityReference.tsx'), 'utf8')
  assert.ok(itemDisplaySrc.includes("effect.channel !== 'threatPoints'"), 'ItemDisplay 判定 isDebuff 必须豁免负向仇恨增益（隐身）')
  assert.ok(itemDisplaySrc.includes('definition.durationSeconds'), 'ItemDisplay 消耗品状态副卡必须回退物品级持续时间（阵盘 300s）')
  assert.ok(entityRefSrc.includes('item.durationSeconds'), 'EntityReference 阵盘状态预览必须回退 item.durationSeconds（300s）')
})

test('第 25 轮全仓审查回归：WS/命令错误码双语化、斗法记录翻译器透传、阵法增伤公式与前端静态契约', async () => {
  const { loadLocale } = await import('../i18n/index.ts')
  const { COMMAND_ERROR_I18N_KEYS, WS_ERROR_I18N_KEYS, resolveWsErrorNotice } = await import('../network/gameClient.ts')
  const { formatDuelBattleRecord } = await import('./duelRecordFormatter.ts')
  const csv = fs.readFileSync(path.join(root, 'frontend/public/locales/en-US.csv'), 'utf8')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(csv)
  if (!LOCALES.includes('en-US')) LOCALES.push('en-US')
  try {
    await useI18nStore.getState().setLocale('en-US')
    for (const wsCode of Object.keys(WS_ERROR_I18N_KEYS)) {
      const notice = resolveWsErrorNotice({ code: wsCode, message: '服务端中文错误' })
      assert.ok(notice && !/[\u4e00-\u9fff]/.test(notice), `WS 错误码 ${wsCode} 在 en-US 下不应泄露中文: ${notice}`)
    }
    for (const cmdCode of Object.keys(COMMAND_ERROR_I18N_KEYS)) {
      const notice = resolveCommandResultNotice({ succeeded: false, code: cmdCode, message: '服务端中文错误', data: null })
      assert.ok(notice && !/[\u4e00-\u9fff]/.test(notice), `命令错误码 ${cmdCode} 在 en-US 下不应泄露中文: ${notice}`)
    }
    assert.equal(
      getT()('market.effect.tianleiDamageFormula', { ap: '62.5', flat: '12.5' }),
      '62.5% Spell ATK + 12.5 (Wood)',
    )
    const customFormatted = formatDuelBattleRecord(
      {
        v: 1,
        u: [{ n: 'player:1', ally: true }, { n: 'enemy.wood-spirit', ally: false }],
        defs: ['ability.palm-lightning'],
        acts: [{ t: 1.0, a: 0, k: 1, d: 0, fx: [] }],
      },
      {
        abilities: [{
          abilityId: 'ability.palm-lightning',
          name: '掌心雷',
          category: 'spell',
          discipline: 'external',
          style: 'five-elements',
          target: 'single',
          cooldownSeconds: 2,
          castSeconds: 0,
          manaCost: 10,
          description: '',
        }],
        items: [],
      },
      key => `CUSTOM:${key}`,
    )
    const refSeg = customFormatted[0].segments.find(seg => seg.type === 'reference')
    assert.ok(refSeg && refSeg.type === 'reference')
    assert.equal(refSeg.label, 'CUSTOM:game.ability.ability.palm-lightning.name')
    await assert.rejects(
      () => loadLocale('fr-FR'),
      err => err instanceof Error && !/[\u4e00-\u9fff]/.test(err.message),
    )
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
    LOCALES.length = 1
    globalThis.fetch = originalFetch
  }

  assert.equal(getT()('market.effect.tianleiDamageFormula', { ap: '50', flat: '10' }), '术攻 50% + 10 (木)')

  const accountSrc = fs.readFileSync(path.join(root, 'frontend/src/network/account.ts'), 'utf8')
  const marketOwnSrc = fs.readFileSync(path.join(root, 'frontend/src/components/market/MarketOwnOrders.tsx'), 'utf8')
  const zongmenStoreSrc = fs.readFileSync(path.join(root, 'frontend/src/game/zongmenStore.ts'), 'utf8')
  const ddzTableSrc = fs.readFileSync(path.join(root, 'frontend/src/components/doudizhu/DouDiZhuTable.tsx'), 'utf8')
  const socialPageSrc = fs.readFileSync(path.join(root, 'frontend/src/components/SocialPage.tsx'), 'utf8')
  const reportBriefSrc = fs.readFileSync(path.join(root, 'frontend/src/components/ReportBriefSection.tsx'), 'utf8')
  const stagedLootSrc = fs.readFileSync(path.join(root, 'frontend/src/components/StagedLootSection.tsx'), 'utf8')
  const simModalSrc = fs.readFileSync(path.join(root, 'frontend/src/components/simulator/CombatSimulatorModal.tsx'), 'utf8')
  const itemDisplaySrc = fs.readFileSync(path.join(root, 'frontend/src/components/ItemDisplay.tsx'), 'utf8')
  const stylesCss = fs.readFileSync(path.join(root, 'frontend/src/styles.css'), 'utf8')
  const themeSrc = fs.readFileSync(path.join(root, 'frontend/src/styles/theme.css'), 'utf8')

  assert.ok(accountSrc.includes('const riskSignals = await collectAccountSignals()'), 'loginWithNativeTapTap 必须采集并上报 riskSignals')
  assert.ok(!marketOwnSrc.includes('progress.remainingSeconds]'), 'MarketNpcOfferProgressBar useEffect 严禁依赖高频跳变的 progress.remainingSeconds')
  assert.ok(marketOwnSrc.includes('mountedRef.current && generation === getSessionGeneration()'), 'MarketOwnOrders finally 必须守卫 sessionGeneration')
  assert.ok(zongmenStoreSrc.includes('sessionGen === getSessionGeneration()'), 'zongmenStore.refresh 必须接入 sessionGeneration 守卫')
  assert.ok(ddzTableSrc.includes('clockIntervalMs <= 0 || !documentVisible'), 'DouDiZhuTable 必须在后台标签页暂停时钟轮询')
  assert.ok(socialPageSrc.includes('signal: controller.signal') && socialPageSrc.includes('onBid={handleBid}'), 'DouDiZhuPage 队列轮询须支持 AbortController 且牌桌回调须稳定 memo')
  assert.ok(reportBriefSrc.includes('!active || !documentVisible') && stagedLootSrc.includes('!needsTick || !documentVisible'), '速率条与暂存掉落倒计时必须接入可见性停表')
  assert.ok(simModalSrc.includes('previewGenRef.current += 1') && !simModalSrc.includes("message.includes('已取消')"), 'CombatSimulatorModal cancelRun 须推进 previewGenRef 并统一使用 isAbortError')
  assert.ok(itemDisplaySrc.includes('resolveFormationDamageScale'), 'ItemDisplay 阵法公式必须按 formationDamageBonusPoints 缩放')
  assert.ok(stylesCss.includes('.insight-breakthrough-btn:not(:disabled)') && themeSrc.includes(':root[data-theme="light"] .world-share-location-btn'), '破境按钮禁用态禁脉动且浅色主题须覆盖分享/坊市/攻略对比度')

  // 第 26 轮静态与双语契约：工具单技艺标量订阅、预设双轨门槛、挤线弹窗 localeParens/焦点、狱火与雷炎麒麟卡片
  assert.ok(!itemDisplaySrc.includes('state.combat?.techniqueExperiences)'), 'ItemDisplay 严禁无条件整表订阅 techniqueExperiences')
  assert.ok(itemDisplaySrc.includes('resolveEquipmentTechnique(eqDef)') && itemDisplaySrc.includes('requiredRealmOrTechnique'), 'ItemDisplay 技艺工具须按单键订阅并展示境界/技艺双轨要求')
  const presetPanelSrc = fs.readFileSync(path.join(root, 'frontend/src/components/LoadoutPresetPanel.tsx'), 'utf8')
  assert.ok(presetPanelSrc.includes('meetsEquipmentRequirement(def, realm ?? 1, techniqueExperiences)'), 'LoadoutPresetPanel 必须使用 meetsEquipmentRequirement 过滤候选工具')
  const evictedModalSrc = fs.readFileSync(path.join(root, 'frontend/src/components/DeviceEvictedModal.tsx'), 'utf8')
  assert.ok(evictedModalSrc.includes('localeParens(account)') && evictedModalSrc.includes('initialFocusRef={confirmRef}'), 'DeviceEvictedModal 必须使用 localeParens 并绑定 initialFocusRef')
  const effectTooltipSrc = fs.readFileSync(path.join(root, 'frontend/src/components/EffectTooltip.tsx'), 'utf8')
  assert.ok(effectTooltipSrc.includes("buff.stackPolicy === 'replace'") && effectTooltipSrc.includes("ability.devourBuffId === 'buff.ranhun'"), 'EffectTooltip 必须识别 replace 叠层并补挂燃烧减益副卡')
  const entityRefSrc = fs.readFileSync(path.join(root, 'frontend/src/components/EntityReference.tsx'), 'utf8')
  assert.ok(entityRefSrc.includes('ability.channel?.buffId === buffId'), 'EntityReference.resolveBuffCard 必须支持引导状态来源解析')
  const monsterDisplaySrc = fs.readFileSync(path.join(root, 'frontend/src/components/MonsterDisplay.tsx'), 'utf8')
  assert.ok(monsterDisplaySrc.includes('<TraitReference traitId={traitId} />') && monsterDisplaySrc.includes('details.traits.length > 0'), 'MonsterDisplay 必须渲染妖兽特质行并开启二级悬停')

  // 第 27 轮静态与双语契约：擎天/双极短键、生机绽放动态默认与三态重置、冻结 Buff 停表、擎天之怒结构化条目
  for (const shortKey of [
    'qingtian',
    'qingtian-zhinu',
    'shuangji-yin',
    'shuangji-yin-suppression',
    'shuangji-yang',
    'shuangji-yang-suppression',
  ]) {
    const label = getT()(`combat.trigger.buff.${shortKey}`)
    assert.ok(label && !label.startsWith('combat.trigger.buff.'), `短键 ${shortKey} 必须具备有效翻译`)
  }
  const appSrc = fs.readFileSync(path.join(root, 'frontend/src/App.tsx'), 'utf8')
  const abilitiesPanelSrc = fs.readFileSync(path.join(root, 'frontend/src/components/AbilitiesPanel.tsx'), 'utf8')
  const simProfileEdSrc = fs.readFileSync(path.join(root, 'frontend/src/components/simulator/SimulatorProfileEditor.tsx'), 'utf8')
  const combatAttrPanelSrc = fs.readFileSync(path.join(root, 'frontend/src/components/CombatAttributePanel.tsx'), 'utf8')
  assert.ok(appSrc.includes('resolveAbilityDefaultTriggers(') && appSrc.includes('onUseDefaults={resetTriggersDefault}'), 'App 快捷功法栏须接入动态默认触发器与 onUseDefaults')
  assert.ok(abilitiesPanelSrc.includes('onUseDefaults={resetTriggersDefault}'), 'AbilitiesPanel 须接入 onUseDefaults 删除自定义触发键')
  assert.ok(simProfileEdSrc.includes('dict[target.key] = triggers ?? []'), 'SimulatorProfileEditor 清空全部必须写入空数组而非回退默认')
  assert.ok(combatAttrPanelSrc.includes('buff.frozenRemainingSeconds'), 'CombatAttributePanel 悬停状态卡必须优先消费 frozenRemainingSeconds 停表')
  assert.ok(itemDisplaySrc.includes("buff.buffId === 'buff.qingtian-zhinu'"), 'ItemDisplay.extractBuffBonusItems 必须包含擎天之怒结构化条目')

  // 第 29 轮静态与双语契约：跨账号快照/宗门投影重置、表情包非嵌套删除按钮、侧栏 tablist、ItemTile 双语名称与 WebP 单源注册
  const gameStoreSrc = fs.readFileSync(path.join(root, 'frontend/src/game/gameStore.ts'), 'utf8')
  assert.ok(
    gameStoreSrc.includes('rawCatalogCache.zongmenOwn = null')
      && gameStoreSrc.includes('isSamePlayer && snapshot.version < state.version')
      && gameStoreSrc.includes('patch.playerId !== state.playerId'),
    'gameStore 必须隔离跨账号快照/补丁并在 resetGameStore 清空宗门驻地地图投影',
  )
  const socialStoreSrc = fs.readFileSync(path.join(root, 'frontend/src/game/socialStore.ts'), 'utf8')
  assert.ok(
    socialStoreSrc.includes("typeof window !== 'undefined' ? window.setTimeout")
      && socialStoreSrc.includes("policy === 'target-ally-alive' && target === selfId"),
    'socialStore 须使用 globalThis 定时器并拦截将本人设为指定队友存活观察对象',
  )
  const apiClientSrc = fs.readFileSync(path.join(root, 'frontend/src/network/apiClient.ts'), 'utf8')
  assert.ok(
    apiClientSrc.includes("typeof window !== 'undefined' ? window.setTimeout")
      && !apiClientSrc.includes("if (timedOut) throw new Error("),
    'apiClient 所有超时分支必须统一抛出携带 REQUEST_TIMEOUT 的 ApiResponseError 并兼容 Node globalThis 定时器',
  )
  const emojiPickerSrc = fs.readFileSync(path.join(root, 'frontend/src/components/ChatEmojiPicker.tsx'), 'utf8')
  assert.ok(
    emojiPickerSrc.includes('chat-picker-sticker-cell')
      && emojiPickerSrc.includes('role="tablist"'),
    'ChatEmojiPicker 必须使用兄弟删除 button 消除 button 嵌套并提供 tablist 语义',
  )
  const rightSidebarSrc = fs.readFileSync(path.join(root, 'frontend/src/components/RightSidebar.tsx'), 'utf8')
  assert.ok(rightSidebarSrc.includes('role="tablist"') && rightSidebarSrc.includes('role="tab"'), 'RightSidebar 顶栏必须具备 tablist/tab 无障碍角色')
  assert.ok(itemDisplaySrc.includes('resolveAssetName(t, itemId, name)'), 'ItemTile 必须优先通过 resolveAssetName 按当前激活语言解析显示名')
  const itemIconsSrc = fs.readFileSync(path.join(root, 'frontend/src/game/itemIcons.ts'), 'utf8')
  assert.ok(!itemIconsSrc.includes('*.png'), 'itemIcons.ts 不得再扫描遗留 *.png 图标')

  // 第 30 轮静态与双语契约：429 限流词条、模拟器复活目标清洗与全屏门户适配、同道与副本双语名称贯通
  assert.equal(getT()('common.net.rateLimited'), '请求过于频繁，请稍后再试。')
  assert.ok(apiClientSrc.includes("TOO_MANY_REQUESTS: 'common.net.rateLimited'"), 'apiClient 须映射 TOO_MANY_REQUESTS 至 common.net.rateLimited')
  const r30SimModalSrc = fs.readFileSync(path.join(root, 'frontend/src/components/simulator/CombatSimulatorModal.tsx'), 'utf8')
  assert.ok(
    r30SimModalSrc.includes('normalizeRosterRespawnTargets') && r30SimModalSrc.includes('formatSimulatorWorkerError'),
    'CombatSimulatorModal 须归一化悬空复活目标并本地化 Worker 校验异常',
  )
  const r30SocialPageSrc = fs.readFileSync(path.join(root, 'frontend/src/components/SocialPage.tsx'), 'utf8')
  assert.ok(
    r30SocialPageSrc.includes("resolveLocalizedEntityName(t, 'dungeon', dg.dungeonId, dg.name)"),
    'SocialPage 副本选择器与队伍元信息须经 resolveLocalizedEntityName 本地化',
  )
  const r30DungeonModalSrc = fs.readFileSync(path.join(root, 'frontend/src/components/DungeonModal.tsx'), 'utf8')
  assert.ok(
    r30DungeonModalSrc.includes("resolveLocalizedEntityName(t, 'dungeon', dungeon.dungeonId, dungeon.name)")
      && r30DungeonModalSrc.includes("resolveLocalizedEntityName(t, 'enemy', enemy.enemyId, enemy.name)"),
    'DungeonModal 副本标题与波次妖兽须经 resolveLocalizedEntityName 本地化',
  )

  // 第 39 轮双语契约：宗门驻地双向默认文案归一化、静态地点跨语言优先当前词典、WorldMapPanel 静态节点分享不固化单语名
  const { isDefaultZongmenResidenceLabel, DEFAULT_ZONGMEN_RESIDENCE_EN } = await import('./entityNames.ts')
  assert.equal(DEFAULT_ZONGMEN_RESIDENCE_EN, 'Sect Grounds')
  assert.equal(isDefaultZongmenResidenceLabel('宗门驻地'), true)
  assert.equal(isDefaultZongmenResidenceLabel('Sect Grounds'), true)
  assert.equal(isDefaultZongmenResidenceLabel('太初剑宗'), false)
  assert.equal(
    resolveLocalizedEntityName(getT(), 'location', 'node.yunxi-village', 'Cloudbrook Village'),
    '云溪村',
    '中文态下静态世界节点即使收到英文分享候选名，也必须优先展示当前语言官方译名',
  )
  assert.equal(
    resolveLocalizedEntityName(getT(), 'location', 'node.zongmen.demo', 'Sect Grounds'),
    '宗门驻地',
    '中文态下宗门驻地收到英文默认名 Sect Grounds 时必须双向归一化为宗门驻地',
  )
  const worldMapSrc = fs.readFileSync(path.join(root, 'frontend/src/components/WorldMapPanel.tsx'), 'utf8')
  assert.ok(
    worldMapSrc.includes('isResidenceNodeId(selectedNode.nodeId) ? selectedNode.name : undefined'),
    'WorldMapPanel 分享地点时仅宗门/洞府动态驻地携带自定义名，静态节点只写 nodeId',
  )

  // 异地历练锚点投影回归：无论驻留节点还是赶路途中（world.nodeId === null），均须投影到所查看目标节点
  const sampleMaps = [
    {
      mapId: 'map.qingyun-mountains',
      name: '青云仙山',
      nodes: [
        { nodeId: 'node.shuyu-brook', name: '漱玉溪' },
        { nodeId: 'node.peach-forest', name: '落霞桃林' },
      ],
    },
  ]
  const standingAnchor = projectWorldAnchorToNode(
    { mapId: 'map.qingyun-mountains', nodeId: 'node.shuyu-brook', locationName: '漱玉溪' },
    'node.peach-forest',
    sampleMaps,
  )
  assert.deepEqual(standingAnchor, { mapId: 'map.qingyun-mountains', nodeId: 'node.peach-forest', locationName: '落霞桃林' })
  assert.equal(localizeActionDisplayText('讨伐 青云仙山', standingAnchor, sampleMaps), '讨伐 落霞桃林')

  const travellingAnchor = projectWorldAnchorToNode(
    { mapId: 'map.qingyun-mountains', nodeId: null, locationName: '旅途中' },
    'node.peach-forest',
    sampleMaps,
  )
  assert.deepEqual(travellingAnchor, { mapId: 'map.qingyun-mountains', nodeId: 'node.peach-forest', locationName: '落霞桃林' })
  assert.equal(localizeActionDisplayText('讨伐 青云仙山', travellingAnchor, sampleMaps), '讨伐 落霞桃林')

  // uiStore 异地焦点生命周期：地图专用入口写入焦点，常规切历练/移动端分组点击均清空焦点
  const { useUiStore } = await import('../uiStore.ts')
  useUiStore.getState().navigateToExplorationNode('node.peach-forest')
  assert.equal(useUiStore.getState().activeTab, 'exploration')
  assert.equal(useUiStore.getState().explorationFocusNodeId, 'node.peach-forest')
  // 移动端在异地预览态再次点击同分组应一键回到当前地点
  useUiStore.getState().activateMobileNavGroup('explore')
  assert.equal(useUiStore.getState().explorationFocusNodeId, null)
  // 常规 setActiveTab('exploration') 亦自动清空异地预览态
  useUiStore.getState().navigateToExplorationNode('node.peach-forest')
  useUiStore.getState().setActiveTab('exploration')
  assert.equal(useUiStore.getState().explorationFocusNodeId, null)
})
