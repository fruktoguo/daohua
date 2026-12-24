import { create } from 'zustand'
import { resolveCatalogItemMetadata, type ItemMetadata } from './ids'
import { getT, type TFunction } from '../i18n'
import type { CombatEquipmentDefinition, ItemDefinition, MarketOrder } from './types'

/** 坊市一级主分类 */
export type MarketPrimaryCategory = 'all' | 'material' | 'equipment' | 'consumable' | 'manual'

/** 坊市顶层 Tab */
export type MarketTab = 'browse' | 'orders'

/** 功法门类过滤：任意 (any) | 术法 (spell) | 内功 (internal) */
export type ManualDisciplineFilter = 'any' | 'spell' | 'internal'

/** 功法伤害大类过滤：任意 (any) | 物理 (physical) | 法术 (spell) */
export type ManualCategoryFilter = 'any' | 'physical' | 'spell'

/** 功法载体形式过滤：任意 (any) | 全本 (tome) | 残卷 (fragment) */
export type ManualFormFilter = 'any' | 'tome' | 'fragment'

/** 装备战斗类型过滤：任意 (any) | 物理 (physical) | 法术 (spell) | 防御 (defense) */
export type EquipmentKindFilter = 'any' | 'physical' | 'spell' | 'defense'

/** 装备部位过滤：任意 (any) | 六部位 + 工具 (tool) */
export type EquipmentSlotFilter =
  | 'any' | 'weapon' | 'offHand' | 'head' | 'armor' | 'legs' | 'trinket' | 'qiwu' | 'tool' | 'fabao'

/** 消耗品分类过滤：任意 (any) | 战斗药品 | 战斗通用 | 技艺 */
export type ConsumableKindFilter = 'any' | 'combatPotion' | 'combatGeneral' | 'technique'

/** 材料稀有度过滤：任意 (any) | 普通 (common) | 稀有 (rare) */
export type MaterialRarityFilter = 'any' | 'common' | 'rare'


/** 坊市标的网格卡片右下角显示模式：'owned' (自身拥有) | 'onSale' (坊市在售，默认) | 'bid' (坊市求购) | 'price' (参考价格) */
export type MarketAmountDisplayMode = 'owned' | 'onSale' | 'bid' | 'price'
/**
 * 坊市交易标的元数据定义
 */
export interface MarketInstrument {
  /** 物品唯一 ID */
  itemId: string
  /** 物品名称 */
  name: string
  /** 物品品类 */
  category: string
  /** 子品类 (可选，如装备 slot 或材料细分类别) */
  subCategory?: string
  /** 物品等阶 */
  tier: number
  /** 系统商店回收底价 (Vendor Price) */
  sellPrice: number
  /** 服务端原始物品定义 (道具/材料) */
  definition?: ItemDefinition
  /** 服务端原始装备定义 (装备) */
  equipmentDefinition?: CombatEquipmentDefinition
}

/**
 * 解析坊市交易标的对应的物品元数据 (ItemMetadata)
 *
 * 统一委托 resolveCatalogItemMetadata 收拢品类细分、等阶归一化与代表等级解析
 * （直接读取装备/物品显式 level，缺省按 1 级）。
 */
export function resolveMarketInstrumentMetadata(item: MarketInstrument, t?: TFunction): ItemMetadata {
  const translator = t ?? getT()
  return resolveCatalogItemMetadata(item.itemId, {
    itemDefinition: item.definition,
    equipmentDefinition: item.equipmentDefinition,
    tier: item.tier > 0 ? item.tier : undefined,
    name: item.name,
    category: item.subCategory || item.category,
    description: item.equipmentDefinition?.description ?? item.definition?.description ?? translator('market.itemFallback.description'),
    glyph: item.equipmentDefinition || item.category === 'equipment' || item.itemId.startsWith('equipment.')
      ? '武'
      : item.name.slice(0, 1),
    tone: 'gold',
    t: translator,
  })
}

