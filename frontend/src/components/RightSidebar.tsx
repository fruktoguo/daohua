import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { selectPartyLoadoutLocked, useSocialStore } from '../game/socialStore'
import { INVENTORY_GROUP_ORDER, calculateEquipmentSellPrice, calculateInventoryGroupTotalValue, getEquipmentMap, getItemMap, getOccupiedEquipmentCounts, parseEnhancementVariant, resolveEquipmentBaseSellPrice, resolveInventoryGroup, resolveProtectionUnitPrice, type InventoryGroupKey } from '../game/ids'
import { formatChineseSplitNumber, formatNumber } from '../game/format'
import { isExternalLocaleActive, localeParens, resolveAssetName } from '../game/entityNames'
import { useUncertainAwakening } from '../game/traitAwakeningSettlement'
import type { CombatEquipmentDefinition, InventoryItem, ItemDefinition } from '../game/types'
import { useUiStore, type RightColumnTab } from '../uiStore'
import { useT } from '../i18n'
import { InventoryItemCell } from './InventoryItemCell'
import { AwakeningSettlementButton } from './AwakeningSettlementButton'
import { EquipmentPanel } from './EquipmentPanel'
import { AbilitiesPanel } from './AbilitiesPanel'
import { PartyLoadoutLock } from './PartyLoadoutLock'
import { LoadoutPresetPanel } from './LoadoutPresetPanel'
import { StagedLootSection } from './StagedLootSection'

/**
 * 储物袋（背包）物品网格展示面板：
 * 物品按「重要 / 消耗品 / 装备法宝 / 功法 / 材料」五组小标题分段陈列（非顶部 Tab），
 * 空组不渲染；组内保持服务端资产顺序（asset_id 字典序）。
 */
