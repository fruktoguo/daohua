import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { resolveAssetName } from '../game/entityNames'
import { formatInteger, formatRemainingSeconds } from '../game/format'
import { findActionInCatalog, findItemInCatalog, resolveActionLevel, resolveCatalogItemMetadata, resolveItemCategoryLabel } from '../game/ids'
import { isDongfuResidenceNodeId, isResidenceNodeId } from '../game/queueLocation'
import { useT } from '../i18n'
import { requestJson, resolveApiErrorMessage } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import type { LingtianNodeSlotsDto, LingtianSlotDto } from '../network/protocol'
import { useUiStore } from '../uiStore'
import { CandidatePicker, type CandidateOption } from './CandidatePicker'
import { ConfirmDialog } from './ConfirmDialog'
import type { FloatingAsideCard } from './FloatingPopover'
import { Icon } from './Icon'
import { ItemIcon, ItemReference, ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Modal } from './Modal'

const RECLAIM_COST = 10_000

interface EligibleCropOption {
  itemId: string
  actionId: string
  actionName: string
  technique: string
  level: number
}

/** 灵田槽位百分比进度条 */
const SlotProgressBar = ({ value, tone = 'stock' }: { value: number; tone?: 'stock' | 'upgrade' }): React.JSX.Element => (
  <span className={`lingtian-progress-track is-${tone}`}>
    <span className="lingtian-progress-fill" style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} />
  </span>
)

/**
 * 地图 → 建筑页下方「灵田槽位」区块：
 * 仅当玩家位于宗门驻地或个人洞府且已建成灵田（Lv >= 1）时渲染。
 * 支持点击空槽 `+` 经贴槽通用待选列表（CandidatePicker）选择采集/挖掘物开垦（每项 1 万直接满额、同地同物限一槽）、
 * 分批投入对应物品升级扩容（目标容量 2 倍、全员可投）、查看每小时回复进度与权限门控二次确认铲除。
 */
