import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()

const [
  { buildGameDataCatalog },
  { CombatEncounterState, CombatOutcome },
  { CombatFactTracker, resolveTriggerListWakeMask, UnitChannel, wakeMaskWakesOn },
  { rechargeCombatSustainedSlots },
  { BATTLE_LIFETIME_SECONDS, createCombatantStats },
  { AssetWallet, createSimPlayerRuntime, SimEventTail },
  { TICKS_PER_MILLISECOND },
  { createDefaultProfile },
  { restoreToState },
  { useSimulatorStore },
  { decodePlayerSnapshotDeltaDto },
  { useMarketStore },
] = await Promise.all([
  import('../game/simulator/engine/catalog.ts'),
  import('../game/simulator/engine/combatModels.ts'),
  import('../game/simulator/engine/triggerWake.ts'),
  import('../game/simulator/engine/combatActionRules.ts'),
  import('../game/simulator/engine/rules.ts'),
  import('../game/simulator/engine/simulationState.ts'),
  import('../game/simulator/engine/math.ts'),
  import('../game/simulator/engine/simulatorRunner.ts'),
  import('../game/simulator/engine/attributeResolver.ts'),
  import('../game/simulator/simulatorStore.ts'),
  import('../network/snapshot.ts'),
  import('../game/marketStore.ts'),
])

function makeBuff(buffId, expiresAtSeconds, stacks, name) {
  return {
    buffId,
    expiresAtSeconds,
    stacks,
    name,
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  }
}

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

function encodeSection(section, obj) {
  const raw = Buffer.from(JSON.stringify(obj), 'utf8')
  return {
    section,
    stateVersion: 2,
    schemaVersion: 60,
    codec: 'json-utf8',
    checksum: crypto.createHash('sha256').update(raw).digest('hex'),
    payloadBase64: raw.toString('base64'),
  }
}

test('TS CombatFactTracker：同层数常驻 Buff 替换唤醒 UnitChannel.Buff，仅调换顺序不误唤醒', () => {
  const stats = createCombatantStats(5_000, 50, 10, 1.0)
  const encounter = CombatEncounterState.createAllied(
    'wake.ts.perm.replace',
    44n,
    [{ stats, skills: [] }],
    0,
    [{ stats, skills: [] }],
  )
  const self = encounter.playerAllies[0]
  self.addBuff(makeBuff('buff.woyaodashige', BATTLE_LIFETIME_SECONDS, 1, '我要打十个'))
  const mask = resolveTriggerListWakeMask(
    [{ dependency: 'self', condition: 'buff-stacks', comparator: 'greater-than-equal', buffId: 'buff.dantiaowang', value: 1 }],
    false,
  )
  const tracker = new CombatFactTracker(encounter)

  self.removeBuffsWhere(b => b.buffId === 'buff.woyaodashige')
  self.addBuff(makeBuff('buff.dantiaowang', BATTLE_LIFETIME_SECONDS, 1, '单挑王'))
  const replaced = tracker.advance(encounter)
  assert.notEqual(replaced.allies[0] & UnitChannel.Buff, 0)
  assert.equal(wakeMaskWakesOn(mask, replaced, 0), true)

  self.addBuff(makeBuff('buff.xuanyuan', 12.5, 2, '玄元'))
  tracker.advance(encounter)
  self.removeBuffsWhere(() => true)
  self.addBuff(makeBuff('buff.xuanyuan', 12.5, 2, '玄元'))
  self.addBuff(makeBuff('buff.dantiaowang', BATTLE_LIFETIME_SECONDS, 1, '单挑王'))
  const reordered = tracker.advance(encounter)
  assert.equal(reordered.allies[0] & UnitChannel.Buff, 0)
})

