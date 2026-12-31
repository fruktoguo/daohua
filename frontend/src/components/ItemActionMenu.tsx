import { featureLevel, unlock } from '../game/featureGuide'
import { useCallback, useState, type ReactNode } from 'react'
import { buildItemChatMarkup } from '../game/chatMarkup'
import { shareToChat } from '../game/chatShare'
import { resolveAssetName } from '../game/entityNames'
import { useGameStore } from '../game/gameStore'
import { findEquipmentInCatalog, findItemInCatalog } from '../game/ids'
import { useMarketStore } from '../game/marketStore'
import { useSocialStore } from '../game/socialStore'
import type { CombatEquipmentDefinition, ItemDefinition } from '../game/types'
import { getT } from '../i18n'
import { useUiStore } from '../uiStore'
import {
  FloatingMenuGroup,
  FloatingMenuItem,
  FloatingPopover,
  type FloatingPlacement,
} from './FloatingPopover'

/**
 * 全局上下文感知物品交互菜单包裹组件 Props
 */
export interface ItemActionMenuPopoverProps {
  /** 物品唯一 ID */
  itemId: string
  /** 装备强化等级（>0 时菜单标题与分享/图鉴附带 +N） */
  enhancementLevel?: number
  /** 服务端物品定义（缺省时惰性回查全局目录） */
  definition?: ItemDefinition
  /** 服务端装备定义（缺省时惰性回查全局目录） */
  equipmentDefinition?: CombatEquipmentDefinition
  /** 自定义菜单标题（缺省自动解析本地化名称 + 强化等级） */
  displayTitle?: string
  /** 场景前置自定义菜单项（如坊市「查看盘口」、商店「购买」、装备槽「更换装备」） */
  leadingItems?: ReactNode
  /** 场景后置自定义菜单项 */
  trailingItems?: ReactNode
  /** 是否隐藏「去坊市交易」选项（如已在坊市该标的详情页内或自定义了交易入口） */
  hideTrade?: boolean
  /** 是否隐藏「分享到聊天」选项 */
  hideShare?: boolean
  /** 触发方式：默认左键点击 'click'；强左键操作槽位可传 'contextmenu' 改右键唤起 */
  trigger?: 'click' | 'contextmenu'
  /** 额外右键回调（仅 trigger='click' 时透传） */
  onContextMenu?: (event: React.MouseEvent) => void
  /** 是否启用 display: contents 避免影响父级 flex/grid 布局 */
  displayContents?: boolean
  /** 是否阻止触发器点击冒泡（默认 true，防止行内物品胶囊误触发外层卡片点击） */
  stopClickPropagation?: boolean
  /** 弹出方向 */
  placement?: FloatingPlacement
  /** 外部样式类名 */
  className?: string
  /** 触发子元素 */
  children: ReactNode
}

/**
 * 全游戏统一的上下文感知物品交互菜单 (ItemActionMenuPopover)
 *
 * 任何场景下点击物品均可弹出符合当前上下文的操作菜单，且恒定包含「图鉴」选项（唤起独立来源/用途面板）。
 * 菜单内容采用函数式惰性求值，未展开时零 JSX 与目录查表开销，可安全挂载于 80+ 格坊市/图鉴长列表。
 */
export function ItemActionMenuPopover({
  itemId,
  enhancementLevel = 0,
  definition,
  equipmentDefinition,
  displayTitle,
  leadingItems,
  trailingItems,
  hideTrade = false,
  hideShare = false,
  trigger = 'click',
  onContextMenu,
  displayContents = true,
  stopClickPropagation = true,
  placement = 'right-start',
  className = 'inventory-item-menu-card',
  children,
}: ItemActionMenuPopoverProps): React.JSX.Element {
  const [contextMenuOpen, setContextMenuOpen] = useState(false)

  const renderMenuContent = useCallback(() => {
    const t = getT()
    const store = useGameStore.getState()
    const level = featureLevel(store)
    const itemDef = definition ?? findItemInCatalog(store.items, itemId)
    const eqDef = equipmentDefinition ?? findEquipmentInCatalog(store.equipment, itemId)
    const baseName = resolveAssetName(t, itemId, itemDef?.name, eqDef?.name)
    const lvl = Math.max(0, Math.floor(enhancementLevel))
    const title = displayTitle ?? (lvl > 0 ? `${baseName} +${lvl}` : baseName)
    const tradable = eqDef !== undefined || itemDef?.isTradable === true

    const handleOpenCodex = () => {
      useUiStore.getState().openItemCodex(itemId, { enhancementLevel: lvl })
    }

    const handleTrade = () => {
      const ui = useUiStore.getState()
      ui.closeItemCodex()
      ui.setSimulatorOpen(false)
      ui.closeAwakenResult()
      useSocialStore.getState().closePlayerCard()
      ui.setActiveTab('market')
      const market = useMarketStore.getState()
      market.setActiveTab('browse')
      market.setSelectedItemId(itemId, lvl > 0 ? lvl : null)
    }

    const handleShare = () => {
      shareToChat(buildItemChatMarkup(itemId, lvl))
    }

    return (
      <FloatingMenuGroup title={title}>
        {leadingItems}
        {level >= unlock.social && <FloatingMenuItem
          label={t('common.itemMenu.codex')}
          onClick={handleOpenCodex}
          tone="gold"
        />}
        {level >= unlock.market && tradable && !hideTrade && (
          <FloatingMenuItem
            label={t('app.inventoryPanel.trade')}
            onClick={handleTrade}
          />
        )}
        {!hideShare && (
          <FloatingMenuItem
            label={t('combat.chat.shareItem')}
            onClick={handleShare}
            tone="qi"
          />
        )}
        {trailingItems}
      </FloatingMenuGroup>
    )
  }, [
    definition,
    displayTitle,
    enhancementLevel,
    equipmentDefinition,
    hideShare,
    hideTrade,
    itemId,
    leadingItems,
    trailingItems,
  ])

  if (trigger === 'contextmenu') {
    const handleContextMenu = (event: React.MouseEvent) => {
      event.preventDefault()
      event.stopPropagation()
      setContextMenuOpen(true)
    }

    return (
      <FloatingPopover
        className={className}
        content={renderMenuContent}
        displayContents={displayContents}
        gap={6}
        onContextMenu={handleContextMenu}
        onOpenChange={setContextMenuOpen}
        open={contextMenuOpen}
        placement={placement}
        size="auto"
        trigger="manual"
      >
        {children}
      </FloatingPopover>
    )
  }

  return (
    <FloatingPopover
      className={className}
      content={renderMenuContent}
      displayContents={displayContents}
      gap={6}
      onContextMenu={onContextMenu}
      placement={placement}
      size="auto"
      stopClickPropagation={stopClickPropagation}
      trigger="click"
    >
      {children}
    </FloatingPopover>
  )
}