export const LingtianSlotsSection = memo(function LingtianSlotsSection({
  nodeId,
  lingtianLevel,
}: {
  nodeId: string | null
  lingtianLevel: number
}): React.JSX.Element | null {
  const t = useT()
  const actions = useGameStore(state => state.actions)
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const encounters = useGameStore(state => state.encounters)
  const inventory = useGameStore(state => state.inventory)
  const connection = useGameStore(state => state.connection)

  const [data, setData] = useState<LingtianNodeSlotsDto | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [plantPicker, setPlantPicker] = useState<{ slotIndex: number; anchor: HTMLElement } | null>(null)
  const [pendingPlantCrop, setPendingPlantCrop] = useState<EligibleCropOption | null>(null)
  const [detailSlotIndex, setDetailSlotIndex] = useState<number | null>(null)
  const [contributeAmount, setContributeAmount] = useState('')
  const [confirmContributeOpen, setConfirmContributeOpen] = useState(false)
  const [confirmUprootOpen, setConfirmUprootOpen] = useState(false)
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))

  const active = Boolean(nodeId && isResidenceNodeId(nodeId) && lingtianLevel > 0)
  const isDongfu = Boolean(nodeId && isDongfuResidenceNodeId(nodeId))

  const fetchSlots = useCallback(async (signal?: AbortSignal, silent = false) => {
    if (!nodeId || !isResidenceNodeId(nodeId) || lingtianLevel <= 0) return
    const sessionGen = getSessionGeneration()
    if (!silent) setLoading(true)
    try {
      const response = await requestJson<LingtianNodeSlotsDto>(
        `/api/v1/lingtian/slots?nodeId=${encodeURIComponent(nodeId)}`,
        { signal },
      )
      if (signal?.aborted || sessionGen !== getSessionGeneration()) return
      setData(response)
      setError('')
    } catch (err) {
      if (signal?.aborted) return
      if (sessionGen === getSessionGeneration()) {
        setError(resolveApiErrorMessage(err, undefined, 'combat.lingtian.loadFailed'))
      }
    } finally {
      if (!signal?.aborted && !silent) setLoading(false)
    }
  }, [nodeId, lingtianLevel])

  useEffect(() => {
    setPlantPicker(null)
    setPendingPlantCrop(null)
    setDetailSlotIndex(null)
    setContributeAmount('')
    setConfirmContributeOpen(false)
    setConfirmUprootOpen(false)
    if (!active) {
      setData(null)
      setError('')
      return undefined
    }
    const controller = new AbortController()
    void fetchSlots(controller.signal, false)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void fetchSlots(undefined, true)
    }, 60_000)
    const handleResult = () => { void fetchSlots(undefined, true) }
    window.addEventListener('daohua:lingtian-result', handleResult)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('daohua:lingtian-result', handleResult)
    }
  }, [active, connection, fetchSlots])

  // 每秒更新倒计时显示（仅当存在未满存量槽位时）
  const hasRecoveringSlot = useMemo(
    () => (data?.slots ?? []).some(slot => slot.stock < slot.capacity && slot.nextRecoveryUnixSeconds > 0),
    [data?.slots],
  )
  useEffect(() => {
    if (!hasRecoveringSlot) return undefined
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [hasRecoveringSlot])

  // 全部可种植非货币采集/挖掘物（与服务端 LingtianRules.TryResolveEligibleCrop 同源：
  // 仅历练类计时行动、采集/挖掘技艺、恰好 1 条按轮结算的非货币物品收益）
  const eligibleCrops = useMemo<EligibleCropOption[]>(() => {
    const byItem = new Map<string, EligibleCropOption>()
    for (const action of actions) {
      if (action.hiddenFromCatalog || action.type !== 'exploration') continue
      if (action.executionKind && action.executionKind !== 'timed') continue
      if (action.technique !== 'gathering' && action.technique !== 'mining') continue
      const itemYields = (action.yields ?? []).filter(
        y => (y.per ?? 'repeat') === 'repeat' && y.kind === 'item' && y.id,
      )
      if (itemYields.length !== 1) continue
      const yieldItemId = itemYields[0].id as string
      if (yieldItemId.startsWith('currency.') || byItem.has(yieldItemId)) continue
      byItem.set(yieldItemId, {
        itemId: yieldItemId,
        actionId: action.id,
        actionName: action.name,
        technique: action.technique,
        level: resolveActionLevel(action, items, equipment, encounters),
      })
    }
    return [...byItem.values()].sort((a, b) => (a.level !== b.level ? a.level - b.level : a.itemId.localeCompare(b.itemId)))
  }, [actions, items, equipment, encounters])

  const inventoryMap = useMemo(() => {
    const map = new Map<string, number>()
    for (const entry of inventory) {
      map.set(entry.itemId, (map.get(entry.itemId) ?? 0) + entry.amount)
    }
    return map
  }, [inventory])

  const plantedItemIds = useMemo(
    () => new Set((data?.slots ?? []).map(slot => slot.itemId)),
    [data?.slots],
  )
  const plantSlotIndex = plantPicker?.slotIndex ?? null

  // 槽位被外部同步开垦（如宗门另一管理者开垦或定时刷新）后自动收起待选列表，避免锚点随旧空槽卸载
  useEffect(() => {
    if (!plantPicker || !data?.slots) return
    if (data.slots.some(slot => slot.slotIndex === plantPicker.slotIndex)) {
      setPlantPicker(null)
    }
  }, [data?.slots, plantPicker])

  // 通用待选列表候选：瓦片展示图标/等阶/持有数/技艺丝带，悬浮展示物品详情与开垦门槛，选中后走二次确认
  const cropOptions = useMemo<readonly CandidateOption[]>(() => {
    if (plantSlotIndex === null) return []
    const targetSlotIndex = plantSlotIndex
    return eligibleCrops.map(crop => {
      const owned = Math.floor(inventoryMap.get(crop.itemId) ?? 0)
      const alreadyPlanted = plantedItemIds.has(crop.itemId)
      const enough = owned >= RECLAIM_COST
      const disabled = alreadyPlanted || !enough
      const itemDef = findItemInCatalog(items, crop.itemId)
      const itemName = resolveAssetName(t, crop.itemId, itemDef?.name)
      const techniqueLabel = t(`insight.technique.${crop.technique}`)
      const categoryLabel = itemDef ? resolveItemCategoryLabel(itemDef.category, t) : techniqueLabel
      const metadata = resolveCatalogItemMetadata(crop.itemId, {
        itemDefinition: itemDef ?? undefined,
        tier: itemDef?.tier ?? undefined,
        name: itemName,
        category: itemDef?.category,
        description: itemDef?.description,
        glyph: itemName.slice(0, 1),
        tone: 'gold',
        t,
      })
      const statusText = alreadyPlanted
        ? t('combat.lingtian.alreadyPlantedHere')
        : t('combat.lingtian.reclaimOwnedNeed', { owned: formatInteger(owned), need: formatInteger(RECLAIM_COST) })
      const reclaimAside: FloatingAsideCard = {
        id: 'lingtian-reclaim-rule',
        title: t('combat.lingtian.pickerTitle', { index: targetSlotIndex + 1 }),
        tone: disabled ? 'muted' : 'jade',
        lines: [statusText],
        estimatedRowCount: 1,
      }
      return {
        key: crop.itemId,
        tile: (
          <ItemTile
            amount={owned}
            category={techniqueLabel}
            className="item-grid-picker-cell"
            itemId={crop.itemId}
            level={metadata.level || crop.level}
            name={itemName}
            rarity={metadata.rarity}
          />
        ),
        disabled,
        ariaLabel: `${itemName}，${statusText}`,
        searchText: `${itemName} ${itemDef?.name ?? ''} ${categoryLabel} ${techniqueLabel} ${crop.actionName}`,
        wrapCell: cell => (
          <ItemTooltipTarget
            amount={owned}
            className="item-grid-picker-tooltip"
            definition={itemDef ?? undefined}
            disableActionMenu
            extraAsideCards={[reclaimAside]}
            itemId={crop.itemId}
            metadata={metadata}
            tabIndex={-1}
          >
            {cell}
          </ItemTooltipTarget>
        ),
      }
    })
  }, [eligibleCrops, inventoryMap, items, plantedItemIds, plantSlotIndex, t])

  if (!active) return null

  const effectiveLevel = Math.max(lingtianLevel, data?.lingtianLevel ?? 0)
  const slotsByIndex = new Map<number, LingtianSlotDto>()
  for (const slot of data?.slots ?? []) {
    slotsByIndex.set(slot.slotIndex, slot)
  }
  const canManageSlots = data?.canManageSlots ?? isDongfu
  const recoveryMult = data?.recoverySpeedMultiplier ?? (1 + effectiveLevel * 0.1)
  const fullHours = data?.fullRecoveryHours ?? (72 / recoveryMult)
  const fullHoursText = Number.isInteger(Math.round(fullHours * 10) / 10)
    ? String(Math.round(fullHours))
    : fullHours.toFixed(1)

  const detailSlot = detailSlotIndex !== null ? (slotsByIndex.get(detailSlotIndex) ?? null) : null
  const detailOwned = detailSlot ? Math.floor(inventoryMap.get(detailSlot.itemId) ?? 0) : 0
  const detailRemainingNeed = detailSlot
    ? Math.max(0, Math.floor(detailSlot.upgradeRequiredAmount - detailSlot.contributedAmount))
    : 0
  const maxContribute = Math.min(detailOwned, detailRemainingNeed)
  const parsedContribute = Math.max(0, Math.min(maxContribute, Math.floor(Number(contributeAmount) || 0)))

  const handleConfirmPlant = (): void => {
    if (plantSlotIndex === null || !pendingPlantCrop) return
    if (gameClient.sendCommand('lingtian.plant', { slotIndex: plantSlotIndex, itemId: pendingPlantCrop.itemId })) {
      setPendingPlantCrop(null)
      setPlantPicker(null)
    }
  }

  const handleConfirmContribute = (): void => {
    if (!detailSlot || parsedContribute <= 0) return
    if (gameClient.sendCommand('lingtian.contribute', { slotIndex: detailSlot.slotIndex, amount: parsedContribute })) {
      setContributeAmount('')
      setConfirmContributeOpen(false)
    }
  }

  const handleConfirmUproot = (): void => {
    if (!detailSlot) return
    if (gameClient.sendCommand('lingtian.uproot', { slotIndex: detailSlot.slotIndex })) {
      setConfirmUprootOpen(false)
      setDetailSlotIndex(null)
    }
  }

  return (
    <section className="nearby-section lingtian-slots-section">
      <div className="lingtian-section-header">
        <div className="lingtian-section-title-group">
          <h4>{t('combat.lingtian.sectionTitle')}</h4>
          <span className="lingtian-meta-chip">
            {t('combat.lingtian.slotSummary', {
              used: plantedItemIds.size,
              total: effectiveLevel,
              mult: recoveryMult.toFixed(1).replace(/\.0$/, ''),
              hours: fullHoursText,
            })}
          </span>
        </div>
        {!canManageSlots && !isDongfu && (
          <small className="lingtian-perm-hint">{t('combat.lingtian.noManagePermHint')}</small>
        )}
      </div>

      {error && (
        <div className="zongmen-error" role="alert">
          <span>{error}</span>
          <button onClick={() => void fetchSlots(undefined, false)} type="button">
            {t('social.zongmen.refresh')}
          </button>
        </div>
      )}

      {loading && !data ? (
        <p className="nearby-empty">{t('combat.lingtian.loading')}</p>
      ) : (
        <div className="nearby-grid lingtian-slots-grid">
          {Array.from({ length: effectiveLevel }, (_, slotIndex) => {
            const slot = slotsByIndex.get(slotIndex)
            if (!slot) {
              return (
                <button
                  aria-expanded={canManageSlots ? plantPicker?.slotIndex === slotIndex : undefined}
                  aria-haspopup={canManageSlots ? 'listbox' : undefined}
                  aria-label={t('combat.lingtian.plantSlotAria', { index: slotIndex + 1 })}
                  className={`nearby-card lingtian-slot-card is-empty${canManageSlots ? '' : ' is-locked'}${plantPicker?.slotIndex === slotIndex ? ' is-picking' : ''}`}
                  disabled={!canManageSlots}
                  key={`empty-${slotIndex}`}
                  onClick={event => {
                    if (!canManageSlots) return
                    const anchorEl = event.currentTarget
                    setPlantPicker(current =>
                      current?.slotIndex === slotIndex ? null : { slotIndex, anchor: anchorEl },
                    )
                  }}
                  title={canManageSlots ? t('combat.lingtian.emptySlotHint') : t('combat.lingtian.noManagePermHint')}
                  type="button"
                >
                  <span className="lingtian-empty-plus" aria-hidden="true">＋</span>
                  <div className="lingtian-empty-text">
                    <strong>{t('combat.lingtian.emptySlotTitle', { index: slotIndex + 1 })}</strong>
                    <small>
                      {canManageSlots
                        ? t('combat.lingtian.emptySlotDesc')
                        : t('combat.lingtian.noManagePermShort')}
                    </small>
                  </div>
                </button>
              )
            }

            const itemDef = findItemInCatalog(items, slot.itemId)
            const itemName = resolveAssetName(t, slot.itemId, itemDef?.name)
            const stockRatio = slot.capacity > 0 ? slot.stock / slot.capacity : 0
            const upgradeRatio = slot.upgradeRequiredAmount > 0 ? slot.contributedAmount / slot.upgradeRequiredAmount : 0
            const isDepleted = slot.stock < 1
            const isFull = slot.stock >= slot.capacity
            const countdownSec = Math.max(0, Math.ceil(slot.nextRecoveryUnixSeconds - nowSec))

            return (
              <button
                className={`nearby-card lingtian-slot-card is-planted${isDepleted ? ' is-depleted' : ''}`}
                key={`slot-${slot.slotIndex}`}
                onClick={() => {
                  setContributeAmount('')
                  setDetailSlotIndex(slot.slotIndex)
                }}
                type="button"
              >
                <span className="lingtian-slot-icon">
                  <ItemIcon itemId={slot.itemId} size={32} />
                </span>
                <div className="lingtian-slot-body">
                  <div className="nearby-monster-title">
                    <strong>{itemName}</strong>
                    <span className="nearby-level-badge">Lv.{slot.level}</span>
                  </div>
                  <div className="lingtian-slot-stock-row">
                    <span className={isDepleted ? 'is-depleted-text' : ''}>
                      {t('combat.lingtian.stockFraction', {
                        stock: formatInteger(slot.stock),
                        capacity: formatInteger(slot.capacity),
                      })}
                    </span>
                    <small>
                      {t('combat.lingtian.hourlyRate', {
                        rate: formatInteger(Math.round(slot.hourlyRecovery)),
                      })}
                    </small>
                  </div>
                  <SlotProgressBar tone="stock" value={stockRatio} />
                  <small className="lingtian-slot-sub">
                    {isFull
                      ? t('combat.lingtian.stockFull')
                      : countdownSec > 0
                        ? t('combat.lingtian.nextRecoveryIn', { time: formatRemainingSeconds(countdownSec) })
                        : t('combat.lingtian.recoveringSoon')}
                  </small>
                  {slot.contributedAmount > 0 && (
                    <div className="lingtian-slot-upgrade-mini">
                      <small>
                        {t('combat.lingtian.upgradeProgressMini', {
                          contributed: formatInteger(slot.contributedAmount),
                          required: formatInteger(slot.upgradeRequiredAmount),
                        })}
                      </small>
                      <SlotProgressBar tone="upgrade" value={upgradeRatio} />
                    </div>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* 开垦选种：贴靠目标空槽的通用待选列表（CandidatePicker），选中后弹二次确认 */}
      <CandidatePicker
        allowEmpty={false}
        anchor={plantPicker?.anchor ?? null}
        hint={t('combat.lingtian.pickerRuleHint', { cost: RECLAIM_COST.toLocaleString('en-US') })}
        onClose={() => setPlantPicker(null)}
        onSelect={key => {
          if (key === null || plantSlotIndex === null) return
          const crop = eligibleCrops.find(entry => entry.itemId === key)
          if (!crop || plantedItemIds.has(crop.itemId)) return
          setPendingPlantCrop(crop)
        }}
        open={plantPicker !== null}
        options={cropOptions}
        title={plantSlotIndex !== null ? t('combat.lingtian.pickerTitle', { index: plantSlotIndex + 1 }) : ''}
        value={null}
      />

      {/* 开垦二次确认 */}
      <ConfirmDialog
        description={pendingPlantCrop
          ? t('combat.lingtian.plantConfirmDesc', {
              name: resolveAssetName(t, pendingPlantCrop.itemId, findItemInCatalog(items, pendingPlantCrop.itemId)?.name),
              cost: formatInteger(RECLAIM_COST),
            })
          : ''}
        onClose={() => setPendingPlantCrop(null)}
        onConfirm={handleConfirmPlant}
        open={pendingPlantCrop !== null}
        title={t('combat.lingtian.plantConfirmTitle')}
      />

      {/* 已开垦槽位详情、升级投料与铲除弹窗 */}
      {detailSlot && (() => {
        const itemDef = findItemInCatalog(items, detailSlot.itemId)
        const itemName = resolveAssetName(t, detailSlot.itemId, itemDef?.name)
        const actionDef = findActionInCatalog(actions, detailSlot.actionId)
        const nextLevel = detailSlot.targetLevel > detailSlot.level ? detailSlot.targetLevel : detailSlot.level + 1
        const stockRatio = detailSlot.capacity > 0 ? detailSlot.stock / detailSlot.capacity : 0
        const upgradeRatio = detailSlot.upgradeRequiredAmount > 0
          ? detailSlot.contributedAmount / detailSlot.upgradeRequiredAmount
          : 0
        const isFull = detailSlot.stock >= detailSlot.capacity
        const countdownSec = Math.max(0, Math.ceil(detailSlot.nextRecoveryUnixSeconds - nowSec))

        return (
          <Modal
            className="building-detail-modal"
            labelledBy="lingtian-slot-detail-title"
            onClose={() => {
              setDetailSlotIndex(null)
              setConfirmContributeOpen(false)
              setConfirmUprootOpen(false)
            }}
            open
            size="medium"
          >
            <header className="build-picker-header">
              <h2 id="lingtian-slot-detail-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ItemIcon itemId={detailSlot.itemId} />
                <span>{itemName}</span>
                <span className="nearby-level-badge">Lv.{detailSlot.level}</span>
              </h2>
            </header>

            <div className="building-detail-body">
              {/* 一、存量与恢复 */}
              <section className="building-section-card">
                <h4 className="building-section-title">{t('combat.lingtian.detailStockHeading')}</h4>
                <div className="lingtian-detail-metrics">
                  <div>
                    <span>{t('combat.lingtian.currentStockLabel')}</span>
                    <strong>{formatInteger(detailSlot.stock)} / {formatInteger(detailSlot.capacity)}</strong>
                  </div>
                  <div>
                    <span>{t('combat.lingtian.hourlyRecoveryLabel')}</span>
                    <strong>+{formatInteger(Math.round(detailSlot.hourlyRecovery))} / h</strong>
                  </div>
                  <div>
                    <span>{t('combat.lingtian.nextRecoveryLabel')}</span>
                    <strong>
                      {isFull
                        ? t('combat.lingtian.stockFull')
                        : countdownSec > 0
                          ? formatRemainingSeconds(countdownSec)
                          : t('combat.lingtian.recoveringSoon')}
                    </strong>
                  </div>
                </div>
                <SlotProgressBar tone="stock" value={stockRatio} />
                {actionDef && (
                  <p className="party-card-desc" style={{ marginTop: 8 }}>
                    {t('combat.lingtian.linkedActionHint', { action: actionDef.name })}
                  </p>
                )}
              </section>

              {/* 二、扩容升级（分批投料） */}
              <section className="building-section-card">
                <div className="building-section-header-row">
                  <h4 className="building-section-title">{t('combat.lingtian.detailUpgradeHeading')}</h4>
                  <span className="nearby-level-badge">Lv.{detailSlot.level} → Lv.{nextLevel}</span>
                </div>
                <p className="party-card-desc">
                  {t('combat.lingtian.upgradeCapacityDesc', {
                    from: formatInteger(detailSlot.capacity),
                    to: formatInteger(detailSlot.nextLevelCapacity),
                    cost: formatInteger(detailSlot.upgradeRequiredAmount),
                  })}
                </p>
                <div className="lingtian-upgrade-progress-row">
                  <ItemReference
                    amount={detailSlot.upgradeRequiredAmount}
                    itemId={detailSlot.itemId}
                    valueContent={
                      <span className="underlined-value">
                        {formatInteger(detailSlot.contributedAmount)} / {formatInteger(detailSlot.upgradeRequiredAmount)}
                      </span>
                    }
                  />
                </div>
                <SlotProgressBar tone="upgrade" value={upgradeRatio} />
                <div className="lingtian-contribute-controls">
                  <small>
                    {t('combat.nearby.contributeOwned', { amount: formatInteger(detailOwned) })}
                    {' · '}
                    {t('combat.nearby.contributeNeed', { amount: formatInteger(detailRemainingNeed) })}
                  </small>
                  <div className="lingtian-contribute-input-row">
                    <input
                      aria-label={t('combat.lingtian.contributeAmountAria')}
                      max={maxContribute}
                      min={0}
                      onChange={event => setContributeAmount(event.target.value)}
                      placeholder={t('combat.lingtian.contributePlaceholder')}
                      step={1}
                      type="number"
                      value={contributeAmount}
                    />
                    <button
                      disabled={maxContribute <= 0}
                      onClick={() => setContributeAmount(String(maxContribute))}
                      type="button"
                    >
                      {t('combat.lingtian.fillMaxBtn')}
                    </button>
                    <button
                      className="confirm-primary"
                      disabled={parsedContribute <= 0}
                      onClick={() => setConfirmContributeOpen(true)}
                      type="button"
                    >
                      {t('combat.lingtian.contributeSubmitBtn')}
                    </button>
                  </div>
                </div>
              </section>

              {/* 三、快捷操作与铲除 */}
              <div className="lingtian-detail-footer">
                <button
                  onClick={() => {
                    setDetailSlotIndex(null)
                    useUiStore.getState().setActiveTab('exploration')
                  }}
                  type="button"
                >
                  <Icon name="exploration" size={14} /> {t('combat.lingtian.goExploreBtn')}
                </button>
                <button
                  className="danger"
                  disabled={!canManageSlots}
                  onClick={() => setConfirmUprootOpen(true)}
                  title={canManageSlots ? t('combat.lingtian.uprootBtn') : t('combat.lingtian.noManagePermHint')}
                  type="button"
                >
                  {t('combat.lingtian.uprootBtn')}
                </button>
              </div>
            </div>
          </Modal>
        )
      })()}

      {/* 投料升级二次确认 */}
      <ConfirmDialog
        description={detailSlot
          ? t('combat.lingtian.contributeConfirmDesc', {
              name: resolveAssetName(t, detailSlot.itemId, findItemInCatalog(items, detailSlot.itemId)?.name),
              amount: formatInteger(parsedContribute),
            })
          : ''}
        onClose={() => setConfirmContributeOpen(false)}
        onConfirm={handleConfirmContribute}
        open={confirmContributeOpen}
        title={t('combat.lingtian.contributeConfirmTitle')}
      />

      {/* 铲除灵田二次确认（强危险提示） */}
      <ConfirmDialog
        confirmLabel={t('combat.lingtian.uprootConfirmBtn')}
        danger
        description={detailSlot
          ? t('combat.lingtian.uprootConfirmDesc', {
              name: resolveAssetName(t, detailSlot.itemId, findItemInCatalog(items, detailSlot.itemId)?.name),
              level: detailSlot.level,
            })
          : ''}
        onClose={() => setConfirmUprootOpen(false)}
        onConfirm={handleConfirmUproot}
        open={confirmUprootOpen}
        title={t('combat.lingtian.uprootConfirmTitle')}
      />
    </section>
  )
})
