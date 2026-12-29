import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

// 真实前端 Store、解码器和 GameClient；仅替代浏览器时钟、HTTP 与 WebSocket 传输。
const extensionUrl = new URL('../private-impl/sessionFixture.mjs', import.meta.url)
const extension = existsSync(extensionUrl) ? await import(extensionUrl) : null
const modules = {
  account: ['useAccountStore'],
  apiClient: ['fetchGameCatalog', 'getCatalogFingerprint', 'fetchMarketBook', 'fetchMarketVariants', 'fetchMarketOrders',
    'fetchAuctionLots', 'fetchAuctionMine', 'fetchGuideList', 'fetchGuideDetail', 'fetchMailList', 'fetchMailSummary',
    'fetchMailDetail', 'markMailRead', 'claimMailAttachments', 'claimAllMailAttachments', 'deleteMail', 'deleteReadMails'],
  gameClient: ['gameClient'],
  protocol: ['WireMessageType', 'UnknownWireMessageTypeError', 'createRequestId', 'encodeJsonEnvelope', 'decodeEnvelope'],
  sessionState: ['setSessionAccount', 'getSessionAccount', 'getSessionGeneration'],
  snapshot: ['SNAPSHOT_SCHEMA_VERSION', 'decodePlayerSnapshotDto'],
  versionManager: ['formatDisplayVersion', '_resetVersionStateForTest'],
}
const stores = ['game', 'social', 'mail', 'checkin', 'avatar', 'market'].map(name => `export * from '../game/${name}Store'`)
const { outputFiles: [bundle] } = await build({
  plugins: extension ? [extension.plugin] : [],
  preserveSymlinks: true,
  stdin: {
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    contents: [
      ...Object.entries(modules).map(([file, names]) => `export { ${names.join(', ')} } from './${file}'`),
      ...stores,
      `export { watchDailyReset } from '../game/dailyReset'`,
      `export { useUiStore } from '../uiStore'`,
      extension?.exports ?? '',
      `export { ANTI_MULTI_CLOSE_NOTICE_KEYS } from '../private/stub'`,
    ].join('\n'),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
  logOverride: { 'empty-import-meta': 'silent' },
  define: {
    'import.meta.env.DEV': 'true',
    'import.meta.env.VITE_APP_VERSION': '"dev"',
    'import.meta.env.VITE_WS_URL': 'undefined',
    'import.meta.env.VITE_API_URL': 'undefined',
  },
})
const compiled = { exports: {} }
new Function('require', 'module', 'exports', bundle.text)(createRequire(import.meta.url), compiled, compiled.exports)
const {
  useAccountStore, useGameStore, shallowEqualTriggerMap, useSocialStore, useMailStore, useCheckinStore, useAvatarStore, useMarketStore,
  ANTI_MULTI_CLOSE_NOTICE_KEYS,
  fetchMarketBook, fetchMarketVariants, fetchMarketOrders, fetchAuctionLots, fetchAuctionMine, fetchGuideList, fetchGuideDetail,
  fetchMailList, fetchMailSummary,
  fetchMailDetail, markMailRead, claimMailAttachments, claimAllMailAttachments, deleteMail, deleteReadMails,
  watchDailyReset, watchOpenMailList, useUiStore, getChinaDayIndex,
  fetchGameCatalog, getCatalogFingerprint, gameClient, WireMessageType: Wire, UnknownWireMessageTypeError, createRequestId, encodeJsonEnvelope, decodeEnvelope,
  setSessionAccount, getSessionAccount, getSessionGeneration, SNAPSHOT_SCHEMA_VERSION, decodePlayerSnapshotDto,
  formatDisplayVersion, _resetVersionStateForTest,
} = compiled.exports

const now = '2026-11-17T15:00:00.000Z'
const account = (name = 'a') => ({ account: name, accountId: `acct.${name}`, playerId: `player.${name}`, name })
const authDto = name => ({ ...account(name), displayName: name })
const hash = text => createHash('sha256').update(text).digest('hex')
const json = (body, status = 200) => Response.json(body, { status })
function deferred() {
  let resolve
  const promise = new Promise(res => { resolve = res })
  return { promise, resolve }
}

function setup(t, fetch = async input => assert.fail(`未预期 HTTP 请求：${input}`)) {
  const previous = { window: globalThis.window, document: globalThis.document, WebSocket: globalThis.WebSocket, fetch: globalThis.fetch }
  let id = 0
  let elapsed = 0
  t.mock.method(Date, 'now', () => Date.parse(now) + elapsed)
  t.mock.method(performance, 'now', () => elapsed)
  const random = t.mock.method(Math, 'random', () => 0)
  const timers = new Map()
  const sockets = []
  const data = new Map()
  const setTimeout = (fn, delay) => { timers.set(++id, { fn, delay }); return id }
  const clearTimeout = id => timers.delete(id)
  globalThis.window = {
    location: { origin: 'http://localhost', protocol: 'http:', host: 'localhost' },
    screen: { width: 500, height: 500, colorDepth: 24 },
    localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, val) => data.set(key, val), removeItem: key => data.delete(key) },
    setTimeout, clearTimeout, setInterval: () => ++id, clearInterval: clearTimeout,
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  }
  globalThis.document = {
    visibilityState: 'hidden', cookie: '', createElement: () => ({ getContext: () => null }),
    addEventListener() {}, removeEventListener() {},
  }
  globalThis.fetch = fetch
  globalThis.WebSocket = class Socket extends EventTarget {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSED = 3
    readyState = 0
    sent = []
    sequence = 0
    constructor(url) { super(); assert.equal(url, 'ws://localhost/ws'); sockets.push(this) }
    send(data) {
      const envelope = decodeEnvelope(new Uint8Array(data))
      this.sent.push(envelope)
      this.dispatchEvent(Object.assign(new Event('sent'), { envelope }))
    }
    accept() { this.readyState = 1 }
    close(code = 1006) { this.readyState = 3; this.dispatchEvent(Object.assign(new Event('close'), { code })) }
    deliver(type, body, requestId = createRequestId()) {
      const data = encodeJsonEnvelope(type, requestId, ++this.sequence, body)
      this.dispatchEvent(new MessageEvent('message', { data }))
      return gameClient.messageChain
    }
    sendHello() {
      const result = new Promise(resolve => {
        const listener = ({ envelope }) => {
          if (envelope.messageType !== Wire.Hello) return
          this.removeEventListener('sent', listener)
          resolve(envelope)
        }
        this.addEventListener('sent', listener)
      })
      this.accept()
      this.dispatchEvent(new Event('open'))
      return result
    }
    async hello(gameDataFingerprint = 'test') {
      this.accept()
      await this.deliver(Wire.HelloAck, { protocolVersion: 1, serverVersion: 'dev', gameDataFingerprint, serverSequence: this.sequence + 1 })
    }
  }
  useAccountStore.setState({ currentAccount: null, sessionChecked: false, logoutState: 'idle', savedAccounts: [] })
  const reset = () => {
    gameClient.dispose()
    useGameStore.getState().resetGameStore()
    useMailStore.getState().reset()
    useCheckinStore.getState().reset()
    useMarketStore.getState().setNpcOfferBadgeCount(0)
  }
  reset()
  t.after(() => { reset(); setSessionAccount(null); Object.assign(globalThis, previous) })
  return {
    sockets,
    random,
    login(name = 'a') {
      reset()
      setSessionAccount(account(name))
      gameClient.connect()
      return sockets.at(-1)
    },
    advance(ms) { elapsed += ms },
    timerCount(delay) { return [...timers.values()].filter(timer => timer.delay === delay).length },
    fire(delay) {
      const entry = [...timers].find(([, value]) => value.delay === delay)
      assert.ok(entry, `缺少 ${delay} ms 定时器`)
      elapsed += delay
      timers.delete(entry[0]); entry[1].fn()
      return sockets.at(-1)
    },
    pendingRetries: () => [...timers.values()].filter(({ delay }) => delay >= 500 && delay <= 8000).length,
  }
}

function section(section, data, schemaVersion = SNAPSHOT_SCHEMA_VERSION) {
  return { section, data, schemaVersion, sectionVersion: 1, updatedAt: now, checksum: hash(JSON.stringify(data)) }
}
function snapshot(playerId, stateVersion = 5, schemaVersion = SNAPSHOT_SCHEMA_VERSION) {
  const attrs = Object.fromEntries(`
    maxHitpoints maxManapoints physicalAttack spellAttack armor magicResistance accuracy evasion critical criticalResistance
    criticalDamagePoints breakPower parryResolve hpRegenPerFiveSeconds mpRegenPerFiveSeconds attackIntervalMilliseconds
    physicalDamageBonusPoints spellDamageBonusPoints metalDamageBonusPoints woodDamageBonusPoints waterDamageBonusPoints
    fireDamageBonusPoints earthDamageBonusPoints totalDamageBonusPoints basicAttackBonusPoints skillBonusPoints
    talismanDamageBonusPoints formationDamageBonusPoints
    physicalDamageReductionPoints spellDamageReductionPoints metalDamageReductionPoints woodDamageReductionPoints
    waterDamageReductionPoints fireDamageReductionPoints earthDamageReductionPoints damageAbsorptionPoints
    fixedDamageBonus fixedDamageReduction fixedPhysicalDamageBonus fixedPhysicalDamageReduction fixedSpellDamageBonus fixedSpellDamageReduction attackSpeedPoints
    actionSpeedPoints cooldownReductionPoints threatBonusPoints cultivationExpBonusPoints combatExpBonusPoints
    hpDrainPoints mpDrainPoints damageReflectPoints healingBonusPoints
  `.trim().split(/\s+/).map(key => [key, 1]))
  const sections = [
    section('progression', { realmLevel: 1 }),
    section('world', { availableActionIds: [], encounterIds: [], npcs: [], buildings: [], nodeBuildings: [], monsters: [] }),
    section('combat', {
      attributes: attrs, resources: { hitpoints: 100, manapoints: 100, maxHitpoints: 100, maxManapoints: 100 },
      skills: { castRemainingMilliseconds: 0, cooldowns: {} },
    }),
    section('settings', { settings: { avatar: 'default', loopEnabled: false, autoTravelEnabled: false, queuePaused: false, autoUseSlots: [] }, presence: 1 }),
    section('loadout', {
      coreAttributes: { staminaLevel: 1, meridiansLevel: 1, attackLevel: 1, boneLevel: 1, agilityLevel: 1, consciousnessLevel: 1 },
      equipment: [], abilitySlots: [], learnedAbilityIds: [],
    }),
    section('buffs', []), section('action_queue', []), section('duel', { encounterCharges: 0, cooldownUntilUnixSeconds: 0 }),
  ]
  const headChecksum = hash([...sections].sort((a, b) => a.section.localeCompare(b.section))
    .map(row => `${row.section}:${row.sectionVersion}:${row.checksum}`).join('|'))
  return {
    playerId, stateVersion, displayName: '测试', lastSimulatedAt: now, assets: [{ assetId: 'item.lingshi', quantity: 2 }], sections,
    head: { playerId, stateVersion, schemaVersion, checksum: headChecksum },
  }
}
const delta = (version, changes = {}) => ({ playerId: account().playerId, stateVersion: version, lastSimulatedAt: now, changedSections: [], ...changes })

