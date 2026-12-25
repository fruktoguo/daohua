import { useShallow } from 'zustand/react/shallow'
import { YuanshenButton } from './components/YuanshenPanel'
import { consumableCooldown, resolveQiwu } from './game/qiwu'
import { fabaoKey } from './game/fabaoAssets'
import { FabaoPanel } from './components/FabaoPanel'
import { useZongmenStore } from './game/zongmenStore'
import { useArenaTitles } from './arena/ArenaTitle'
import { useDongfuStore } from './game/dongfuStore'
import { hasActionParticipation } from './game/types'
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { PlayerCardModal } from './components/PlayerCardModal'
import { ItemCodexModal } from './components/ItemCodexModal'
import { AwakenResultModal } from './components/AwakenResultModal'
import { RealmMilestoneModal } from './components/RealmMilestoneModal'
import { HelpPromptModal } from './components/HelpPromptModal'
import { DeviceEvictedModal } from './components/DeviceEvictedModal'
import { ConfirmDialog } from './components/ConfirmDialog'
import { PartyLoadoutLock, useCombatLoadoutLocked } from './components/PartyLoadoutLock'
import { AbilityGridPicker } from './components/AbilityGridPicker'
import { dismissFloatingHint, FloatingHint } from './components/FloatingHint'
import { prepareQueueHint } from './components/QueueHints'
import { hintDuration, hintDuplicate } from './components/LoadoutHints'
import { resolveSustainedDurationClock } from './game/sustainedConsumables'
import { StatsPanel } from './components/StatsPanel'
import { CombatHeaderRateBar } from './components/ReportBriefSection'
import { RecordsPanel } from './components/RecordsPanel'
import { CombatTriggerEditor } from './components/CombatTriggerEditor'
import { resolveAbilityDefaultTriggers } from './game/combatAbilityRules'
import { CombatEcologyPanel } from './components/CombatEcologyPanel'
import { DungeonModal } from './components/DungeonModal'
import { ConditionedTile } from './components/ConditionedTile'
import { EnhancementPage } from './components/EnhancementPage'
import { createProgressAsideCard, FloatingInfoCard, FloatingPopover, FloatingTooltip, type FloatingTone } from './components/FloatingPopover'
import { resolveAbilityAsideCards } from './components/EffectTooltip'
import { ValueText } from './components/ValueText'
import { MOBILE_LAYOUT_QUERY } from './game/chatShare'
import { GameLogPanel } from './components/GameLogPanel'
import { ItemActionMenuPopover } from './components/ItemActionMenu'
import { ActionDetailItem, ItemIcon, ItemTile, ItemTooltipTarget } from './components/ItemDisplay'
import { ItemGridPicker, ItemUseSlot, type ItemPickerEntry } from './components/ItemGridPicker'
import { Modal, hasOpenEscPopover, hasOpenModalLayer, isImeComposingKeyEvent, isTopEscPopover, popEscPopover, pushEscPopover } from './components/Modal'
import type { PillTone } from './components/PillLabel'
import { RealmBadge } from './components/RealmBadge'
import { NearbyPanel, type NearbyTab } from './components/NearbyPanel'
import { QuantitySelector } from './components/QuantitySelector'
import { QueueLocationPicker } from './components/QueueLocationPicker'
import { MAX_ACTION_REPEATS } from './network/protocol'
import { getSessionGeneration } from './network/sessionState'
import { WorldMapPanel } from './components/WorldMapPanel'
import { LoginPage } from './components/LoginPage'
import { ConnectingPage, ConnectionErrorPage } from './components/ConnectingPage'
import { RightSidebar } from './components/RightSidebar'
import { previewSustainedSlots, resolvePresetCandidateEquipment } from './game/loadoutPresets'
import { ActionLoadoutGroup, resolveActionLoadoutScope, useActionLoadoutGroup } from './components/ActionLoadoutSelect'
import { TaijiToggle } from './components/TaijiToggle'
import { TopbarActionsMenu } from './components/TopbarActionsMenu'
import { TopbarCommunityLinks } from './components/TopbarCommunityLinks'
import { TopbarMailButton } from './components/TopbarMailButton'
import { TutorialOverlay } from './tutorial/TutorialOverlay'
import { TUTORIAL_DONE } from './tutorial/steps'
import { dismissChangelogNotice, readDismissedNoticeIds, resolveLatestNoticeEntry, shouldShowChangelogNotice } from './data/changelog'
import { describeAbility, formatAbilityCornerCost, formatChineseSplitNumber, formatInteger, formatNumber, formatProgressText, formatRemainingSeconds } from './game/format'
import { UnitNumber } from './components/UnitNumber'
import { StatGlyph } from './components/StatGlyph'
import { Icon, type IconName } from './components/Icon'
import { calculateRealmInfo, calculateRealmProgress, calculateTechniqueExperience, calculateTechniqueProgress, getTraitLevelScale, serverExpToNextCap, TECHNIQUE_IDS, TECHNIQUE_SPEED_RATIO_PER_LEVEL } from './game/combatConstants'
import { localeParens, resolveAssetName, resolveLocalizedEntityName } from './game/entityNames'
import { ACTION_TAB_META, assignAbilityToSlot, autoUseBarFor, autoUseBarLabel, findAbilityInCatalog, findActionInCatalog, findEncounterInCatalog, findEquipmentInCatalog, findItemInCatalog, getOccupiedEquipmentCounts, isActionUnlocked, isGanwuCostAction, learnedAbilityLevel, localizeActionDisplayText, projectWorldAnchorToNode, resolveActionDefinition, resolveActionLevel, resolveActionRarity, resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory, resolveQueueActionName, resolveQueueEntryEnhancementLevel, resolveQueueEntryWorldAnchor, resolveWorldLocationName } from './game/ids'
import { clampDifficultyTier, getDifficultyBracket } from './game/combatDifficulty'
import { computeDungeonEnergy, getDungeonDifficultyMeta } from './game/dungeonRules'
import { resolveEffectiveRootPoints } from './game/genjiCalculations'
import { getJindanPathName, resolveTribulationQueuePathId } from './game/jindanCalculations'
import { isResidenceNodeId, isWorldNodePerceived } from './game/queueLocation'
import { useGameStore, useGameStoreWhenVisible } from './game/gameStore'
import { useDocumentVisible } from './game/combatVfxStore'
import {
  computeMsUntilNextChinaMidnight,
  getChinaDayIndex,
  getNextChinaResetUnixSeconds,
  hasCheckinRedDot,
  readDismissedCheckinDay,
  SECONDS_PER_DAY,
  useCheckinStore,
} from './game/checkinStore'
import { useMailStore } from './game/mailStore'
import { useMarketStore } from './game/marketStore'
import { useSocialStore } from './game/socialStore'
import { useForumStore } from './game/forumStore'
import { sendLoadoutReplace } from './game/loadoutCommands'
import { resolveItemIconUrl } from './game/itemIcons'
import { chatStickerService } from './game/chatStickerService'
import { type ActionYieldPreview, buildActionModalInventorySignature, calculateActionYieldPreview, computeTechniqueFoundationGain, computeTechniqueGanwuGain, GANWU_ITEM_ID, getItemAmount, isActionAvailableAtNode, parseActionModalInventorySignature, resolveActionFoundationCost, resolveCultivationSpiritStoneScale, ROOT_ASPECT_LABEL_KEYS } from './game/actionCalculations'
import {
  calculateQueueActionEstimate,
  formatQueueRepeatsText,
  getQueueEstimateDependencies,
  resolveLiveRemainingSeconds,
} from './game/queueTimeEstimate'
import { useSmoothProgressRef } from './game/useSmoothProgress'
import type { ActionDefinition, AutoUseBarType, CombatEquipmentDefinition, CombatTrigger, EquipmentSlot, EquippedItem, InventoryItem, LingtianPoolView, QueueEntry, WorldMapDefinition, WorldState } from './game/types'
import { gameClient, GAME_DATA_MISMATCH_EVENT } from './network/gameClient'
import { installAntiMultiOpen, disposeAntiMultiOpen, useAntiMultiOpenStore, MultiTabBlockedPage } from './private'
import { useAccountStore } from './network/account'
import { fetchGameCatalog, fetchMarketNpcOfferSummary, resolveApiErrorMessage } from './network/apiClient'
import { useUiStore, type TabId, type CraftingMode, type AlchemySubTab, type ForgingSubTab, type EnhancementSubTab, type SocialSubTab } from './uiStore'
import { useMascotStore } from './mascot/mascotStore'
import { MOBILE_NAV_GROUPS, TAB_ICON, mobileNavGroupById, mobileNavGroupIdOf } from './mobileNav'
import { computeTotalLogUnreadBadge, useLogUnreadStore } from './logging/logUnreadStore'
import { useT, getT } from './i18n'

// 非首屏页面按首次进入时拆包；页面组件仍只挂载于 activeTab，保持原有隐藏/卸载生命周期语义。
const InsightPage = lazy(() => import('./components/InsightPage').then(module => ({ default: module.InsightPage })))
const MarketPage = lazy(() => import('./components/MarketPage').then(module => ({ default: module.MarketPage })))
const AuctionModal = lazy(() => import('./components/AuctionModal').then(module => ({ default: module.AuctionModal })))
const ShopPage = lazy(() => import('./components/ShopPage').then(module => ({ default: module.ShopPage })))
const SocialPage = lazy(() => import('./components/SocialPage').then(module => ({ default: module.SocialPage })))
const SettingsPage = lazy(() => import('./components/SettingsPage').then(module => ({ default: module.SettingsPage })))
const CodexPage = lazy(() => import('./components/CodexPage').then(module => ({ default: module.CodexPage })))
const LeaderboardPage = lazy(() => import('./components/LeaderboardPage').then(module => ({ default: module.LeaderboardPage })))
const NumbersPage = lazy(() => import('./components/NumbersPage'))
const ChangelogPage = lazy(() => import('./components/ChangelogPage').then(module => ({ default: module.ChangelogPage })))
const ChangelogNoticeModal = lazy(() => import('./components/ChangelogNoticeModal').then(module => ({ default: module.ChangelogNoticeModal })))
const HelpModal = lazy(() => import('./components/HelpModal').then(module => ({ default: module.HelpModal })))
const MailModal = lazy(() => import('./components/MailModal').then(module => ({ default: module.MailModal })))
const CheckinModal = lazy(() => import('./components/CheckinModal').then(module => ({ default: module.CheckinModal })))
// 战场与其专属 VFX 只在首次查看详情时加载；访问后仍随原 hidden 页面常驻。
const CombatArena = lazy(() => import('./components/CombatArena').then(module => ({ default: module.CombatArena })))
const CombatSimulatorModal = lazy(() => import('./components/simulator/CombatSimulatorModal').then(module => ({ default: module.CombatSimulatorModal })))
const TerminalIdleOverlay = lazy(() => import('./components/TerminalIdleOverlay').then(module => ({ default: module.TerminalIdleOverlay })))
const MascotWidget = lazy(() => import('./components/MascotWidget').then(module => ({ default: module.MascotWidget })))

/** 延迟模块的可见加载态；复用已有进度样式和页面名称，不吞掉模块加载异常。 */
function PanelLoading({ label }: { label: string }): React.JSX.Element {
  return <div aria-busy="true" role="status">
    <span>{label}</span>
    <div className="status-progress-bar"><div className="status-progress-glow" /></div>
  </div>
}

/** 全局共享的空冷却表（冻结对象）：避免每次渲染创建新引用触发下游 memo 失效 */
const EMPTY_ABILITY_COOLDOWNS: Readonly<Record<string, number>> = Object.freeze({})

/** 查询背包中指定物品的持有数量（未持有返回 0）；只计基础变体，与服务端 AssetKey(itemId) 空变体校验一致 */
function itemAmount(inventory: InventoryItem[], itemId: string): number {
  return inventory.find(item => item.itemId === itemId && !item.variant)?.amount ?? 0
}

/** 解析当前语言的队列条目显示名，并追加目标装备与强化等级。 */
function resolveQueueEntryName(
  entry: QueueEntry,
  actions?: readonly ActionDefinition[],
  world?: Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'>,
  maps?: readonly WorldMapDefinition[],
): string {
  if (entry.expedition?.poJing) return getT()(`insight.poJing.${entry.expedition.poJing.stage}`)
  const localized = resolveQueueActionName(entry, actions, world, maps)
  const tribulationPathId = resolveTribulationQueuePathId(entry)
  if (entry.executionKind === 'tribulation' || tribulationPathId) {
    const pathName = tribulationPathId ? getJindanPathName(tribulationPathId) : ''
    return pathName ? `${localized} · ${pathName}` : localized
  }
  // 目标型行动（装备强化）：名称后缀拼接目标装备名与目标强化等级
  if (entry.targetItemId) {
    const state = useGameStore.getState()
    const targetName = resolveAssetName(
      getT(),
      entry.targetItemId,
      findEquipmentInCatalog(state.equipment, entry.targetItemId)?.name,
      findItemInCatalog(state.items, entry.targetItemId)?.name,
    )
    const currentLevel = resolveQueueEntryEnhancementLevel(entry)
    const currentPart = currentLevel > 0 ? ` +${currentLevel}` : ''
    const targetPart = entry.targetLevel != null && entry.targetLevel > 0 ? ` → +${Math.floor(entry.targetLevel)}` : ''
    const levelSuffix = currentPart ? `${currentPart}${targetPart}` : (targetPart ? ` ${targetPart.trim()}` : '')
    return `${localized} · ${targetName}${levelSuffix}`
  }
  return localized
}

/** 解析普通讨伐队列条目的非默认难度标识（T1~T5）；非讨伐、追忆副本或 T0 默认难度返回 null */
function resolveCombatTierLabel(entry: QueueEntry): string | null {
  if (entry.type !== 'combat') return null
  if (
    entry.executionKind === 'dungeon' ||
    entry.executionKind === 'tribulation' ||
    Boolean(entry.expedition?.dungeonId) ||
    Boolean(entry.expedition?.tribulationPathId)
  ) {
    return null
  }
  const tier = clampDifficultyTier(entry.expedition?.difficulty ?? entry.difficulty ?? 0)
  return tier > 0 ? `T${tier}` : null
}

/** 解析队列条目的描述文本（配表 description），并按当前驻留地点做地点化文本替换 */
function actionDescription(
  entry: QueueEntry,
  actions?: readonly ActionDefinition[],
  world?: Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'>,
  maps?: readonly WorldMapDefinition[],
): string {
  const effectiveWorld = resolveQueueEntryWorldAnchor(entry, world, maps)
  const def = (actions ? findActionInCatalog(actions, entry.actionId) : undefined) ?? resolveActionDefinition(entry.actionId)
  const description = def?.description ?? resolveQueueEntryName(entry, actions, effectiveWorld, maps)
  return effectiveWorld && maps ? localizeActionDisplayText(description, effectiveWorld, maps) : description
}

/** 剩余轮次文案：负值（协议约定 -1）表示无限循环 */
function formatRepeatsLabel(remainingRepeats: number, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (remainingRepeats < 0) return t('app.queue.repeatsInfinite')
  return t('common.repeatsCount', { n: remainingRepeats })
}

const EMPTY_QUEUE_ESTIMATE_INVENTORY: readonly InventoryItem[] = []
const EMPTY_PICKER_INVENTORY: InventoryItem[] = []
const EMPTY_QUEUE_ESTIMATE_EQUIPPED: readonly EquippedItem[] = []
const EMPTY_QUEUE_ESTIMATE_ENTRIES: readonly QueueEntry[] = []
const EMPTY_QUEUE_ESTIMATE_EQUIPMENT_DEFS: readonly CombatEquipmentDefinition[] = []
const EMPTY_QUEUE_ESTIMATE_TRAIT_IDS: readonly string[] = []
const EMPTY_QUEUE_ESTIMATE_UNLOCKED_TRAITS: readonly { id: string; level: number }[] = []

/** 顶部当前行动栏的次数与实时总剩余耗时标签 */
const CurrentActionRepeatsLabel = memo(function CurrentActionRepeatsLabel({
  entry,
  departing,
  queuePaused,
}: {
  entry: QueueEntry
  departing: boolean
  queuePaused: boolean
}): React.JSX.Element {
  const t = useT()
  const spanRef = useRef<HTMLSpanElement>(null)
  const actions = useGameStore(state => state.actions)
  const action = useMemo(() => findActionInCatalog(actions, entry.actionId), [actions, entry.actionId])
  const deps = getQueueEstimateDependencies(entry, action)

  const inventory = useGameStore(state => (deps.needsInventory ? state.inventory : EMPTY_QUEUE_ESTIMATE_INVENTORY))
  const combatEquipment = useGameStore(state => (deps.needsInventory ? (state.combat?.equipment ?? EMPTY_QUEUE_ESTIMATE_EQUIPPED) : EMPTY_QUEUE_ESTIMATE_EQUIPPED))
  const queueEntries = useGameStore(state => (deps.needsInventory ? state.queue.entries : EMPTY_QUEUE_ESTIMATE_ENTRIES))
  const equipmentCatalog = useGameStore(state => (deps.needsInventory ? state.equipment : EMPTY_QUEUE_ESTIMATE_EQUIPMENT_DEFS))
  const realmLevel = useGameStore(state => (deps.needsFoundation ? state.stats?.realmLevel : undefined))
  const expToNextLinggen = useGameStore(state => (deps.needsFoundation ? state.stats?.expToNextLinggen : undefined))
  const traitIds = useGameStore(state => (deps.needsEnhancementTraits ? (state.stats?.traitIds ?? EMPTY_QUEUE_ESTIMATE_TRAIT_IDS) : EMPTY_QUEUE_ESTIMATE_TRAIT_IDS))
  const unlockedTraits = useGameStore(state => (deps.needsEnhancementTraits ? (state.stats?.unlockedTraits ?? EMPTY_QUEUE_ESTIMATE_UNLOCKED_TRAITS) : EMPTY_QUEUE_ESTIMATE_UNLOCKED_TRAITS))
  const lastQueueSyncPerformanceTime = useGameStore(state => state.lastQueueSyncPerformanceTime ?? state.lastSyncPerformanceTime)

  const occupiedFabao = useGameStore(state => deps.needsInventory ? fabaoKey(state.fabao) : '')
  const estimate = useMemo(() => calculateQueueActionEstimate({
    fabaoKey: occupiedFabao,
    entry,
    action,
    inventory,
    combatEquipment,
    queueEntries,
    equipmentCatalog,
    stats: (deps.needsFoundation || deps.needsEnhancementTraits)
      ? { realmLevel, expToNextLinggen, traitIds, unlockedTraits }
      : undefined,
  }), [
    action,
    combatEquipment,
    occupiedFabao,
    deps.needsEnhancementTraits,
    deps.needsFoundation,
    deps.needsInventory,
    entry,
    equipmentCatalog,
    expToNextLinggen,
    inventory,
    queueEntries,
    realmLevel,
    traitIds,
    unlockedTraits,
  ])

  const shouldTick = !departing &&
    !queuePaused &&
    entry.status !== 'blocked' &&
    estimate.hasEstimate &&
    estimate.effectiveCount > 0 &&
    estimate.roundDurationSeconds > 0
  const documentVisible = useDocumentVisible()

  useLayoutEffect(() => {
    const el = spanRef.current
    if (!el) return undefined
    const renderText = () => {
      const elapsedSinceSync = shouldTick
        ? Math.max(0, (performance.now() - lastQueueSyncPerformanceTime) / 1000)
        : 0
      const remaining = resolveLiveRemainingSeconds(estimate, elapsedSinceSync)
      const nextText = formatQueueRepeatsText(estimate, remaining, t)
      if (el.textContent !== nextText) {
        el.textContent = nextText
      }
    }
    renderText()
    if (!shouldTick || !documentVisible) return undefined
    const timerId = window.setInterval(renderText, 250)
    return () => window.clearInterval(timerId)
  }, [documentVisible, estimate, lastQueueSyncPerformanceTime, shouldTick, t])

  const initialText = formatQueueRepeatsText(estimate, estimate.baseRemainingSeconds, t)
  return <span data-repeat-id={entry.entryId} className="qc-repeats" ref={spanRef}>{initialText}</span>
})

/**
 * 响应式监听移动端断点 (< 960px) 的自定义 Hook
 */
function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

function useMobileLayout(): boolean {
  return useMediaQuery(MOBILE_LAYOUT_QUERY)
}

/**
 * 平滑进度条组件
 */
const SmoothProgressBar = memo(function SmoothProgressBar({ entry }: { entry: QueueEntry }): React.JSX.Element {
  const t = useT()
  const fillRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)

  useSmoothProgressRef({
    entry,
    fillRef,
    textRef,
  })

  return (
    <div
      aria-label={t('app.queue.progressAria')}
      aria-valuemax={100}
      aria-valuemin={0}
      className="progress"
      role="progressbar"
    >
      <div className="progress-fill" ref={fillRef}><i /></div>
      <span className="progress-text" ref={textRef} />
    </div>
  )
})

/**
 * 远征行动进度组件（包含行进里程与搜寻状态）
 */
const ExpeditionActionProgress = memo(function ExpeditionActionProgress({ entry }: { entry: QueueEntry }): React.JSX.Element | null {
  const t = useT()
  const expedition = entry.expedition
  const encounters = useGameStore(state => state.encounters)
  const fillRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const metaRef = useRef<HTMLSpanElement>(null)
  const percentRef = useRef<HTMLElement>(null)

  // 搜寻目标名：expedition 载荷不再带 enemyName，按 encounterId 从遭遇配表解析主敌名。
  const searchTargetName = expedition?.encounterId
    ? findEncounterInCatalog(encounters, expedition.encounterId)?.enemy?.name
    : null

  const phaseEntry: QueueEntry = useMemo(() => ({
    ...entry,
    progressSeconds: expedition?.elapsedSeconds ?? 0,
    durationSeconds: expedition?.durationSeconds ?? 1,
  }), [entry, expedition?.elapsedSeconds, expedition?.durationSeconds])

  useSmoothProgressRef({
    entry: phaseEntry,
    fillRef,
    textRef,
    percentRef,
    metaRef,
    metaFormat: () => getT()('app.queue.searchTarget', { name: searchTargetName ?? getT()('app.queue.defaultEnemy') }),
  })

  if (!expedition || entry.type === 'combat') return null
  return (
    <div className={`qc-expedition qc-expedition--${expedition.phase}`}>
      <div className="qc-expedition-meta">
        <span ref={metaRef}>
          {t('app.queue.searchTarget', { name: searchTargetName ?? t('app.queue.defaultEnemy') })}
        </span>
        <strong ref={percentRef} />
      </div>
      <div
        aria-label={t('app.queue.expeditionProgressAria')}
        aria-valuemax={100}
        aria-valuemin={0}
        className="progress"
        role="progressbar"
      >
        <div className="progress-fill" ref={fillRef}><i /></div>
        <span className="progress-text" ref={textRef} />
      </div>
    </div>
  )
})

/** 历练遭遇战相位名 → i18n 词条（搜索敌/战斗中/研读/死亡回城/斗法等待/斗法中） */
function getCombatPhaseLabel(phase: string | undefined, t: (key: string) => string): string {
  switch (phase) {
    case 'initial-search': return t('app.queue.phaseSearch')
    case 'combat': return t('app.queue.phaseCombat')
    case 'search': return t('app.queue.phaseResearch')
    case 'respawn': return t('app.queue.phaseDeath')
    case 'duel-pending': return t('app.queue.phaseDuelPending')
    case 'duel': return t('app.queue.phaseDuel')
    default: return t('app.queue.phaseDefault')
  }
}

/** 遭遇战相位进度条：按相位名展示标签 + 平滑进度（复用 useSmoothProgressRef 直写 DOM） */
const CombatActionPhaseProgress = memo(function CombatActionPhaseProgress({
  entry,
  phase,
}: {
  entry: QueueEntry
  phase: string
}): React.JSX.Element {
  const t = useT()
  const fillRef = useRef<HTMLDivElement>(null)
  const textRef = useRef<HTMLSpanElement>(null)
  const percentRef = useRef<HTMLElement>(null)

  useSmoothProgressRef({
    entry,
    fillRef,
    textRef,
    percentRef,
  })

  return (
    <div className={`queue-combat-state queue-combat-state--${phase}`}>
      <div className={`qc-expedition qc-expedition--${phase}`}>
        <div className="qc-expedition-meta">
          <span>{getCombatPhaseLabel(phase, t)}</span>
          <strong ref={percentRef} />
        </div>
        <div
          aria-label={getCombatPhaseLabel(phase, t)}
          aria-valuemax={100}
          aria-valuemin={0}
          className="progress"
          role="progressbar"
        >
          <div className="progress-fill" ref={fillRef}><i /></div>
          <span className="progress-text" ref={textRef} />
        </div>
      </div>
    </div>
  )
})

/**
 * 战斗中顶部紧凑血量条与行动进度展示组件
 */
const CombatActionProgress = memo(function CombatActionProgress({ entry }: { entry: QueueEntry }): React.JSX.Element {
  const t = useT()
  const expedition = entry.expedition
  const resourceMaxHitpoints = useGameStore(state => state.combatResources?.maxHitpoints)
  const attributeMaxHitpoints = useGameStore(state => state.combatAttributes?.maxHitpoints)
  // 斗法回放相位同样展示双方实时气血；duel-pending 等其余阶段走通用相位进度。
  if (expedition && expedition.phase !== 'combat' && expedition.phase !== 'duel') {
    const phaseEntry: QueueEntry = {
      ...entry,
      progressSeconds: expedition.elapsedSeconds,
      durationSeconds: expedition.durationSeconds,
    }
    return <CombatActionPhaseProgress entry={phaseEntry} phase={expedition.phase} />
  }

  // 己方上限取自战斗资源分段；敌方总量为同波全体敌人当前/最大血量之和（上限走 wire 常驻标量），
  // 斗法相位取回放载荷中的对手镜像血量。
  const playerMax = Math.max(1, resourceMaxHitpoints ?? attributeMaxHitpoints ?? 1)
  const playerValue = Math.max(0, Math.min(playerMax, expedition?.playerHitpoints ?? playerMax))
  let enemyValue = 0
  let enemyMax = 0
  if (expedition?.phase === 'duel') {
    enemyMax = Math.max(1, expedition.duel?.opponentMaxHitpoints ?? expedition.duel?.opponentAttributes?.maxHitpoints ?? 1)
    enemyValue = Math.max(0, Math.min(enemyMax, expedition.duel?.opponentHitpoints ?? enemyMax))
  } else {
    // 敌方上限取快照常驻标量（血蓝条分母），不再反查怪物目录，也不以当前血量充当上限。
    for (const enemy of expedition?.enemies ?? []) {
      enemyMax += Math.max(1, enemy.maxHitpoints ?? 1, enemy.attributes?.maxHitpoints ?? 1, enemy.hitpoints)
      enemyValue += Math.max(0, enemy.hitpoints)
    }
    enemyMax = Math.max(1, enemyMax)
  }
  return (
    <div className="queue-combat-state queue-combat-state--combat">
      <div className="queue-combat-vitals" role="status" aria-label={t('app.queue.combatVitalsAria')}>
        <div className="queue-combat-vital queue-combat-vital--player">
          <i><b style={{ transform: `scaleX(${playerValue / playerMax})` }} /></i>
          <strong>
            <span>{t('app.queue.combatVitalSelf')}</span>
            <span><UnitNumber value={playerValue} /> / <UnitNumber value={playerMax} />{localeParens(`${Math.round(playerValue / playerMax * 100)}%`)}</span>
          </strong>
        </div>
        <div className="queue-combat-vital queue-combat-vital--enemy">
          <i><b style={{ transform: `scaleX(${enemyValue / enemyMax})` }} /></i>
          <strong>
            <span>{t('app.queue.combatVitalEnemy')}</span>
            <span><UnitNumber value={enemyValue} /> / <UnitNumber value={enemyMax} />{localeParens(`${Math.round(enemyValue / enemyMax * 100)}%`)}</span>
          </strong>
        </div>
      </div>
    </div>
  )
})

