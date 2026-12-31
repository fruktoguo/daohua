import { discoveryOf, featureLevel, unlock, type Discovery } from '../game/featureGuide'
import { fabaoKey } from '../game/fabaoAssets'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { availableInventoryGroups, getOccupiedEquipmentCounts, prepareInventoryGroups } from '../game/ids'
import { formatChineseSplitNumber, formatNumber } from '../game/format'
import { isExternalLocaleActive, localeParens } from '../game/entityNames'
import { useUncertainAwakening } from '../game/traitAwakeningSettlement'
import { useUiStore, type RightColumnTab } from '../uiStore'
import { useT } from '../i18n'
import { InventoryItemCell } from './InventoryItemCell'
import { AwakeningSettlementButton } from './AwakeningSettlementButton'
import { EquipmentPanel } from './EquipmentPanel'
import { AbilitiesPanel } from './AbilitiesPanel'
import { PartyLoadoutLock, useCombatLoadoutLocked } from './PartyLoadoutLock'
import { LoadoutPresetPanel } from './LoadoutPresetPanel'
import { StagedLootSection } from './StagedLootSection'

/**
 * 储物袋（背包）物品网格展示面板：
 * 物品按「重要 / 消耗品 / 装备法宝 / 功法 / 材料」五组小标题分段陈列（非顶部 Tab），
 * 空组不渲染，组内依次按品阶、强化、当前语言名称与物品编号排序。
 */
export const InventoryPanel = memo(function InventoryPanel({ className = '', locked }: { className?: string; locked: boolean }): React.JSX.Element {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const pendingAwakening = useUncertainAwakening(playerId)
  const inventory = useGameStore(state => state.inventory)
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const occupiedCounts = useGameStore(state => getOccupiedEquipmentCounts(state.combat?.equipment, state.queue?.entries, fabaoKey(state.fabao)))
  const inventoryFocusTarget = useUiStore(state => state.inventoryFocusTarget)
  const clearInventoryFocus = useUiStore(state => state.clearInventoryFocus)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const sortedGroups = useMemo(
    () => prepareInventoryGroups(inventory, items, equipment, t),
    [inventory, items, equipment, t],
  )
  const groups = useMemo(
    () => availableInventoryGroups(sortedGroups, occupiedCounts),
    [sortedGroups, occupiedCounts],
  )

  // 优先同物品同强化等级，缺少该变体时才定位到同物品的首个可用格。
  const locatedKey = useMemo(() => {
    if (!inventoryFocusTarget) return null
    const exactKey = `${inventoryFocusTarget.itemId}#${inventoryFocusTarget.enhancementLevel}`
    let firstMatch: string | null = null
    for (const group of groups) {
      for (const entry of group.entries) {
        if (entry.locateKey === exactKey) return exactKey
        if (firstMatch === null && entry.item.itemId === inventoryFocusTarget.itemId) firstMatch = entry.locateKey
      }
    }
    return firstMatch
  }, [inventoryFocusTarget, groups])

  // 高亮只随新的定位请求续期；持续掉落、采集更新不能把手动滚走的背包反复拉回来。
  useEffect(() => {
    if (!inventoryFocusTarget) return
    const timer = window.setTimeout(clearInventoryFocus, 4500)
    return () => window.clearTimeout(timer)
  }, [inventoryFocusTarget, clearInventoryFocus])

  useEffect(() => {
    if (!locatedKey) return
    const frame = window.requestAnimationFrame(() => {
      const marker = panelRef.current?.querySelector<HTMLElement>(`[data-inventory-locate-key="${CSS.escape(locatedKey)}"]`)
      if (!marker) return
      const anchor = marker.closest<HTMLElement>('.inventory-item-anchor') ?? marker
      anchor.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [inventoryFocusTarget, locatedKey])

  return (
    <div className={`inventory-view-panel ${className}`.trim()} ref={panelRef}>
      {playerId && pendingAwakening && (
        <AwakeningSettlementButton className="option-toggle-btn" playerId={playerId} requestId={pendingAwakening} />
      )}
      <InventoryGuide key={playerId} playerId={playerId} groups={groups} />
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
            <span className="inventory-group-count">{group.entries.length}</span>
          </div>
          <div className="inventory-grid">
            {group.entries.map(({ item, definition, equipmentDef, occupiedCount, unitPrice, locateKey }) => (
              <InventoryItemCell
                combatLoadoutLocked={locked && group.key === 'equipment'}
                definition={definition}
                equipmentDef={equipmentDef}
                item={item}
                key={`${item.itemId}#${item.variant ?? ''}`}
                located={locatedKey === locateKey}
                occupiedCount={occupiedCount}
                onLocateDismiss={clearInventoryFocus}
                unitPrice={unitPrice}
              />
            ))}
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
  const level = useGameStore(featureLevel)
  const rightColumnTab = useUiStore(state => state.rightColumnTab)
  const setRightColumnTab = useUiStore(state => state.setRightColumnTab)
  const locked = useCombatLoadoutLocked()

  return (
    <section className={`panel right-sidebar-panel ${className}`.trim()}>
      <header className="right-sidebar-header">
        <div aria-label={t('app.rightTab.tabAria')} className="right-sidebar-nav" role="tablist">
          {TABS.filter(tab => tab.id !== 'loadout' || level >= unlock.loadout).map(tab => {
            const isActive = rightColumnTab === tab.id
            return (
              <button
                data-unlock={tab.id === 'loadout' ? '7' : undefined}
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
        <PartyLoadoutLock />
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

/** 在物品所在的储物袋中提示，避免引导七环结束后又连续弹窗。 */
function InventoryGuide({ playerId, groups }: { playerId: string; groups: ReturnType<typeof availableInventoryGroups> }) {
  const t = useT()
  const enabled = useGameStore(s => featureLevel(s) < unlock.dungeon)
  const guiding = useUiStore(s => s.tutorialOverlayActive)
  const key = `daohua.discoveries.${playerId}`
  const [seen, setSeen] = useState(() => {
    try { return new Set<string>(localStorage.getItem(key)?.split(',') ?? []) }
    catch { return new Set<string>() }
  })
  if (!enabled || guiding || seen.size >= 4) return null
  let tip: Discovery | undefined
  for (const group of groups) {
    for (const { item, definition } of group.entries) {
      const kind = discoveryOf({ itemId: item.itemId, amount: item.amount, subCategory: definition?.subCategory ?? item.subCategory })
      if (kind && !seen.has(kind)) { tip = kind; break }
    }
    if (tip) break
  }
  if (!tip) return null
  const dismiss = (kind: Discovery) => {
    const next = new Set(seen).add(kind)
    setSeen(next)
    try { localStorage.setItem(key, [...next].join(',')) }
    catch { /* 浏览器禁用存储时仅本次打开有效。 */ }
  }
  const current = tip
  return <div className="guide-discovery">
    <span>{t(`app.guide.discovery.${current}`)}</span>
    <button type="button" className="ghost-button" onClick={() => dismiss(current)}>{t('app.guide.discovery.dismiss')}</button>
  </div>
}
