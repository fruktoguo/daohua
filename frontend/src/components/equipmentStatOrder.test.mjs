import '../../test-loader.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { SNAPSHOT_SCHEMA_VERSION } from '../network/snapshotSchemaGate.ts'

const { DEFAULT_EQUIPMENT_STAT_ORDER } = await import('../game/equipmentStatOrder.ts')
const { editStatOrder } = await import('./equipmentStatOrderDraft.ts')
const { useGameStore } = await import('../game/gameStore.ts')
const { decodePlayerSnapshotDeltaDto } = await import('../network/snapshot.ts')

test('顺位点选可取消；两点交换与拖放仅交换目标两项，拖放覆盖此前点选且不修改原快照', () => {
  const order = Object.freeze([...DEFAULT_EQUIPMENT_STAT_ORDER])
  const initial = { order, selected: null }
  const selected = editStatOrder(initial, { target: 0 })
  assert.deepEqual(editStatOrder(selected, { target: 0 }), initial)
  const expected = [...order]
  expected[0] = order[11]
  expected[11] = order[0]
  assert.deepEqual(editStatOrder(selected, { target: 11 }), { order: expected, selected: null })
  const dragging = editStatOrder(initial, { target: 2 })
  assert.deepEqual(editStatOrder(dragging, { source: 11, target: 0 }), { order: expected, selected: null })
})

test('角色顺位由装配分段独立更新，重复推送复用引用，拒绝重复项且角色退出后复位', async () => {
  const state = useGameStore.getState
  state().applySnapshot({ ...state().toSnapshotView(), version: 1 })
  const decode = equipmentStatOrder => decodePlayerSnapshotDeltaDto({
    playerId: state().playerId, stateVersion: state().version + 1,
    lastSimulatedAt: '2026-12-25T00:00:01Z',
    changedSections: [{
      section: 'loadout', schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      data: {
        coreAttributes: { staminaLevel: 1, meridiansLevel: 1, attackLevel: 1, boneLevel: 1, agilityLevel: 1, consciousnessLevel: 1 },
        equipment: [], abilitySlots: [], learnedAbilityIds: [], equipmentStatOrder,
      },
    }],
  }, state().toSnapshotView())
  const order = [...DEFAULT_EQUIPMENT_STAT_ORDER].reverse()
  state().applyPatch(await decode(order))
  assert.deepEqual(state().toSnapshotView().equipmentStatOrder, order)
  const saved = state().equipmentStatOrder
  state().applyPatch(await decode([...order]))
  assert.equal(state().equipmentStatOrder, saved)
  await assert.rejects(decode([...order.slice(1), order[1]]), /equipmentStatOrder/)
  state().resetGameStore()
  assert.deepEqual(state().equipmentStatOrder, DEFAULT_EQUIPMENT_STAT_ORDER)
})

test('炼化预览按草稿与穿戴逐件折算，专属任一列占位都排除本件通用', async () => {
  const { previewStatOrder } = await import('./equipmentStatOrderDraft.ts')
  const order = [...DEFAULT_EQUIPMENT_STAT_ORDER]
  ;[order[0], order[7]] = [order[7], order[0]]
  const catalog = [
    { equipmentId: 'a', rankedFlatStats: [5, 0], rankedBaseStatRatios: [0, 0.09], universalFlatStat: 1, universalBaseStatRatio: 0.005 },
    { equipmentId: 'b', rankedFlatStats: [0, 3], universalFlatStat: 2, universalBaseStatRatio: 0.01 },
  ]
  const rows = previewStatOrder(order, [{ itemId: 'a', enhancementLevel: 1 }, { itemId: 'b', enhancementLevel: 0 }], catalog)
  assert.equal(rows.length, 12)
  assert.deepEqual(rows[0].sources.map(s => s.universal), [false, true])
  assert.equal(rows[0].flat, 174)
  assert.equal(rows[0].ratio, 0.02)
  assert.equal(rows[1].flat, 3)
  assert.equal(rows[1].ratio, 0.09 * 1.05)
  assert.equal(rows[5].flat, 4 * 1.05 + 8)
  assert.equal(rows[5].ratio, 0.01 * 1.05 + 0.02)
  assert.equal(rows[6].flat, 2 * 1.05 + 4)
  assert.equal(rows[6].ratio, 0.005 * 1.05 + 0.01)
  assert.equal(rows[8].flat, 7 * 1.05 + 14)
  assert.equal(rows[8].ratio, 0.005 * 1.05 + 0.01)
})