/**
 * 当前正在执行的行动卡片（支持出场/入场平滑过渡动画）
 */
const CurrentActionCard = memo(function CurrentActionCard({ entry, departing = false, onStop }: { entry: QueueEntry; departing?: boolean; onStop?: () => void }): React.JSX.Element {
  const t = useT()
  const worldMapId = useGameStore(state => state.world.mapId)
  const worldNodeId = useGameStore(state => state.world.nodeId)
  const worldLocationName = useGameStore(state => state.world.locationName)
  const worldAnchor = useMemo(
    () => ({ mapId: worldMapId, nodeId: worldNodeId, locationName: worldLocationName }),
    [worldLocationName, worldMapId, worldNodeId],
  )
  const maps = useGameStore(state => state.maps)
  const queuePaused = useGameStore(state => state.queue.paused)
  const requiredSpiritStone = entry.parameters?.spiritStone && entry.parameters.spiritStone > 0
    ? entry.parameters.spiritStone
    : 0
  // 细粒度布尔订阅：仅当灵石余额跨越注灵门槛时才触发顶栏重渲染，避免背包常规波动开销。
  const spiritStoneInsufficient = useGameStore(state =>
    requiredSpiritStone > 0 && getItemAmount(state.inventory, 'currency.spirit-stone') < requiredSpiritStone)
  const isCombatExpedition = entry.type === 'combat'
  const isDungeonEntry = entry.executionKind === 'dungeon' || Boolean(entry.expedition?.dungeonId)
  const dungeonDiffMeta = isDungeonEntry ? getDungeonDifficultyMeta(entry.expedition?.difficulty ?? entry.difficulty ?? 0) : null
  const combatTierLabel = resolveCombatTierLabel(entry)
  const phaseLabel = isCombatExpedition
    ? getCombatPhaseLabel(entry.expedition?.phase, t)
    : entry.executionKind === 'travel'
    ? t('app.queue.phaseTravel')
    : entry.expedition?.phase === 'initial-search' || entry.expedition?.phase === 'search'
      ? t('app.queue.phasePrepare')
      : entry.expedition?.phase === 'combat'
        ? t('app.queue.phaseEngage')
        : t('app.queue.phaseProgress')
  return (
    <div
      aria-hidden={departing || undefined}
      className={`qc-current${entry.status === 'blocked' ? ' is-blocked' : ''}${departing ? ' qc-current--departing' : ' qc-current--entering'}`}
      data-entry-id={entry.entryId}
    >
      <span className={`item-glyph qc-glyph tone-${ACTION_TAB_META[entry.type].accent}`} aria-hidden="true">
        <Icon name={entry.type} />
      </span>
      <div className="qc-main">
        <div className="qc-title">
          <strong>{resolveQueueEntryName(entry, undefined, worldAnchor, maps)}</strong>
          {combatTierLabel && (
            <span className="combat-tier-tag">{combatTierLabel}</span>
          )}
          {dungeonDiffMeta && (
            <span className={`dungeon-diff-pill dungeon-diff-tone--${dungeonDiffMeta.styleTone}`}>
              {t(`combat.dungeon.difficulty.${dungeonDiffMeta.key}`)}
            </span>
          )}
          {isDungeonEntry && entry.expedition && (
            <span className="badge">
              {t('app.queue.dungeonWaveBadge', {
                wave: entry.expedition.waveNumber ?? 1,
                total: entry.expedition.dungeonTotalWaves ?? 10,
              })}
            </span>
          )}
          <CurrentActionRepeatsLabel departing={departing} entry={entry} queuePaused={queuePaused} />
          {(entry.status === 'blocked' || phaseLabel) && (
            <span className={entry.status === 'blocked' ? 'badge badge-danger' : 'badge'}>
              {entry.status === 'blocked' ? t('app.queue.blocked') : phaseLabel}
            </span>
          )}
          {queuePaused && <span className="badge">{t('app.queue.paused')}</span>}
          {entry.pvpEnabled && <span className="badge badge-duel">{t('app.queue.duelBadge')}</span>}
          {requiredSpiritStone > 0 && (
            <span
              className={`badge badge-spirit-stone${spiritStoneInsufficient ? ' is-insufficient' : ''}`}
              title={spiritStoneInsufficient ? t('app.action.bonusSpiritStoneInsufficientDesc', { cost: requiredSpiritStone }) : undefined}
            >
              <ItemIcon className="badge-item-icon" itemId="currency.spirit-stone" />
              {spiritStoneInsufficient
                ? t('app.action.spiritStoneBadgeInsufficient', { count: requiredSpiritStone })
                : t('app.action.spiritStoneBadge', { count: requiredSpiritStone })}
            </span>
          )}
        </div>
        {isCombatExpedition
          ? <CombatActionProgress entry={entry} />
          : entry.expedition
            ? <ExpeditionActionProgress entry={entry} />
            : <SmoothProgressBar entry={entry} />}
      </div>
      {/* 右上角常驻停止钮：直接复用队列移除确认链，无需展开列表或进详情 */}
      {onStop && (
        <button
          aria-label={t('app.queue.stopAria')}
          className="qc-stop danger"
          onClick={onStop}
          title={t('app.queue.stopTitle')}
          type="button"
        >{t('app.queue.stop')}</button>
      )}
    </div>
  )
})

/**
 * 队列中当前行动展示区（支持切换动画）
 */
const QueueCurrentStage = memo(function QueueCurrentStage({ entry, onStop }: { entry?: QueueEntry; onStop?: () => void }): React.JSX.Element {
  const t = useT()
  const previousRef = useRef<QueueEntry | undefined>(entry)
  const exitTimerRef = useRef<number | undefined>(undefined)
  const [departing, setDeparting] = useState<QueueEntry | null>(null)

  useLayoutEffect(() => {
    const previous = previousRef.current
    if (previous && previous.entryId !== entry?.entryId) {
      setDeparting(previous)
      if (exitTimerRef.current !== undefined) window.clearTimeout(exitTimerRef.current)
      exitTimerRef.current = window.setTimeout(() => setDeparting(null), 190)
    }
    previousRef.current = entry
  }, [entry])

  useEffect(() => () => {
    if (exitTimerRef.current !== undefined) window.clearTimeout(exitTimerRef.current)
  }, [])

  return (
    <div className="qc-current-stage">
      {entry ? <CurrentActionCard entry={entry} key={entry.entryId} onStop={onStop} /> : <div className="qc-current qc-idle">{t('app.queue.idle')}</div>}
      {departing && <CurrentActionCard departing entry={departing} key={`departing-${departing.entryId}`} />}
    </div>
  )
})

const FROZEN_QUEUE_CENTER_WORLD = useGameStore.getState().world
const EMPTY_QUEUE_CENTER_ACTIONS: readonly ActionDefinition[] = []
const EMPTY_QUEUE_CENTER_DUNGEONS: readonly { dungeonId: string; nodeId: string }[] = []

/**
 * 顶部行动队列总控中心组件（展示当前行动、后续队列预览、循环开关与展开下拉抽屉）
 */
const QueueCenter = memo(function QueueCenter(): React.JSX.Element {
  const t = useT()
  const queue = useGameStore(state => state.queue)
  const [open, setOpen] = useState(false)
  const needsWorldContext = open || queue.entries.some(entry => entry.executionKind === 'travel' || entry.actionId === 'world.travel')
  const world = useGameStore(needsWorldContext ? state => state.world : () => FROZEN_QUEUE_CENTER_WORLD)
  const maps = useGameStore(state => state.maps)
  // 仅展开队列抽屉时订阅行动/秘境目录与灵石余额，收起态零额外重渲染开销
  const actions = useGameStore(open ? state => state.actions : () => EMPTY_QUEUE_CENTER_ACTIONS)
  const dungeons = useGameStore(open ? state => state.dungeons : () => EMPTY_QUEUE_CENTER_DUNGEONS)
  const spiritStoneBalance = useGameStore(open
    ? state => getItemAmount(state.inventory, 'currency.spirit-stone')
    : () => Number.POSITIVE_INFINITY)
  const actionById = useMemo(
    () => new Map(actions.map(action => [action.id, action])),
    [actions],
  )
  const dungeonNodeById = useMemo(
    () => new Map(dungeons.map(dungeon => [dungeon.dungeonId, dungeon.nodeId])),
    [dungeons],
  )
  // 组队讨伐伪行动（§21.13）：徽标成员数取自队伍活跃会话，会话可能先于快照到达
  const partyMemberCount = useSocialStore(state => state.party?.activeSession?.memberIds.length ?? 0)
  const [pendingRemoval, setPendingRemoval] = useState<QueueEntry | null>(null)
  const [pendingClearAll, setPendingClearAll] = useState(false)
  const [pendingQuitSession, setPendingQuitSession] = useState<string | null>(null)
  const activeSessionId = useSocialStore(state => state.party?.activeSession?.sessionId)
  const unreadyParty = useSocialStore(state => state.unreadyParty)
  const current = queue.entries[0]
  const upcoming = queue.entries.slice(1, 3)
  // 主行动卡停止钮与队列列表移除共用同一确认弹窗：确认后 action.remove 移除队首即停止。
  // 组队讨伐伪行动不受 action.remove（服务端 IN_PARTY_EXPEDITION 拒绝）：「停止」语义 = 取消参战，
  // 经散场确认派发 party.unready；散场后挂起的个人队首行动由服务端自动恢复续跑（§21.13）。
  const requestStopCurrent = useCallback(() => {
    if (!current) return
    if (hasActionParticipation(current)) {
      setPendingQuitSession(current.participation?.sessionId ?? null)
      return
    }
    setPendingRemoval(current)
  }, [current])

  useEffect(() => {
    if (!open) return undefined
    const escToken = pushEscPopover()
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposingKeyEvent(event) || event.defaultPrevented) return
      if (hasOpenModalLayer() || !isTopEscPopover(escToken)) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setOpen(false)
    }
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      popEscPopover(escToken)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open])

  useEffect(() => {
    if (queue.entries.length === 0) {
      setOpen(false)
      setPendingClearAll(false)
      setPendingRemoval(null)
      return
    }
    setPendingRemoval(prev =>
      prev && queue.entries.some(entry => entry.entryId === prev.entryId) ? prev : null,
    )
  }, [queue.entries])

  return (
    <div className="queue-center">
      <QueueCurrentStage entry={current} onStop={current ? requestStopCurrent : undefined} />

      <div className="qc-upcoming" aria-label={t('app.queue.upcomingAria')}>
        {upcoming.map(entry => {
          const combatTierLabel = resolveCombatTierLabel(entry)
          return (
            <FloatingTooltip
              displayContents
              key={entry.entryId}
              placement="bottom"
              title={actionDescription(entry, undefined, world, maps)}
              tone="gold"
            >
              <div className="qc-next">
                <span className={`item-glyph tone-${ACTION_TAB_META[entry.type].accent}`} aria-hidden="true">
                  <Icon name={entry.type} />
                </span>
                <div className="qc-next-text">
                  <span className="qc-next-title">
                    <span className="qc-next-name">{resolveQueueEntryName(entry, undefined, world, maps)}</span>
                    {combatTierLabel && (
                      <span className="combat-tier-tag combat-tier-tag--compact">{combatTierLabel}</span>
                    )}
                  </span>
                  <span data-repeat-id={entry.entryId} className="qc-next-repeats">{formatRepeatsLabel(entry.remainingRepeats, t)}</span>
                </div>
              </div>
            </FloatingTooltip>
          )
        })}
      </div>

      <div className="qc-controls">
        <YuanshenButton Card={ActionCard} Detail={ActionModal} />
        <div className="qc-toggles">
          <FloatingTooltip displayContents placement="bottom" title={t('app.queue.loopTip')} tone="gold">
            <label className="loop-toggle">
              <input
                aria-label={t('app.queue.loop')}
                checked={queue.loopEnabled}
                onChange={event => gameClient.sendCommand('queue.configure', { loopEnabled: event.target.checked })}
                type="checkbox"
              />
              <span className="loop-toggle-icon" aria-hidden="true"><Icon name="loop" /></span>
              <span className="loop-toggle-text">{t('app.queue.loop')}</span>
            </label>
          </FloatingTooltip>
          <FloatingTooltip displayContents placement="bottom" title={t('app.queue.autoTravelTip')} tone="gold">
            <label className="loop-toggle">
              <input
                aria-label={t('app.queue.autoTravel')}
                checked={queue.autoTravelEnabled}
                onChange={event => gameClient.sendCommand('queue.configure', { autoTravelEnabled: event.target.checked })}
                type="checkbox"
              />
              <span className="loop-toggle-icon" aria-hidden="true"><Icon name="travel" /></span>
              <span className="loop-toggle-text">{t('app.queue.autoTravel')}</span>
            </label>
          </FloatingTooltip>
        </div>
        <button
          aria-expanded={open}
          className="qc-expand"
          disabled={queue.entries.length === 0}
          onClick={() => setOpen(value => !value)}
          type="button"
        >
          {t('app.queue.queueButton', { count: queue.entries.length, arrow: open ? '▴' : '▾' })}
        </button>
      </div>

      {open && (
        <>
          <button aria-label={t('app.queue.closeQueueAria')} className="queue-backdrop" onClick={() => setOpen(false)} type="button" />
          <ol className="queue-dropdown">
            {queue.entries.map((entry, index) => {
              const combatTierLabel = resolveCombatTierLabel(entry)
              return (
              <li
                className={`queue-entry${index === 0 ? ' active' : ''}${entry.status === 'blocked' ? ' blocked' : ''}`}
                key={entry.entryId}
              >
                <span className={`item-glyph tone-${ACTION_TAB_META[entry.type].accent}`} aria-hidden="true">
                  <Icon name={entry.type} />
                </span>
                <span className="queue-name">{resolveQueueEntryName(entry, undefined, world, maps)}</span>
                {combatTierLabel && (
                  <span className="combat-tier-tag">{combatTierLabel}</span>
                )}
                <QueueLocationPicker
                  action={actionById.get(entry.actionId) ?? null}
                  entry={entry}
                  fallbackDungeonNodeId={
                    entry.expedition?.dungeonId
                      ? (dungeonNodeById.get(entry.expedition.dungeonId) ?? null)
                      : entry.actionId.startsWith('dungeon.')
                        ? (dungeonNodeById.get(entry.actionId) ?? null)
                        : null
                  }
                  onSelectNode={nodeId => gameClient.sendCommand('queue.set_anchor', {
                    actionInstanceId: entry.entryId,
                    anchorNodeId: nodeId,
                  })}
                />
                {hasActionParticipation(entry) && (
                  <span className="badge badge-party">
                    {partyMemberCount > 0 ? t('social.session.badgeCount', { count: partyMemberCount }) : t('social.session.badge')}
                  </span>
                )}
                {Boolean(entry.parameters?.spiritStone && entry.parameters.spiritStone > 0) && (() => {
                  const reqStone = entry.parameters!.spiritStone
                  const insufficient = spiritStoneBalance < reqStone
                  return (
                    <span
                      className={`badge badge-spirit-stone${insufficient ? ' is-insufficient' : ''}`}
                      title={insufficient ? t('app.action.bonusSpiritStoneInsufficientDesc', { cost: reqStone }) : undefined}
                    >
                      <ItemIcon className="badge-item-icon" itemId="currency.spirit-stone" />
                      {insufficient
                        ? t('app.action.spiritStoneBadgeInsufficient', { count: reqStone })
                        : t('app.action.spiritStoneBadge', { count: reqStone })}
                    </span>
                  )
                })()}
                <span data-repeat-id={entry.entryId} className="queue-repeats">{formatRepeatsLabel(entry.remainingRepeats, t)}</span>
                <div className="queue-actions">
                  <button
                    aria-label={t('app.queue.moveUpAria')}
                    disabled={index === 0 || hasActionParticipation(entry)}
                    onClick={() => gameClient.sendCommand('queue.move', { actionInstanceId: entry.entryId, direction: -1 })}
                    title={hasActionParticipation(entry) ? t('social.session.cancelHint') : t('app.queue.moveUpTitle')}
                    type="button"
                  >↑</button>
                  <button
                    aria-label={t('app.queue.moveDownAria')}
                    disabled={index === queue.entries.length - 1 || hasActionParticipation(entry)}
                    onClick={() => gameClient.sendCommand('queue.move', { actionInstanceId: entry.entryId, direction: 1 })}
                    title={hasActionParticipation(entry) ? t('social.session.cancelHint') : t('app.queue.moveDownTitle')}
                    type="button"
                  >↓</button>
                  <button
                    aria-label={t('app.queue.removeAria')}
                    className="queue-remove"
                    onClick={() => {
                      // 行动参与会话不走 action.remove：「移除」= 取消参战，经散场确认派发 party.unready
                      if (hasActionParticipation(entry)) {
                        setPendingQuitSession(entry.participation?.sessionId ?? null)
                        return
                      }
                      setPendingRemoval(entry)
                    }}
                    title={hasActionParticipation(entry) ? t('social.action.quitParticipation') : t('app.queue.removeTitle')}
                    type="button"
                  >×</button>
                </div>
              </li>
              )
            })}
            <li className="queue-footer">
              <button
                aria-label={queue.paused ? t('app.queue.resumeAria') : t('app.queue.pauseAria')}
                className={queue.paused ? 'is-paused' : undefined}
                onClick={() => gameClient.sendCommand('queue.configure', { paused: !queue.paused })}
                title={queue.paused ? t('app.queue.resumeTitle') : t('app.queue.pauseTitle')}
                type="button"
              >{queue.paused ? t('app.queue.resume') : t('app.queue.pause')}</button>
              <button
                aria-label={t('app.queue.clearAllAria')}
                className="danger"
                onClick={() => setPendingClearAll(true)}
                type="button"
              >{t('app.queue.clearAll')}</button>
            </li>
          </ol>
        </>
      )}
      <ConfirmDialog
        confirmLabel={t('app.queue.removeConfirmBtn')}
        danger
        description={pendingRemoval?.expedition?.poJing ? t('insight.poJing.noRefund') : pendingRemoval ? t('app.queue.removeConfirmDesc', { name: resolveQueueEntryName(pendingRemoval, undefined, world, maps) }) : ''}
        onClose={() => setPendingRemoval(null)}
        onConfirm={() => {
          if (pendingRemoval) gameClient.sendCommand('action.remove', { actionInstanceId: pendingRemoval.entryId })
        }}
        open={pendingRemoval !== null}
        title={t('app.queue.removeConfirmTitle')}
      />
      <ConfirmDialog
        confirmLabel={t('app.queue.clearAllConfirmBtn')}
        danger
        description={t('app.queue.clearAllConfirmDesc', { count: queue.entries.length })}
        onClose={() => setPendingClearAll(false)}
        onConfirm={() => {
          if (pendingClearAll) gameClient.sendCommand('queue.clear', {})
        }}
        open={pendingClearAll}
        title={t('app.queue.clearAllConfirmTitle')}
      />
      <ConfirmDialog
        danger
        description={t('social.confirm.quitSessionDesc')}
        onClose={() => setPendingQuitSession(null)}
        onConfirm={() => { if (pendingQuitSession) unreadyParty(pendingQuitSession) }}
        open={pendingQuitSession !== null && pendingQuitSession === activeSessionId}
        title={t('social.confirm.quitSessionTitle')}
      />
    </div>
  )
})

/**
 * 秘境体力胶囊：独立 1 秒刷新推算懒恢复倒计时，悬停（竖屏历练页同步支持点击）展示恢复速率与回满剩余时间。
 * - variant="topbar"：收纳于顶栏右上角可展开工具菜单中，横竖屏展开后均可点击跳转「历练」页。
 * - variant="panel"：竖屏「历练」页标题栏右侧展示胶囊，避免在竖屏挤压顶栏第一行布局。
 */
const TiliBadge = memo(function TiliBadge({
  variant,
  active = true,
}: {
  variant: 'topbar' | 'panel'
  active?: boolean
}): React.JSX.Element {
  const t = useT()
  const documentVisible = useDocumentVisible()
  const tiliValue = useGameStore(state => state.stats.tiliValue)
  const tiliUpdatedAt = useGameStore(state => state.stats.tiliUpdatedAtUnixSeconds)
  const tiliFallback = useGameStore(state => state.stats.tiliCurrent)
  const setActiveTab = useUiStore(state => state.setActiveTab)
  const [nowSec, setNowSec] = useState<number>(() => {
    const s = useGameStore.getState()
    return Math.floor((s.serverTimeUnixMilliseconds + Math.max(0, performance.now() - s.lastSyncPerformanceTime)) / 1000)
  })

  const energy = useMemo(
    () => computeDungeonEnergy(tiliValue, tiliUpdatedAt, nowSec, tiliFallback),
    [tiliValue, tiliUpdatedAt, nowSec, tiliFallback],
  )
  const isFull = energy.current >= energy.max
  const isLow = energy.current < 30

  useEffect(() => {
    if (!active || !documentVisible) return undefined
    let timer: number | undefined
    const syncNow = () => {
      const s = useGameStore.getState()
      const estimatedMs = s.serverTimeUnixMilliseconds + Math.max(0, performance.now() - s.lastSyncPerformanceTime)
      const nextNowSec = Math.floor(estimatedMs / 1000)
      setNowSec(nextNowSec)
      if (computeDungeonEnergy(tiliValue, tiliUpdatedAt, nextNowSec, tiliFallback).current >= energy.max) {
        if (timer !== undefined) {
          window.clearInterval(timer)
          timer = undefined
        }
        return true
      }
      return false
    }
    if (syncNow()) {
      return undefined
    }
    timer = window.setInterval(syncNow, 1000)
    return () => {
      if (timer !== undefined) window.clearInterval(timer)
    }
  }, [active, documentVisible, tiliValue, tiliUpdatedAt, tiliFallback, energy.max])

  const tooltip = (
    <div className="topbar-tili-tooltip">
      <div className="topbar-tili-tooltip-head">
        <span>{t('app.topbar.tiliTitle')}</span>
        <strong>{t('app.topbar.tiliValue', { current: energy.current, max: energy.max })}</strong>
      </div>
      <div className="topbar-tili-tooltip-row">{t('app.topbar.tiliRecoveryRate')}</div>
      {isFull ? (
        <div className="topbar-tili-tooltip-row">{t('app.topbar.tiliFull')}</div>
      ) : (
        <>
          <div className="topbar-tili-tooltip-row">
            {t('app.topbar.tiliNextRecovery', { time: formatRemainingSeconds(energy.nextRecoverySeconds) })}
          </div>
          <div className="topbar-tili-tooltip-row">
            {t('app.topbar.tiliFullRecovery', { time: formatRemainingSeconds(energy.fullRecoverySeconds) })}
          </div>
        </>
      )}
      {variant === 'topbar' && (
        <div className="topbar-tili-tooltip-hint">{t('app.topbar.tiliClickHint')}</div>
      )}
    </div>
  )

  const stateClass = `${isFull ? ' is-full' : isLow ? ' is-low' : ''}`
  const badgeBody = (
    <>
      <Icon name="bolt" size={13} />
      <span>{energy.current}/{energy.max}</span>
    </>
  )

  return (
    <FloatingTooltip displayContents placement="bottom" title={tooltip} tone={isFull ? 'jade' : isLow ? 'danger' : 'gold'}>
      {variant === 'topbar' ? (
        <button
          aria-label={t('app.topbar.tiliAria', { current: energy.current, max: energy.max })}
          className={`topbar-tili-btn topbar-tili-btn--topbar${stateClass}`}
          onClick={() => setActiveTab('exploration')}
          type="button"
        >
          {badgeBody}
        </button>
      ) : (
        <span
          aria-label={t('app.topbar.tiliPanelAria', { current: energy.current, max: energy.max })}
          className={`topbar-tili-btn topbar-tili-btn--panel${stateClass}`}
          tabIndex={0}
        >
          {badgeBody}
        </span>
      )}
    </FloatingTooltip>
  )
})

/** 连接状态悬浮详情：仅在 Tooltip 展开时挂载订阅心跳延迟与在线分项，避免 ping 波动重绘整个顶栏 */
const ConnectionStatusTooltipContent = memo(function ConnectionStatusTooltipContent(): React.JSX.Element {
  const t = useT()
  const connection = useGameStore(state => state.connection)
  const latencyMs = useGameStore(state => state.latencyMs)
  const onlineCount = useGameStore(state => state.onlineCount)
  const offlineCount = useGameStore(state => state.offlineCount)
  const offlineIdleCount = useGameStore(state => state.offlineIdleCount)
  const connectionText = connection === 'online'
    ? t('app.topbar.connected')
    : connection === 'connecting'
      ? t('app.topbar.connecting')
      : connection === 'reconnecting'
        ? t('app.topbar.reconnecting')
        : t('app.topbar.offline')
  const latencyDisplay = connection !== 'online'
    ? connectionText
    : latencyMs !== null
      ? t('app.topbar.latency', { ms: latencyMs })
      : '-'
  return (
    <div className="connection-status-tooltip">
      <div className="connection-status-tooltip-row">
        <span className="connection-status-tooltip-label">{t('app.topbar.latencyLabel')}</span>
        <strong className="connection-status-tooltip-value">{latencyDisplay}</strong>
      </div>
      <div className="connection-status-tooltip-row">
        <span className="connection-status-tooltip-label">{t('app.topbar.onlineCountLabel')}</span>
        <strong className="connection-status-tooltip-value connection-status-tooltip-value--online">
          {onlineCount !== null ? t('app.topbar.countPerson', { count: onlineCount }) : '-'}
        </strong>
      </div>
      <div className="connection-status-tooltip-row">
        <span className="connection-status-tooltip-label">{t('app.topbar.offlineIdleCountLabel')}</span>
        <strong className="connection-status-tooltip-value connection-status-tooltip-value--idle">
          {offlineIdleCount !== null ? t('app.topbar.countPerson', { count: offlineIdleCount }) : '-'}
        </strong>
      </div>
      <div className="connection-status-tooltip-row">
        <span className="connection-status-tooltip-label">{t('app.topbar.offlineCountLabel')}</span>
        <strong className="connection-status-tooltip-value connection-status-tooltip-value--offline">
          {offlineCount !== null ? t('app.topbar.countPerson', { count: offlineCount }) : '-'}
        </strong>
      </div>
    </div>
  )
})