export const InventoryPanel = memo(function InventoryPanel({ className = '', locked }: { className?: string; locked: boolean }): React.JSX.Element {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const pendingAwakening = useUncertainAwakening(playerId)
  const inventory = useGameStore(state => state.inventory)
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const occupiedCounts = useGameStore(state => getOccupiedEquipmentCounts(state.combat?.equipment, state.queue?.entries))
  const inventoryFocusTarget = useUiStore(state => state.inventoryFocusTarget)
  const clearInventoryFocus = useUiStore(state => state.clearInventoryFocus)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [locatedKey, setLocatedKey] = useState<string | null>(null)
  const locateTimerRef = useRef<number | null>(null)

  const dismissLocated = useCallback(() => {
    if (locateTimerRef.current !== null) {
      window.clearTimeout(locateTimerRef.current)
      locateTimerRef.current = null
    }
    setLocatedKey(null)
    clearInventoryFocus()
  }, [clearInventoryFocus])

  // 阶段一（重）：按配表分组 + 排序。结果只取决于背包与配表，与「已穿戴/强化锁定」无关，
  // 因此不再被高频的队列补丁牵着走——此前每次队列推进都要对整包做一遍 localeCompare 排序。
  const sortedGroups = useMemo(() => {
    const buckets = new Map<InventoryGroupKey, InventoryItem[]>()
    for (const item of inventory) {
      if (item.amount <= 0) continue
      const key = resolveInventoryGroup(item.itemId, items, equipment)
      const bucket = buckets.get(key)
      if (bucket) bucket.push(item)
      else buckets.set(key, [item])
    }
    const itemMap = getItemMap(items)
    const eqMap = getEquipmentMap(equipment)
    const resolveItemTier = (inv: InventoryItem): number => {
      const eqDef = eqMap.get(inv.itemId)
      if (eqDef?.tier != null) return eqDef.tier
      const itemDef = itemMap.get(inv.itemId)
      if (itemDef?.tier != null) return itemDef.tier
      return inv.tier ?? 1
    }

    return INVENTORY_GROUP_ORDER.map(key => {
      const list = buckets.get(key) ?? []
      list.sort((left, right) => {
        const tierDiff = resolveItemTier(right) - resolveItemTier(left)
        if (tierDiff !== 0) return tierDiff
        const enhanceDiff = parseEnhancementVariant(right.variant) - parseEnhancementVariant(left.variant)
        if (enhanceDiff !== 0) return enhanceDiff
        const leftLabel = resolveAssetName(t, left.itemId, left.name)
        const rightLabel = resolveAssetName(t, right.itemId, right.name)
        return leftLabel.localeCompare(rightLabel, isExternalLocaleActive() ? 'en' : 'zh-CN') || left.itemId.localeCompare(right.itemId)
      })
      return { key, list }
    })
  }, [inventory, items, equipment, t])

  // 阶段二（轻）：扣除已穿戴与当前强化锁定的占用件数。按 (itemId, 强化等级) 精确扣减，
  // 同物不同 +N 行互不串位；全数占用的行与随之为空的组被丢弃。占用表按状态引用缓存，
  // 队列补丁到这里只退化为一次 O(袋内条目) 过滤。
  const groups = useMemo(() => {
    const itemMap = getItemMap(items)
    const eqMap = getEquipmentMap(equipment)
    return sortedGroups
      .map(group => {
        const filteredList = occupiedCounts.size === 0
          ? group.list
          : group.list.filter(item =>
              item.amount - (occupiedCounts.get(`${item.itemId}#${parseEnhancementVariant(item.variant)}`) ?? 0) > 0
            )
        const totalValue = calculateInventoryGroupTotalValue(filteredList, itemMap, eqMap, occupiedCounts)
        const entries: Array<{
          item: InventoryItem
          definition?: ItemDefinition
          equipmentDef?: CombatEquipmentDefinition
          occupiedCount: number
          unitPrice: number
        }> = filteredList.map(item => {
          const definition = itemMap.get(item.itemId)
          const equipmentDef = eqMap.get(item.itemId)
          const enhancementLevel = parseEnhancementVariant(item.variant)
          const occupiedCount = equipmentDef
            ? (occupiedCounts.get(`${item.itemId}#${enhancementLevel}`) ?? 0)
            : 0
          const isEquipment = equipmentDef !== undefined || item.itemId.startsWith('equipment.')
          const eqBasePrice = isEquipment ? resolveEquipmentBaseSellPrice(item.itemId, equipmentDef) : 0
          const protectionPrice = eqBasePrice > 0 ? resolveProtectionUnitPrice(eqBasePrice, equipmentDef, items, equipment) : 0
          const unitPrice = eqBasePrice > 0
            ? calculateEquipmentSellPrice(eqBasePrice, protectionPrice, enhancementLevel)
            : (definition?.sellPrice ?? 0)
          return { item, definition, equipmentDef, occupiedCount, unitPrice }
        })
        return {
          key: group.key,
          list: filteredList,
          entries,
          totalValue,
        }
      })
      .filter(group => group.list.length > 0)
  }, [sortedGroups, occupiedCounts, items, equipment])

  // 响应外部（如青灯看板娘高价值播报气泡）的储物袋物品定位指令：
  // 精确匹配 itemId#enhancementLevel（缺省回退匹配同 itemId 首项），丝滑滚入视口中央并点亮 4.5s 修仙准星指示框。
  useEffect(() => {
    if (!inventoryFocusTarget) {
      setLocatedKey(null)
      return undefined
    }

    const exactKey = `${inventoryFocusTarget.itemId}#${inventoryFocusTarget.enhancementLevel}`
    let matchedKey: string | null = null
    for (const group of groups) {
      for (const entry of group.entries) {
        const key = `${entry.item.itemId}#${parseEnhancementVariant(entry.item.variant)}`
        if (key === exactKey) {
          matchedKey = key
          break
        }
        if (matchedKey === null && entry.item.itemId === inventoryFocusTarget.itemId) {
          matchedKey = key
        }
      }
      if (matchedKey === exactKey) break
    }

    if (!matchedKey) {
      setLocatedKey(null)
      return undefined
    }

    setLocatedKey(matchedKey)
    if (locateTimerRef.current !== null) {
      window.clearTimeout(locateTimerRef.current)
    }
    locateTimerRef.current = window.setTimeout(() => {
      locateTimerRef.current = null
      setLocatedKey(null)
      useUiStore.getState().clearInventoryFocus()
    }, 4500)

    const keyToScroll = matchedKey
    const rafId = window.requestAnimationFrame(() => {
      const container = panelRef.current
      if (!container) return
      const markers = container.querySelectorAll<HTMLElement>('[data-inventory-locate-key]')
      for (const marker of markers) {
        if (marker.dataset.inventoryLocateKey === keyToScroll) {
          const anchor = marker.closest<HTMLElement>('.inventory-item-anchor') ?? marker
          anchor.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
          break
        }
      }
    })

    return () => {
      window.cancelAnimationFrame(rafId)
    }
  }, [inventoryFocusTarget, groups])

  useEffect(() => {
    return () => {
      if (locateTimerRef.current !== null) {
        window.clearTimeout(locateTimerRef.current)
      }
    }
  }, [])

  return (
    <div className={`inventory-view-panel ${className}`.trim()} ref={panelRef}>
      {playerId && pendingAwakening && (
        <AwakeningSettlementButton className="option-toggle-btn" playerId={playerId} requestId={pendingAwakening} />
      )}
      <StagedLootSection className="inventory-staged-loot" variant="card" />
      {groups.map(group => (
        <section className="inventory-group" key={group.key}>
          <div className="inventory-group-header">
            <span className="inventory-group-title">
              <span className="inventory-group-name">{t(`app.inventoryPanel.group.${group.key}`)}</span>
              <span
                className="inventory-group-value"
                title={t('app.inventoryPanel.groupTotalValueExact', {
                  total: isExternalLocaleActive()
                    ? formatNumber(group.totalValue, { showDecimals: false })
                    : formatChineseSplitNumber(group.totalValue, { showDecimals: false }),
                })}
              >
                {localeParens(t('app.inventoryPanel.groupTotalValue', { total: formatNumber(group.totalValue, { showDecimals: false }) }))}
              </span>
            </span>
            <span className="inventory-group-count">{group.list.length}</span>
          </div>
          <div className="inventory-grid">
            {group.entries.map(({ item, definition, equipmentDef, occupiedCount, unitPrice }) => {
              const cellLocateKey = `${item.itemId}#${parseEnhancementVariant(item.variant)}`
              return (
                <InventoryItemCell
                  combatLoadoutLocked={locked && group.key === 'equipment'}
                  definition={definition}
                  equipmentDef={equipmentDef}
                  item={item}
                  key={`${item.itemId}#${item.variant ?? ''}`}
                  located={locatedKey === cellLocateKey}
                  occupiedCount={occupiedCount}
                  onLocateDismiss={dismissLocated}
                  unitPrice={unitPrice}
                />
              )
            })}
          </div>
        </section>
      ))}
    </div>
  )
})