/** 坊市 UI 状态接口 */
export interface MarketUiState {
  /** 当前选中的一级分类 */
  primaryTab: MarketPrimaryCategory
  /** 当前选中的二级子分类 */
  subCategory: string
  /** 当前输入的检索文本 */
  query: string
  /** 标的网格列表滚动高度 */
  scrollTop: number
  /** 当前选中的标的 ID (null 表示处于列表浏览模式) */
  selectedItemId: string | null
  /** 当前选中的装备强化等级盘口（null 表示装备处于强化等级选择视图或非装备默认 0 级盘口） */
  selectedEnhancementLevel: number | null
  /** 坊市顶层当前激活的 Tab ('browse' | 'orders') */
  activeTab: MarketTab
  /** 功法门类过滤（任意 | 术法 | 内功） */
  manualDiscipline: ManualDisciplineFilter
  /** 功法伤害大类过滤（任意 | 物理 | 法术） */
  manualCategory: ManualCategoryFilter
  /** 功法载体形式过滤（任意 | 全本 | 残卷） */
  manualForm: ManualFormFilter
  /** 装备战斗类型过滤（任意 | 物理 | 法术 | 防御） */
  equipmentKind: EquipmentKindFilter
  /** 装备部位过滤（任意 | 六部位 | 工具），选中工具时类型维度禁用并忽略 */
  equipmentSlot: EquipmentSlotFilter
  /** 消耗品分类过滤（任意 | 战斗药品 | 战斗通用 | 技艺） */
  consumableKind: ConsumableKindFilter
  /** 材料稀有度过滤（任意 | 普通 | 稀有） */
  materialRarity: MaterialRarityFilter
  /** 品阶过滤（0 表示任意，1~8 对应品质档） */
  gradeFilter: number
  /** 标的卡片右下角显示模式：自身拥有 (owned) | 坊市在售 (onSale) | 坊市求购 (bid) | 参考价格 (price) */
  amountDisplayMode: MarketAmountDisplayMode
  /** 当前待处理或交割中的云游散修传音议价数量（用于坊市侧栏/底栏与「我的订单」Tab 红点） */
  npcOfferBadgeCount: number
  /** 最近一次拉取到的玩家活跃坊市挂单缓存（供坊市页与青灯看板娘共享，避免重复轮询） */
  trackedOrders: readonly MarketOrder[]
  /** 缓存挂单所属玩家 ID（切号时隔离） */
  trackedOrdersPlayerId: string | null
  /** 最近一次成功刷新活跃挂单的时间戳（Unix 毫秒） */
  trackedOrdersUpdatedAtMs: number
  /** 挂单变动序号（玩家提交新挂单成功时递增，驱动看板娘刷新监听基线） */
  ordersDirtySeq: number
  /** 玩家近期主动撤单登记（orderId -> 撤单时间戳，防止将主动撤单误报为坊市成交） */
  locallyCancelledOrderIds: Readonly<Record<string, number>>


  /** 设置一级主分类并重置子分类与滚动位置 */
  setPrimaryTab: (tab: MarketPrimaryCategory) => void
  /** 设置二级子分类并重置滚动位置 */
  setSubCategory: (sub: string) => void
  /** 设置搜索关键字并重置滚动位置 */
  setQuery: (query: string) => void
  /** 记录网格滚动位置 */
  setScrollTop: (scrollTop: number) => void
  /** 设置当前选中的标的 ID（可选携带目标强化等级以直达对应 +N 变体盘口） */
  setSelectedItemId: (id: string | null, enhancementLevel?: number | null) => void
  /** 设置当前装备详情的强化等级盘口（null 回到强化等级选择视图） */
  setSelectedEnhancementLevel: (level: number | null) => void
  /** 设置坊市顶层 Tab */
  setActiveTab: (tab: MarketTab) => void
  /** 设置功法门类并重置滚动位置 */
  setManualDiscipline: (discipline: ManualDisciplineFilter) => void
  /** 设置功法伤害大类并重置滚动位置 */
  setManualCategory: (category: ManualCategoryFilter) => void
  /** 设置功法载体形式并重置滚动位置 */
  setManualForm: (form: ManualFormFilter) => void
  /** 设置装备战斗类型并重置滚动位置 */
  setEquipmentKind: (kind: EquipmentKindFilter) => void
  /** 设置装备部位并重置滚动位置 */
  setEquipmentSlot: (slot: EquipmentSlotFilter) => void
  /** 设置消耗品分类并重置滚动位置 */
  setConsumableKind: (kind: ConsumableKindFilter) => void
  /** 设置材料稀有度并重置滚动位置 */
  setMaterialRarity: (rarity: MaterialRarityFilter) => void
  /** 设置品阶过滤（0 为任意）并重置滚动位置 */
  setGradeFilter: (grade: number) => void
  /** 设置标的卡片右下角数量显示模式 */
  setAmountDisplayMode: (mode: MarketAmountDisplayMode) => void
  /** 顺次切换标的卡片右下角显示模式（owned -> onSale -> bid -> price -> owned） */
  toggleAmountDisplayMode: () => void
  /** 更新坊市云游散修议价红点计数 */
  setNpcOfferBadgeCount: (count: number) => void
  /** 同步最新拉取到的活跃坊市挂单列表（坊市页与后台轻监听共用单源） */
  syncTrackedOrders: (playerId: string, orders: readonly MarketOrder[], updatedAtMs?: number) => void
  /** 登记玩家本地主动发起的撤单（30s 内该单从活跃列表消失不误判为成交） */
  markLocallyCancelledOrder: (orderId: string, nowMs?: number) => void
  /** 标记玩家新下了坊市挂单，通知订阅者立即刷新监听基线 */
  bumpOrdersDirty: () => void
  /** 清空活跃挂单监听缓存（登出或切换账号时调用） */
  resetTrackedOrders: () => void
  /** 重置全部过滤项至默认状态 */
  resetFilters: () => void
}