/** 累计总修为悬浮详情：仅在悬停修为条时订阅 lifetimeExperience，避免满修挂机期间顶栏逐拍重绘 */
const LifetimeSpiritTooltipContent = memo(function LifetimeSpiritTooltipContent(): React.JSX.Element {
  const t = useT()
  const lifetimeExperience = useGameStore(state => state.stats.lifetimeExperience)
  return (
    <div className="unit-number-tooltip-inline">
      <span className="unit-number-tooltip-label">{t('app.topbar.totalSpirit')}</span>
      <strong className="unit-number-tooltip-split">{formatChineseSplitNumber(lifetimeExperience ?? 0)}</strong>
    </div>
  )
})

/**
 * 客户端全局顶栏组件（包含道号、境界徽章、修为进度条与队列控制中心）
 */
const TopBar = memo(function TopBar(): React.JSX.Element {
  const t = useT()
  const name = useGameStore(state => state.name)
  const zongmenPrefix = useZongmenStore(state => state.zongmen?.prefix)
  const experience = useGameStore(state => state.stats.experience)
  const realmLevel = useGameStore(state => state.stats.realmLevel)
  const expToNextLinggen = useGameStore(state => state.stats.expToNextLinggen)
  const connection = useGameStore(state => state.connection)
  const presenceTotal = useGameStore(state =>
    state.connection === 'online' && state.onlineCount !== null && state.offlineIdleCount !== null
      ? state.onlineCount + state.offlineIdleCount
      : null,
  )
  const setActiveTab = useUiStore(state => state.setActiveTab)
  // 入天门后本层瓶颈含灵根乘区（总纲 §7.7.5.1），进度条与徽章统一取服务端权威 expToNextLinggen。
  const expToNextCap = serverExpToNextCap(expToNextLinggen, realmLevel)
  const realmProgress = useMemo(
    () => calculateRealmProgress(experience ?? 0, realmLevel, expToNextCap),
    [realmLevel, experience, expToNextCap],
  )
  const realmInfo = useMemo(
    () => calculateRealmInfo(experience ?? 0, realmLevel, expToNextCap),
    [realmLevel, experience, expToNextCap, t],
  )
  const progressDisplay = formatProgressText(realmProgress.currentLayerExp, realmProgress.expToNext, {
    completedText: t('app.topbar.ascendedComplete'),
    percentDecimals: 0,
  })

  return (
    <header className="topbar">
      <div
        aria-label={t('app.topbar.insightAria')}
        className="player-block"
        onClick={() => setActiveTab('insight')}
        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setActiveTab('insight') }}
        role="button"
        tabIndex={0}
      >
        <div className="player-info">
          <div className="player-line">
            <strong className="player-name">{zongmenPrefix ? `[${zongmenPrefix}] ${name}` : name}</strong>
            <RealmBadge realmInfo={realmInfo} />
            <FloatingTooltip placement="bottom" title={<ConnectionStatusTooltipContent />} tone={connection === 'online' ? 'jade' : 'danger'}>
              <span className="connection-dot-wrap">
                <span
                  className={`connection-dot connection-dot--${connection}`}
                  onMouseEnter={() => gameClient.pingNow()}
                />
                {presenceTotal !== null && (
                  <span className="presence-total">{presenceTotal}</span>
                )}
              </span>
            </FloatingTooltip>
          </div>
          <FloatingTooltip
            placement="bottom"
            title={<LifetimeSpiritTooltipContent />}
            tone="qi"
          >
            <div className="realm-progress">
              <i style={{ width: `${realmInfo.layerProgress}%` }} />
              <span>{progressDisplay}</span>
            </div>
          </FloatingTooltip>
        </div>
      </div>
      <QueueCenter />
      <TopbarActionsMenu>
        {expanded => (
          <>
            <TiliBadge active={expanded} variant="topbar" />
            <TopbarCommunityLinks />
            <FloatingTooltip placement="bottom" title={t('app.settings.idleModeEnterBtn')} tone="gold">
              <button
                aria-label={t('app.settings.idleModeEnterBtn')}
                className="topbar-link-btn"
                onClick={() => useUiStore.getState().setIdleModeOpen(true)}
                type="button"
              >
                <svg
                  aria-hidden="true"
                  fill="none"
                  height="18"
                  stroke="currentColor"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="1.7"
                  viewBox="0 0 24 24"
                  width="18"
                >
                  <rect height="14" rx="2" width="18" x="3" y="5" />
                  <path d="m7 10 3 2-3 2" />
                  <path d="M12.5 14h4.5" />
                </svg>
              </button>
            </FloatingTooltip>
            <TopbarMailButton />
            <TaijiToggle />
          </>
        )}
      </TopbarActionsMenu>
    </header>
  )
})

/** 技艺二级导航固定项：顺序与图标同技艺页签（采集/挖掘无技艺页签入口，不入导航）；
 * tone 与内视技艺 Tab 的分色一致，经验条与等级数字共用同一修仙色调。 */
const CRAFTING_NAV_MODES: ReadonlyArray<{ id: CraftingMode; icon: IconName; tone: PillTone }> = [
  { id: 'alchemy', icon: 'alchemy', tone: 'emerald' },
  { id: 'forging', icon: 'forging', tone: 'crimson' },
  { id: 'talisman', icon: 'talisman', tone: 'amber' },
  { id: 'formation', icon: 'formation', tone: 'purple' },
  { id: 'enhancement', icon: 'enhancement', tone: 'gold' },
]

const CRAFTING_FLOATING_TONE_MAP: Record<string, FloatingTone> = {
  emerald: 'jade',
  crimson: 'danger',
  amber: 'gold',
  violet: 'purple',
  gold: 'gold',
  jade: 'jade',
  qi: 'qi',
}

/** 桌面端侧边栏「坊市」分组子页签（与竖屏 `mobileNav.ts` 保持同一顺序与边界） */
const SIDEBAR_MARKET_TABS: readonly TabId[] = ['market', 'shop', 'auction']

/** 桌面端侧边栏「其他」分组子页签 */
const SIDEBAR_OTHER_TABS: readonly TabId[] = ['codex', 'numbers', 'checkin', 'leaderboard', 'changelog', 'help']

interface SidebarTabGroupProps {
  activeTab: TabId | null
  expanded: boolean
  icon: IconName
  label: string
  tabs: readonly TabId[]
  groupRedDot?: boolean
  tabRedDot?: (tab: TabId) => boolean
  onActivateGroup: () => void
  onSelectTab: (tab: TabId) => void
  onToggleExpanded: () => void
}

