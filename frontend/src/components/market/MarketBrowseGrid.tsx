import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { formatNumber } from '../../game/format'
import { resolveAssetName } from '../../game/entityNames'
import { resolvePrimaryCategoryKey } from '../../game/marketSort'
import { resolveItemCategoryLabel, resolveItemSubCategory } from '../../game/ids'
import { useT } from '../../i18n'
import { useGameStore } from '../../game/gameStore'
import {
  useMarketStore,
  type ConsumableKindFilter,
  type EquipmentKindFilter,
  type EquipmentSlotFilter,
  type ManualCategoryFilter,
  type ManualDisciplineFilter,
  type ManualFormFilter,
  type MarketAmountDisplayMode,
  type MarketPrimaryCategory,
  type MaterialRarityFilter,
} from '../../game/marketStore'
import { FloatingMenuItem } from '../FloatingPopover'
import { ItemActionMenuPopover } from '../ItemActionMenu'
import { ItemTile, ItemTooltipTarget } from '../ItemDisplay'
import { OptionToggle, type OptionToggleOption } from '../OptionToggle'
import {
  ignoresEquipmentKind,
  isMaterial,
  matchesConsumable,
  matchesEquipment,
  matchesGrade,
  matchesManual,
  matchesMaterialRarity,
} from './marketFilters'
import { resolveMarketInstrumentMetadata, type MarketInstrument } from './MarketOrderForm'


/** 一级主 Tab 分类类型 */
type PrimaryCategory = MarketPrimaryCategory

interface TabConfig<T extends string> {
  id: T
  labelKey: string
  fallback: string
}

const PRIMARY_TABS: ReadonlyArray<TabConfig<PrimaryCategory>> = [
  { id: 'all', labelKey: 'market.browse.cat.all', fallback: '全部' },
  { id: 'material', labelKey: 'market.browse.cat.material', fallback: '材料' },
  { id: 'equipment', labelKey: 'market.browse.cat.equipment', fallback: '装备' },
  { id: 'consumable', labelKey: 'market.browse.cat.consumable', fallback: '消耗品' },
  { id: 'manual', labelKey: 'market.browse.cat.manual', fallback: '功法' },
]

type MaterialSubCategory = 'all' | 'spiritMaterial' | 'mineral' | 'exoticMaterial' | 'refinedMaterial'

const MATERIAL_SUB_TABS: ReadonlyArray<TabConfig<MaterialSubCategory>> = [
  { id: 'all', labelKey: 'market.browse.sub.allMaterial', fallback: '全部材料' },
  { id: 'spiritMaterial', labelKey: 'market.browse.sub.spiritMaterial', fallback: '灵材' },
  { id: 'mineral', labelKey: 'market.browse.sub.mineral', fallback: '矿石' },
  { id: 'exoticMaterial', labelKey: 'market.browse.sub.exoticMaterial', fallback: '异材' },
  { id: 'refinedMaterial', labelKey: 'market.browse.sub.refinedMaterial', fallback: '精材' },
]

/** 品阶下拉档位：与品质档 `ITEM_GRADE_ORDER`（1~8 阶）同域 */
const GRADE_TIERS: ReadonlyArray<number> = [1, 2, 3, 4, 5, 6, 7, 8]

/** 竖屏、手机与桌面窄中栏均使用下拉筛选，避免多行选项挤掉整个商品网格。 */
const COMPACT_MARKET_FILTER_QUERY = '(orientation: portrait), (max-width: 960px)'

