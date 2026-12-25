import { create } from 'zustand'
import type { CodexFilterState } from './game/codexFilters'
import { DEFAULT_CODEX_FILTERS } from './game/codexFilters'
import type { AwakenedTraitResult, LoadoutPresetConfig } from './game/types'
import { useI18nStore } from './i18n'
import { MOBILE_NAV_GROUP_DEFS, MOBILE_NAV_GROUP_ORDER, mobileNavGroupIdOf, type MobileNavGroupId } from './mobileNav'

/**
 * 客户端主界面顶级页签标识：
 * - 'insight': 悟道 / 属性 / 境界突破详情
 * - 'exploration': 历练（常驻修炼行动与当前地点技艺、讨伐行动）
 * - 'crafting': 技艺（炼丹与炼器）
 * - 'alchemy': 炼丹入口（映射至技艺/炼丹）
 * - 'map': 地图（包含地图与附近子选项卡）
 * - 'combat': 详情（战斗对决现场与战备装配详情）
 * - 'market': 坊市交易行
 * - 'shop': 系统商店（官价直售与每日限购）
 * - 'social': 同道（队伍、宗门与邀请）
 * - 'codex': 图鉴
 * - 'leaderboard': 排行榜
 * - 'numbers': 数值表
 * - 'changelog': 更新日志
 * - 'checkin': 每日签到（独立居中弹窗，不替换底层主视区）
 * - 'help': 帮助教程
 * - 'inventory': 储物袋（背包）
 * - 'records': 记录（离线挂机 / 今日统计 / 近期战报历史）
 * - 'settings': 个人与系统设置
 */
export type TabId = 'insight' | 'market' | 'shop' | 'auction' | 'exploration' | 'crafting' | 'alchemy' | 'map' | 'combat' | 'social' | 'codex' | 'numbers' | 'leaderboard' | 'changelog' | 'checkin' | 'help' | 'inventory' | 'records' | 'settings'

/** 帮助中心快捷跳转目标（支持直达一级页签与嵌套子选项卡） */
export type HelpJumpTarget =
  | { tab: 'insight' | 'exploration' | 'shop' | 'market' | 'combat' | 'codex' | 'inventory' }
  | { tab: 'crafting'; craftingMode: CraftingMode; enhancementSubTab?: EnhancementSubTab }
  | { tab: 'map'; mapSubTab?: MapSubTab }
  | { tab: 'social'; socialSubTab?: SocialSubTab }

/** 图鉴顶级分类：材料 vs 制造 vs 建筑 vs 技能 vs 怪物 vs 特质 */
export type CodexCategory = 'material' | 'crafting' | 'building' | 'ability' | 'monster' | 'trait'

/** 独立物品图鉴详情面板左侧页签：来源（获取途径） vs 用途（动态反推去向） */
export type ItemCodexTab = 'sources' | 'usages'

/** 外部（如看板娘高价值播报气泡）请求在储物袋中定位并高亮的目标物品 */
export interface InventoryFocusTarget {
  readonly itemId: string
  readonly enhancementLevel: number
  /** 递增序号：保证连续点击同一件物品也能重新触发滚动与指示框动效 */
  readonly seq: number
}

/** 独立物品图鉴弹窗当前查看目标 */
export interface ItemCodexTarget {
  itemId: string
  enhancementLevel?: number
  tab?: ItemCodexTab
}

/** 同道页子选项卡：队伍、对弈、宗门、洞府、论坛与邀请。 */
export type SocialSubTab = 'party' | 'arena' | 'doudizhu' | 'zongmen' | 'dongfu' | 'guide' | 'invite'

/** 地图页子选项卡：地图本体 vs 附近同域（妖兽、同道修士、灵地建筑） */
export type MapSubTab = 'map' | 'monsters' | 'people' | 'buildings'

/**
 * 队伍页内部页签：
 * - 无队伍态为三入口自选：lobby 组队大厅 / match 队伍匹配 / create 创建队伍；
 * - 有队伍态为 overview 队伍信息 / lobby 组队大厅（招募散人，邀请按钮仅队长可见）。
 */
export type PartySubTab = 'lobby' | 'match' | 'create' | 'overview'

