import { featureLevel, unlock } from '../game/featureGuide'
import { equipmentPosition } from '../game/qiwu'
import { isFabao } from '../game/fabaoAssets'
import { fabaoConfig } from '../game/loadoutPresets'
import { memo, useId, useMemo, useState } from 'react'
import { resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { meetsEquipmentRequirement, resolveEquipmentTechnique } from '../game/equipmentRequirement'
import { findEquipmentInCatalog, learnedAbilityLevel, parseEnhancementVariant, UNIVERSAL_FRAGMENT_ID } from '../game/ids'
import { sendLoadoutReplace } from '../game/loadoutCommands'
import { useMarketStore } from '../game/marketStore'
import { useT } from '../i18n'
import { buildItemChatMarkup } from '../game/chatMarkup'
import { shareToChat } from '../game/chatShare'
import { gameClient } from '../network/gameClient'
import { createRequestId, type TraitAwakenRequestDto } from '../network/protocol'
import { resolveAwakeningCandidates, traitMainTagLabel } from '../game/traitCatalog'
import { finishPendingAwakening, markPendingAwakeningUncertain, rememberPendingAwakening, usePendingAwakening } from '../game/traitAwakeningSettlement'
import { refreshTraitCatalog, useTraitCatalog } from '../game/useTraitCatalog'
import { useUiStore } from '../uiStore'
import type { CombatEquipmentDefinition, InventoryItem, ItemDefinition } from '../game/types'
import { AwakeningSettlementButton } from './AwakeningSettlementButton'
import { AwakeningChoiceDialog } from './AwakeningChoiceDialog'
import { FloatingMenuDivider, FloatingMenuGroup, FloatingMenuItem, FloatingPopover } from './FloatingPopover'
import { AbilityGridPicker } from './AbilityGridPicker'
import { ItemIcon } from './ItemIcon'
import { ItemCard } from './ItemDisplay'
import { MingshiModal } from './MingshiModal'
import { Modal } from './Modal'
import { QuantitySelector } from './QuantitySelector'

/** 物品数量弹窗模式：使用（批量研习）、丢弃（永久销毁）或系统回收（按 sellPrice 兑灵石） */
type ItemQuantityDialogMode = 'use' | 'discard' | 'recycle'

/**
 * 判断已装配装备与新装备之间的槽位冲突：
 * 同槽互斥；双手武器（two-hand）与单手武器（weapon）/副手（off-hand）互斥，
 * 与服务端 loadout.replace 的槽位唯一性约束保持一致。
 */
function equipmentSlotConflicts(existingSlot: string, targetSlot: string): boolean {
  if (existingSlot === targetSlot) return true
  if (targetSlot === 'two-hand' && (existingSlot === 'weapon' || existingSlot === 'off-hand')) return true
  if ((targetSlot === 'weapon' || targetSlot === 'off-hand') && existingSlot === 'two-hand') return true
  return false
}

/**
 * 物品数量弹窗 (ItemQuantityDialog)
 *
 * 使用、丢弃与系统回收共用的「数量选择 + 二次确认」模态框；
 * 使用模式发送 ability.learn 批量研读，回收模式额外展示配表单价与合计灵石收益。
 */
function ItemQuantityDialog({
  item,
  mode,
  unitPrice,
  onClose,
}: {
  item: InventoryItem
  mode: ItemQuantityDialogMode
  /** 系统回收单价（灵石/件），仅回收模式使用 */
  unitPrice: number
  onClose: () => void
}): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const isUse = mode === 'use'
  const isDiscard = mode === 'discard'
  const isTome = item.itemId.startsWith('item.tome.')
  const isUniversal = isUse && item.itemId === UNIVERSAL_FRAGMENT_ID
  const [abilityId, setAbilityId] = useState<string | null>(null)
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null)
  const abilities = useGameStore(state => isUniversal ? state.abilities : undefined)
  const learnedIds = useGameStore(state => isUniversal ? state.combat?.learnedAbilityIds : undefined)
  const experiences = useGameStore(state => isUniversal ? state.combat?.abilityExperiences : undefined)
  const learned = useMemo(() => abilities?.filter(a => learnedIds?.includes(a.abilityId)) ?? [], [abilities, learnedIds])
  const selected = learned.find(a => a.abilityId === abilityId)
  const isAwakeningStone = isUse && item.itemId === 'item.awakening-stone'
  const isStorageBag = item.itemId.startsWith('item.storage-bag')
  const isMonthlyCard = isUse && item.itemId === 'item.monthly-card'
  const isZhujiPill = isUse && item.itemId === 'item.zhuji-pill'
  const isSuilingPill = isUse && item.itemId === 'item.suiling-pill'
  const isGanwu = isUse && item.itemId === 'item.ganwu'
  const { catalog, status: catalogStatus } = useTraitCatalog(isAwakeningStone, true)
  const playerId = useGameStore(state => state.playerId)
  const stats = useGameStore(state => (isSuilingPill ? state.stats : null))
  const canUseSuilingPill = !isSuilingPill || (
    (stats?.realmLevel ?? 1) >= 18
    && (stats?.heavenGateEntered === true || stats?.heavenGateRolled !== undefined)
  )
  const currentRerollCount = stats?.heavenGateRerollCount ?? 0
  const pendingRequestId = usePendingAwakening(isAwakeningStone ? playerId : null)
  const [quantity, setQuantity] = useState(1)
  const [mainTagIds, setMainTagIds] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [staleRevision, setStaleRevision] = useState<string | null>(null)
  const max = Math.max(1, Math.min(Math.floor(item.amount), isAwakeningStone ? catalog?.maxBatchQuantity ?? 1 : isMonthlyCard ? 12 : isSuilingPill ? 1 : Infinity))
  const useQuantity = Math.min(max, quantity)
  const presets = isGanwu
    ? [...new Set([1, 100, 10000].filter(value => value >= 1 && value < max))].sort((a, b) => a - b)
    : [...new Set([1, 10, 100, max].filter(value => value >= 1 && value <= max))].sort((a, b) => a - b)
  const candidates = isAwakeningStone && catalog ? resolveAwakeningCandidates(catalog, mainTagIds) : null
  const stale = staleRevision !== null && catalog?.revision === staleRevision
  const canAwaken = catalogStatus === 'ready' && !stale && candidates !== null && candidates.length > 0

  const toggleTag = (tag: string) => {
    setMainTagIds(selected => {
      const available = selected.filter(id => catalog?.activeMainTagIds.includes(id))
      return available.includes(tag) ? available.filter(id => id !== tag) : [...available, tag]
    })
  }

  const confirm = () => {
    if (isAwakeningStone) {
      if (!playerId || pending || pendingRequestId || !catalog || !canAwaken) return
      const request: TraitAwakenRequestDto = { quantity: useQuantity, catalogRevision: catalog.revision, mainTagIds }
      const requestId = createRequestId()
      const sent = gameClient.sendCommand('trait.awaken', request, 0, (ok, code) => {
        setPending(false)
        if (!ok && (code === undefined || code === 'AWAKENING_SETTLEMENT_UNKNOWN' || code === 'MESSAGE_FAILED')) {
          markPendingAwakeningUncertain(playerId, requestId)
          return
        }
        finishPendingAwakening(playerId, requestId)
        if (ok) {
          onClose()
        } else if (code === 'AWAKENING_CATALOG_CHANGED') {
          setStaleRevision(request.catalogRevision)
          void refreshTraitCatalog()
        }
      }, requestId)
      if (sent) {
        rememberPendingAwakening(playerId, requestId)
        setPending(true)
      }
      return
    }
    if (isUse) {
      if (isSuilingPill) {
        if (!canUseSuilingPill) return
        gameClient.sendCommand('item.use', { itemId: item.itemId, quantity: 1 })
      } else if (isStorageBag || isMonthlyCard || isZhujiPill || isGanwu) {
        gameClient.sendCommand('item.use', { itemId: item.itemId, quantity: useQuantity })
      } else {
        if (isUniversal && !selected) return
        gameClient.sendCommand('ability.learn', {
          itemId: item.itemId, quantity: useQuantity,
          ...(selected ? { abilityId: selected.abilityId } : {}),
        })
      }
    } else {
      gameClient.sendCommand(isDiscard ? 'item.discard' : 'item.sell', {
        itemId: item.itemId,
        variant: item.variant ?? '',
        quantity: useQuantity,
      })
    }
    onClose()
  }

  return (
    <Modal dismissible={!pending} labelledBy={titleId} onClose={onClose} open size="small">
      <div className="confirm-dialog">
         <h2 id={titleId}>
           {isUse
            ? isStorageBag
              ? t('app.inventoryPanel.useStorageBagTitle', { name: item.name })
              : isMonthlyCard
                ? t('app.inventoryPanel.useMonthlyCardTitle', { name: item.name })
                : isZhujiPill
                  ? t('app.inventoryPanel.useZhujiPillTitle', { name: item.name })
                  : isGanwu
                    ? t('app.inventoryPanel.useGanwuTitle', { name: item.name })
                  : isSuilingPill
                    ? t('app.inventoryPanel.useSuilingPillTitle', { name: item.name })
                    : isAwakeningStone
                      ? t('app.inventoryPanel.useAwakenTitle', { name: item.name })
                      : t('app.inventoryPanel.useTitle', { name: item.name })
             : t(isDiscard ? 'app.inventoryPanel.discardTitle' : 'app.inventoryPanel.recycleTitle', { name: item.name })}
         </h2>
         <p aria-live={pendingRequestId ? 'polite' : undefined}>
           {pendingRequestId
             ? t(pending ? 'app.awakeningPool.checking' : 'app.awakeningPool.pending')
             : isUse
            ? isUniversal
              ? learned.length === 0
                ? t('app.inventoryPanel.noLearnedAbility')
                : t('app.inventoryPanel.universalExp', { amount: formatNumber(500 * useQuantity) })
            : isStorageBag
              ? t('app.inventoryPanel.useStorageBagDescription')
              : isMonthlyCard
                ? t('app.inventoryPanel.useMonthlyCardDescription', { days: useQuantity * 30 })
                : isZhujiPill
                  ? t('app.inventoryPanel.useZhujiPillDescription', { foundation: formatNumber(useQuantity * 5_000_000) })
                  : isGanwu
                    ? t('app.inventoryPanel.useGanwuDescription', { foundation: formatNumber(useQuantity) })
                  : isSuilingPill
                    ? (canUseSuilingPill
                      ? t('app.inventoryPanel.useSuilingPillDescription', { count: currentRerollCount })
                      : t('app.inventoryPanel.useSuilingPillUnavailable'))
                    : isAwakeningStone
                      ? t('app.inventoryPanel.useAwakenDescription')
                      : t(isTome ? 'app.inventoryPanel.useTomeDescription' : 'app.inventoryPanel.useFragmentDescription')
             : isDiscard
               ? t('app.inventoryPanel.discardDescription')
               : t('app.inventoryPanel.recycleDescription', { price: formatNumber(unitPrice) })}
         </p>
        {isUniversal && learned.length > 0 && (
          <>
            <button
              aria-expanded={Boolean(pickerAnchor)}
              className="inventory-ability-select"
              onClick={event => setPickerAnchor(pickerAnchor ? null : event.currentTarget)}
              type="button"
            >
              {selected && (
                <>
                  <ItemIcon itemId={selected.abilityId} size={24} />
                  <strong>{resolveLocalizedEntityName(t, 'ability', selected.abilityId, selected.name)}</strong>
                  <span>Lv. {learnedAbilityLevel(experiences, selected.abilityId)}</span>
                </>
              )}
              <span>{t(selected ? 'app.inventoryPanel.changeAbility' : 'app.inventoryPanel.chooseAbility')}</span>
            </button>
            <AbilityGridPicker
              abilities={learned}
              abilityExperiences={experiences}
              anchor={pickerAnchor}
              levelFor={id => learnedAbilityLevel(experiences, id)}
              onClose={() => setPickerAnchor(null)}
              onSelect={setAbilityId}
              open={Boolean(pickerAnchor)}
              title={t('app.inventoryPanel.chooseAbility')}
              value={abilityId}
            />
          </>
        )}
        {isAwakeningStone && !pendingRequestId && (
          <div className="awakening-pool">
            {catalog && (
              <div aria-label={t('app.awakeningPool.title')} className="option-toggle-group" role="group">
                <button aria-pressed={mainTagIds.length === 0} className={`option-toggle-btn${mainTagIds.length === 0 ? ' active' : ''}`}
                  disabled={pending} onClick={() => setMainTagIds([])} type="button">{t('app.awakeningPool.all')}</button>
                {catalog.activeMainTagIds.map(tag => {
                  const selected = mainTagIds.includes(tag)
                  return <button aria-pressed={selected} className={`option-toggle-btn${selected ? ' active' : ''}`}
                    disabled={pending} key={tag} onClick={() => toggleTag(tag)} type="button">{traitMainTagLabel(t, tag)}</button>
                })}
              </div>
            )}
            <div aria-live="polite" className="awakening-pool-summary">
              {catalogStatus === 'error' || (catalogStatus === 'ready' && stale) ? (
                <button className="option-toggle-btn" onClick={() => void refreshTraitCatalog()} type="button">{t('app.awakeningPool.retry')}</button>
              ) : catalogStatus !== 'ready' ? t('app.awakeningPool.loading')
                : candidates ? t('app.awakeningPool.count', { count: candidates.length }) : t('app.awakeningPool.reselect')}
            </div>
          </div>
        )}
        {!pendingRequestId && !isSuilingPill && (!isUniversal || learned.length > 0) && <QuantitySelector
          ariaLabel={t(isUse ? (isStorageBag ? 'app.inventoryPanel.useStorageBagQuantityAria' : isMonthlyCard ? 'app.inventoryPanel.useMonthlyCardQuantityAria' : isZhujiPill ? 'app.inventoryPanel.useZhujiPillQuantityAria' : isGanwu ? 'app.inventoryPanel.useGanwuQuantityAria' : isAwakeningStone ? 'app.inventoryPanel.useAwakenQuantityAria' : 'app.inventoryPanel.useQuantityAria') : 'app.inventoryPanel.quantityAria')}
          max={max}
          maxShortcut={isGanwu}
          onChange={value => setQuantity(Math.max(1, Math.min(max, value)))}
          presets={presets}
          value={useQuantity}
        />}
        {mode === 'recycle' && (
          <p className="inventory-dialog-total">
            {t('app.inventoryPanel.recycleTotal', { total: formatNumber(unitPrice * useQuantity) })}
          </p>
        )}
        <div className="confirm-dialog-actions">
          <button disabled={pending} onClick={onClose} type="button">{t('common.cancel')}</button>
          {playerId && pendingRequestId ? (
            <AwakeningSettlementButton className="confirm-primary" disabled={pending} onConfirmed={onClose}
              playerId={playerId} requestId={pendingRequestId} />
          ) : <button
            className={isDiscard || isSuilingPill ? 'danger confirm-primary' : 'confirm-primary'}
            disabled={(isUniversal && !selected) || (isAwakeningStone && (pending || !canAwaken)) || (isSuilingPill && !canUseSuilingPill)}
            onClick={confirm}
            type="button"
          >
            {t(isUse ? (isStorageBag ? 'app.inventoryPanel.confirmOpen' : isMonthlyCard ? 'app.inventoryPanel.confirmUseMonthlyCard' : isZhujiPill ? 'app.inventoryPanel.confirmUseZhujiPill' : isGanwu ? 'app.inventoryPanel.confirmUseGanwu' : isSuilingPill ? 'app.inventoryPanel.confirmUseSuilingPill' : isAwakeningStone ? 'app.inventoryPanel.confirmAwaken' : 'app.inventoryPanel.confirmUse') : isDiscard ? 'app.inventoryPanel.confirmDiscard' : 'app.inventoryPanel.confirmRecycle')}
          </button>}
        </div>
      </div>
    </Modal>
  )
}