function useCompactMarketFilters() {
  const browseRef = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(
    () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(COMPACT_MARKET_FILTER_QUERY).matches,
  )
  useLayoutEffect(() => {
    const panel = browseRef.current
    if (!panel) return
    const media = window.matchMedia(COMPACT_MARKET_FILTER_QUERY)
    const update = () => {
      if (!panel.clientWidth) return
      setCompact(media.matches || panel.clientWidth < 540 || panel.clientHeight < 284)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(panel)
    media.addEventListener('change', update)
    return () => {
      observer.disconnect()
      media.removeEventListener('change', update)
    }
  }, [])
  return { browseRef, compactFilters: compact }
}

interface FilterDimensionProps<T extends string> {
  ariaLabel: string
  compact: boolean
  disabled?: boolean
  label: string
  onChange: (value: T) => void
  options: ReadonlyArray<OptionToggleOption<T>>
  value: T
}

/**
 * 坊市筛选维度控件：桌面横屏渲染为互斥 OptionToggle，竖屏/窄屏收拢为原生下拉框。
 */
function FilterDimension<T extends string>({
  ariaLabel,
  compact,
  disabled,
  label,
  onChange,
  options,
  value,
}: FilterDimensionProps<T>): React.JSX.Element {
  if (compact) {
    return (
      <label className={`filter-grade-field${disabled ? ' is-disabled' : ''}`}>
        <span className="filter-label">{label}</span>
        <select
          aria-label={ariaLabel}
          className="filter-grade-select"
          disabled={disabled}
          onChange={event => onChange(event.target.value as T)}
          value={value}
        >
          {options.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
    )
  }

  return (
    <>
      <span className="filter-label">{label}</span>
      <OptionToggle
        ariaLabel={ariaLabel}
        disabled={disabled}
        onChange={onChange}
        options={options}
        value={value}
      />
    </>
  )
}

/** 材料子分类判定：与品类丝带同一 `resolveItemSubCategory` 口径 */
function matchesMaterialSubCategory(item: MarketInstrument, sub: string): boolean {
  if (sub === 'all') return true
  const subKey = resolveItemSubCategory(item.itemId, item.definition, item.equipmentDefinition, item.subCategory) ?? ''
  if (sub === 'spiritMaterial') return subKey === 'spiritMaterial' || subKey === 'herb'
  if (sub === 'mineral') return subKey === 'mineral'
  if (sub === 'exoticMaterial') return subKey === 'exoticMaterial'
  if (sub === 'refinedMaterial') return subKey === 'refinedMaterial'
  return true
}

/** 坊市可交易标的单个卡片 Props */
interface MarketBrowseCardItemProps {
  item: MarketInstrument
  ownedAmount: number
  onSaleAmount: number
  bidAmount: number
  referencePrice: number | null
  mode: MarketAmountDisplayMode
  selected: boolean
  onSelect: (itemId: string) => void
  openDelay?: number
}

/** 隔离后的单个坊市标的卡片（memo 避免 80+ 个格子联级重绘） */
const MarketBrowseCardItem = memo(function MarketBrowseCardItem({
  item,
  ownedAmount,
  onSaleAmount,
  bidAmount,
  referencePrice,
  mode,
  selected,
  onSelect,
  openDelay = 150,
}: MarketBrowseCardItemProps): React.JSX.Element {
  const t = useT()
  const metadata = useMemo(() => resolveMarketInstrumentMetadata(item, t), [item, t])

  const handleSelect = useCallback(() => {
    onSelect(item.itemId)
  }, [item.itemId, onSelect])

  const handleContextMenu = useCallback((event: React.MouseEvent) => {
    event.preventDefault()
    onSelect(item.itemId)
  }, [item.itemId, onSelect])

  const displayAmount = mode === 'onSale' ? onSaleAmount : mode === 'bid' ? bidAmount : ownedAmount
  const hasPrice = referencePrice !== null && referencePrice > 0
  const formattedPrice = hasPrice ? formatNumber(referencePrice) : '-'
  const displayLabel = metadata.label
  return (
    <ItemActionMenuPopover
      definition={item.definition}
      displayContents
      equipmentDefinition={item.equipmentDefinition}
      hideTrade
      itemId={item.itemId}
      leadingItems={
        <FloatingMenuItem
          label={t('common.itemMenu.viewMarketBook')}
          onClick={handleSelect}
          tone="jade"
        />
      }
      onContextMenu={handleContextMenu}
    >
      <ItemTooltipTarget
        amount={ownedAmount}
        className="market-browse-tooltip"
        definition={item.definition}
        disableActionMenu
        equipmentDefinition={item.equipmentDefinition}
        itemId={item.itemId}
        metadata={metadata}
        openDelay={openDelay}
        tabIndex={-1}
      >
        <button
          aria-label={
            mode === 'onSale'
              ? t('market.browse.itemOnSale', { name: displayLabel, count: formatNumber(displayAmount) })
              : mode === 'bid'
                ? t('market.browse.itemBid', { name: displayLabel, count: formatNumber(displayAmount) })
                : mode === 'price'
                  ? (hasPrice
                      ? t('market.browse.itemPrice', { name: displayLabel, price: formattedPrice })
                      : t('market.browse.itemNoPrice', { name: displayLabel }))
                  : t('market.browse.itemOwned', { name: displayLabel, count: formatNumber(displayAmount) })
          }
          aria-selected={selected}
          className={`market-browse-card${selected ? ' is-selected' : ''}`}
          role="option"
          type="button"
        >
          <ItemTile
            amount={mode === 'price' ? undefined : displayAmount}
            bottomRightLabel={mode === 'price' ? formattedPrice : undefined}
            category={resolveItemCategoryLabel(
              resolveItemSubCategory(item.itemId, item.definition, item.equipmentDefinition, item.subCategory || item.category), t)}
            className={`inventory-cell${mode === 'onSale' ? ' is-onsale-mode' : mode === 'bid' ? ' is-bid-mode' : mode === 'price' ? ' is-price-mode' : ''}`}
            itemId={item.itemId}
            level={metadata.level}
            name={displayLabel}
            rarity={metadata.rarity}
          />
        </button>
      </ItemTooltipTarget>
    </ItemActionMenuPopover>
  )
})

/** 坊市可交易物品网格浏览 Props */
interface MarketBrowseGridProps {
  /** 全部可交易标的列表 */
  instruments: readonly MarketInstrument[]
  /** 当前选中的物品 ID */
  value?: string | null
  /** 选中物品进入详情盘口回调 */
  onSelect: (itemId: string) => void
}

/**
 * 将背包列表压缩为仅含坊市可交易标的持有量的确定性标量签名。
 * 灵石、感悟、绑定物品等非坊市标的高频变动时签名恒定不变，彻底切断 80+ 张坊市卡片的无效重绘。
 */
export function buildTradableInventorySignature(
  inventory: ReadonlyArray<{ itemId: string; amount: number }>,
  tradableIdSet: ReadonlySet<string>,
): string {
  if (inventory.length === 0 || tradableIdSet.size === 0) return ''
  const totals = new Map<string, number>()
  for (let i = 0; i < inventory.length; i += 1) {
    const entry = inventory[i]
    if (!tradableIdSet.has(entry.itemId) || entry.amount === 0) continue
    totals.set(entry.itemId, (totals.get(entry.itemId) ?? 0) + entry.amount)
  }
  if (totals.size === 0) return ''
  const keys = Array.from(totals.keys()).sort()
  const parts: string[] = []
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    const total = totals.get(key) ?? 0
    if (total !== 0) {
      parts.push(`${key}:${total}`)
    }
  }
  return parts.join('|')
}

/** 将坊市可交易背包签名还原为 O(1) 持有量字典 */
export function parseTradableInventorySignature(signature: string): Map<string, number> {
  const amounts = new Map<string, number>()
  if (!signature) return amounts
  const parts = signature.split('|')
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    const sep = part.lastIndexOf(':')
    if (sep <= 0) continue
    const itemId = part.slice(0, sep)
    const amount = Number(part.slice(sep + 1))
    if (Number.isFinite(amount) && amount !== 0) {
      amounts.set(itemId, amount)
    }
  }
  return amounts
}