// C2：坏帧、期限、资产补丁、重连预算和版本终态都通过线上信封入口。
test('坏首快照立即重连；有效全量、合法跳版本和同版本资产增量可以提交', async t => {
  const env = setup(t)
  let socket = env.login()
  await socket.hello()
  const bad = snapshot(account().playerId)
  bad.head.stateVersion = -1
  await socket.deliver(Wire.Snapshot, bad)
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(useGameStore.getState().hasReceivedSnapshot, false)
  socket = env.fire(500)
  await socket.hello()
  assert.notEqual(useGameStore.getState().connection, 'online')
  await socket.deliver(Wire.SnapshotDelta, delta(16))
  assert.equal(useGameStore.getState().hasReceivedSnapshot, false)
  const full = snapshot(account().playerId)
  const order = [...useGameStore.getState().equipmentStatOrder].reverse()
  full.sections.find(row => row.section === 'loadout').data.equipmentStatOrder = order
  full.fabao = { fabaoEnhancementLevel: 7, fabaoItemId: 'item.fabao-sanshengjing', jindanThreshold: 50, fabaoThreshold: -1,
    fabaoEnabled: false, jindanMana: 250, maxJindanMana: 1000, fabaoMana: 125, maxFabaoMana: 10000 }
  await decodePlayerSnapshotDto(full)
  await socket.deliver(Wire.Snapshot, full)
  assert.deepEqual(useGameStore.getState().fabao, full.fabao)
  assert.deepEqual(useGameStore.getState().equipmentStatOrder, order)
  assert.equal(useGameStore.getState().connection, 'online')
  await socket.deliver(Wire.SnapshotDelta, delta(16))
  assert.equal(useGameStore.getState().version, 16)
  assert.deepEqual(useGameStore.getState().equipmentStatOrder, order, '不含装配分段的增量不能重置角色排序')
  await socket.deliver(Wire.SnapshotDelta, delta(16, { changedAssets: [{ assetId: 'item.lingshi', quantity: 9 }] }))
  assert.equal(useGameStore.getState().inventory[0].amount, 9)
  const avatarBefore = useAvatarStore.getState().avatarId
  await socket.deliver(Wire.SnapshotDelta, delta(17, { avatarId: 'male', changedAssets: [{ assetId: 'item.lingshi', quantity: -1 }] }))
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(useGameStore.getState().inventory[0].amount, 9)
  assert.equal(useAvatarStore.getState().avatarId, avatarBefore, '坏资产帧不可留下半提交的头像')
  socket = env.fire(1000)
  await socket.hello()
  await socket.deliver(Wire.Snapshot, snapshot(account().playerId, 17))
  assert.equal(useGameStore.getState().connection, 'online')
  assert.equal(useGameStore.getState().inventory[0].amount, 2)
})

test('稀疏增量沿用法宝和道号，同版储灵、时钟和卸下独立生效，重连以新全量为准', async t => {
  const env = setup(t)
  let socket = env.login()
  await socket.hello()
  const full = snapshot(account().playerId)
  const equipped = { fabaoEnhancementLevel: 7, fabaoItemId: 'item.fabao-sanshengjing', jindanThreshold: 50, fabaoThreshold: -1,
    fabaoEnabled: false, jindanMana: 250, maxJindanMana: 1000, fabaoMana: 125, maxFabaoMana: 10000 }
  await socket.deliver(Wire.Snapshot, { ...full, fabao: equipped })
  const current = useGameStore.getState
  const prior = current().fabao
  await socket.deliver(Wire.SnapshotDelta, delta(6))
  assert.equal(current().fabao, prior)
  assert.equal(current().name, full.displayName)
  await socket.deliver(Wire.SnapshotDelta, delta(6, { fabao: { ...equipped, fabaoMana: 135 } }))
  assert.equal(current().fabao.fabaoMana, 135)
  const nextTime = new Date(Date.parse(now) + 1500).toISOString()
  await socket.deliver(Wire.SnapshotDelta, delta(6, { lastSimulatedAt: nextTime }))
  assert.equal(current().serverTimeUnixMilliseconds, Date.parse(nextTime))
  const empty = { ...equipped, fabaoItemId: '', fabaoEnhancementLevel: 0, fabaoMana: 0, maxFabaoMana: 0 }
  await socket.deliver(Wire.SnapshotDelta, delta(6, { fabao: empty, displayName: '新道号' }))
  assert.deepEqual(current().fabao, empty)
  assert.equal(current().name, '新道号')
  socket.close()
  socket = env.fire(500)
  await socket.hello()
  await socket.deliver(Wire.Snapshot, { ...snapshot(account().playerId, 7), fabao: equipped })
  assert.deepEqual(current().fabao, equipped)
  assert.equal(current().name, full.displayName)
})

test('同道在场增量按社交帧序号合并，缺口、越界和重连前的基线均拒绝整包', async t => {
  const env = setup(t)
  const open = async socket => {
    await socket.hello(getCatalogFingerprint() || 'test')
    await socket.deliver(Wire.Snapshot, snapshot(account().playerId))
    return socket
  }
  let socket = await open(env.login())
  const self = { playerId: account().playerId, displayName: '本人', valuation: 10 }
  const peer = { playerId: 'peer', displayName: '道友', online: true }
  const social = {
    friends: [peer], nearbyPlayers: [self, peer], incomingRequests: [], outgoingRequests: [],
    party: { partyId: '同行', members: [{ ...peer, ready: true }] },
    partyInvitation: { partyId: '邀请' },
  }
  const current = useSocialStore.getState
  await socket.deliver(Wire.SocialState, social)
  const baseline = socket.sequence
  const original = current()
  await socket.deliver(Wire.Pong, {})
  const offline = { ...peer, online: false }
  await socket.deliver(Wire.SocialPresenceDelta, {
    baseSequence: baseline,
    friends: [{ start: 0, removeCount: 1, items: [offline] }],
    partyMembers: [{ start: 0, removeCount: 1, items: [{ ...offline, ready: true }] }],
    nearbyPlayers: [{ start: 1, removeCount: 1, items: [] }],
  })
  assert.deepEqual(current().nearbyPlayers, [self])
  assert.equal(current().nearbyPlayers[0], original.nearbyPlayers[0])
  assert.equal(current().friends[0].online, false)
  assert.equal(current().party.members[0].online, false)
  assert.equal(current().party.members[0].ready, true)
  assert.equal(current().partyInvitation, original.partyInvitation)
  const updated = current()
  await socket.deliver(Wire.SocialPresenceDelta, {
    baseSequence: socket.sequence,
    nearbyPlayers: [
      { start: 0, removeCount: 0, items: [peer] },
      { start: 0, removeCount: 1, items: [{ ...self, valuation: 48 }] },
    ],
  })
  assert.deepEqual(current().nearbyPlayers.map(entry => entry.playerId), ['peer', self.playerId])
  assert.equal(current().myValuation, 48)
  assert.equal(current().friends, updated.friends)
  assert.equal(current().party, updated.party)

  const priorSequence = socket.sequence
  const staleSocket = socket
  await socket.deliver(Wire.SocialPresenceDelta, {
    baseSequence: baseline, nearbyPlayers: [{ start: 0, removeCount: 2, items: [] }],
  })
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(current().nearbyPlayers.length, 2)
  socket = await open(env.fire(500))
  await socket.deliver(Wire.SocialPresenceDelta, {
    baseSequence: priorSequence, nearbyPlayers: [{ start: 0, removeCount: 2, items: [] }],
  })
  assert.equal(socket.readyState, WebSocket.CLOSED)
  socket = await open(env.fire(1000))
  await socket.deliver(Wire.SocialState, social)
  assert.equal(current().myValuation, 10)
  // 退队由完整状态更新。上一连接迟到的完整社交帧不能让已离开的队伍重新出现。
  await socket.deliver(Wire.SocialState, { ...social, party: null })
  await staleSocket.deliver(Wire.SocialState, social)
  assert.equal(current().party, null)
  await socket.deliver(Wire.SocialPresenceDelta, {
    baseSequence: socket.sequence,
    friends: [{ start: 0, removeCount: 1, items: [offline] }],
    nearbyPlayers: [{ start: 1, removeCount: 5, items: [] }],
  })
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(current().friends[0].online, true, '错误区间不能留下部分写入的好友状态')
})

