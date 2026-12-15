import test from 'node:test'
import assert from 'node:assert/strict'
import { withPrivateResidences, withZongmenResidence } from './zongmenMap.ts'
import { WORLD_UNIT_X, WORLD_UNIT_Y } from '../components/worldMapVisibility.ts'

test('宗门地图只保留本宗节点，迁宗重建连线，离宗清除私密投影', () => {
  const maps = [{ mapId: 'map', nodes: [{ nodeId: 'a', x: 20, y: 60 }, { nodeId: 'b', x: 80, y: 40 }], edges: [] }]
  const own = { nodeId: 'node.zongmen.one', anchorNodeId: 'a', name: '青云宗' }
  const first = withZongmenResidence(maps, own)
  assert.equal(first[0].nodes.length, 3)
  assert.deepEqual([first[0].nodes[2].x, first[0].nodes[2].y], [31, 70])
  assert.equal(maps[0].nodes.length, 2)
  const moved = withZongmenResidence(first, { ...own, anchorNodeId: 'b' })
  assert.equal(moved[0].nodes.length, 3)
  assert.equal(moved[0].edges.length, 1)
  assert.equal(moved[0].edges[0].fromNodeId, 'b')
  const left = withZongmenResidence(moved, null)
  assert.equal(left[0].nodes.length, 2)
  assert.equal(left[0].edges.length, 0)
})

test('宗门地图支持高坐标区域不钳位，并在默认方位拥挤时自动避让邻居', () => {
  const maps = [{
    mapId: 'map.high',
    nodes: [
      { nodeId: 'anchor', x: 180, y: 88 },
      // 占住默认 [11, 10] 方向 (191, 98) 邻近位置，触发自动避让
      { nodeId: 'blocker', x: 190, y: 97 },
    ],
    edges: [],
  }]
  const own = { nodeId: 'node.zongmen.high', anchorNodeId: 'anchor', name: '星陨宗' }
  const next = withZongmenResidence(maps, own)
  const sect = next[0].nodes.find(n => n.nodeId === own.nodeId)
  assert.ok(sect)
  // 高坐标不再被旧逻辑钳位到 <= 95
  assert.ok(sect.x > 100)
  // 已自动避开默认右下方向 [11, 10]，切换至 [11, -10]
  assert.deepEqual([sect.x, sect.y], [191, 78])
})

test('宗门与洞府同时挂靠同一大地图节点时自动对称避让且两两安全间距达标', () => {
  const maps = [{
    mapId: 'map.dual',
    nodes: [
      { nodeId: 'anchor', x: 60, y: 60, cultivationMultiplier: 1.5 },
      { nodeId: 'other', x: 120, y: 60, cultivationMultiplier: 1.2 },
    ],
    edges: [],
  }]
  const sect = { nodeId: 'node.zongmen.one', anchorNodeId: 'anchor', name: '青云宗' }
  const dongfu = { nodeId: 'node.dongfu.me', anchorNodeId: 'anchor', name: '青莲洞府' }

  const projected = withPrivateResidences(maps, sect, dongfu)
  assert.equal(projected[0].nodes.length, 4)
  assert.equal(projected[0].edges.length, 2)

  const anchorNode = projected[0].nodes.find(n => n.nodeId === 'anchor')
  const sectNode = projected[0].nodes.find(n => n.nodeId === sect.nodeId)
  const dongfuNode = projected[0].nodes.find(n => n.nodeId === dongfu.nodeId)
  assert.ok(anchorNode && sectNode && dongfuNode)
  // 宗门与洞府继承挂靠点灵脉倍率
  assert.equal(sectNode.cultivationMultiplier, 1.5)
  assert.equal(dongfuNode.cultivationMultiplier, 1.5)

  const distPx = (a, b) => Math.hypot((a.x - b.x) * WORLD_UNIT_X, (a.y - b.y) * WORLD_UNIT_Y)
  assert.ok(distPx(sectNode, anchorNode) >= 148)
  assert.ok(distPx(dongfuNode, anchorNode) >= 148)
  assert.ok(distPx(sectNode, dongfuNode) >= 148)

  // 独立搬迁洞府至 other 不影响宗门连线
  const moved = withPrivateResidences(projected, sect, { ...dongfu, anchorNodeId: 'other' })
  assert.equal(moved[0].edges.find(e => e.toNodeId === sect.nodeId)?.fromNodeId, 'anchor')
  assert.equal(moved[0].edges.find(e => e.toNodeId === dongfu.nodeId)?.fromNodeId, 'other')
})
