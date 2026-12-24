import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FloatingPopover, FloatingTooltip, type FloatingPlacement } from './FloatingPopover'
import { useGameStore } from '../game/gameStore'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import {
  buildAvailableLocationGroups,
  canEditQueueEntryLocation,
  filterLocationGroups,
  resolveQueueEntryLocation,
  type QueueLocationRegionGroup,
} from '../game/queueLocation'
import type { ActionDefinition, QueueEntry } from '../game/types'
import { useT } from '../i18n'

/** 轻量定位针矢量图标（单色继承 currentColor） */
function LocationPinGlyph(): React.JSX.Element {
  return (
    <svg aria-hidden="true" className="qlp-pin-icon" fill="none" height="12" viewBox="0 0 16 16" width="12">
      <path
        d="M8 1.5C5.24 1.5 3 3.68 3 6.38C3 9.75 7.22 13.86 7.62 14.24C7.83 14.44 8.17 14.44 8.38 14.24C8.78 13.86 13 9.75 13 6.38C13 3.68 10.76 1.5 8 1.5Z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.4"
      />
      <circle cx="8" cy="6.4" r="1.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

/** 搜索放大镜矢量图标 */
function SearchGlyph(): React.JSX.Element {
  return (
    <svg aria-hidden="true" className="qlp-search-icon" fill="none" height="13" viewBox="0 0 16 16" width="13">
      <circle cx="7.2" cy="7.2" r="4.6" stroke="currentColor" strokeWidth="1.4" />
      <path d="M10.7 10.7L14 14" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" />
    </svg>
  )
}

interface DualColumnLocationMenuProps {
  groups: readonly QueueLocationRegionGroup[]
  currentAnchorNodeId: string | null
  initialMapId: string | null
  onPickNode: (nodeId: string) => void
  onClose: () => void
}

/**
 * 双列搜索地点下拉主体：顶部搜索栏 + 左列区域节点 + 右列具体地图节点。
 * 仅在 Popover 展开时挂载，收起时自动卸载重置搜索状态。
 */
const DualColumnLocationMenu = memo(function DualColumnLocationMenu({
  groups,
  currentAnchorNodeId,
  initialMapId,
  onPickNode,
  onClose,
}: DualColumnLocationMenuProps): React.JSX.Element {
  const t = useT()
  const [query, setQuery] = useState('')
  const [activeMapId, setActiveMapId] = useState<string>(() => {
    if (initialMapId && groups.some(g => g.mapId === initialMapId)) return initialMapId
    return groups[0]?.mapId ?? ''
  })
  const searchInputRef = useRef<HTMLInputElement>(null)

  const filteredGroups = useMemo(() => filterLocationGroups(groups, query), [groups, query])

  // 搜索结果或分组变化时，确保左列始终有一个有效激活区域
  const resolvedActiveMapId = useMemo(() => {
    if (filteredGroups.length === 0) return ''
    if (filteredGroups.some(g => g.mapId === activeMapId)) return activeMapId
    return filteredGroups[0].mapId
  }, [filteredGroups, activeMapId])

  const activeRegion = useMemo(
    () => filteredGroups.find(g => g.mapId === resolvedActiveMapId) ?? null,
    [filteredGroups, resolvedActiveMapId],
  )

  useEffect(() => {
    // 展开后轻延迟聚焦搜索框，不触发外层滚动容器跳动
    const id = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(id)
  }, [])

  const handleSelect = useCallback((nodeId: string) => {
    onPickNode(nodeId)
    onClose()
  }, [onPickNode, onClose])

  return (
    <div
      className="qlp-panel"
      onClick={event => event.stopPropagation()}
      role="dialog"
      aria-label={t('app.queue.locationPickerAria')}
    >
      <div className="qlp-search-bar">
        <SearchGlyph />
        <input
          aria-label={t('app.queue.locationSearchPlaceholder')}
          className="qlp-search-input"
          onChange={event => setQuery(event.target.value)}
          placeholder={t('app.queue.locationSearchPlaceholder')}
          ref={searchInputRef}
          type="text"
          value={query}
        />
        {query.length > 0 && (
          <button
            aria-label={t('app.queue.locationSearchClearAria')}
            className="qlp-search-clear"
            onClick={() => {
              setQuery('')
              searchInputRef.current?.focus({ preventScroll: true })
            }}
            type="button"
          >×</button>
        )}
      </div>

      {filteredGroups.length === 0 ? (
        <div className="qlp-empty">{t('app.queue.locationSearchEmpty')}</div>
      ) : (
        <div className="qlp-columns">
          <div className="qlp-column qlp-column--regions" role="listbox" aria-label={t('app.queue.locationRegionColumnAria')}>
            <div className="qlp-column-header">{t('app.queue.locationRegionColumn')}</div>
            <div className="qlp-column-list">
              {filteredGroups.map(group => {
                const isActive = group.mapId === resolvedActiveMapId
                const containsCurrentAnchor = Boolean(
                  currentAnchorNodeId && group.nodes.some(node => node.nodeId === currentAnchorNodeId),
                )
                return (
                  <button
                    aria-selected={isActive}
                    className={`qlp-region-item${isActive ? ' is-active' : ''}${containsCurrentAnchor ? ' has-selected' : ''}`}
                    key={group.mapId}
                    onClick={() => setActiveMapId(group.mapId)}
                    role="option"
                    type="button"
                  >
                    <span className="qlp-region-name">{group.mapName}</span>
                    <span className="qlp-region-count">{group.nodes.length}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="qlp-column qlp-column--nodes" role="listbox" aria-label={t('app.queue.locationNodeColumnAria')}>
            <div className="qlp-column-header">{t('app.queue.locationNodeColumn')}</div>
            <div className="qlp-column-list">
              {(activeRegion?.nodes ?? []).map(node => {
                const isSelected = node.nodeId === currentAnchorNodeId
                return (
                  <button
                    aria-selected={isSelected}
                    className={`qlp-node-item${isSelected ? ' is-selected' : ''}`}
                    key={node.nodeId}
                    onClick={() => handleSelect(node.nodeId)}
                    role="option"
                    type="button"
                  >
                    <span className="qlp-node-name">{node.nodeName}</span>
                    <span className="qlp-node-tags">
                      {node.isCurrentWorldNode && (
                        <span className="qlp-node-current-tag">{t('app.queue.locationCurrentTag')}</span>
                      )}
                      {isSelected && <span aria-hidden="true" className="qlp-node-check">✓</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )
})

export interface QueueLocationPickerProps {
  yuanshen?: boolean
  /** 队列条目 */
  entry: QueueEntry
  /** 行动定义（用于按白/黑名单过滤可执行地点） */
  action?: ActionDefinition | null
  /** 秘境副本在行动目录缺失时的兜底限定节点 ID */
  fallbackDungeonNodeId?: string | null
  /** 外部显式禁用编辑（切换为禁用时自动收起已展开浮层） */
  disabled?: boolean
  /** 选中新地点后的提交回调 */
  onSelectNode: (nodeId: string) => void
}

/**
 * 行动队列条目开始地点显示与双列搜索选择器 (QueueLocationPicker)
 *
 * - 每个队列项内联展示该任务的开始地点（节点名）；
 * - 可修改时点击展开经 FloatingPopover Portal 挂载的双列搜索下拉框（顶部搜索 + 左列区域 / 右列具体节点）；
 * - 严格只展示当前行动可执行且角色已感知的大世界节点，空区域自动隐藏；
 * - 细粒度订阅标量 world.nodeId / world.locationName / 有效神识（含根基加成），避免随整份 world/combat 每帧重绘；
 * - 赶路行动、组队参与会话及仅 1 个可执行地点且已选中的行动以只读徽章呈现，切换只读/禁用时自动收起浮层。
 */
export const QueueLocationPicker = memo(function QueueLocationPicker({
  entry,
  action,
  yuanshen = false,
  fallbackDungeonNodeId = null,
  disabled = false,
  onSelectNode,
}: QueueLocationPickerProps): React.JSX.Element {
  const t = useT()
  const worldNodeId = useGameStore(state => (yuanshen ? state.world.yuanshen!.world : state.world).nodeId)
  const worldLocationName = useGameStore(state => (yuanshen ? state.world.yuanshen!.world : state.world).locationName)
  const maps = useGameStore(state => state.maps)
  // 隐藏节点神识门槛按含根基加成的有效神识判定（与服务端 WithGenjiBonus 同口径）
  const consciousnessLevel = useGameStore(state => resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0))
  const [open, setOpen] = useState(false)
  const [placement, setPlacement] = useState<FloatingPlacement>('bottom-start')

  const summary = useMemo(
    () => resolveQueueEntryLocation(
      entry,
      { nodeId: worldNodeId, locationName: worldLocationName },
      maps,
      t,
    ),
    [entry, worldNodeId, worldLocationName, maps, t],
  )

  const availableGroups = useMemo(
    () => buildAvailableLocationGroups({
      action,
      maps,
      consciousnessLevel,
      currentNodeId: worldNodeId,
      fallbackAllowedNodeId: fallbackDungeonNodeId,
      t,
    }),
    [action, maps, consciousnessLevel, worldNodeId, fallbackDungeonNodeId, t],
  )

  const editable = useMemo(
    () => !disabled && canEditQueueEntryLocation(summary, availableGroups),
    [disabled, summary, availableGroups],
  )

  useEffect(() => {
    if (!editable && open) {
      setOpen(false)
    }
  }, [editable, open])

  const displayName = summary.nodeName ?? t('app.queue.locationUnset')
  const fullLocationLabel = summary.mapName && summary.nodeName
    ? `${summary.mapName} · ${summary.nodeName}`
    : displayName

  if (!editable) {
    const readonlyHint = summary.isTravel
      ? t('app.queue.locationReadonlyTravel', { location: fullLocationLabel })
      : summary.isParticipation
        ? t('app.queue.locationReadonlyParty', { location: fullLocationLabel })
        : t('app.queue.locationReadonlySingle', { location: fullLocationLabel })

    return (
      <FloatingTooltip displayContents placement="bottom" title={readonlyHint} tone="gold">
        <span className="queue-location-chip is-readonly" aria-label={readonlyHint}>
          <LocationPinGlyph />
          <span className="queue-location-text">{displayName}</span>
        </span>
      </FloatingTooltip>
    )
  }

  return (
    <FloatingPopover
      className="qlp-popover-card"
      content={({ close }) => (
        <DualColumnLocationMenu
          currentAnchorNodeId={summary.nodeId}
          groups={availableGroups}
          initialMapId={summary.mapId}
          onClose={close}
          onPickNode={onSelectNode}
        />
      )}
      gap={6}
      onOpenChange={setOpen}
      onPlacementChange={setPlacement}
      open={open}
      placement="bottom-start"
      size="auto"
      trigger="click"
      triggerAs="button"
      triggerClassName={`queue-location-trigger${open ? ' is-open' : ''}${summary.nodeId === null ? ' is-unset' : ''}`}
      triggerLabel={t('app.queue.locationEditAria', { location: fullLocationLabel })}
    >
      <LocationPinGlyph />
      <span className="queue-location-text" title={fullLocationLabel}>{displayName}</span>
      <span aria-hidden="true" className="queue-location-caret">{placement.startsWith('top') ? '▴' : '▾'}</span>
    </FloatingPopover>
  )
})
