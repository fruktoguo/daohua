import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { isExternalLocaleActive, resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { selectIsPlayerInCombat, useGameStore } from '../game/gameStore'
import { DEFAULT_TRAVEL_LOCATION_ZH } from '../game/ids'
import { isResidenceNodeId } from '../game/queueLocation'
import type { InventoryItem, TeleportAnchor, WorldMapDefinition } from '../game/types'
import { useT, type TFunction } from '../i18n'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import { ItemIcon } from './ItemDisplay'
import { Modal } from './Modal'
import { UnitNumber } from './UnitNumber'

/** 格式化命石冷却剩余秒数为 MM:SS 或 X 秒 */
function formatCooldownSeconds(seconds: number): string {
  const ceil = Math.max(0, Math.ceil(seconds))
  if (ceil < 60) return `${ceil}s`
  const mins = Math.floor(ceil / 60)
  const secs = ceil % 60
  return `${mins}:${secs.toString().padStart(2, '0')}`
}

/** 按需从 Store 快照估算当前服务器墙钟秒数，避免订阅高频同步时钟字段 */
function estimateServerNowUnixSeconds(): number {
  const { serverTimeUnixSeconds, lastSyncPerformanceTime } = useGameStore.getState()
  return serverTimeUnixSeconds > 0
    ? serverTimeUnixSeconds + Math.max(0, (performance.now() - lastSyncPerformanceTime) / 1000)
    : Date.now() / 1000
}

/** 按节点 ID 查所属区域名与节点名，统一经实体本地化解析以防漏出裸 ID 或硬编码中文 */
function resolveAnchorLocation(
  nodeId: string,
  fallbackNodeName: string,
  maps: readonly WorldMapDefinition[],
  t: TFunction,
): { nodeName: string; regionName: string | null } {
  for (const map of maps) {
    const found = map.nodes.find(node => node.nodeId === nodeId)
    if (found) {
      return {
        nodeName: resolveLocalizedEntityName(t, 'location', found.nodeId, found.name, fallbackNodeName),
        regionName: resolveLocalizedEntityName(t, 'location', map.mapId, map.name),
      }
    }
  }
  return {
    nodeName: resolveLocalizedEntityName(t, 'location', nodeId, fallbackNodeName),
    regionName: null,
  }
}

/**
 * 命石使用弹窗（MingshiModal）
 *
 * 按服务端下发的 `world.teleportAnchorSlots` 动态渲染全部已开放传送点槽位（当前 1 槽，天然兼容多槽位扩展）：
 * - 「设为当前点 / 覆盖当前点」：不消耗命石、不触发冷却，仅限普通大地图已驻留静态节点；
 * - 「传送」：消耗 1 块命石并触发 300 秒独立冷却；战斗中禁止传送，组队非战斗状态放行。
 */
export function MingshiModal({
  item,
  onClose,
}: {
  item: InventoryItem
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const worldNodeId = useGameStore(state => state.world.nodeId)
  const worldEdgeId = useGameStore(state => state.world.edgeId)
  const worldLocationName = useGameStore(state => state.world.locationName)
  const cooldownUntil = useGameStore(state => state.world.mingshiCooldownUntilUnixSeconds ?? 0)
  const teleportAnchorSlots = useGameStore(state => state.world.teleportAnchorSlots ?? 1)
  const teleportAnchors = useGameStore(state => state.world.teleportAnchors)
  const maps = useGameStore(state => state.maps)
  const isInCombat = useGameStore(selectIsPlayerInCombat)
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [nowUnix, setNowUnix] = useState(() => estimateServerNowUnixSeconds())
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (cooldownUntil > 0) {
      setNowUnix(estimateServerNowUnixSeconds())
    }
  }, [cooldownUntil])

  const cooldownRemaining = Math.max(0, cooldownUntil - nowUnix)
  const isCooldownActive = cooldownRemaining > 0.05

  useEffect(() => {
    if (!isCooldownActive) return undefined
    let timer: number | undefined
    const syncClock = () => setNowUnix(estimateServerNowUnixSeconds())
    const startTimer = () => {
      if (timer !== undefined || document.visibilityState === 'hidden') return
      timer = window.setInterval(syncClock, 500)
    }
    const stopTimer = () => {
      if (timer !== undefined) {
        window.clearInterval(timer)
        timer = undefined
      }
    }
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        stopTimer()
      } else {
        syncClock()
        startTimer()
      }
    }
    syncClock()
    startTimer()
    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      stopTimer()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [isCooldownActive])

  const unlockedSlots = Math.max(1, teleportAnchorSlots)
  const anchorBySlot = useMemo(() => {
    const map = new Map<number, TeleportAnchor>()
    for (const anchor of teleportAnchors ?? []) {
      map.set(anchor.slotIndex, anchor)
    }
    return map
  }, [teleportAnchors])

  const isOnEdge = Boolean(worldEdgeId) || worldNodeId === null
  const isInResidence = isResidenceNodeId(worldNodeId)
  const canInscribeCurrent = !isOnEdge && !isInResidence && item.amount >= 1
  const inscribeDisabledReason = item.amount < 1
    ? t('app.mingshiModal.noStone')
    : isOnEdge
      ? t('app.mingshiModal.cannotInscribeOnEdge')
      : isInResidence
        ? t('app.mingshiModal.cannotInscribeResidence')
        : null

  const localizedItemName = resolveAssetName(t, item.itemId, item.name)
  const currentLocationDisplay = worldNodeId === null
    ? (!worldLocationName || (isExternalLocaleActive() && worldLocationName === DEFAULT_TRAVEL_LOCATION_ZH)
        ? t('combat.travel.badgeMoving')
        : worldLocationName)
    : resolveLocalizedEntityName(t, 'location', worldNodeId, worldLocationName)

  const handleInscribe = (slotIndex: number) => {
    if (pendingKey !== null || !canInscribeCurrent) return
    const key = `inscribe:${slotIndex}`
    const sessionGen = getSessionGeneration()
    setPendingKey(key)
    const sent = gameClient.sendCommand('item.use', {
      itemId: item.itemId,
      mode: 'inscribe',
      slotIndex,
    }, 0, () => {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      setPendingKey(null)
    })
    if (!sent) setPendingKey(null)
  }

  const handleTeleport = (slotIndex: number) => {
    if (pendingKey !== null || isInCombat || isCooldownActive || item.amount < 1) return
    const key = `teleport:${slotIndex}`
    const sessionGen = getSessionGeneration()
    setPendingKey(key)
    const sent = gameClient.sendCommand('item.use', {
      itemId: item.itemId,
      mode: 'teleport',
      slotIndex,
    }, 0, ok => {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      setPendingKey(null)
      if (ok) onClose()
    })
    if (!sent) setPendingKey(null)
  }

  const slotIndices = Array.from({ length: unlockedSlots }, (_, idx) => idx)

  return (
    <Modal dismissible={pendingKey === null} labelledBy={titleId} onClose={onClose} open size="small">
      <div className="confirm-dialog mingshi-dialog">
        <div className="mingshi-dialog-header">
          <ItemIcon className="mingshi-dialog-icon" itemId={item.itemId} />
          <div className="mingshi-dialog-heading">
            <h2 id={titleId}>{t('app.mingshiModal.title', { name: localizedItemName })}</h2>
            <div className="mingshi-dialog-meta">
              <span className="mingshi-meta-pill">
                <span className="mingshi-meta-label">{t('app.mingshiModal.ownedLabel')}</span>
                <UnitNumber className="mingshi-meta-value" showDecimals={false} value={item.amount} />
              </span>
              <span className="mingshi-meta-pill">
                <span className="mingshi-meta-label">{t('app.mingshiModal.currentLocationLabel')}</span>
                <span className="mingshi-meta-value">{currentLocationDisplay}</span>
              </span>
              {isCooldownActive && (
                <span className="mingshi-meta-pill is-cooldown">
                  <span className="mingshi-meta-label">{t('app.mingshiModal.cooldownLabel')}</span>
                  <span className="mingshi-meta-value">{formatCooldownSeconds(cooldownRemaining)}</span>
                </span>
              )}
            </div>
          </div>
        </div>

        <p className="mingshi-dialog-desc">{t('app.mingshiModal.description')}</p>

        {isInCombat && (
          <div className="mingshi-dialog-alert" role="status">
            {t('app.mingshiModal.inCombatBlocked')}
          </div>
        )}

        <div className="mingshi-slot-list">
          {slotIndices.map(slotIndex => {
            const anchor = anchorBySlot.get(slotIndex)
            const resolved = anchor
              ? resolveAnchorLocation(anchor.nodeId, anchor.nodeName, maps, t)
              : null
            const alreadyAtAnchor = Boolean(anchor && !isOnEdge && worldNodeId === anchor.nodeId)
            const slotTitle = unlockedSlots > 1
              ? t('app.mingshiModal.slotIndexedTitle', { index: slotIndex + 1 })
              : t('app.mingshiModal.slotSingleTitle')
            const inscribeDisabled = pendingKey !== null || !canInscribeCurrent || alreadyAtAnchor
            const teleportDisabled = pendingKey !== null || !anchor || isInCombat || isCooldownActive || item.amount < 1 || alreadyAtAnchor
            const teleportHint = !anchor
              ? t('app.mingshiModal.emptySlotHint')
              : isInCombat
                ? t('app.mingshiModal.inCombatShort')
                : isCooldownActive
                  ? t('app.mingshiModal.cooldownShort', { remaining: formatCooldownSeconds(cooldownRemaining) })
                  : alreadyAtAnchor
                    ? t('app.mingshiModal.alreadyHere')
                    : item.amount < 1
                      ? t('app.mingshiModal.noStone')
                      : null

            return (
              <div className={`mingshi-slot-card${anchor ? ' is-inscribed' : ''}`} key={slotIndex}>
                <div className="mingshi-slot-info">
                  <div className="mingshi-slot-head">
                    <span className="mingshi-slot-badge">{slotTitle}</span>
                    {resolved?.regionName && (
                      <span className="mingshi-slot-region">{resolved.regionName}</span>
                    )}
                  </div>
                  <div className={`mingshi-slot-node${anchor ? '' : ' is-empty'}`}>
                    {resolved ? resolved.nodeName : t('app.mingshiModal.unassigned')}
                  </div>
                  {(inscribeDisabledReason || teleportHint) && (
                    <div className="mingshi-slot-hint">
                      {alreadyAtAnchor
                        ? t('app.mingshiModal.alreadyHere')
                        : inscribeDisabledReason ?? teleportHint}
                    </div>
                  )}
                </div>
                <div className="mingshi-slot-actions">
                  <button
                    className="ghost mingshi-slot-btn"
                    disabled={inscribeDisabled}
                    onClick={() => handleInscribe(slotIndex)}
                    title={alreadyAtAnchor ? t('app.mingshiModal.alreadyHere') : (inscribeDisabledReason ?? undefined)}
                    type="button"
                  >
                    {anchor ? t('app.mingshiModal.overwriteAction') : t('app.mingshiModal.inscribeAction')}
                  </button>
                  <button
                    className="confirm-primary mingshi-slot-btn"
                    disabled={teleportDisabled}
                    onClick={() => handleTeleport(slotIndex)}
                    title={teleportHint ?? undefined}
                    type="button"
                  >
                    {t('app.mingshiModal.teleportAction')}
                  </button>
                </div>
              </div>
            )
          })}
        </div>

        <div className="mingshi-dialog-footer">
          <button disabled={pendingKey !== null} onClick={onClose} type="button">
            {t('common.close')}
          </button>
        </div>
      </div>
    </Modal>
  )
}
