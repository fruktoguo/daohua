import { useEffect, useId, useMemo, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import type { InventoryItem, TeleportAnchor, WorldMapDefinition } from '../game/types'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'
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

/** 按节点 ID 查所属区域名与节点名，兜底回退服务端下发的名称 */
function resolveAnchorLocation(
  nodeId: string,
  fallbackNodeName: string,
  maps: readonly WorldMapDefinition[],
): { nodeName: string; regionName: string | null } {
  for (const map of maps) {
    const found = map.nodes.find(node => node.nodeId === nodeId)
    if (found) return { nodeName: found.name, regionName: map.name }
  }
  return { nodeName: fallbackNodeName || nodeId, regionName: null }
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
  const world = useGameStore(state => state.world)
  const maps = useGameStore(state => state.maps)
  const queue = useGameStore(state => state.queue)
  const duel = useGameStore(state => state.duel)
  const serverTimeUnixSeconds = useGameStore(state => state.serverTimeUnixSeconds)
  const lastSyncPerformanceTime = useGameStore(state => state.lastSyncPerformanceTime)
  const [pendingKey, setPendingKey] = useState<string | null>(null)
  const [nowTick, setNowTick] = useState(() => performance.now())

  const cooldownUntil = world.mingshiCooldownUntilUnixSeconds ?? 0
  const estimatedNowUnixSeconds = serverTimeUnixSeconds > 0
    ? serverTimeUnixSeconds + Math.max(0, (nowTick - lastSyncPerformanceTime) / 1000)
    : Date.now() / 1000
  const cooldownRemaining = Math.max(0, cooldownUntil - estimatedNowUnixSeconds)
  const isCooldownActive = cooldownRemaining > 0.05

  useEffect(() => {
    if (!isCooldownActive) return
    const timer = window.setInterval(() => setNowTick(performance.now()), 500)
    return () => window.clearInterval(timer)
  }, [isCooldownActive])

  const unlockedSlots = Math.max(1, world.teleportAnchorSlots ?? 1)
  const anchorBySlot = useMemo(() => {
    const map = new Map<number, TeleportAnchor>()
    for (const anchor of world.teleportAnchors ?? []) {
      map.set(anchor.slotIndex, anchor)
    }
    return map
  }, [world.teleportAnchors])

  const isOnEdge = Boolean(world.edgeId) || world.nodeId === null
  const isInResidence = Boolean(world.nodeId && world.nodeId.startsWith('node.zongmen.'))
  const canInscribeCurrent = !isOnEdge && !isInResidence && item.amount >= 1
  const inscribeDisabledReason = item.amount < 1
    ? t('app.mingshiModal.noStone')
    : isOnEdge
      ? t('app.mingshiModal.cannotInscribeOnEdge')
      : isInResidence
        ? t('app.mingshiModal.cannotInscribeResidence')
        : null

  // 与服务端 IsPlayerInCombat 保持同口径：活跃斗法、队首为战斗行动或任一行动存在远征战斗。
  const isInCombat = Boolean(duel.activeDuelId)
    || (queue.entries.length > 0 && (queue.entries[0].type === 'combat' || queue.entries[0].executionKind === 'combat-encounter'))
    || queue.entries.some(entry => entry.expedition != null)

  const handleInscribe = (slotIndex: number) => {
    if (pendingKey !== null || !canInscribeCurrent) return
    const key = `inscribe:${slotIndex}`
    setPendingKey(key)
    const sent = gameClient.sendCommand('item.use', {
      itemId: item.itemId,
      mode: 'inscribe',
      slotIndex,
    }, 0, () => {
      setPendingKey(null)
    })
    if (!sent) setPendingKey(null)
  }

  const handleTeleport = (slotIndex: number) => {
    if (pendingKey !== null || isInCombat || isCooldownActive || item.amount < 1) return
    const key = `teleport:${slotIndex}`
    setPendingKey(key)
    const sent = gameClient.sendCommand('item.use', {
      itemId: item.itemId,
      mode: 'teleport',
      slotIndex,
    }, 0, ok => {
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
            <h2 id={titleId}>{t('app.mingshiModal.title', { name: item.name })}</h2>
            <div className="mingshi-dialog-meta">
              <span className="mingshi-meta-pill">
                <span className="mingshi-meta-label">{t('app.mingshiModal.ownedLabel')}</span>
                <UnitNumber className="mingshi-meta-value" showDecimals={false} value={item.amount} />
              </span>
              <span className="mingshi-meta-pill">
                <span className="mingshi-meta-label">{t('app.mingshiModal.currentLocationLabel')}</span>
                <span className="mingshi-meta-value">{world.locationName}</span>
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
              ? resolveAnchorLocation(anchor.nodeId, anchor.nodeName, maps)
              : null
            const alreadyAtAnchor = Boolean(anchor && !isOnEdge && world.nodeId === anchor.nodeId)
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
