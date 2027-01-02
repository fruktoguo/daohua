import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const frontendDir = fileURLToPath(new URL('../frontend', import.meta.url))
const require = createRequire(import.meta.url)
const esbuild = require(path.join(frontendDir, 'node_modules/esbuild/lib/main.js'))

// 使用 esbuild 按真实依赖图打包被测前端 TS 模块，避免每次拉起整站 Vite dev server；
// 同步保留 private-impl alias 与 i18n locale glob 语义。
const mockSessionStorage = new Map()
let reloadCount = 0
globalThis.window = {
  localStorage: { getItem: () => null },
  sessionStorage: {
    getItem: (key) => mockSessionStorage.get(key) ?? null,
    setItem: (key, val) => mockSessionStorage.set(key, String(val)),
    removeItem: (key) => mockSessionStorage.delete(key),
  },
  location: { origin: 'http://localhost', reload: () => { reloadCount += 1 } },
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => true,
  setTimeout: (fn) => fn(),
  clearTimeout: () => {},
}
globalThis.sessionStorage = globalThis.window.sessionStorage
globalThis.document = { documentElement: { lang: '' }, addEventListener: () => {}, removeEventListener: () => {} }

const privateImplEntry = path.join(frontendDir, 'src/private-impl/index.ts')
const hasPrivateImpl = existsSync(privateImplEntry)
const localesDir = path.join(frontendDir, 'public/locales')
const localeEntries = existsSync(localesDir)
  ? readdirSync(localesDir)
      .filter((name) => name.endsWith('.csv') && name !== 'template.csv')
      .sort()
      .map((name) => [`/public/locales/${name}`, `/locales/${name}`])
  : []
const localeGlobLiteral = JSON.stringify(Object.fromEntries(localeEntries))

const contractPlugin = {
  name: 'daohua-contract-loader',
  setup(build) {
    if (hasPrivateImpl) {
      build.onResolve({ filter: /^\.\/impl$/ }, (args) => {
        if (args.importer.replace(/\\/g, '/').endsWith('/src/private/index.ts')) {
          return { path: privateImplEntry }
        }
        return undefined
      })
    }
    build.onLoad({ filter: /[\\/]src[\\/]i18n[\\/]index\.ts$/ }, async (args) => {
      let contents = readFileSync(args.path, 'utf8')
      contents = contents.replace(
        /typeof \(import\.meta as any\)\.glob === 'function'\s*\?\s*\(import\.meta as any\)\.glob\([^)]*\)\s*:\s*\{\}/m,
        localeGlobLiteral,
      )
      return { contents, loader: 'ts' }
    })
  },
}

