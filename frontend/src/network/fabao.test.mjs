import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
const { useGameStore } = await import('../game/gameStore.ts')
const { decodePlayerSnapshotDeltaDto } = await import('./snapshot.ts')
const { completeResourceRegeneration } = await import('../game/simulator/engine/resourceBoundaries.ts')

const fabao = { fabaoItemId: 'item.fabao-bihuozhao', jindanThreshold: 50, fabaoThreshold: 60, fabaoEnabled: true,
  jindanMana: 800, maxJindanMana: 2000, fabaoMana: 500, maxFabaoMana: 10000 }

test('法宝：仅顶层余额变化的增量可清零与卸下，配置越界拒绝整帧', async () => {
  const store = useGameStore.getState()
  const current = { ...store.toSnapshotView(), playerId: 'player-fabao', version: 1, fabao }
  store.applySnapshot(current)
  const dto = { playerId: current.playerId, stateVersion: 2, lastSimulatedAt: '2026-12-20T12:00:00Z', changedSections: [],
    fabao: { ...fabao, jindanMana: 0, fabaoItemId: '', fabaoEnabled: false, fabaoThreshold: -1, maxFabaoMana: 0 } }
  const decode = () => decodePlayerSnapshotDeltaDto(dto, current, new TextEncoder().encode(JSON.stringify(dto)), ['changedSections'])
  store.applyPatch(await decode())
  assert.deepEqual(store.toSnapshotView().fabao, dto.fabao)
  dto.fabao.jindanThreshold = 101
  await assert.rejects(decode, /储灵条件/)
  store.resetGameStore()
  assert.equal(store.toSnapshotView().fabao, undefined)
})

test('金丹：搜寻末秒与入战重合先提取再供灵，战内不重复回蓝', () => {
  const state = { hitpoints: 100, manapoints: 490, regenCarrySeconds: 4, fabao: { ...fabao },
    jindanActivePathId: 'jindan.hongjun', jindanPathGrades: { 'jindan.hongjun': 5 } }
  const head = { participation: null, expedition: { phase: 'Combat', battleElapsedSeconds: 0,
    playerHitpoints: 100, playerManapoints: 490, entryPreCombatHitpoints: 100, entryPreCombatManapoints: 490 } }
  const player = { state, actions: [head], markDirty: section => { state.dirty = section }, resolveAttributes: () => ({ maxHitpoints: 100, maxManapoints: 1000, hpRegen: 0, mpRegen: 40 }) }
  completeResourceRegeneration(player, {}, 1)
  assert.deepEqual([state.manapoints, state.fabao.jindanMana, state.fabao.fabaoMana], [190, 680, 1000])
  head.expedition.battleElapsedSeconds = 5
  completeResourceRegeneration(player, {}, 5)
  assert.deepEqual([state.manapoints, state.fabao.jindanMana, state.fabao.fabaoMana], [190, 680, 1000])
})
