import '../../test-loader.mjs'
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = process.cwd()
globalThis.__viteGlobStub = () => ({})
const itemDisplayOut = path.join(tmpdir(), `daohua-r32-item-display-${process.pid}-${Date.now()}.mjs`)
after(async () => {
  await rm(itemDisplayOut, { force: true })
})

await build({
  entryPoints: [path.resolve(root, 'frontend/src/components/ItemDisplay.tsx')],
  bundle: true,
  format: 'esm',
  outfile: itemDisplayOut,
  logLevel: 'error',
  define: {
    'import.meta.env': '{"VITE_APP_VERSION":"dev"}',
    'import.meta.glob': 'globalThis.__viteGlobStub',
  },
})

const [
  { buildGameDataCatalog },
  { CombatEncounterState },
  { advanceCombatTo, decideInitialActions },
  { BuffEffectChannel, CombatRespawnPolicy, createCombatantStats },
  { ActionParticipationSessionEngine, buildActionParticipantSnapshot, createActionParticipationSpec },
  { CombatExpeditionPhase, createSimPlayerRuntime },
  { restoreToState },
  { createDefaultProfile },
  { ticksFromUnixSeconds },
  { getT, LOCALES, useI18nStore },
  { resolveCommandResultNotice, resolveWsErrorNotice, WS_ERROR_I18N_KEYS },
  { describeBuffEffectLines, STAT_TONE_MAP },
  {
    ApiValidationError,
    MAX_CONFIG_BODY_BYTES,
    isAllowedLocalUrlHeader,
    readJsonBodyFromStream,
    validateConfigWriteSecurityHeaders,
  },
] = await Promise.all([
  import('../game/simulator/engine/catalog.ts'),
  import('../game/simulator/engine/combatModels.ts'),
  import('../game/simulator/engine/combatEngine.ts'),
  import('../game/simulator/engine/rules.ts'),
  import('../game/simulator/engine/partySessionEngine.ts'),
  import('../game/simulator/engine/simulationState.ts'),
  import('../game/simulator/engine/attributeResolver.ts'),
  import('../game/simulator/engine/simulatorRunner.ts'),
  import('../game/simulator/engine/math.ts'),
  import('../i18n/index.ts'),
  import('../network/gameClient.ts'),
  import(pathToFileURL(itemDisplayOut).href),
  import('../../../tools/config-editor/vite.config.ts'),
])

function relativeLuminance(hex) {
  const clean = hex.replace('#', '')
  const r = parseInt(clean.slice(0, 2), 16) / 255
  const g = parseInt(clean.slice(2, 4), 16) / 255
  const b = parseInt(clean.slice(4, 6), 16) / 255
  const lin = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrastRatio(fgHex, bgHex) {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1]
  return (hi + 0.05) / (lo + 0.05)
}