/** 技艺当前模式：炼丹 | 炼器 | 符箓 | 阵法 | 秘法 */
export type CraftingMode = 'alchemy' | 'forging' | 'talisman' | 'formation' | 'enhancement'

/** 炼丹顶部子选项卡：提炼 vs 修炼丹药 vs 斗法药剂 */
export type AlchemySubTab = 'extraction' | 'cultivation' | 'combat'
/** 炼器顶部子选项卡：精炼 vs 六大装备部位 vs 技艺工具分组 */
export type ForgingSubTab = 'refining' | 'weapon' | 'off-hand' | 'head' | 'armor' | 'legs' | 'trinket' | 'qiwu' | 'fabao' | 'technique'
/** 秘法顶部子选项卡：强化 vs 化灵 vs 分解 vs 转化 */
export type EnhancementSubTab = 'enhance' | 'liquefy' | 'disassemble' | 'convert'

/** 右侧主栏顶层子选项卡：储物袋、装备、功法、配装。 */
export type RightColumnTab = 'inventory' | 'equipment' | 'abilities' | 'loadout'

/** 临时配装草稿，跨连接错误页保留；账号会话切换时清除。 */
export interface LoadoutEditorDraft {
  key: string
  /** 侧栏和竞技场可同时挂载，仅由发起方打开创建弹窗。 */
  mirrorCreation?: boolean
  presetId: string | null
  name: string
  importCurrent: boolean
  config: LoadoutPresetConfig | null
  saving: boolean
}

/** 挂机终端界面语言模式：中文直观视图 ('zh') vs 英文直译视图 ('en') */
export type IdleTerminalLang = 'zh' | 'en'

const IDLE_TERMINAL_LANG_KEY = 'daohua.idleTerminalLang'

function readPersistedIdleTerminalLang(): IdleTerminalLang | null {
  if (typeof window === 'undefined') return null
  try {
    const stored = window.localStorage.getItem(IDLE_TERMINAL_LANG_KEY)
    return stored === 'en' || stored === 'zh' ? stored : null
  } catch {
    return null
  }
}

function readInitialIdleTerminalLang(): IdleTerminalLang {
  const persisted = readPersistedIdleTerminalLang()
  if (persisted !== null) return persisted
  const globalLocale = useI18nStore.getState?.()?.locale
  return globalLocale && globalLocale !== 'zh-CN' ? 'en' : 'zh'
}

function persistIdleTerminalLang(lang: IdleTerminalLang): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(IDLE_TERMINAL_LANG_KEY, lang)
  } catch {
    // 隐私模式写存储受限时保持内存态即可
  }
}
/**
 * UI 视图切换状态机接口
 */
