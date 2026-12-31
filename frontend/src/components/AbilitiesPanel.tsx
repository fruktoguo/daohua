import { featureLevel, unlock } from '../game/featureGuide'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { resolveAbilityDefaultTriggers } from '../game/combatAbilityRules'
import { resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { assignAbilityToSlot, findItemInCatalog, learnedAbilityLevel, resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import { sendLoadoutReplace } from '../game/loadoutCommands'
import { describeAbility, formatAbilityCategory, formatAbilityCornerCost, formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolveItemIconUrl } from '../game/itemIcons'
import { useT } from '../i18n'
import { resolveAbilityAsideCards } from './EffectTooltip'
import type { CombatTrigger, InventoryItem } from '../game/types'
import { AbilityGridPicker } from './AbilityGridPicker'
import { CombatTriggerEditor } from './CombatTriggerEditor'
import { ConditionedTile } from './ConditionedTile'
import { ItemTile, ItemTooltipTarget } from './ItemDisplay'

type TriggerEditTarget = { kind: 'ability' | 'item'; id: string }

/**
 * 功法神通管理面板 (AbilitiesPanel)
 *
 * 核心特性：
 * 1. 【横排动态装配槽】：横排排布功法槽位，首格固定为「内功」（心法/本命功法），后续格为「术法」（神通技法），支持后续任意动态扩增；
 *    槽位与功法类别互斥——内功位只收 discipline=internal 的心法，术法位收术法（及「符法·天命」激活时的符箓），与服务端 loadout.replace 校验一致；
 * 2. 【已学功法分组总览】：已习得功法按内功心法 / 神通术法两组分列，支持查看详细词条、五行属性、灵力消耗与装配状态。
 */
const EMPTY_INVENTORY: readonly InventoryItem[] = []

function buildAbilityLevelsKey(abilityExperiences: Record<string, number> | undefined): string {
  if (!abilityExperiences) return ''
  const keys = Object.keys(abilityExperiences)
  if (keys.length === 0) return ''
  keys.sort()
  let out = ''
  for (let i = 0; i < keys.length; i++) {
    const id = keys[i]
    out += (i > 0 ? '|' : '') + id + ':' + learnedAbilityLevel(abilityExperiences, id)
  }
  return out
}

function parseAbilityLevelsKey(levelsKey: string): Map<string, number> {
  const map = new Map<string, number>()
  if (!levelsKey) return map
  for (const part of levelsKey.split('|')) {
    if (!part) continue
    const sep = part.lastIndexOf(':')
    if (sep > 0) map.set(part.slice(0, sep), Number(part.slice(sep + 1)) || 1)
  }
  return map
}

export const AbilitiesPanel = memo(function AbilitiesPanel({ locked, yuanshen = false }: { locked: boolean; yuanshen?: boolean }): React.JSX.Element {
  const t = useT()
  const hasCombat = useGameStore(state => Boolean(state.combat))
  const abilitySlots = useGameStore(state => (yuanshen ? state.world.yuanshen?.combat : state.combat)?.abilitySlots)
  const rawLearnedAbilityIds = useGameStore(state => state.combat?.learnedAbilityIds)
  const abilityLevelsKey = useGameStore(state => buildAbilityLevelsKey(state.combat?.abilityExperiences))
  const abilityTriggers = useGameStore(state => (yuanshen ? state.world.yuanshen?.combat : state.combat)?.abilityTriggers)
  const consumableTriggers = useGameStore(state => state.combat?.consumableTriggers)
  const abilities = useGameStore(state => state.abilities)
  const items = useGameStore(state => state.items)
  const traitIds = useGameStore(state => state.stats?.traitIds)

  const [activePicker, setActivePicker] = useState<{ index: number; anchor: HTMLElement } | null>(null)
  const [hoveredAbilityId, setHoveredAbilityId] = useState<string | null>(null)
  const hasFufaTianming = !yuanshen && Boolean(traitIds?.includes('trait.fufatianming'))
  const pickerOpen = !locked && activePicker !== null
  const needPickerTalismanState = pickerOpen && hasFufaTianming
  const combatAutoUseSlots = useGameStore(state =>
    needPickerTalismanState ? state.queue.autoUseSlots.combat : undefined,
  )
  const inventory = useGameStore(state => (needPickerTalismanState ? state.inventory : EMPTY_INVENTORY))
  const equippedTalismanIds = useMemo(() => {
    if (!abilitySlots) return []
    const ids: string[] = []
    for (let i = 1; i < abilitySlots.length; i++) {
      const id = abilitySlots[i]?.abilityId
      if (id && id.startsWith('item.') && !ids.includes(id)) ids.push(id)
    }
    return ids
  }, [abilitySlots])
  const equippedTalismanStockKey = useGameStore(state => {
    if (equippedTalismanIds.length === 0) return ''
    return equippedTalismanIds
      .map(id => {
        let sum = 0
        for (const entry of state.inventory) {
          if (entry.itemId === id && !entry.variant) sum += entry.amount
        }
        return `${id}:${sum}`
      })
      .join('|')
  })
  const equippedTalismanStocks = useMemo(() => {
    const map = new Map<string, number>()
    if (!equippedTalismanStockKey) return map
    for (const part of equippedTalismanStockKey.split('|')) {
      const sep = part.lastIndexOf(':')
      if (sep > 0) map.set(part.slice(0, sep), Number(part.slice(sep + 1)) || 0)
    }
    return map
  }, [equippedTalismanStockKey])
  // 触发条件按功法 ID 或符箓物品 ID 编辑（跟随实体而非槽位）。
  const showConditions = useGameStore(featureLevel) >= unlock.loadout
  const [editingTrigger, setEditingTrigger] = useState<TriggerEditTarget | null>(null)
  useEffect(() => {
    if (!locked) return
    setActivePicker(null)
    setEditingTrigger(null)
    setHoveredAbilityId(null)
  }, [locked])

  const learnedAbilityIds = useMemo(() => new Set(rawLearnedAbilityIds ?? []), [rawLearnedAbilityIds])
  // 获得已学功法定义列表，并按 discipline 分为内功心法与神通术法两组（缺省按术法归组）
  const learnedAbilities = useMemo(() => {
    return abilities.filter(ability => learnedAbilityIds.has(ability.abilityId))
  }, [abilities, learnedAbilityIds])
  const learnedInternal = useMemo(
    () => learnedAbilities.filter(ability => ability.discipline === 'internal'),
    [learnedAbilities],
  )
  const learnedSpells = useMemo(
    () => learnedAbilities.filter(ability => ability.discipline !== 'internal'),
    [learnedAbilities],
  )

  const pickerAbilityExperiences = useGameStore(state => (pickerOpen ? state.combat?.abilityExperiences : undefined))
  const hoveredAbilityExp = useGameStore(state =>
    hoveredAbilityId ? (state.combat?.abilityExperiences?.[hoveredAbilityId] ?? 0) : 0,
  )
  const abilityLevelsMap = useMemo(() => parseAbilityLevelsKey(abilityLevelsKey), [abilityLevelsKey])
  const itemAmountFor = useCallback((itemId: string): number => {
    return inventory.reduce((sum, entry) => entry.itemId === itemId && !entry.variant ? sum + entry.amount : sum, 0)
  }, [inventory])
  const abilityLevelFor = useCallback(
    (abilityId: string) => abilityLevelsMap.get(abilityId) ?? 1,
    [abilityLevelsMap],
  )
  const pickerTalismanItems = useMemo(() => {
    if (!pickerOpen || !hasFufaTianming) return undefined
    const autoUsedIds = new Set((combatAutoUseSlots ?? []).map(s => s.itemId).filter((id): id is string => Boolean(id)))
    return items.filter(item =>
      item.category === 'consumable'
      && item.subCategory === 'talisman'
      && item.usableBars.includes('combat')
      && !autoUsedIds.has(item.itemId)
      && itemAmountFor(item.itemId) > 0,
    )
  }, [combatAutoUseSlots, hasFufaTianming, itemAmountFor, items, pickerOpen])

  if (!hasCombat || !abilitySlots) return <div className="abilities-panel-empty">{t('common.emptyData')}</div>

  // 装配变更统一经 sendLoadoutReplace 发送：内部完成槽位类别互斥与等级归一化。
  const update = (patch: Parameters<typeof sendLoadoutReplace>[0]) => sendLoadoutReplace(patch, yuanshen)

  // 重复装配按「移动」处理：assignAbilityToSlot 会把功法或符箓从原槽位移到新槽位。
  const withAbility = (index: number, abilityId: string | null) => assignAbilityToSlot(abilitySlots, index, abilityId)

  const saveTriggers = (triggers: CombatTrigger[] | null) => {
    if (editingTrigger === null) return
    if (editingTrigger.kind === 'item') {
      update({
        consumableTriggers: {
          ...(consumableTriggers ?? {}),
          [editingTrigger.id]: triggers ?? [],
        },
      })
    } else {
      update({
        abilityTriggers: {
          ...(abilityTriggers ?? {}),
          [editingTrigger.id]: triggers ?? [],
        },
      })
    }
  }

  const resetTriggersDefault = () => {
    if (editingTrigger === null) return
    if (editingTrigger.kind === 'item') {
      const next = { ...(consumableTriggers ?? {}) }
      delete next[editingTrigger.id]
      update({ consumableTriggers: next })
    } else {
      const next = { ...(abilityTriggers ?? {}) }
      delete next[editingTrigger.id]
      update({ abilityTriggers: next })
    }
  }

  // 检查某个功法当前装备在哪个槽位
  const getEquippedSlotIndex = (abilityId: string): number | null => {
    const idx = abilitySlots.findIndex(slot => slot.abilityId === abilityId)
    return idx >= 0 ? idx : null
  }

  const activePickerSlotIndex = activePicker?.index ?? null
  const currentPickerValue = activePickerSlotIndex !== null
    ? abilitySlots[activePickerSlotIndex]?.abilityId ?? null
    : null
  const currentPickerAbility = currentPickerValue !== null && !currentPickerValue.startsWith('item.')
    ? abilities.find(entry => entry.abilityId === currentPickerValue) ?? null
    : null
  const currentPickerItem = currentPickerValue !== null && currentPickerValue.startsWith('item.')
    ? findItemInCatalog(items, currentPickerValue) ?? null
    : null
  const isPickingInternal = activePickerSlotIndex === 0
  const pickerTitle = activePickerSlotIndex !== null
    ? isPickingInternal
      ? t('app.abilitiesPanel.chooseInternalTitle')
      : t('app.abilitiesPanel.chooseSpellTitle', { slot: activePickerSlotIndex })
    : ''

  const slotCount = abilitySlots.length

  const internalSlot = abilitySlots[0]
  const spellSlots = abilitySlots.slice(1)

  const renderSlot = (slot: typeof abilitySlots[0], index: number) => {
    const isInternal = index === 0
    const isTalismanSlot = !isInternal && Boolean(slot.abilityId?.startsWith('item.'))
    const talismanItem = isTalismanSlot && slot.abilityId ? findItemInCatalog(items, slot.abilityId) : undefined
    const ability = !isTalismanSlot ? abilities.find(entry => entry.abilityId === slot.abilityId) : undefined
    const abilityIconUrl = resolveItemIconUrl(ability?.abilityId)

    const slotTypeTag = isInternal
      ? t('app.abilitiesPanel.slotInternal')
      : t('app.abilitiesPanel.slotSpell', { n: index })

    if (isTalismanSlot && slot.abilityId) {
      const talismanId = slot.abilityId
      const metadata = resolveCatalogItemMetadata(talismanId, { itemDefinition: talismanItem, glyph: '符', tone: 'gold', t })
      const talismanName = resolveAssetName(t, talismanId, talismanItem?.name, metadata.label)
      const amount = equippedTalismanStocks.get(talismanId) ?? 0
      const itemTriggers = consumableTriggers?.[talismanId] ?? talismanItem?.triggers ?? []
      const triggerCount = itemTriggers.length
      const categoryLabel = resolveItemCategoryLabel(resolveItemSubCategory(talismanId, talismanItem), t)
      return (
        <div
          className={`conditioned-tile abilities-slot-card${activePicker?.index === index ? ' is-picking' : ''}`}
          key={index}
        >
          <ItemTooltipTarget
            amount={amount}
            className="combat-ability-slot-shell"
            definition={talismanItem}
            disableActionMenu
            fitAnchorSide={!locked}
            itemId={talismanId}
            metadata={metadata}
            tabIndex={locked ? 0 : -1}
          >
            <button
              aria-label={t('app.combatPanel.currentAbilityAria', { name: talismanName })}
              className="combat-ability-slot is-spell-slot"
              disabled={locked}
              onClick={event => {
                const anchor = event.currentTarget
                setActivePicker(prev => prev?.index === index ? null : { index, anchor })
              }}
              type="button"
            >
              <span className="abilities-slot-tag-badge">{slotTypeTag}</span>
              <ItemTile
                amount={amount}
                category={categoryLabel}
                className="combat-ability-cell"
                itemId={talismanId}
                level={metadata.level}
                name={talismanName}
                rarity={metadata.rarity}
              />
            </button>
          </ItemTooltipTarget>
          {showConditions && !locked && (
            <button
              aria-label={t('app.combatPanel.editTriggersAria', { name: talismanName, count: triggerCount })}
              className={`item-slot-inline-action item-slot-inline-action--condition${triggerCount > 0 ? ' has-triggers' : ''}`}
              onClick={e => {
                e.stopPropagation()
                setEditingTrigger({ kind: 'item', id: talismanId })
              }}
              title={t('app.combatPanel.editTriggersTitle')}
              type="button"
            >
              {t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? formatNumber(triggerCount) : '' })}
            </button>
          )}
        </div>
      )
    }

    const ribbonLabel = isInternal
      ? t('app.combatPanel.internalRibbon')
      : t('app.combatPanel.spellRibbon')

    const emptyBtnLabel = isInternal
      ? t('app.abilitiesPanel.slotInternal')
      : t('app.abilitiesPanel.slotSpell', { n: index })

    const slotAriaLabel = ability
      ? t('app.combatPanel.currentAbilityAria', { name: ability.name })
      : isInternal
        ? t('app.combatPanel.chooseInternalSlotAria')
        : t('app.combatPanel.chooseSpellSlotAria', { slot: index })

    const slotButton = (
      <button
        aria-label={slotAriaLabel}
        className={`combat-ability-slot${isInternal ? ' is-internal-slot' : ' is-spell-slot'}${ability ? '' : ' combat-ability-slot--empty'}`}
        disabled={locked}
        onClick={event => {
          const anchor = event.currentTarget
          setActivePicker(prev => prev?.index === index ? null : { index, anchor })
        }}
        type="button"
      >
        <span className={`abilities-slot-tag-badge${isInternal ? ' is-internal' : ''}`}>
          {slotTypeTag}
        </span>

        {ability ? (
          <span className="item-tile combat-ability-cell" data-rarity={isInternal ? 'emperor' : 'mystic'}>
            <span className="item-type-ribbon" aria-hidden="true">
              <span>{ribbonLabel}</span>
            </span>
            {abilityIconUrl
              ? <img alt={resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)} className="item-tile-icon" decoding="async" draggable={false} src={abilityIconUrl} />
              : <strong className="item-tile-name">{resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)}</strong>}
            {(() => {
              const cornerCost = formatAbilityCornerCost(ability, t)
              return cornerCost !== null ? <span className="item-corner item-corner--bottom-right">{cornerCost}</span> : null
            })()}
            <span aria-hidden="true" className="item-tile-glow" />
          </span>
        ) : (
          <span className="abilities-slot-empty-label">{emptyBtnLabel}</span>
        )}
      </button>
    )

    // Lv 徽标与条件按钮都在悬浮卡触发域之外（ConditionedTile 统一收拢）：
    // 鼠标落在徽标/按钮上时不再弹出悬浮卡，点开条件编辑器也不会出现 tooltip 叠 modal。
    // 条件跟随功法：按 abilityId 读写 combat.abilityTriggers，卸下再装配条件保留。
    const triggerCount = ability ? (abilityTriggers?.[ability.abilityId]?.length ?? 0) : 0
    const slotLevel = ability ? abilityLevelFor(ability.abilityId) : 1
    const slotAsideCards = ability
      ? () => {
          const exp = hoveredAbilityId === ability.abilityId
            ? hoveredAbilityExp
            : (useGameStore.getState().combat?.abilityExperiences?.[ability.abilityId] ?? 0)
          return resolveAbilityAsideCards(ability, exp, 'qi', slotLevel)
        }
      : undefined
    return (
      <ConditionedTile
        conditionId={ability?.abilityId}
        as="div"
        asideCards={slotAsideCards}
        className={`abilities-slot-card${isInternal ? ' is-internal' : ''}${activePicker?.index === index ? ' is-picking' : ''}`}
        condition={showConditions && !locked && ability ? {
          ariaLabel: t('app.combatPanel.editTriggersAria', { name: ability.name, count: triggerCount }),
          hasTriggers: triggerCount > 0,
          label: t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? triggerCount : '' }),
          onClick: () => setEditingTrigger({ kind: 'ability', id: ability.abilityId }),
          title: t('app.combatPanel.editTriggersTitle'),
        } : null}
        content={ability ? describeAbility(ability, slotLevel) : null}
        extras={ability && (
          <div className="combat-ability-slot-actions">
            {/* 装配等级恒等于已参悟等级（调低无收益），展示为静态徽标而非输入框 */}
            <span className="combat-ability-level-control">
              <span aria-hidden="true">Lv.</span>
              <span className="combat-ability-level-value">{slotLevel}</span>
            </span>
          </div>
        )}
        key={index}
        onTooltipOpenChange={ability
          ? (open => setHoveredAbilityId(prev => (open ? ability.abilityId : (prev === ability.abilityId ? null : prev))))
          : undefined}
        triggerClassName="combat-ability-slot-shell"
        triggerTabIndex={locked && ability ? 0 : -1}
      >
        {slotButton}
      </ConditionedTile>
    )
  }

  return (
    <div className="abilities-view-panel">
      {/* 上部：斗法装配槽（第一排内功，第二排术法多行换行） */}
      <section className="abilities-section abilities-loadout-section">
        <div className="abilities-section-header">
          <span className="abilities-section-title">{t('app.abilitiesPanel.equippedSlotsTitle')}</span>
          <span className="abilities-section-count">
            {t('app.abilitiesPanel.equippedCount', { count: slotCount })}
          </span>
        </div>

        {/* 第一排：内功心法 */}
        <div className="abilities-group-row abilities-group-row--internal">
          <div className="abilities-group-header">
            <span className="abilities-group-label">{t('app.abilitiesPanel.slotInternal')}</span>
          </div>
          <div className="abilities-group-slots">
            {internalSlot && renderSlot(internalSlot, 0)}
          </div>
        </div>

        {/* 第二排：神通术法（多槽位自动折行） */}
        <div className="abilities-group-row abilities-group-row--spells">
          <div className="abilities-group-header">
            <span className="abilities-group-label">{t('app.combatPanel.spellRibbon')}</span>
          </div>
          <div className="abilities-group-slots abilities-group-slots--wrap">
            {spellSlots.map((slot, i) => renderSlot(slot, i + 1))}
          </div>
        </div>
      </section>

      {/* 下部：已学功法秘籍目录（去除冗余提示文本） */}
      <section className="abilities-section abilities-catalog-section">
        <div className="abilities-section-header">
          <span className="abilities-section-title">{t('app.abilitiesPanel.learnedAbilitiesTitle')}</span>
          <span className="abilities-section-badge">
            {t('app.abilitiesPanel.learnedCount', { count: learnedAbilities.length })}
          </span>
        </div>

        {learnedAbilities.length === 0 ? (
          <div className="abilities-empty-state">
            <p>{t('app.abilitiesPanel.noLearnedAbilities')}</p>
          </div>
        ) : (
          ([
            { key: 'internal', title: t('app.abilitiesPanel.learnedInternalTitle'), list: learnedInternal },
            { key: 'spell', title: t('app.abilitiesPanel.learnedSpellTitle'), list: learnedSpells },
          ] as const).map(group => (
            <div className="abilities-learned-group" key={group.key}>
              <div className="abilities-group-header">
                <span className="abilities-group-label">{group.title}</span>
                <span className="abilities-section-count">{group.list.length}</span>
              </div>
              {/* 已习得功法采用与背包/选择器一致的方块瓦片：左上元素丝带、右上参悟等级、右下装配槽位 */}
              <div className="abilities-learned-grid">
                {group.list.map(ability => {
                  const equippedIndex = getEquippedSlotIndex(ability.abilityId)
                  const learnedLevel = abilityLevelFor(ability.abilityId)
                  const iconUrl = resolveItemIconUrl(ability.abilityId)
                  const ribbonLabel = ability.element && ability.element !== 'none'
                    ? t(`combat.encounter.element.${ability.element}`)
                    : formatAbilityCategory(ability.category)
                  const cellAsideCards = () => {
                    const exp = hoveredAbilityId === ability.abilityId
                      ? hoveredAbilityExp
                      : (useGameStore.getState().combat?.abilityExperiences?.[ability.abilityId] ?? 0)
                    return resolveAbilityAsideCards(ability, exp, 'qi', learnedLevel)
                  }
                  const triggerCount = abilityTriggers?.[ability.abilityId]?.length ?? 0
                  const localizedAbilityName = resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)
                  return (
                    <ConditionedTile
                      conditionId={ability.abilityId}
                      asideCards={cellAsideCards}
                      condition={showConditions && !locked ? {
                        ariaLabel: t('app.combatPanel.editTriggersAria', { name: localizedAbilityName, count: triggerCount }),
                        hasTriggers: triggerCount > 0,
                        label: t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? triggerCount : '' }),
                        onClick: () => setEditingTrigger({ kind: 'ability', id: ability.abilityId }),
                        title: t('app.combatPanel.editTriggersTitle'),
                      } : null}
                      content={describeAbility(ability, learnedLevel)}
                      key={ability.abilityId}
                      onTooltipOpenChange={open =>
                        setHoveredAbilityId(prev => (open ? ability.abilityId : (prev === ability.abilityId ? null : prev)))
                      }
                      triggerClassName="item-grid-picker-tooltip"
                    >
                      <button
                        className={`item-tile combat-ability-cell${equippedIndex !== null ? ' is-equipped' : ''}`}
                        data-rarity={group.key === 'internal' ? 'emperor' : 'mystic'}
                        disabled={locked || !showConditions}
                        onClick={() => setEditingTrigger({ kind: 'ability', id: ability.abilityId })}
                        title={locked || !showConditions ? undefined : t('app.combatPanel.editTriggersTitle')}
                        type="button"
                      >
                        <span aria-hidden="true" className="item-type-ribbon">
                          <span>{ribbonLabel}</span>
                        </span>
                        <span className="item-corner item-corner--top-right">
                          Lv. {learnedLevel}
                        </span>
                        {iconUrl
                          ? <img alt={localizedAbilityName} className="item-tile-icon" decoding="async" draggable={false} src={iconUrl} />
                          : <strong className="item-tile-name">{localizedAbilityName}</strong>}
                        {equippedIndex !== null && (
                          <span className="item-corner item-corner--bottom-right abilities-equipped-corner">
                            {equippedIndex === 0
                              ? t('app.combatPanel.internalRibbon')
                              : `${t('app.combatPanel.spellRibbon')}${equippedIndex}`}
                          </span>
                        )}
                        <span aria-hidden="true" className="item-tile-glow" />
                      </button>
                    </ConditionedTile>
                  )
                })}
              </div>
            </div>
          ))
        )}
      </section>

      {/* 功法待选列表（贴靠目标槽位浮出，顶部旁边展示大号触发条件按钮） */}
      <AbilityGridPicker
        readLoadout={() => ({ slots: abilitySlots.map(s => s.abilityId), traits: traitIds, conditions: abilityTriggers })}
        abilities={learnedAbilities}
        abilityExperiences={pickerOpen ? pickerAbilityExperiences : undefined}
        allowEmpty
        anchor={activePicker?.anchor ?? null}
        itemAmountFor={itemAmountFor}
        levelFor={abilityLevelFor}
        onClose={() => setActivePicker(null)}
        onEditCondition={
          !showConditions ? undefined : currentPickerAbility
            ? () => setEditingTrigger({ kind: 'ability', id: currentPickerAbility.abilityId })
            : currentPickerItem
              ? () => setEditingTrigger({ kind: 'item', id: currentPickerItem.itemId })
              : undefined
        }
        onSelect={value => {
          if (activePicker !== null) {
            update({ abilitySlots: withAbility(activePicker.index, value) })
          }
          setActivePicker(null)
        }}
        open={!locked && activePicker !== null}
        slotIndex={activePicker?.index}
        talismanItems={pickerTalismanItems}
        title={pickerTitle}
        triggerCount={
          currentPickerAbility
            ? (abilityTriggers?.[currentPickerAbility.abilityId]?.length ?? 0)
            : currentPickerItem
              ? ((consumableTriggers?.[currentPickerItem.itemId] ?? currentPickerItem.triggers ?? []).length)
              : 0
        }
        value={currentPickerValue}
      />
      {/* 触发条件编辑器（功法或符箓维度） */}
      {!locked && editingTrigger !== null && (
        <CombatTriggerEditor
          entityId={editingTrigger.id} traits={traitIds}
          allowBasicAttackHold={editingTrigger.kind === 'ability'
            && abilities.find(entry => entry.abilityId === editingTrigger.id)?.discipline !== 'internal'}
          defaultTriggers={editingTrigger.kind === 'item'
            ? (findItemInCatalog(items, editingTrigger.id)?.triggers ?? [])
            : resolveAbilityDefaultTriggers(abilities.find(entry => entry.abilityId === editingTrigger.id), traitIds)}
          initialTriggers={editingTrigger.kind === 'item'
            ? (consumableTriggers?.[editingTrigger.id] ?? findItemInCatalog(items, editingTrigger.id)?.triggers ?? [])
            : (abilityTriggers?.[editingTrigger.id]
              ?? resolveAbilityDefaultTriggers(abilities.find(entry => entry.abilityId === editingTrigger.id), traitIds))}
          onClose={() => setEditingTrigger(null)}
          onSave={saveTriggers}
          onUseDefaults={resetTriggersDefault}
          open
          title={t('app.abilitiesPanel.triggerEditorTitle', {
            name: editingTrigger.kind === 'item'
              ? resolveAssetName(t, editingTrigger.id, findItemInCatalog(items, editingTrigger.id)?.name)
              : resolveLocalizedEntityName(t, 'ability', editingTrigger.id, abilities.find(entry => entry.abilityId === editingTrigger.id)?.name),
          })}
        />
      )}
    </div>
  )
})