/** 侧栏 Tab 配置：id 对应 uiStore 的 RightColumnTab，labelKey 拼入 app.rightTab.* 词条 */
interface TabConfig {
  id: RightColumnTab
  labelKey: RightColumnTab
}

/** 侧栏页签：储物袋 / 装备 / 功法 / 配装。 */
const TABS: readonly TabConfig[] = [
  { id: 'inventory', labelKey: 'inventory' },
  { id: 'equipment', labelKey: 'equipment' },
  { id: 'abilities', labelKey: 'abilities' },
  { id: 'loadout', labelKey: 'loadout' },
]

/**
 * 客户端右侧主栏多 Tab 容器组件 (RightSidebar)
 *
 * 聚合角色的随身物品与装配：
 * 1. 【储物袋】：行囊材料、丹药、装备与道具网格；
 * 2. 【装备】：本命虚影与六部位装备阵列及技艺工具预留；
 * 3. 【功法】：斗法神通装配与已学功法秘籍目录。
 * 4. 【配装】：编辑个人命名预设，不修改当前装配。
 */
export const RightSidebar = memo(function RightSidebar({ className = '' }: { className?: string }): React.JSX.Element {
  const t = useT()
  const rightColumnTab = useUiStore(state => state.rightColumnTab)
  const setRightColumnTab = useUiStore(state => state.setRightColumnTab)
  const locked = useSocialStore(selectPartyLoadoutLocked)

  return (
    <section className={`panel right-sidebar-panel ${className}`.trim()}>
      <header className="right-sidebar-header">
        <div aria-label={t('app.rightTab.tabAria')} className="right-sidebar-nav" role="tablist">
          {TABS.map(tab => {
            const isActive = rightColumnTab === tab.id
            return (
              <button
                aria-selected={isActive}
                className={`right-sidebar-tab-btn ${isActive ? 'is-active' : ''}`}
                key={tab.id}
                onClick={() => setRightColumnTab(tab.id)}
                role="tab"
                type="button"
              >
                <span className="right-sidebar-tab-label">{t(`app.rightTab.${tab.labelKey}`)}</span>
              </button>
            )
          })}
        </div>
        {rightColumnTab !== 'loadout' && <PartyLoadoutLock />}
      </header>

      <div className="right-sidebar-body">
        {rightColumnTab === 'inventory' && <InventoryPanel locked={locked} />}
        {rightColumnTab === 'equipment' && <EquipmentPanel locked={locked} />}
        {rightColumnTab === 'abilities' && <AbilitiesPanel locked={locked} />}
        {rightColumnTab === 'loadout' && <LoadoutPresetPanel />}
      </div>
    </section>
  )
})
