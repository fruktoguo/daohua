import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { resolvePlayerActorId, useAvatarStore } from '../game/avatarStore'
import { resolveAssetName } from '../game/entityNames'
import { useGameStore } from '../game/gameStore'
import { sendLoadoutReplace } from '../game/loadoutCommands'
import { meetsEquipmentRequirement, resolveEquipmentTechnique } from '../game/equipmentRequirement'
import { collectOccupiedEquipmentCounts, findEquipmentInCatalog, findItemInCatalog, parseEnhancementVariant, resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import { useT } from '../i18n'
import { buildItemChatMarkup } from '../game/chatMarkup'
import { shareToChat } from '../game/chatShare'
import type { CombatEquipmentDefinition, EquipmentSlot, EquippedItem, InventoryItem, ItemDefinition } from '../game/types'
import { CharacterAvatar } from './CharacterAvatar'
import { ItemGridPicker, itemPickerEntryKey, type ItemPickerEntry } from './ItemGridPicker'
import { FloatingMenuItem } from './FloatingPopover'
import { ItemActionMenuPopover } from './ItemActionMenu'
import { ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { RealmBadge } from './RealmBadge'
import { calculateRealmInfo, serverExpToNextCap } from '../game/combatConstants'
import { Icon } from './Icon'

/** 槽位标签词条键（app.equipmentPanel 段下）：六部位 + 七技艺工具空槽文案 */
type EquipmentSlotLabelKey =
  | 'slotHead' | 'slotArmor' | 'slotLegs' | 'slotWeapon' | 'slotTrinket' | 'slotQiwu' | 'slotOffHand'
  | 'toolGathering' | 'toolMining' | 'toolAlchemy' | 'toolForging'
  | 'toolTalisman' | 'toolFormation' | 'toolEnhancement'

/** 面板槽位展示配置：slot 为装备协议槽位，labelKey 对应 app.equipmentPanel.* 词条 */
interface SlotConfig {
  slot: EquipmentSlot
  labelKey: EquipmentSlotLabelKey
}

const LEFT_SLOTS: readonly SlotConfig[] = [
  { slot: 'weapon', labelKey: 'slotWeapon' },
  { slot: 'head', labelKey: 'slotHead' },
  { slot: 'legs', labelKey: 'slotLegs' },
]

const RIGHT_SLOTS: readonly SlotConfig[] = [
  { slot: 'off-hand', labelKey: 'slotOffHand' },
  { slot: 'armor', labelKey: 'slotArmor' },
  { slot: 'trinket', labelKey: 'slotTrinket' },
  { slot: 'qiwu', labelKey: 'slotQiwu' },
]

const ALL_SLOTS: readonly SlotConfig[] = [
  LEFT_SLOTS[0], // weapon
  RIGHT_SLOTS[0], // off-hand
  LEFT_SLOTS[1], // head
  RIGHT_SLOTS[1], // armor
  LEFT_SLOTS[2], // legs
  RIGHT_SLOTS[2], // trinket
  RIGHT_SLOTS[3], // qiwu
]

/**
 * 技艺工具专属槽位（tool-<techniqueId>）：采集/挖掘/炼丹/炼器/符箓/阵法/强化。
 * 服务端按 slot 字符串唯一互斥；穿戴后为对应技艺行动提供 techniqueBonus.speedRatio 速度加成。
 */
const TOOL_SLOTS: readonly SlotConfig[] = [
  { slot: 'tool-gathering', labelKey: 'toolGathering' },
  { slot: 'tool-mining', labelKey: 'toolMining' },
  { slot: 'tool-alchemy', labelKey: 'toolAlchemy' },
  { slot: 'tool-forging', labelKey: 'toolForging' },
  { slot: 'tool-talisman', labelKey: 'toolTalisman' },
  { slot: 'tool-formation', labelKey: 'toolFormation' },
  { slot: 'tool-enhancement', labelKey: 'toolEnhancement' },
]

/**
 * 装备槽位归并匹配：面板六展示位对协议细分槽位做收敛——
 * weapon 位兼容 two-hand 双手武器；trinket 位归并 ring/neck/talisman 三类饰品。
 * 注意：技艺工具槽位不参与此归并，须经 isSlotMatchTarget 走精确比对。
 */
function isSlotMatch(equipmentSlot: EquipmentSlot, targetSlot: EquipmentSlot): boolean {
  if (equipmentSlot === targetSlot) return true
  if (targetSlot === 'weapon' && equipmentSlot === 'two-hand') return true
  if (targetSlot === 'trinket' && (equipmentSlot === 'ring' || equipmentSlot === 'neck' || equipmentSlot === 'talisman')) return true
  return false
}

/** 目标槽位命中判定：tool-* 工具槽位按协议槽位精确比对，其余走六部位归并 */
function isSlotMatchTarget(equipmentSlot: EquipmentSlot, targetSlot: EquipmentSlot): boolean {
  if (targetSlot.startsWith('tool-')) return equipmentSlot === targetSlot
  return isSlotMatch(equipmentSlot, targetSlot)
}

interface EquipmentSlotCardProps {
  config: SlotConfig
  equippedItem?: EquippedItem
  definition?: ItemDefinition
  equipmentDef?: CombatEquipmentDefinition
  /** 该槽位正被待选列表设置中（高亮描边） */
  picking?: boolean
  disabled?: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
}
const EquipmentSlotCard = memo(function EquipmentSlotCard({
  config,
  equippedItem,
  definition,
  equipmentDef,
  picking = false,
  disabled = false,
  onClick,
}: EquipmentSlotCardProps): React.JSX.Element {
  const t = useT()
  const slotName = t(`app.equipmentPanel.${config.labelKey}`)
  const buttonRef = useRef<HTMLButtonElement>(null)

  if (equippedItem && equipmentDef) {
    const metadata = resolveCatalogItemMetadata(equippedItem.itemId, {
      itemDefinition: definition,
      equipmentDefinition: equipmentDef,
      category: equipmentDef.slot,
      tone: 'gold',
      t,
    })

    const localizedEquipName = resolveAssetName(t, equippedItem.itemId, definition?.name, equipmentDef.name)
    const displayName = equippedItem.enhancementLevel > 0
      ? `${localizedEquipName} +${equippedItem.enhancementLevel}`
      : localizedEquipName

    const handleShareClick = (e: React.MouseEvent) => {
      e.stopPropagation()
      shareToChat(buildItemChatMarkup(equippedItem.itemId, equippedItem.enhancementLevel))
    }

    return (
      <ItemActionMenuPopover
        definition={definition}
        displayContents
        enhancementLevel={equippedItem.enhancementLevel}
        equipmentDefinition={equipmentDef}
        itemId={equippedItem.itemId}
        leadingItems={
          <FloatingMenuItem
            disabled={disabled}
            label={t('common.itemMenu.changeEquipment')}
            onClick={() => buttonRef.current?.click()}
            tone="jade"
          />
        }
        trigger="contextmenu"
      >
        <ItemTooltipTarget
          className="equipment-slot-anchor"
          definition={definition}
          disableActionMenu
          equipmentDefinition={equipmentDef}
          enhancementLevel={equippedItem.enhancementLevel}
          itemId={equippedItem.itemId}
          metadata={metadata}
        >
          <button
            className={`equipment-slot-btn is-equipped${picking ? ' is-picking' : ''}`}
            disabled={disabled}
            onClick={onClick}
            ref={buttonRef}
            type="button"
            aria-label={`${slotName}: ${displayName}`}
          >
            <ItemTile
              category={resolveItemCategoryLabel(equipmentDef.slot, t)}
              className="inventory-cell"
              enhancementLevel={equippedItem.enhancementLevel}
              itemId={equippedItem.itemId}
              level={metadata.level}
              name={displayName}
              rarity={metadata.rarity}
            />
          </button>
          <button
            aria-label={t('combat.chat.shareItem')}
            className="equipment-slot-share-btn"
            onClick={handleShareClick}
            title={t('combat.chat.shareItem')}
            type="button"
          >
            <Icon name="chat" size={12} />
          </button>
        </ItemTooltipTarget>
      </ItemActionMenuPopover>
    )
  }

  return (
    <button
      className={`equipment-slot-btn is-empty${picking ? ' is-picking' : ''}`}
      disabled={disabled}
      onClick={onClick}
      type="button"
      aria-label={slotName}
    >
      <span className="equipment-slot-empty-label">{slotName}</span>
    </button>
  )
})

const EMPTY_EQUIPPED_LIST: readonly EquippedItem[] = []
const EMPTY_INVENTORY: readonly InventoryItem[] = []

const EquipmentRealmBadge = memo(function EquipmentRealmBadge(): React.JSX.Element {
  const t = useT()
  const experience = useGameStore(state => state.stats.experience)
  const realmLevel = useGameStore(state => state.stats.realmLevel)
  const expToNextLinggen = useGameStore(state => state.stats.expToNextLinggen)
  const realmInfo = useMemo(
    () => calculateRealmInfo(experience ?? 0, realmLevel, serverExpToNextCap(expToNextLinggen, realmLevel)),
    [realmLevel, experience, expToNextLinggen, t],
  )
  return <RealmBadge realmInfo={realmInfo} />
})

/**
 * 装备管理面板 (EquipmentPanel)
 *
 * 核心特性：
 * 1. 【角色虚影居中】：中间展示角色立绘虚影与灵光法阵；
 * 2. 【装备环绕】：左侧（武器/头部/下装）与右侧（副手/衣服/饰品/练气后奇物）竖排；
 * 3. 【穿脱与挑选】：点击槽位打开专属物品网格挑选弹窗，支持一键穿戴与卸下；
 * 4. 【技艺工具槽位】：底部排布 7 个技艺工具专属槽位（采集/挖掘/炼丹/炼器/符箓/阵法/强化），
 *    点击同样呼出网格挑选穿脱，已装备工具为对应技艺行动提供速度加成。
 */
export const EquipmentPanel = memo(function EquipmentPanel({ locked }: { locked: boolean }): React.JSX.Element {
  const t = useT()
  const playerName = useGameStore(state => state.name)
  const visual = useGameStore(state => state.visual)
  const avatarId = useAvatarStore(state => state.avatarId)
  const realmLevel = useGameStore(state => state.stats.realmLevel)
  const hasCombat = useGameStore(state => state.combat !== null)
  const equippedList = useGameStore(state => state.combat?.equipment ?? EMPTY_EQUIPPED_LIST)
  const itemCatalog = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)

  const [pickingSlot, setActivePickingSlot] = useState<{ config: SlotConfig; anchor: HTMLElement } | null>(null)
  const activePickingSlot = locked && !pickingSlot?.config.slot.startsWith('tool-') ? null : pickingSlot
  const isPicking = activePickingSlot !== null
  const inventory = useGameStore(state => (isPicking ? state.inventory : EMPTY_INVENTORY))
  const queueEntries = useGameStore(state => (isPicking ? state.queue?.entries : undefined))
  useEffect(() => {
    if (locked) setActivePickingSlot(previous => previous?.config.slot.startsWith('tool-') ? previous : null)
  }, [locked])

  // 构建各槽位当前装备的映射（六部位归并展示位 + tool-* 工具槽位精确落位）
  const slotEquippedMap = useMemo(() => {
    const map = new Map<EquipmentSlot, { item: EquippedItem; definition?: ItemDefinition; equipmentDef?: CombatEquipmentDefinition }>()
    for (const eq of equippedList) {
      const eqDef = findEquipmentInCatalog(equipmentCatalog, eq.itemId)
      if (!eqDef) continue
      const itemDef = findItemInCatalog(itemCatalog, eq.itemId)

      // 技艺工具：协议槽位即展示位，服务端保证同槽唯一
      if (eqDef.slot.startsWith('tool-')) {
        map.set(eqDef.slot, { item: eq, definition: itemDef, equipmentDef: eqDef })
        continue
      }

      for (const config of ALL_SLOTS) {
        if (isSlotMatch(eqDef.slot, config.slot)) {
          map.set(config.slot, { item: eq, definition: itemDef, equipmentDef: eqDef })
          break
        }
      }
    }
    return map
  }, [equippedList, equipmentCatalog, itemCatalog])

  // 当前挑选弹窗的可选装备列表
  const pickerItems = useMemo<ItemPickerEntry[]>(() => {
    if (!activePickingSlot) return []
    const targetSlot = activePickingSlot.config.slot

    // 1. 过滤背包中符合该槽位的可用装备（扣除已穿戴与强化锁定，tool-* 工具槽按协议槽位精确比对）
    const occupiedCounts = collectOccupiedEquipmentCounts(equippedList, queueEntries)
    const matchingInventoryItems: ItemPickerEntry[] = []
    for (const inv of inventory) {
      if (inv.amount <= 0) continue
      const eqDef = findEquipmentInCatalog(equipmentCatalog, inv.itemId)
      if (!eqDef || !isSlotMatchTarget(eqDef.slot, targetSlot)) continue

      const itemDef = findItemInCatalog(itemCatalog, inv.itemId)
      const invEnhancementLevel = parseEnhancementVariant(inv.variant)
      const occupied = occupiedCounts.get(`${inv.itemId}#${invEnhancementLevel}`) ?? 0
      const availableAmount = inv.amount - occupied
      if (availableAmount <= 0) continue
      const invBaseName = resolveAssetName(t, inv.itemId, itemDef?.name, eqDef.name, inv.name)

      matchingInventoryItems.push({
        itemId: inv.itemId,
        name: invEnhancementLevel > 0 ? `${invBaseName} +${invEnhancementLevel}` : invBaseName,
        amount: availableAmount,
        tier: inv.tier ?? eqDef.tier,
        category: resolveItemCategoryLabel(resolveItemSubCategory(inv.itemId, itemDef, eqDef, inv.subCategory), t),
        description: itemDef?.description ?? eqDef.description ?? '',
        definition: itemDef,
        equipmentDefinition: eqDef,
        variant: inv.variant,
        enhancementLevel: invEnhancementLevel,
      })
    }

    // 2. 若当前部位已穿戴，且背包中数量为 0，补充展示当前穿戴装备便于对比/选中
    const currentEquipped = slotEquippedMap.get(targetSlot)
    const equippedKey = currentEquipped
      ? itemPickerEntryKey(
        currentEquipped.item.itemId,
        currentEquipped.item.enhancementLevel > 0 ? `+${Math.floor(currentEquipped.item.enhancementLevel)}` : null,
      )
      : null
    if (currentEquipped && !matchingInventoryItems.some(item => itemPickerEntryKey(item.itemId, item.variant) === equippedKey)) {
      const itemDef = currentEquipped.definition
      const eqDef = currentEquipped.equipmentDef
      const equippedName = resolveAssetName(t, currentEquipped.item.itemId, itemDef?.name, eqDef?.name)
      matchingInventoryItems.unshift({
        itemId: currentEquipped.item.itemId,
        name: currentEquipped.item.enhancementLevel > 0
          ? `${equippedName} +${Math.floor(currentEquipped.item.enhancementLevel)}`
          : equippedName,
        amount: 1,
        tier: itemDef?.tier ?? eqDef?.tier ?? 1,
        category: resolveItemCategoryLabel(resolveItemSubCategory(currentEquipped.item.itemId, itemDef, eqDef), t),
        description: itemDef?.description ?? eqDef?.description ?? '',
        definition: itemDef,
        equipmentDefinition: eqDef,
        variant: currentEquipped.item.enhancementLevel > 0 ? `+${Math.floor(currentEquipped.item.enhancementLevel)}` : null,
        enhancementLevel: Math.floor(currentEquipped.item.enhancementLevel),
      })
    }

    return matchingInventoryItems
  }, [activePickingSlot, inventory, equipmentCatalog, itemCatalog, slotEquippedMap, t, equippedList, queueEntries])

  // 处理装备选择 / 卸下（entry 携带变体：穿戴 +N 行时以对应强化等级写入槽位）
  const handleSelectEquipment = (selectedItemId: string | null, entry?: ItemPickerEntry | null) => {
    if (!hasCombat || !activePickingSlot) return
    const targetSlot = activePickingSlot.config.slot

    // 剔除当前槽位已穿戴的装备（tool-* 工具槽同样按精确比对互斥）
    const nextEquipped = equippedList.filter(eq => {
      const eqDef = findEquipmentInCatalog(equipmentCatalog, eq.itemId)
      if (!eqDef) return true
      return !isSlotMatchTarget(eqDef.slot, targetSlot)
    })

    // 若选择了新装备则推入（强化变体行以条目自带等级为准）
    if (selectedItemId) {
      const selectedEqDef = findEquipmentInCatalog(equipmentCatalog, selectedItemId)
      const requiredLevel = selectedEqDef?.level ?? 1
      const isAlreadyEquipped = equippedList.some(eq => eq.itemId === selectedItemId)
      if (!isAlreadyEquipped
        && !meetsEquipmentRequirement(selectedEqDef, realmLevel ?? 1, useGameStore.getState().combat?.techniqueExperiences)) {
        useGameStore.getState().setNotice(t(
          resolveEquipmentTechnique(selectedEqDef) ? 'app.inventoryPanel.equipmentToolTooLow' : 'app.inventoryPanel.equipmentRealmTooLow',
          { level: requiredLevel },
        ))
        return
      }
      nextEquipped.push({
        itemId: selectedItemId,
        enhancementLevel: entry?.enhancementLevel ?? 0,
      })
    }

    // 经统一入口发送：功法槽位会顺带完成类别互斥与等级归一化。
    sendLoadoutReplace({ equipment: nextEquipped })

    setActivePickingSlot(null)
  }

  const activeSlotEquipped = activePickingSlot ? slotEquippedMap.get(activePickingSlot.config.slot) : null
  // 已穿戴选中键与变体复合键对齐：+N 槽位高亮落在同变体行而非基础行。
  const currentPickerValue = activeSlotEquipped
    ? itemPickerEntryKey(
      activeSlotEquipped.item.itemId,
      activeSlotEquipped.item.enhancementLevel > 0 ? `+${Math.floor(activeSlotEquipped.item.enhancementLevel)}` : null,
    )
    : null
  const pickerTitle = activePickingSlot
    ? t('app.equipmentPanel.chooseEquipmentTitle', { slot: t(`app.equipmentPanel.${activePickingSlot.config.labelKey}`) })
    : ''

  return (
    <div className="equipment-view-panel">
      {/* 上部主舞台：装备环绕角色虚影 */}
      <div className="equipment-stage">
        {/* 左侧三槽位：武器、头部、下装 */}
        <div className="equipment-slot-col equipment-slot-col--left">
          {LEFT_SLOTS.map(config => {
            const data = slotEquippedMap.get(config.slot)
            return (
              <EquipmentSlotCard
                config={config}
                definition={data?.definition}
                disabled={locked}
                equipmentDef={data?.equipmentDef}
                equippedItem={data?.item}
                key={config.slot}
                onClick={event => {
                  const anchor = event.currentTarget
                  setActivePickingSlot(prev => prev?.config.slot === config.slot ? null : { config, anchor })
                }}
                picking={activePickingSlot?.config.slot === config.slot}
              />
            )
          })}
        </div>

        {/* 中间角色法相虚影与修士名牌 */}
        <div className="equipment-avatar-center">
          <div className="equipment-avatar-phantom-halo" aria-hidden="true" />
          <div className="equipment-avatar-phantom-stage">
            <CharacterAvatar
              actorId={resolvePlayerActorId(avatarId)}
              name={playerName}
              role="player"
              visual={visual}
            />
          </div>
          <div className="equipment-avatar-meta">
            <strong className="equipment-avatar-name">{playerName}</strong>
            <div className="equipment-avatar-badge-wrap">
              <EquipmentRealmBadge />
            </div>
          </div>
        </div>

        {/* 右侧槽位：副手、衣服、饰品、奇物 */}
        <div className="equipment-slot-col equipment-slot-col--right">
          {RIGHT_SLOTS.map(config => {
            if (config.slot === 'qiwu' && (realmLevel ?? 1) < 19) return null
            const data = slotEquippedMap.get(config.slot)
            return (
              <EquipmentSlotCard
                config={config}
                definition={data?.definition}
                disabled={locked}
                equipmentDef={data?.equipmentDef}
                equippedItem={data?.item}
                key={config.slot}
                onClick={event => {
                  const anchor = event.currentTarget
                  setActivePickingSlot(prev => prev?.config.slot === config.slot ? null : { config, anchor })
                }}
                picking={activePickingSlot?.config.slot === config.slot}
              />
            )
          })}
        </div>
      </div>

      {/* 底部技艺工具专属槽位（七技艺各一，点击呼出网格挑选穿脱） */}
      <div className="equipment-tools-section">
        <div className="equipment-tools-header">
          <span className="equipment-tools-title">{t('app.equipmentPanel.toolsTitle')}</span>
        </div>
        <div className="equipment-tools-grid">
          {TOOL_SLOTS.map(config => {
            const data = slotEquippedMap.get(config.slot)
            return (
              <EquipmentSlotCard
                config={config}
                definition={data?.definition}
                equipmentDef={data?.equipmentDef}
                equippedItem={data?.item}
                key={config.slot}
                onClick={event => {
                  const anchor = event.currentTarget
                  setActivePickingSlot(prev => prev?.config.slot === config.slot ? null : { config, anchor })
                }}
                picking={activePickingSlot?.config.slot === config.slot}
              />
            )
          })}
        </div>
      </div>

      {/* 装备待选列表（贴靠目标槽位浮出） */}
      <ItemGridPicker
        allowEmpty
        anchor={activePickingSlot?.anchor ?? null}
        items={pickerItems}
        onClose={() => setActivePickingSlot(null)}
        onSelect={handleSelectEquipment}
        open={activePickingSlot !== null}
        title={pickerTitle}
        value={currentPickerValue}
      />
    </div>
  )
})