/** 桌面端侧边栏通用可折叠页签分组（用于「坊市」「其他」等含直达 Tab 的二级收拢入口） */
const SidebarTabGroup = memo(function SidebarTabGroup({
  activeTab,
  expanded,
  icon,
  label,
  tabs,
  groupRedDot = false,
  tabRedDot,
  onActivateGroup,
  onSelectTab,
  onToggleExpanded,
}: SidebarTabGroupProps): React.JSX.Element {
  const t = useT()
  const isActive = activeTab !== null && tabs.includes(activeTab)
  return (
    <div className="nav-group">
      <button
        aria-expanded={expanded}
        className={`nav-item nav-item--collapsible${isActive ? ' active' : ''}`}
        onClick={() => {
          if (!isActive) onActivateGroup()
          else onToggleExpanded()
        }}
        type="button"
      >
        <span className="nav-glyph" aria-hidden="true"><Icon name={icon} /></span>
        <span className="nav-text">
          <span className="nav-label">{label}</span>
        </span>
        {groupRedDot && !expanded && (
          <span aria-label={t('app.checkin.redDotTooltip')} className="nav-group-dot" />
        )}
        <span
          aria-hidden="true"
          className={`nav-chevron${expanded ? ' is-expanded' : ''}`}
          onClick={e => {
            e.stopPropagation()
            onToggleExpanded()
          }}
        >
          ›
        </span>
      </button>
      {expanded && (
        <div className="nav-sub-menu">
          {tabs.map(tab => (
            <button
              className={`nav-sub-item${activeTab === tab ? ' active' : ''}`}
              key={tab}
              onClick={() => onSelectTab(tab)}
              type="button"
            >
              <span className="nav-sub-main">
                <span className="nav-sub-glyph" aria-hidden="true"><Icon name={TAB_ICON[tab]} size={15} /></span>
                <span className="nav-sub-label">{t(`app.nav.${tab}`)}</span>
              </span>
              {tabRedDot?.(tab) && (
                <span aria-label={t('app.checkin.redDotTooltip')} className="nav-sub-dot" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  )
})

/**
 * 桌面端主侧边导航栏组件
 */
const Sidebar = memo(function Sidebar(): React.JSX.Element {
  const t = useT()
  const activeTab = useUiStore(state => state.activeTab)
  const setActiveTab = useUiStore(state => state.setActiveTab)
  const activateMobileNavGroup = useUiStore(state => state.activateMobileNavGroup)
  const marketNavExpanded = useUiStore(state => state.marketNavExpanded)
  const setMarketNavExpanded = useUiStore(state => state.setMarketNavExpanded)
  const socialSubTab = useUiStore(state => state.socialSubTab)
  const setSocialSubTab = useUiStore(state => state.setSocialSubTab)
  const socialNavExpanded = useUiStore(state => state.socialNavExpanded)
  const setSocialNavExpanded = useUiStore(state => state.setSocialNavExpanded)
  const craftingMode = useUiStore(state => state.craftingMode)
  const setCraftingMode = useUiStore(state => state.setCraftingMode)
  const craftingNavExpanded = useUiStore(state => state.craftingNavExpanded)
  const setCraftingNavExpanded = useUiStore(state => state.setCraftingNavExpanded)
  const otherNavExpanded = useUiStore(state => state.otherNavExpanded)
  const setOtherNavExpanded = useUiStore(state => state.setOtherNavExpanded)
  const checkinSummary = useCheckinStore(state => state.summary)
  const checkinStatus = useCheckinStore(state => state.status)
  const checkinCanClaim = hasCheckinRedDot(checkinSummary, checkinStatus)
  const marketNpcOfferCount = useMarketStore(state => state.npcOfferBadgeCount)
  const forumUnreadCount = useForumStore(state => state.unreadQuestionCount)

  // 技艺子菜单等级与经验进度：技艺经验随 combat 快照下发，等级按「修为曲线前 30 级线性削减」的技艺曲线导出（0 级起步）；
  // 满级（expToNext=0）时进度条恒显满格，悬浮气泡经验行改显「已臻化境」。
  const techniqueExperiences = useGameStore(state => (craftingNavExpanded ? state.combat?.techniqueExperiences : undefined))
  const techniqueStates = useMemo(() => {
    const states = {} as Record<CraftingMode, {
      level: number
      ratio: number
      maxed: boolean
      current: number
      max: number
      speedPercent: number
    }>
    for (const mode of CRAFTING_NAV_MODES) {
      const progress = calculateTechniqueProgress(techniqueExperiences?.[mode.id] ?? 0)
      states[mode.id] = {
        level: progress.level,
        ratio: progress.expToNext > 0 ? Math.min(100, (progress.currentLayerExp / progress.expToNext) * 100) : 100,
        maxed: progress.expToNext <= 0 && progress.level > 0,
        current: Math.floor(progress.currentLayerExp),
        max: Math.max(1, Math.floor(progress.expToNext)),
        speedPercent: progress.level * TECHNIQUE_SPEED_RATIO_PER_LEVEL * 100,
      }
    }
    return states
  }, [techniqueExperiences])

  return (
    <aside className="sidebar panel" aria-label={t('app.nav.sidebarAria')}>
      <nav className="sidebar-nav">
        <button
          className={`nav-item${activeTab === 'insight' ? ' active' : ''}`}
          onClick={() => setActiveTab('insight')}
          type="button"
        >
          <span className="nav-glyph" aria-hidden="true"><Icon name="insight" /></span>
          <span className="nav-text">
            <span className="nav-label">{t('app.nav.insight')}</span>
          </span>
        </button>
        <SidebarTabGroup
          activeTab={activeTab}
          expanded={marketNavExpanded}
          groupRedDot={marketNpcOfferCount > 0}
          icon="market"
          label={t('app.nav.marketGroup')}
          onActivateGroup={() => {
            activateMobileNavGroup('market')
            setMarketNavExpanded(true)
          }}
          onSelectTab={setActiveTab}
          onToggleExpanded={() => setMarketNavExpanded(expanded => !expanded)}
          tabRedDot={tab => tab === 'market' && marketNpcOfferCount > 0}
          tabs={SIDEBAR_MARKET_TABS}
        />
        <button
          className={`nav-item${activeTab === 'exploration' ? ' active' : ''}`}
          onClick={() => setActiveTab('exploration')}
          type="button"
        >
          <span className="nav-glyph" aria-hidden="true"><Icon name="exploration" /></span>
          <span className="nav-text">
            <span className="nav-label">{t('app.nav.exploration')}</span>
          </span>
        </button>

        {/* 技艺（可展开/折叠二级菜单：炼丹、炼器、符箓、阵法、强化） */}
        <div className="nav-group">
          <button
            className={`nav-item nav-item--collapsible${activeTab === 'crafting' ? ' active' : ''}`}
            onClick={() => {
              if (activeTab !== 'crafting') {
                setActiveTab('crafting')
                setCraftingNavExpanded(true)
              } else {
                setCraftingNavExpanded(expanded => !expanded)
              }
            }}
            type="button"
          >
            <span className="nav-glyph" aria-hidden="true"><Icon name="crafting" /></span>
            <span className="nav-text">
              <span className="nav-label">{t('app.nav.crafting')}</span>
            </span>
            <span
              className={`nav-chevron${craftingNavExpanded ? ' is-expanded' : ''}`}
              onClick={e => {
                e.stopPropagation()
                setCraftingNavExpanded(expanded => !expanded)
              }}
              aria-hidden="true"
            >
              ›
            </span>
          </button>
          {craftingNavExpanded && (
            <div className="nav-sub-menu">
              {CRAFTING_NAV_MODES.map(mode => {
                const state = techniqueStates[mode.id]
                const floatingTone = CRAFTING_FLOATING_TONE_MAP[mode.tone] ?? 'gold'
                const techniqueAsideCards = [
                  createProgressAsideCard({
                    id: `technique-progress-${mode.id}`,
                    mark: t('common.progressMark.technique'),
                    title: t('common.upgradeProgress'),
                    level: state.level,
                    currentExp: state.current,
                    maxExp: state.max,
                    maxed: state.maxed,
                    maxedLabel: t('app.crafting.navTooltipMaxed'),
                    tone: floatingTone,
                  }),
                ]
                const mainContent = (
                  <FloatingInfoCard
                    badge={t('app.crafting.navTooltipLevel', { level: state.level })}
                    badgeTone={floatingTone}
                    description={t(`insight.technique.${mode.id}Tooltip`)}
                    lines={[
                      <ValueText
                        key="speed"
                        text={t('app.crafting.navTooltipSpeed', {
                          value: formatNumber(state.speedPercent, { showDecimals: false }),
                        })}
                      />,
                    ]}
                    title={t(`app.crafting.${mode.id}`)}
                  />
                )
                return (
                  <FloatingPopover
                    asideCards={techniqueAsideCards}
                    closeDelay={120}
                    content={mainContent}
                    displayContents
                    gap={8}
                    interactive={false}
                    key={mode.id}
                    openDelay={60}
                    placement="right"
                    size="small"
                    trigger="hover"
                  >
                    <button
                      className={`nav-sub-item${activeTab === 'crafting' && craftingMode === mode.id ? ' active' : ''}`}
                      onClick={() => {
                        setActiveTab('crafting')
                        setCraftingMode(mode.id)
                      }}
                      type="button"
                    >
                      <span className="nav-sub-main">
                        <span className="nav-sub-glyph" aria-hidden="true"><StatGlyph glyph={mode.id} tone={mode.tone} size={16} /></span>
                        <span className="nav-sub-label">{t(`app.crafting.${mode.id}`)}</span>
                        <span className={`nav-sub-level underlined-value pill-tone--${mode.tone}`}>{state.level}</span>
                      </span>
                      <span aria-hidden="true" className={`nav-sub-progress pill-tone--${mode.tone}`}>
                        <i className="compound-stat-progress-fill" style={{ width: `${state.ratio}%` }} />
                      </span>
                    </button>
                  </FloatingPopover>
                )
              })}
            </div>
          )}
        </div>

        <button
          className={`nav-item${activeTab === 'map' ? ' active' : ''}`}
          data-tour="nav-map"
          onClick={() => setActiveTab('map')}
          type="button"
        >
          <span className="nav-glyph" aria-hidden="true"><Icon name="map" /></span>
          <span className="nav-text">
            <span className="nav-label">{t('app.nav.map')}</span>
          </span>
        </button>
        <button
          className={`nav-item${activeTab === 'combat' ? ' active' : ''}`}
          onClick={() => setActiveTab('combat')}
          type="button"
        >
          <span className="nav-glyph" aria-hidden="true"><Icon name="combat" /></span>
          <span className="nav-text">
            <span className="nav-label">{t('app.nav.combat')}</span>
          </span>
        </button>
        <div className="nav-group">
          <button className={`nav-item nav-item--collapsible${activeTab === 'social' ? ' active' : ''}`}
            aria-expanded={socialNavExpanded}
            onClick={() => {
              if (activeTab !== 'social') { setActiveTab('social'); setSocialNavExpanded(true) }
              else setSocialNavExpanded(expanded => !expanded)
            }} type="button">
            <span className="nav-glyph" aria-hidden="true"><Icon name="social" /></span>
            <span className="nav-text"><span className="nav-label">{t('app.nav.social')}</span></span>
            {forumUnreadCount > 0 && !socialNavExpanded && (
              <span aria-label={t('social.forum.unreadTooltip')} className="nav-red-dot" title={t('social.forum.unreadTooltip')} />
            )}
            <span className={`nav-chevron${socialNavExpanded ? ' is-expanded' : ''}`} aria-hidden="true">›</span>
          </button>
          {socialNavExpanded && <div className="nav-sub-menu">
            {SOCIAL_NAV_TABS.map(({ id: tab }) =>
              <button className={`nav-sub-item${activeTab === 'social' && socialSubTab === tab ? ' active' : ''}`}
                key={tab} onClick={() => { setActiveTab('social'); setSocialSubTab(tab) }} type="button">
                <span className="nav-label">{t(`social.sub.${tab}`)}</span>
                {tab === 'guide' && forumUnreadCount > 0 && (
                  <span aria-label={t('social.forum.unreadTooltip')} className="nav-red-dot" title={t('social.forum.unreadTooltip')} />
                )}
              </button>)}
          </div>}
        </div>
        <SidebarTabGroup
          activeTab={activeTab}
          expanded={otherNavExpanded}
          groupRedDot={checkinCanClaim}
          icon="more"
          label={t('app.nav.other')}
          onActivateGroup={() => {
            setActiveTab(SIDEBAR_OTHER_TABS[0])
            setOtherNavExpanded(true)
          }}
          onSelectTab={setActiveTab}
          onToggleExpanded={() => setOtherNavExpanded(expanded => !expanded)}
          tabRedDot={tab => tab === 'checkin' && checkinCanClaim}
          tabs={SIDEBAR_OTHER_TABS}
        />
      </nav>
      <div className="sidebar-footer">
        <button
          className={`nav-item${activeTab === 'records' ? ' active' : ''}`}
          onClick={() => setActiveTab('records')}
          type="button"
        >
          <span className="nav-glyph" aria-hidden="true"><Icon name="log" /></span>
          <span className="nav-text">
            <span className="nav-label">{t('app.nav.records')}</span>
          </span>
        </button>
        <button
          className={`nav-item${activeTab === 'settings' ? ' active' : ''}`}
          onClick={() => setActiveTab('settings')}
          type="button"
        >
          <span className="nav-glyph" aria-hidden="true"><Icon name="settings" /></span>
          <span className="nav-text">
            <span className="nav-label">{t('app.nav.settings')}</span>
          </span>
        </button>
      </div>
    </aside>
  )
})

/** 炼丹页顶部子选项卡配置（id 对应 uiStore 的 AlchemySubTab，labelKey 为 i18n 键） */
const ALCHEMY_SUB_TABS: ReadonlyArray<{ id: AlchemySubTab; labelKey: 'alchemyExtraction' | 'alchemyCultivation' | 'alchemyCombat' }> = [
  { id: 'extraction', labelKey: 'alchemyExtraction' },
  { id: 'cultivation', labelKey: 'alchemyCultivation' },
  { id: 'combat', labelKey: 'alchemyCombat' },
]

/** 炼器页顶部子选项卡配置（精炼 + 六大装备部位 + 奇物/法宝/技艺工具分组） */
const FORGING_SUB_TABS: ReadonlyArray<{ id: ForgingSubTab; labelKey: 'forgeRefining' | 'forgeWeapon' | 'forgeOffHand' | 'forgeHead' | 'forgeArmor' | 'forgeLegs' | 'forgeTrinket' | 'forgeQiwu' | 'forgeFabao' | 'forgeTechnique' }> = [
  { id: 'refining', labelKey: 'forgeRefining' },
  { id: 'weapon', labelKey: 'forgeWeapon' },
  { id: 'off-hand', labelKey: 'forgeOffHand' },
  { id: 'head', labelKey: 'forgeHead' },
  { id: 'armor', labelKey: 'forgeArmor' },
  { id: 'legs', labelKey: 'forgeLegs' },
  { id: 'trinket', labelKey: 'forgeTrinket' },
  { id: 'qiwu', labelKey: 'forgeQiwu' },
  { id: 'fabao', labelKey: 'forgeFabao' },
  { id: 'technique', labelKey: 'forgeTechnique' },
]

/** 秘法页顶部功能子选项卡配置（强化 + 化灵 + 分解 + 转化） */
const ENHANCEMENT_SUB_TABS: ReadonlyArray<{ id: EnhancementSubTab; labelKey: 'enhance' | 'liquefy' | 'disassemble' | 'convert' }> = [
  { id: 'enhance', labelKey: 'enhance' },
  { id: 'liquefy', labelKey: 'liquefy' },
  { id: 'disassemble', labelKey: 'disassemble' },
  { id: 'convert', labelKey: 'convert' },
]

/**
 * 竖屏技艺模式切换栏（炼丹/炼器/符箓/阵法/强化）
 * 桌面端由侧边栏可折叠二级菜单承载；竖屏侧边栏整体隐藏，本栏作为底部导航「技艺」组的
 * 子行渲染（与「历练」「市集」「更多」组的子行同层同款），页面主体内不再重复出现。
 */
function selectTechniqueLevelsSignature(techniqueExperiences: Record<string, number> | undefined, ids: readonly string[]): string {
  let sig = ''
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]
    const lvl = calculateTechniqueProgress(techniqueExperiences?.[id] ?? 0).level
    sig += (i > 0 ? '|' : '') + id + ':' + lvl
  }
  return sig
}

function parseTechniqueLevelsSignature(sig: string): Record<string, number> {
  const map: Record<string, number> = {}
  if (!sig) return map
  for (const part of sig.split('|')) {
    const sep = part.indexOf(':')
    if (sep > 0) map[part.slice(0, sep)] = Number(part.slice(sep + 1)) || 0
  }
  return map
}

const CRAFTING_NAV_MODE_IDS = CRAFTING_NAV_MODES.map(m => m.id)

const CraftingModeTabs = memo(function CraftingModeTabs(): React.JSX.Element {
  const t = useT()
  const craftingMode = useUiStore(state => state.craftingMode)
  const setCraftingMode = useUiStore(state => state.setCraftingMode)
  const techLevelsSig = useGameStore(state => selectTechniqueLevelsSignature(state.combat?.techniqueExperiences, CRAFTING_NAV_MODE_IDS))
  const techLevels = useMemo(() => parseTechniqueLevelsSignature(techLevelsSig), [techLevelsSig])
  return (
    <div aria-label={t('app.nav.crafting')} className="bottom-sub-tabs bottom-sub-tabs--crafting" role="tablist">
      {CRAFTING_NAV_MODES.map(mode => {
        const level = techLevels[mode.id] ?? 0
        return (
          <button
            aria-selected={craftingMode === mode.id}
            className={`bottom-sub-tab-btn${craftingMode === mode.id ? ' active' : ''}`}
            key={mode.id}
            onClick={() => setCraftingMode(mode.id)}
            role="tab"
            type="button"
          >
            <span className="bottom-sub-tab-glyph" aria-hidden="true"><StatGlyph glyph={mode.id} tone={mode.tone} size={16} /></span>
            {/* 等级数字经 pill-tone 容器对子级 underlined-value 分色，与侧边栏技艺色一致 */}
            <span className={`bottom-sub-tab-text pill-tone--${mode.tone}`}>
              {t(`app.crafting.${mode.id}`)}
              <span className="bottom-sub-tab-level underlined-value">{level}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
})

/** 同道通用二级菜单项（桌面侧栏折叠子菜单与竖屏底部子行共用顺序与标识） */
const SOCIAL_NAV_TABS: ReadonlyArray<{ id: SocialSubTab; icon: IconName }> = [
  { id: 'party', icon: 'social' },
  { id: 'arena', icon: 'combat' },
  { id: 'doudizhu', icon: 'dice' },
  { id: 'zongmen', icon: 'gate' },
  { id: 'dongfu', icon: 'building' },
  { id: 'guide', icon: 'codex' },
  { id: 'invite', icon: 'chat' },
]

/**
 * 竖屏同道二级切换栏，与桌面共用 SOCIAL_NAV_TABS。
 * 桌面端由侧边栏可折叠二级菜单承载；竖屏侧边栏整体隐藏，本栏作为底部导航在激活「同道」页签时
 * 浮现于「更多」子行之上的子行渲染，页面主体内不再重复出现。
 */
const SocialSubTabs = memo(function SocialSubTabs({
  inviteBadge,
  forumUnreadBadge,
}: {
  inviteBadge: number
  forumUnreadBadge: number
}): React.JSX.Element {
  const t = useT()
  const socialSubTab = useUiStore(state => state.socialSubTab)
  const setSocialSubTab = useUiStore(state => state.setSocialSubTab)
  return (
    <div aria-label={t('social.subAria')} className="bottom-sub-tabs bottom-sub-tabs--social" role="tablist">
      {SOCIAL_NAV_TABS.map(tab => (
        <button
          aria-selected={socialSubTab === tab.id}
          className={`bottom-sub-tab-btn${socialSubTab === tab.id ? ' active' : ''}`}
          key={tab.id}
          onClick={() => setSocialSubTab(tab.id)}
          role="tab"
          type="button"
        >
          <span className="bottom-sub-tab-glyph" aria-hidden="true"><Icon name={tab.icon} /></span>
          <span className="bottom-sub-tab-text">{t(`social.sub.${tab.id}`)}</span>
          {tab.id === 'party' && inviteBadge > 0 && socialSubTab !== 'party' && (
            <span className="bottom-sub-tab-badge">{inviteBadge > 99 ? '99+' : inviteBadge}</span>
          )}
          {tab.id === 'guide' && forumUnreadBadge > 0 && (
            <span className="bottom-sub-tab-badge">{forumUnreadBadge > 99 ? '99+' : forumUnreadBadge}</span>
          )}
        </button>
      ))}
    </div>
  )
})

/**
 * 技艺页面（整合炼丹与炼器两大修仙工艺系统，支持二级模式切换与顶部多子选项卡）
 */
const CraftingPage = memo(function CraftingPage({ hidden }: { hidden: boolean }): React.JSX.Element {
  const t = useT()
  const [hasBeenVisible, setHasBeenVisible] = useState(!hidden)
  if (!hidden && !hasBeenVisible) setHasBeenVisible(true)
  const actions = useGameStoreWhenVisible(hidden, state => state.actions)
  const equipment = useGameStoreWhenVisible(hidden, state => state.equipment)
  const worldNodeId = useGameStoreWhenVisible(hidden, state => state.world.anchorNodeId ?? state.world.nodeId)
  const realmLevel = useGameStoreWhenVisible(hidden, state => state.stats.realmLevel) ?? 1
  const techLevelsSig = useGameStoreWhenVisible(hidden, state => selectTechniqueLevelsSignature(state.combat?.techniqueExperiences, TECHNIQUE_IDS))
  const techLevels = useMemo(() => parseTechniqueLevelsSignature(techLevelsSig ?? ''), [techLevelsSig])
  const craftingMode = useUiStore(state => state.craftingMode)
  const alchemySubTab = useUiStore(state => state.alchemySubTab)
  const setAlchemySubTab = useUiStore(state => state.setAlchemySubTab)
  const forgingSubTab = useUiStore(state => state.forgingSubTab)
  const setForgingSubTab = useUiStore(state => state.setForgingSubTab)
  const enhancementSubTab = useUiStore(state => state.enhancementSubTab)
  const setEnhancementSubTab = useUiStore(state => state.setEnhancementSubTab)

  const [selectedAction, setSelectedAction] = useState<ActionDefinition | null>(null)
  const closeModal = useCallback(() => setSelectedAction(null), [])
  useEffect(() => {
    if (hidden) setSelectedAction(null)
  }, [hidden])

  // 装备 ID -> 装备部位映射表
  const equipmentSlotMap = useMemo<Record<string, EquipmentSlot>>(() => {
    const map: Record<string, EquipmentSlot> = {}
    for (const eq of equipment) {
      map[eq.equipmentId] = eq.slot
    }
    return map
  }, [equipment])
  // 当前世界节点可执行的所有工艺类行动
  const availableActions = useMemo(() => actions.filter(action => (
    (action.type === 'alchemy' || action.id.startsWith('craft.') || action.id.startsWith('forge.') || action.id.startsWith('alchemy.'))
      && isActionAvailableAtNode(action, worldNodeId)
  )), [actions, worldNodeId])

  const itemCatalog = useGameStoreWhenVisible(hidden, state => state.items)
  const equipmentCatalog = useGameStoreWhenVisible(hidden, state => state.equipment)
  const encounters = useGameStoreWhenVisible(hidden, state => state.encounters)

  // 当前模式与当前子选项卡下的行动列表过滤与等级升序排列
  const filteredActions = useMemo(() => {
    let list: ActionDefinition[] = []
    if (craftingMode === 'talisman' || craftingMode === 'formation') {
      // 符箓/阵法制造行动复用 alchemy 行动类型，按 technique 归属独立页签展示
      list = availableActions.filter(a => a.technique === craftingMode)
    } else if (craftingMode === 'alchemy') {
      // 炼丹行动池严格限定 technique === 'alchemy'，杜绝锻造装备等其它技艺行动串入
      const pool = availableActions.filter(a => a.technique === 'alchemy' || a.id.startsWith('alchemy.') || a.id.startsWith('craft.extract-'))
      const isExtraction = (a: ActionDefinition) =>
        (a.id === 'craft.extract-herb-essence' ||
         a.id === 'craft.extract-banling-essence' ||
         a.id.startsWith('craft.extract-') ||
         a.id.includes('essence') ||
         a.id.includes('extract')) &&
        !a.id.startsWith('craft.refine-')

      const isCombatPill = (a: ActionDefinition) => {
        const yieldId = a.yields?.find(y => y.kind === 'item')?.id
        const item = yieldId ? itemCatalog.find(it => it.itemId === yieldId) : undefined
        if (item?.usableBars?.includes('combat')) return true
        return a.id.includes('zhixue') || a.id.includes('shunqi')
      }

      if (alchemySubTab === 'extraction') {
        // 提炼：草木精华、伴灵精华等纯药材提炼（排除锻造精炼）
        list = pool.filter(isExtraction)
      } else if (alchemySubTab === 'combat') {
        // 斗法药剂：止血散、顺气丸、生肌膏、凝气散、黄芽丹、合气丹等战时消耗品
        list = pool.filter(a => !isExtraction(a) && isCombatPill(a))
      } else {
        // 修炼与百艺：引气丹、通脉丹、逆命丹、定神香、青灵香、淬灵粉、固灵砂等
        list = pool.filter(a => !isExtraction(a) && !isCombatPill(a))
      }
    } else if (craftingMode === 'forging') {
      // 炼器：精炼、武器、头部、衣服、腿部、饰品、奇物、法宝、工具（严格限定 technique === 'forging'）
      const pool = availableActions.filter(a => a.technique === 'forging' || a.id.startsWith('forge.') || a.id.startsWith('craft.refine-'))
      if (forgingSubTab === 'refining') {
        // 精炼：百炼铁、桃木晶、赤铜精、灵松晶等锻造灵材精炼
        list = pool.filter(a =>
          a.id === 'forge.zongmen-lingpai' ||
          a.id === 'craft.refine-iron' ||
          a.id === 'craft.refine-peach-wood-crystal' ||
          a.id === 'craft.refine-copper' ||
          a.id === 'craft.refine-spirit-pine-crystal' ||
          a.id.startsWith('craft.refine-') ||
          (a.id.startsWith('craft.') && !a.id.startsWith('craft.extract-'))
        )
      } else if (forgingSubTab === 'fabao') {
        // 法宝配方：forge.fabao-* 产出物为法宝材料，不占装备槽位，需独立分组展示
        list = pool.filter(a => a.id.startsWith('forge.fabao-'))
      } else if (forgingSubTab === 'technique') {
        // 技艺工具配方：任一产出物在装备目录中命中 tool-* 专属槽位即归入本组
        list = pool.filter(a => (a.yields ?? []).some(yieldEntry =>
          yieldEntry.kind === 'item'
          && yieldEntry.id !== null
          && yieldEntry.id !== undefined
          && (equipmentSlotMap[yieldEntry.id]?.startsWith('tool-') ?? false)
        ))
      } else {
        list = pool.filter(a => {
          for (const yieldEntry of a.yields ?? []) {
            if (yieldEntry.kind !== 'item' || !yieldEntry.id) continue
            const slot = equipmentSlotMap[yieldEntry.id]
            if (slot === forgingSubTab) return true
          }
          if (forgingSubTab === 'weapon' && (a.id.includes('sword') || a.id.includes('blade') || a.id.includes('staff') || a.id.includes('zither'))) return true
          if (forgingSubTab === 'head' && (a.id.includes('scarf') || a.id.includes('helmet') || a.id.includes('crown'))) return true
          if (forgingSubTab === 'armor' && (a.id.includes('armor') || a.id.includes('robe') || a.id.includes('shirt'))) return true
          if (forgingSubTab === 'legs' && (a.id.includes('pants') || a.id.includes('greaves') || a.id.includes('skirt'))) return true
          if (forgingSubTab === 'trinket' && (a.id.includes('pendant') || a.id.includes('talisman') || a.id.includes('ring'))) return true
          return false
        })
      }
    }

    // 预计算候选行动真实等级，同时按图鉴解锁规则过滤：未解锁配方（等级 > 当前境界等级 且 等级 > 对应技艺等级）在制造面板彻底隐藏
    const actionLevelMap: Record<string, number> = {}
    const unlockedList: ActionDefinition[] = []
    for (const action of list) {
      const level = resolveActionLevel(action, itemCatalog, equipmentCatalog, encounters)
      const techLevel = action.technique ? (techLevels[action.technique] ?? 0) : 0
      if (isActionUnlocked(action, level, realmLevel, techLevel)) {
        actionLevelMap[action.id] = level
        unlockedList.push(action)
      }
    }
    // 严格按真实等级升序排序（低等级在前，高等级在后），等级相同时按 ID 稳定排列
    return unlockedList.sort((a, b) => {
      const levelA = actionLevelMap[a.id] ?? 1
      const levelB = actionLevelMap[b.id] ?? 1
      if (levelA !== levelB) return levelA - levelB
      return a.id.localeCompare(b.id)
    })
  }, [availableActions, craftingMode, alchemySubTab, forgingSubTab, equipmentSlotMap, itemCatalog, equipmentCatalog, encounters, realmLevel, techLevels])

  return (
    <section className="panel skill-page crafting-page" hidden={hidden}>
      <header className="panel-header crafting-page-header">
        {craftingMode === 'enhancement' ? (
          <div className="crafting-sub-tabs" role="tablist">
            {ENHANCEMENT_SUB_TABS.map(tab => (
              <button
                aria-selected={enhancementSubTab === tab.id}
                key={tab.id}
                className={`crafting-sub-tab-btn${enhancementSubTab === tab.id ? ' active' : ''}`}
                onClick={() => setEnhancementSubTab(tab.id)}
                role="tab"
                type="button"
              >
                {t(`app.secretArt.${tab.labelKey}`)}
              </button>
            ))}
          </div>
        ) : (
          <h2>{t(`app.crafting.${craftingMode}`)}</h2>
        )}

        {/* 顶部子选项卡（符箓/阵法模式无二级分类） */}
        {craftingMode === 'alchemy' && (
          <div className="crafting-sub-tabs" role="tablist">
            {ALCHEMY_SUB_TABS.map(tab => (
              <button
                aria-selected={alchemySubTab === tab.id}
                key={tab.id}
                className={`crafting-sub-tab-btn${alchemySubTab === tab.id ? ' active' : ''}`}
                onClick={() => setAlchemySubTab(tab.id)}
                role="tab"
                type="button"
              >
                {t(`app.crafting.${tab.labelKey}`)}
              </button>
            ))}
          </div>
        )}
        {craftingMode === 'forging' && (
          <div className="crafting-sub-tabs" role="tablist">
            {FORGING_SUB_TABS.map(tab => (
              <button
                aria-selected={forgingSubTab === tab.id}
                key={tab.id}
                className={`crafting-sub-tab-btn${forgingSubTab === tab.id ? ' active' : ''}`}
                onClick={() => setForgingSubTab(tab.id)}
                role="tab"
                type="button"
              >
                {t(`app.crafting.${tab.labelKey}`)}
              </button>
            ))}
          </div>
        )}
      </header>

      {hasBeenVisible && (
        <>
          {craftingMode === 'enhancement' ? (
            <EnhancementPage hidden={hidden} />
          ) : (
            <div className="action-cards">
              {filteredActions.map(action => <ActionCard action={action} hidden={hidden} key={action.id} onOpen={setSelectedAction} />)}
              {filteredActions.length === 0 && <p className="location-action-empty">{t('app.crafting.empty')}</p>}
            </div>
          )}
          <AutoUse bar={craftingMode} hidden={hidden} />
          {/* 技艺模式切换条由底部导航「技艺」组的子行承载（竖屏），页面内不再重复渲染 */}
          {selectedAction && <ActionModal action={selectedAction} onClose={closeModal} />}
        </>
      )}
    </section>
  )
})


/**
 * 自动消耗品槽位组选择与配置组件
 */
const AutoUseSlotGroup = memo(function AutoUseSlotGroup({
  bar,
  className = '',
  locked = false,
  hidden = false,
  hideLabel = false,
  label,
  labelHint,
  slotGroup = 'general',
}: {
  /** 物品栏域：历练/各制造技艺/战斗，决定本组槽位来源与物品准入 */
  bar: AutoUseBarType
  className?: string
  locked?: boolean
  /** 所属父页面是否处于隐藏态 */
  hidden?: boolean
  hideLabel?: boolean
  label: string
  /** 可选机制悬停说明：提供时在标签上启用 TermHint 浮窗提示 */
  labelHint?: string
  /** 栏位分组：仅战斗栏域区分 potion（药品栏）/general（通用栏） */
  slotGroup?: 'potion' | 'general'
}): React.JSX.Element {
  const t = useT()
  const allSlots = useGameStoreWhenVisible(hidden, state => state.queue.autoUseSlots[bar])
  // 战斗栏域槽位数组布局：0-2 药品栏，3-5 通用栏；其余栏域整段通用栏（历练 6 槽、技艺 3 槽）。
  const slotOffset = bar === 'combat' && slotGroup === 'general' ? 3 : 0
  const slots = allSlots.slice(slotOffset, slotOffset + (bar === 'combat' ? 3 : allSlots.length))
  const hasActiveContinuousSlot = slots.some(slot => (slot.remainingDurationSeconds ?? 0) > 0)
  const activeEntryClockKey = useGameStoreWhenVisible(
    hidden || !hasActiveContinuousSlot,
    state => {
      if (!hasActiveContinuousSlot) return ''
      const current = state.queue.entries[0]
      if (!current) return ''
      const definition = resolveActionDefinition(current.actionId)
      if (autoUseBarFor({ type: current.type, technique: definition?.technique ?? null }) !== bar) return ''
      return [
        current.entryId,
        current.actionId,
        current.type,
        current.status,
        bar === 'combat' ? (current.expedition?.phase ?? '') : current.progressSeconds,
        bar === 'combat' ? 0 : current.durationSeconds,
        current.remainingRepeats,
      ].join('\0')
    },
  )
  const activeEntry = useMemo<QueueEntry | null>(() => {
    if (!activeEntryClockKey) return null
    const [entryId, actionId, type, status, phaseOrProgress, durationRaw, repeatsRaw] =
      activeEntryClockKey.split('\0')
    return {
      entryId,
      actionId,
      actionName: '',
      type: type as QueueEntry['type'],
      status: status as QueueEntry['status'],
      progressSeconds: bar === 'combat' ? 0 : Number(phaseOrProgress) || 0,
      durationSeconds: Number(durationRaw) || 0,
      remainingRepeats: Number(repeatsRaw) || 0,
      completedRepeats: 0,
      pvpEnabled: false,
      difficulty: 0,
      expedition: bar === 'combat' && phaseOrProgress
        ? ({ phase: phaseOrProgress } as QueueEntry['expedition'])
        : undefined,
    }
  }, [activeEntryClockKey, bar])
  const activeAction = activeEntry ? resolveActionDefinition(activeEntry.actionId) ?? null : null
  const queuePaused = useGameStoreWhenVisible(hidden, state => state.queue.paused)
  const sustainedPoints = useGameStoreWhenVisible(hidden, state => bar === 'combat'
    ? undefined : resolveQiwu(state.combat?.equipment, state.equipment, state.stats.realmLevel ?? 1).consumableEffectPoints)
  // 消耗品冷却仅 combat 栏域槽位由服务端按双组下标定长下发（药品栏 0-2、通用栏 3-5）。
  const qiwuCooldownPoints = useGameStoreWhenVisible(hidden, state => bar === 'combat'
    ? resolveQiwu(state.combat?.equipment, state.equipment, state.stats.realmLevel ?? 1).consumableCooldownReductionPoints : 0) ?? 0
  const talismanPoints = useGameStoreWhenVisible(hidden, state => bar === 'combat' && state.combatAttributes?.traits?.includes('trait.fufaji')
    ? 400 * getTraitLevelScale(state.combatAttributes.traitLevels?.['trait.fufaji'] ?? 1) : 0) ?? 0
  const consumableCooldowns = useGameStoreWhenVisible(
    hidden,
    state => bar === 'combat' ? state.combatResources?.consumableCooldownMilliseconds : undefined,
  )
  const itemCatalog = useGameStoreWhenVisible(hidden, state => state.items)
  const isCombat = bar === 'combat'
  const consumableTriggers = useGameStoreWhenVisible(hidden, state => isCombat ? state.combat?.consumableTriggers : undefined)
  const combatAbilitySlots = useGameStoreWhenVisible(hidden, state => isCombat ? state.combat?.abilitySlots : undefined)
  const [picker, setPicker] = useState<{ index: number; anchor: HTMLElement } | null>(null)
  const [editingTriggerItemId, setEditingTriggerItemId] = useState<string | null>(null)
  useEffect(() => {
    if (hidden || locked) {
      setPicker(null)
      setEditingTriggerItemId(null)
    }
  }, [hidden, locked])
  const pickerOpen = !locked && picker !== null
  const pickerInventory = useGameStoreWhenVisible(
    hidden || !pickerOpen,
    state => (pickerOpen ? state.inventory : EMPTY_PICKER_INVENTORY),
  )
  const slotAmountsKey = useGameStoreWhenVisible(hidden, state =>
    slots.map(slot => (slot.itemId ? `${slot.itemId}:${itemAmount(state.inventory, slot.itemId)}` : '')).join('|'),
  )
  const slotAmountsMap = useMemo(() => {
    const map = new Map<string, number>()
    if (!slotAmountsKey) return map
    for (const part of slotAmountsKey.split('|')) {
      if (!part) continue
      const sep = part.lastIndexOf(':')
      if (sep > 0) map.set(part.slice(0, sep), Number(part.slice(sep + 1)) || 0)
    }
    return map
  }, [slotAmountsKey])

  const saveItemTriggers = useCallback((triggers: CombatTrigger[] | null) => {
    if (!editingTriggerItemId) return
    // 消耗品条件走 consumableTriggers 独立通道：键存在即覆盖配表默认，空数组 = 无条件恒可用。
    // 不得写 abilityTriggers（键必须是已习得功法，服务端会拒绝消耗品 ID）。
    sendLoadoutReplace({
      consumableTriggers: {
        ...(consumableTriggers ?? {}),
        [editingTriggerItemId]: triggers ?? [],
      },
    })
  }, [editingTriggerItemId, consumableTriggers])
  const resetItemTriggersDefault = useCallback(() => {
    if (!editingTriggerItemId) return
    const next = { ...(consumableTriggers ?? {}) }
    delete next[editingTriggerItemId]
    sendLoadoutReplace({ consumableTriggers: next })
  }, [editingTriggerItemId, consumableTriggers])
  const slottedTalismanIds = useMemo(() => new Set(
    isCombat
      ? (combatAbilitySlots ?? [])
          .map(s => s.abilityId)
          .filter((id): id is string => Boolean(id && id.startsWith('item.')))
      : [],
  ), [combatAbilitySlots, isCombat])
  const pickerItems = useMemo<ItemPickerEntry[]>(() => {
    if (!pickerOpen) return []
    return itemCatalog
      .filter(item => item.category === 'consumable' && item.usableBars.includes(bar) && itemAmount(pickerInventory, item.itemId) > 0
        && !slottedTalismanIds.has(item.itemId)
        // 药品栏只放药品类即时消耗品；通用栏任意适用自动消耗品皆可（手动消耗品不入栏）。
        && (slotGroup !== 'potion' || (item.subCategory === 'pill' && !item.isContinuous)))
      .map(item => ({
        itemId: item.itemId,
        name: item.name,
        description: item.description,
        category: resolveItemCategoryLabel(resolveItemSubCategory(item.itemId, item), t),
        tier: item.tier,
        amount: itemAmount(pickerInventory, item.itemId),
        definition: item,
      }))
  }, [pickerOpen, pickerInventory, itemCatalog, slottedTalismanIds, slotGroup, t, bar])

  const updateSlot = useCallback((index: number, itemId: string | null) => {
    gameClient.sendCommand('queue.auto_use.configure', {
      actionType: bar,
      slotIndex: index,
      itemId,
      quantity: 1,
      enabled: Boolean(itemId),
      group: slotGroup,
    })
  }, [slotGroup, bar])

  const pickerSlot = picker === null ? null : slots[picker.index] ?? null

  return (
    <section aria-label={label} className={`slot-group ${className}`.trim()}>
      {!hideLabel && (labelHint ? (
        <FloatingPopover
          closeDelay={80}
          content={<FloatingInfoCard description={labelHint} title={label} />}
          displayContents
          gap={6}
          interactive={false}
          openDelay={80}
          placement="top"
          size="small"
          trigger="hover"
        >
          <span className="slot-group-label slot-group-label--hint">{label}</span>
        </FloatingPopover>
      ) : (
        <span className="slot-group-label">{label}</span>
      ))}
      <div className="auto-use-slots">
        {slots.map((slot, index) => {
          const selectedDefinition = slot.itemId
            ? findItemInCatalog(itemCatalog, slot.itemId) ?? null
            : null
          const selectedItem = selectedDefinition ? {
            itemId: selectedDefinition.itemId,
            name: selectedDefinition.name,
            description: selectedDefinition.description,
            category: resolveItemCategoryLabel(resolveItemSubCategory(selectedDefinition.itemId, selectedDefinition), t),
            tier: selectedDefinition.tier,
            amount: slotAmountsMap.get(selectedDefinition.itemId) ?? 0,
            definition: selectedDefinition,
          } : null
          const cooldownMs = consumableCooldowns?.[slotOffset + index] ?? 0
          const itemTriggers = isCombat && slot.itemId
            ? (consumableTriggers?.[slot.itemId] ?? selectedDefinition?.triggers ?? [])
            : []
          const conditionCount = itemTriggers.length
          return (
            <div data-condition-id={slot.itemId} className={`auto-use-slot${picker?.index === index ? ' is-picking' : ''}`} key={index}>
              <ItemUseSlot
                action={activeAction}
                activeEntry={activeEntry}
                bar={bar}
                conditionCount={isCombat ? conditionCount : undefined}
                disabled={locked}
                cooldownOverlay={cooldownMs > 0 && selectedItem?.definition ? (
                  <AbilityCooldownOverlay
                    remainingMilliseconds={cooldownMs}
                    totalMilliseconds={consumableCooldown(consumableCooldown(selectedItem.definition.cooldownSeconds * 1000,
                      selectedItem.definition.subCategory === 'talisman' ? talismanPoints : 0), qiwuCooldownPoints)}
                  />
                ) : null}
                hidden={hidden}
                item={selectedItem}
                sustainedPoints={sustainedPoints}
                queuePaused={queuePaused}
                onCondition={!locked && isCombat && selectedItem ? () => setEditingTriggerItemId(selectedItem.itemId) : undefined}
                remainingDurationSeconds={slot.remainingDurationSeconds}
                totalDurationSeconds={selectedDefinition?.durationSeconds}
                onClick={event => {
                  // currentTarget 派发后会被 React 重置为 null，必须在 updater 外同步取值
                  const anchor = event.currentTarget
                  if (selectedDefinition && picker?.index !== index && slot.remainingDurationSeconds) {
                    const state = useGameStore.getState()
                    const elapsed = (performance.now() - (state.lastQueueSyncPerformanceTime ?? state.lastSyncPerformanceTime)) / 1000
                    const clock = resolveSustainedDurationClock(bar, selectedDefinition, activeAction, activeEntry, queuePaused, elapsed)
                    const used = clock.mode === 'action' ? Math.min(clock.durationSeconds, clock.progressAtSyncSeconds + clock.elapsedSinceSyncSeconds)
                      : clock.mode === 'combat' ? clock.elapsedSinceSyncSeconds : 0
                    hintDuration(selectedDefinition, slot.remainingDurationSeconds - used, anchor)
                  }
                  setPicker(prev => prev?.index === index ? null : { index, anchor })
                }}
              />
            </div>
          )
        })}
      </div>
      {(() => {
        const pickerItemTriggers = isCombat && pickerSlot?.itemId
          ? (consumableTriggers?.[pickerSlot.itemId] ?? findItemInCatalog(itemCatalog, pickerSlot.itemId)?.triggers ?? [])
          : []
        return (
          <ItemGridPicker
            anchor={picker?.anchor ?? null}
            onClose={() => {
              if (picker) dismissFloatingHint(picker.anchor)
              setPicker(null)
            }}
            onEditCondition={isCombat && pickerSlot?.itemId ? () => setEditingTriggerItemId(pickerSlot.itemId) : undefined}
            onSelect={itemId => {
              if (picker === null) return
              if (isCombat && itemId && itemId !== pickerSlot?.itemId && allSlots.some(s => s.itemId === itemId)) {
                const item = findItemInCatalog(itemCatalog, itemId)
                if (item) hintDuplicate(item, picker.anchor.closest<HTMLElement>('.auto-use-slot') ?? picker.anchor)
              }
              updateSlot(picker.index, itemId)
            }}
            items={pickerItems}
            open={pickerOpen}
            title={picker === null ? t('common.selectItem') : t('common.selectItemSlot', { n: picker.index + 1 })}
            triggerCount={isCombat && pickerSlot?.itemId ? pickerItemTriggers.length : undefined}
            value={pickerSlot?.itemId ?? null}
          />
        )
      })()}
      {!locked && isCombat && editingTriggerItemId !== null && (
        <CombatTriggerEditor
          entityId={editingTriggerItemId}
          defaultTriggers={findItemInCatalog(itemCatalog, editingTriggerItemId)?.triggers ?? []}
          initialTriggers={consumableTriggers?.[editingTriggerItemId] ?? findItemInCatalog(itemCatalog, editingTriggerItemId)?.triggers ?? []}
          onClose={() => setEditingTriggerItemId(null)}
          onSave={saveItemTriggers}
          onUseDefaults={resetItemTriggersDefault}
          open
          title={t('app.combatPanel.triggerEditorTitle', {
            name: resolveAssetName(t, editingTriggerItemId, findItemInCatalog(itemCatalog, editingTriggerItemId)?.name),
          })}
        />
      )}
    </section>
  )
})

/**
 * 各行动页签下的自动消耗品快捷托盘
 */
const AutoUse = memo(function AutoUse({ bar, hidden = false }: { bar: AutoUseBarType; hidden?: boolean }): React.JSX.Element {
  const t = useT()
  return (
    <div className="auto-use-tray" aria-label={t('app.action.autoUseTrayAria', { name: autoUseBarLabel(bar) })}>
      <AutoUseSlotGroup bar={bar} hidden={hidden} hideLabel label={t('app.action.autoUseLabel')} />
    </div>
  )
})

/**
 * 单个行动卡片组件（制造配方呈现中型长方形图标瓦片；常规历练行动保留紧凑形态；右上角统一 Lv. 角标）
 */
const ActionCard = memo(function ActionCard({ action, nodeId, lingtianPool = null, hidden = false, onOpen }: { action: ActionDefinition; nodeId?: string | null; lingtianPool?: LingtianPoolView | null; hidden?: boolean; onOpen: (action: ActionDefinition) => void }): React.JSX.Element {
  const t = useT()
  const isCrafting = action.type === 'alchemy' || action.id.startsWith('craft.') || action.id.startsWith('forge.') || action.id.startsWith('alchemy.')
  const itemCatalog = useGameStoreWhenVisible(hidden, state => state.items)
  const equipmentCatalog = useGameStoreWhenVisible(hidden, state => state.equipment)
  const encounters = useGameStoreWhenVisible(hidden, state => state.encounters)
  const realmLevel = useGameStoreWhenVisible(hidden, state => state.stats.realmLevel) ?? 1
  const techLevel = useGameStoreWhenVisible(hidden, state => (
    action.technique ? calculateTechniqueProgress(state.combat?.techniqueExperiences?.[action.technique] ?? 0).level : 0
  )) ?? 0
  const worldMapId = useGameStoreWhenVisible(hidden, state => state.world.mapId) ?? ''
  const worldNodeId = useGameStoreWhenVisible(hidden, state => state.world.nodeId) ?? null
  const worldAnchorNodeId = useGameStoreWhenVisible(hidden, state => state.world.anchorNodeId ?? null)
  const worldLocationName = useGameStoreWhenVisible(hidden, state => state.world.locationName) ?? ''
  const maps = useGameStoreWhenVisible(hidden, state => state.maps)
  const effectiveNodeId = nodeId ?? worldAnchorNodeId ?? worldNodeId

  // 行动名按「所查看地点」本地化（异地历练预览时是地图上点选的节点，驻地内取挂靠大地图节点），
  // 列表卡片在点开之前就应显示该地点的讨伐项目名，而不是玩家自己所在地的名字
  const displayName = useMemo(
    () => localizeActionDisplayText(
      action.name,
      projectWorldAnchorToNode({ mapId: worldMapId, nodeId: worldNodeId, locationName: worldLocationName }, effectiveNodeId, maps),
      maps,
    ),
    [action.name, worldMapId, worldNodeId, worldLocationName, effectiveNodeId, maps],
  )

  const level = useMemo(
    () => resolveActionLevel(action, itemCatalog, equipmentCatalog, encounters),
    [action, itemCatalog, equipmentCatalog, encounters]
  )


  const isUnlocked = isActionUnlocked(action, level, realmLevel, techLevel)
  const isLocked = !isUnlocked;
  const rarity = useMemo(
    () => resolveActionRarity(action, itemCatalog, equipmentCatalog, encounters),
    [action, itemCatalog, equipmentCatalog, encounters]
  )

  const primaryOutputId = useMemo(
    () => action.yields?.find(yieldEntry => yieldEntry.kind === 'item' && yieldEntry.id)?.id ?? null,
    [action.yields]
  )
  const itemDef = useMemo(() => {
    if (!primaryOutputId) return undefined
    return findItemInCatalog(itemCatalog, primaryOutputId)
  }, [primaryOutputId, itemCatalog])
  const eqDef = useMemo(() => {
    if (!primaryOutputId) return undefined
    return findEquipmentInCatalog(equipmentCatalog, primaryOutputId)
  }, [primaryOutputId, equipmentCatalog])
  const itemIconUrl = useMemo(() => resolveItemIconUrl(primaryOutputId), [primaryOutputId])

  const cardButton = (
    <button
      aria-haspopup="dialog"
      className={`action-card${isCrafting ? ' action-card--crafting' : ''}${isLocked ? ' action-card--locked' : ''}`}
      data-action-id={action.id}
      data-rarity={rarity}
      onClick={() => onOpen(action)}
      type="button"
    >
      <span className="item-corner item-corner--top-right">
        {isLocked && <span className="action-card-lock-icon" aria-hidden="true"><Icon name="lock" size={9} /></span>}
        Lv. <UnitNumber disableTooltip value={level} />
      </span>
      {isCrafting && (
        <span className="action-card-thumb" aria-hidden="true">
          {itemIconUrl ? (
            <img
              alt=""
              className="action-card-thumb-img"
              decoding="async"
              draggable={false}
              src={itemIconUrl}
            />
          ) : (
            <span className="action-card-thumb-fallback">
              {action.technique ? (
                <Icon name={action.technique as IconName} />
              ) : (
                displayName.slice(0, 1)
              )}
            </span>
          )}
        </span>
      )}
      <span className="action-card-content">
        <strong className="action-card-name">{displayName}</strong>
        {lingtianPool && (
          <span
            className={`action-card-lingtian-chip${lingtianPool.totalStock < 1 ? ' is-depleted' : ''}`}
            title={
              lingtianPool.dongfuCapacity > 0 && lingtianPool.zongmenCapacity > 0
                ? t('combat.lingtian.poolSplitTooltip', {
                    dongfu: formatInteger(lingtianPool.dongfuStock),
                    dongfuCap: formatInteger(lingtianPool.dongfuCapacity),
                    zongmen: formatInteger(lingtianPool.zongmenStock),
                    zongmenCap: formatInteger(lingtianPool.zongmenCapacity),
                  })
                : t('combat.lingtian.poolSingleTooltip', {
                    stock: formatInteger(lingtianPool.totalStock),
                    capacity: formatInteger(lingtianPool.totalCapacity),
                  })
            }
          >
            {lingtianPool.totalStock < 1
              ? t('combat.lingtian.cardDepleted')
              : t('combat.lingtian.cardStock', {
                  stock: formatInteger(lingtianPool.totalStock),
                  capacity: formatInteger(lingtianPool.totalCapacity),
                })}
          </span>
        )}
      </span>
    </button>
  )

  if (isCrafting && primaryOutputId) {
    return (
      <ItemActionMenuPopover
        definition={itemDef}
        displayContents
        equipmentDefinition={eqDef}
        itemId={primaryOutputId}
        trigger="contextmenu"
      >
        <ItemTooltipTarget
          className="action-card-tooltip-wrapper"
          definition={itemDef}
          disableActionMenu
          equipmentDefinition={eqDef}
          itemId={primaryOutputId}
        >
          {cardButton}
        </ItemTooltipTarget>
      </ItemActionMenuPopover>
    )
  }

  return cardButton
})

/** 读取当前估算的服务端时间（秒），剥离对高频浮点同步时钟的响应式订阅 */
function readActionModalServerNowSeconds(): number {
  const s = useGameStore.getState()
  return s.serverTimeUnixSeconds + Math.max(0, performance.now() - s.lastSyncPerformanceTime) / 1000
}

/** 战斗遭遇弹窗跳过非战斗收益预览解算时的静态占位对象 */
const EMPTY_ACTION_YIELD_PREVIEW: ActionYieldPreview = Object.freeze({
  isCultivation: false,
  totalMultiplier: 1,
  itemOutputs: [],
  resourceYields: [],
  buffYields: [],
  rootExpYields: [],
  bonuses: [],
  baseDurationSeconds: 10,
  actualDurationSeconds: 10,
})
const EMPTY_WATCHED_ACTION_ITEMS: readonly string[] = Object.freeze([])

/**
 * 行动配置按执行者订阅位置和队列，不让另一条队列的进度更新重绘弹窗。
 */
function useActionContext(action: ActionDefinition, startsImmediately: boolean, yuanshen: boolean) {
  type State = ReturnType<typeof useGameStore.getState>
  const location = (s: State) => yuanshen ? s.world.yuanshen!.world : s.world
  const queue = (s: State) => yuanshen ? s.world.yuanshen!.queue : s.queue
  const worldMapId = useGameStore(state => location(state).mapId)
  const worldNodeId = useGameStore(state => location(state).nodeId)
  const worldAnchorNodeId = useGameStore(state => location(state).anchorNodeId ?? null)
  const worldLocationName = useGameStore(state => location(state).locationName)
  const worldCultivationMultiplier = useGameStore(state =>
    !startsImmediately && action.type === 'cultivation' ? location(state).cultivationMultiplier : undefined,
  )
  const worldBuildingEffects = useGameStore(state =>
    startsImmediately ? undefined : location(state).buildingEffects,
  )

  const queueLength = useGameStore(state => queue(state).entries.length)
  const autoTravelEnabled = useGameStore(state => queue(state).autoTravelEnabled)

  return { worldMapId, worldNodeId, worldAnchorNodeId, worldLocationName, worldCultivationMultiplier, worldBuildingEffects, queueLength, autoTravelEnabled }
}

/** 仅预设涉及的装备库存参与候选解析，避免无关掉落刷新预览。 */
function useActionPreviewLoadout(
  actionAutoUseBar: AutoUseBarType | null, presetId: string, needsEquipment: boolean,
  equipmentCatalog: readonly CombatEquipmentDefinition[], realmLevel: number,
) {
  const preset = useGameStore(state => actionAutoUseBar && presetId
    ? state.combat?.presets?.find(entry => entry.id === presetId) : undefined)
  const currentEquipment = useGameStore(state =>
    needsEquipment ? state.combat?.equipment : undefined,
  )
  const wantedIds = useMemo(() => preset && new Set(preset.config.equipment.map(eq => eq.itemId)), [preset])
  const presetInventory = useGameStore(useShallow(state => wantedIds
    ? state.inventory.filter(item => wantedIds.has(item.itemId)) : undefined))
  const presetLocks = useGameStore(state => preset ? getOccupiedEquipmentCounts(undefined, state.queue.entries) : undefined)
  const presetExps = useGameStore(state => preset ? state.combat?.techniqueExperiences : undefined)
  const combatEquipment = useMemo(() => preset ? resolvePresetCandidateEquipment({
    preset, currentEquipment, equipmentCatalog, inventory: presetInventory, queueLockedCounts: presetLocks,
    realmLevel, techniqueExperiences: presetExps,
  }) : currentEquipment, [preset, currentEquipment, equipmentCatalog, presetInventory, presetLocks, realmLevel, presetExps])
  const currentSlots = useGameStore(state =>
    actionAutoUseBar ? state.queue.autoUseSlots?.[actionAutoUseBar] : undefined,
  )
  const barAutoUseSlots = useMemo(() => actionAutoUseBar
    ? previewSustainedSlots(actionAutoUseBar, currentSlots, preset) : undefined,
    [actionAutoUseBar, currentSlots, preset])
  return { combatEquipment, barAutoUseSlots }
}

const ActionModal = memo(function ActionModal({ action, nodeId, onClose, yuanshen = false }: { yuanshen?: boolean; action: ActionDefinition; nodeId?: string | null; onClose: () => void }): React.JSX.Element {
  const t = useT()
  const startsImmediately = action.executionKind === 'combat-encounter'
  // 制造类行动（炼丹/炼器/精炼/强化）默认单轮：材料逐轮消耗结算，无限默认会烧穿背包；
  // 其余行动（探索/修炼/战斗/赶路）维持无限循环口径不变。
  const isManufacture = action.type === 'alchemy' || action.type === 'enhancement'
  const isDrawQi = action.id === 'cultivation.draw-qi' || action.type === 'cultivation'
  const actionTechnique = typeof action.technique === 'string' && action.technique.length > 0 ? action.technique : null
  const actionAutoUseBar = startsImmediately || yuanshen ? null : autoUseBarFor(action)

  const items = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)
  const encounters = useGameStore(state => state.encounters)
  const maps = useGameStore(state => state.maps)
  const { worldMapId, worldNodeId, worldAnchorNodeId, worldLocationName, worldCultivationMultiplier, worldBuildingEffects, queueLength, autoTravelEnabled } = useActionContext(action, startsImmediately, yuanshen)
  const realmLevel = useGameStore(state => state.stats.realmLevel) ?? 1
  const needsExpCap = !startsImmediately && (action.type === 'cultivation' || (action.foundationCostRatio ?? 0) > 0)
  const expToNextLinggen = useGameStore(state => (needsExpCap ? state.stats.expToNextLinggen : undefined))
  const cultivationCapExp = useGameStore(state => {
    if (startsImmediately || action.type !== 'cultivation') return 0
    const exp = state.stats.experience ?? 0
    if (exp <= 0) return 0
    const progress = calculateRealmProgress(
      exp,
      state.stats.realmLevel,
      serverExpToNextCap(state.stats.expToNextLinggen, state.stats.realmLevel),
    )
    return progress.expToNext > 0 && progress.expToNext - progress.currentLayerExp <= 0.0001 ? exp : 0
  })
  const traitIds = useGameStore(state => (startsImmediately ? undefined : state.stats.traitIds))
  const unlockedTraits = useGameStore(state => (startsImmediately ? undefined : state.stats.unlockedTraits))
  const heavenGateEntered = useGameStore(state =>
    !startsImmediately && Boolean(actionTechnique) ? state.stats.heavenGateEntered : false,
  )
  const heavenGateConfirmed = useGameStore(state =>
    !startsImmediately && Boolean(actionTechnique) ? state.stats.heavenGateConfirmed : undefined,
  )

  const actionTechniqueExp = useGameStore(state =>
    actionTechnique ? (state.combat?.techniqueExperiences?.[actionTechnique] ?? 0) : 0,
  )
  const [pvpEnabled, setPvpEnabled] = useState(false)
  const loadout = useActionLoadoutGroup(resolveActionLoadoutScope(action), startsImmediately, pvpEnabled)
  const { combatEquipment, barAutoUseSlots } = useActionPreviewLoadout(
    actionAutoUseBar, loadout.normal.id, !startsImmediately && Boolean(actionTechnique || actionAutoUseBar), equipmentCatalog, realmLevel,
  )
  const actionInputIds = useMemo(() => Object.keys(action.inputs ?? {}), [action.inputs])
  const occupiedSignature = useGameStore(state => {
    if (startsImmediately || actionInputIds.length === 0) return ''
    const counts = getOccupiedEquipmentCounts(state.combat?.equipment, state.queue.entries, fabaoKey(state.fabao))
    let sig = ''
    for (let i = 0; i < actionInputIds.length; i++) {
      const id = actionInputIds[i]
      if (i > 0) sig += '|'
      sig += `${id}:${counts.get(`${id}#0`) ?? 0}`
    }
    return sig
  })
  const occupiedCounts = useMemo(
    () => parseActionModalInventorySignature(occupiedSignature),
    [occupiedSignature],
  )
  const watchedItemIds = useMemo(() => {
    if (startsImmediately) return EMPTY_WATCHED_ACTION_ITEMS
    const ids = new Set<string>(actionInputIds)
    if ((action.foundationCostRatio ?? 0) > 0) ids.add(GANWU_ITEM_ID)
    if (isDrawQi) ids.add('currency.spirit-stone')
    for (const slot of barAutoUseSlots ?? []) {
      if (slot?.enabled && slot.itemId) ids.add(slot.itemId)
    }
    return ids.size > 0 ? Array.from(ids).sort() : EMPTY_WATCHED_ACTION_ITEMS
  }, [startsImmediately, actionInputIds, action.foundationCostRatio, isDrawQi, barAutoUseSlots])
  const inventorySignature = useGameStore(state =>
    startsImmediately || watchedItemIds.length === 0
      ? ''
      : buildActionModalInventorySignature(state.inventory, watchedItemIds),
  )
  const watchedInventory = useMemo(
    () => parseActionModalInventorySignature(inventorySignature),
    [inventorySignature],
  )

  const hasDuel = useGameStore(state => state.duel !== null)
  const duelEncounterCharges = useGameStore(state => (startsImmediately && state.duel ? state.duel.encounterCharges : 0))
  const duelCooldownUntil = useGameStore(state => (startsImmediately && state.duel ? state.duel.cooldownUntilUnixSeconds : 0))
  const nodeDuelCombatTeamCount = useGameStore(state => (startsImmediately ? state.nodeDuelCombatTeamCount : null))
  const nodeDuelCombatTeamsByBracket = useGameStore(state => (startsImmediately ? state.nodeDuelCombatTeamsByBracket : null))
  const stoneScale = resolveCultivationSpiritStoneScale(action.level)
  const [repeats, setRepeats] = useState(isManufacture ? 1 : -1)
  const [spiritStoneTier, setSpiritStoneTier] = useState<number>(0)
  const [difficulty, setDifficulty] = useState(0)
  const currentBracket = getDifficultyBracket(difficulty)
  const displayedDuelTeams = nodeDuelCombatTeamsByBracket
    ? (nodeDuelCombatTeamsByBracket[currentBracket] ?? 0)
    : nodeDuelCombatTeamCount
  const [nowSeconds, setNowSeconds] = useState<number>(readActionModalServerNowSeconds)

  const actionLevel = useMemo(
    () => resolveActionLevel(action, items, equipmentCatalog, encounters),
    [action, items, equipmentCatalog, encounters]
  )
  const techLevel = useMemo(() => {
    if (!actionTechnique) return 0
    return calculateTechniqueProgress(actionTechniqueExp).level
  }, [actionTechnique, actionTechniqueExp])

  const isUnlocked = isActionUnlocked(action, actionLevel, realmLevel, techLevel)
  const isLocked = !isUnlocked
  const effectiveCurrentNodeId = worldAnchorNodeId ?? worldNodeId
  const worldAnchor = useMemo(
    () => ({ mapId: worldMapId, nodeId: worldNodeId, locationName: worldLocationName }),
    [worldMapId, worldNodeId, worldLocationName],
  )
  // 行动目标地点：历练页异地预览时由页面传入；缺省取当前有效大地图节点（在宗门/洞府时自动对齐挂靠锚点）
  const targetNodeId = nodeId ?? effectiveCurrentNodeId
  const awayFromCurrentNode = Boolean(targetNodeId && targetNodeId !== worldNodeId && targetNodeId !== effectiveCurrentNodeId)
  // 目标地点所在区域与节点定义：异地预览的名称本地化、生态与灵脉倍率一律以此为准
  const targetLocation = useMemo(() => {
    if (!targetNodeId || !awayFromCurrentNode) return null
    for (const map of maps) {
      const found = map.nodes.find(node => node.nodeId === targetNodeId)
      if (found) return { mapId: map.mapId, node: found }
    }
    return null
  }, [targetNodeId, awayFromCurrentNode, maps])
  const targetLocationName = useMemo(() => (
    targetNodeId
      ? resolveLocalizedEntityName(t, 'location', targetNodeId, targetLocation?.node.name)
      : ''
  ), [targetNodeId, targetLocation, t])
  const remoteNodeName = awayFromCurrentNode ? targetLocationName : ''
  const yieldPreview = useMemo(() => {
    if (startsImmediately) return EMPTY_ACTION_YIELD_PREVIEW
    return calculateActionYieldPreview({
      action,
      inventory: watchedInventory,
      items,
      autoUseSlots: actionAutoUseBar && barAutoUseSlots ? { [actionAutoUseBar]: barAutoUseSlots } : undefined,
      world: {
        nodeId: targetNodeId,
        locationName: awayFromCurrentNode ? targetLocationName : worldLocationName,
        cultivationMultiplier: awayFromCurrentNode
          ? (targetLocation?.node.cultivationMultiplier ?? 1)
          : worldCultivationMultiplier,
        buildingEffects: awayFromCurrentNode ? undefined : worldBuildingEffects,
      },
      stats: {
        realmLevel,
        experience: cultivationCapExp,
        expToNextLinggen,
        traitIds,
        unlockedTraits,
        heavenGateEntered,
        heavenGateConfirmed,
      },
      combat: {
        equipment: combatEquipment,
        techniqueExperiences: actionTechnique ? { [actionTechnique]: actionTechniqueExp } : undefined,
      },
      equipmentCatalog,
      parameters: spiritStoneTier > 0 ? { spiritStone: spiritStoneTier } : undefined,
    })
  }, [
    startsImmediately,
    action,
    watchedInventory,
    items,
    actionAutoUseBar,
    barAutoUseSlots,
    worldNodeId,
    worldLocationName,
    worldCultivationMultiplier,
    worldBuildingEffects,
    targetNodeId,
    awayFromCurrentNode,
    targetLocation,
    targetLocationName,
    realmLevel,
    cultivationCapExp,
    expToNextLinggen,
    traitIds,
    unlockedTraits,
    heavenGateEntered,
    heavenGateConfirmed,
    combatEquipment,
    actionTechnique,
    actionTechniqueExp,
    equipmentCatalog,
    spiritStoneTier,
  ])
  // 行动文案上下文：异地预览取预览节点，驻地内取挂靠锚点节点，保证讨伐名等按所属大地图节点本地化
  const actionWorldAnchor = useMemo(
    () => projectWorldAnchorToNode(worldAnchor, awayFromCurrentNode ? targetNodeId : worldAnchorNodeId, maps),
    [worldAnchor, awayFromCurrentNode, targetNodeId, worldAnchorNodeId, maps],
  )
  const worldLingtianPools = useGameStore(state => (startsImmediately ? undefined : (yuanshen ? state.world.yuanshen!.world : state.world).lingtianPools))
  // 若该行动由当前同锚点灵田解锁（非锚点大地图原生采集），展示灵田存量池与消耗顺序说明
  const activeLingtianPool = useMemo(() => {
    if (awayFromCurrentNode || !worldLingtianPools?.length) return null
    if (effectiveCurrentNodeId && isActionAvailableAtNode(action, effectiveCurrentNodeId)) return null
    return worldLingtianPools.find(pool => pool.actionId === action.id) ?? null
  }, [awayFromCurrentNode, worldLingtianPools, effectiveCurrentNodeId, action])

  // 耗时加速类加成不乘产出倍率：拆出单独徽标常显，不并入「总加成」构成明细
  const multiplierBonuses = useMemo(
    () => yieldPreview.bonuses.filter(b => b.type !== 'foundation' && b.type !== 'speed'),
    [yieldPreview.bonuses]
  )
  const speedBonuses = useMemo(
    () => yieldPreview.bonuses.filter(b => b.type === 'speed'),
    [yieldPreview.bonuses]
  )
  const totalMultiplier = yieldPreview.totalMultiplier
  const totalPercent = Math.round((totalMultiplier - 1.0) * 100)
  const hasRateBonus = multiplierBonuses.length > 0 && Math.abs(totalMultiplier - 1.0) > 0.001
  const isPending = action.type === 'cultivation' && Boolean(yieldPreview.cultivation?.isPendingBreakthrough)

  // 特殊配方的底蕴成本基数：当前升级所需修为（与服务端 ResolveExpCapWithLinggen 折算口径一致，含灵根乘区）。
  const foundationCostExpBase = useMemo(
    () => (needsExpCap
      ? calculateRealmProgress(0, realmLevel, serverExpToNextCap(expToNextLinggen, realmLevel)).expToNext ?? 0
      : 0),
    [needsExpCap, realmLevel, expToNextLinggen],
  )
  const requiredGanwu = resolveActionFoundationCost(foundationCostExpBase, action.foundationCostRatio ?? 0)
  const currentGanwu = Math.floor(watchedInventory[GANWU_ITEM_ID] ?? 0)
  const inputs = useMemo(() => {
    const list = Object.entries(action.inputs ?? {}).map(([itemId, amount]) => ({ itemId, amount }))
    if (isDrawQi && spiritStoneTier > 0) {
      list.push({ itemId: 'currency.spirit-stone', amount: spiritStoneTier })
    }
    return list
  }, [action.inputs, isDrawQi, spiritStoneTier])
  const titleId = `action-modal-title-${action.id}`
  useEffect(() => {
    if (startsImmediately) {
      gameClient.pingNow()
    }
  }, [startsImmediately])
  // 行动名/描述按所查看地点本地化（「讨伐 青云仙山」→「讨伐 漱玉溪」）；
  // 异地预览时按目标节点替换区域名，否则面板会把讨伐项目显示成玩家自己所在地的名字
  const displayName = localizeActionDisplayText(action.name, actionWorldAnchor, maps)
  const displayDescription = action.description ? localizeActionDisplayText(action.description, actionWorldAnchor, maps) : action.description
  const isCrafting = action.type === 'alchemy' || action.id.startsWith('craft.') || action.id.startsWith('forge.') || action.id.startsWith('alchemy.')
  // 非战斗行动五段式归类：灵力入产出、修为与六维及生活技艺经验入感悟
  const spiritYields = yieldPreview.resourceYields.filter(entry => entry.kind === 'mana')
  const expYields = yieldPreview.resourceYields.filter(entry => entry.kind === 'experience')
  const otherResourceYields = yieldPreview.resourceYields.filter(entry => entry.kind !== 'mana' && entry.kind !== 'experience')
  const hasOutputs = yieldPreview.itemOutputs.length > 0 || spiritYields.length > 0 || otherResourceYields.length > 0 || yieldPreview.buffYields.length > 0
  const techniqueId = typeof action.technique === 'string' && (TECHNIQUE_IDS as readonly string[]).includes(action.technique)
    ? action.technique
    : null
  const baseTechniqueExp = techniqueId
    ? calculateTechniqueExperience(actionLevel, action.durationSeconds || 10, action)
    : 0
  const techniqueExp = yieldPreview.suppressInsights
    ? 0
    : baseTechniqueExp > 0
      ? Math.max(1, Math.round(baseTechniqueExp * (1 + (yieldPreview.techniqueExpBonusRatio ?? 0))))
      : 0
  const hasInsights = expYields.length > 0 || yieldPreview.rootExpYields.length > 0 || techniqueExp > 0
  const slowCraftPercent = yieldPreview.slowCraftExtraOutputRatio && yieldPreview.slowCraftExtraOutputRatio > 0
    ? +(yieldPreview.slowCraftExtraOutputRatio * 100).toFixed(1)
    : 0
  // 斗法冷却倒计时：以「服务端时刻 + 本地流逝」估算服务端当前时刻，仅冷却生效期间每秒重渲染，后台隐藏时跳过。
  const estimatedServerNow = duelCooldownUntil > 0
    ? Math.max(nowSeconds, readActionModalServerNowSeconds())
    : nowSeconds
  const duelCooldownRemaining = hasDuel ? Math.max(0, duelCooldownUntil - estimatedServerNow) : 0
  const hasActiveDuelCooldown = startsImmediately && duelCooldownRemaining > 0
  useEffect(() => {
    if (!hasActiveDuelCooldown) return undefined
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      setNowSeconds(readActionModalServerNowSeconds())
    }
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        setNowSeconds(readActionModalServerNowSeconds())
      }
    }
    setNowSeconds(readActionModalServerNowSeconds())
    const timer = window.setInterval(refresh, 1000)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [hasActiveDuelCooldown, duelCooldownUntil])
  return (
    <Modal className="action-modal" labelledBy={titleId} onClose={onClose} open size="medium">
      <header className="action-modal-header">
        <span className={`action-glyph tone-${ACTION_TAB_META[action.type].accent}`} aria-hidden="true"><Icon name={action.type} /></span>
        <div>
          <h2 id={titleId}>{yuanshen && `${t(realmLevel >= 67 ? 'insight.unit.shen' : 'insight.unit.ying')} · `}{displayName}</h2>
          {!startsImmediately && !isCrafting && displayDescription ? <p>{displayDescription}</p> : null}
        </div>
      </header>

      {!startsImmediately && (
        <dl className="action-detail-list">
        <div>
          <dt>{t('app.action.needs')}</dt>
          <dd>{inputs.length === 0 && requiredGanwu <= 0 ? <span className="action-detail-empty">{t('app.action.none')}</span> : inputs.map(input => (
            <ActionDetailItem
              amount={input.amount}
              current={Math.max(0, (watchedInventory[input.itemId] ?? 0) - (occupiedCounts[input.itemId] ?? 0))}
              itemId={input.itemId}
              key={input.itemId}
            />
          ))}
          {requiredGanwu > 0 && (
            // 感悟成本按当前升级所需修为折算，是特殊配方（逆命丹/筑基丹）的额外投入；满级封顶无升级修为时不产生消耗。
            <span className={`action-detail-extra${currentGanwu < requiredGanwu ? ' is-insufficient' : ''}`}>
              {t('app.action.foundationCost', {
                amount: formatNumber(requiredGanwu),
                current: formatNumber(currentGanwu),
              })}
            </span>
          )}</dd>
        </div>

            <div>
              <dt>{t('app.action.outputs')}</dt>
              <dd>
                {!hasOutputs && <span className="action-detail-empty">{t('app.action.none')}</span>}
                {spiritYields.map(entry => (
                  <span className={`action-stat-pill action-stat-pill--${entry.kind}`} key={entry.kind}>
                    <span className="action-stat-pill-label">{t(`app.action.yieldKind.${entry.kind}`)}</span>
                    <strong className="action-stat-pill-value">
                      <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={entry.finalAmount} />
                    </strong>
                  </span>
                ))}
                {yieldPreview.itemOutputs.map(output => (
                  <ActionDetailItem
                    amount={output.finalAmount}
                    itemId={output.itemId}
                    key={output.itemId}
                  />
                ))}
                {otherResourceYields.map(entry => (
                  <span className={`action-stat-pill action-stat-pill--${entry.kind}`} key={entry.kind}>
                    <span className="action-stat-pill-label">{t(`app.action.yieldKind.${entry.kind}`)}</span>
                    <strong className="action-stat-pill-value">
                      <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={entry.finalAmount} />
                    </strong>
                  </span>
                ))}
                {yieldPreview.buffYields.map(buff => (
                  <span className="action-stat-pill action-stat-pill--buff" key={buff.buffId}>
                    <span className="action-stat-pill-label">{t('app.action.yieldKind.buff')}</span>
                    <strong className="action-stat-pill-value">
                      {t('app.action.yieldBuff', { name: buff.name, stacks: formatNumber(buff.stacks, { showDecimals: false }), duration: formatNumber(buff.durationSeconds) })}
                    </strong>
                  </span>
                ))}
                {hasRateBonus && (
                  <FloatingTooltip
                    placement="top"
                    tone="gold"
                    title={
                      <div className="action-bonus-tooltip-content">
                        <div className="action-bonus-tooltip-title">{t('app.action.bonusBreakdownTitle')}</div>
                        <div className="action-bonus-tooltip-list">
                          {multiplierBonuses.map((bonus, idx) => (
                            <div className="action-bonus-tooltip-row" key={idx}>
                              <span className="action-bonus-tooltip-name">{bonus.sourceName}</span>
                              <strong className="action-bonus-tooltip-tag">{bonus.tag}</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    }
                  >
                    <span className="action-bonus-pill action-bonus-pill--total">
                      <span className="action-bonus-pill-source">{t('app.action.totalBonus')}</span>
                      <strong className="action-bonus-pill-tag">
                        {totalPercent >= 0 ? `+${totalPercent}%` : `${totalPercent}%`}
                      </strong>
                    </span>
                  </FloatingTooltip>
                )}
                {slowCraftPercent > 0 && (
                  <FloatingTooltip
                    placement="top"
                    tone="gold"
                    title={t('app.action.bonusSlowCraftOutputDesc', { percent: slowCraftPercent })}
                  >
                    <span className="action-bonus-pill action-bonus-pill--total">
                      <span className="action-bonus-pill-source">{t('app.action.bonusSlowCraftSource')}</span>
                      <strong className="action-bonus-pill-tag">
                        {t('app.action.bonusSlowCraftOutputTag', { percent: slowCraftPercent })}
                      </strong>
                    </span>
                  </FloatingTooltip>
                )}
              </dd>
            </div>

            <div>
              <dt>{t('app.action.insights')}</dt>
              <dd>
                {!hasInsights && !isPending && !yieldPreview.suppressInsights && <span className="action-detail-empty">{t('app.action.none')}</span>}
                {yieldPreview.suppressInsights && (
                  <FloatingTooltip
                    placement="top"
                    tone="gold"
                    title={t('app.action.pipelineNoInsightDesc')}
                  >
                    <span className="action-bonus-pill action-bonus-pill--pending">
                      <span className="action-bonus-pill-source">{t('app.action.pipelineNoInsightTag')}</span>
                    </span>
                  </FloatingTooltip>
                )}
                {expYields.map(entry => (
                  <span className={`action-stat-pill action-stat-pill--${entry.kind}`} key={entry.kind}>
                    <span className="action-stat-pill-label">{t(`app.action.yieldKind.${entry.kind}`)}</span>
                    <strong className="action-stat-pill-value">
                      <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={entry.finalAmount} />
                    </strong>
                  </span>
                ))}
                {yieldPreview.rootExpYields.map(entry => (
                  <span className="action-stat-pill action-stat-pill--rootexp" key={entry.aspect}>
                    <span className="action-stat-pill-label">{t(ROOT_ASPECT_LABEL_KEYS[entry.aspect] ?? 'app.action.yieldKind.rootexp')}</span>
                    <strong className="action-stat-pill-value">
                      <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={entry.amount} />
                    </strong>
                  </span>
                ))}
                {techniqueId && techniqueExp > 0 && (
                  <>
                    <span className="action-stat-pill action-stat-pill--technique" key={`tech-${techniqueId}`}>
                      <span className="action-stat-pill-label">{t(`insight.technique.${techniqueId}`)}</span>
                      <strong className="action-stat-pill-value">
                        <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={techniqueExp} />
                      </strong>
                    </span>
                    <span className="action-stat-pill action-stat-pill--foundation" key={`foundation-${techniqueId}`}>
                      <span className="action-stat-pill-label">{t('combat.report.foundation')}</span>
                      <strong className="action-stat-pill-value">
                        <UnitNumber disableTooltip maxDecimals={1} prefix="+" value={computeTechniqueFoundationGain(techniqueExp)} />
                      </strong>
                    </span>
                    <span className="action-stat-pill action-stat-pill--ganwu" key={`ganwu-${techniqueId}`}>
                      <span className="action-stat-pill-label">{t('app.action.ganwuYieldLabel')}</span>
                      <strong className="action-stat-pill-value">
                        <UnitNumber disableTooltip maxDecimals={1} prefix="+" value={computeTechniqueGanwuGain(techniqueExp)} />
                      </strong>
                    </span>
                  </>
                )}
                {isPending && (
                  <FloatingTooltip
                    placement="top"
                    tone="gold"
                    title={t('app.action.pendingBreakthroughDesc')}
                  >
                    <span className="action-bonus-pill action-bonus-pill--pending">
                      <span className="action-bonus-pill-source">{t('app.action.pendingBreakthroughTag')}</span>
                    </span>
                  </FloatingTooltip>
                )}
              </dd>
            </div>

            <div>
              <dt>{t('app.action.duration')}</dt>
              <dd style={{ alignItems: 'center' }}>
                <span className="action-detail-value">
                  {t('app.action.durationPerRound', { seconds: formatNumber(Math.max(0.1, yieldPreview.actualDurationSeconds), { maxDecimals: 1 }) })}
                  {Math.abs(yieldPreview.actualDurationSeconds - yieldPreview.baseDurationSeconds) > 0.05 && (
                    <span className="action-detail-base-duration">
                      {localeParens(t('app.action.baseDuration', { seconds: formatNumber(yieldPreview.baseDurationSeconds, { maxDecimals: 1 }) }))}
                    </span>
                  )}
                </span>
                {speedBonuses.map((bonus, idx) => (
                  <FloatingTooltip
                    key={`speed-${idx}`}
                    placement="top"
                    title={bonus.description}
                    tone="gold"
                  >
                    <span className="action-bonus-pill action-bonus-pill--world">
                      <span className="action-bonus-pill-source">{bonus.sourceName}</span>
                      <strong className="action-bonus-pill-tag">{bonus.tag}</strong>
                    </span>
                  </FloatingTooltip>
                ))}
              </dd>
            </div>
            {isDrawQi && (
              <div>
                <dt>{t('app.action.spiritStoneInject')}</dt>
                <dd>
                  <div className="spirit-stone-tier-group" role="radiogroup" aria-label={t('app.action.spiritStoneInject')}>
                    {[
                      { value: 0, label: t('app.action.spiritStoneTierNone') },
                      { value: 1 * stoneScale, label: t('app.action.spiritStoneTierLow', { n: 1 * stoneScale }) },
                      { value: 10 * stoneScale, label: t('app.action.spiritStoneTierMid', { n: 10 * stoneScale }) },
                      { value: 100 * stoneScale, label: t('app.action.spiritStoneTierHigh', { n: 100 * stoneScale }) },
                    ].map(tier => (
                      <button
                        key={tier.value}
                        type="button"
                        className={`spirit-stone-tier-btn${spiritStoneTier === tier.value ? ' is-active' : ''}`}
                        onClick={() => setSpiritStoneTier(tier.value)}
                      >
                        {tier.label}
                      </button>
                    ))}
                  </div>
                </dd>
              </div>
            )}

        {activeLingtianPool && (
          <div className="action-lingtian-row">
            <dt>{t('combat.lingtian.modalStockLabel')}</dt>
            <dd>
              <span className={`action-lingtian-value${activeLingtianPool.totalStock < 1 ? ' is-depleted' : ''}`}>
                {formatInteger(activeLingtianPool.totalStock)} / {formatInteger(activeLingtianPool.totalCapacity)}
              </span>
              {activeLingtianPool.dongfuCapacity > 0 && activeLingtianPool.zongmenCapacity > 0 && (
                <small className="action-lingtian-split">
                  {t('combat.lingtian.poolSplitTooltip', {
                    dongfu: formatInteger(activeLingtianPool.dongfuStock),
                    dongfuCap: formatInteger(activeLingtianPool.dongfuCapacity),
                    zongmen: formatInteger(activeLingtianPool.zongmenStock),
                    zongmenCap: formatInteger(activeLingtianPool.zongmenCapacity),
                  })}
                </small>
              )}
              {activeLingtianPool.totalStock < 1 && (
                <small className="action-lingtian-warn">{t('combat.lingtian.modalDepletedHint')}</small>
              )}
            </dd>
          </div>
        )}

            <div>
              <dt>{t('app.action.repeats')}</dt>
              <dd>
                <QuantitySelector
                  allowInfinity
                  ariaLabel={t('app.action.repeatsAria')}
                  max={MAX_ACTION_REPEATS}
                  onChange={setRepeats}
                  presets={[1, 10, 100]}
                  value={repeats}
                />
              </dd>
            </div>
        </dl>
      )}

      {!yuanshen && <ActionLoadoutGroup loadout={loadout} />}
      {startsImmediately && <CombatEcologyPanel action={action} difficulty={difficulty} nodeId={targetNodeId} />}

      {startsImmediately && (
        <section className="duel-option" aria-label={t('app.action.duel.title')}>
          <div className="duel-option-controls">
            {!yuanshen && <FloatingPopover
              content={
                <FloatingInfoCard
                  badge={t('app.queue.duelBadge')}
                  badgeTone="purple"
                  lines={[
                    t('app.action.duel.descMatch'),
                    t('app.action.duel.descDrop'),
                    t('app.action.duel.descStaging'),
                    t('app.action.duel.descPenalty'),
                  ]}
                  title={t('app.action.duel.title')}
                />
              }
              displayContents
              interactive={false}
              placement="top"
              size="medium"
              trigger="hover"
            >
              <label className="duel-option-toggle">
                <input
                  checked={pvpEnabled}
                  onChange={event => setPvpEnabled(event.target.checked)}
                  type="checkbox"
                />
                <strong>{t('app.action.duel.title')}</strong>
                <span className="badge badge-duel">{t('app.queue.duelBadge')}</span>
              </label>
            </FloatingPopover>}

            <label className="difficulty-option-select">
              <strong>{t('app.action.difficulty')}</strong>
              <select
                aria-label={t('app.action.difficulty')}
                className="difficulty-select"
                onChange={event => setDifficulty(Number(event.target.value))}
                value={difficulty}
              >
                <option value={0}>{t('app.action.difficultyDefault')}</option>
                <option value={1}>T1</option>
                <option value={2}>T2</option>
                <option value={3}>T3</option>
                <option value={4}>T4</option>
                <option value={5}>T5</option>
              </select>
            </label>
          </div>
          {!yuanshen && <div className="duel-option-status">
            <span>{t('app.action.duel.charges', { n: duelEncounterCharges })}</span>
            {duelCooldownRemaining > 0 && (
              <span className="duel-cooldown">{t('app.action.duel.cooldown', { time: formatRemainingSeconds(duelCooldownRemaining) })}</span>
            )}
            {/* 参战队数只统计玩家当前驻留节点，异地预览没有目标节点的实时队伍数据，直接不显示 */}
            {displayedDuelTeams !== null && !awayFromCurrentNode && (
              <span className="duel-node-teams">{t('app.action.duel.nodeTeams', { count: displayedDuelTeams })}</span>
            )}
          </div>}
        </section>
      )}

      {startsImmediately && (
        <div className="repeat-row">
          <span>{t('app.action.repeats')}</span>
          <QuantitySelector
            allowInfinity
            ariaLabel={t('app.action.repeatsAria')}
            max={MAX_ACTION_REPEATS}
            onChange={setRepeats}
            presets={[1, 10, 100]}
            value={repeats}
          />
        </div>
      )}

      {isLocked ? (
        <button
          className="action-modal-submit is-locked"
          data-tour="action-submit"
          disabled
          type="button"
        >
          {action.technique && !isGanwuCostAction(action)
            ? t('app.action.levelOrTechniqueRequired', {
                level: actionLevel,
                technique: t(`insight.technique.${action.technique}`),
              })
            : t('app.action.levelRequired', { level: actionLevel })}
        </button>
      ) : awayFromCurrentNode ? (
        // 异地历练：只允许常规加入队列并携带目标锚点，不提供「立即开始」；文案按自动移动开关分支展示，避免自相矛盾
        <div className="action-modal-button-group is-remote">
          <p className="action-modal-remote-hint">
            {autoTravelEnabled ? (
              <span>{t('app.action.remoteQueueHint', { name: remoteNodeName })}</span>
            ) : (
              <span className="action-modal-remote-warn">{t('app.action.remoteQueueManualHint', { name: remoteNodeName })}</span>
            )}
            <span className="action-modal-remote-note">{t('app.action.remotePreviewHint')}</span>
          </p>
          <button
            className="action-modal-submit"
            data-tour="action-submit"
            onClick={() => {
              if (gameClient.sendCommand('action.enqueue', {
                actionId: action.id,
                ...(yuanshen ? { yuanshen: true } : loadout.payload),
                repeatCount: repeats,
                pvpEnabled,
                difficulty,
                parameters: spiritStoneTier > 0 ? { spiritStone: spiritStoneTier } : undefined,
                anchorNodeId: targetNodeId,
              })) {
                onClose()
              }
            }}
            type="button"
          >
            {autoTravelEnabled ? t('app.action.enqueueRemoteTravel') : t('app.action.enqueueRemote')}
          </button>
        </div>
      ) : queueLength > 0 ? (
        <div className="action-modal-button-group">
          <button
            className="action-modal-submit action-modal-submit--secondary"
            onClick={() => {
              if (gameClient.sendCommand('action.enqueue', {
                actionId: action.id,
                ...(yuanshen ? { yuanshen: true } : loadout.payload),
                repeatCount: repeats,
                pvpEnabled,
                difficulty,
                parameters: spiritStoneTier > 0 ? { spiritStone: spiritStoneTier } : undefined,
                priority: true,
              })) {
                onClose()
                if (!yuanshen && (action.type === 'combat' || startsImmediately)) {
                  useUiStore.getState().setActiveTab('combat')
                }
              }
            }}
            type="button"
          >
            {t('app.action.startNow')}
          </button>
          <button
            className="action-modal-submit"
            data-tour="action-submit"
            onClick={() => {
              if (gameClient.sendCommand('action.enqueue', {
                actionId: action.id,
                ...(yuanshen ? { yuanshen: true } : loadout.payload),
                repeatCount: repeats,
                pvpEnabled,
                difficulty,
                parameters: spiritStoneTier > 0 ? { spiritStone: spiritStoneTier } : undefined,
              })) {
                onClose()
                if (!yuanshen && (action.type === 'combat' || startsImmediately)) {
                  useUiStore.getState().setActiveTab('combat')
                }
              }
            }}
            type="button"
          >
            {t('app.action.enqueueAction', { n: queueLength + 1 })}
          </button>
        </div>
      ) : (
        <button
          className="action-modal-submit"
          data-tour="action-submit"
          onClick={() => {
            if (gameClient.sendCommand('action.enqueue', {
              actionId: action.id,
              ...(yuanshen ? { yuanshen: true } : loadout.payload),
              repeatCount: repeats,
              pvpEnabled,
              difficulty,
              parameters: spiritStoneTier > 0 ? { spiritStone: spiritStoneTier } : undefined,
            })) {
              onClose()
              if (!yuanshen && (action.type === 'combat' || startsImmediately)) {
                useUiStore.getState().setActiveTab('combat')
              }
            }
          }}
          type="button"
        >
          {t('app.action.startNow')}
        </button>
      )}
    </Modal>
  )
})

type CombatPickerTarget = {
  kind: 'ability'
  index: number
  /** 待选列表贴靠的槽位锚点元素 */
  anchor: HTMLElement
}

/**
 * 技能与物品槽位冷却扇形遮罩覆盖层
 */
const AbilityCooldownOverlay = memo(function AbilityCooldownOverlay({
  remainingMilliseconds,
  totalMilliseconds,
}: {
  remainingMilliseconds: number
  totalMilliseconds: number
}): React.JSX.Element {
  const overlayRef = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    const startedAt = performance.now()
    const initialRemaining = Math.max(0, remainingMilliseconds)
    const total = Math.max(1, totalMilliseconds)

    // 文本与可见性：0.1s 显示精度只需 100ms 唤醒，内容未变化不写 DOM
    const syncText = () => {
      const remaining = Math.max(0, initialRemaining - (performance.now() - startedAt))
      const text = remaining > 0 ? `${(remaining / 1000).toFixed(1)}s` : ''
      if (overlay.textContent !== text) overlay.textContent = text
      const hidden = remaining <= 0
      if (overlay.hidden !== hidden) overlay.hidden = hidden
      return remaining
    }
    if (syncText() <= 0) return

    // 扇形遮罩经 @property 注册的 --cooldown-ratio 走 WAAPI 动画时间轴，
    // 冷却全程不再逐帧 setProperty 触发主线程样式重算。
    const ratioFrom = Math.min(1, initialRemaining / total)
    overlay.style.setProperty('--cooldown-ratio', String(ratioFrom))
    const anim = overlay.animate(
      [{ '--cooldown-ratio': String(ratioFrom) }, { '--cooldown-ratio': '0' }],
      { duration: initialRemaining, easing: 'linear', fill: 'forwards' },
    )
    const timer = window.setInterval(() => {
      if (syncText() <= 0) window.clearInterval(timer)
    }, 100)

    return () => {
      window.clearInterval(timer)
      anim.cancel()
    }
  }, [remainingMilliseconds, totalMilliseconds])

  return <span className="combat-ability-cooldown" ref={overlayRef} />
})

const EMPTY_INVENTORY_LIST: readonly InventoryItem[] = []

/**
 * 战斗装配面板（配置功法技能槽与释放条件触发器；战斗消耗品槽统一走
 * queue.autoUseSlots 通道，由 AutoUseSlotGroup 渲染，loadout 不再重复携带）
 */
function buildCombatAbilityLevelsKey(abilityExperiences: Record<string, number> | undefined): string {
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

function parseCombatAbilityLevelsKey(levelsKey: string): Map<string, number> {
  const map = new Map<string, number>()
  if (!levelsKey) return map
  for (const part of levelsKey.split('|')) {
    if (!part) continue
    const sep = part.lastIndexOf(':')
    if (sep > 0) map.set(part.slice(0, sep), Number(part.slice(sep + 1)) || 1)
  }
  return map
}

const CombatLoadoutPanel = memo(function CombatLoadoutPanel({ hidden = false }: { hidden?: boolean } = {}): React.JSX.Element | null {
  const t = useT()
  const [editingTrigger, setEditingTrigger] = useState<{ kind: 'ability' | 'item'; id: string } | null>(null)
  const [pickerTarget, setPickerTarget] = useState<CombatPickerTarget | null>(null)
  const [hoveredAbilityId, setHoveredAbilityId] = useState<string | null>(null)
  const hasCombat = useGameStoreWhenVisible(hidden, state => Boolean(state.combat))
  const abilitySlots = useGameStoreWhenVisible(hidden, state => state.combat?.abilitySlots)
  const rawLearnedAbilityIds = useGameStoreWhenVisible(hidden, state => state.combat?.learnedAbilityIds)
  const abilityTriggers = useGameStoreWhenVisible(hidden, state => state.combat?.abilityTriggers)
  const consumableTriggers = useGameStoreWhenVisible(hidden, state => state.combat?.consumableTriggers)
  const abilityLevelsKey = useGameStoreWhenVisible(hidden, state => buildCombatAbilityLevelsKey(state.combat?.abilityExperiences))
  const abilities = useGameStoreWhenVisible(hidden, state => state.abilities)
  const itemCatalog = useGameStoreWhenVisible(hidden, state => state.items)
  const equippedTalismanIds = useMemo(() => {
    if (!abilitySlots) return []
    const ids: string[] = []
    for (let i = 1; i < abilitySlots.length; i++) {
      const id = abilitySlots[i]?.abilityId
      if (id && id.startsWith('item.') && !ids.includes(id)) ids.push(id)
    }
    return ids
  }, [abilitySlots])
  const hasEquippedTalisman = equippedTalismanIds.length > 0
  const traitIds = useGameStoreWhenVisible(hidden, state => state.stats?.traitIds)
  const qiwuCooldownPoints = useGameStoreWhenVisible(
    hidden || !hasEquippedTalisman,
    state => resolveQiwu(state.combat?.equipment, state.equipment, state.stats.realmLevel ?? 1).consumableCooldownReductionPoints,
  ) ?? 0
  const fufajiTraitLevel = useGameStoreWhenVisible(
    hidden || !hasEquippedTalisman,
    state => state.combatAttributes?.traitLevels?.['trait.fufaji'] ?? 1,
  ) ?? 1
  const combatAutoUseSlots = useGameStoreWhenVisible(hidden, state => state.queue.autoUseSlots.combat)
  const abilityCooldowns = useGameStoreWhenVisible(
    hidden,
    state => state.combatResources?.abilityCooldownMilliseconds,
  ) ?? EMPTY_ABILITY_COOLDOWNS
  const talismanCooldowns = useGameStoreWhenVisible(
    hidden,
    state => state.combatResources?.talismanCooldownMilliseconds,
  ) ?? EMPTY_ABILITY_COOLDOWNS
  const locked = useCombatLoadoutLocked()
  useEffect(() => {
    if (!locked && !hidden) return
    setPickerTarget(null)
    setEditingTrigger(null)
    setHoveredAbilityId(null)
  }, [locked, hidden])
  // hooks 必须在早退之前调用：combat 在 undefined 与对象间切换时保持 hook 数量稳定。
  const learnedAbilityIds = useMemo(() => new Set(rawLearnedAbilityIds ?? []), [rawLearnedAbilityIds])
  const learnedAbilities = useMemo(() => {
    return abilities.filter(ability => learnedAbilityIds.has(ability.abilityId))
  }, [abilities, learnedAbilityIds])
  const hasFufaTianming = useMemo(() => Boolean(traitIds?.includes('trait.fufatianming')), [traitIds])
  const pickerOpen = !locked && pickerTarget !== null
  const inventory = useGameStoreWhenVisible(
    hidden || !pickerOpen,
    state => state.inventory,
  ) ?? EMPTY_INVENTORY_LIST
  const equippedTalismanStockKey = useGameStoreWhenVisible(
    hidden || pickerOpen || equippedTalismanIds.length === 0,
    state => {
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
    },
  ) ?? ''
  const equippedTalismanStocks = useMemo(() => {
    const map = new Map<string, number>()
    if (!equippedTalismanStockKey) return map
    for (const part of equippedTalismanStockKey.split('|')) {
      const sep = part.lastIndexOf(':')
      if (sep > 0) map.set(part.slice(0, sep), Number(part.slice(sep + 1)) || 0)
    }
    return map
  }, [equippedTalismanStockKey])
  const pickerAbilityExperiences = useGameStoreWhenVisible(
    hidden || !pickerOpen,
    state => (pickerOpen ? state.combat?.abilityExperiences : undefined),
  )
  const hoveredAbilityExp = useGameStoreWhenVisible(
    hidden || hoveredAbilityId === null,
    state => (hoveredAbilityId ? (state.combat?.abilityExperiences?.[hoveredAbilityId] ?? 0) : 0),
  )
  const abilityLevelsMap = useMemo(() => parseCombatAbilityLevelsKey(abilityLevelsKey), [abilityLevelsKey])
  const itemAmountFor = useCallback(
    (id: string) => (pickerOpen ? itemAmount(inventory, id) : (equippedTalismanStocks.get(id) ?? 0)),
    [equippedTalismanStocks, inventory, pickerOpen],
  )
  const abilityLevelFor = useCallback(
    (abilityId: string) => abilityLevelsMap.get(abilityId) ?? 1,
    [abilityLevelsMap],
  )
  const pickerTalismanItems = useMemo(() => {
    if (!pickerOpen || !hasFufaTianming) return undefined
    const autoUsedIds = new Set((combatAutoUseSlots ?? []).map(s => s.itemId).filter((id): id is string => Boolean(id)))
    return itemCatalog.filter(item =>
      item.category === 'consumable'
      && item.subCategory === 'talisman'
      && item.usableBars.includes('combat')
      && !autoUsedIds.has(item.itemId)
      && itemAmount(inventory, item.itemId) > 0,
    )
  }, [combatAutoUseSlots, hasFufaTianming, inventory, itemCatalog, pickerOpen])
  if (!hasCombat || !abilitySlots) return null

  // 装配变更统一经 sendLoadoutReplace 发送：内部完成槽位类别互斥与等级归一化。
  const update = (patch: Parameters<typeof sendLoadoutReplace>[0]) => sendLoadoutReplace(patch)
  // 重复装配按「移动」处理：assignAbilityToSlot 会把功法或符箓从原槽位移到新槽位。
  const withAbility = (index: number, abilityId: string | null) => assignAbilityToSlot(abilitySlots, index, abilityId)
  // 触发条件跟随功法或符箓：分别读写 combat.abilityTriggers / combat.consumableTriggers。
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

  const pickerValue = pickerTarget === null
    ? null
    : abilitySlots[pickerTarget.index]?.abilityId ?? null
  const currentPickerAbility = pickerValue !== null && !pickerValue.startsWith('item.')
    ? findAbilityInCatalog(abilities, pickerValue)
    : null
  const currentPickerItem = pickerValue !== null && pickerValue.startsWith('item.')
    ? findItemInCatalog(itemCatalog, pickerValue)
    : null
  const pickerTitle = pickerTarget === null
      ? ''
      : (pickerTarget.index === 0 ? t('app.combatPanel.chooseInternalTitle') : t('app.combatPanel.chooseSpellTitle', { slot: pickerTarget.index }))
  const selectPickerValue = (value: string | null) => {
    if (!pickerTarget) return
    update({ abilitySlots: withAbility(pickerTarget.index, value) })
  }

  const hasFufaji = Boolean(traitIds?.includes('trait.fufaji'))
  const fufajiLv = hasFufaji ? Math.max(1, fufajiTraitLevel) : 1
  const talismanCdPts = hasFufaji ? 400 * getTraitLevelScale(fufajiLv) : 0
  const talismanCdFactor = consumableCooldown(consumableCooldown(1, talismanCdPts), qiwuCooldownPoints)

  return (
    <div className="combat-loadout" aria-label={t('app.combatPanel.loadoutAria')}>
      {!hidden && <FabaoPanel locked={locked} />}
      {!hidden && <PartyLoadoutLock />}
      <div className="combat-slot-tray">
        <div className="combat-slot-row combat-slot-row--consumables">
          <AutoUseSlotGroup bar="combat" locked={locked} className="combat-slot-section" hidden={hidden} label={t('app.combatPanel.consumablesGroup')} labelHint={t('app.combatPanel.consumablesGroupHint')} slotGroup="potion" />
          <AutoUseSlotGroup bar="combat" locked={locked} className="combat-slot-section" hidden={hidden} label={t('app.combatPanel.generalGroup')} labelHint={t('app.combatPanel.generalGroupHint')} slotGroup="general" />
        </div>

        <section className="slot-group combat-slot-section combat-slot-section--abilities" aria-label={t('app.combatPanel.abilitiesAria')}>
          <span className="slot-group-label">{t('app.combatPanel.abilitiesGroup')}</span>
          <div className="combat-slot-grid combat-slot-grid--abilities">
            {abilitySlots.map((slot, index) => {
              const isInternal = index === 0
              const isTalismanSlot = !isInternal && Boolean(slot.abilityId?.startsWith('item.'))
              const slotTypeTag = isInternal
                ? t('app.combatPanel.slotInternal')
                : t('app.combatPanel.slotSpell', { n: index })

              if (isTalismanSlot && slot.abilityId) {
                const talismanId = slot.abilityId
                const talismanDef = findItemInCatalog(itemCatalog, talismanId)
                const metadata = resolveCatalogItemMetadata(talismanId, { itemDefinition: talismanDef, glyph: '符', tone: 'gold', t })
                const talismanName = talismanDef?.name ?? metadata.label
                const amount = itemAmount(inventory, talismanId)
                const itemTriggers = consumableTriggers?.[talismanId] ?? talismanDef?.triggers ?? []
                const triggerCount = itemTriggers.length
                const categoryLabel = resolveItemCategoryLabel(resolveItemSubCategory(talismanId, talismanDef), t)
                const remainingCdMs = talismanCooldowns[talismanId] ?? 0
                const totalCdMs = Math.max(100, Math.round((talismanDef?.cooldownSeconds ?? 60) * 1000 * talismanCdFactor))
                return (
                  <div
                    className={`conditioned-tile combat-slot-card${pickerTarget?.index === index ? ' is-picking' : ''}`}
                    key={index}
                  >
                    <ItemActionMenuPopover
                      definition={talismanDef}
                      displayContents
                      itemId={talismanId}
                      trigger="contextmenu"
                    >
                      <ItemTooltipTarget
                        amount={amount}
                        className="combat-ability-slot-shell"
                        definition={talismanDef}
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
                            setPickerTarget(prev => prev?.index === index ? null : { kind: 'ability', index, anchor })
                          }}
                          type="button"
                        >
                          <span className="abilities-slot-tag-badge">{slotTypeTag}</span>
                          <span className={`item-use-slot-shell${amount <= 0 ? ' is-depleted' : ''}`} data-rarity={metadata.rarity}>
                            <ItemTile
                              amount={amount}
                              category={categoryLabel}
                              className="combat-ability-cell"
                              itemId={talismanId}
                              level={metadata.level}
                              name={talismanName}
                              rarity={metadata.rarity}
                            />
                            {remainingCdMs > 0 && (
                              <AbilityCooldownOverlay
                                remainingMilliseconds={remainingCdMs}
                                totalMilliseconds={totalCdMs}
                              />
                            )}
                          </span>
                        </button>
                      </ItemTooltipTarget>
                    </ItemActionMenuPopover>
                    {!locked && (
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
                        {t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? triggerCount : '' })}
                      </button>
                    )}
                  </div>
                )
              }

              const ability = slot.abilityId ? findAbilityInCatalog(abilities, slot.abilityId) : undefined
              const abilityIconUrl = resolveItemIconUrl(ability?.abilityId)
              const ribbonLabel = isInternal
                ? t('app.combatPanel.internalRibbon')
                : t('app.combatPanel.spellRibbon')
              const emptyBtnLabel = isInternal
                ? t('app.combatPanel.chooseInternal')
                : t('app.combatPanel.chooseSpell')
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
                    setPickerTarget(prev => prev?.index === index ? null : { kind: 'ability', index, anchor })
                  }}
                  type="button"
                >
                  <span className={`abilities-slot-tag-badge${isInternal ? ' is-internal' : ''}`}>
                    {slotTypeTag}
                  </span>
                  {ability ? (
                    <span className="item-tile combat-ability-cell" data-rarity={isInternal ? 'emperor' : 'mystic'}>
                      <span className="item-type-ribbon" aria-hidden="true"><span>{ribbonLabel}</span></span>
                      {abilityIconUrl
                        ? <img alt={resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)} className="item-tile-icon" decoding="async" draggable={false} src={abilityIconUrl} />
                        : <strong className="item-tile-name">{resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)}</strong>}
                      {(() => {
                        const cornerCost = formatAbilityCornerCost(ability, t)
                        return cornerCost !== null ? <span className="item-corner item-corner--bottom-right">{cornerCost}</span> : null
                      })()}
                      {(abilityCooldowns[ability.abilityId] ?? 0) > 0 && (
                        <AbilityCooldownOverlay
                          remainingMilliseconds={abilityCooldowns[ability.abilityId]}
                          totalMilliseconds={ability.cooldownMilliseconds ?? 0}
                        />
                      )}
                      <span aria-hidden="true" className="item-tile-glow" />
                    </span>
                  ) : (
                    <span className="abilities-slot-empty-label">{emptyBtnLabel}</span>
                  )}
                </button>
              )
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
                  className={`combat-slot-card${pickerTarget?.index === index ? ' is-picking' : ''}`}
                  condition={!locked && ability ? {
                    ariaLabel: t('app.combatPanel.editTriggersAria', { name: ability.name, count: triggerCount }),
                    hasTriggers: triggerCount > 0,
                    label: t('app.combatPanel.triggerConditionBtn', { count: triggerCount > 0 ? triggerCount : '' }),
                    onClick: () => setEditingTrigger({ kind: 'ability', id: ability.abilityId }),
                    title: t('app.combatPanel.editTriggersTitle'),
                  } : null}
                  content={ability ? describeAbility(ability, slotLevel) : null}
                  extras={ability && (
                    /* 装配等级恒等于已参悟等级（调低无收益），展示为静态徽标而非输入框 */
                    <span className="combat-ability-level-control">
                      <span aria-hidden="true">Lv.</span>
                      <span className="combat-ability-level-value">{slotLevel}</span>
                    </span>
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
            })}
          </div>
        </section>
      </div>

      <AbilityGridPicker
        readLoadout={() => ({ slots: abilitySlots.map(s => s.abilityId), traits: traitIds, conditions: abilityTriggers })}
        abilities={learnedAbilities}
        abilityExperiences={pickerOpen ? pickerAbilityExperiences : undefined}
        allowEmpty
        anchor={pickerTarget?.anchor ?? null}
        itemAmountFor={itemAmountFor}
        levelFor={abilityLevelFor}
        onClose={() => setPickerTarget(null)}
        onEditCondition={
          currentPickerAbility
            ? () => setEditingTrigger({ kind: 'ability', id: currentPickerAbility.abilityId })
            : currentPickerItem
              ? () => setEditingTrigger({ kind: 'item', id: currentPickerItem.itemId })
              : undefined
        }
        onSelect={selectPickerValue}
        open={pickerOpen}
        slotIndex={pickerTarget?.index}
        talismanItems={pickerTalismanItems}
        title={pickerTitle}
        triggerCount={
          currentPickerAbility
            ? (abilityTriggers?.[currentPickerAbility.abilityId]?.length ?? 0)
            : currentPickerItem
              ? ((consumableTriggers?.[currentPickerItem.itemId] ?? currentPickerItem.triggers ?? []).length)
              : 0
        }
        value={pickerValue}
      />
      {!locked && editingTrigger !== null && (
        <CombatTriggerEditor
          entityId={editingTrigger.id} traits={traitIds}
          allowBasicAttackHold={editingTrigger.kind === 'ability'
            && findAbilityInCatalog(abilities, editingTrigger.id)?.discipline !== 'internal'}
          defaultTriggers={editingTrigger.kind === 'item'
            ? (findItemInCatalog(itemCatalog, editingTrigger.id)?.triggers ?? [])
            : resolveAbilityDefaultTriggers(findAbilityInCatalog(abilities, editingTrigger.id), traitIds)}
          initialTriggers={editingTrigger.kind === 'item'
            ? (consumableTriggers?.[editingTrigger.id] ?? findItemInCatalog(itemCatalog, editingTrigger.id)?.triggers ?? [])
            : (abilityTriggers?.[editingTrigger.id]
              ?? resolveAbilityDefaultTriggers(findAbilityInCatalog(abilities, editingTrigger.id), traitIds))}
          onClose={() => setEditingTrigger(null)}
          onSave={saveTriggers}
          onUseDefaults={resetTriggersDefault}
          open
          title={t('app.combatPanel.triggerEditorTitle', {
            name: editingTrigger.kind === 'item'
              ? resolveAssetName(t, editingTrigger.id, findItemInCatalog(itemCatalog, editingTrigger.id)?.name)
              : resolveLocalizedEntityName(t, 'ability', editingTrigger.id, findAbilityInCatalog(abilities, editingTrigger.id)?.name),
          })}
        />
      )}
    </div>
  )
})

/**
 * 历练页面：常驻行动（修炼类，默认全图可行、地点可用 excludedNodeIds 裁剪）+
 * 按技艺归属分组的地点行动（采集/挖掘等，组名跟随技艺并展示当前技艺等级）+ 讨伐战斗行动。
 */
const ExplorationPage = memo(function ExplorationPage({ hidden }: { hidden: boolean }): React.JSX.Element {
  const t = useT()
  const [hasBeenVisible, setHasBeenVisible] = useState(!hidden)
  if (!hidden && !hasBeenVisible) setHasBeenVisible(true)
  const actions = useGameStoreWhenVisible(hidden, state => state.actions)
  const maps = useGameStoreWhenVisible(hidden, state => state.maps)
  const dungeons = useGameStoreWhenVisible(hidden, state => state.dungeons)
  const worldNodeId = useGameStoreWhenVisible(hidden, state => state.world.nodeId)
  const worldAnchorNodeId = useGameStoreWhenVisible(hidden, state => state.world.anchorNodeId ?? null)
  const worldLingtianPools = useGameStoreWhenVisible(hidden, state => state.world.lingtianPools)
  const itemCatalog = useGameStoreWhenVisible(hidden, state => state.items)
  const equipmentCatalog = useGameStoreWhenVisible(hidden, state => state.equipment)
  const encounters = useGameStoreWhenVisible(hidden, state => state.encounters)
  const worldLocationName = useGameStoreWhenVisible(hidden, state => state.world.locationName) ?? ''
  const expTechLevelsSig = useGameStoreWhenVisible(hidden, state => selectTechniqueLevelsSignature(state.combat?.techniqueExperiences, TECHNIQUE_IDS))
  const expTechLevels = useMemo(() => parseTechniqueLevelsSignature(expTechLevelsSig ?? ''), [expTechLevelsSig])
  const realmLevel = useGameStoreWhenVisible(hidden, state => state.stats.realmLevel)
  const consciousness = useGameStoreWhenVisible(hidden, state => resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0))
  const [selectedAction, setSelectedAction] = useState<ActionDefinition | null>(null)
  const effectiveCurrentNodeId = worldAnchorNodeId ?? worldNodeId
  // 地图点选异地节点后跳转历练页的预览节点：校验节点存在、非异地私有驻地且已感知，防止陈旧焦点残留或越权预览隐藏点
  const rawFocusNodeId = useUiStore(state => state.explorationFocusNodeId)
  const setExplorationFocusNodeId = useUiStore(state => state.setExplorationFocusNodeId)
  const focusedNode = useMemo(() => {
    if (!rawFocusNodeId || rawFocusNodeId === worldNodeId || rawFocusNodeId === effectiveCurrentNodeId) return null
    if (isResidenceNodeId(rawFocusNodeId)) return null
    for (const map of maps) {
      const found = map.nodes.find(node => node.nodeId === rawFocusNodeId)
      if (found) return isWorldNodePerceived(found, consciousness, effectiveCurrentNodeId) ? found : null
    }
    return null
  }, [rawFocusNodeId, worldNodeId, effectiveCurrentNodeId, maps, consciousness])
  const focusNodeId = focusedNode?.nodeId ?? null
  const viewingNodeId = focusNodeId ?? effectiveCurrentNodeId
  const awayFromCurrentNode = focusNodeId !== null
  const viewingNodeName = useMemo(() => (
    focusedNode ? resolveLocalizedEntityName(t, 'location', focusedNode.nodeId, focusedNode.name) : ''
  ), [focusedNode, t])
  const anchorDisplayName = useMemo(() => {
    if (!worldAnchorNodeId) return ''
    for (const map of maps) {
      const found = map.nodes.find(node => node.nodeId === worldAnchorNodeId)
      if (found) return resolveLocalizedEntityName(t, 'location', found.nodeId, found.name)
    }
    return resolveLocalizedEntityName(t, 'location', worldAnchorNodeId)
  }, [worldAnchorNodeId, maps, t])
  const lingtianPoolByAction = useMemo(() => {
    const map = new Map<string, LingtianPoolView>()
    if (!awayFromCurrentNode && worldLingtianPools?.length) {
      for (const pool of worldLingtianPools) {
        map.set(pool.actionId, pool)
      }
    }
    return map
  }, [awayFromCurrentNode, worldLingtianPools])

  const visibleActions = useMemo(() => actions.filter(action => (
    !action.hiddenFromCatalog
      && action.executionKind !== 'travel'
      && action.executionKind !== 'tribulation'
      && (action.type === 'exploration' || action.type === 'combat' || action.type === 'cultivation')
      && (isActionAvailableAtNode(action, viewingNodeId) || (!awayFromCurrentNode && lingtianPoolByAction.has(action.id)))
  )), [actions, viewingNodeId, awayFromCurrentNode, lingtianPoolByAction])

  // 分组顺序：常驻（cultivation）→ 技艺组（technique 归属，随技艺等级）→ 历练（无技艺探索）→ 讨伐（combat）→ 追忆副本（dungeon）
  const groups = useMemo(() => {
    interface ActionGroup { key: string; label: string; actions: ActionDefinition[] }
    const result: ActionGroup[] = []
    const resident: ActionDefinition[] = []
    const cultivations: ActionDefinition[] = []
    const hunts: ActionDefinition[] = []
    const dungeonActions: ActionDefinition[] = []
    const others: ActionDefinition[] = []
    const byTechnique = new Map<string, ActionDefinition[]>()
    for (const action of visibleActions) {
      if (action.type === 'cultivation') { cultivations.push(action); continue }
      if (action.executionKind === 'dungeon') { dungeonActions.push(action); continue }
      if (action.type === 'combat') { hunts.push(action); continue }
      if (action.technique) {
        const list = byTechnique.get(action.technique) ?? []
        list.push(action)
        byTechnique.set(action.technique, list)
        continue
      }
      others.push(action)
    }
    // 自动选取自身等级可以使用的最高等级的修炼，修炼行动只会显示一个
    if (cultivations.length > 0) {
      const currentRealmLevel = realmLevel ?? 1
      const available = cultivations.filter(a => (a.level ?? 1) <= currentRealmLevel)
      const best = available.length > 0
        ? available.reduce((prev, curr) => (curr.level ?? 1) > (prev.level ?? 1) ? curr : prev)
        : cultivations.reduce((prev, curr) => (curr.level ?? 1) < (prev.level ?? 1) ? curr : prev)
      resident.push(best)
    }
    if (resident.length > 0) result.push({ key: 'resident', label: t('app.combatPanel.residentActions'), actions: resident })
    for (const id of TECHNIQUE_IDS) {
      const list = byTechnique.get(id)
      if (!list || list.length === 0) continue
      const level = expTechLevels[id] ?? 0
      const sortedList = [...list].sort((a, b) => {
        const diff = resolveActionLevel(a, itemCatalog, equipmentCatalog, encounters) - resolveActionLevel(b, itemCatalog, equipmentCatalog, encounters)
        if (diff !== 0) return diff
        return a.id.localeCompare(b.id)
      })
      result.push({
        key: `technique:${id}`,
        label: t('app.combatPanel.techniqueGroup', { name: t(`insight.technique.${id}`), level }),
        actions: sortedList,
      })
    }
    if (others.length > 0) result.push({ key: 'other', label: t('app.combatPanel.otherActions'), actions: others })
    if (hunts.length > 0) result.push({ key: 'combat', label: t('app.combatPanel.huntActions'), actions: hunts })
    if (dungeonActions.length > 0) result.push({ key: 'dungeon', label: t('app.combatPanel.dungeonActions'), actions: dungeonActions })
    return result
  }, [realmLevel, expTechLevels, t, visibleActions, itemCatalog, equipmentCatalog, encounters])

  const closeModal = useCallback(() => setSelectedAction(null), [])
  useEffect(() => {
    if (hidden) setSelectedAction(null)
  }, [hidden])
  const selectedDungeon = useMemo(
    () => (selectedAction?.executionKind === 'dungeon'
      ? dungeons.find(d => d.dungeonId === selectedAction.id) ?? null
      : null),
    [selectedAction, dungeons],
  )

  return (
    <section className="panel skill-page" hidden={hidden}>
      <header className="panel-header exploration-header">
        <div className="exploration-header-main">
          <h2>{t('app.nav.exploration')}</h2>
          {awayFromCurrentNode ? (
            <>
              <span className="location-sub-badge is-remote">
                {t('app.action.remoteLocationBadge', { name: viewingNodeName })}
              </span>
              <button
                className="ghost-button exploration-back-btn"
                onClick={() => setExplorationFocusNodeId(null)}
                type="button"
              >
                <span>{t('app.action.backToCurrentLocation')}</span>
              </button>
            </>
          ) : (
            worldLocationName && (
              <span className="location-sub-badge">
                {resolveWorldLocationName({ nodeId: worldNodeId ?? null, locationName: worldLocationName })}
                {anchorDisplayName ? ` · ${anchorDisplayName}` : ''}
              </span>
            )
          )}
        </div>
        <TiliBadge active={!hidden} variant="panel" />
      </header>
      {hasBeenVisible && (
        <>
          <div className="action-sections">
            {groups.map(group => (
              <div className="action-group-section" key={group.key}>
                <span className="slot-group-label">{group.label}</span>
                <div className="action-group-list">
                  {group.actions.map(action => {
                    const isNative = isActionAvailableAtNode(action, viewingNodeId)
                    const lingtianPool = !awayFromCurrentNode && !isNative ? (lingtianPoolByAction.get(action.id) ?? null) : null
                    return (
                      <ActionCard
                        action={action}
                        hidden={hidden}
                        key={action.id}
                        lingtianPool={lingtianPool}
                        nodeId={awayFromCurrentNode ? viewingNodeId : undefined}
                        onOpen={setSelectedAction}
                      />
                    )
                  })}
                </div>
              </div>
            ))}
            {visibleActions.length === 0 && <p className="location-action-empty">{t('app.action.locationActionEmpty')}</p>}
          </div>
          <AutoUse bar="exploration" hidden={hidden} />
          {selectedAction && selectedAction.executionKind === 'dungeon' ? (
            <DungeonModal dungeon={selectedDungeon} onClose={closeModal} open={selectedDungeon !== null} />
          ) : (
            selectedAction && <ActionModal action={selectedAction} nodeId={awayFromCurrentNode ? viewingNodeId : undefined} onClose={closeModal} />
          )}
        </>
      )}
    </section>
  )
})

type MapSubTab = 'map' | NearbyTab

/** 地图页子选项卡配置：地图本体 + 附近面板的妖兽/修士/建筑三视图 */
const MAP_TABS: ReadonlyArray<{ id: MapSubTab; labelKey: 'tabMap' | 'tabMonsters' | 'tabPeople' | 'tabBuildings' }> = [
  { id: 'map', labelKey: 'tabMap' },
  { id: 'monsters', labelKey: 'tabMonsters' },
  { id: 'people', labelKey: 'tabPeople' },
  { id: 'buildings', labelKey: 'tabBuildings' },
]

/**
 * 大地图与周边环境页面（包含修仙大地图与当前节点同域道友/灵地建筑）
 */
const MapPage = memo(function MapPage({ hidden }: { hidden: boolean }): React.JSX.Element {
  const t = useT()
  const activeSubTab = useUiStore(state => state.mapSubTab)
  const setActiveSubTab = useUiStore(state => state.setMapSubTab)
  // 地图本体首次可见才挂载：避免应用启动即构建全图索引、挂视口观测并在后台补丁中重渲染。
  // 首次挂载后常驻不卸载，漫游视口、选中地点与运镜状态与改造前完全一致。
  const [hasBeenVisible, setHasBeenVisible] = useState(!hidden)
  if (!hidden && !hasBeenVisible) setHasBeenVisible(true)

  return (
    <section className="panel expedition-page" hidden={hidden}>
      <header className="panel-header expedition-header">
        <nav aria-label={t('app.combatPanel.tabsAria')} className="expedition-tabs" role="tablist">
          {MAP_TABS.map(tab => (
            <button
              aria-selected={activeSubTab === tab.id}
              className={activeSubTab === tab.id ? 'active' : ''}
              key={tab.id}
              onClick={() => setActiveSubTab(tab.id)}
              role="tab"
              type="button"
            >{t(`app.combatPanel.${tab.labelKey}`)}</button>
          ))}
        </nav>
      </header>
      <div className="expedition-content">
        {hasBeenVisible && activeSubTab === 'map' && <WorldMapPanel hidden={hidden} />}
        {hasBeenVisible && !hidden && activeSubTab !== 'map' && <NearbyPanel tab={activeSubTab} />}
      </div>
    </section>
  )
})

/**
 * 战斗与战备详情页面（包含九宫格战场对决、战况实时监控、功法与战斗消耗品装配）
 */
const CombatDetailsPage = memo(function CombatDetailsPage({ hidden }: { hidden: boolean }): React.JSX.Element {
  const t = useT()
  const [hasBeenVisible, setHasBeenVisible] = useState(!hidden)
  // 只延迟首次查看：后续切回其它页签不卸载战场，保留详情、动画与观察目标生命周期。
  if (!hidden && !hasBeenVisible) setHasBeenVisible(true)
  const [selectedAction, setSelectedAction] = useState<ActionDefinition | null>(null)
  const [reportOpen, setReportOpen] = useState(false)
  const [portraitExpanded, setPortraitExpanded] = useState(false)
  const closeModal = useCallback(() => setSelectedAction(null), [])
  const closeReport = useCallback(() => setReportOpen(false), [])
  const togglePortraitExpanded = useCallback(() => setPortraitExpanded(prev => !prev), [])
  const expanded = !hidden && portraitExpanded
  const compactCombatRateBar = useMediaQuery('(max-width: 640px)')

  // 切离详情页时退出竖屏全屏并收起页面内挂载的 Portal 弹窗，避免遮挡目标页签。
  useEffect(() => {
    if (hidden) {
      setPortraitExpanded(false)
      setSelectedAction(null)
      setReportOpen(false)
    }
  }, [hidden])

  // 竖屏专注全屏下支持 Esc 快捷恢复（仅在当前确处竖屏且无顶层模态窗时接管）。
  useEffect(() => {
    if (!expanded) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposingKeyEvent(event) || event.defaultPrevented || hasOpenModalLayer() || hasOpenEscPopover()) return
      if (!window.matchMedia('(orientation: portrait)').matches) return
      event.preventDefault()
      setPortraitExpanded(false)
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [expanded])

  return (
    <section
      className={`panel expedition-page${expanded ? ' is-combat-detail-expanded' : ''}`}
      data-tour="combat-detail"
      hidden={hidden}
    >
      <header className="panel-header combat-detail-panel-header">
        <h2>{t('app.nav.combat')}</h2>
        <div className="combat-detail-header-actions">
          {!compactCombatRateBar && <CombatHeaderRateBar hidden={hidden} />}
          <button
            className="ghost-button battle-report-open"
            onClick={() => setReportOpen(true)}
            type="button"
          >
            {t('combat.report.title')}
          </button>
        </div>
        <button
          aria-expanded={expanded}
          aria-label={t(expanded ? 'combat.detail.restoreAria' : 'combat.detail.expandAria')}
          className="combat-detail-expand-btn"
          onClick={togglePortraitExpanded}
          title={t(expanded ? 'combat.detail.restoreAria' : 'combat.detail.expandAria')}
          type="button"
        >
          <svg
            aria-hidden="true"
            fill="none"
            height="15"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="1.7"
            viewBox="0 0 16 16"
            width="15"
          >
            {expanded ? (
              <>
                <path d="M9 3.5V7H12.5" />
                <path d="M13.5 2.5L9 7" />
                <path d="M3.5 9H7V12.5" />
                <path d="M2.5 13.5L7 9" />
              </>
            ) : (
              <>
                <path d="M9.5 2.5H13.5V6.5" />
                <path d="M13.5 2.5L8.75 7.25" />
                <path d="M6.5 13.5H2.5V9.5" />
                <path d="M2.5 13.5L7.25 8.75" />
              </>
            )}
          </svg>
        </button>
      </header>
      <div className="expedition-content expedition-content--duel">
        {compactCombatRateBar && (
          <div className="combat-mobile-rate-strip">
            <CombatHeaderRateBar hidden={hidden} />
          </div>
        )}
        <div className="expedition-duel">
          {hasBeenVisible && (
            <Suspense fallback={<PanelLoading label={t('app.nav.combat')} />}>
              <CombatArena hidden={hidden} onOpenAction={setSelectedAction} />
            </Suspense>
          )}
          {hasBeenVisible && (
            <div className="expedition-duel-config">
              <CombatLoadoutPanel hidden={hidden} />
            </div>
          )}
        </div>
      </div>
      <Modal
        className="battle-report-modal"
        labelledBy="battle-report-panel-title"
        onClose={closeReport}
        open={reportOpen}
        size="medium"
      >
        <StatsPanel />
      </Modal>
      {selectedAction && <ActionModal action={selectedAction} onClose={closeModal} />}
    </section>
  )
})



/**
 * 移动端底部导航栏：7 个一级分组 + 组内子行。
 *
 * 分组与组内页签真源在 `mobileNav.ts`；本组件只负责渲染与点击编排：
 * - 点击非当前分组 → 切到该组记忆页签并展开子行（一次点击直达内容）；
 * - 点击当前分组 → 不变签（子行本就展开，重复点可选子项）；
 * - 组内子项点击 → 切换页签，子行保持展开。
 * 子行高度经 `--mobile-nav-offset` 反写页面底部占位，避免内容被遮。
 */
const BottomNav = memo(function BottomNav(): React.JSX.Element {
  const t = useT()
  const activeTab = useUiStore(state => state.activeTab)
  const setActiveTab = useUiStore(state => state.setActiveTab)
  const activateGroup = useUiStore(state => state.activateMobileNavGroup)
  const navRef = useRef<HTMLElement>(null)
  const activeGroupId = mobileNavGroupIdOf(activeTab)
  const activeGroup = mobileNavGroupById(activeGroupId)

  // 未读与邀请角标必须上提到一级分组：日志/同道沉到「更多」子行后，
  // 若不在分组层露出计数，私聊与组队邀请会完全静默。分组角标取两者之和，
  // 子行各自只显示自己的那一份（日志显示未读数、同道显示有多少条邀请）。
  const unreadCounts = useLogUnreadStore(state => state.unreadCounts)
  const partyInvitation = useSocialStore(state => state.partyInvitation)
  const checkinSummary = useCheckinStore(state => state.summary)
  const checkinStatus = useCheckinStore(state => state.status)
  const marketNpcOfferCount = useMarketStore(state => state.npcOfferBadgeCount)
  const forumUnreadCount = useForumStore(state => state.unreadQuestionCount)
  const logUnread = useMemo(() => computeTotalLogUnreadBadge(unreadCounts), [unreadCounts])
  const inviteBadge = partyInvitation ? 1 : 0
  const socialBadge = inviteBadge + forumUnreadCount
  const checkinBadge = hasCheckinRedDot(checkinSummary, checkinStatus) ? 1 : 0
  const moreBadge = logUnread + socialBadge + checkinBadge
  /** 子行各自角标：日志只报未读条数，同道汇总邀请与论坛未读提问数，签到提示未签，坊市提示云游散修传音议价 */
  const subBadge = (tab: TabId): number => (
    tab === 'log' ? logUnread
      : tab === 'social' ? socialBadge
        : tab === 'checkin' ? checkinBadge
          : tab === 'market' ? marketNpcOfferCount
            : 0
  )

  // 子行高度随内容（技艺条比纯文字子行高，同道在「更多」子行之上叠加通用二级行）变化，用实测高度反写 CSS 变量驱动底部占位。
  const subVisible = activeGroup.subNav !== 'none'
  const socialSubVisible = activeTab === 'social'
  useLayoutEffect(() => {
    const node = navRef.current
    if (!node) return undefined
    const root = document.documentElement
    const apply = () => root.style.setProperty('--mobile-nav-offset', `${node.getBoundingClientRect().height}px`)
    apply()
    if (typeof ResizeObserver !== 'function') return undefined
    const observer = new ResizeObserver(apply)
    observer.observe(node)
    return () => observer.disconnect()
  }, [subVisible, socialSubVisible, activeGroupId])

  return (
    <nav aria-label={t('app.nav.mobileNavAria')} className="bottom-nav" ref={navRef}>
      {socialSubVisible && (
        <div className="bottom-sub-nav bottom-sub-nav--social">
          <SocialSubTabs forumUnreadBadge={forumUnreadCount} inviteBadge={inviteBadge} />
        </div>
      )}
      {subVisible && (
        <div className="bottom-sub-nav">
          {activeGroup.subNav === 'crafting'
            ? <CraftingModeTabs />
            : activeGroup.tabs.length > 1 && (
              <div aria-label={t(`app.nav.${activeGroup.labelKey}`)} className="bottom-sub-tabs" role="tablist">
                {activeGroup.tabs.map(tab => (
                  <button
                    aria-selected={activeTab === tab}
                    className={`bottom-sub-tab-btn${activeTab === tab ? ' active' : ''}`}
                    data-tour={tab === 'map' ? 'nav-map' : undefined}
                    key={tab}
                    onClick={() => setActiveTab(tab)}
                    role="tab"
                    type="button"
                  >
                    <span className="bottom-sub-tab-glyph" aria-hidden="true"><Icon name={TAB_ICON[tab]} /></span>
                    <span className="bottom-sub-tab-text">{t(`app.nav.${tab}`)}</span>
                    {subBadge(tab) > 0 && activeTab !== tab && (
                      <span className="bottom-sub-tab-badge">{subBadge(tab) > 99 ? '99+' : subBadge(tab)}</span>
                    )}
                  </button>
                ))}
              </div>
            )}
        </div>
      )}
      <div className="bottom-nav-row">
        {MOBILE_NAV_GROUPS.map(group => {
          const isActive = group.id === activeGroupId
          const badge = group.id === 'more' ? moreBadge : group.id === 'market' ? marketNpcOfferCount : 0
          return (
            <button
              aria-current={isActive ? 'page' : undefined}
              className={isActive ? 'active' : ''}
              key={group.id}
              onClick={() => activateGroup(group.id)}
              type="button"
            >
              <span className="bottom-glyph" aria-hidden="true">
                <Icon name={group.icon} />
                {badge > 0 && <span className="bottom-glyph-badge">{badge > 99 ? '99+' : badge}</span>}
              </span>
              <span>{t(`app.nav.${group.labelKey}`)}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
})

/**
 * 全局浮动操作提示气泡（自动定时消失）
 */
const Notice = memo(function Notice(): React.JSX.Element | null {
  const notice = useGameStore(state => state.notice)
  const noticeSeq = useGameStore(state => state.noticeSeq)
  const setNotice = useGameStore(state => state.setNotice)

  useEffect(() => {
    if (!notice) return undefined
    const timer = window.setTimeout(() => setNotice(null), 2600)
    return () => window.clearTimeout(timer)
  }, [notice, noticeSeq, setNotice])

  return notice ? <div className="notice" key={noticeSeq} role="status">{notice}</div> : null
})

/**
 * 道化太初客户端顶层根组件
 * 负责应用初始化、鉴权状态路由（登录页 / 连接加载页 / 错误重试页 / 游戏主舞台）以及响应式多列布局渲染
 */
export default function App(): React.JSX.Element {
  useEffect(() => {
    gameClient.prepareQueueHint = prepareQueueHint
    return () => { gameClient.prepareQueueHint = undefined }
  }, [])
  const t = useT()
  const activeTab = useUiStore(state => state.activeTab)
  const mailOpen = useUiStore(state => state.mailOpen)
  const setMailOpen = useUiStore(state => state.setMailOpen)
  const mobileLayout = useMobileLayout()
  const logPanelVisible = !mobileLayout || activeTab === 'log'
  useEffect(() => {
    useLogUnreadStore.getState().setPanelVisible(logPanelVisible)
  }, [logPanelVisible])
  const connection = useGameStore(state => state.connection)
  const hasReceivedSnapshot = useGameStore(state => state.hasReceivedSnapshot)
  const disconnectReason = useGameStore(state => state.disconnectReason)
  const zongmenPlayerId = useGameStore(state => state.playerId)
  useArenaTitles(connection === 'online' && hasReceivedSnapshot)
  const idleModeOpen = useUiStore(state => state.idleModeOpen)
  const setIdleModeOpen = useUiStore(state => state.setIdleModeOpen)
  useEffect(() => {
    if (connection !== 'online' || !hasReceivedSnapshot) {
      useZongmenStore.getState().reset()
      useDongfuStore.getState().reset()
      return
    }
    if (idleModeOpen) return
    const refresh = (): void => {
      if (document.visibilityState !== 'visible') return
      void useZongmenStore.getState().refresh(undefined, { silent: true })
      void useDongfuStore.getState().refresh({ silent: true })
    }
    refresh()
    const timer = window.setInterval(refresh, 15_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [connection, hasReceivedSnapshot, zongmenPlayerId, idleModeOpen])

  const tabBlocked = useAntiMultiOpenStore(state => state.tabBlocked)
  const currentAccount = useAccountStore(state => state.currentAccount)
  const sessionChecked = useAccountStore(state => state.sessionChecked)
  const restoreSession = useAccountStore(state => state.restoreSession)
  const logout = useAccountStore(state => state.logout)
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const simulatorOpen = useUiStore(state => state.simulatorOpen)
  const setSimulatorOpen = useUiStore(state => state.setSimulatorOpen)
  const awakenResults = useUiStore(state => state.awakenResults)
  const tutorialStep = useGameStore(state => state.tutorialStep)
  const tutorialOverlayActive = useUiStore(state => state.tutorialOverlayActive)
  const helpPromptOpen = useUiStore(state => state.helpPromptOpen)
  const helpModalOpen = useUiStore(state => state.helpModalOpen)
  const setHelpModalOpen = useUiStore(state => state.setHelpModalOpen)
  const auctionModalOpen = useUiStore(state => state.auctionModalOpen)
  const checkinModalOpen = useUiStore(state => state.checkinModalOpen)
  const setCheckinModalOpen = useUiStore(state => state.setCheckinModalOpen)
  const checkinSummary = useCheckinStore(state => state.summary)
  const checkinStatus = useCheckinStore(state => state.status)
  const checkinDismissedDay = useCheckinStore(state => state.dismissedDayIndex)
  const [catalogReady, setCatalogReady] = useState(false)
  const latestNoticeEntry = useMemo(() => resolveLatestNoticeEntry(), [])
  const dismissedSessionNoticeIdsRef = useRef<Set<string>>(new Set())
  const [changelogNoticeOpen, setChangelogNoticeOpen] = useState(false)
  const serverClockAnchorRef = useRef<{ serverSec: number; clientMs: number } | null>(null)
  const lastChinaDayIndexRef = useRef<number | null>(null)

  useEffect(() => {
    const syncServerClock = (serverSec: number): void => {
      if (serverSec <= 0) return
      serverClockAnchorRef.current = { serverSec, clientMs: Date.now() }
      const dayIndex = getChinaDayIndex(serverSec)
      if (lastChinaDayIndexRef.current === null) {
        lastChinaDayIndexRef.current = dayIndex
      } else if (dayIndex > lastChinaDayIndexRef.current && connection === 'online' && hasReceivedSnapshot) {
        lastChinaDayIndexRef.current = dayIndex
        void useCheckinStore.getState().refreshStatus({ silent: true })
      }
    }
    let prevServerSec = useGameStore.getState().serverTimeUnixSeconds
    syncServerClock(prevServerSec)
    return useGameStore.subscribe(state => {
      if (state.serverTimeUnixSeconds === prevServerSec) return
      prevServerSec = state.serverTimeUnixSeconds
      syncServerClock(state.serverTimeUnixSeconds)
    })
  }, [connection, hasReceivedSnapshot])

  useEffect(() => {
    if (!catalogReady || !hasReceivedSnapshot || connection !== 'online' || tabBlocked || !currentAccount) {
      return undefined
    }
    const resolveEstimatedNowSec = (): number => {
      const anchor = serverClockAnchorRef.current
      if (!anchor) return Math.floor(Date.now() / 1000)
      return anchor.serverSec + (Date.now() - anchor.clientMs) / 1000
    }
    if (lastChinaDayIndexRef.current === null) {
      lastChinaDayIndexRef.current = getChinaDayIndex(resolveEstimatedNowSec())
    }
    let timerId: number | undefined
    const scheduleNextMidnight = (): void => {
      const estimatedNow = resolveEstimatedNowSec()
      const refreshOnDayRollover = (nowSec: number): void => {
        void useCheckinStore.getState().refreshStatus({ silent: true })
        const mcExpiry = useCheckinStore.getState().status?.monthlyCardExpiresAtUnixSeconds
          ?? useCheckinStore.getState().summary?.monthlyCardExpiresAtUnixSeconds
          ?? null
        if (mcExpiry !== null && mcExpiry > getNextChinaResetUnixSeconds(nowSec) - SECONDS_PER_DAY) {
          void useMailStore.getState().refreshList({ silent: true })
        }
      }
      const currentDay = getChinaDayIndex(estimatedNow)
      if (lastChinaDayIndexRef.current !== null && currentDay > lastChinaDayIndexRef.current) {
        lastChinaDayIndexRef.current = currentDay
        refreshOnDayRollover(estimatedNow)
      }
      const delayMs = computeMsUntilNextChinaMidnight(estimatedNow)
      timerId = window.setTimeout(() => {
        const nowAtFire = resolveEstimatedNowSec()
        const firedDay = getChinaDayIndex(nowAtFire)
        if (lastChinaDayIndexRef.current === null || firedDay > lastChinaDayIndexRef.current) {
          lastChinaDayIndexRef.current = firedDay
          refreshOnDayRollover(nowAtFire)
        }
        scheduleNextMidnight()
      }, delayMs)
    }
    scheduleNextMidnight()
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return
      const nowSec = resolveEstimatedNowSec()
      const nowDay = getChinaDayIndex(nowSec)
      if (lastChinaDayIndexRef.current !== null && nowDay > lastChinaDayIndexRef.current) {
        lastChinaDayIndexRef.current = nowDay
        void useCheckinStore.getState().refreshStatus({ silent: true })
        const mcExpiry = useCheckinStore.getState().status?.monthlyCardExpiresAtUnixSeconds
          ?? useCheckinStore.getState().summary?.monthlyCardExpiresAtUnixSeconds
          ?? null
        if (mcExpiry !== null && mcExpiry > getNextChinaResetUnixSeconds(nowSec) - SECONDS_PER_DAY) {
          void useMailStore.getState().refreshList({ silent: true })
        }
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      if (timerId !== undefined) window.clearTimeout(timerId)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [catalogReady, hasReceivedSnapshot, connection, tabBlocked, currentAccount])

  // 在线可见态低频同步云游散修传音议价红点（单行聚合查询，30s 间隔，页面切后台自动休眠）。
  useEffect(() => {
    if (!catalogReady || !hasReceivedSnapshot || connection !== 'online' || tabBlocked || !currentAccount?.playerId) {
      useMarketStore.getState().setNpcOfferBadgeCount(0)
      return undefined
    }
    if (idleModeOpen) return undefined
    const playerId = currentAccount.playerId
    const generation = getSessionGeneration()
    let disposed = false
    let activeController: AbortController | null = null
    const poll = () => {
      if (disposed || document.visibilityState !== 'visible') return
      activeController?.abort()
      const currentController = new AbortController()
      activeController = currentController
      void fetchMarketNpcOfferSummary(playerId, currentController.signal)
        .then(summary => {
          if (
            !disposed &&
            activeController === currentController &&
            !currentController.signal.aborted &&
            generation === getSessionGeneration()
          ) {
            useMarketStore.getState().setNpcOfferBadgeCount(summary.pendingCount + summary.acceptingCount)
          }
        })
        .catch(() => {})
    }
    poll()
    const timer = window.setInterval(poll, 30_000)
    const onVis = () => { if (document.visibilityState === 'visible') poll() }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      disposed = true
      activeController?.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [catalogReady, hasReceivedSnapshot, connection, tabBlocked, currentAccount, idleModeOpen])

  useEffect(() => {
    if ((!currentAccount || tabBlocked) && idleModeOpen) {
      setIdleModeOpen(false)
    }
  }, [currentAccount, tabBlocked, idleModeOpen, setIdleModeOpen])

  useEffect(() => {
    if (!catalogReady || !hasReceivedSnapshot || connection !== 'online' || tabBlocked || !currentAccount || idleModeOpen) {
      return
    }
    if (tutorialStep < TUTORIAL_DONE || tutorialOverlayActive || helpPromptOpen || helpModalOpen || awakenResults || changelogNoticeOpen) {
      return
    }
    if (!hasCheckinRedDot(checkinSummary, checkinStatus)) {
      return
    }
    const activeDayIndex = checkinStatus?.dayIndex ?? checkinSummary?.dayIndex
    if (activeDayIndex === undefined || activeDayIndex <= 0) return
    const playerKey = zongmenPlayerId || currentAccount.playerId || null
    const persistedDismissed = readDismissedCheckinDay(playerKey)
    if (checkinDismissedDay === activeDayIndex || persistedDismissed === activeDayIndex) {
      return
    }
    setCheckinModalOpen(true)
  }, [
    catalogReady,
    hasReceivedSnapshot,
    connection,
    tabBlocked,
    currentAccount,
    idleModeOpen,
    zongmenPlayerId,
    tutorialStep,
    tutorialOverlayActive,
    helpPromptOpen,
    helpModalOpen,
    awakenResults,
    changelogNoticeOpen,
    checkinSummary,
    checkinStatus,
    checkinDismissedDay,
    setCheckinModalOpen,
  ])

  const handleCloseCheckinModal = useCallback(() => {
    const state = useCheckinStore.getState()
    if (hasCheckinRedDot(state.summary, state.status)) {
      const dayIndex = state.status?.dayIndex ?? state.summary?.dayIndex
      if (dayIndex && dayIndex > 0) {
        const playerKey = useGameStore.getState().playerId || useAccountStore.getState().currentAccount?.playerId || null
        state.markDismissedForDay(playerKey, dayIndex)
      }
    }
    state.clearLastClaimResult()
    setCheckinModalOpen(false)
  }, [setCheckinModalOpen])

  useEffect(() => {
    const noticeId = latestNoticeEntry?.noticeId
    if (!noticeId) return
    if (!catalogReady || !hasReceivedSnapshot || connection === 'offline' || tabBlocked || !currentAccount || idleModeOpen) {
      setChangelogNoticeOpen(false)
      return
    }
    if (tutorialStep < TUTORIAL_DONE || tutorialOverlayActive || helpPromptOpen || helpModalOpen || awakenResults) {
      setChangelogNoticeOpen(false)
      return
    }
    if (dismissedSessionNoticeIdsRef.current.has(noticeId)) return
    if (shouldShowChangelogNotice(latestNoticeEntry, readDismissedNoticeIds())) {
      setChangelogNoticeOpen(true)
    }
  }, [latestNoticeEntry, catalogReady, hasReceivedSnapshot, connection, tabBlocked, currentAccount, idleModeOpen, tutorialStep, tutorialOverlayActive, helpPromptOpen, helpModalOpen, awakenResults])

  const handleDismissChangelogNotice = useCallback(() => {
    if (latestNoticeEntry?.noticeId) {
      dismissedSessionNoticeIdsRef.current.add(latestNoticeEntry.noticeId)
      dismissChangelogNotice(latestNoticeEntry.noticeId)
    }
    setChangelogNoticeOpen(false)
  }, [latestNoticeEntry])

  const handleViewAllChangelog = useCallback(() => {
    if (latestNoticeEntry?.noticeId) {
      dismissedSessionNoticeIdsRef.current.add(latestNoticeEntry.noticeId)
      dismissChangelogNotice(latestNoticeEntry.noticeId)
    }
    setChangelogNoticeOpen(false)
    useUiStore.getState().setOtherNavExpanded(true)
    useUiStore.getState().setActiveTab('changelog')
  }, [latestNoticeEntry])

  useEffect(() => {
    installAntiMultiOpen()
    void restoreSession()
    const onUnblocked = () => gameClient.connect()
    window.addEventListener('daohua:tab-unblocked', onUnblocked)
    return () => {
      window.removeEventListener('daohua:tab-unblocked', onUnblocked)
      gameClient.dispose()
      disposeAntiMultiOpen()
    }
  }, [restoreSession])

  // 服务端拒绝 Hello（配表指纹不匹配）时重新拉取配表：成功后经 catalogReady 路径自动重连。
  useEffect(() => {
    const onGameDataMismatch = () => setCatalogAttempt(attempt => attempt + 1)
    window.addEventListener(GAME_DATA_MISMATCH_EVENT, onGameDataMismatch)
    return () => window.removeEventListener(GAME_DATA_MISMATCH_EVENT, onGameDataMismatch)
  }, [])

  useEffect(() => {
    chatStickerService.setActivePlayer(currentAccount?.playerId ?? null)
  }, [currentAccount?.playerId])

  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && currentAccount?.playerId) {
        void chatStickerService.syncWithServer()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [currentAccount?.playerId])

  useEffect(() => {
    if (!sessionChecked || !currentAccount) return undefined
    const controller = new AbortController()
    setCatalogError(null)
    setCatalogReady(false)
    void fetchGameCatalog(controller.signal)
      .then(catalog => {
        const localizedActions = catalog.actions.map(action => {
          const fallback = resolveActionDefinition(action.id)
          return fallback ? { ...action, name: fallback.name, description: fallback.description } : action
        })
        useGameStore.getState().setActions(localizedActions)
        useGameStore.getState().setMaps(catalog.maps)
        useGameStore.getState().setEncounters(catalog.encounters)
        useGameStore.getState().setDungeons(catalog.dungeons)
        useGameStore.getState().setAbilities(catalog.abilities)
        useGameStore.getState().setBuildings(catalog.buildings)
        // 触发条件编辑器的 Buff 词表与规约常量：服务端配表派生，前端不另写一份。
        useGameStore.getState().setTriggerBuffs(catalog.buffs)
        useGameStore.getState().setTriggerSpec(catalog.triggerSpec)
        if (catalog.items && catalog.items.length > 0) {
          useGameStore.getState().setItems(catalog.items)
        }
        if (catalog.equipment && catalog.equipment.length > 0) {
          useGameStore.getState().setEquipment(catalog.equipment)
        }
        setCatalogReady(true)
        gameClient.connect()
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          const fallbackMsg = getT()('app.messages.catalogLoadFailed')
          const resolvedMsg = resolveApiErrorMessage(error, undefined, 'app.messages.catalogLoadFailed')
          setCatalogError(resolvedMsg)
          useGameStore.getState().setNotice(
            resolvedMsg === fallbackMsg
              ? fallbackMsg
              : getT()('app.messages.catalogLoadFailedDetail', { message: resolvedMsg })
          )
        }
      })
    return () => controller.abort()
  }, [currentAccount, sessionChecked, catalogAttempt])

  const showIdleOverlay = Boolean(currentAccount && !tabBlocked && idleModeOpen)
  const mascotEnabled = useMascotStore(state => state.enabled)

  let content: React.JSX.Element
  if (tabBlocked) {
    content = <MultiTabBlockedPage />
  } else if (!currentAccount) {
    content = <LoginPage />
  } else if (catalogError) {
    content = <ConnectionErrorPage message={catalogError} onRetry={() => setCatalogAttempt(attempt => attempt + 1)} onLogout={logout} />
  } else if (!catalogReady) {
    content = <ConnectingPage onCancel={logout} />
  } else if (!hasReceivedSnapshot) {
    if (connection === 'connecting' || connection === 'reconnecting' || connection === 'online') {
      content = <ConnectingPage onCancel={logout} />
    } else {
      content = <ConnectionErrorPage message={disconnectReason ? t(disconnectReason) : undefined} onRetry={() => gameClient.connect()} onLogout={logout} />
    }
  } else if (connection === 'offline') {
    content = <ConnectionErrorPage message={disconnectReason ? t(disconnectReason) : undefined} onRetry={() => gameClient.connect()} onLogout={logout} />
  } else {
    content = (
      <div className="app">
        <div className="motes" aria-hidden="true"><i /><i /><i /><i /><i /><i /></div>
        <TopBar />
        <div className="app-body">
          {!mobileLayout && <Sidebar />}
          <div className="center-column">
            <main className="main-content">
              <ExplorationPage hidden={showIdleOverlay || activeTab !== 'exploration'} />
              <CraftingPage hidden={showIdleOverlay || activeTab !== 'crafting'} />
              <MapPage hidden={showIdleOverlay || activeTab !== 'map'} />
              <CombatDetailsPage hidden={showIdleOverlay || activeTab !== 'combat'} />
              <Suspense fallback={null}>
                {activeTab === 'insight' && <InsightPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'market' && <MarketPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'social' && <SocialPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'codex' && <CodexPage />}
                {activeTab === 'numbers' && <NumbersPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'leaderboard' && <LeaderboardPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'changelog' && <ChangelogPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'shop' && <ShopPage />}
              </Suspense>
              <Suspense fallback={null}>
                {activeTab === 'settings' && <SettingsPage />}
              </Suspense>
              {activeTab === 'records' && <RecordsPanel />}
              {activeTab === 'inventory' && mobileLayout && <RightSidebar className="mobile-tab" />}
              {activeTab === 'log' && mobileLayout && <GameLogPanel className="mobile-tab" expandable={false} />}
            </main>
            <div className="desktop-log">{!mobileLayout && <GameLogPanel />}</div>
          </div>
          {!mobileLayout && <aside className="right-column"><RightSidebar /></aside>}
        </div>
        {mobileLayout && <BottomNav />}
        <TutorialOverlay key={zongmenPlayerId || currentAccount?.playerId || 'anon'} />
        <PlayerCardModal />
        <ItemCodexModal />
        <AwakenResultModal />
        <RealmMilestoneModal key={zongmenPlayerId} hidden={showIdleOverlay} />
        {changelogNoticeOpen && (
          <Suspense fallback={null}>
            <ChangelogNoticeModal
              entry={latestNoticeEntry}
              onDismiss={handleDismissChangelogNotice}
              onViewAll={handleViewAllChangelog}
              open={changelogNoticeOpen}
            />
          </Suspense>
        )}
        <HelpPromptModal />
        <DeviceEvictedModal />
        {helpModalOpen && (
          <Suspense fallback={null}>
            <HelpModal open={helpModalOpen} onClose={() => setHelpModalOpen(false)} />
          </Suspense>
        )}
        {mailOpen && (
          <Suspense fallback={null}>
            <MailModal open={mailOpen} onClose={() => setMailOpen(false)} />
          </Suspense>
        )}
        {auctionModalOpen && (
          <Suspense fallback={null}>
            <AuctionModal />
          </Suspense>
        )}
        {checkinModalOpen && (
          <Suspense fallback={null}>
            <CheckinModal open={checkinModalOpen} onClose={handleCloseCheckinModal} />
          </Suspense>
        )}
        {simulatorOpen && (
          <Suspense fallback={null}>
            <CombatSimulatorModal open={simulatorOpen} onClose={() => setSimulatorOpen(false)} />
          </Suspense>
        )}
        {mascotEnabled && !showIdleOverlay && (
          <Suspense fallback={null}>
            <MascotWidget />
          </Suspense>
        )}
      </div>
    )
  }

  return (
    <>
      {content}
      {!showIdleOverlay && <Notice />}
      {!showIdleOverlay && <FloatingHint />}
      {showIdleOverlay && (
        <Suspense fallback={<div className="term-idle-root" />}>
          <TerminalIdleOverlay />
        </Suspense>
      )}
    </>
  )
}