test('TS 战斗引擎：同拍排招前 FoldFacts、SyncDerivedStacks 归零、TargetAllyAlive 同刻复活不动点收敛与组队 Respawning 冷却重置', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.join(root, 'frontend/src/game/simulator/data/simulatorCatalog.json'), 'utf8'),
  )
  const catalog = buildGameDataCatalog(liveCatalogJson)
  const heavySlash = catalog.abilities.get('ability.heavy-slash')
  assert.ok(heavySlash)

  // 1) 同拍普攻打进 <95% 阈值后，排招前 FoldFacts 立即翻转触发器排入技能槽 0
  const trigger = {
    dependency: 'enemy-lowest-hp',
    condition: 'current-hp-percentage',
    comparator: 'less-than',
    value: 95,
  }
  const nodeId = 'node.shuyu-brook'
  const node = { nodeId, effects: {}, buildings: [], usages: [] }
  const simPlayer = createSimPlayerRuntime(
    restoreToState(createDefaultProfile(catalog), 0, nodeId, node, catalog, 1_700_000_000),
  )
  simPlayer.state.realmLevel = 20
  simPlayer.state.learnedAbilities = ['ability.heavy-slash']
  simPlayer.state.abilitySlots = [
    { abilityId: null, level: 1 },
    { abilityId: 'ability.heavy-slash', level: 1 },
  ]
  simPlayer.state.abilityTriggers = { 'ability.heavy-slash': [trigger] }
  simPlayer.state.autoUseSlots = [
    {
      actionType: 'combat',
      slotIndex: 0,
      group: 'potion',
      itemId: 'item.zhixue-powder',
      quantity: 1,
      enabled: true,
      remainingDurationSeconds: 0,
      cooldownUntilUnixSeconds: 0,
    },
  ]
  simPlayer.state.consumableTriggers = {
    'item.zhixue-powder': [
      { dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 100 },
    ],
  }
  simPlayer.applyResourceAttributes(catalog)
  const baseParticipant = buildActionParticipantSnapshot(simPlayer.state, catalog)
  const participant = {
    ...baseParticipant,
    stats: {
      ...createCombatantStats(100_000, 60, 0, 1.0),
      resistanceBase: baseParticipant.stats.resistanceBase,
      maxManapoints: 2_000,
      accuracy: 10_000,
      critical: 0,
      breakPower: 0,
    },
    initialHitpoints: 100_000,
    initialManapoints: 2_000,
  }
  const foldSpec = createActionParticipationSpec(
    'r32-ts-party-fold',
    'encounter.qi-beast',
    'node.shuyu-brook',
    42n,
    1_700_000_000,
    [participant],
    'combat.hunt-qi-beast',
    0,
    0,
  )
  const foldEngine = ActionParticipationSessionEngine.create(foldSpec, catalog, [])
  const searchSec = catalog.encounters.get('encounter.qi-beast').searchSeconds
  const enteredUnix = 1_700_000_000 + searchSec + 0.05
  foldEngine.advanceTo(ticksFromUnixSeconds(enteredUnix))
  const atEntryExp = foldEngine.canonicalAction.expedition
  assert.equal(atEntryExp.phase, CombatExpeditionPhase.Combat)
  assert.equal(atEntryExp.playerState.pendingSkillIndex, -1)

  foldEngine.advanceTo(ticksFromUnixSeconds(enteredUnix + 1.0))
  const afterHitExp = foldEngine.canonicalAction.expedition
  assert.equal(afterHitExp.phase, CombatExpeditionPhase.Combat)
  assert.ok(
    afterHitExp.enemies.some(
      e => e.state.hitpoints > 0 && e.state.hitpoints < catalog.combatMonsters.get(e.enemyId).stats.maxHitpoints * 0.95,
    ),
  )
  assert.equal(afterHitExp.playerState.pendingSkillIndex, 0)

  // 组队秘境团灭重开 / 离开 Respawning 时立即将药剂 60s 长冷却归零，重入下一轮战斗可在原冷却窗口内再次触发
  const fragileParticipant = {
    ...participant,
    stats: {
      ...createCombatantStats(10, 1, 0, 10.0),
      maxManapoints: 500,
      evasion: 0,
    },
    initialHitpoints: 5,
    initialManapoints: 500,
  }
  const dungeonSpec = createActionParticipationSpec(
    'r32-ts-dungeon-wipe-cd',
    'dungeon.qingyun-secret-gorge',
    'node.shuyu-brook',
    99n,
    1_700_000_000,
    [fragileParticipant],
    'dungeon.qingyun-secret-gorge',
    0,
    3,
    'dungeon.qingyun-secret-gorge',
  )
  const wallet = [{ memberIndex: 0, itemId: 'item.zhixue-powder', variant: '', quantity: 5 }]
  const partyEngine = ActionParticipationSessionEngine.create(dungeonSpec, catalog, wallet)
  partyEngine.configureDungeonRepeatMode(3, true)
  let simUnix = 1_700_000_000
  let sawLongCooldown = false
  let sawResetToZero = false
  let totalPowderDelta = 0
  for (let step = 0; step < 90 && totalPowderDelta > -2; step++) {
    simUnix += 0.5
    const s0 = partyEngine.advanceTo(ticksFromUnixSeconds(simUnix))[0]
    const cd = s0.consumableSlots?.[0]?.cooldownUntilUnixSeconds ?? 0
    if (cd > simUnix + 30) sawLongCooldown = true
    if (sawLongCooldown && cd === 0) sawResetToZero = true
    for (const d of partyEngine.takeAssetDeltas()) {
      if (d.itemId === 'item.zhixue-powder') totalPowderDelta += d.quantityDelta
    }
  }
  assert.equal(sawLongCooldown, true)
  assert.equal(sawResetToZero, true)
  assert.ok(totalPowderDelta <= -2)

  // 2) SyncDerivedStacks 在 refreshStats 与同刻 TargetAllyAlive 复活起身时同步归零
  function runSimultaneousRespawn(followerFirst) {
    const baseStats = createCombatantStats(1_000, 10, 0, 5.0)
    const anchorStats = createCombatantStats(100_000, 1, 0, 10.0)
    const battle = CombatEncounterState.createAllied(
      'r32-ts-respawn',
      77n,
      [{ stats: baseStats, skills: [] }, { stats: baseStats, skills: [] }, { stats: anchorStats, skills: [] }],
      0,
      [{ stats: createCombatantStats(50_000, 1, 0, 10.0), skills: [] }],
      15,
      false,
    )
    decideInitialActions(battle)
    const followerIdx = followerFirst ? 0 : 1
    const tankIdx = followerFirst ? 1 : 0
    for (const idx of [followerIdx, tankIdx]) {
      const unit = battle.playerAllies[idx]
      unit.setBuff({
        buffId: 'buff.cantian-jueyi',
        expiresAtSeconds: Number.POSITIVE_INFINITY,
        stacks: 10,
        name: '参天决意',
        resetOnWave: false,
        effects: [{ channel: BuffEffectChannel.AttackPower, value: 5 }],
        missingHitpointsPerStack: 100,
      })
      unit.hitpoints = 0
      unit.nextAttackAtSeconds = Number.POSITIVE_INFINITY
      unit.respawnAtSeconds = 5.0
      unit.respawnDeadlineSeconds = 60.0
    }
    battle.playerAllies[followerIdx].respawnPolicy = CombatRespawnPolicy.TargetAllyAlive
    battle.playerAllies[followerIdx].respawnTargetIndex = tankIdx
    battle.playerAllies[tankIdx].respawnPolicy = CombatRespawnPolicy.Immediate
    battle.playerAllies[tankIdx].respawnTargetIndex = -1

    advanceCombatTo(battle, 5.05)
    const follower = battle.playerAllies[followerIdx]
    const tank = battle.playerAllies[tankIdx]
    return {
      followerAlive: follower.isAlive && follower.hitpoints === 1_000,
      tankAlive: tank.isAlive && tank.hitpoints === 1_000,
      followerStacks: follower.buffStacks('buff.cantian-jueyi'),
    }
  }

  const resFT = runSimultaneousRespawn(true)
  const resTF = runSimultaneousRespawn(false)
  assert.deepEqual(resFT, { followerAlive: true, tankAlive: true, followerStacks: 0 })
  assert.deepEqual(resTF, resFT)

  const encounter = CombatEncounterState.create(
    'r32-ts-refresh-derived',
    42n,
    { stats: createCombatantStats(10_000, 100, 0, 1.0), skills: [] },
    [{ stats: createCombatantStats(1_000, 10, 0, 10.0), skills: [] }],
  )
  encounter.player.setBuff({
    buffId: 'buff.cantian-jueyi',
    expiresAtSeconds: Number.POSITIVE_INFINITY,
    stacks: 0,
    name: '参天决意',
    resetOnWave: false,
    effects: [{ channel: BuffEffectChannel.AttackPower, value: 10 }],
    missingHitpointsPerStack: 1_000,
  })
  encounter.player.hitpoints = 4_000
  encounter.player.syncDerivedStacks()
  assert.equal(encounter.player.buffStacks('buff.cantian-jueyi'), 6)
  encounter.player.refreshStats({ ...encounter.player.stats, maxHitpoints: 4_000 })
  assert.equal(encounter.player.buffStacks('buff.cantian-jueyi'), 0)
})

