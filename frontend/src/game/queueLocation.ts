import { getT, type TFunction } from '../i18n/index.ts'
import { resolveLocalizedEntityName } from './entityNames.ts'
import type {
  ActionDefinition,
  QueueEntry,
  WorldMapDefinition,
  WorldNodeDefinition,
  WorldState,
} from './types'

/** 双列地点选择器中的单个地图节点选项 */
export interface QueueLocationNodeOption {
  /** 地图节点唯一 ID */
  nodeId: string
  /** 地图节点名称 */
  nodeName: string
  /** 所属大世界区域 ID */
  mapId: string
  /** 所属大世界区域名称 */
  mapName: string
  /** 是否为玩家当前物理驻留节点 */
  isCurrentWorldNode: boolean
}

/** 双列地点选择器中的单个区域分组 */
export interface QueueLocationRegionGroup {
  /** 区域地图唯一 ID */
  mapId: string
  /** 区域名称 */
  mapName: string
  /** 该区域下可执行当前行动的具体地图节点列表 */
  nodes: readonly QueueLocationNodeOption[]
}

/** 队列条目当前展示的地点摘要 */
export interface QueueEntryLocationSummary {
  /** 展示用节点 ID（未指定时为 null） */
  nodeId: string | null
  /** 展示用节点名称（未指定时为 null） */
  nodeName: string | null
  /** 所属区域 ID（未定位到地图区域时为 null） */
  mapId: string | null
  /** 所属区域名称（未定位到地图区域时为 null） */
  mapName: string | null
  /** 是否为跨节点赶路行动 */
  isTravel: boolean
  /** 是否为组队讨伐参与会话行动 */
  isParticipation: boolean
}

/** 判定节点是否为宗门专属驻地投影（非大世界静态连通图节点，不作为队列自动赶路锚点） */
export function isZongmenResidenceNodeId(nodeId: string): boolean {
  return nodeId.startsWith('node.zongmen.')
}

/** 判定节点是否为个人洞府驻地投影（非大世界静态连通图节点，不作为队列自动赶路锚点） */
export function isDongfuResidenceNodeId(nodeId: string): boolean {
  return nodeId.startsWith('node.dongfu.')
}

/** 判定节点是否为私有驻地（宗门驻地或个人洞府） */
export function isResidenceNodeId(nodeId: string | null | undefined): boolean {
  return Boolean(nodeId && (isZongmenResidenceNodeId(nodeId) || isDongfuResidenceNodeId(nodeId)))
}

/**
 * 判定单个大世界节点对当前角色是否已感知可见（与大地图及服务端隐藏节点神识门槛完全同源）：
 * - 普通节点恒可见；
 * - 隐藏节点且声明神识门槛时，仅当神识严格大于门槛或玩家正身处该节点时可见。
 * - consciousnessLevel 须传入含根基加成的有效神识（resolveEffectiveRootPoints），与服务端 WithGenjiBonus 口径一致。
 */
export function isWorldNodePerceived(
  node: Pick<WorldNodeDefinition, 'nodeId' | 'hidden' | 'requirements'>,
  consciousnessLevel: number,
  currentNodeId?: string | null,
): boolean {
  if (!node.hidden) return true
  const required = node.requirements?.consciousness
  if (required === undefined || required === null) return true
  const requiredNumber = Number(required)
  if (!Number.isFinite(requiredNumber) || requiredNumber <= 0) return true
  if (currentNodeId && currentNodeId === node.nodeId) return true
  return consciousnessLevel > requiredNumber
}

/**
 * 判定给定行动在指定地图节点上是否允许正确执行（与服务端 ActionAdmissionSystem 完全同源）：
 * - 白名单 availableNodeIds 非空时，节点必须在白名单内；
 * - 否则若黑名单 excludedNodeIds 非空，节点不得在黑名单内；
 * - 两者皆空时全图大世界节点均可执行。
 */
export function isActionNodeAllowed(
  action: Pick<ActionDefinition, 'availableNodeIds' | 'excludedNodeIds'> | null | undefined,
  nodeId: string,
): boolean {
  if (!action) return false
  if (Array.isArray(action.availableNodeIds) && action.availableNodeIds.length > 0) {
    return action.availableNodeIds.includes(nodeId)
  }
  if (Array.isArray(action.excludedNodeIds) && action.excludedNodeIds.length > 0) {
    return !action.excludedNodeIds.includes(nodeId)
  }
  return true
}

/**
 * 构建某个行动在当前角色视角下所有可执行且已感知的地点，按大世界区域分组。
 * 不满足行动白/黑名单、神识未感知或非世界图节点的地点一律剔除；无可执行节点的空区域不返回。
 */
