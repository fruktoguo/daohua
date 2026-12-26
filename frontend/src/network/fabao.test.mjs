import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
const { useGameStore } = await import('../game/gameStore.ts')
const { decodePlayerSnapshotDeltaDto } = await import('./snapshot.ts')
const { completeResourceRegeneration } = await import('../game/simulator/engine/resourceBoundaries.ts')

const fabao = { fabaoEnhancementLevel: 7, fabaoItemId: 'item.fabao-bihuozhao', jindanThreshold: 50, fabaoThreshold: 60, fabaoEnabled: true,
  jindanMana: 800, maxJindanMana: 2000, fabaoMana: 500, maxFabaoMana: 10000 }

test('法宝：仅顶层余额变化的增量可清零与卸下，配置越界拒绝整帧', async () => {
  const store = useGameStore.getState()
  const current = { ...store.toSnapshotView(), playerId: 'player-fabao', version: 1, fabao }
  store.applySnapshot(current)
  const dto = { playerId: current.playerId, stateVersion: 2, lastSimulatedAt: '2026-12-20T12:00:00Z', changedSections: [],
    fabao: { ...fabao, jindanMana: 0, fabaoEnhancementLevel: 0, fabaoItemId: '', fabaoEnabled: false, fabaoThreshold: -1, maxFabaoMana: 0 } }
  const decode = () => decodePlayerSnapshotDeltaDto(dto, current, new TextEncoder().encode(JSON.stringify(dto)), ['changedSections'])
  store.applyPatch(await decode())
  assert.deepEqual(store.toSnapshotView().fabao, dto.fabao)
  dto.fabao.fabaoEnhancementLevel = 7
  await assert.rejects(decode, /法宝强化等级/)
  dto.fabao.fabaoItemId = fabao.fabaoItemId
  for (const invalid of [-1, 1.1, 21, undefined]) {
    dto.fabao.fabaoEnhancementLevel = invalid
    await assert.rejects(decode, /fabaoEnhancementLevel|法宝强化等级/)
  }
  dto.fabao.fabaoEnhancementLevel = 20
  assert.equal((await decode()).fabao.fabaoEnhancementLevel, 20)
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

test('法宝：战斗与穿戴复用同一变体，强化独占；重装可用冻结件，处置不可用', async () => {
  const { createHash } = await import('node:crypto')
  const { fabaoKey, resolvePresetFabaoKey } = await import('../game/fabaoAssets.ts')
  const { getOccupiedEquipmentCounts, availableFabaoEntries } = await import('../game/ids.ts')
  const key = fabaoKey(fabao)
  const itemId = fabao.fabaoItemId
  const baseKey = `${itemId}#0`
  const data = [
    { id: '1', intent: { actionId: 'combat' }, status: 1, frozenFabaoKeys: [key, baseKey] },
    { id: '2', intent: { actionId: 'combat' }, status: 0, frozenFabaoKeys: [key] },
    { id: '3', intent: { actionId: 'enhance.equipment', targetItemId: itemId, parameters: { initialLevel: 7 } }, status: 0 },
  ]
  const current = { ...useGameStore.getState().toSnapshotView(), playerId: 'player-fabao', version: 1, fabao }
  const updatedAt = '2026-12-22T12:00:00Z'
  const dto = { playerId: current.playerId, stateVersion: 2, lastSimulatedAt: updatedAt, changedSections: [{
    section: 'action_queue', data, schemaVersion: 72, sectionVersion: 1, updatedAt,
    checksum: createHash('sha256').update(JSON.stringify(data)).digest('hex'),
  }] }
  const patch = await decodePlayerSnapshotDeltaDto(dto, current, new TextEncoder().encode(JSON.stringify(dto)), ['changedSections'])
  const entries = patch.queue.entries
  const locked = getOccupiedEquipmentCounts(undefined, entries)
  const inventory = [{ itemId, amount: 2 }, { itemId, variant: '+7', amount: 1 }]
  const catalog = [{ itemId, name: '避火罩' }, { itemId: 'item.fabao-sanshengjing', name: '三生镜' }]
  const choices = () => availableFabaoEntries(catalog, inventory, locked).map(e => [e.itemId, e.enhancementLevel, e.amount])
  assert.deepEqual(choices(), [[itemId, 0, 2]])
  assert.equal(resolvePresetFabaoKey(baseKey, fabao, inventory, locked, 43), baseKey)
  inventory[1].amount++
  assert.deepEqual(choices(), [[itemId, 0, 2], [itemId, 7, 1]])
  assert.equal(resolvePresetFabaoKey(baseKey, fabao, inventory, locked, 43), key)
  const occupied = getOccupiedEquipmentCounts(undefined, entries, key)
  assert.equal(occupied.get(key), 2)
  assert.equal(occupied.get(baseKey), 1)
  assert.equal(getOccupiedEquipmentCounts(undefined, entries, '').get(key), 2)
  assert.equal(getOccupiedEquipmentCounts(undefined, entries.slice(2), '').get(key), 1)
  assert.equal(getOccupiedEquipmentCounts(undefined, entries, key), occupied)
})

test('法宝：同一等级的变体沿用装备交易与回收公式，容量按物品等级增长，威能只取实付', async () => {
  const { calculateEquipmentSellPrice, resolveInventoryItemUnitPrice } = await import('../game/ids.ts')
  const { isEquipmentInstrument } = await import('../game/marketSort.ts')
  const { describeFabao } = await import('../game/fabaoPreview.ts')
  const { expectedAttributes } = await import('../game/resistancePreview.ts')
  const item = { itemId: 'item.fabao-xuanbingzhu', category: 'material', sellPrice: 5200 }
  assert.equal(isEquipmentInstrument(item), true)
  assert.equal(resolveInventoryItemUnitPrice(item.itemId, '+7', [item], []), calculateEquipmentSellPrice(5200, 5200, 7))
  const [, upkeep, effect] = describeFabao((_, args) => args, item.itemId, 43, 20)
  const paid = expectedAttributes.at(43).mp * 1.05 ** 20 * 0.06
  assert.equal(upkeep.cost, Number(paid.toFixed(3)))
  assert.deepEqual(effect, { stacks: Math.ceil(60 * paid / (paid + 10000)), slow: 2 })
})