test('战场浅色主题 WCAG 对比度与零 -webkit-text-stroke，及 Market/Zongmen/DouDiZhu/App 性能与生命周期守卫', () => {
  const expeditionCss = fs.readFileSync(path.join(root, 'frontend/src/styles/expedition.css'), 'utf8')
  const themeCss = fs.readFileSync(path.join(root, 'frontend/src/styles/theme.css'), 'utf8')

  assert.ok(!/-webkit-text-stroke\s*:\s*[1-9]/.test(expeditionCss), 'expedition.css 飘字严禁使用吞字的非零 -webkit-text-stroke')
  assert.ok(expeditionCss.includes('.arena-resource-floats .arena-float-text') && expeditionCss.includes('text-shadow:'))

  // 验证浅色主题头顶 HUD 核心文字色对浅宣纸背景 (#FFFCF5) 均满足 WCAG AA (>= 4.5:1)
  for (const [label, fg] of [
    ['arena-action-badge', '#713f12'],
    ['arena-resource-badge', '#1c1917'],
    ['arena-threat', '#991b1b'],
    ['float-positive', '#166534'],
    ['float-mp', '#075985'],
    ['float-dodge', '#0f766e'],
    ['float-break', '#9a3412'],
    ['float-parry', '#1e40af'],
    ['float-crit', '#854d0e'],
  ]) {
    assert.ok(themeCss.includes(fg), `theme.css 缺少浅色 HUD 颜色 ${label}: ${fg}`)
    const ratio = contrastRatio(fg, '#fffcf5')
    assert.ok(ratio >= 4.5, `${label} (${fg}) 对比度 ${ratio.toFixed(2)} 未达到 WCAG AA 4.5:1`)
  }

  const marketPageSrc = fs.readFileSync(path.join(root, 'frontend/src/components/MarketPage.tsx'), 'utf8')
  assert.ok(
    marketPageSrc.includes('void refresh(true).finally(() => scheduleNextRefresh())')
      && marketPageSrc.includes('window.clearTimeout(timer)'),
    'MarketPage 须串行在 refresh 完成后排定单一定时器并先清理在途 timer',
  )

  const zongmenPageSrc = fs.readFileSync(path.join(root, 'frontend/src/components/ZongmenPage.tsx'), 'utf8')
  assert.ok(
    zongmenPageSrc.includes('const atResidence = currentNodeId === own.nodeId')
      && zongmenPageSrc.includes('if (atResidence) return'),
    'ZongmenPage 身处宗门驻地时必须禁用驻地自跳',
  )

  const appSrc = fs.readFileSync(path.join(root, 'frontend/src/App.tsx'), 'utf8')
  assert.ok(
    appSrc.includes('function selectTechniqueLevelsSignature(')
      && !appSrc.includes('useGameStoreWhenVisible(hidden, state => state.world)'),
    'App.tsx 生活制造与历练页须按技艺等级签名与世界标量字段订阅',
  )

  const ddzMotionSrc = fs.readFileSync(path.join(root, 'frontend/src/components/doudizhu/doudizhuMotion.ts'), 'utf8')
  assert.ok(ddzMotionSrc.includes('isConnected') || ddzMotionSrc.includes('if (!'), 'doudizhuMotion 须包含空节点守卫')
})

