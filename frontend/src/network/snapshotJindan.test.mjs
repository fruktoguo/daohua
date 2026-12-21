import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SNAPSHOT_SCHEMA_VERSION } from './snapshotSchemaGate.ts'

const { useGameStore } = await import('../game/gameStore.ts')
const { decodePlayerSnapshotDeltaDto } = await import('./snapshot.ts')

test('金丹渡劫战败增量在未破首重且不足半层时仍保留开劫记录与历劫层数', async () => {
  const current = useGameStore.getState().toSnapshotView()
  const patch = await decodePlayerSnapshotDeltaDto({
    playerId: current.playerId,
    stateVersion: 2,
    lastSimulatedAt: '2026-12-21T00:00:01Z',
    changedSections: [{
      section: 'progression', schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      data: { realmLevel: 42, experience: 0, jindanHasStarted: true, jindanFailureStacks: 2, jindanCanTribulate: false },
    }],
  }, current)
  assert.equal(patch.stats.jindanHasStarted, true)
  assert.equal(patch.stats.jindanFailureStacks, 2)
  assert.equal(patch.stats.jindanCanTribulate, false)
})