test('首快照缺席且仍有好帧时限期重连；连续坏命令快照熔断', async t => {
  const env = setup(t)
  let socket = env.login()
  await socket.hello()
  await socket.deliver(Wire.LogBatch, { events: [] })
  await socket.deliver(Wire.Pong, {})
  env.fire(20_000)
  assert.equal(socket.readyState, WebSocket.CLOSED)
  for (const delay of [500, 1000, 2000]) {
    socket = env.fire(delay)
    await socket.hello()
    const requestId = createRequestId()
    await socket.deliver(Wire.CommandResult, { requestId, snapshotForm: 'delta', snapshot: { malformed: true } }, requestId)
    assert.equal(socket.readyState, WebSocket.CLOSED)
  }
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.snapshotUnavailable')
  assert.equal(env.pendingRetries(), 0)
  gameClient.connect()
  assert.equal(env.sockets.length, 5, '重建失败后仍可手动重连')
})

test('不可读版本进入更新终态；更高标签但可读地板仍正常上线', async t => {
  const env = setup(t)
  let socket = env.login()
  await socket.hello()
  const next = snapshot(account().playerId, 5, SNAPSHOT_SCHEMA_VERSION + 1)
  next.head.minReaderSchemaVersion = SNAPSHOT_SCHEMA_VERSION
  await socket.deliver(Wire.Snapshot, next)
  assert.equal(useGameStore.getState().connection, 'online')
  const unreadable = { ...section('world', {}, SNAPSHOT_SCHEMA_VERSION + 1), minReaderSchemaVersion: SNAPSHOT_SCHEMA_VERSION + 1 }
  await socket.deliver(Wire.SnapshotDelta, delta(6, { changedSections: [unreadable] }))
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.snapshotUpdateRequired')
  gameClient.connect()
  assert.equal(env.sockets.length, 1)
  assert.equal(env.pendingRetries(), 0)
  socket = env.login('b')
  await socket.hello()
  const first = snapshot(account('b').playerId, 5, SNAPSHOT_SCHEMA_VERSION + 1)
  first.head.minReaderSchemaVersion = SNAPSHOT_SCHEMA_VERSION + 1
  await socket.deliver(Wire.Snapshot, first)
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.snapshotUpdateRequired')
  assert.equal(env.pendingRetries(), 0)
  socket = env.login('c')
  await socket.hello()
  await socket.deliver(Wire.Snapshot, snapshot(account('c').playerId))
  assert.equal(useGameStore.getState().connection, 'online')
})

for (const mode of ['快照先到', '计时器先到', '后台跨两日', '到期边界', '停用后迟到']) {
  test(`签到与月卡跨日只同步一次，${mode}`, async t => {
    const midnight = Date.UTC(2026, 11, 28, 16)
    const day = getChinaDayIndex(midnight / 1000)
    const tomorrow = mode === '后台跨两日' ? day + 1 : day
    const requests = []
    const late = deferred()
    const env = setup(t, async url => {
      const path = new URL(url).pathname
      requests.push(path)
      if (path === '/api/v1/checkin') return json({ dayIndex: tomorrow, canClaimToday: true })
      if (path === '/api/v1/mails') return json({ mails: [{ mailKey: 'mc:0' }], summary: { unreadCount: 1 } })
      return late.promise
    })
    setSessionAccount(account())
    globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
    useUiStore.setState({ mailOpen: mode === '计时器先到' })
    const sync = time => useGameStore.setState({
      hasReceivedSnapshot: true, serverTimeUnixMilliseconds: time,
      serverTimeUnixSeconds: time / 1000, lastSyncPerformanceTime: performance.now(),
    })
    sync(midnight - 1000)
    useCheckinStore.getState().applySummary({
      dayIndex: day - 1, canClaimToday: false,
      monthlyCardExpiresAtUnixSeconds: midnight / 1000 + (mode === '到期边界' ? 0 : 3600),
    })
    const stop = watchDailyReset()
    assert.equal(env.timerCount(2500), 1)
    const visibility = state => {
      document.visibilityState = state
      document.dispatchEvent(new Event('visibilitychange'))
    }
    if (mode === '后台跨两日') {
      visibility('hidden')
      sync(midnight + 86400_000)
      assert.equal(env.timerCount(2500), 0)
      assert.deepEqual(requests, [])
    } else if (mode === '计时器先到') {
      env.fire(2500)
      sync(midnight + 2000)
    } else sync(midnight)
    visibility('visible')
    visibility('visible')
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(useCheckinStore.getState().status.dayIndex, tomorrow)
    const expected = ['/api/v1/checkin']
    if (mode !== '到期边界') expected.push(mode === '计时器先到' ? '/api/v1/mails' : '/api/v1/mails/summary')
    assert.deepEqual(requests, expected)
    if (mode === '停用后迟到') stop()
    if (mode === '快照先到') useMailStore.getState().applySummary({ unreadCount: 3 })
    late.resolve(json({ unreadCount: 1 }))
    await new Promise(resolve => setImmediate(resolve))
    const count = mode === '快照先到' ? 3 : mode === '停用后迟到' || mode === '到期边界' ? 0 : 1
    assert.equal(useMailStore.getState().summary.unreadCount, count)
    if (mode !== '停用后迟到') stop()
    useUiStore.setState({ mailOpen: false })
    sync(midnight + 3 * 86400_000)
    assert.deepEqual(requests, expected)
  })
}

test('新日签到不与前夜在途请求合并，同日其他设备已签到后旧详情失效', async t => {
  const pending = []
  setup(t, () => {
    const next = deferred()
    pending.push(next)
    return next.promise
  })
  const midnight = Date.UTC(2026, 11, 28, 16)
  const day = getChinaDayIndex(midnight / 1000)
  const checkin = useCheckinStore.getState
  useGameStore.setState({ hasReceivedSnapshot: true, serverTimeUnixMilliseconds: midnight - 3000, lastSyncPerformanceTime: 0 })
  const yesterday = checkin().refreshStatus()
  useGameStore.setState({ serverTimeUnixMilliseconds: midnight })
  const today = checkin().refreshStatus({ silent: true })
  assert.equal(pending.length, 2)
  pending[1].resolve(json({ dayIndex: day, canClaimToday: true }))
  await today
  pending[0].resolve(json({ dayIndex: day - 1, canClaimToday: false }))
  await yesterday
  assert.equal(checkin().status.dayIndex, day)
  checkin().applySummary({ dayIndex: day, canClaimToday: false })
  assert.equal(checkin().status, null)
  checkin().applySummary({ dayIndex: day, canClaimToday: true })
  assert.equal(checkin().summary.canClaimToday, false)
  checkin().applySummary({ dayIndex: day - 1, canClaimToday: true })
  assert.equal(checkin().summary.dayIndex, day)
})

test('只有已确认连接的传书操作回执才携带当前握手编号，断线与切号立即清除', async t => {
  const requests = []
  const env = setup(t, async (url, init) => {
    requests.push([new URL(url).pathname, init.headers.get('X-DaoHua-Hello'), init.body])
    return json({})
  })
  const socket = env.login()
  const hello = await socket.sendHello()
  await fetchMailDetail('p:1')
  await socket.deliver(Wire.HelloAck, {
    protocolVersion: 1, serverVersion: 'dev', gameDataFingerprint: getCatalogFingerprint() || 'data', serverSequence: 1,
  }, hello.requestId)
  await fetchMailDetail('p:1')
  await markMailRead('p:1')
  await claimMailAttachments('p:1')
  await claimAllMailAttachments()
  await deleteMail('p:1')
  await deleteReadMails()
  await fetchMailList()
  await fetchMailSummary()
  socket.close()
  await fetchMailDetail('p:1')
  env.login('b')
  await fetchMailDetail('p:2')
  assert.deepEqual(requests.map(([, id]) => id), [null, ...Array(6).fill(hello.requestId), null, null, null, null])
  assert.ok(requests.every(([, , body]) => body === undefined))
})

test('传书回执丢失只核实列表一次，业务拒绝不重试', async t => {
  const requests = []
  const env = setup(t, async (url, init) => {
    requests.push([new URL(url).pathname, init.method ?? 'GET'])
    if (requests.length === 1) throw new TypeError('响应中断')
    if (requests.length === 2) return json({ mails: [], summary: { unreadCount: 0 } })
    return json({ title: 'MAIL_HAS_UNCLAIMED_ATTACHMENTS' }, 409)
  })
  await env.login().hello()
  await useMailStore.getState().claimAllMails()
  await new Promise(resolve => setImmediate(resolve))
  await useMailStore.getState().deleteAllReadMails()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(requests, [
    ['/api/v1/mails/claim-all', 'POST'], ['/api/v1/mails', 'GET'], ['/api/v1/mails/delete-read', 'POST'],
  ])
})