test('配装预设跳过双语告警、ACCOUNT_RISK_REJECTED / zongmen.* 本地化与 ItemDisplay 符阵减伤及叠层 Buff 曲线', async () => {
  assert.equal(WS_ERROR_I18N_KEYS.ACCOUNT_RISK_REJECTED, 'common.net.wsError.riskCheckFailed')
  assert.equal(STAT_TONE_MAP.talismanFormationDamageReductionPoints, 'cyan')

  // ItemDisplay.describeBuffEffectLines：10 层 * 10 点减伤 = 100 点 -> 双曲软着陆 +50%，5 层 * 10 点攻速 = +50%，负增伤双曲软着陆 -50%，hpRegen 维持每5秒句式
  const multiStackLines = describeBuffEffectLines({
    stacks: 10,
    effects: [
      { channel: 'hpRegen', value: 12 },
      { channel: 'damageAbsorptionPoints', value: 10 },
      { channel: 'talismanFormationDamageReductionPoints', value: 10 },
    ],
  })
  assert.ok(multiStackLines.some(line => line.includes('5') && line.includes('12')), `hpRegen 每5秒句式异常: ${multiStackLines}`)
  assert.ok(multiStackLines.filter(line => line.includes('+50%')).length === 2, `10层减伤与符阵减伤应各为 +50%: ${multiStackLines}`)

  const speedAndNegLines = describeBuffEffectLines({
    stacks: 5,
    effects: [
      { channel: 'attackSpeedPoints', value: 10 },
      { channel: 'damageBonusPoints', value: -20 },
    ],
  })
  assert.ok(speedAndNegLines[0].includes('+50%'), `5层攻速应为 +50%: ${speedAndNegLines[0]}`)
  assert.ok(speedAndNegLines[1].includes('-50%'), `5层 -20 增伤（总 -100 点）双曲软着陆应为 -50%: ${speedAndNegLines[1]}`)

  // 切换 en-US 验证 ACCOUNT_RISK_REJECTED、zongmen.* 与 loadoutPresetSkipped 本地化
  const csv = fs.readFileSync(path.join(root, 'frontend/public/locales/en-US.csv'), 'utf8')
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response(csv)
  if (!LOCALES.includes('en-US')) LOCALES.push('en-US')
  try {
    await useI18nStore.getState().setLocale('en-US')
    const riskMsg = resolveWsErrorNotice({
      code: 'ACCOUNT_RISK_REJECTED',
      message: '环境风险校验未通过',
      requestId: null,
    })
    assert.ok(!/[\u4e00-\u9fff]/.test(riskMsg) && riskMsg !== 'ACCOUNT_RISK_REJECTED')

    const zongmenMsg = resolveCommandResultNotice(
      { succeeded: true, code: 'OK', message: '宗门操作成功。', data: null },
      'zongmen.donate',
    )
    assert.equal(zongmenMsg, 'Sect action completed.')

    const partialPresetMsg = resolveCommandResultNotice(
      {
        succeeded: true,
        code: 'OK',
        message: '已应用配装，以下条目已跳过：木剑、重斩、慢工出细活、武器组合。',
        data: {
          loadoutPresetSkipped: [
            'equipment.wooden-sword',
            'ability.heavy-slash',
            'trait.shengjizhanfang',
            '武器组合',
            '特质容量',
          ],
        },
      },
      'loadout.preset.apply',
    )
    assert.ok(partialPresetMsg && partialPresetMsg.startsWith('Loadout preset applied; skipped: '), partialPresetMsg ?? '')
    assert.ok(!/[\u4e00-\u9fff]/.test(partialPresetMsg), `英文态不得泄露中文: ${partialPresetMsg}`)
    assert.ok(partialPresetMsg.includes('Vital Bloom'), partialPresetMsg)
    assert.ok(partialPresetMsg.includes('Weapon combination'), partialPresetMsg)
    assert.ok(partialPresetMsg.includes('Trait capacity'), partialPresetMsg)
    assert.equal(getT()('market.stat.talismanFormationDamageReduction'), 'Talisman/Array DR')
  } finally {
    await useI18nStore.getState().setLocale('zh-CN')
    globalThis.fetch = originalFetch
  }
})