const bundleFile = path.join(tmpdir(), `daohua-frontend-contract-bundle-${process.pid}-${Date.now()}.mjs`)
try {
  await esbuild.build({
    stdin: {
      contents: `
        export { decodePlayerSnapshotDeltaDto, decodePlayerSnapshotDto, SNAPSHOT_SCHEMA_VERSION } from './src/network/snapshot.ts'
        export { encodeJsonEnvelope, decodeEnvelope, decodeJsonPayload, WireMessageType, createRequestId } from './src/network/protocol.ts'
        export { GameClient } from './src/network/gameClient.ts'
        export { COMBAT_TRIGGER_COMPARATORS, COMBAT_TRIGGER_CONDITIONS, COMBAT_TRIGGER_DEPENDENCIES } from './src/game/types.ts'
        export { setSessionAccount } from './src/network/sessionState.ts'
        export { gameLogService } from './src/logging/gameLogService.ts'
        export { parseCsvToMap, LOCALES } from './src/i18n/index.ts'
        export {
          registerBaseAttributeAnchors,
          calculateBaseAttributes,
        } from './src/game/combatConstants.ts'
        export { resolveMarketInstrumentMetadata } from './src/game/marketStore.ts'
        export { resolveItemMetadata, withItemGrade, resolveQueueActionName } from './src/game/ids.ts'
        export { notifyServerVersion, triggerVersionReload, isReloadCircuitBroken, _resetVersionStateForTest } from './src/network/versionManager.ts'
        export { describeCombatTrigger, describeCombatTriggerList, resolveTriggerBuffName } from './src/game/format.ts'
      `,
      resolveDir: frontendDir,
      loader: 'ts',
    },
    absWorkingDir: frontendDir,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    preserveSymlinks: true,
    nodePaths: [path.join(frontendDir, 'node_modules')],
    outfile: bundleFile,
    logLevel: 'silent',
    banner: {
      js: "import { createRequire as __daohuaCreateRequire } from 'node:module'; const require = __daohuaCreateRequire(import.meta.url);",
    },
    define: {
      'import.meta.env.DEV': 'true',
      'import.meta.env.VITE_APP_VERSION': '"dev"',
      'import.meta.env.VITE_API_URL': 'undefined',
      'import.meta.env.VITE_WS_URL': 'undefined',
    },
    plugins: [contractPlugin],
  })
  const mod = await import(pathToFileURL(bundleFile).href)
  const { decodePlayerSnapshotDeltaDto, decodePlayerSnapshotDto, SNAPSHOT_SCHEMA_VERSION } = mod
  const { encodeJsonEnvelope, decodeEnvelope, decodeJsonPayload, WireMessageType, createRequestId } = mod
  const { GameClient } = mod
  const { COMBAT_TRIGGER_COMPARATORS, COMBAT_TRIGGER_CONDITIONS, COMBAT_TRIGGER_DEPENDENCIES } = mod
  const { setSessionAccount } = mod
  if (process.argv[2]) {
    // fixture 文件字节即信封 JSON 原始字节：section data 区间校验按线上字节逐位复算。
    const fixtureBytes = await readFile(process.argv[2])
    const fixture = JSON.parse(fixtureBytes.toString('utf8'))
    const decoded = await decodePlayerSnapshotDto(fixture, fixtureBytes)
    assert.equal(decoded.combat.learnedAbilityIds[0], 'ability.heavy-slash')
    assert.equal(decoded.combat.abilitySlots[0].abilityId, 'ability.heavy-slash')
    assert.equal(decoded.fabao.fabaoEnhancementLevel, 7)
    assert.equal(decoded.fabao.maxFabaoMana, fixture.fabao.maxFabaoMana)
    assert.ok(decoded.combatAttributes.hpRegenPerFiveSeconds > 0)
  }
  if (process.argv[3]) {
    const envelope = decodeEnvelope(new Uint8Array(await readFile(process.argv[3])))
    assert.equal(envelope.messageType, WireMessageType.SocialPresenceDelta)
    assert.equal(envelope.sequence, 9)
    const delta = decodeJsonPayload(envelope)
    assert.equal(delta.baseSequence, 7)
    assert.equal(delta.nearbyPlayers.length, 1)
    assert.equal(delta.nearbyPlayers[0].start, 2)
    assert.equal(delta.nearbyPlayers[0].removeCount, 1)
    assert.equal(delta.nearbyPlayers[0].items[0].displayName, '道友')
    assert.equal(delta.friends, undefined)
  }
  // 角色卡仅公开自动使用栏位配置，不能把普通钱包或离线储备数量当作配装信息公开。
  const cardRequestId = createRequestId()
  const playerCard = { requestId: cardRequestId, playerId: 'player.test', autoUseSlots: [
    { slotIndex: 0, itemId: 'item.qi-gathering-pill', enabled: true, group: 'potion' },
  ] }
  const cardEnvelope = decodeEnvelope(encodeJsonEnvelope(WireMessageType.PlayerCard, cardRequestId, 1, playerCard))
  assert.equal(cardEnvelope.messageType, WireMessageType.PlayerCard)
  const decodedCard = decodeJsonPayload(cardEnvelope)
  assert.deepEqual(Object.keys(decodedCard.autoUseSlots[0]).sort(), ['enabled', 'group', 'itemId', 'slotIndex'])
  assert.deepEqual(decodedCard, playerCard)
  const mailSummary = { unreadCount: 2, claimableCount: 1, forceRedDot: true }
  const mailEnvelope = decodeEnvelope(encodeJsonEnvelope(WireMessageType.MailSummary, createRequestId(), 2, mailSummary))
  assert.equal(mailEnvelope.messageType, WireMessageType.MailSummary)
  assert.deepEqual(decodeJsonPayload(mailEnvelope), mailSummary)
  const checkinSummary = { canClaimToday: true, todayDate: '2026-11-16', dayIndex: 20774, streakDays: 5, totalDays: 12, lastRewardMerit: 33, isBot: false }
  const checkinEnvelope = decodeEnvelope(encodeJsonEnvelope(WireMessageType.CheckinSummary, createRequestId(), 3, checkinSummary))
  assert.equal(checkinEnvelope.messageType, WireMessageType.CheckinSummary)
  assert.deepEqual(decodeJsonPayload(checkinEnvelope), checkinSummary)
  const { parseCsvToMap, LOCALES } = mod
  const { registerBaseAttributeAnchors, calculateBaseAttributes } = mod
  const payload = {
    mapId: 'map.test', nodeId: 'node.test', x: 1, y: 2, edgeProgress: 0,
    locationName: '契约测试节点', cultivationMultiplier: 1.25,
    availableActionIds: ['action.test'], encounterIds: ['encounter.test'],
    npcs: [{ entityId: 'npc.test', name: '测试修士', kind: 'npc', description: '描述', effect: '效果' }],
    buildings: [{ entityId: 'building.test', name: '测试建筑', kind: 'building', description: '', effect: '' }],
    nodeBuildings: [{
      entityId: 'building.player-test', name: '自建建筑', kind: 'building', description: '', effect: '',
      group: 'production', level: 2, targetLevel: 0, buildProgress: 1, materialProgress: 1,
      timeProgress: 1, requiredSeconds: 0, elapsedSeconds: 0,
      activeUsers: 40, capacity: 100, efficiency: 1, materials: [],
    }],
    buildableBuildingIds: ['building.player-test'],
    monsters: [{
      monsterId: 'enemy.test', name: '测试妖兽', level: 2, tier: 1, rank: 'normal',
      budgetCost: 1, maxHitpoints: 10, physicalAttack: 2, armor: 0,
      drops: [{ itemId: 'item.loot', dropChance: 0.5, minQuantity: 1, maxQuantity: 3 }],
    }],
  }
  // data 内嵌 JSON 对象；checksum = 该成员在信封 JSON 中原始字节（JSON.stringify 原文）的 SHA-256。
  const section = {
    section: 'world', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1,
    data: payload, checksum: createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:05Z',
  }
  const current = { playerId: 'player.test', serverTimeUnixSeconds: 1 }
  const delta = { playerId: current.playerId, stateVersion: 2, lastSimulatedAt: '2026-09-14T00:00:05Z', changedSections: [section], displayName: '契约道号' }
  const deltaBytes = Buffer.from(JSON.stringify(delta))
  const patch = await decodePlayerSnapshotDeltaDto(delta, current, deltaBytes)
  // 道号属身份标量而非分段：delta 透传后即时生效（改名无需等待全量快照）。
  assert.equal(patch.name, '契约道号')
  assert.deepEqual(patch.visual, { renderer: 'text', source: '契' })
  assert.deepEqual(patch.world.availableActionIds, payload.availableActionIds)
  assert.deepEqual(patch.world.encounterIds, payload.encounterIds)
  assert.deepEqual(patch.world.npcs, payload.npcs)
  assert.deepEqual(patch.world.buildings, payload.buildings)
  assert.deepEqual(patch.world.nodeBuildings, payload.nodeBuildings)
  assert.deepEqual(patch.world.buildableBuildingIds, payload.buildableBuildingIds)
  // 怪物掉落明细往返：drops 结构化字段（itemId/dropChance/minQuantity/maxQuantity）解码对齐。
  assert.equal(patch.world.monsters[0].drops[0].itemId, 'item.loot')
  assert.equal(patch.world.monsters[0].drops[0].dropChance, 0.5)
  assert.equal(patch.world.monsters[0].drops[0].minQuantity, 1)
  assert.equal(patch.world.monsters[0].drops[0].maxQuantity, 3)
  assert.equal(patch.serverTimeUnixSeconds, Date.parse(delta.lastSimulatedAt) / 1000)
  await assert.rejects(decodePlayerSnapshotDeltaDto({ ...delta, lastSimulatedAt: undefined }, current, deltaBytes), /lastSimulatedAt/)

  // action_queue 轮次累计：服务端逐行下发 completedRepeats（无限循环与单项循环跨轮重置的唯一判据），
  // 解码必须透传，否则进度条按恒 0 比对、跨轮不回绕。
  const queueRow = {
    id: 'aaaaaaaa-0000-0000-0000-000000000001',
    intent: { actionId: 'action.test', repeatCount: -1, targetNodeId: null, parameters: null, pvpEnabled: false },
    actionName: '契约行动', actionType: 'cultivation', status: 1, progressSeconds: 3, durationSeconds: 10,
    remainingRepeats: -1, completedRepeats: 4, executionKind: 'timed',
  }
  const queueData = [queueRow, {
    ...queueRow,
    id: 'aaaaaaaa-0000-0000-0000-000000000002',
    actionType: 'enhancement', actionName: '装备强化', status: 0,
    intent: { actionId: 'enhance.equipment', repeatCount: -1, targetItemId: 'equipment.qingfeng-sword',
      parameters: { batchCount: 10, initialLevel: 0, targetLevel: 7 } },
    enhancementCompletedItems: 2, completedRepeats: 37, enhancementCurrentLevel: 3,
  }]
  const queueSection = {
    section: 'action_queue', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: queueData,
    checksum: createHash('sha256').update(JSON.stringify(queueData), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:05Z',
  }
  const queueDelta = { playerId: current.playerId, stateVersion: 3, lastSimulatedAt: '2026-09-14T00:00:06Z', changedSections: [queueSection] }
  const queuePatch = await decodePlayerSnapshotDeltaDto(queueDelta, current, Buffer.from(JSON.stringify(queueDelta)))
  assert.equal(queuePatch.queue.entries[0].completedRepeats, 4)
  assert.equal(queuePatch.queue.entries[0].remainingRepeats, -1)
  assert.match(mod.resolveQueueActionName(queuePatch.queue.entries[1]), /2\/10/, '批量强化进度按达标件数，而非尝试次数或当前等级')
  assert.equal(queuePatch.queueEntriesUpdated, true, '含 action_queue 分段时必须标记 queueEntriesUpdated = true')

  // settings 分段复活时机策略：服务端 System.Text.Json 把 CombatRespawnPolicy 序列化为枚举序号，
  // 解码必须同时容忍数字与字符串两种形态，且观察对象只在「指定队友存活」下保留。
  const respawnPatchFor = async (policyValue, stateVersion) => {
    const data = { settings: { autoUseSlots: [], respawnPolicy: policyValue, respawnTargetPlayerId: '11111111-1111-1111-1111-111111111111' }, presence: 1 }
    const body = {
      playerId: current.playerId, stateVersion, lastSimulatedAt: '2026-09-14T00:00:06Z',
      changedSections: [{
        section: 'settings', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data,
        checksum: createHash('sha256').update(JSON.stringify(data), 'utf8').digest('hex'),
        updatedAt: '2026-09-14T00:00:06Z',
      }],
    }
    return decodePlayerSnapshotDeltaDto(body, current, Buffer.from(JSON.stringify(body)))
  }
  const ordinalPatch = await respawnPatchFor(2, 6)
  assert.equal(ordinalPatch.respawnPolicy, 'target-ally-alive', '枚举序号 2 必须解码为指定队友存活')
  assert.equal(ordinalPatch.respawnTargetPlayerId, '11111111-1111-1111-1111-111111111111')
  assert.equal(ordinalPatch.queueEntriesUpdated, false, '仅 settings 分段且暂停状态未变时不得重锚队列时钟')
  const stringPatch = await respawnPatchFor('all-allies-ready', 7)
  assert.equal(stringPatch.respawnPolicy, 'all-allies-ready', '字符串形态必须同样可解码')
  assert.equal(stringPatch.respawnTargetPlayerId, null, '非指定队友存活策略必须丢弃观察对象')
  const pausedData = { settings: { autoUseSlots: [], queuePaused: true }, presence: 1 }
  const pausedBody = {
    playerId: current.playerId, stateVersion: 8, lastSimulatedAt: '2026-09-14T00:00:07Z',
    changedSections: [{
      section: 'settings', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: pausedData,
      checksum: createHash('sha256').update(JSON.stringify(pausedData), 'utf8').digest('hex'),
      updatedAt: '2026-09-14T00:00:07Z',
    }],
  }
  const pausedPatch = await decodePlayerSnapshotDeltaDto(pausedBody, current, Buffer.from(JSON.stringify(pausedBody)))
  assert.equal(pausedPatch.queueEntriesUpdated, true, 'queuePaused 变更时必须重锚队列时钟')

  // 真实坏帧计数：坏 JSON 计入失败，合法 Pong 不清零；完整业务 payload 成功应用后恢复。
  setSessionAccount({ accountId: 'account.test', playerId: 'player.test', account: 'account.test', name: '契约测试' })
  const client = new GameClient()
  const socket = { readyState: 1 }
  Object.assign(client, {
    disposed: false, socket, sessionGeneration: 7, playerId: 'player.test', account: 'account.test', sequenceId: 0,
    lastServerSequence: 0, parseFailureCount: 0, parseFailureWindowStart: 0, parseFailureResynced: false,
  })
  await client.handleMessage(encodeJsonEnvelope(WireMessageType.Pong, createRequestId(), 1, {}), socket, 7, 'player.test')
  assert.equal(client.parseFailureCount, 0)
  await client.handleMessage(new TextEncoder().encode('{bad-json').buffer, socket, 7, 'player.test')
  assert.equal(client.parseFailureCount, 1)
  await client.handleMessage(encodeJsonEnvelope(WireMessageType.LogBatch, createRequestId(), 2, { events: [] }), socket, 7, 'player.test')
  assert.equal(client.parseFailureCount, 0)

  // 旧 socket 的延迟 Blob 解码完成后必须被世代校验拦截，不能写入新会话。
  let releaseDelayedBlob
  const oldLogBytes = encodeJsonEnvelope(WireMessageType.LogBatch, createRequestId(), 3, {
    streamId: 'old-log-stream',
    events: [{ sequence: 40, timestampUnixMilliseconds: 1000, template: '旧流晚到', count: 40, channel: 'system' }],
  })
  const delayedBlob = new Blob([oldLogBytes])
  delayedBlob.arrayBuffer = () => new Promise(resolve => { releaseDelayedBlob = resolve })
  const delayed = client.handleMessage(delayedBlob, socket, 7, 'player.test')
  const replacementSocket = { readyState: 1 }
  client.socket = replacementSocket
  client.sessionGeneration = 8
  client.lastServerSequence = 0
  const newLog = { sequence: 2, timestampUnixMilliseconds: 2000, template: '新缓冲日志', count: 2, channel: 'system' }
  const newLogBatch = { streamId: 'new-log-stream', events: [newLog] }
  await client.handleMessage(encodeJsonEnvelope(WireMessageType.LogBatch, createRequestId(), 1, newLogBatch), replacementSocket, 8, 'player.test')
  releaseDelayedBlob(oldLogBytes)
  await delayed
  assert.equal(client.parseFailureCount, 0)
  let logEntries = mod.gameLogService.getSnapshot().latest
  assert.deepEqual(logEntries.map(entry => [entry.streamId, entry.sequence, entry.count]), [['new-log-stream', 2, 2]])
  assert.ok(logEntries[0].id.includes('new-log-stream'), '日志唯一键必须保留流标识')
  await client.handleMessage(encodeJsonEnvelope(WireMessageType.LogBatch, createRequestId(), 2, newLogBatch), replacementSocket, 8, 'player.test')
  assert.equal(mod.gameLogService.getSnapshot().latest[0].count, 2, '同流累计回放不增加计数')
  await client.handleMessage(encodeJsonEnvelope(WireMessageType.LogBatch, createRequestId(), 3, {
    events: [{ ...newLog, streamId: 'new-log-stream' }, { ...newLog, streamId: 'restarted-log-stream', sequence: 1, count: 1 }],
  }), replacementSocket, 8, 'player.test')
  logEntries = mod.gameLogService.getSnapshot().latest
  assert.deepEqual(logEntries.map(entry => [entry.streamId, entry.count]), [['new-log-stream', 2], ['restarted-log-stream', 1]])
  if (process.argv[4]) {
    const bytes = new Uint8Array(await readFile(process.argv[4]))
    const envelope = decodeEnvelope(bytes)
    assert.equal(envelope.messageType, WireMessageType.LogBatch)
    const batch = decodeJsonPayload(envelope)
    assert.equal(batch.streamId, 'fixture-stream')
    assert.ok(batch.events.every(event => !Object.hasOwn(event, 'streamId')))
    await client.handleMessage(bytes.buffer, replacementSocket, 8, 'player.test')
    await client.handleMessage(encodeJsonEnvelope(WireMessageType.LogBatch, createRequestId(), 5, batch),
      replacementSocket, 8, 'player.test')
    const replay = mod.gameLogService.getSnapshot().latest.filter(entry => entry.streamId === 'fixture-stream')
    assert.deepEqual(replay.map(entry => [entry.sequence, entry.count, entry.channel]), [[2, 2, 'system'], [3, 1, 'combat']])
  }

  // 命令回执增量形态：snapshotForm=delta 时 changedSections 位于 snapshot 成员内，
  // data 字节区间按同一校验和口径复算（与服务端 CommandResultDto 内嵌结构一致）。
  const receipt = {
    requestId: 'req-1', succeeded: true, code: 'OK', message: '', stateVersion: 2,
    snapshotForm: 'delta', snapshot: delta,
  }
  const receiptBytes = Buffer.from(JSON.stringify(receipt))
  const receiptPatch = await decodePlayerSnapshotDeltaDto(receipt.snapshot, current, receiptBytes, ['snapshot', 'changedSections'])
  assert.equal(receiptPatch.world.nodeId, payload.nodeId)
  assert.equal(receiptPatch.version, receipt.stateVersion)
  assert.deepEqual(parseCsvToMap('key,zh_source,translation\ncommon.confirm,确认,"Confirm, now"\ncommon.cancel,取消,\n'), { 'common.confirm': 'Confirm, now' })
  assert.throws(() => parseCsvToMap('key,translation\ncommon.confirm,"broken"suffix'), /分隔符/)
  assert.ok(!LOCALES.includes('template'))
  const anchor = { level: 1, hp: 100, mp: 50, ad: 10, ap: 5, armor: 10, mr: 0, acc: 1, eva: 1, crit: 1, cavoid: 1, breakPt: 1, parry: 1, hpRegen: 7.25, mpRegen: 0.125 }
  registerBaseAttributeAnchors([anchor, { ...anchor, level: 3, hp: 1000, hpRegen: 8.25 }])
  const pool = calculateBaseAttributes(0, 2)
  assert.equal(pool.baseHpRegen, 8, "回复锚点插值 7.75 后取整")
  assert.equal(pool.baseMpRegen, 0, "独立灵力回复 0.125 取整为零")
  const { resolveMarketInstrumentMetadata } = mod
  const { resolveItemMetadata: resolveItemMeta, withItemGrade: withGrade } = mod
  const t2Weapon = {
    itemId: 'equipment.zhansha-blade',
    name: '斩煞刀',
    category: 'equipment',
    subCategory: 'weapon',
    tier: 2,
    sellPrice: 50,
    equipmentDefinition: { equipmentId: 'equipment.zhansha-blade', name: '斩煞刀', slot: 'weapon', tier: 2, level: 18 },
  }
  const marketMeta = resolveMarketInstrumentMetadata(t2Weapon)
  assert.equal(marketMeta.tier, 2, '坊市标的 tier 必须保留原始等阶')
  assert.equal(marketMeta.level, 18, '坊市标的 level 必须直读装备显式等级 Lv.18，不得错误显示为 T 级')
  assert.equal(marketMeta.rarity, 'yellow', 'T2 标的稀有度必须为黄品 (yellow)')
  const bagMeta = withGrade(resolveItemMeta(t2Weapon.itemId) ?? { label: t2Weapon.name, glyph: '·', tone: 'gold', category: 'weapon', rarity: 'mundane', rarityLabel: '', description: '' }, 2)
  assert.equal(marketMeta.level, bagMeta.level, '坊市标的等级必须与背包等级完全对齐')
  const level18Meta = withGrade(resolveItemMeta(t2Weapon.itemId), 18)
  assert.equal(level18Meta.level, 18, 'withItemGrade 传入 level 18 时必须能反推等阶并保留 Lv.18')
  assert.equal(level18Meta.rarity, 'yellow', 'withItemGrade 传入 level 18 时稀有度必须为 yellow')
  const explicitLv1WithT2Grade = withGrade(resolveItemMeta('equipment.pishan-blade'), 2)
  assert.equal(explicitLv1WithT2Grade.rarity, 'yellow', 'withItemGrade 调整等阶为 2 时稀有度应切换为 yellow')
  assert.equal(explicitLv1WithT2Grade.level, 1, '已移除等阶换算等级：withItemGrade 仅调整等阶品质，不得用 tier 覆盖装备本身显式 level')
  // 版本更新感知与防死循环熔断断言
  const { notifyServerVersion, triggerVersionReload, isReloadCircuitBroken, _resetVersionStateForTest } = mod
  _resetVersionStateForTest()
  notifyServerVersion('v1.0.0')
  assert.equal(reloadCount, 0, '首次通知建立基线不应触发刷新')
  notifyServerVersion('v1.0.0')
  assert.equal(reloadCount, 0, '相同版本不应触发刷新')
  notifyServerVersion('v1.0.1')
  assert.equal(reloadCount, 1, '会话版本漂移应触发一次刷新')
  // 测试熔断机制（模拟下一次载入后再次触发重试）
  _resetVersionStateForTest()
  triggerVersionReload('v1.0.1', '测试再次重试')
  assert.equal(reloadCount, 2, '第二次重试仍放行')
  assert.equal(isReloadCircuitBroken('v1.0.1'), true, '达到 2 次后必须标记为熔断状态')
  _resetVersionStateForTest()
  triggerVersionReload('v1.0.1', '超限重试')
  assert.equal(reloadCount, 2, '熔断后绝对不可再次调用 reload 造成死循环')
  _resetVersionStateForTest()

  // 触发条件格式化断言：状态层数必须正确注入具体状态名称，且句式为自然语言“当...时”
  const { describeCombatTrigger, describeCombatTriggerList, resolveTriggerBuffName } = mod
  assert.equal(resolveTriggerBuffName('buff.spirit-tea'), '凝神茶', 'Buff ID 必须解析为凝神茶')
  assert.equal(resolveTriggerBuffName('buff.qi-gathering'), '引气', 'Buff ID 必须解析为引气')
  assert.equal(resolveTriggerBuffName('buff.zhixue'), '止血散', 'Buff ID 必须解析为止血散')

  const buffTrigger = {
    dependency: 'target-enemy',
    condition: 'buff-stacks',
    buffId: 'buff.spirit-tea',
    comparator: 'greater-than',
    value: 0,
  }
  const buffSummary = describeCombatTrigger(buffTrigger)
  assert.equal(buffSummary, '当 目标 的 凝神茶 状态层数 大于 0 时', '状态层数条件必须包含具体Buff名称并以自然语言呈现')

  const hpTrigger = {
    dependency: 'self',
    condition: 'current-hp-percentage',
    comparator: 'less-than-equal',
    value: 50,
  }
  const hpSummary = describeCombatTrigger(hpTrigger)
  assert.equal(hpSummary, '当 自身 的 生命百分比 小于等于 50% 时', '生命百分比条件必须以自然语言呈现')

  const castRemTrigger = {
    dependency: 'target-enemy',
    condition: 'casting-remaining-seconds',
    comparator: 'less-than-equal',
    value: 1.5,
    logic: 'or',
  }
  assert.equal(describeCombatTrigger(castRemTrigger), '当 目标 的 剩余读条时间 小于等于 1.5秒 时', '剩余读条时间条件必须以自然语言呈现')
  assert.equal(
    describeCombatTriggerList([hpTrigger, castRemTrigger, buffTrigger]),
    '当 自身 的 生命百分比 小于等于 50% 时 或 (当 目标 的 剩余读条时间 小于等于 1.5秒 时 且 当 目标 的 凝神茶 状态层数 大于 0 时)',
    '多条件混合 AND/OR 列表总览必须按优先级加括号展示',
  )

  // 触发条件解码白名单门禁：服务端接受的词表项必须全部可解码，否则可配置即整帧抛错自锁断连。
  // 覆盖 equal 比较、集合对象（ally/enemy）与群体聚合条件（alive-count/dead-count）。
  const triggerLoadout = {
    coreAttributes: {
      staminaLevel: 1, meridiansLevel: 1, attackLevel: 1, boneLevel: 1, agilityLevel: 1, consciousnessLevel: 1,
      staminaExp: 0, meridiansExp: 0, attackExp: 0, boneExp: 0, agilityExp: 0, consciousnessExp: 0,
    },
    abilitySlots: [], equipment: [], learnedAbilityIds: [],
    abilityExperiences: {}, techniqueExperiences: {},
    abilityTriggers: {
      'ability.test': [{ dependency: 'self', condition: 'current-hp', comparator: 'equal', value: 100 }],
      'ability.observe': [{ dependency: 'target-enemy', condition: 'casting-ability', comparator: 'is-inactive-hold-basic', abilityId: 'ability.tiangang-duanyue' }],
    },
    consumableTriggers: {
      'item.zhixue-powder': [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 35 }],
      'item.shunqi-pill': [],
      'item.casting-pill': [
        { dependency: 'self', condition: 'casting-ability', comparator: 'is-active', abilityId: 'ability.tiangang-duanyue' },
        { dependency: 'target-enemy', condition: 'casting-remaining-seconds', comparator: 'less-than-equal', value: 1.5, logic: 'or' },
      ],
    },
    presets: [{
      id: '00000000-0000-0000-0000-000000000001',
      name: '开场',
      config: {
        fabaoItemId: 'item.fabao-fantianyin', fabaoEnhancementLevel: 7, jindanThreshold: 45, fabaoThreshold: 75, fabaoEnabled: false,
        equipment: [{ slot: 'weapon', itemId: 'equipment.test', enhancementLevel: 2 }],
        abilitySlots: [null, 'ability.test'],
        traitIds: ['trait.test'],
        autoUseSlots: [{ actionType: 'combat', group: 'potion', slotIndex: 0, itemId: 'item.zhixue-powder', quantity: 1, enabled: true }],
        abilityTriggers: { 'ability.test': [], 'ability.observe': [{ dependency: 'target-enemy', condition: 'casting-ability', comparator: 'is-inactive-hold-basic', abilityId: 'ability.tiangang-duanyue', value: 0 }] },
      },
    }],
  }
  const triggerSection = {
    section: 'loadout', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: triggerLoadout,
    checksum: createHash('sha256').update(JSON.stringify(triggerLoadout), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:07Z',
  }
  const triggerDelta = { playerId: current.playerId, stateVersion: 4, lastSimulatedAt: '2026-09-14T00:00:07Z', changedSections: [triggerSection] }
  const triggerPatch = await decodePlayerSnapshotDeltaDto(triggerDelta, current, Buffer.from(JSON.stringify(triggerDelta)))
  const preset = triggerPatch.combat.presets[0].config
  assert.equal(preset.fabaoItemId, 'item.fabao-fantianyin')
  assert.equal(preset.fabaoEnhancementLevel, 7)
  assert.equal(preset.jindanThreshold, 45)
  assert.equal(preset.fabaoThreshold, 75)
  assert.equal(preset.fabaoEnabled, false)
  assert.equal(triggerPatch.combat.abilityTriggers['ability.test'][0].comparator, 'equal', 'equal 比较必须可解码')
  const observe = triggerPatch.combat.abilityTriggers['ability.observe'][0]
  assert.equal(observe.comparator, 'is-inactive-hold-basic')
  assert.equal(observe.abilityId, 'ability.tiangang-duanyue')
  assert.equal(observe.value, 0, '布尔读条条件不要求数值阈值')
  assert.equal(triggerPatch.combat.presets[0].config.abilityTriggers['ability.observe'][0].abilityId, observe.abilityId)
  assert.equal(triggerPatch.combat.consumableTriggers['item.casting-pill'][0].dependency, 'self')
  assert.equal(triggerPatch.combat.consumableTriggers['item.casting-pill'][0].abilityId, observe.abilityId)
  assert.equal(triggerPatch.combat.consumableTriggers['item.casting-pill'][1].condition, 'casting-remaining-seconds')
  assert.equal(triggerPatch.combat.consumableTriggers['item.casting-pill'][1].logic, 'or')
  assert.equal(triggerPatch.combat.consumableTriggers['item.casting-pill'][1].value, 1.5)
  assert.deepEqual(triggerPatch.combat.presets[0].config.abilityTriggers['ability.test'], [], '配装无条件覆盖不得影响身上条件')
  assert.equal(triggerPatch.combat.presets[0].config.equipment[0].enhancementLevel, 2, '配装保留精确强化变体')
  assert.equal(triggerPatch.combat.presets[0].config.autoUseSlots[0].group, 'potion', '配装保留消耗品栏域')
  assert.deepEqual(triggerPatch.combat.equipment, [], '预设装备不得混入当前穿戴')
  assert.equal(triggerPatch.combat.consumableTriggers['item.zhixue-powder'][0].condition, 'current-hp-percentage', '消耗品条件必须走 consumableTriggers 通道解码')
  // 空数组是「显式无条件」的载体，必须原样保留而不是被折叠成键缺失。
  assert.deepEqual(triggerPatch.combat.consumableTriggers['item.shunqi-pill'], [], '空条件数组必须原样保留')
  // 集合对象与群体聚合条件同样必须可解码（服务端求值器已支持，前端不得缺白名单）。
  const setTrigger = { ...triggerLoadout, abilityTriggers: {
    'ability.test': [{ dependency: 'enemy', condition: 'alive-count', comparator: 'greater-than-equal', value: 2 }],
  } }
  const setSection = {
    section: 'loadout', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: setTrigger,
    checksum: createHash('sha256').update(JSON.stringify(setTrigger), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:08Z',
  }
  const setDelta = { playerId: current.playerId, stateVersion: 5, lastSimulatedAt: '2026-09-14T00:00:08Z', changedSections: [setSection] }
  const setPatch = await decodePlayerSnapshotDeltaDto(setDelta, current, Buffer.from(JSON.stringify(setDelta)))
  assert.equal(setPatch.combat.abilityTriggers['ability.test'][0].dependency, 'enemy', '集合对象依赖必须可解码')
  assert.equal(setPatch.combat.abilityTriggers['ability.test'][0].condition, 'alive-count', '群体聚合条件必须可解码')
  // 验证全部战斗触发条件依赖目标、判定类型与比较符均可成功反序列化解码，彻底杜绝单边遗漏抛「枚举无效」
  const allDepsTriggers = COMBAT_TRIGGER_DEPENDENCIES.map(dep => ({
    dependency: dep, condition: 'current-hp', comparator: 'greater-than-equal', value: 10,
  }))
  const allCondsTriggers = COMBAT_TRIGGER_CONDITIONS.map(cond => cond === 'casting-ability'
    ? { dependency: 'self', condition: cond, comparator: 'is-active', abilityId: 'ability.tiangang-duanyue' } : ({
    dependency: 'self', condition: cond, comparator: cond.startsWith('is-') || cond.startsWith('has-') ? 'is-active' : 'greater-than-equal', value: 1, buffId: 'buff.zhixue',
  }))
  const allCompsTriggers = COMBAT_TRIGGER_COMPARATORS.map(comp => ({
    dependency: 'self', condition: 'current-hp', comparator: comp, value: 50,
  }))
  const fullTriggersLoadout = { ...triggerLoadout, abilityTriggers: {
    'ability.deps': allDepsTriggers,
    'ability.conds': allCondsTriggers,
    'ability.comps': allCompsTriggers,
  } }
  const fullTriggerSection = {
    section: 'loadout', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: fullTriggersLoadout,
    checksum: createHash('sha256').update(JSON.stringify(fullTriggersLoadout), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:09Z',
  }
  const fullTriggerDelta = { playerId: current.playerId, stateVersion: 8, lastSimulatedAt: '2026-09-14T00:00:09Z', changedSections: [fullTriggerSection] }
  const fullTriggerPatch = await decodePlayerSnapshotDeltaDto(fullTriggerDelta, current, Buffer.from(JSON.stringify(fullTriggerDelta)))
  assert.equal(fullTriggerPatch.combat.abilityTriggers['ability.deps'].length, COMBAT_TRIGGER_DEPENDENCIES.length, '全部 trigger.dependency 必须可解码')
  assert.equal(fullTriggerPatch.combat.abilityTriggers['ability.conds'].length, COMBAT_TRIGGER_CONDITIONS.length, '全部 trigger.condition 必须可解码')
  assert.equal(fullTriggerPatch.combat.abilityTriggers['ability.comps'].length, COMBAT_TRIGGER_COMPARATORS.length, '全部 trigger.comparator 必须可解码')
  // buffs 分段与负值效果通道（碎罡 resistancePoints = -400 等破防/减益 Buff）：
  // 效果通道载荷允许负值，解码不得因负数抛「必须是有限且不小于 0 的数值」。
  const suiGangBuffsPayload = [
    {
      buffId: 'buff.sui-gang',
      name: '碎罡',
      stacks: 1,
      expiresAtUnixSeconds: 1726272020,
      sourceItemId: null,
      effects: [{ channel: 'resistancePoints', value: -400 }],
      statRatios: null,
    },
  ]
  const buffsSection = {
    section: 'buffs', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: suiGangBuffsPayload,
    checksum: createHash('sha256').update(JSON.stringify(suiGangBuffsPayload), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:10Z',
  }
  const buffsDelta = { playerId: current.playerId, stateVersion: 9, lastSimulatedAt: '2026-09-14T00:00:10Z', changedSections: [buffsSection] }
  const buffsPatch = await decodePlayerSnapshotDeltaDto(buffsDelta, current, Buffer.from(JSON.stringify(buffsDelta)))
  assert.equal(buffsPatch.buffs.length, 1, 'buffs 分段中碎罡状态必须正常解码')
  assert.equal(buffsPatch.buffs[0].effects[0].value, -400, '负值效果载荷必须完整保留')

  // 战斗行动队列与 expedition.playerBuffs 负值效果通道（用户真实报错还原）：
  // 释放《碎罡》后，战内 Buff playerBuffs 携带 resistancePoints: -400，必须平滑解码。
  const expeditionQueueRow = {
    id: 'aaaaaaaa-0000-0000-0000-000000000002',
    intent: { actionId: 'combat.sweep-twilight-valley', repeatCount: -1, targetNodeId: null, parameters: null, pvpEnabled: false },
    actionName: '扫荡暮霞谷', actionType: 'combat', status: 1, progressSeconds: 5, durationSeconds: 60,
    remainingRepeats: -1, completedRepeats: 0, executionKind: 'combat-encounter',
    expedition: {
      phase: 'combat', phaseElapsedSeconds: 5, phaseDurationSeconds: 0,
      playerHitpoints: 80, playerManapoints: 30, seed: 42,
      battleElapsedSeconds: 5, playerNextAttackAtSeconds: 6, playerAttackCount: 3, playerThreat: 10,
      waveNumber: 1, outcome: 0, enemies: [], encounterId: 'encounter.twilight-valley',
      playerBuffs: [
        {
          buffId: 'buff.sui-gang',
          name: '碎罡',
          stacks: 1,
          expiresAtSeconds: 25,
          effects: [{ channel: 'resistancePoints', value: -400 }],
        },
      ],
    },
  }
  const expeditionQueueSection = {
    section: 'action_queue', schemaVersion: SNAPSHOT_SCHEMA_VERSION, sectionVersion: 1, data: [expeditionQueueRow],
    checksum: createHash('sha256').update(JSON.stringify([expeditionQueueRow]), 'utf8').digest('hex'),
    updatedAt: '2026-09-14T00:00:11Z',
  }
  const expeditionQueueDelta = { playerId: current.playerId, stateVersion: 10, lastSimulatedAt: '2026-09-14T00:00:11Z', changedSections: [expeditionQueueSection] }
  const expeditionQueuePatch = await decodePlayerSnapshotDeltaDto(expeditionQueueDelta, current, Buffer.from(JSON.stringify(expeditionQueueDelta)))
  assert.equal(expeditionQueuePatch.queue.entries[0].expedition.playerBuffs[0].buffId, 'buff.sui-gang')
  assert.equal(expeditionQueuePatch.queue.entries[0].expedition.playerBuffs[0].effects[0].value, -400, '战内 playerBuffs 负值效果载荷必须完整保留')

  console.log('前端契约通过：世界实体、增量时刻、CSV 空翻译、配置回复点数、坊市标的等级与背包对齐、版本感知防环与触发条件自然语言格式化门禁通过。')
} finally {
  await rm(bundleFile, { force: true })
}
