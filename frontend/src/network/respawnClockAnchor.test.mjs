import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { SNAPSHOT_SCHEMA_VERSION } from './snapshotSchemaGate.ts'

const { useGameStore } = await import('../game/gameStore.ts')
const { decodePlayerSnapshotDto } = await import('./snapshot.ts')

const hash = text => createHash('sha256').update(text).digest('hex')

/** 与 CombatArena 一致的实时估算服务端时钟（快照墙钟 + 本地流逝） */
function estimateServerNowMs() {
  const state = useGameStore.getState()
  return state.serverTimeUnixMilliseconds + Math.max(0, performance.now() - state.lastSyncPerformanceTime)
}

/** 与 CombatArena 一致的战斗倒地复活截止时间（锚定队列模拟时刻而非实时估算墙钟） */
function computeRespawnCompletesAtMs(battleElapsedSeconds, respawnAtSeconds) {
  const state = useGameStore.getState()
  const remainingMs = Math.max(0, (respawnAtSeconds - battleElapsedSeconds) * 1000)
  return state.queueServerTimeUnixMilliseconds + remainingMs
}

function buildSnapshotDto(playerId, lastSimulatedAtIso, headUpdatedAtIso, stateVersion = 10) {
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
  const mkSection = (section, data) => ({
    section,
    data,
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    minReaderSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    sectionVersion: stateVersion,
    updatedAt: lastSimulatedAtIso,
    checksum: hash(JSON.stringify(data)),
  })
  const sections = [
    mkSection('progression', { realmLevel: 1 }),
    mkSection('world', { availableActionIds: [], encounterIds: [], npcs: [], buildings: [], nodeBuildings: [], monsters: [] }),
    mkSection('combat', {
      attributes: attrs,
      resources: { hitpoints: 0, manapoints: 24100, maxHitpoints: 13500, maxManapoints: 26600 },
      skills: { castRemainingMilliseconds: 0, cooldowns: {} },
    }),
    mkSection('settings', {
      settings: { avatar: 'default', loopEnabled: false, autoTravelEnabled: false, queuePaused: false, autoUseSlots: [] },
      presence: 1,
    }),
    mkSection('loadout', {
      coreAttributes: { staminaLevel: 1, meridiansLevel: 1, attackLevel: 1, boneLevel: 1, agilityLevel: 1, consciousnessLevel: 1 },
      equipment: [],
      abilitySlots: [],
      learnedAbilityIds: [],
    }),
    mkSection('buffs', []),
    mkSection('action_queue', []),
    mkSection('duel', { encounterCharges: 0, cooldownUntilUnixSeconds: 0 }),
  ]
  const headChecksum = hash([...sections].sort((a, b) => a.section.localeCompare(b.section))
    .map(row => `${row.section}:${row.sectionVersion}:${row.checksum}`).join('|'))
  return {
    playerId,
    stateVersion,
    displayName: '沐云笙',
    lastSimulatedAt: lastSimulatedAtIso,
    assets: [],
    sections,
    head: {
      playerId,
      stateVersion,
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      minReaderSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
      checksum: headChecksum,
      updatedAt: headUpdatedAtIso,
    },
  }
}