/**
 * 坊市交互状态持久化 Store (useMarketStore)
 *
 * 核心机制：
 * 1. 跨界面常驻：脱离单个组件生命周期，切换至储物袋、内视等面板再切回坊市时，Tab、搜索词与滚动条位置 100% 保持；
 * 2. 详情返回无损：进入物品挂单盘口详情后点击“返回标的列表”，原分类、子分类、搜索词与滚动条瞬间精准还原。
 */
export const useMarketStore = create<MarketUiState>((set) => ({
  primaryTab: 'all',
  subCategory: 'all',
  query: '',
  scrollTop: 0,
  selectedItemId: null,
  selectedEnhancementLevel: null,
  activeTab: 'browse',
  manualDiscipline: 'any',
  manualCategory: 'any',
  manualForm: 'any',
  equipmentKind: 'any',
  equipmentSlot: 'any',
  consumableKind: 'any',
  materialRarity: 'any',
  gradeFilter: 0,
  amountDisplayMode: 'onSale',
  npcOfferBadgeCount: 0,
  trackedOrders: [],
  trackedOrdersPlayerId: null,
  trackedOrdersUpdatedAtMs: 0,
  ordersDirtySeq: 0,
  locallyCancelledOrderIds: {},


  setPrimaryTab: (primaryTab) => set({ primaryTab, subCategory: 'all', scrollTop: 0 }),
  setSubCategory: (subCategory) => set({ subCategory, scrollTop: 0 }),
  setQuery: (query) => set({ query, scrollTop: 0 }),
  setScrollTop: (scrollTop) => set({ scrollTop }),
  setSelectedItemId: (selectedItemId, enhancementLevel) => set({
    selectedItemId,
    selectedEnhancementLevel:
      selectedItemId === null
        ? null
        : enhancementLevel != null
          ? Math.max(0, Math.floor(enhancementLevel))
          : null,
  }),
  setSelectedEnhancementLevel: (level) => set({
    selectedEnhancementLevel: level != null ? Math.max(0, Math.floor(level)) : null,
  }),
  setActiveTab: (activeTab) => set({ activeTab }),
  setManualDiscipline: (manualDiscipline) => set({ manualDiscipline, scrollTop: 0 }),
  setManualCategory: (manualCategory) => set({ manualCategory, scrollTop: 0 }),
  setManualForm: (manualForm) => set({ manualForm, scrollTop: 0 }),
  setEquipmentKind: (equipmentKind) => set({ equipmentKind, scrollTop: 0 }),
  setEquipmentSlot: (equipmentSlot) => set({ equipmentSlot, scrollTop: 0 }),
  setConsumableKind: (consumableKind) => set({ consumableKind, scrollTop: 0 }),
  setMaterialRarity: (materialRarity) => set({ materialRarity, scrollTop: 0 }),
  setGradeFilter: (gradeFilter) => set({ gradeFilter, scrollTop: 0 }),
  setAmountDisplayMode: (amountDisplayMode) => set({ amountDisplayMode }),
  toggleAmountDisplayMode: () => set((state) => ({
    amountDisplayMode:
      state.amountDisplayMode === 'owned'
        ? 'onSale'
        : state.amountDisplayMode === 'onSale'
          ? 'bid'
          : state.amountDisplayMode === 'bid'
            ? 'price'
            : 'owned',
  })),
  setNpcOfferBadgeCount: (npcOfferBadgeCount) => set({ npcOfferBadgeCount: Math.max(0, Math.floor(npcOfferBadgeCount)) }),
  syncTrackedOrders: (playerId, orders, updatedAtMs = Date.now()) => set(state => {
    const cutoff = updatedAtMs - 90_000
    let pruned: Record<string, number> | null = null
    for (const [id, ts] of Object.entries(state.locallyCancelledOrderIds)) {
      if (ts < cutoff) {
        if (!pruned) pruned = { ...state.locallyCancelledOrderIds }
        delete pruned[id]
      }
    }
    return {
      trackedOrders: orders,
      trackedOrdersPlayerId: playerId,
      trackedOrdersUpdatedAtMs: updatedAtMs,
      ...(pruned ? { locallyCancelledOrderIds: pruned } : {}),
    }
  }),
  markLocallyCancelledOrder: (orderId, nowMs = Date.now()) => set(state => {
    if (!orderId) return state
    return {
      locallyCancelledOrderIds: {
        ...state.locallyCancelledOrderIds,
        [orderId]: nowMs,
      },
    }
  }),
  bumpOrdersDirty: () => set(state => ({ ordersDirtySeq: state.ordersDirtySeq + 1 })),
  resetTrackedOrders: () => set({
    trackedOrders: [],
    trackedOrdersPlayerId: null,
    trackedOrdersUpdatedAtMs: 0,
    ordersDirtySeq: 0,
    locallyCancelledOrderIds: {},
  }),
  resetFilters: () => set({
    primaryTab: 'all',
    subCategory: 'all',
    query: '',
    scrollTop: 0,
    manualDiscipline: 'any',
    manualCategory: 'any',
    manualForm: 'any',
    equipmentKind: 'any',
    equipmentSlot: 'any',
    consumableKind: 'any',
    materialRarity: 'any',
    gradeFilter: 0,
  }),
}))