interface UiStore {
  /** 当前激活的主页签 */
  activeTab: TabId
  /** 移动端传音抽屉开启状态 */
  mobileChatOpen: boolean
  setMobileChatOpen: (open: boolean) => void
  /** 切换主页签 */
  setActiveTab: (tab: TabId) => void
  /** 历练页异地预览节点：非空时历练页展示该地点的行动（地图点选后跳转）；null 表示跟随实际所在地 */
  explorationFocusNodeId: string | null
  /** 设置或清除历练页异地预览节点 */
  setExplorationFocusNodeId: (nodeId: string | null) => void
  /** 快捷直达历练页并聚焦预览指定大世界节点 */
  navigateToExplorationNode: (nodeId: string) => void
  /** 技艺当前模式：炼丹 vs 炼器 */
  craftingMode: CraftingMode
  /** 切换技艺模式 */
  setCraftingMode: (mode: CraftingMode) => void
  /** 侧边栏坊市二级导航折叠/展开状态 */
  marketNavExpanded: boolean
  setMarketNavExpanded: (expanded: boolean | ((prev: boolean) => boolean)) => void
  /** 侧边栏同道二级导航折叠/展开状态 */
  socialNavExpanded: boolean
  setSocialNavExpanded: (expanded: boolean | ((prev: boolean) => boolean)) => void
  /** 侧边栏技艺二级导航折叠/展开状态 */
  craftingNavExpanded: boolean
  /** 切换/设置技艺二级导航折叠状态 */
  setCraftingNavExpanded: (expanded: boolean | ((prev: boolean) => boolean)) => void
  /** 侧边栏其他二级导航折叠/展开状态 */
  otherNavExpanded: boolean
  setOtherNavExpanded: (expanded: boolean | ((prev: boolean) => boolean)) => void
  /** 炼丹顶部当前子分类 */
  alchemySubTab: AlchemySubTab
  /** 切换炼丹子分类 */
  setAlchemySubTab: (tab: AlchemySubTab) => void
  /** 炼器顶部当前子分类（精炼、六大装备部位与技艺工具分组） */
  forgingSubTab: ForgingSubTab
  /** 切换炼器子分类 */
  setForgingSubTab: (tab: ForgingSubTab) => void
  /** 秘法顶部当前子分类（强化、化灵、分解、转化） */
  enhancementSubTab: EnhancementSubTab
  /** 切换秘法子分类 */
  setEnhancementSubTab: (tab: EnhancementSubTab) => void
  /** 右侧主栏当前激活的子选项卡 */
  rightColumnTab: RightColumnTab
  /** 切换右侧主栏子选项卡 */
  setRightColumnTab: (tab: RightColumnTab) => void
  loadoutEditorDraft: LoadoutEditorDraft | null
  setLoadoutEditorDraft: (draft: LoadoutEditorDraft | null | ((current: LoadoutEditorDraft | null) => LoadoutEditorDraft | null)) => void
  /** 同道页当前子选项卡 */
  socialSubTab: SocialSubTab
  /** 切换同道页子选项卡 */
  setSocialSubTab: (tab: SocialSubTab) => void
  /** 队伍页内部当前页签 */
  partySubTab: PartySubTab
  /** 切换队伍页内部页签 */
  /** 地图页当前子选项卡 */
  mapSubTab: MapSubTab
  /** 切换地图页子选项卡 */
  setMapSubTab: (tab: MapSubTab) => void
  setPartySubTab: (tab: PartySubTab) => void
  /** 图鉴顶级当前分类 */
  codexCategory: CodexCategory
  /** 切换图鉴分类 */
  setCodexCategory: (category: CodexCategory) => void
  /** 图鉴各顶级分类自己的筛选状态（子分类/分组/等阶等按分类独立保存） */
  codexFilters: Readonly<Record<CodexCategory, CodexFilterState>>
  /** 合并更新指定图鉴分类的筛选状态 */
  setCodexFilters: (category: CodexCategory, patch: Partial<CodexFilterState>) => void
  /** 独立物品图鉴详情弹窗当前查看目标（非 null 时唤起顶层弹窗） */
  itemCodexTarget: ItemCodexTarget | null
  /** 独立物品图鉴弹窗链式跳转历史栈（支持返回上一个查看的物品） */
  itemCodexHistory: readonly ItemCodexTarget[]
  /** 打开独立物品图鉴详情弹窗（pushHistory=true 时保留当前查看项至历史栈） */
  openItemCodex: (itemId: string, options?: { enhancementLevel?: number; tab?: ItemCodexTab; pushHistory?: boolean }) => void
  /** 切换独立物品图鉴弹窗左侧页签 */
  setItemCodexTab: (tab: ItemCodexTab) => void
  /** 退回上一个查看的物品图鉴条目 */
  goBackItemCodex: () => void
  /** 关闭独立物品图鉴详情弹窗并清空历史栈 */
  closeItemCodex: () => void
  /** 觉醒石抽卡结果列表（非 null 时唤起抽取弹窗） */
  awakenResults: AwakenedTraitResult[] | null
  /** 打开觉醒结果弹窗 */
  openAwakenResult: (results: AwakenedTraitResult[]) => void
  /** 关闭觉醒结果弹窗 */
  closeAwakenResult: () => void
  /** 新手引导当前要求地图聚焦的目标节点 ID（由 TutorialOverlay 下发，WorldMapPanel 响应） */
  tutorialMapFocusNodeId: string | null
  /** 设置新手引导地图聚焦的目标节点 ID */
  setTutorialMapFocusNodeId: (nodeId: string | null) => void
  /** 外部（如聊天地点超链接）请求大地图聚焦的目标节点 ID */
  mapFocusNodeId: string | null
  /** 设置大地图聚焦的目标节点 ID */
  setMapFocusNodeId: (nodeId: string | null) => void
  /** 快捷直达大地图并聚焦指定地点节点 */
  navigateToMapNode: (nodeId: string) => void
  /** 外部（如聊天攻略超链接）请求打开的目标攻略 ID */
  guideFocusPostId: string | null
  /** 设置或消费待打开的目标攻略 ID */
  setGuideFocusPostId: (postId: string | null) => void
  /** 快捷直达「同道 → 攻略」并打开指定攻略详情 */
  navigateToGuidePost: (postId: string) => void
  /** 储物袋精确定位并高亮的目标物品（由看板娘播报气泡等触发） */
  inventoryFocusTarget: InventoryFocusTarget | null
  /** 快捷直达储物袋、平滑滚动到指定物品并点亮修仙定位指示框 */
  navigateToInventoryItem: (itemId: string, enhancementLevel?: number, options?: { isMobile?: boolean }) => void
  /** 清除储物袋物品定位高亮状态 */
  clearInventoryFocus: () => void
  /** 各分组记忆的落点页签：切回分组时直达上次所见的子项 */
  mobileNavMemory: Record<MobileNavGroupId, TabId>
  /** 按分组激活其记忆页签（首次为组内首项） */
  selectMobileTab: (tab: TabId) => void
  activateMobileNavGroup: (group: MobileNavGroupId) => void
  /** 战斗模拟器弹窗开启状态 */
  simulatorOpen: boolean
  /** 切换/设置模拟器弹窗状态 */
  setSimulatorOpen: (open: boolean) => void
  /** 仙门传书独立弹窗开启状态（挂载于顶层弹窗层，不替换底层主视区） */
  mailOpen: boolean
  /** 设置仙门传书弹窗开启状态 */
  setMailOpen: (open: boolean) => void
  /** 切换仙门传书弹窗开合状态 */
  toggleMailOpen: () => void
  /** 新手引导完成或跳过后的「帮助」引导提示弹窗状态 */
  helpPromptOpen: boolean
  /** 设置「帮助」引导提示弹窗状态 */
  setHelpPromptOpen: (open: boolean) => void
  /** 「帮助」修行指南独立弹窗开启状态 */
  helpModalOpen: boolean
  /** 设置「帮助」修行指南独立弹窗开启状态 */
  setHelpModalOpen: (open: boolean) => void
  /** 「每日签到」独立弹窗开启状态 */
  checkinModalOpen: boolean
  /** 设置「每日签到」独立弹窗开启状态 */
  setCheckinModalOpen: (open: boolean) => void
  auctionModalOpen: boolean
  setAuctionModalOpen: (open: boolean) => void
  /** 纯字符终端挂机伪装模式开启状态（仅接管前端显示层，不影响后台模拟与网络） */
  idleModeOpen: boolean
  /** 开启或退出纯字符终端挂机伪装模式 */
  setIdleModeOpen: (open: boolean) => void
  /** 挂机终端当前显示语言（'zh' 中文 | 'en' 英文，独立于主界面全局语言） */
  idleTerminalLang: IdleTerminalLang
  /** 设置挂机终端显示语言并持久化 */
  setIdleTerminalLang: (lang: IdleTerminalLang) => void
  /** 在中英文之间一键切换挂机终端显示语言 */
  toggleIdleTerminalLang: () => void
  /** 新手引导浮层当前是否处于可见状态（用于与更新日志等开局弹窗互斥避让） */
  tutorialOverlayActive: boolean
  /** 同步新手引导浮层当前可见状态 */
  setTutorialOverlayActive: (active: boolean) => void
  /** 外部（设置页）确认跳过引导递增序号，供 TutorialOverlay 同步拉起帮助提示弹窗 */
  tutorialExternalSkipSeq: number
  /** 通知前端触发了外部引导跳过 */
  notifyTutorialExternalSkip: () => void
  /** 关闭引导结束提示弹窗并唤起「帮助」独立教程弹窗 */
  navigateToHelp: () => void
  /** 从帮助条目一键跳转到对应游戏页面与子页签 */
  executeHelpJump: (target: HelpJumpTarget | { tab: 'alchemy' }) => void
}