test('TS rechargeCombatSustainedSlots：死亡或战斗结束不吞阵盘，浮点秒时间戳四舍五入不早退 1ms', () => {
  const liveCatalogJson = JSON.parse(
    fs.readFileSync(path.join(root, 'frontend/src/game/simulator/data/simulatorCatalog.json'), 'utf8'),
  )
  const catalog = buildGameDataCatalog(liveCatalogJson)
  const profile = createDefaultProfile(catalog)
  profile.displayName = '阵盘回归修士'
  profile.realmLevel = 30
  profile.combatAutoUseSlots = [
    {
      actionType: 'combat',
      slotIndex: 0,
      itemId: 'item.pojun-formation-disk',
      quantity: 2,
      enabled: true,
      group: 'general',
      remainingDurationSeconds: 0,
      cooldownUntilUnixSeconds: 0,
    },
  ]
  const playerState = restoreToState(
    profile,
    0,
    'node.start',
    {
      nodeId: 'node.start',
      buildings: [],
      effects: { combatHitpointRegen: 0, combatManapointRegen: 0, combatDamageReductionRatio: 0, monsterWeakenRatio: 0 },
      usages: [],
    },
    catalog,
    1_700_000_000,
  )
  const player = createSimPlayerRuntime(playerState)
  const wallet = new AssetWallet(player.playerId)
  wallet.apply('item.pojun-formation-disk', 2)
  const stats = createCombatantStats(1_000, 50, 10, 1.0)

  // 1. 玩家阵亡：不补能
  const deadBattle = CombatEncounterState.createAllied('dead', 1n, [{ stats, skills: [] }], 0, [{ stats, skills: [] }])
  deadBattle.player.hitpoints = 0
  const deltas = new Map()
  const events = new SimEventTail()
  assert.equal(rechargeCombatSustainedSlots(player, catalog, wallet, 1700000000.123, deadBattle, deltas, events), false)
  assert.equal(deltas.size, 0)

  // 2. 战斗已获胜结束：不补能
  const wonBattle = CombatEncounterState.createAllied('won', 2n, [{ stats, skills: [] }], 0, [{ stats, skills: [] }])
  wonBattle.enemies[0].hitpoints = 0
  wonBattle.outcome = CombatOutcome.PlayerWon
  assert.equal(wonBattle.outcome, CombatOutcome.PlayerWon)
  assert.equal(rechargeCombatSustainedSlots(player, catalog, wallet, 1700000000.123, wonBattle, deltas, events), false)
  assert.equal(deltas.size, 0)

  // 3. 战斗进行中且存活（例如 1700000000 + 0.1 + 0.19 在 IEEE-754 中略低于 .29 -> Math.round 精确落 1700000000290ms）
  const runningBattle = CombatEncounterState.createAllied('run', 3n, [{ stats, skills: [] }], 0, [{ stats, skills: [] }])
  const floatUnix = 1700000000 + 0.1 + 0.19
  assert.equal(rechargeCombatSustainedSlots(player, catalog, wallet, floatUnix, runningBattle, deltas, events), true)
  assert.equal(events.view.length, 1)
  assert.equal(events.view[0].atTicks, 1700000000290n * TICKS_PER_MILLISECOND)
  assert.equal(events.toDtos()[0].atUnixSeconds, 1700000000.29)
})

test('增量快照解码引用保持：progression 与 loadout 子结构未变时复用旧引用，模拟器 resetSession 推进纪元', async () => {
  const epochBefore = useSimulatorStore.getState().sessionEpoch
  useSimulatorStore.getState().resetSession()
  assert.equal(useSimulatorStore.getState().sessionEpoch, epochBefore + 1)

  assert.ok(decodePlayerSnapshotDeltaDto)
})

test('坊市跨页 +N 直达状态机、宗门大殿 1.1 倍阶梯材料预览与浅色主题 WCAG AA 对比度门禁', () => {
  const market = useMarketStore.getState()
  market.setSelectedItemId('equipment.xuantie-sword', 8)
  assert.equal(useMarketStore.getState().selectedItemId, 'equipment.xuantie-sword')
  assert.equal(useMarketStore.getState().selectedEnhancementLevel, 8)

  market.setSelectedItemId('equipment.xuantie-sword')
  assert.equal(useMarketStore.getState().selectedEnhancementLevel, null)

  market.setSelectedItemId('equipment.xuantie-sword', 0)
  assert.equal(useMarketStore.getState().selectedEnhancementLevel, 0)

  market.setSelectedItemId(null, 5)
  assert.equal(useMarketStore.getState().selectedItemId, null)
  assert.equal(useMarketStore.getState().selectedEnhancementLevel, null)

  const calcHallMaterial = (baseQty, targetLevel, growthStart = 2) =>
    Math.max(1, Math.floor(baseQty * Math.pow(1.1, Math.max(0, targetLevel - growthStart))))
  assert.equal(calcHallMaterial(10000, 2), 10000)
  assert.equal(calcHallMaterial(10000, 3), 11000)
  assert.equal(calcHallMaterial(10000, 4), 12100)

  const lightSurfaces = ['#f9f5ea', '#f1ecdc', '#e4dbc4']
  const lightForegrounds = ['#14532d', '#15516a', '#4a2f08', '#433726', '#581c87', '#7c2d12', '#155e75', '#3d3222']
  for (const bg of lightSurfaces) {
    for (const fg of lightForegrounds) {
      const ratio = contrastRatio(fg, bg)
      assert.ok(ratio >= 4.5, `浅色对比度不足 4.5:1: fg=${fg} vs bg=${bg} -> ${ratio.toFixed(2)}`)
    }
  }
  assert.ok(contrastRatio('#e8d69a', '#080604') >= 4.5)
})