test('倒地复活读条锚定：非队列补丁、UnitInspect 同模拟时刻补丁、宽限期重连与时钟推进均不回弹重置', async t => {
  const originalPerfNow = performance.now.bind(performance)
  let fakePerfNow = 100_000
  performance.now = () => fakePerfNow
  t.after(() => {
    performance.now = originalPerfNow
    useGameStore.getState().resetGameStore()
  })

  useGameStore.getState().resetGameStore()
  const pid = '50000000-0000-4000-8000-000000000099'
  const t0Ms = Date.parse('2026-12-06T04:00:00.000Z')
  const battleElapsedAtDeath = 50
  const respawnAtSeconds = 230 // 180s 复活读条

  // 1. 阵亡瞬间收到快照：倒计时基准锁定在 t0Ms，截止点为 t0Ms + 180_000。
  const baseSnap = {
    ...useGameStore.getState().toSnapshotView(),
    playerId: pid,
    version: 1,
    serverTimeUnixSeconds: t0Ms / 1000,
    serverTimeUnixMilliseconds: t0Ms,
    queueServerTimeUnixMilliseconds: t0Ms,
  }
  useGameStore.getState().applySnapshot(baseSnap)
  const expectedDeadlineMs = t0Ms + 180_000
  assert.equal(computeRespawnCompletesAtMs(battleElapsedAtDeath, respawnAtSeconds), expectedDeadlineMs)
  assert.equal(expectedDeadlineMs - estimateServerNowMs(), 180_000)

  // 2. 经过 18.2s 后收到非队列补丁（如 world 更新）并重算：截止点不变，剩余单调递减为 161.8s。
  fakePerfNow += 18_200
  useGameStore.getState().applyPatch({
    playerId: pid,
    version: 2,
    serverTimeUnixSeconds: t0Ms / 1000,
    serverTimeUnixMilliseconds: t0Ms,
    world: useGameStore.getState().world,
    queueEntriesUpdated: false,
  })
  assert.equal(useGameStore.getState().queueServerTimeUnixMilliseconds, t0Ms)
  assert.equal(useGameStore.getState().lastQueueSyncPerformanceTime, 100_000)
  assert.equal(computeRespawnCompletesAtMs(battleElapsedAtDeath, respawnAtSeconds), expectedDeadlineMs)
  assert.equal(expectedDeadlineMs - estimateServerNowMs(), 161_800)

  // 3. 经过 35s 后触发 UnitInspect（同 lastSimulatedAt 下推 action_queue）：不得覆写队列同步锚点。
  fakePerfNow = 100_000 + 35_000
  useGameStore.getState().applyPatch({
    playerId: pid,
    version: 3,
    serverTimeUnixSeconds: t0Ms / 1000,
    serverTimeUnixMilliseconds: t0Ms,
    queue: useGameStore.getState().queue,
    queueEntriesUpdated: true,
  })
  assert.equal(useGameStore.getState().queueServerTimeUnixMilliseconds, t0Ms)
  assert.equal(useGameStore.getState().lastQueueSyncPerformanceTime, 100_000)
  assert.equal(computeRespawnCompletesAtMs(battleElapsedAtDeath, respawnAtSeconds), expectedDeadlineMs)
  assert.equal(expectedDeadlineMs - estimateServerNowMs(), 145_000)

  // 4. 宽限期 46.4s 时刷新重连：服务端缓存快照 lastSimulatedAt=T0、head.updatedAt=T0+46.4s，
  // 解码与合入后剩余应直接衔接为 133.6s，不重置回 180.0s。
  fakePerfNow = 200_000
  const reconnectDto = buildSnapshotDto(
    pid,
    new Date(t0Ms).toISOString(),
    new Date(t0Ms + 46_400).toISOString(),
    10,
  )
  const decodedReconnect = await decodePlayerSnapshotDto(reconnectDto)
  assert.equal(decodedReconnect.serverTimeUnixMilliseconds, t0Ms + 46_400)
  assert.equal(decodedReconnect.queueServerTimeUnixMilliseconds, t0Ms)
  useGameStore.getState().applySnapshot(decodedReconnect)
  assert.equal(useGameStore.getState().lastSyncPerformanceTime, 200_000)
  assert.equal(useGameStore.getState().lastQueueSyncPerformanceTime, 200_000 - 46_400)
  assert.equal(computeRespawnCompletesAtMs(battleElapsedAtDeath, respawnAtSeconds), expectedDeadlineMs)
  assert.equal(expectedDeadlineMs - estimateServerNowMs(), 133_600)

  // 5. 重连后再过 5s 收到滞后同模拟时刻 UnitInspect 增量（lastSimulatedAt=T0 < serverTime）：
  // 估算墙钟绝不倒拨，剩余继续递减至 128.6s。
  fakePerfNow = 205_000
  useGameStore.getState().applyPatch({
    playerId: pid,
    version: 11,
    serverTimeUnixSeconds: t0Ms / 1000,
    serverTimeUnixMilliseconds: t0Ms,
    queue: useGameStore.getState().queue,
    queueEntriesUpdated: true,
  })
  assert.equal(useGameStore.getState().serverTimeUnixMilliseconds, t0Ms + 46_400)
  assert.equal(useGameStore.getState().queueServerTimeUnixMilliseconds, t0Ms)
  assert.equal(expectedDeadlineMs - estimateServerNowMs(), 128_600)

  // 6. 到达 60s 时服务端因 Buff 到期推进模拟（battleElapsed=110，剩余 120s）：
  // 锚点同步前移到 T0+60s，绝对截止点仍精确保持 T0+180s。
  fakePerfNow = 200_000 + 13_600 // 距 T0 恰好 60s
  useGameStore.getState().applyPatch({
    playerId: pid,
    version: 12,
    serverTimeUnixSeconds: (t0Ms + 60_000) / 1000,
    serverTimeUnixMilliseconds: t0Ms + 60_000,
    queue: useGameStore.getState().queue,
    queueEntriesUpdated: true,
  })
  assert.equal(useGameStore.getState().serverTimeUnixMilliseconds, t0Ms + 60_000)
  assert.equal(useGameStore.getState().queueServerTimeUnixMilliseconds, t0Ms + 60_000)
  assert.equal(useGameStore.getState().lastSyncPerformanceTime, fakePerfNow)
  assert.equal(useGameStore.getState().lastQueueSyncPerformanceTime, fakePerfNow)
  assert.equal(computeRespawnCompletesAtMs(battleElapsedAtDeath + 60, respawnAtSeconds), expectedDeadlineMs)
  assert.equal(expectedDeadlineMs - estimateServerNowMs(), 120_000)
})