/** 各分组的初始落点：组内首个页签（与 `MOBILE_NAV_GROUPS` 同源，避免两处硬编码顺序） */
const INITIAL_NAV_MEMORY = Object.fromEntries(
  MOBILE_NAV_GROUP_ORDER.map(id => [id, MOBILE_NAV_GROUP_DEFS[id].tabs[0] as TabId]),
) as Record<MobileNavGroupId, TabId>
const NAV_KEY = 'daohua.mobile-nav.v1'
const modes: readonly CraftingMode[] = ['alchemy', 'forging', 'talisman', 'formation', 'enhancement']
const socialTabs: readonly SocialSubTab[] = ['party', 'arena', 'doudizhu', 'zongmen', 'dongfu', 'guide', 'invite']

/** 过期或跨组的选项只重置所在组。 */
function readNavPreferences() {
  const memory = { ...INITIAL_NAV_MEMORY }
  let craftingMode: CraftingMode = 'alchemy'
  let socialSubTab: SocialSubTab = 'party'
  try {
    const saved = typeof window !== 'undefined' && JSON.parse(window.localStorage.getItem(NAV_KEY) ?? 'null')
    for (const id of MOBILE_NAV_GROUP_ORDER) {
      const tab = saved?.memory?.[id]
      if (MOBILE_NAV_GROUP_DEFS[id].tabs.includes(tab)) memory[id] = tab
    }
    if (modes.includes(saved?.craftingMode)) craftingMode = saved.craftingMode
    if (socialTabs.includes(saved?.socialSubTab)) socialSubTab = saved.socialSubTab
  } catch {
    // 存储被禁用或内容损坏时使用默认落点。
  }
  return { memory, craftingMode, socialSubTab }
}
const initialNav = readNavPreferences()