/**
 * 储物袋物品交互单元 (InventoryItemCell)
 *
 * 背包格子的完整交互封装：
 * 1. 【悬停】保留 ItemTooltipTarget 修仙详情卡片（含 Buff/机制副气泡与数量副气泡）；
 * 2. 【左键】弹出悬浮操作菜单——按物品类型动态给出可用动作：
 *    - 使用：功法秘籍/残卷（ability.learn 参悟，弹数量弹窗支持批量研读）与装备（loadout.replace 穿戴，自动互斥同槽位）；
 *    - 交易：可交易物品/装备跳转坊市标的详情视图（买入/挂售同屏）；
 *    - 回收：配表 sellPrice > 0 的物品按系统价兑换灵石（item.sell）；
 *    - 丢弃：任意持有物品销毁（item.discard），已装备物品禁用；
 * 3. 【右键】可直接使用的物品立即触发使用：秘籍/残卷进批量研读弹窗，装备直接穿戴，其余仅屏蔽浏览器菜单；
 * 4. 【数量】使用（秘籍/残卷）、丢弃与回收经统一数量选择 + 二次确认弹窗执行。
 */
export const InventoryItemCell = memo(function InventoryItemCell({
  combatLoadoutLocked,
  definition,
  equipmentDef,
  item,
  located = false,
  onLocateDismiss,
  occupiedCount,
  unitPrice,
}: {
  combatLoadoutLocked: boolean
  definition?: ItemDefinition
  equipmentDef?: CombatEquipmentDefinition
  item: InventoryItem
  located?: boolean
  onLocateDismiss?: () => void
  occupiedCount: number
  unitPrice: number
}): React.JSX.Element {
  const t = useT()
  const fabao = isFabao(item.itemId)
  const equipLocked = combatLoadoutLocked && (fabao || (equipmentDef !== undefined && !equipmentDef.slot.startsWith('tool-')))
  const enhancementLevel = parseEnhancementVariant(item.variant)
  // 钱包持存含已装备/锁定件数：背包可支配数量需扣除同级已占用件；全数占用时不可直接使用/回收。
  const occupied = occupiedCount >= item.amount
  const localizedBaseName = resolveAssetName(t, item.itemId, definition?.name, equipmentDef?.name, item.name)
  const displayTitle = enhancementLevel > 0 ? `${localizedBaseName} +${enhancementLevel}` : localizedBaseName
  const bagItem = {
    ...item,
    name: localizedBaseName,
    amount: occupiedCount > 0 ? Math.max(0, item.amount - occupiedCount) : item.amount,
  }
  const [dialog, setDialog] = useState<ItemQuantityDialogMode | null>(null)
  const [mingshiOpen, setMingshiOpen] = useState(false)
  const [awakeningChoiceOpen, setAwakeningChoiceOpen] = useState(false)

  const isAwakeningStone = item.itemId === 'item.awakening-stone'
  const isChoiceAwakeningStone = item.itemId === 'item.awakening-stone-choice'
  const isStorageBag = item.itemId.startsWith('item.storage-bag')
  const isMonthlyCard = item.itemId === 'item.monthly-card'
  const isMingshi = item.itemId === 'item.mingshi'
  const isZhujiPill = item.itemId === 'item.zhuji-pill'
  const isSuilingPill = item.itemId === 'item.suiling-pill'
  const isGanwu = item.itemId === 'item.ganwu'
  const isManual = item.itemId === UNIVERSAL_FRAGMENT_ID || item.itemId.startsWith('item.tome.') || item.itemId.startsWith('item.fragment.')
  const usable = !occupied && (fabao || isManual || isAwakeningStone || isChoiceAwakeningStone || isStorageBag || isMonthlyCard || isMingshi || isZhujiPill || isSuilingPill || isGanwu || equipmentDef !== undefined)
  const level = useGameStore(featureLevel)
  const tradable = equipmentDef !== undefined || definition?.isTradable === true
  const discardable = definition?.isDiscardable !== false
  const recyclable = !occupied
    && unitPrice > 0
    && !item.itemId.startsWith('currency.')

  /** 使用：命石打开传送点刻印/传送弹窗；秘籍/残卷进批量研读弹窗（ability.learn 携带 quantity）；储物袋/月卡/筑基丹进批量使用弹窗、碎灵丹进单枚二次确认弹窗（item.use）；装备立即穿戴（loadout.replace 剔除冲突槽位后推入） */
  const use = () => {
    if (isMingshi) {
      setMingshiOpen(true)
      return
    }
    if (isChoiceAwakeningStone) {
      setAwakeningChoiceOpen(true)
      return
    }
    if (isManual || isAwakeningStone || isStorageBag || isMonthlyCard || isZhujiPill || isSuilingPill || isGanwu) {
      setDialog('use')
      return
    }
    const { combat, equipment, stats, setNotice } = useGameStore.getState()
    if (equipLocked) {
      setNotice(t('app.partyLoadout.locked'))
      return
    }
    if (!combat) return
    const realmLevel = stats?.realmLevel ?? 1
    if (fabao) {
      if (realmLevel < 43) return setNotice(t('app.inventoryPanel.equipmentRealmTooLow', { level: 43 }))
      gameClient.sendCommand('fabao.configure', {
        ...fabaoConfig(useGameStore.getState().fabao), fabaoItemId: item.itemId, fabaoEnhancementLevel: enhancementLevel,
      })
      return
    }
    if (!equipmentDef) return
    const reqLevel = equipmentDef.level ?? 1
    const isAlreadyEquipped = (combat.equipment ?? []).some(entry => entry.itemId === item.itemId)
    if (!isAlreadyEquipped && !meetsEquipmentRequirement(equipmentDef, realmLevel, combat.techniqueExperiences)) {
      setNotice(t(
        resolveEquipmentTechnique(equipmentDef) ? 'app.inventoryPanel.equipmentToolTooLow' : 'app.inventoryPanel.equipmentRealmTooLow',
        { level: reqLevel },
      ))
      return
    }
    const nextEquipment = (combat.equipment ?? []).filter(entry => {
      const equippedDef = findEquipmentInCatalog(equipment, entry.itemId)
      return !equippedDef || !equipmentSlotConflicts(equipmentPosition(equippedDef), equipmentPosition(equipmentDef))
    })
    nextEquipment.push({ itemId: item.itemId, enhancementLevel })
    // 经统一入口发送：功法槽位会顺带完成类别互斥与等级归一化。
    sendLoadoutReplace({ equipment: nextEquipment })
  }

  /** 交易：跳转坊市浏览页并选中该标的，进入含买入/挂售按钮的详情视图 */
  const trade = () => {
    useUiStore.getState().setActiveTab('market')
    const market = useMarketStore.getState()
    market.setActiveTab('browse')
    market.setSelectedItemId(item.itemId, enhancementLevel > 0 ? enhancementLevel : null)
  }

  const openCodex = () => {
    useUiStore.getState().openItemCodex(item.itemId, { enhancementLevel })
  }

  const share = () => {
    const markup = buildItemChatMarkup(item.itemId, enhancementLevel)
    shareToChat(markup)
  }
  const handleContextMenu = (event: React.MouseEvent) => {
    event.preventDefault()
    if (located) onLocateDismiss?.()
    if (usable) use()
  }

  const menuContent = (
    <FloatingMenuGroup title={displayTitle}>
      {usable && (
        <FloatingMenuItem
          disabled={equipLocked}
          hint={equipLocked ? t('app.partyLoadout.locked') : undefined}
          label={fabao || equipmentDef ? t('app.inventoryPanel.useEquip') : isMingshi ? t('app.inventoryPanel.useMingshi') : isStorageBag ? t('app.inventoryPanel.useOpen') : isMonthlyCard ? t('app.inventoryPanel.useMonthlyCard') : isZhujiPill ? t('app.inventoryPanel.useZhujiPill') : isGanwu ? t('app.inventoryPanel.useGanwu') : isSuilingPill ? t('app.inventoryPanel.useSuilingPill') : isChoiceAwakeningStone ? t('app.awakeningChoice.use') : item.itemId === 'item.awakening-stone' ? t('app.inventoryPanel.useAwaken') : t('app.inventoryPanel.useLearn')}
          onClick={use}
          tone="jade"
        />
      )}
      {level >= unlock.market && tradable && (
        <FloatingMenuItem label={t('app.inventoryPanel.trade')} onClick={trade} />
      )}
      {level >= unlock.social && <FloatingMenuItem label={t('common.itemMenu.codex')} onClick={openCodex} tone="gold" />}
      {recyclable && (
        <FloatingMenuItem
          hint={t('app.inventoryPanel.recycleHint', { price: formatNumber(unitPrice) })}
          label={t('app.inventoryPanel.recycle')}
          onClick={() => setDialog('recycle')}
        />
      )}
      <FloatingMenuItem
        label={t('combat.chat.shareItem')}
        onClick={share}
        tone="qi"
      />
      {discardable && (
        <>
          <FloatingMenuDivider />
          <FloatingMenuItem
            disabled={occupied}
            hint={occupied ? t('app.inventoryPanel.equippedHint') : undefined}
            label={t('app.inventoryPanel.discard')}
            onClick={() => setDialog('discard')}
            tone="danger"
          />
        </>
      )}
    </FloatingMenuGroup>
  )

  return (
    <>
      <FloatingPopover
        className="inventory-item-menu-card"
        content={menuContent}
        displayContents
        gap={6}
        onContextMenu={handleContextMenu}
        onOpenChange={open => {
          if (open && located) onLocateDismiss?.()
        }}
        placement="right-start"
        size="auto"
        trigger="click"
      >
        <ItemCard
          definition={definition}
          equipmentDefinition={equipmentDef}
          item={bagItem}
          locateKey={`${item.itemId}#${enhancementLevel}`}
          located={located}
        />
      </FloatingPopover>
      {dialog !== null && (
        <ItemQuantityDialog
          item={enhancementLevel > 0 ? { ...bagItem, name: displayTitle } : bagItem}
          mode={dialog}
          onClose={() => setDialog(null)}
          unitPrice={unitPrice}
        />
      )}
      {mingshiOpen && (
        <MingshiModal
          item={bagItem}
          onClose={() => setMingshiOpen(false)}
        />
      )}
      {awakeningChoiceOpen && (
        <AwakeningChoiceDialog item={bagItem} onClose={() => setAwakeningChoiceOpen(false)} />
      )}
    </>
  )
})