test('信箱在后台只更新红点，恢复只校验一次，同计数变更也刷新，关闭后不再请求', async t => {
  const pending = []
  setup(t, () => {
    const task = deferred()
    pending.push(task)
    return task.promise
  })
  const mail = useMailStore.getState
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const show = visibility => {
    document.visibilityState = visibility
    document.dispatchEvent(new Event('visibilitychange'))
  }
  useUiStore.setState({ mailOpen: true })
  t.after(() => useUiStore.setState({ mailOpen: false }))
  const stop = watchOpenMailList()
  mail().applySummary({ unreadCount: 1 })
  assert.equal(pending.length, 0)
  show('visible')
  assert.equal(pending.length, 1)
  show('hidden')
  for (let i = 2; i <= 5; i++) mail().applySummary({ unreadCount: i })
  pending[0].resolve(json({ mails: [], summary: { unreadCount: 1 } }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mail().summary.unreadCount, 5)
  assert.equal(mail().loadingList, false)
  assert.equal(pending.length, 1)
  show('visible')
  assert.equal(pending.length, 2)
  pending[1].resolve(json({ mails: [], summary: { unreadCount: 5 } }))
  await new Promise(resolve => setImmediate(resolve))
  show('hidden')
  show('visible')
  assert.equal(pending.length, 2)
  mail().applySummary({ unreadCount: 5 })
  assert.equal(pending.length, 3)
  stop()
  useUiStore.setState({ mailOpen: false })
  mail().applySummary({ unreadCount: 6 })
  pending[2].resolve(json({ mails: [], summary: { unreadCount: 5 } }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mail().summary.unreadCount, 6)
  assert.equal(pending.length, 3)
})

test('切后台后迟到的阅信回执保留新红点，仍保存已读正文', async t => {
  const response = deferred()
  setup(t, () => response.promise)
  const mail = useMailStore.getState
  const item = { mailKey: 'p:2', isRead: false }
  useMailStore.setState({ mails: [item], listLoaded: true })
  const read = mail().selectMail(item.mailKey)
  const newer = { unreadCount: 2, claimableCount: 1, forceRedDot: true }
  mail().applySummary(newer)
  response.resolve(json({ mail: { ...item, body: '正文', isRead: true }, summary: { unreadCount: 0, claimableCount: 0 } }))
  await read
  assert.equal(mail().summary, newer)
  assert.equal(mail().detailsByKey[item.mailKey].isRead, true)
})

test('传书并行列表只取一次，在途推送合并为一次校验，双击不重复读信', async t => {
  const pending = []
  const requests = []
  setup(t, url => {
    requests.push(new URL(url).pathname)
    const task = deferred()
    pending.push(task)
    return task.promise
  })
  const mail = useMailStore.getState
  document.visibilityState = 'visible'
  useUiStore.setState({ mailOpen: true })
  t.after(() => useUiStore.setState({ mailOpen: false }))
  const first = mail().refreshList({ silent: true })
  const second = mail().refreshList()
  assert.equal(mail().loadingList, true)
  assert.equal(requests.length, 1)
  const updates = []
  for (let i = 0; i < 6; i++) {
    mail().applySummary({ unreadCount: i + 1 })
    updates.push(mail().refreshList({ silent: true }))
  }
  pending[0].resolve(json({ mails: [], summary: { unreadCount: 0 } }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(mail().summary.unreadCount, 6)
  assert.equal(requests.length, 2)
  const item = { mailKey: 'p:1', isRead: false }
  pending[1].resolve(json({ mails: [item], summary: { unreadCount: 1 } }))
  await Promise.all([first, second, ...updates])
  assert.equal(mail().loadingList, false)
  const read = mail().selectMail('p:1')
  const repeated = mail().selectMail('p:1')
  assert.equal(requests.length, 3)
  pending[2].resolve(json({ mail: { ...item, body: '正文', isRead: true }, summary: { unreadCount: 0 } }))
  await Promise.all([read, repeated])
  assert.equal(mail().detailsByKey['p:1'].body, '正文')
  assert.equal('body' in mail().mails[0], false)
  await mail().selectMail('p:1')
  assert.equal(requests.length, 3)
})

test('月卡同键跨日不保留昨天的正文，单领或全领后移出虚拟传书，普通信件仍保留', async t => {
  const before = { mailKey: 'mc:0', createdAt: '2026-12-25T16:00:00Z', isRead: true, hasAttachments: true }
  const next = { ...before, createdAt: '2026-12-26T16:00:00Z', isRead: false }
  const other = { mailKey: 'p:1', isRead: false, hasAttachments: true }
  setup(t, async url => {
    const path = new URL(url).pathname
    if (path === '/api/v1/mails') return json({ mails: [next, other], summary: { unreadCount: 2 } })
    return json({
      claimedMailKeys: path.endsWith('claim-all') ? ['mc:0', 'p:1'] : ['mc:0'],
      summary: { unreadCount: 0 }, grantedAttachments: [],
    })
  })
  const mail = useMailStore.getState
  const prior = {
    selectedMailKey: 'mc:0', listLoaded: true, mails: [before, other],
    detailsByKey: { 'mc:0': { ...before, body: '昨日待领' } },
  }
  useMailStore.setState(prior)
  await mail().refreshList()
  assert.equal(mail().detailsByKey['mc:0'], undefined)
  assert.equal(mail().selectedMailKey, null)
  await mail().claimMail('mc:0')
  assert.deepEqual(mail().mails, [other])
  useMailStore.setState(prior)
  await mail().claimAllMails()
  assert.equal(mail().detailsByKey['mc:0'], undefined)
  assert.equal(mail().selectedMailKey, null)
  assert.deepEqual(mail().mails, [{ ...other, isRead: true, isClaimed: true }])
})

test('私信列表只复用本会话未变化的正文，摘要请求独立且不携带列表标签', async t => {
  const responses = [
    Response.json({ mails: [{ mailKey: 'p:1' }] }, { headers: { ETag: '"one"' } }),
    json({ unreadCount: 1 }), new Response(null, { status: 304 }), json({ mails: [] }),
  ]
  const requests = []
  setup(t, async (url, init) => {
    assert.equal(init.cache, 'no-store')
    requests.push([new URL(url).pathname, init.headers.get('If-None-Match')])
    return responses.shift()
  })
  setSessionAccount(account())
  const first = await fetchMailList()
  assert.equal((await fetchMailSummary()).unreadCount, 1)
  assert.equal(await fetchMailList(), first)
  setSessionAccount(account())
  assert.deepEqual((await fetchMailList()).mails, [])
  assert.deepEqual(requests, [
    ['/api/v1/mails', null], ['/api/v1/mails/summary', null],
    ['/api/v1/mails', '"one"'], ['/api/v1/mails', null],
  ])
})

test('论坛首屏和单篇详情独立校验，翻页不挤出首屏，改筛选、换号和旧回执不复用付费正文', async t => {
  const requests = []
  const pending = deferred()
  const fresh = (data, etag) => Response.json(data, { headers: { ETag: etag } })
  const unchanged = () => new Response(null, { status: 304 })
  const responses = [
    fresh({ items: [] }, '"first"'), fresh({ body: '已付费正文' }, '"paid"'), fresh({ items: [] }, '"page"'),
    unchanged(), unchanged(), fresh({ items: [] }, '"trade"'), fresh({ body: '其他帖子' }, '"other"'),
    pending.promise, fresh({ body: null, locked: true }, '"locked"'), unchanged(), fresh({ items: [] }, '"after"'),
  ]
  setup(t, async (url, init) => {
    assert.equal(init.cache, 'no-store')
    const parsed = new URL(url)
    requests.push([parsed.pathname + parsed.search, init.headers.get('If-None-Match')])
    return responses.shift()
  })
  setSessionAccount(account())
  const first = await fetchGuideList('hot')
  const paid = await fetchGuideDetail('a')
  await fetchGuideList('hot', false, 50, 50)
  assert.equal(await fetchGuideList('hot'), first)
  assert.equal(await fetchGuideDetail('a'), paid)
  const trade = () => fetchGuideList('latest', true, 10, 0, undefined, 'trade', 'open', 'sell')
  await trade()
  await fetchGuideDetail('b')
  const late = fetchGuideDetail('b')
  setSessionAccount(account('b'))
  const locked = await fetchGuideDetail('b')
  pending.resolve(fresh({ body: '上一账号正文' }, '"stale"'))
  await assert.rejects(late, { name: 'AbortError' })
  assert.equal(await fetchGuideDetail('b'), locked)
  assert.equal(locked.body, null)
  await trade()
  assert.equal(requests[0][0], '/api/v1/guides')
  assert.equal(requests[2][0], '/api/v1/guides?offset=50')
  assert.equal(requests[5][0], '/api/v1/guides?board=trade&status=open&tradeSide=sell&mine=true&limit=10')
  assert.deepEqual(requests.map(([, tag]) => tag), [null, null, null, '"first"', '"paid"', null, null, '"other"', null, '"locked"', null])
})

test('拍卖每次仅读可见来源，商会、玩家和个人记录各自协商，不跨角色复用身份标识', async t => {
  const requests = []
  const pending = deferred()
  const fresh = (row, etag) => Response.json([row], { headers: { ETag: etag } })
  const unchanged = () => new Response(null, { status: 304 })
  const responses = [
    fresh({ lotId: 'one', isLeading: true }, '"guild"'),
    fresh({ lotId: 'two', isSeller: true }, '"players"'),
    fresh({ lotId: 'two', isSeller: true }, '"mine"'),
    unchanged(), unchanged(), unchanged(), pending.promise,
    fresh({ lotId: 'one' }, '"other"'), unchanged(),
  ]
  setup(t, async (url, init) => {
    assert.equal(init.cache, 'no-store')
    requests.push([String(url), init.headers.get('If-None-Match')])
    return responses.shift()
  })
  const id = account().playerId
  setSessionAccount(account())
  const guild = await fetchAuctionLots('guild')
  const players = await fetchAuctionLots('players')
  const mine = await fetchAuctionMine(id)
  assert.match(requests[0][0], /\/auction\/lots\?source=guild$/)
  assert.match(requests[1][0], /\/auction\/lots\?source=players$/)
  assert.match(requests[2][0], /\/auction\/mine$/)
  assert.equal(await fetchAuctionLots('guild'), guild)
  assert.equal(await fetchAuctionLots('players'), players)
  assert.equal(await fetchAuctionMine(id), mine)
  const stale = fetchAuctionLots('guild')
  setSessionAccount(account('b'))
  const current = await fetchAuctionLots('guild')
  pending.resolve(fresh({ lotId: 'one', isLeading: true }, '"stale"'))
  await assert.rejects(stale, { name: 'AbortError' })
  assert.equal(current[0].isLeading, undefined)
  assert.equal(await fetchAuctionLots('guild'), current)
  assert.deepEqual(requests.map(row => row[1]), [null, null, null, '"guild"', '"players"', '"mine"', '"guild"', null, '"other"'])
})

test('坊市三路轮询独立复用 304，品种、档深与变体隔离，迟到的旧请求不回退盘口', async t => {
  const pending = deferred()
  const requests = []
  const fresh = (rows, tag) => Response.json(rows, { headers: { ETag: tag } })
  const unchanged = () => new Response(null, { status: 304 })
  const book = version => fresh({ assetId: 'item.a', asks: [], bids: [], variant: null, version }, `"book${version}"`)
  const responses = [
    book(1), fresh([{ variant: '+2', bestAsk: 3, bestBid: null }], '"variants"'),
    unchanged(), unchanged(), pending.promise, book(2), unchanged(), book(3), book(4),
    fresh([], '"other"'),
  ]
  setup(t, async (url, init) => {
    assert.equal(init.cache, 'no-store')
    assert.equal(init.credentials, 'include')
    requests.push({ url: String(url), tag: init.headers.get('If-None-Match') })
    return responses.shift()
  })
  setSessionAccount(account())
  const first = await fetchMarketBook('item.a')
  const variants = await fetchMarketVariants('item.a')
  assert.equal(variants[0].enhancementLevel, 2)
  assert.equal(await fetchMarketBook('item.a'), first)
  assert.equal(await fetchMarketVariants('item.a'), variants)
  const late = fetchMarketBook('item.a')
  const latest = await fetchMarketBook('item.a')
  pending.resolve(unchanged())
  assert.equal(await late, latest)
  assert.equal(await fetchMarketBook('item.a'), latest)
  await fetchMarketBook('item.a', 0, 7)
  await fetchMarketBook('item.a', 1, 7)
  await fetchMarketVariants('item.b')
  assert.match(requests[8].url, /depth=7&variant=%2B1/)
  assert.deepEqual(requests.map(r => r.tag), [null, null, '"book1"', '"variants"', '"book1"', '"book1"', '"book2"', null, null, null])
})

test('订单条件读取隔离玩家与同号重登，议价按新服务端时间校准，注销和取消均阻断迟到正文', async t => {
  const pending = deferred()
  const cancelled = deferred()
  const row = { orderId: 'order', assetId: 'item.a', variant: null, originalQuantity: 5, remainingQuantity: 3, status: 'partially_filled' }
  const fresh = () => Response.json([row], { headers: { ETag: '"own"' } })
  const offer = serverNow => Response.json([{ ...row, npcOffer: { serverNow } }])
  const responses = [fresh(), new Response(null, { status: 304 }), offer('a'), offer('b'), fresh(), pending.promise, fresh(), cancelled.promise, fresh(), fresh()]
  const tags = []
  const env = setup(t, async (_, init) => {
    tags.push(init.headers.get('If-None-Match'))
    return responses.shift()
  })
  const id = account().playerId
  setSessionAccount(account())
  const orders = await fetchMarketOrders(id)
  assert.equal(orders[0].filledQuantity, 2)
  assert.equal(await fetchMarketOrders(id), orders)
  const [first] = await fetchMarketOrders(id)
  env.advance(5000)
  const [next] = await fetchMarketOrders(id)
  assert.equal(next.npcOffer.serverNow, 'b')
  assert.equal(next.npcOffer.receivedAtMs - first.npcOffer.receivedAtMs, 5000)
  await fetchMarketOrders(id)
  const old = fetchMarketOrders(id)
  setSessionAccount(null)
  setSessionAccount(account())
  await fetchMarketOrders(id)
  pending.resolve(offer('old'))
  await assert.rejects(old, { name: 'AbortError' })
  const controller = new AbortController()
  const aborted = fetchMarketOrders(id, controller.signal)
  controller.abort()
  cancelled.resolve(offer('cancelled'))
  await assert.rejects(aborted, { name: 'AbortError' })
  await fetchMarketOrders(id)
  await fetchMarketOrders(account('b').playerId)
  assert.deepEqual(tags, [null, '"own"', '"own"', null, null, '"own"', null, '"own"', '"own"', null])
})

test('行情切后台停表，重连复用 ETag，取消的旧请求不得覆盖行情或新连接的协商基线', async t => {
  const pending = deferred()
  const requests = []
  const response = (price, etag) => Response.json([{ assetId: 'item.a', variant: '', referencePrice: price }], { headers: { ETag: etag } })
  const env = setup(t, async (input, init) => {
    assert.match(String(input), /\/market\/stats$/)
    requests.push({ etag: init.headers.get('If-None-Match'), signal: init.signal })
    if (requests.length === 1) return response(1, '"v1"')
    if (requests.length === 2) return pending.promise
    if (requests.length === 3) return new Response(null, { status: 304 })
    return response(3, '"v3"')
  })
  const flush = () => new Promise(resolve => setImmediate(resolve))
  let visibility
  document.addEventListener = (type, callback) => { if (type === 'visibilitychange') visibility = callback }
  document.visibilityState = 'visible'
  const socket = env.login()
  await socket.hello(getCatalogFingerprint() || 'test')
  await flush()
  const original = useGameStore.getState().marketStats
  assert.equal(original['item.a|0'].referencePrice, 1)
  document.visibilityState = 'hidden'
  visibility()
  assert.equal(env.timerCount(15_000), 0)
  env.advance(5_000)
  document.visibilityState = 'visible'
  visibility()
  assert.equal(requests.length, 1)
  env.fire(10_000)
  assert.equal(requests[1].etag, '"v1"')
  socket.close()
  assert.equal(requests[1].signal.aborted, true)
  const next = env.fire(500)
  await next.hello(getCatalogFingerprint() || 'test')
  await flush()
  assert.equal(requests[2].etag, '"v1"')
  assert.equal(useGameStore.getState().marketStats, original)
  pending.resolve(response(2, '"v2"'))
  await flush()
  assert.equal(env.timerCount(15_000), 1)
  env.fire(15_000)
  await flush()
  assert.equal(requests[3].etag, '"v1"')
  assert.equal(useGameStore.getState().marketStats['item.a|0'].referencePrice, 3)
  const other = env.login('b')
  await other.hello(getCatalogFingerprint() || 'test')
  await flush()
  assert.equal(requests[4].etag, null)
})

test('内视等待握手后仅发最新目标，失败可重试，同号重连恢复且切换账号清除', async t => {
  const env = setup(t)
  const socket = env.login()
  socket.accept()
  const enemy = { side: 'enemy', index: 1 }
  const ally = { side: 'ally', index: 2 }
  const inspections = source => source.sent
    .filter(packet => packet.messageType === Wire.UnitInspect)
    .map(packet => JSON.parse(new TextDecoder().decode(packet.payload)))
  assert.equal(gameClient.sendUnitInspect(enemy), false)
  assert.equal(gameClient.sendUnitInspect(ally), false)
  assert.deepEqual(inspections(socket), [])
  await socket.hello()
  assert.equal(gameClient.sendUnitInspect({ ...ally }), true)
  assert.deepEqual(inspections(socket), [ally])
  const send = socket.send
  socket.send = () => { throw new Error('发送失败') }
  assert.equal(gameClient.sendUnitInspect(enemy), false)
  socket.send = send
  assert.equal(gameClient.sendUnitInspect(enemy), true)
  assert.deepEqual(inspections(socket), [ally, enemy])
  socket.close()
  const next = env.fire(500)
  await next.hello()
  assert.deepEqual(inspections(next), [enemy])
  gameClient.sendUnitInspect(null)
  gameClient.sendUnitInspect(null)
  assert.deepEqual(inspections(next), [enemy, { side: null, index: null }])
  gameClient.sendUnitInspect(ally)
  const other = env.login('b')
  await other.hello()
  assert.deepEqual(inspections(other), [])
})

test('Hello 前不探活；手动测速与心跳共用一个在途 Ping，匹配 Pong 后才解除超时', async t => {
  const env = setup(t)
  const socket = env.login()
  const helloSent = socket.sendHello()
  gameClient.pingNow()
  assert.equal(socket.sent.length, 0)
  assert.equal(await helloSent, socket.sent[0])
  assert.equal(socket.sent[0].sequence, 1)
  assert.equal(env.timerCount(25_000), 0)
  await socket.hello()
  assert.deepEqual(socket.sent.map(frame => frame.messageType), [Wire.Hello], 'HelloAck 已有在线统计，不立即重发探测')
  assert.equal(env.timerCount(25_000), 1)
  gameClient.pingNow()
  assert.deepEqual(socket.sent.map(frame => frame.messageType), [Wire.Hello, Wire.Ping])
  const ping = socket.sent[1]
  env.advance(2000)
  gameClient.pingNow()
  assert.equal(socket.sent.length, 2)
  await socket.deliver(Wire.Pong, {}, createRequestId())
  assert.equal(env.timerCount(10_000), 1, '无关 Pong 不能解除在途探测')
  await socket.deliver(Wire.Pong, {}, ping.requestId)
  assert.equal(useGameStore.getState().latencyMs, 2000)
  assert.equal(env.timerCount(10_000), 0)
  gameClient.pingNow()
  await socket.deliver(Wire.Pong, {}, socket.sent[2].requestId)
  assert.equal(env.timerCount(25_000), 1, '手动测速只保留一轮后续心跳')
  env.fire(25_000)
  await socket.deliver(Wire.Pong, {}, socket.sent[3].requestId)
  gameClient.pingNow()
  assert.equal(socket.sent.length, 4, '刚完成周期探测时复用最近的 RTT')
  env.fire(25_000)
  env.fire(10_000)
  assert.equal(socket.readyState, WebSocket.CLOSED)
  assert.equal(env.timerCount(25_000), 0)
  assert.equal(env.pendingRetries(), 1)
})

test('短连收到全量快照也继续退避，稳定后恢复初始间隔，反复短连最终熔断', async t => {
  const env = setup(t)
  let socket = env.login()
  const closeAfterBaseline = async (onlineMs = 0) => {
    await socket.hello()
    await socket.deliver(Wire.Snapshot, snapshot(account().playerId))
    assert.equal(useGameStore.getState().connection, 'online')
    env.advance(onlineMs)
    socket.close()
  }
  await closeAfterBaseline()
  socket = env.fire(500)
  await closeAfterBaseline()
  socket = env.fire(1000)
  await closeAfterBaseline(30_000)
  for (const delay of [500, 1000, 2000, 4000, ...Array(8).fill(8000)]) {
    socket = env.fire(delay)
    await closeAfterBaseline()
  }
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.reconnectCircuitBroken')
  assert.equal(env.pendingRetries(), 0)
})

test('重连抖动在上限阶段仍打散掉线客户端', async t => {
  const env = setup(t)
  env.random.mock.mockImplementation(() => 0.5)
  let socket = env.login()
  for (const delay of [450, 900, 1800, 3600, 7200, 7200]) {
    await socket.hello()
    socket.close()
    socket = env.fire(delay)
  }
})

test('握手连续失败只在第 3、6、9、12 次探测会话，401 仍立即停连', async t => {
  let probes = 0
  const env = setup(t, async (input, init) => {
    assert.equal(new URL(input).pathname, '/api/v1/auth/session')
    assert.equal(init.credentials, 'include')
    assert.equal(init.cache, 'no-store')
    return new Response(null, { status: ++probes === 4 ? 401 : 503 })
  })
  let socket = env.login()
  const retryDelays = [500, 1000, 2000, 4000, ...Array(7).fill(8000)]
  for (let failure = 1; failure <= 12; failure++) {
    socket.close()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(probes, Math.floor(failure / 3))
    if (failure <= retryDelays.length) socket = env.fire(retryDelays[failure - 1])
  }
  assert.equal(env.pendingRetries(), 0)
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.sessionExpired')
})

// C4：触发真实 close → 退避 → Probe 路径，跨登录后分别释放 HTTP 头与错误正文。
for (const outcome of ['401', '200', '503-body']) {
  test(`旧连接 Probe 的 ${outcome} 不改变新会话状态或 socket 数`, async t => {
    const fetchDone = deferred()
    const bodyRead = deferred()
    const bodyDone = deferred()
    const env = setup(t, input => {
      assert.equal(new URL(input).pathname, '/api/v1/auth/session')
      return fetchDone.promise
    })
    let socket = env.login()
    socket.close()
    env.fire(500).close()
    env.fire(1000).close()
    if (outcome === '503-body') {
      fetchDone.resolve({ status: 503, json: () => { bodyRead.resolve(); return bodyDone.promise } })
      await bodyRead.promise
    }
    // 200 分支明确覆盖同一角色重登，没有可用的 playerId 差异可做保护。
    const name = outcome === '200' ? 'a' : 'b'
    socket = env.login(name)
    await socket.hello()
    await socket.deliver(Wire.Snapshot, snapshot(account(name).playerId))
    const prevNotice = useGameStore.getState().notice
    const count = env.sockets.length
    if (outcome === '503-body') bodyDone.resolve({ code: 'SERVER_UPDATING' })
    else fetchDone.resolve(new Response(null, { status: Number(outcome) }))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(useGameStore.getState().connection, 'online')
    assert.equal(useGameStore.getState().notice, prevNotice)
    assert.equal(useGameStore.getState().disconnectReason, null)
    assert.equal(env.sockets.length, count)
    assert.equal(env.pendingRetries(), 0)
  })
}

test('配装保存只认配对回执；就绪等待回执期间不能发送另一套', async t => {
  const env = setup(t)
  const socket = env.login()
  await socket.hello()
  await socket.deliver(Wire.Snapshot, snapshot(account().playerId))
  const outcomes = []
  const save = () => gameClient.sendCommand('loadout.preset.save', { name: '测试配装' }, 0, ok => outcomes.push(ok))
  assert.equal(save(), true)
  const first = socket.sent.at(-1).requestId
  assert.deepEqual(outcomes, [], '已发送不是已保存')
  await socket.deliver(Wire.CommandResult, { requestId: first, succeeded: true }, createRequestId())
  assert.deepEqual(outcomes, [])
  await socket.deliver(Wire.CommandResult, { requestId: first, succeeded: false }, first)
  assert.deepEqual(outcomes, [false])
  assert.equal(save(), true)
  const second = socket.sent.at(-1).requestId
  await socket.deliver(Wire.CommandResult, { requestId: second, succeeded: true }, second)
  assert.deepEqual(outcomes, [false, true])
  assert.equal(save(), true)
  const late = socket.sent.at(-1).requestId
  env.fire(15_000)
  await socket.deliver(Wire.CommandResult, { requestId: late, succeeded: true }, late)
  assert.deepEqual(outcomes, [false, true, false], '超时已结束等待，迟到回执不能再次关闭草稿')

  const self = { playerId: account().playerId, preparationGeneration: createRequestId(), ready: false }
  const party = { partyId: createRequestId(), members: [self], activityKind: 'combat', pvpEnabled: true }
  await socket.deliver(Wire.SocialState, { party })
  const social = useSocialStore.getState
  const presets = { presetId: createRequestId(), bossPresetId: createRequestId(), duelPresetId: createRequestId() }
  assert.equal(gameClient.sendCommand('action.enqueue', { actionId: 'combat', pvpEnabled: true, ...presets }), true)
  const enqueue = JSON.parse(new TextDecoder().decode(socket.sent.at(-1).payload))
  for (const [key, id] of Object.entries(presets)) assert.equal(enqueue.payload[key], id)
  await socket.deliver(Wire.CommandResult, { requestId: enqueue.requestId, succeeded: true }, enqueue.requestId)
  assert.equal(social().readyParty({ ...presets, bringYuanshen: true }), true)
  const readyPayload = JSON.parse(new TextDecoder().decode(socket.sent.at(-1).payload))
  assert.equal(readyPayload.bringYuanshen, true)
  for (const [key, id] of Object.entries(presets)) assert.equal(readyPayload[key], id)
  const ready = socket.sent.at(-1).requestId
  assert.equal(social().readyPendingGeneration, self.preparationGeneration)
  assert.equal(social().readyParty({ presetId: createRequestId() }), false, '不能用另一套覆盖在途就绪选择')
  await socket.deliver(Wire.SocialState, {
    requestId: ready,
    party: { ...party, members: [{ ...self, ready: true }], activeSession: { sessionId: '新会话' } },
  }, ready)
  assert.equal(social().readyPendingGeneration, null)
  assert.equal(social().party.members[0].ready, true)
  assert.equal(social().unreadyParty('已结束会话'), false, '确认旧战斗不能取消新战斗')
  assert.equal(socket.sent.at(-1).requestId, ready)
})

// C5：生产协议帧配对而不是直接调用 Store 的失败方法。
test('在线名片与队友战报按 requestId 处理 Error、超时、迟到帧与重试', async t => {
  const env = setup(t)
  const socket = env.login()
  await socket.hello()
  await socket.deliver(Wire.Snapshot, snapshot(account().playerId))
  const target = 'player.teammate'
  const social = useSocialStore.getState
  social().requestPlayerCard(target)
  const modalId = socket.sent.at(-1).requestId
  social().requestTeammateReport(target)
  const reportId = socket.sent.at(-1).requestId
  const error = { requestId: modalId, code: 'MESSAGE_FAILED', message: '暂不可用' }
  await socket.deliver(Wire.Error, error, reportId)
  assert.equal(social().playerCardRequestId, modalId)
  await socket.deliver(Wire.Error, error, modalId)
  assert.equal(social().playerCardRequestId, null)
  assert.equal(social().playerCardError?.code, 'MESSAGE_FAILED')
  assert.equal(social().teammateReports[target].loading, true)
  env.fire(15_000)
  assert.equal(social().teammateReports[target].loading, false)
  assert.equal(social().teammateReports[target].error, 'timeout')
  social().requestTeammateReport(target)
  const erroredReport = socket.sent.at(-1).requestId
  await socket.deliver(Wire.Error, { ...error, requestId: erroredReport }, erroredReport)
  assert.equal(social().teammateReports[target].error, 'MESSAGE_FAILED')
  social().requestTeammateReport(target)
  const freshReport = socket.sent.at(-1).requestId
  await socket.deliver(Wire.PlayerCard, { requestId: reportId, playerId: target }, reportId)
  assert.equal(social().teammateReports[target].loading, true)
  await socket.deliver(Wire.PlayerCard, { requestId: freshReport, playerId: target }, freshReport)
  assert.equal(social().teammateReports[target].error, null)
  social().requestPlayerCard(target)
  env.fire(15_000)
  assert.equal(social().playerCardError?.code, 'timeout')
  social().requestPlayerCard(target)
  const freshCard = socket.sent.at(-1).requestId
  await socket.deliver(Wire.PlayerCard, { requestId: freshCard, playerId: target }, freshCard)
  assert.equal(social().playerCard?.requestId, freshCard)
  assert.equal(useGameStore.getState().connection, 'online')
})

// C1：同角色重登，成功正文与 HTTP 错误晚于新会话，不能污染红点、回执、提示或请求锁。
test('同角色重登丢弃旧邮件与签到正文，并保留新签到刷新在途归并', async t => {
  const pending = new Map()
  const env = setup(t, input => {
    const path = new URL(input).pathname
    const request = deferred()
    const list = pending.get(path) ?? []
    list.push(request)
    pending.set(path, list)
    return request.promise
  })
  env.login()
  const mail = useMailStore.getState
  const checkin = useCheckinStore.getState
  const oldMail = mail().claimMail('mail.1')
  const oldClaim = checkin().claim()
  const oldRefresh = checkin().refreshStatus()
  const mailBody = deferred()
  pending.get('/api/v1/mails/mail.1/claim')[0].resolve({ ok: true, status: 200, json: () => mailBody.promise })
  await Promise.resolve()
  env.login()
  const newMail = mail().claimMail('mail.1')
  const newRefresh = checkin().refreshStatus()
  mailBody.resolve({ summary: { unreadCount: 99 }, claimedMailKeys: ['mail.1'], grantedAttachments: [] })
  pending.get('/api/v1/checkin/claim')[0].resolve(json({ message: '旧会话错误' }, 503))
  pending.get('/api/v1/checkin')[0].resolve(json({ canClaimToday: false, dayIndex: 1 }))
  await Promise.all([oldMail, oldClaim, oldRefresh])
  assert.equal(mail().actionBusyKey, 'claim:mail.1')
  assert.equal(mail().summary.unreadCount, 0)
  assert.equal(checkin().error, null)
  assert.equal(checkin().status, null)
  assert.equal(useGameStore.getState().notice, null)
  const dedupedRefresh = checkin().refreshStatus()
  assert.equal(pending.get('/api/v1/checkin').length, 2)
  pending.get('/api/v1/checkin')[1].resolve(json({ canClaimToday: true, dayIndex: 2 }))
  pending.get('/api/v1/mails/mail.1/claim')[1].resolve(json({ summary: { unreadCount: 1 }, claimedMailKeys: [], grantedAttachments: [] }))
  await Promise.all([newMail, newRefresh, dedupedRefresh])
  assert.equal(checkin().status.dayIndex, 2)
  assert.equal(mail().summary.unreadCount, 1)
})

// C3：验证 Store 真实 HTTP 入口及退出失败后的恢复；浏览器 Cookie 应用时序另做回环验证。
test('退出完成前不发出下一次登录；真实 HTTP 失败进入可恢复状态', async t => {
  const releaseLogout = deferred()
  const logoutStarted = deferred()
  const calls = []
  let failLogout = true
  setup(t, async (input, init) => {
    const path = new URL(input).pathname
    calls.push(path)
    if (path === '/api/v1/auth/session') return json(authDto('a'))
    if (path === '/api/v1/auth/logout') {
      if (failLogout) return json({ message: '暂不可用' }, 503)
      logoutStarted.resolve()
      return releaseLogout.promise
    }
    if (path === '/api/v1/auth/login') return json(authDto(JSON.parse(init.body).account))
    if (path === '/api/v1/chat/stickers/sync') return json({ stickers: [], tombstones: [] })
    assert.fail(`未预期请求 ${path}`)
  })
  const store = useAccountStore.getState
  assert.equal(await store().restoreSession(), true)
  const originalGeneration = getSessionGeneration()
  store().updateDisplayName('新道号')
  assert.equal(getSessionGeneration(), originalGeneration)
  assert.equal(await store().logout(), false)
  assert.equal(store().logoutState, 'failed')
  assert.equal(getSessionAccount(), null)
  failLogout = false
  const logout = store().logout()
  const login = store().loginWithAuth('b', 'test-password')
  await logoutStarted.promise
  assert.equal(store().logoutState, 'pending')
  assert.ok(!calls.includes('/api/v1/auth/login'))
  releaseLogout.resolve(new Response(null, { status: 204 }))
  assert.equal(await logout, true)
  assert.equal((await login).success, true)
  assert.equal(store().logoutState, 'idle')
  assert.equal(getSessionAccount()?.playerId, account('b').playerId)
})

// 独立的 HTTP 验证器可被压缩代理重写，不能替代批次指纹或分表修订号。
test('配表首登一个整包，重登校验清单，变更只取指定分表；混版、迟到和取消不发布半批', async t => {
  const calls = []
  const queued = []
  const env = setup(t, async (input, init) => {
    const path = new URL(input).pathname
    assert.ok(path.startsWith('/api/v1/catalog/'))
    assert.equal(init.credentials, 'omit')
    calls.push([path.split('/').at(-1), init.cache, init.headers.get('If-None-Match')])
    const reply = queued.shift()
    assert.ok(reply, '收到多余的配表请求')
    return reply
  })
  function expect(...expected) {
    assert.deepEqual(calls.splice(0), expected)
    assert.equal(queued.length, 0)
  }
  const anchors = [Object.fromEntries('level hp mp ad ap armor mr acc eva crit cavoid breakPt parry hpRegen mpRegen'.split(' ').map(key => [key, 1]))]
  const sections = {
    actions: [], maps: [{ nodes: [{ name: '山门' }] }], encounters: [], dungeons: [], items: [], equipment: [],
    'base-attributes': anchors, abilities: [], buildings: [], buffs: [], triggers: { maxTriggersPerList: 4, equalTolerance: 1e-6 },
  }
  const revisions = Object.fromEntries(Object.keys(sections).map(name => [name, name + '-1']))
  const snapshot = (fingerprint, changed = {}, data = {}) => ({
    manifest: { fingerprint, revisions: { ...revisions, ...changed } },
    manifestTag: 'W/"manifest-' + fingerprint + '"',
    sections: { ...sections, ...data },
  })
  function headers(fingerprint, revision) {
    const result = new Headers({ ETag: 'W/"http-gzip"' })
    if (fingerprint) result.set('X-Game-Data-Fingerprint', fingerprint)
    if (revision) result.set('X-Game-Data-Revision', revision)
    return result
  }
  const reply = (body, fingerprint, revision) => Response.json(body, { headers: headers(fingerprint, revision) })
  function pending(fingerprint, revision) {
    const read = deferred()
    const body = deferred()
    queued.push({ ok: true, status: 200, headers: headers(fingerprint, revision), json() { read.resolve(); return body.promise } })
    return { reading: read.promise, resolve: body.resolve }
  }
  const manifest = tag => ['manifest', 'no-store', tag]
  const bootstrap = ['bootstrap', 'reload', null]
  const initial = snapshot('base')
  queued.push(reply(initial, 'base'))
  const first = await fetchGameCatalog()
  expect(['bootstrap', 'no-cache', null])
  assert.equal(getCatalogFingerprint(), 'base')
  assert.throws(() => { first.maps[0].nodes[0].name = '个人驻地' }, TypeError)
  setSessionAccount(account('b'))
  queued.push(new Response(null, { status: 304, headers: headers('base') }))
  const repeated = await fetchGameCatalog()
  expect(manifest(initial.manifestTag))
  for (const key of Object.keys(first)) assert.equal(repeated[key], first[key])
  assert.equal(repeated.maps[0].nodes[0].name, '山门')

  const changed = snapshot('changed', { items: 'items-2', triggers: 'triggers-2' })
  queued.push(reply(changed.manifest, 'changed'), reply([{ id: 'new' }], 'changed', 'items-2'))
  const late = pending('changed', 'triggers-2')
  const loading = fetchGameCatalog()
  await late.reading
  assert.equal(getCatalogFingerprint(), 'base')
  late.resolve({ maxTriggersPerList: 5, equalTolerance: 1e-6 })
  const updated = await loading
  expect(manifest(initial.manifestTag), ['items', 'no-cache', null], ['triggers', 'no-cache', null])
  assert.equal(updated.items[0].id, 'new')
  assert.equal(updated.triggerSpec.maxTriggersPerList, 5)
  assert.equal(updated.maps, first.maps)
  assert.equal(getCatalogFingerprint(), 'changed')

  const replaced = snapshot('all', Object.fromEntries(Object.keys(sections).map(name => [name, name + '-new'])))
  queued.push(reply(replaced.manifest, 'all'), reply(replaced, 'wrong'))
  await assert.rejects(fetchGameCatalog(), /游戏数据版本已更新/)
  expect(manifest('W/"http-gzip"'), bootstrap)
  assert.equal(getCatalogFingerprint(), 'changed')

  queued.push(reply(replaced.manifest, 'all'), reply(replaced, 'all'))
  await fetchGameCatalog()
  expect(manifest('W/"http-gzip"'), bootstrap)
  assert.equal(getCatalogFingerprint(), 'all')

  const next = snapshot('next', { ...replaced.manifest.revisions, triggers: 'triggers-3' })
  queued.push(reply(next.manifest, 'next'), reply(sections.triggers, 'next', 'other-revision'))
  const retry = pending('next')
  const mixed = fetchGameCatalog()
  await retry.reading
  assert.equal(getCatalogFingerprint(), 'all')
  retry.resolve(next)
  await mixed
  expect(manifest(replaced.manifestTag), ['triggers', 'no-cache', null], bootstrap)
  assert.equal(getCatalogFingerprint(), 'next')

  queued.push(new Response(null, { status: 304, headers: headers(null) }), reply(next, null))
  await assert.rejects(fetchGameCatalog(), /游戏数据版本已更新/)
  expect(manifest(next.manifestTag), bootstrap)
  queued.push(reply(initial.manifest, 'next'), reply(initial, 'next'))
  await assert.rejects(fetchGameCatalog(), /游戏数据版本已更新/)
  expect(manifest(next.manifestTag), bootstrap)
  queued.push(reply(initial.manifest, null), reply(snapshot('broken', {}, { 'base-attributes': [] }), 'broken'))
  await assert.rejects(fetchGameCatalog(), /锚点无效/)
  expect(manifest(next.manifestTag), bootstrap)
  assert.equal(getCatalogFingerprint(), 'next')

  // 即使底层读取忽略 abort 并迟到，也不能覆盖已生效的配表。
  for (const superseded of [false, true]) {
    const controller = new AbortController()
    const slow = pending('late')
    const old = fetchGameCatalog(controller.signal)
    await slow.reading
    if (superseded) {
      queued.push(new Response(null, { status: 304, headers: headers('next') }))
      await fetchGameCatalog()
    } else controller.abort()
    slow.resolve({ ...next.manifest, fingerprint: 'late' })
    await assert.rejects(old, { name: 'AbortError' })
    expect(...(superseded ? [manifest(next.manifestTag), manifest(next.manifestTag)] : [manifest(next.manifestTag)]))
    assert.equal(getCatalogFingerprint(), 'next')
  }
  const socket = env.login()
  const hello = await socket.sendHello()
  assert.equal(JSON.parse(new TextDecoder().decode(hello.payload)).gameDataFingerprint, 'next')
})

test('检测到服务端非 Snapshot 序号跳号断层时主动关闭连接触发重同步', async t => {
  const env = setup(t)
  const socket = env.login()
  await socket.sendHello()
  await socket.hello()
  await socket.deliver(Wire.Snapshot, snapshot(account('a').playerId, 1))
  assert.equal(env.sockets.length, 1)

  // 人为跳过一个序号（正常应为上一帧 + 1），应触发断开重同步。
  socket.sequence += 1
  await socket.deliver(Wire.SnapshotDelta, {
    baseStateVersion: 1,
    stateVersion: 2,
    changedSections: {},
  })
  assert.equal(socket.readyState, 3)
})

test('shallowEqualTriggerMap 与快照合并：仅修改 casting-ability 的 abilityId 时不被误判相等吞没', async () => {
  const baseRule = {
    dependency: 'target-enemy',
    condition: 'casting-ability',
    comparator: 'is-active',
    value: 0,
    buffId: null,
    abilityId: 'ability.tiangang-duanyue',
  }
  const nextRule = {
    ...baseRule,
    abilityId: 'ability.gangqi-huti',
  }
  assert.equal(
    shallowEqualTriggerMap(
      { 'ability.slash': [baseRule] },
      { 'ability.slash': [{ ...baseRule }] },
    ),
    true,
  )
  assert.equal(
    shallowEqualTriggerMap(
      { 'ability.slash': [baseRule] },
      { 'ability.slash': [nextRule] },
    ),
    false,
  )

  const pid = account('a').playerId
  const initialSnap = await decodePlayerSnapshotDto(snapshot(pid, 10))
  initialSnap.combat = {
    ...initialSnap.combat,
    abilityTriggers: { 'ability.slash': [baseRule] },
  }
  useGameStore.getState().applySnapshot(initialSnap)
  assert.equal(
    useGameStore.getState().combat?.abilityTriggers?.['ability.slash']?.[0]?.abilityId,
    'ability.tiangang-duanyue',
  )

  useGameStore.getState().applyPatch({
    stateVersion: 11,
    combat: {
      ...initialSnap.combat,
      abilityTriggers: { 'ability.slash': [nextRule] },
    },
  })
  assert.equal(
    useGameStore.getState().combat?.abilityTriggers?.['ability.slash']?.[0]?.abilityId,
    'ability.gangqi-huti',
  )
})

test('切号与登出立即清零坊市云游散修传音议价红点计数，防止跨账号残留', async t => {
  setup(t, async (input, init) => {
    const path = new URL(input).pathname
    if (path === '/api/v1/auth/session') return json(authDto('a'))
    if (path === '/api/v1/auth/login') return json(authDto(JSON.parse(init.body).account))
    if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 })
    if (path === '/api/v1/chat/stickers/sync') return json({ stickers: [], tombstones: [] })
    assert.fail(`未预期请求 ${path}`)
  })
  const store = useAccountStore.getState
  assert.equal(await store().restoreSession(), true)
  useMarketStore.getState().setNpcOfferBadgeCount(4)
  assert.equal(useMarketStore.getState().npcOfferBadgeCount, 4)
  assert.equal((await store().loginWithAuth('b', 'test-password')).success, true)
  assert.equal(useMarketStore.getState().npcOfferBadgeCount, 0)
  useMarketStore.getState().setNpcOfferBadgeCount(2)
  assert.equal(await store().logout(), true)
  assert.equal(useMarketStore.getState().npcOfferBadgeCount, 0)
})

test('前向未知下行协议消息类型：推进序号不断连、不弹解析报错并主动触发版本探针', async t => {
  _resetVersionStateForTest()
  let versionProbeCount = 0
  const env = setup(t, async input => {
    const path = new URL(input).pathname
    if (path === '/api/v1/version') {
      versionProbeCount += 1
      return json({ version: 'dev', gameDataFingerprint: 'test', protocolVersion: 1 })
    }
    assert.fail(`未预期请求 ${path}`)
  })
  const socket = env.login()
  await socket.hello(getCatalogFingerprint() || 'test')
  await socket.deliver(Wire.Snapshot, snapshot(account().playerId, 10))
  assert.equal(useGameStore.getState().connection, 'online')
  useGameStore.getState().setNotice(null)

  // 构造魔数/版本/编码/UUID/序号/长度均合法、仅消息号超出已知上限（如未来新增 type=99）的帧
  const validBase = new Uint8Array(encodeJsonEnvelope(Wire.ForumSummary, createRequestId(), ++socket.sequence, { unreadQuestionCount: 0 }))
  validBase[6] = 99
  assert.throws(() => decodeEnvelope(validBase), err => err instanceof UnknownWireMessageTypeError && err.rawType === 99 && err.sequence === socket.sequence)

  socket.dispatchEvent(new MessageEvent('message', { data: validBase.buffer }))
  await gameClient.messageChain

  assert.equal(socket.readyState, WebSocket.OPEN, '前向未知消息类型不得触发断连重连')
  assert.equal(useGameStore.getState().notice, null, '前向未知消息类型不得向玩家弹协议解析报错')
  assert.equal(versionProbeCount, 1, '收到前向未知消息类型应主动探测 /api/v1/version 自愈')

  // 紧随其后的正常 SnapshotDelta（序号连续 +1）应正常提交，不误判为序号断层
  await socket.deliver(Wire.SnapshotDelta, delta(11))
  assert.equal(socket.readyState, WebSocket.OPEN)
  assert.equal(useGameStore.getState().version, 11)

  // 非法编码（codec=99）仍必须按普通解析失败处理，不能被前向降级吞掉
  const badCodec = new Uint8Array(encodeJsonEnvelope(Wire.ForumSummary, createRequestId(), ++socket.sequence, {}))
  badCodec[7] = 99
  assert.throws(() => decodeEnvelope(badCodec), err => !(err instanceof UnknownWireMessageTypeError))
  socket.dispatchEvent(new MessageEvent('message', { data: badCodec.buffer }))
  await gameClient.messageChain
  assert.equal(useGameStore.getState().notice, '协议消息类型或编码无效。')
})

test('formatDisplayVersion 剥离构建哈希元数据仅展示主版本号', () => {
  assert.equal(formatDisplayVersion('v0.3.28+a8f0e0d6'), 'v0.3.28')
  assert.equal(formatDisplayVersion('v0.3.28'), 'v0.3.28')
  assert.equal(formatDisplayVersion('dev'), 'dev')
})

test('握手保护拒绝须保留错误帧的通用提示，重试连接不继承上次原因', async t => {
  const env = setup(t)
  const socket = env.login()
  const { requestId } = await socket.sendHello()
  await socket.deliver(Wire.Error, { requestId, code: 'ACCOUNT_RISK_REJECTED', message: '账号保护' }, requestId)
  socket.close(4006)
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.wsError.riskCheckFailed')
  assert.equal(useGameStore.getState().connection, 'offline')
  assert.equal(env.pendingRetries(), 0)
  gameClient.connect()
  const retry = env.sockets.at(-1)
  await retry.hello(getCatalogFingerprint() || 'test')
  retry.close(4006)
  assert.equal(useGameStore.getState().disconnectReason, 'common.net.deviceQuotaExceeded')
  assert.equal(env.pendingRetries(), 0)
})

test('第 26 轮回归：开源桩 4005~4008 停止重连映射', async t => {
  assert.equal(ANTI_MULTI_CLOSE_NOTICE_KEYS[4005], 'common.net.kickedByOther')
  assert.equal(ANTI_MULTI_CLOSE_NOTICE_KEYS[4006], 'common.net.deviceQuotaExceeded')
  assert.equal(ANTI_MULTI_CLOSE_NOTICE_KEYS[4007], 'common.net.deviceCheckFailed')
  assert.equal(ANTI_MULTI_CLOSE_NOTICE_KEYS[4008], 'common.net.duplicateSession')
})

extension?.register({ ...compiled.exports, setup, authDto, json })

test('破境与第二队列增量各自推进，元神独立位置、行动、暂停及功法不覆盖本体', async t => {
  const socket = setup(t).login()
  await socket.hello(getCatalogFingerprint() || 'test')
  const full = snapshot(account().playerId)
  await socket.deliver(Wire.Snapshot, full)
  const data = Object.fromEntries(full.sections.map(row => [row.section, row.data]))
  const poJing = { stage: 'jieying', enemyName: '丹成九品·天诛', progress: 44, danMaxHp: 4000, stageSeconds: 55, windowSeconds: 3, threshold: 30 }
  const action = { id: 'trial', actionName: '破境', actionType: 'combat', executionKind: 'tribulation', status: 'running',
    intent: { actionId: 'action.combat.pojing' }, expedition: { poJing, phase: 'combat', encounterId: 'encounter.pojing',
      phaseElapsedSeconds: 0, phaseDurationSeconds: 0, playerHitpoints: 92, playerManapoints: 48, seed: 42,
      battleElapsedSeconds: 60, playerNextAttackAtSeconds: 2, playerAttackCount: 1, playerThreat: 10, waveNumber: 1, outcome: 0, enemies: [], playerBuffs: [] } }
  await socket.deliver(Wire.SnapshotDelta, delta(6, { changedSections: [section('action_queue', [action])] }))
  assert.deepEqual(useGameStore.getState().queue.entries[0].expedition.poJing, poJing)
  const yuanshen = {
    world: { ...data.world, nodeId: 'node.test' }, combat: data.combat, buffs: [],
    actionQueue: [{ id: 'meditate', status: 'running', intent: { actionId: 'cultivation.draw-qi', repeatCount: -1 } }],
    settings: { settings: { ...data.settings.settings, queuePaused: true } },
    loadout: { ...data.loadout, abilitySlots: [{ abilityId: 'ability.test', level: 1 }] },
  }
  await socket.deliver(Wire.SnapshotDelta, delta(7, { changedSections: [section('world', { ...data.world, yuanshen }), section('action_queue', [])] }))
  const { queue, world, combat } = useGameStore.getState()
  assert.equal(world.yuanshen.world.nodeId, 'node.test')
  assert.equal(world.yuanshen.queue.entries[0].remainingRepeats, -1)
  assert.equal(world.yuanshen.queue.paused, true)
  assert.equal(world.yuanshen.combat.abilitySlots[0].abilityId, 'ability.test')
  assert.equal(queue.entries.length, 0)
  assert.equal(queue.paused, false)
  assert.equal(world.yuanshen.combat.abilitySlots.length, 5)
  assert.equal(combat.abilitySlots[0].abilityId, null)
})