/** 跨页签跳转时统一收起的全局顶层浮层状态 */
const CLOSED_NAVIGATION_OVERLAYS = {
  mobileChatOpen: false,
  mailOpen: false,
  helpModalOpen: false,
  helpPromptOpen: false,
  auctionModalOpen: false,
  checkinModalOpen: false,
  itemCodexTarget: null,
  itemCodexHistory: [] as ItemCodexTarget[],
  simulatorOpen: false,
  awakenResults: null,
}

/**
 * UI 视图全局 Zustand 状态管理
 */
export const useUiStore = create<UiStore>((set, get) => ({
  activeTab: 'exploration',
  mobileChatOpen: false,
  setMobileChatOpen: mobileChatOpen => set({ mobileChatOpen }),
  explorationFocusNodeId: null,
  setExplorationFocusNodeId: nodeId => set({ explorationFocusNodeId: nodeId }),
  navigateToExplorationNode: (nodeId: string) => {
    const targetTab: TabId = 'exploration'
    set(state => ({
      ...CLOSED_NAVIGATION_OVERLAYS,
      activeTab: targetTab,
      explorationFocusNodeId: nodeId,
      mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf(targetTab)]: targetTab },
    }))
  },
  setActiveTab: activeTab => {
    // 帮助、签到与拍卖行以独立弹窗展示，不替换底层正在查看的主视图与导航记忆
    if (activeTab === 'auction') {
      set({ auctionModalOpen: true })
      return
    }
    if (activeTab === 'help') {
      set({ helpModalOpen: true })
      return
    }
    if (activeTab === 'checkin') {
      set({ checkinModalOpen: true })
      return
    }
    // 'alchemy' 不是独立页面：作为直达技艺-炼丹的别名，同时展开二级导航并复位子选项卡
    if (activeTab === 'alchemy') {
      set(state => ({
        ...CLOSED_NAVIGATION_OVERLAYS,
        activeTab: 'crafting',
        craftingMode: 'alchemy',
        craftingNavExpanded: true,
        alchemySubTab: 'extraction',
        mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf('crafting')]: 'crafting' },
      }))
      return
    }
    // 任何页签跳转（含代码直跳、引导驱动、侧边栏/底栏点击）都记录该分组落点并收起全局遮罩；
    // 常规直达历练页统一清掉异地预览焦点（大地图「查看此地历练」走 navigateToExplorationNode 专用通道）。
    set(state => ({
      ...CLOSED_NAVIGATION_OVERLAYS,
      activeTab,
      ...(activeTab === 'exploration' ? { explorationFocusNodeId: null } : {}),
      mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf(activeTab)]: activeTab },
    }))
  },
  craftingMode: initialNav.craftingMode,
  // 切换技艺模式时同时复位对应子选项卡，避免残留上一个模式的深层选中态
  // （符箓/阵法无二级子选项卡，仅切模式即可）
  setCraftingMode: craftingMode => {
    set(state => ({
      craftingMode,
      mobileNavMemory: { ...state.mobileNavMemory, craft: 'crafting' },
      mailOpen: false,
      ...(craftingMode === 'alchemy'
        ? { alchemySubTab: 'extraction' as AlchemySubTab }
        : craftingMode === 'forging'
          ? { forgingSubTab: 'refining' as ForgingSubTab }
          : craftingMode === 'enhancement'
            ? { enhancementSubTab: 'enhance' as EnhancementSubTab }
            : {}),
    }))
  },
  marketNavExpanded: false,
  setMarketNavExpanded: expanded => set(state => ({
    marketNavExpanded: typeof expanded === 'function' ? expanded(state.marketNavExpanded) : expanded,
  })),
  socialNavExpanded: false,
  setSocialNavExpanded: expanded => set(state => ({
    socialNavExpanded: typeof expanded === 'function' ? expanded(state.socialNavExpanded) : expanded,
  })),
  craftingNavExpanded: false,
  setCraftingNavExpanded: expanded => set(state => ({
    craftingNavExpanded: typeof expanded === 'function' ? expanded(state.craftingNavExpanded) : expanded,
  })),
  otherNavExpanded: false,
  setOtherNavExpanded: expanded => set(state => ({
    otherNavExpanded: typeof expanded === 'function' ? expanded(state.otherNavExpanded) : expanded,
  })),
  alchemySubTab: 'extraction',
  setAlchemySubTab: alchemySubTab => set({ alchemySubTab }),
  forgingSubTab: 'refining',
  setForgingSubTab: forgingSubTab => set({ forgingSubTab }),
  enhancementSubTab: 'enhance',
  setEnhancementSubTab: enhancementSubTab => set({ enhancementSubTab }),
  rightColumnTab: 'inventory',
  setRightColumnTab: rightColumnTab => set({ rightColumnTab }),
  loadoutEditorDraft: null,
  setLoadoutEditorDraft: draft => set(state => ({
    loadoutEditorDraft: typeof draft === 'function' ? draft(state.loadoutEditorDraft) : draft,
  })),
  socialSubTab: initialNav.socialSubTab,
  setSocialSubTab: socialSubTab => set(state => ({
    socialSubTab,
    mobileNavMemory: { ...state.mobileNavMemory, more: 'social' },
  })),
  partySubTab: 'lobby',
  setPartySubTab: partySubTab => set({ partySubTab }),
  mapSubTab: 'map',
  setMapSubTab: mapSubTab => set({ mapSubTab }),
  codexCategory: 'material',
  setCodexCategory: codexCategory => set({ codexCategory }),
  codexFilters: {
    material: DEFAULT_CODEX_FILTERS,
    crafting: DEFAULT_CODEX_FILTERS,
    building: DEFAULT_CODEX_FILTERS,
    ability: DEFAULT_CODEX_FILTERS,
    monster: DEFAULT_CODEX_FILTERS,
    trait: DEFAULT_CODEX_FILTERS,
  },
  // 逐分类浅合并：切分类只改自己那一份筛选，其余分类的子分类与等阶保持不动。
  setCodexFilters: (category, patch) => set(state => ({
    codexFilters: { ...state.codexFilters, [category]: { ...state.codexFilters[category], ...patch } },
  })),
  itemCodexTarget: null,
  itemCodexHistory: [],
  openItemCodex: (itemId, options) => set(state => {
    const nextLevel = options?.enhancementLevel && options.enhancementLevel > 0 ? options.enhancementLevel : 0
    const next: ItemCodexTarget = {
      itemId,
      enhancementLevel: nextLevel,
      tab: options?.tab,
    }
    if (options?.pushHistory && state.itemCodexTarget) {
      const cur = state.itemCodexTarget
      if (cur.itemId === itemId && (cur.enhancementLevel ?? 0) === nextLevel) {
        return options.tab && options.tab !== cur.tab ? { itemCodexTarget: { ...cur, tab: options.tab } } : {}
      }
      const nextHistory = [...state.itemCodexHistory.slice(-19), state.itemCodexTarget]
      return { itemCodexTarget: next, itemCodexHistory: nextHistory }
    }
    return { itemCodexTarget: next, itemCodexHistory: [] }
  }),
  setItemCodexTab: tab => set(state => (
    state.itemCodexTarget ? { itemCodexTarget: { ...state.itemCodexTarget, tab } } : {}
  )),
  goBackItemCodex: () => set(state => {
    if (state.itemCodexHistory.length === 0) return {}
    const prev = state.itemCodexHistory[state.itemCodexHistory.length - 1]
    return {
      itemCodexTarget: prev,
      itemCodexHistory: state.itemCodexHistory.slice(0, -1),
    }
  }),
  closeItemCodex: () => set({ itemCodexTarget: null, itemCodexHistory: [] }),
  awakenResults: null,
  openAwakenResult: awakenResults => set({ awakenResults }),
  closeAwakenResult: () => set({ awakenResults: null }),
  tutorialMapFocusNodeId: null,
  setTutorialMapFocusNodeId: tutorialMapFocusNodeId => set({ tutorialMapFocusNodeId }),
  mapFocusNodeId: null,
  setMapFocusNodeId: mapFocusNodeId => set({ mapFocusNodeId }),
  navigateToMapNode: (nodeId: string) => {
    const targetTab: TabId = 'map'
    set(state => ({
      ...CLOSED_NAVIGATION_OVERLAYS,
      activeTab: targetTab,
      mapSubTab: 'map',
      mapFocusNodeId: nodeId,
      mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf(targetTab)]: targetTab },
    }))
  },
  guideFocusPostId: null,
  setGuideFocusPostId: guideFocusPostId => set({ guideFocusPostId }),
  navigateToGuidePost: (postId: string) => {
    const targetTab: TabId = 'social'
    set(state => ({
      ...CLOSED_NAVIGATION_OVERLAYS,
      activeTab: targetTab,
      socialNavExpanded: true,
      socialSubTab: 'guide',
      guideFocusPostId: postId,
      mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf(targetTab)]: targetTab },
    }))
  },
  inventoryFocusTarget: null,
  navigateToInventoryItem: (itemId, enhancementLevel = 0, options) => {
    const cleanLvl = Number.isFinite(enhancementLevel) ? Math.max(0, Math.floor(enhancementLevel)) : 0
    set(state => {
      const nextSeq = (state.inventoryFocusTarget?.seq ?? 0) + 1
      return {
        ...CLOSED_NAVIGATION_OVERLAYS,
        rightColumnTab: 'inventory',
        ...(options?.isMobile
          ? {
              activeTab: 'inventory' as TabId,
              mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf('inventory')]: 'inventory' as TabId },
            }
          : {}),
        inventoryFocusTarget: { itemId, enhancementLevel: cleanLvl, seq: nextSeq },
      }
    })
  },
  clearInventoryFocus: () => set({ inventoryFocusTarget: null }),
  mobileNavMemory: initialNav.memory,
  selectMobileTab: tab => {
    set(state => ({ mobileNavMemory: { ...state.mobileNavMemory, [mobileNavGroupIdOf(tab)]: tab } }))
    get().setActiveTab(tab)
  },
  activateMobileNavGroup: group => {
    const state = get()
    const target = state.mobileNavMemory[group]
    if (target !== state.activeTab || state.mailOpen || state.mobileChatOpen || state.explorationFocusNodeId !== null) {
      state.setActiveTab(target)
    }
  },
  simulatorOpen: false,
  setSimulatorOpen: simulatorOpen => set({ simulatorOpen }),
  mailOpen: false,
  setMailOpen: mailOpen => set({ mailOpen }),
  toggleMailOpen: () => set(state => ({ mailOpen: !state.mailOpen })),
  helpPromptOpen: false,
  setHelpPromptOpen: helpPromptOpen => set({ helpPromptOpen }),
  helpModalOpen: false,
  setHelpModalOpen: helpModalOpen => set({ helpModalOpen }),
  auctionModalOpen: false,
  checkinModalOpen: false,
  setAuctionModalOpen: auctionModalOpen => set({ auctionModalOpen }),
  setCheckinModalOpen: checkinModalOpen => set({ checkinModalOpen }),
  idleModeOpen: false,
  setIdleModeOpen: idleModeOpen => set({ idleModeOpen }),
  idleTerminalLang: readInitialIdleTerminalLang(),
  setIdleTerminalLang: idleTerminalLang => {
    persistIdleTerminalLang(idleTerminalLang)
    set({ idleTerminalLang })
  },
  toggleIdleTerminalLang: () =>
    set(state => {
      const next: IdleTerminalLang = state.idleTerminalLang === 'zh' ? 'en' : 'zh'
      persistIdleTerminalLang(next)
      return { idleTerminalLang: next }
    }),
  tutorialOverlayActive: false,
  setTutorialOverlayActive: tutorialOverlayActive => set({ tutorialOverlayActive }),
  tutorialExternalSkipSeq: 0,
  notifyTutorialExternalSkip: () => set(state => ({ tutorialExternalSkipSeq: state.tutorialExternalSkipSeq + 1 })),
  navigateToHelp: () => set({
    helpPromptOpen: false,
    helpModalOpen: true,
  }),
  executeHelpJump: target => set(state => {
    const baseMemory = { ...state.mobileNavMemory, [mobileNavGroupIdOf(target.tab)]: target.tab }
    if (target.tab === 'crafting' || target.tab === 'alchemy') {
      const mode: CraftingMode = target.tab === 'alchemy' ? 'alchemy' : target.craftingMode
      return {
        ...CLOSED_NAVIGATION_OVERLAYS,
        activeTab: 'crafting',
        craftingMode: mode,
        craftingNavExpanded: true,
        ...(mode === 'alchemy' ? { alchemySubTab: 'extraction' as AlchemySubTab } : {}),
        ...(mode === 'forging' ? { forgingSubTab: 'refining' as ForgingSubTab } : {}),
        ...(mode === 'enhancement'
          ? { enhancementSubTab: (target.tab === 'alchemy' ? 'enhance' : target.enhancementSubTab ?? 'enhance') as EnhancementSubTab }
          : {}),
        mobileNavMemory: baseMemory,
      }
    }
    if (target.tab === 'map') {
      return {
        ...CLOSED_NAVIGATION_OVERLAYS,
        activeTab: 'map',
        mapSubTab: target.mapSubTab ?? 'map',
        mobileNavMemory: baseMemory,
      }
    }
    if (target.tab === 'social') {
      return {
        ...CLOSED_NAVIGATION_OVERLAYS,
        activeTab: 'social',
        socialNavExpanded: true,
        socialSubTab: target.socialSubTab ?? 'party',
        mobileNavMemory: baseMemory,
      }
    }
    return {
      ...CLOSED_NAVIGATION_OVERLAYS,
      activeTab: target.tab,
      ...(target.tab === 'exploration' ? { explorationFocusNodeId: null } : {}),
      ...(target.tab === 'shop' || target.tab === 'market' ? { marketNavExpanded: true } : {}),
      ...(target.tab === 'codex' ? { otherNavExpanded: true } : {}),
      mobileNavMemory: baseMemory,
    }
  }),
}))

// 当用户尚未显式手动固定挂机终端语言时，默认自动跟随全局语言切换（zh-CN -> 'zh'，外语 -> 'en'）
useI18nStore.subscribe?.((state, prevState) => {
  if (state.locale !== prevState.locale && readPersistedIdleTerminalLang() === null) {
    useUiStore.setState({ idleTerminalLang: state.locale !== 'zh-CN' ? 'en' : 'zh' })
  }
})

// 菜单、引导和跨页直达共用同一份偏好，不保存当前页面和浮层状态。
useUiStore.subscribe((state, prev) => {
  if (typeof window === 'undefined' || (state.mobileNavMemory === prev.mobileNavMemory
    && state.craftingMode === prev.craftingMode && state.socialSubTab === prev.socialSubTab)) return
  const { mobileNavMemory: memory, craftingMode, socialSubTab } = state
  try {
    window.localStorage.setItem(NAV_KEY, JSON.stringify({ memory, craftingMode, socialSubTab }))
  } catch {
    // 隐私模式或配额不足不阻止本次会话导航。
  }
})
