import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

const { useGameStore } = await import('./gameStore.ts')
const { resolveActionDefinition } = await import('./ids.ts')
const state = useGameStore.getState

test('目录和早到队列同次发布，等价重登复用视图，局部更新不污染旧快照', t => {
  const id = 'audit.dynamic'
  const actions = [{ id, type: 'mining', name: '试采', description: '试采原文', durationSeconds: 8 }]
  const maps = [{ mapId: 'audit.map', nodes: [{ nodeId: 'audit.anchor', x: 10, y: 10, npcs: [], buildings: [] }], edges: [] }]
  const catalog = {
    actions, maps, encounters: [], dungeons: [], abilities: [], equipment: [], buildings: [], buffs: [],
    items: [{ itemId: 'audit.item', name: '原料', description: '' }], triggerSpec: state().triggerSpec,
  }
  const early = () => useGameStore.setState({
    queue: { ...state().queue, entries: [{ actionId: id, actionName: id, type: 'unknown' }] },
  })
  early()
  const snapshots = []
  const stop = useGameStore.subscribe(snapshot => snapshots.push(snapshot))
  t.after(stop)
  state().setCatalog(catalog)
  assert.equal(snapshots.length, 1)
  const first = snapshots[0]
  assert.equal(first.queue.entries[0].actionName, '试采')
  assert.equal(first.queue.entries[0].type, 'mining')
  assert.equal(first.items[0].name, '原料')
  assert.equal(resolveActionDefinition(id).durationSeconds, 8)
  state().setCatalog({ ...catalog })
  assert.equal(snapshots.length, 1)
  state().setCatalog({ ...catalog, items: [] })
  assert.equal(snapshots.length, 2)
  assert.equal(state().maps, first.maps)
  assert.equal(state().actions, first.actions)
  assert.equal(state().items.length, 0)
  assert.equal(first.items.length, 1)
  state().setCatalog(catalog)
  state().syncZongmenResidence({ nodeId: 'node.zongmen.sample', anchorNodeId: 'audit.anchor', name: '试宗' })
  state().syncDongfuResidence({ nodeId: 'node.dongfu.sample', anchorNodeId: 'audit.anchor', name: '试府' })
  assert.equal(state().maps[0].nodes.length, 3)
  assert.equal(maps[0].nodes.length, 1)
  state().resetGameStore()
  early()
  snapshots.length = 0
  state().setCatalog(catalog)
  assert.equal(snapshots.length, 1)
  assert.equal(state().queue.entries[0].actionName, '试采')
  assert.deepEqual(state().maps[0].nodes.map(node => node.nodeId), ['audit.anchor'])
  const publicMaps = state().maps
  state().resetGameStore()
  assert.equal(state().maps, publicMaps)
  state().setCatalog({ ...catalog, actions: [] })
  assert.equal(resolveActionDefinition(id), undefined)
})