/**
 * 坊市标的网格检索与多维分类浏览组件 (MarketBrowseGrid)
 *
 * 筛选体系：每个维度统一为「任意 + 互斥选项」Toggle 组，任意即该维不过滤，多维 AND 联合；
 * 品阶为跨品类全局维度（0 表示任意）。装备选中工具时类型维度置灰并忽略。
 */
export const MarketBrowseGrid = memo(function MarketBrowseGrid({
  instruments,
  value,
  onSelect,
}: MarketBrowseGridProps): React.JSX.Element {
  const t = useT()
  const { browseRef, compactFilters } = useCompactMarketFilters()
  const tradableIdSet = useMemo(
    () => new Set(instruments.map(inst => inst.itemId)),
    [instruments],
  )
  const tradableInventorySignature = useGameStore(
    useCallback(
      state => buildTradableInventorySignature(state.inventory, tradableIdSet),
      [tradableIdSet],
    ),
  )
  const marketStats = useGameStore(state => state.marketStats)
  const amountDisplayMode = useMarketStore(state => state.amountDisplayMode)
  const setAmountDisplayMode = useMarketStore(state => state.setAmountDisplayMode)
  // 1. 接入跨界面常驻的坊市状态中心（仅订阅必要属性，高频 scrollTop 不订阅以实现滚动零重绘）
  const primaryTab = useMarketStore(state => state.primaryTab)
  const setPrimaryTab = useMarketStore(state => state.setPrimaryTab)
  const subCategory = useMarketStore(state => state.subCategory)
  const setSubCategory = useMarketStore(state => state.setSubCategory)
  const query = useMarketStore(state => state.query)
  const setQuery = useMarketStore(state => state.setQuery)
  const abilities = useGameStore(state => state.abilities)
  const manualDiscipline = useMarketStore(state => state.manualDiscipline)
  const manualCategory = useMarketStore(state => state.manualCategory)
  const manualForm = useMarketStore(state => state.manualForm)
  const equipmentStatOrder = useGameStore(state => state.equipmentStatOrder)
  const equipmentKind = useMarketStore(state => state.equipmentKind)
  const equipmentSlot = useMarketStore(state => state.equipmentSlot)
  const consumableKind = useMarketStore(state => state.consumableKind)
  const materialRarity = useMarketStore(state => state.materialRarity)
  const gradeFilter = useMarketStore(state => state.gradeFilter)
  const setManualDiscipline = useMarketStore(state => state.setManualDiscipline)
  const setManualCategory = useMarketStore(state => state.setManualCategory)
  const setManualForm = useMarketStore(state => state.setManualForm)
  const setEquipmentKind = useMarketStore(state => state.setEquipmentKind)
  const setEquipmentSlot = useMarketStore(state => state.setEquipmentSlot)
  const setConsumableKind = useMarketStore(state => state.setConsumableKind)
  const setMaterialRarity = useMarketStore(state => state.setMaterialRarity)
  const setGradeFilter = useMarketStore(state => state.setGradeFilter)

  // 2. 滚动容器 Ref 与位置无损恢复控制。
  //    is-scrolling 用命令式 classList 切换、scrollTop 先落 ref 再防抖写回 store：
  //    整个滚动路径不经过任何 React 渲染与 store 通知，保证滚动零重绘。
  const gridRef = useRef<HTMLDivElement>(null)
  const scrollTimerRef = useRef<number | null>(null)
  const pendingScrollTopRef = useRef<number | null>(null)

  const flushScrollTop = useCallback(() => {
    if (pendingScrollTopRef.current !== null) {
      useMarketStore.getState().setScrollTop(pendingScrollTopRef.current)
      pendingScrollTopRef.current = null
    }
  }, [])

  const handleScroll = useCallback(() => {
    const grid = gridRef.current
    if (!grid) return
    pendingScrollTopRef.current = grid.scrollTop
    if (!grid.classList.contains('is-scrolling')) {
      grid.classList.add('is-scrolling')
    }
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current)
    }
    scrollTimerRef.current = window.setTimeout(() => {
      scrollTimerRef.current = null
      grid.classList.remove('is-scrolling')
      flushScrollTop()
    }, 100)
  }, [flushScrollTop])

  // 挂载时瞬时平滑恢复之前的滚动位置（0 抖动、零多余重绘）
  useLayoutEffect(() => {
    const savedTop = useMarketStore.getState().scrollTop
    if (gridRef.current && savedTop > 0) {
      gridRef.current.scrollTop = savedTop
    }
  }, [])

  useEffect(() => {
    return () => {
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current)
      }
      flushScrollTop()
    }
  }, [flushScrollTop])

  // 3. 背包字典 O(1) 映射（由可交易标的标量签名还原），避免非交易资产变动触发 80+ 张卡片联级重绘。
  //    同一 itemId 可能存在多条变体行（如不同强化等级），角标显示全部变体合计持有量。
  const inventoryMap = useMemo(
    () => parseTradableInventorySignature(tradableInventorySignature),
    [tradableInventorySignature],
  )

  // 3. 单遍扫描 marketStats 同时聚合在售总量、求购总量与基础参考价（避免三次 Object.values 全表遍历）
  const { marketOnSaleMap, marketBidMap, marketPriceMap } = useMemo(() => {
    const onSale = new Map<string, number>()
    const bid = new Map<string, number>()
    const price = new Map<string, number>()
    for (const stats of Object.values(marketStats)) {
      if (stats.askQuantity > 0) {
        onSale.set(stats.itemId, (onSale.get(stats.itemId) ?? 0) + stats.askQuantity)
      }
      if (stats.bidQuantity > 0) {
        bid.set(stats.itemId, (bid.get(stats.itemId) ?? 0) + stats.bidQuantity)
      }
      if (stats.referencePrice && stats.referencePrice > 0) {
        if (stats.enhancementLevel === 0 || !price.has(stats.itemId)) {
          price.set(stats.itemId, stats.referencePrice)
        }
      }
    }
    return { marketOnSaleMap: onSale, marketBidMap: bid, marketPriceMap: price }
  }, [marketStats])

  const resetScroll = useCallback(() => {
    pendingScrollTopRef.current = null
    useMarketStore.getState().setScrollTop(0)
    if (gridRef.current) {
      gridRef.current.scrollTop = 0
    }
  }, [])

  const handlePrimaryTabChange = (newPrimary: PrimaryCategory) => {
    setPrimaryTab(newPrimary)
    resetScroll()
  }

  const handleSubCategoryChange = (newSub: string) => {
    setSubCategory(newSub)
    resetScroll()
  }

  const handleQueryChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    setQuery(event.target.value)
    resetScroll()
  }

  const handleGradeChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setGradeFilter(Number(event.target.value))
    resetScroll()
  }

  // 4. 筛选选项常量：首项恒为「任意」，其余互斥
  const primaryTabOptions = useMemo<ReadonlyArray<OptionToggleOption<PrimaryCategory>>>(() =>
    PRIMARY_TABS.map(tab => ({ value: tab.id, label: t(tab.labelKey) || tab.fallback })), [t])

  const materialSubOptions = useMemo<ReadonlyArray<OptionToggleOption<MaterialSubCategory>>>(() =>
    MATERIAL_SUB_TABS.map(sub => ({ value: sub.id, label: t(sub.labelKey) || sub.fallback })), [t])

  const materialRarityOptions = useMemo<ReadonlyArray<OptionToggleOption<MaterialRarityFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'common', label: t('market.browse.filter.rarity.common') },
    { value: 'rare', label: t('market.browse.filter.rarity.rare') },
  ], [t])

  const equipmentKindOptions = useMemo<ReadonlyArray<OptionToggleOption<EquipmentKindFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'physical', label: t('market.browse.filter.kind.physical') },
    { value: 'spell', label: t('market.browse.filter.kind.spell') },
    { value: 'defense', label: t('market.browse.filter.kind.defense') },
  ], [t])

  const equipmentSlotOptions = useMemo<ReadonlyArray<OptionToggleOption<EquipmentSlotFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'weapon', label: t('market.browse.sub.weapon') },
    { value: 'offHand', label: t('market.browse.sub.offHand') },
    { value: 'head', label: t('market.browse.sub.head') },
    { value: 'armor', label: t('market.browse.sub.armor') },
    { value: 'legs', label: t('market.browse.sub.legs') },
    { value: 'trinket', label: t('market.browse.sub.trinket') },
    { value: 'qiwu', label: t('market.browse.sub.qiwu') },
    { value: 'tool', label: t('market.browse.sub.tool') },
    { value: 'fabao', label: t('game.category.fabao') },
  ], [t])

  const consumableKindOptions = useMemo<ReadonlyArray<OptionToggleOption<ConsumableKindFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'combatPotion', label: t('market.browse.filter.consumable.combatPotion') },
    { value: 'combatGeneral', label: t('market.browse.filter.consumable.combatGeneral') },
    { value: 'technique', label: t('market.browse.filter.consumable.technique') },
  ], [t])

  const disciplineOptions = useMemo<ReadonlyArray<OptionToggleOption<ManualDisciplineFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'spell', label: t('market.browse.manual.spell') },
    { value: 'internal', label: t('market.browse.manual.internal') },
  ], [t])

  const manualCategoryOptions = useMemo<ReadonlyArray<OptionToggleOption<ManualCategoryFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'physical', label: t('market.browse.manual.physical') },
    { value: 'spell', label: t('market.browse.manual.magic') },
  ], [t])

  const manualFormOptions = useMemo<ReadonlyArray<OptionToggleOption<ManualFormFilter>>>(() => [
    { value: 'any', label: t('market.browse.filter.any') },
    { value: 'tome', label: t('market.browse.manual.tome') },
    { value: 'fragment', label: t('market.browse.manual.fragment') },
  ], [t])

  const gradeOptions = useMemo<ReadonlyArray<{ value: number; label: string }>>(() => [
    { value: 0, label: t('market.browse.filter.any') },
    ...GRADE_TIERS.map(tier => ({
      value: tier,
      label: t('market.browse.filter.gradeOption', { tier: formatNumber(tier) }),
    })),
  ], [t])

  const normalizedQuery = query.trim().toLocaleLowerCase('zh-CN')
  const visibleItems = useMemo(() => instruments.filter(item => {
    if (!matchesGrade(item, gradeFilter)) return false

    switch (primaryTab) {
      case 'material':
        if (!isMaterial(item)) return false
        if (!matchesMaterialSubCategory(item, subCategory)) return false
        if (!matchesMaterialRarity(item, materialRarity)) return false
        break
      case 'equipment':
        if (!matchesEquipment(item, equipmentKind, equipmentSlot, equipmentStatOrder)) return false
        break
      case 'consumable':
        if (!matchesConsumable(item, consumableKind)) return false
        break
      case 'manual':
        if (!matchesManual(item, abilities, manualDiscipline, manualCategory, manualForm)) return false
        break
      default:
        break
    }

    if (!normalizedQuery) return true
    const localizedName = resolveAssetName(t, item.itemId, item.name)
    const primary = resolvePrimaryCategoryKey(item)
    const sub = resolveItemSubCategory(item.itemId, item.definition, item.equipmentDefinition, item.subCategory || primary)
    const catLabel = resolveItemCategoryLabel(sub, t)
    const primaryCatLabel = resolveItemCategoryLabel(primary, t)
    const searchTarget = `${localizedName} ${item.name} ${item.itemId} ${primary} ${sub} ${catLabel} ${primaryCatLabel}`.toLowerCase()
    return searchTarget.includes(normalizedQuery)
  }), [
    instruments,
    primaryTab,
    subCategory,
    normalizedQuery,
    t,
    abilities,
    gradeFilter,
    materialRarity,
    equipmentKind,
    equipmentStatOrder,
    equipmentSlot,
    consumableKind,
    manualDiscipline,
    manualCategory,
    manualForm,
  ])

  return (
    <div className={`market-browse${compactFilters ? ' is-compact' : ''}`} ref={browseRef}>
      <div className="market-browse-toolbar">
        <div className="market-category-bar">
          {!compactFilters ? (
            <div className="market-category-chips" role="tablist" aria-label={t('market.browse.filterCategoryAria')}>
              {PRIMARY_TABS.map(tab => (
                <button
                  aria-selected={primaryTab === tab.id}
                  className={primaryTab === tab.id ? 'active' : ''}
                  key={tab.id}
                  onClick={() => handlePrimaryTabChange(tab.id)}
                  role="tab"
                  type="button"
                >
                  {t(tab.labelKey) || tab.fallback}
                </button>
              ))}
            </div>
          ) : (
            <FilterDimension
              ariaLabel={t('market.browse.filterCategoryAria')}
              compact
              label={t('market.browse.filter.categoryLabel')}
              onChange={handlePrimaryTabChange}
              options={primaryTabOptions}
              value={primaryTab}
            />
          )}
          <div
            aria-label={t('market.browse.amountMode.aria')}
            className={`market-amount-toggle is-${amountDisplayMode.toLowerCase()}`}
            role="radiogroup"
            title={t('market.browse.amountMode.tooltip')}
          >
            <button
              aria-checked={amountDisplayMode === 'owned'}
              className={`market-amount-toggle-option${amountDisplayMode === 'owned' ? ' is-active' : ''}`}
              onClick={() => setAmountDisplayMode('owned')}
              role="radio"
              type="button"
            >
              {t('market.browse.amountMode.owned')}
            </button>
            <button
              aria-checked={amountDisplayMode === 'onSale'}
              className={`market-amount-toggle-option${amountDisplayMode === 'onSale' ? ' is-active' : ''}`}
              onClick={() => setAmountDisplayMode('onSale')}
              role="radio"
              type="button"
            >
              {t('market.browse.amountMode.onSale')}
            </button>
            <button
              aria-checked={amountDisplayMode === 'bid'}
              className={`market-amount-toggle-option is-bid${amountDisplayMode === 'bid' ? ' is-active' : ''}`}
              onClick={() => setAmountDisplayMode('bid')}
              role="radio"
              type="button"
            >
              {t('market.browse.amountMode.bid')}
            </button>
            <button
              aria-checked={amountDisplayMode === 'price'}
              className={`market-amount-toggle-option is-price${amountDisplayMode === 'price' ? ' is-active' : ''}`}
              onClick={() => setAmountDisplayMode('price')}
              role="radio"
              type="button"
            >
              {t('market.browse.amountMode.price')}
            </button>
          </div>
        </div>
        <input
          aria-label={t('market.browse.searchItems')}
          autoComplete="off"
          onChange={handleQueryChange}
          placeholder={t('market.browse.searchItems')}
          type="search"
          value={query}
        />
      </div>
      {!compactFilters && primaryTab === 'material' && (
        <div className="insight-sub-tabs market-sub-tabs" role="tablist" aria-label={t('market.browse.filterSubCategoryAria')}>
          {MATERIAL_SUB_TABS.map(sub => (
            <button
              aria-selected={subCategory === sub.id}
              className={`insight-sub-tab-btn${subCategory === sub.id ? ' active' : ''}`}
              key={sub.id}
              onClick={() => handleSubCategoryChange(sub.id)}
              role="tab"
              type="button"
            >
              {t(sub.labelKey) || sub.fallback}
            </button>
          ))}
        </div>
      )}

      <div className="filter-bar" role="toolbar" aria-label={t('market.browse.filterSubCategoryAria')}>
        {compactFilters && primaryTab === 'material' && (
          <FilterDimension
            ariaLabel={t('market.browse.filterSubCategoryAria')}
            compact
            label={t('market.browse.filter.subCategoryLabel')}
            onChange={handleSubCategoryChange}
            options={materialSubOptions}
            value={(MATERIAL_SUB_TABS.some(sub => sub.id === subCategory) ? subCategory : 'all') as MaterialSubCategory}
          />
        )}

        {primaryTab === 'material' && (
          <FilterDimension
            ariaLabel={t('market.browse.filter.rarityAria')}
            compact={compactFilters}
            label={t('market.browse.filter.rarityLabel')}
            onChange={next => {
              setMaterialRarity(next)
              resetScroll()
            }}
            options={materialRarityOptions}
            value={materialRarity}
          />
        )}

        {primaryTab === 'equipment' && (
          <>
            <FilterDimension
              ariaLabel={t('market.browse.filter.kindAria')}
              compact={compactFilters}
              disabled={ignoresEquipmentKind(equipmentSlot)}
              label={t('market.browse.filter.kindLabel')}
              onChange={next => {
                setEquipmentKind(next)
                resetScroll()
              }}
              options={equipmentKindOptions}
              value={equipmentKind}
            />
            <FilterDimension
              ariaLabel={t('market.browse.filter.slotAria')}
              compact={compactFilters}
              label={t('market.browse.filter.slotLabel')}
              onChange={next => {
                setEquipmentSlot(next)
                resetScroll()
              }}
              options={equipmentSlotOptions}
              value={equipmentSlot}
            />
          </>
        )}

        {primaryTab === 'consumable' && (
          <FilterDimension
            ariaLabel={t('market.browse.filter.consumableAria')}
            compact={compactFilters}
            label={t('market.browse.filter.consumableLabel')}
            onChange={next => {
              setConsumableKind(next)
              resetScroll()
            }}
            options={consumableKindOptions}
            value={consumableKind}
          />
        )}

        {primaryTab === 'manual' && (
          <>
            <FilterDimension
              ariaLabel={t('market.browse.manual.disciplineAria')}
              compact={compactFilters}
              label={t('market.browse.filter.disciplineLabel')}
              onChange={next => {
                setManualDiscipline(next)
                resetScroll()
              }}
              options={disciplineOptions}
              value={manualDiscipline}
            />
            <FilterDimension
              ariaLabel={t('market.browse.manual.categoryAria')}
              compact={compactFilters}
              label={t('market.browse.filter.damageLabel')}
              onChange={next => {
                setManualCategory(next)
                resetScroll()
              }}
              options={manualCategoryOptions}
              value={manualCategory}
            />
            <FilterDimension
              ariaLabel={t('market.browse.manual.formAria')}
              compact={compactFilters}
              label={t('market.browse.filter.formLabel')}
              onChange={next => {
                setManualForm(next)
                resetScroll()
              }}
              options={manualFormOptions}
              value={manualForm}
            />
          </>
        )}

        <label className="filter-grade-field">
          <span className="filter-label">{t('market.browse.filter.gradeLabel')}</span>
          <select
            aria-label={t('market.browse.filter.gradeAria')}
            className="filter-grade-select"
            onChange={handleGradeChange}
            value={gradeFilter}
          >
            {gradeOptions.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div
        aria-label={t('market.browse.gridAria')}
        className="market-browse-grid"
        onScroll={handleScroll}
        ref={gridRef}
        role="listbox"
      >
        {visibleItems.map(item => (
          <MarketBrowseCardItem
            item={item}
            key={item.itemId}
            bidAmount={marketBidMap.get(item.itemId) ?? 0}
            mode={amountDisplayMode}
            onSaleAmount={marketOnSaleMap.get(item.itemId) ?? 0}
            referencePrice={marketPriceMap.get(item.itemId) ?? null}
            onSelect={onSelect}
            openDelay={150}
            ownedAmount={inventoryMap.get(item.itemId) ?? 0}
            selected={value === item.itemId}
          />
        ))}
      </div>
      {visibleItems.length === 0 && <p className="market-browse-empty">{t('market.browse.noMatch')}</p>}
    </div>
  )
})
