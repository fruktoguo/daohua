import type { WorldMapDefinition } from './types'
import { WORLD_UNIT_X, WORLD_UNIT_Y } from '../components/worldMapVisibility.ts'

/** 私有驻地地图投影描述（宗门或洞府共用最小字段集）。 */
export interface PrivateResidenceProjection {
  nodeId: string
  anchorNodeId: string
  name: string
}

/** 宗门投影相对于挂靠节点的候选偏移（世界单位），优先向右展开 */
const ZONGMEN_CANDIDATE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [11, 10],
  [11, -10],
  [-11, 10],
  [-11, -10],
  [14, 0],
  [-14, 0],
  [0, 13],
  [0, -13],
]

/** 个人洞府投影相对于挂靠节点的候选偏移（世界单位），优先向左展开以与同锚点宗门自然对称避让 */
const DONGFU_CANDIDATE_OFFSETS: ReadonlyArray<readonly [number, number]> = [
  [-11, 10],
  [-11, -10],
  [11, -10],
  [11, 10],
  [-14, 0],
  [14, 0],
  [0, -13],
  [0, 13],
]

const MIN_CLEARANCE_PX = 148

function resolveSafeResidencePosition(
  anchor: { x: number; y: number },
  existingNodes: ReadonlyArray<{ x: number; y: number }>,
  offsets: ReadonlyArray<readonly [number, number]>,
): { x: number; y: number } {
  let fallback = { x: anchor.x + offsets[0][0], y: anchor.y + offsets[0][1] }
  let bestMinDist = -1

  for (const [dx, dy] of offsets) {
    const cx = anchor.x + dx
    const cy = anchor.y + dy
    if (cx < 0) continue

    let minDist = Infinity
    for (const node of existingNodes) {
      const dist = Math.hypot((cx - node.x) * WORLD_UNIT_X, (cy - node.y) * WORLD_UNIT_Y)
      if (dist < minDist) minDist = dist
    }

    if (minDist >= MIN_CLEARANCE_PX) {
      return { x: cx, y: cy }
    }
    if (minDist > bestMinDist) {
      bestMinDist = minDist
      fallback = { x: cx, y: cy }
    }
  }

  return fallback
}

function isPrivateResidenceNode(nodeId: string): boolean {
  return nodeId.startsWith('node.zongmen.') || nodeId.startsWith('node.dongfu.')
}

function isPrivateResidenceEdge(edgeId: string): boolean {
  return edgeId.startsWith('edge.zongmen.') || edgeId.startsWith('edge.dongfu.')
}

/**
 * 在个人地图上联合附加本宗驻地与个人洞府投影：
 * 1) 每次先剥离旧宗门/洞府节点与连线，完整覆盖搬迁、迁宗、离宗与切号；
 * 2) 先按既有大世界节点避让放置宗门，再将已落位的宗门坐标加入占位集放置洞府，
 *    保证两者同时挂靠于同一公共节点时两两间距充足、绝不重叠或错乱。
 */
export function withPrivateResidences(
  maps: readonly WorldMapDefinition[],
  ownZongmen: PrivateResidenceProjection | null,
  ownDongfu: PrivateResidenceProjection | null = null,
): WorldMapDefinition[] {
  const occupiedNodes: Array<{ x: number; y: number }> = maps.flatMap(map =>
    map.nodes.filter(node => !isPrivateResidenceNode(node.nodeId)),
  )

  return maps.map(map => {
    const nodes = map.nodes.filter(node => !isPrivateResidenceNode(node.nodeId))
    const edges = map.edges.filter(edge => !isPrivateResidenceEdge(edge.edgeId))

    const zongmenAnchor = ownZongmen ? nodes.find(node => node.nodeId === ownZongmen.anchorNodeId) : null
    if (ownZongmen && zongmenAnchor) {
      const pos = resolveSafeResidencePosition(zongmenAnchor, occupiedNodes, ZONGMEN_CANDIDATE_OFFSETS)
      occupiedNodes.push(pos)
      nodes.push({
        nodeId: ownZongmen.nodeId,
        name: ownZongmen.name,
        description: '',
        x: pos.x,
        y: pos.y,
        cultivationMultiplier: zongmenAnchor.cultivationMultiplier ?? 1,
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      })
      edges.push({
        edgeId: `edge.zongmen.${ownZongmen.nodeId}`,
        fromNodeId: zongmenAnchor.nodeId,
        toNodeId: ownZongmen.nodeId,
        durationSeconds: 0,
      })
    }

    const dongfuAnchor = ownDongfu ? nodes.find(node => node.nodeId === ownDongfu.anchorNodeId) : null
    if (ownDongfu && dongfuAnchor) {
      const pos = resolveSafeResidencePosition(dongfuAnchor, occupiedNodes, DONGFU_CANDIDATE_OFFSETS)
      occupiedNodes.push(pos)
      nodes.push({
        nodeId: ownDongfu.nodeId,
        name: ownDongfu.name,
        description: '',
        x: pos.x,
        y: pos.y,
        cultivationMultiplier: dongfuAnchor.cultivationMultiplier ?? 1,
        availableActionIds: [],
        encounterIds: [],
        npcs: [],
        buildings: [],
      })
      edges.push({
        edgeId: `edge.dongfu.${ownDongfu.nodeId}`,
        fromNodeId: dongfuAnchor.nodeId,
        toNodeId: ownDongfu.nodeId,
        durationSeconds: 0,
      })
    }

    return { ...map, nodes, edges }
  })
}

/** 只在个人地图上附加本宗驻地（保留向后兼容导出）。 */
export function withZongmenResidence(
  maps: readonly WorldMapDefinition[],
  own: PrivateResidenceProjection | null,
): WorldMapDefinition[] {
  return withPrivateResidences(maps, own, null)
}