test('tools/config-editor/vite.config.ts：同机异端口 Origin/Referer 与 same-site 拦截及 16MB 请求体 413 保护', async () => {
  assert.equal(MAX_CONFIG_BODY_BYTES, 16 * 1024 * 1024)
  assert.equal(isAllowedLocalUrlHeader('http://127.0.0.1:5199', '127.0.0.1:5199'), true)
  assert.equal(isAllowedLocalUrlHeader('http://127.0.0.1:3000', '127.0.0.1:5199'), false)
  assert.equal(isAllowedLocalUrlHeader('http://localhost:5199', '127.0.0.1:5199'), false)

  // 同源合法写请求放行
  assert.deepEqual(
    validateConfigWriteSecurityHeaders('POST', {
      host: '127.0.0.1:5199',
      origin: 'http://127.0.0.1:5199',
      'sec-fetch-site': 'same-origin',
    }),
    { ok: true },
  )

  // 同机异端口 same-site 拒绝
  const sameSiteRes = validateConfigWriteSecurityHeaders('POST', {
    host: '127.0.0.1:5199',
    origin: 'http://127.0.0.1:5199',
    'sec-fetch-site': 'same-site',
  })
  assert.equal(sameSiteRes.ok, false)
  assert.equal(sameSiteRes.status, 403)

  // 同机异端口 Origin / Referer 拒绝
  const crossPortOrigin = validateConfigWriteSecurityHeaders('POST', {
    host: '127.0.0.1:5199',
    origin: 'http://127.0.0.1:5173',
  })
  assert.equal(crossPortOrigin.ok, false)
  assert.equal(crossPortOrigin.status, 403)

  const crossPortReferer = validateConfigWriteSecurityHeaders('POST', {
    host: 'localhost:5199',
    referer: 'http://localhost:8080/evil.html',
  })
  assert.equal(crossPortReferer.ok, false)
  assert.equal(crossPortReferer.status, 403)

  // 超过上限请求体流式拒绝并返回 413
  const stream = new EventEmitter()
  const promise = readJsonBodyFromStream(stream, 1024)
  stream.emit('data', Buffer.alloc(600, 0x61))
  stream.emit('data', Buffer.alloc(600, 0x61))
  await assert.rejects(
    promise,
    err => err instanceof ApiValidationError && err.status === 413,
  )
})