export function buildAvailableLocationGroups(params: {
  action: Pick<ActionDefinition, 'availableNodeIds' | 'excludedNodeIds'> | null | undefined
  maps: readonly WorldMapDefinition[]
  /** 含根基加成的有效神识（resolveEffectiveRootPoints 口径） */
  consciousnessLevel: number
  currentNodeId?: string | null
  /** 秘境副本在行动目录缺失时的兜底限定节点 ID */
  fallbackAllowedNodeId?: string | null
  /** 当前语言翻译函数（缺省自动取全局当前语言） */
  t?: TFunction
}): QueueLocationRegionGroup[] {
  const {
    action,
    maps,
    consciousnessLevel,
    currentNodeId = null,
    fallbackAllowedNodeId = null,
    t,
  } = params
  const translate = t ?? getT()
  const effectiveAction: Pick<ActionDefinition, 'availableNodeIds' | 'excludedNodeIds'> | null | undefined = action
    ?? (fallbackAllowedNodeId ? { availableNodeIds: [fallbackAllowedNodeId] } : null)
  if (!effectiveAction) return []

  const groups: QueueLocationRegionGroup[] = []
  for (const map of maps) {
    const localizedMapName = resolveLocalizedEntityName(translate, 'location', map.mapId, map.name)
    const nodes: QueueLocationNodeOption[] = []
    for (const node of map.nodes) {
      if (isResidenceNodeId(node.nodeId)) continue
      if (!isWorldNodePerceived(node, consciousnessLevel, currentNodeId)) continue
      if (!isActionNodeAllowed(effectiveAction, node.nodeId)) continue
      nodes.push({
        nodeId: node.nodeId,
        nodeName: resolveLocalizedEntityName(translate, 'location', node.nodeId, node.name),
        mapId: map.mapId,
        mapName: localizedMapName,
        isCurrentWorldNode: Boolean(currentNodeId && currentNodeId === node.nodeId),
      })
    }
    if (nodes.length > 0) {
      groups.push({
        mapId: map.mapId,
        mapName: localizedMapName,
        nodes,
      })
    }
  }
  return groups
}

/**
 * 按顶部搜索词过滤区域/节点双列分组：
 * - 搜索词为空时原样返回全部分组；
 * - 若区域名命中搜索词，保留该区域及其全部可执行节点；
 * - 否则仅保留节点名命中搜索词的节点，自动剔除无匹配项的空区域。
 */
export function filterLocationGroups(
  groups: readonly QueueLocationRegionGroup[],
  rawQuery: string,
): QueueLocationRegionGroup[] {
  const query = rawQuery.trim().toLowerCase()
  if (!query) return [...groups]

  const filtered: QueueLocationRegionGroup[] = []
  for (const group of groups) {
    if (group.mapName.toLowerCase().includes(query)) {
      filtered.push(group)
      continue
    }
    const matchedNodes = group.nodes.filter(node => node.nodeName.toLowerCase().includes(query))
    if (matchedNodes.length > 0) {
      filtered.push({
        mapId: group.mapId,
        mapName: group.mapName,
        nodes: matchedNodes,
      })
    }
  }
  return filtered
}

/**
 * 统计区域分组中包含的可执行节点总数。
 */
export function countLocationNodes(groups: readonly QueueLocationRegionGroup[]): number {
  let total = 0
  for (const group of groups) total += group.nodes.length
  return total
}

/**
 * 判定队列条目是否允许打开双列下拉框修改地点：
 * - 赶路行动与组队参与会话恒只读；
 * - 无任何可执行节点时只读；
 * - 仅有 1 个可执行节点且当前已指向该节点时只读（避免展示无意义的单项下拉），
 *   若当前未指定或指向了失效节点则允许打开以修正为该唯一合法节点。
 */
export function canEditQueueEntryLocation(
  summary: QueueEntryLocationSummary,
  availableGroups: readonly QueueLocationRegionGroup[],
): boolean {
  if (summary.isTravel || summary.isParticipation) return false
  const totalNodes = countLocationNodes(availableGroups)
  if (totalNodes === 0) return false
  if (totalNodes === 1) {
    const onlyNodeId = availableGroups[0]?.nodes[0]?.nodeId ?? null
    return summary.nodeId !== onlyNodeId
  }
  return true
}

/**
 * 解析队列条目在界面中显示的开始地点摘要（含节点名与所属区域名）。
 */
export function resolveQueueEntryLocation(
  entry: Pick<QueueEntry, 'actionId' | 'executionKind' | 'travelDestinationNodeId' | 'anchorNodeId' | 'participation'>,
  world: Pick<WorldState, 'nodeId' | 'locationName'> | null | undefined,
  maps: readonly WorldMapDefinition[],
  t?: TFunction,
): QueueEntryLocationSummary {
  const translate = t ?? getT()
  const isTravel = entry.executionKind === 'travel' || entry.actionId === 'world.travel'
  const isParticipation = entry.participation != null
  const targetNodeId = isTravel
    ? (entry.travelDestinationNodeId ?? null)
    : isParticipation
      ? (entry.anchorNodeId ?? world?.nodeId ?? null)
      : (entry.anchorNodeId ?? null)

  if (!targetNodeId) {
    return {
      nodeId: null,
      nodeName: null,
      mapId: null,
      mapName: null,
      isTravel,
      isParticipation,
    }
  }

  for (const map of maps) {
    const found = map.nodes.find(node => node.nodeId === targetNodeId)
    if (found) {
      return {
        nodeId: found.nodeId,
        nodeName: resolveLocalizedEntityName(translate, 'location', found.nodeId, found.name),
        mapId: map.mapId,
        mapName: resolveLocalizedEntityName(translate, 'location', map.mapId, map.name),
        isTravel,
        isParticipation,
      }
    }
  }

  // 地图目录尚未就绪、异地宗门驻地锚点或未知节点时统一走实体本地化解析，绝不漏出裸 node.* ID
  const candidateName = world?.nodeId === targetNodeId && world.locationName
    ? world.locationName
    : undefined
  return {
    nodeId: targetNodeId,
    nodeName: resolveLocalizedEntityName(translate, 'location', targetNodeId, candidateName),
    mapId: null,
    mapName: null,
    isTravel,
    isParticipation,
  }
}
