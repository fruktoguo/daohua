import { featureLevel, unlock } from '../game/featureGuide'
import '../styles/mascot.css'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { FloatingPopover, FloatingTooltip } from './FloatingPopover'
import { ItemReference } from './ItemDisplay'
import { MOBILE_LAYOUT_QUERY } from '../game/chatShare'
import { useDocumentVisible } from '../game/combatVfxStore'
import { hasCheckinRedDot, useCheckinStore } from '../game/checkinStore'
import { resolveAssetName } from '../game/entityNames'
import { useForumStore } from '../game/forumStore'
import { useGameStore } from '../game/gameStore'
import { useMailStore } from '../game/mailStore'
import { countActiveNpcOffers } from '../game/marketNpcOffer'
import { useMarketStore } from '../game/marketStore'
import { useSocialStore } from '../game/socialStore'
import { getT, useT } from '../i18n'
import { chatService } from '../logging/chatService'
import { useLogUnreadStore } from '../logging/logUnreadStore'
import { fetchMarketOrders } from '../network/apiClient'
import { getSessionGeneration } from '../network/sessionState'
import { useUiStore } from '../uiStore'
import { Live2DAtlasEngine } from '../mascot/atlasMeshEngine'
import {
  computeBubbleAgeRanks,
  enqueueBroadcastBubble,
  estimateSpeakDurationSec,
  markBubbleExiting,
  MASCOT_BUBBLE_EXIT_MS,
  MASCOT_MAX_VISIBLE_BUBBLES,
  removeBubbleById,
} from '../mascot/mascotBubbleQueue'
import {
  buildCatalogRareDropSet,
  buildCheckinReadyReaction,
  createMascotEventTrackerState,
  evaluateIncomingChatBroadcast,
  evaluateMarketOrderDiff,
  evaluateMascotGameEvents,
  type MascotEventReaction,
} from '../mascot/mascotEvents'
import { getMascotLootSuppressUntilMs, suppressMascotLootAlert } from '../mascot/mascotLootGuard'
import { MASCOT_MAX_SCALE, MASCOT_MIN_SCALE, useMascotStore, type MascotPosition } from '../mascot/mascotStore'
import { Live2DAnimator } from '../mascot/motions'
import { Live2DPhysicsSystem } from '../mascot/physics'
import rawModelData from '../mascot/qingdengModelData.json'
import type {
  MascotAtlasModelData,
  MascotBroadcastAction,
  MascotBroadcastBubble,
  MascotExpressionId,
  MascotMotionId,
} from '../mascot/types'

const MODEL_DATA = rawModelData as unknown as MascotAtlasModelData

/** 表情菜单（全部遵循「仅播报时张嘴」原则，常驻神态保持优雅闭嘴） */
const EXPRESSION_OPTIONS: ReadonlyArray<{ id: MascotExpressionId; labelKey: string }> = [
  { id: 'default', labelKey: 'app.mascot.expressions.default' },
  { id: 'gentle', labelKey: 'app.mascot.expressions.gentle' },
  { id: 'happy', labelKey: 'app.mascot.expressions.happy' },
  { id: 'wink', labelKey: 'app.mascot.expressions.wink' },
  { id: 'shy', labelKey: 'app.mascot.expressions.shy' },
  { id: 'puff_pout', labelKey: 'app.mascot.expressions.puffPout' },
  { id: 'surprised', labelKey: 'app.mascot.expressions.surprised' },
  { id: 'calm', labelKey: 'app.mascot.expressions.calm' },
]

const MOTION_OPTIONS: ReadonlyArray<{ id: MascotMotionId; labelKey: string }> = [
  { id: 'wave_hello', labelKey: 'app.mascot.motions.waveHello' },
  { id: 'lantern_lift', labelKey: 'app.mascot.motions.lanternLift' },
  { id: 'breeze', labelKey: 'app.mascot.motions.breeze' },
  { id: 'joyful_arms', labelKey: 'app.mascot.motions.joyfulArms' },
  { id: 'lean_closer', labelKey: 'app.mascot.motions.leanCloser' },
  { id: 'idle', labelKey: 'app.mascot.motions.idle' },
]

const ORB_SIZE = 44
const VIEWPORT_MARGIN = 10
const DRAG_THRESHOLD_PX = 6
/** 存在活跃坊市挂单时的低频成交监听间隔（毫秒） */
const MARKET_ORDER_POLL_INTERVAL_MS = 25_000
/** 坊市页刚刚拉过订单时的防重复轮询静默窗（毫秒） */
const MARKET_ORDER_FRESH_WINDOW_MS = 18_000
/** 同时到达多条高价值播报时的视觉错峰间隔（毫秒），呈现优雅的逐条上推节奏 */
const BURST_STAGGER_MS = 180
/** 译文中用于原位替换系统原生 ItemReference 高亮胶囊的哨兵标记 */
const ITEM_REF_SENTINEL = '\uE000MASCOT_ITEM\uE000'

interface BubbleTimerRecord {
  timerId: number | null
  remainingMs: number
  startedAtMs: number
}

/** 监听当前是否处于移动/竖屏布局。 */
function useIsMobileViewport(): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia(MOBILE_LAYOUT_QUERY).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const mql = window.matchMedia(MOBILE_LAYOUT_QUERY)
    const onChange = (event: MediaQueryListEvent) => setIsMobile(event.matches)
    setIsMobile(mql.matches)
    mql.addEventListener('change', onChange)
    return () => mql.removeEventListener('change', onChange)
  }, [])

  return isMobile
}

/** 计算给定尺寸下的默认右下角停靠坐标（避开移动端底部导航栏）。 */
function computeDefaultDockPosition(width: number, height: number, isMobile: boolean): MascotPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const bottomInset = isMobile ? 74 : 14
  const rightInset = isMobile ? 12 : 16
  return {
    x: Math.max(VIEWPORT_MARGIN, Math.round(vw - width - rightInset)),
    y: Math.max(VIEWPORT_MARGIN, Math.round(vh - height - bottomInset)),
  }
}

/** 将位置严格钳位在当前视口可见安全区域内，防止窗口缩放或拖出屏幕外。 */
function clampPositionToViewport(pos: MascotPosition, width: number, height: number): MascotPosition {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const maxX = Math.max(VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN)
  const maxY = Math.max(VIEWPORT_MARGIN, vh - height - VIEWPORT_MARGIN)
  return {
    x: Math.max(VIEWPORT_MARGIN, Math.min(maxX, Math.round(pos.x))),
    y: Math.max(VIEWPORT_MARGIN, Math.min(maxY, Math.round(pos.y))),
  }
}

/** 执行点击播报气泡的快捷直达动作。 */
function executeBroadcastAction(action: MascotBroadcastAction, isMobile: boolean): void {
  const ui = useUiStore.getState()
  switch (action.type) {
    case 'open-mail':
      ui.setMailOpen(true)
      return
    case 'open-checkin':
      ui.setCheckinModalOpen(true)
      return
    case 'open-market-orders':
      useMarketStore.getState().setActiveTab('orders')
      ui.setActiveTab('market')
      return
    case 'open-insight':
      ui.setActiveTab('insight')
      return
    case 'open-combat':
      ui.setActiveTab('combat')
      return
    case 'open-exploration':
      ui.setActiveTab('exploration')
      return
    case 'open-inventory':
      if (isMobile) ui.setActiveTab('inventory')
      else ui.setRightColumnTab('inventory')
      return
    case 'locate-inventory-item':
      ui.navigateToInventoryItem(action.itemId, action.enhancementLevel ?? 0, { isMobile })
      return
    case 'open-social':
      ui.executeHelpJump({ tab: 'social', socialSubTab: action.subTab })
      return
    case 'open-chat':
      if (action.channel === 'friend' && action.friendId) {
        useSocialStore.getState().setActiveFriend(action.friendId)
      }
      useLogUnreadStore.getState().setActiveGroup(action.channel)
      if (isMobile) ui.setMobileChatOpen(true)
      return
  }
}

/** 青玉莲灯矢量图标（收起态浮标）。 */
function LotusLanternGlyph(): React.JSX.Element {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2.5v3" />
      <path d="M9.5 5.5h5" />
      <path d="M12 6c-3.5 1.1-5.5 3.6-5.5 6.4 0 2.5 2.1 4.6 5.5 5.1 3.4-.5 5.5-2.6 5.5-5.1 0-2.8-2-5.3-5.5-6.4Z" fill="currentColor" fillOpacity="0.18" />
      <path d="M8.4 13.8c1.1 1.4 2.4 2.1 3.6 2.3 1.2-.2 2.5-.9 3.6-2.3" />
      <path d="M12 17.5v3.8" />
      <path d="M10.4 20.6l1.6 1.2 1.6-1.2" />
    </svg>
  )
}

/**
 * 青玉莲灯少女 Live2D 悬浮看板娘组件：
 * - 严格贯彻「仅播报高价值信息时张嘴说话」：待机、表情、招式、六部位点击均保持温润闭嘴互动，零废话打扰；
 * - 深度接入高价值提醒源：坊市成交、散修传音议价、聊天 `@` 艾特/回复/好友私聊、新仙门传书、稀世珍宝掉落、
 *   组队邀请/好友申请/论坛回复、境界突破/修为圆满、挂机队列受阻中断、气血告急与每日未签到；
 * - 支持多条并发动态播报气泡堆栈：新消息底端弹性入场、旧消息丝滑上推透视衰减、超容或到期自然上飘渐隐，
 *   悬停暂停倒计时且点击气泡可一键直达处理。
 */
export const MascotWidget = memo(function MascotWidget(): React.JSX.Element | null {
  const t = useT()
  const isMobile = useIsMobileViewport()
  const documentVisible = useDocumentVisible()

  const enabled = useMascotStore(state => state.enabled)
  const collapsed = useMascotStore(state => state.collapsed)
  const storedPosition = useMascotStore(state => state.position)
  const scale = useMascotStore(state => state.scale)
  const pointerFollow = useMascotStore(state => state.pointerFollow)
  const eventsEnabled = useMascotStore(state => state.eventsEnabled)
  const setCollapsed = useMascotStore(state => state.setCollapsed)
  const setPosition = useMascotStore(state => state.setPosition)
  const adjustScale = useMascotStore(state => state.adjustScale)
  const setPointerFollow = useMascotStore(state => state.setPointerFollow)
  const resetLayout = useMascotStore(state => state.resetLayout)

  const playerId = useGameStore(state => state.playerId)
  const connection = useGameStore(state => state.connection)
  const hasReceivedSnapshot = useGameStore(state => state.hasReceivedSnapshot)
  const encounters = useGameStore(state => state.encounters)
  const dungeons = useGameStore(state => state.dungeons)
  const ordersDirtySeq = useMarketStore(state => state.ordersDirtySeq)

  // 从当前配表的怪物与副本掉落表动态派生低爆率（<=5%）稀世掉落集合
  const rareDropIds = useMemo(() => buildCatalogRareDropSet(encounters, dungeons), [encounters, dungeons])
  const rareDropIdsRef = useRef(rareDropIds)
  rareDropIdsRef.current = rareDropIds

  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [activeExpression, setActiveExpression] = useState<MascotExpressionId>('default')
  const [activeMotion, setActiveMotion] = useState<MascotMotionId>('idle')
  const [menuOpen, setMenuOpen] = useState(false)
  const [bubbles, setBubbles] = useState<readonly MascotBroadcastBubble[]>([])
  const [stackHovered, setStackHovered] = useState(false)
  const [orbUnreadCount, setOrbUnreadCount] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [dragPos, setDragPos] = useState<MascotPosition | null>(null)
  const [, setViewportTick] = useState(0)

  const glCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const shellRef = useRef<HTMLDivElement | null>(null)
  const engineRef = useRef<Live2DAtlasEngine | null>(null)
  const physicsRef = useRef<Live2DPhysicsSystem | null>(null)
  const animatorRef = useRef<Live2DAnimator | null>(null)

  const bubbleSeqRef = useRef(0)
  const bubbleTimersRef = useRef<Map<number, BubbleTimerRecord>>(new Map())
  const exitTimersRef = useRef<Map<number, number>>(new Map())
  const burstTimersRef = useRef<Set<number>>(new Set())
  const stackHoveredRef = useRef(false)
  const eventTrackerRef = useRef(createMascotEventTrackerState())
  const checkinRemindedPlayerRef = useRef<string | null>(null)
  const pendingCollapsedReactionsRef = useRef<MascotEventReaction[]>([])
  const collapsedRef = useRef(collapsed)
  collapsedRef.current = collapsed

  const baseWidth = isMobile ? 206 : 254
  const baseHeight = isMobile ? 236 : 292
  const stageWidth = Math.round(baseWidth * scale)
  const stageHeight = Math.round(baseHeight * scale)
  const boxWidth = collapsed ? ORB_SIZE : stageWidth
  const boxHeight = collapsed ? ORB_SIZE : stageHeight
  const dockedOrb = isMobile && collapsed && !storedPosition && !dragPos

  const resolvedPos = dragPos ?? clampPositionToViewport(
    storedPosition ?? computeDefaultDockPosition(boxWidth, boxHeight, isMobile),
    boxWidth,
    boxHeight,
  )

  /** 清理单条气泡的存活计时器。 */
  const clearLifeTimer = useCallback((id: number) => {
    const rec = bubbleTimersRef.current.get(id)
    if (rec?.timerId !== null && rec?.timerId !== undefined) {
      window.clearTimeout(rec.timerId)
    }
    bubbleTimersRef.current.delete(id)
  }, [])

  /** 触发单条气泡上飘渐隐并在动画结束后从状态卸载。 */
  const dismissBubble = useCallback((id: number) => {
    clearLifeTimer(id)
    setBubbles(prev => {
      const { queue, changed } = markBubbleExiting(prev, id)
      if (!changed) return prev
      const hasAnyActive = queue.some(item => item.phase === 'active')
      if (!hasAnyActive) {
        animatorRef.current?.stopSpeaking()
      }
      return queue
    })
    if (!exitTimersRef.current.has(id)) {
      const exitTimer = window.setTimeout(() => {
        exitTimersRef.current.delete(id)
        setBubbles(prev => removeBubbleById(prev, id))
      }, MASCOT_BUBBLE_EXIT_MS)
      exitTimersRef.current.set(id, exitTimer)
    }
  }, [clearLifeTimer])

  /** 清空全部气泡与挂起定时器并立刻平稳合嘴。 */
  const clearAllBubbles = useCallback(() => {
    for (const rec of bubbleTimersRef.current.values()) {
      if (rec.timerId !== null) window.clearTimeout(rec.timerId)
    }
    bubbleTimersRef.current.clear()
    for (const timerId of exitTimersRef.current.values()) {
      window.clearTimeout(timerId)
    }
    exitTimersRef.current.clear()
    for (const timerId of burstTimersRef.current) {
      window.clearTimeout(timerId)
    }
    burstTimersRef.current.clear()
    setBubbles([])
    setStackHovered(false)
    stackHoveredRef.current = false
    animatorRef.current?.stopSpeaking()
  }, [])

  /** 为某条活跃气泡启动/恢复存活倒计时。 */
  const armLifeTimer = useCallback((id: number, durationMs: number) => {
    clearLifeTimer(id)
    const now = Date.now()
    if (stackHoveredRef.current) {
      bubbleTimersRef.current.set(id, {
        timerId: null,
        remainingMs: durationMs,
        startedAtMs: now,
      })
      return
    }
    const timerId = window.setTimeout(() => {
      dismissBubble(id)
    }, durationMs)
    bubbleTimersRef.current.set(id, {
      timerId,
      remainingMs: durationMs,
      startedAtMs: now,
    })
  }, [clearLifeTimer, dismissBubble])

  /** 将一条高价值播报事件送入气泡堆栈并同步张嘴朗读（收起态暂存到青玉浮标未读池）。 */
  const emitReaction = useCallback((reaction: MascotEventReaction) => {
    // 升境说明统一由破境指引展示，保留庆祝动作，不再堆叠祝贺气泡或浮标未读。
    if (reaction.kind === 'realm_breakthrough') {
      if (!collapsedRef.current) {
        animatorRef.current?.triggerTemporaryExpression(reaction.expression, reaction.expressionDurationSec)
        if (reaction.motion) animatorRef.current?.playMotion(reaction.motion)
      }
      return
    }
    if (collapsedRef.current) {
      const pool = pendingCollapsedReactionsRef.current
      pool.push(reaction)
      if (pool.length > MASCOT_MAX_VISIBLE_BUBBLES) {
        pool.splice(0, pool.length - MASCOT_MAX_VISIBLE_BUBBLES)
      }
      setOrbUnreadCount(pool.length)
      return
    }

    const translate = getT()
    const baseParams: Record<string, string | number> = { ...(reaction.messageParams ?? {}) }
    if (reaction.channelLabelKey) {
      baseParams.channel = translate(reaction.channelLabelKey)
    }
    if (reaction.itemRef) {
      baseParams.item = ITEM_REF_SENTINEL
    }
    const text = translate(reaction.messageKey, Object.keys(baseParams).length > 0 ? baseParams : undefined)
    const spokenText = reaction.itemRef
      ? text.replaceAll(ITEM_REF_SENTINEL, reaction.itemRef.label ?? '')
      : text
    const badgeText = translate(reaction.badgeKey)
    const id = ++bubbleSeqRef.current
    const durationMs = reaction.bubbleDurationMs

    setBubbles(prev => {
      const { queue, evictedIds } = enqueueBroadcastBubble(prev, {
        id,
        kind: reaction.kind,
        badgeText,
        text,
        ...(reaction.itemRef ? { itemRef: reaction.itemRef } : {}),
        tone: reaction.tone,
        durationMs,
        createdAtMs: Date.now(),
        action: reaction.action,
      })
      for (const evictedId of evictedIds) {
        clearLifeTimer(evictedId)
        if (!exitTimersRef.current.has(evictedId)) {
          const exitTimer = window.setTimeout(() => {
            exitTimersRef.current.delete(evictedId)
            setBubbles(curr => removeBubbleById(curr, evictedId))
          }, MASCOT_BUBBLE_EXIT_MS)
          exitTimersRef.current.set(evictedId, exitTimer)
        }
      }
      return queue
    })

    armLifeTimer(id, durationMs)

    const animator = animatorRef.current
    if (animator) {
      animator.triggerTemporaryExpression(reaction.expression, reaction.expressionDurationSec)
      if (reaction.motion) animator.playMotion(reaction.motion)
      const speakSec = Math.max(reaction.speakDurationSec, estimateSpeakDurationSec(spokenText))
      animator.speakFor(speakSec)
    }
  }, [armLifeTimer, clearLifeTimer])

  /** 批量错峰推送多条并发高价值提醒，保证每条都能展现清晰的上推入场节奏。 */
  const emitReactions = useCallback((reactions: readonly MascotEventReaction[]) => {
    if (reactions.length === 0) return
    if (collapsedRef.current) {
      for (const r of reactions) emitReaction(r)
      return
    }
    reactions.forEach((reaction, index) => {
      if (index === 0) {
        emitReaction(reaction)
        return
      }
      const timerId = window.setTimeout(() => {
        burstTimersRef.current.delete(timerId)
        emitReaction(reaction)
      }, index * BURST_STAGGER_MS)
      burstTimersRef.current.add(timerId)
    })
  }, [emitReaction])

  /** 悬停气泡堆栈时暂停全部活跃倒计时，离开后从剩余时长续跑。 */
  const handleStackMouseEnter = useCallback(() => {
    if (stackHoveredRef.current) return
    stackHoveredRef.current = true
    setStackHovered(true)
    const now = Date.now()
    for (const [id, rec] of bubbleTimersRef.current.entries()) {
      if (rec.timerId !== null) {
        window.clearTimeout(rec.timerId)
        const elapsed = Math.max(0, now - rec.startedAtMs)
        bubbleTimersRef.current.set(id, {
          timerId: null,
          remainingMs: Math.max(450, rec.remainingMs - elapsed),
          startedAtMs: now,
        })
      }
    }
  }, [])

  const handleStackMouseLeave = useCallback(() => {
    if (!stackHoveredRef.current) return
    stackHoveredRef.current = false
    setStackHovered(false)
    const now = Date.now()
    for (const [id, rec] of bubbleTimersRef.current.entries()) {
      if (rec.timerId === null) {
        const delay = Math.max(450, rec.remainingMs)
        const timerId = window.setTimeout(() => {
          dismissBubble(id)
        }, delay)
        bubbleTimersRef.current.set(id, {
          timerId,
          remainingMs: delay,
          startedAtMs: now,
        })
      }
    }
  }, [dismissBubble])

  useEffect(() => {
    return () => {
      clearAllBubbles()
    }
  }, [clearAllBubbles])

  // 切换角色或登出时清空残留播报与追踪基线
  useEffect(() => {
    clearAllBubbles()
    pendingCollapsedReactionsRef.current = []
    setOrbUnreadCount(0)
    checkinRemindedPlayerRef.current = null
    eventTrackerRef.current = createMascotEventTrackerState()
  }, [playerId, clearAllBubbles])

  // 视口尺寸变化时触发重新钳位，确保看板娘始终可见
  useEffect(() => {
    const onResize = () => setViewportTick(n => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 同步视线跟随开关到动画控制器
  useEffect(() => {
    if (animatorRef.current) {
      animatorRef.current.pointerFollow = pointerFollow
    }
  }, [pointerFollow])

  // 初始化 WebGL2 图集渲染引擎（仅在展开态首次挂载后保留；关闭总开关彻底卸载释放显存）
  const shouldKeepEngineAlive = enabled && !collapsed
  useEffect(() => {
    if (!shouldKeepEngineAlive) {
      return undefined
    }
    const glCanvas = glCanvasRef.current
    const overlayCanvas = overlayCanvasRef.current
    if (!glCanvas || !overlayCanvas) return undefined

    let engine: Live2DAtlasEngine
    try {
      engine = new Live2DAtlasEngine(glCanvas, overlayCanvas)
    } catch {
      setLoadState('error')
      return undefined
    }

    const physics = new Live2DPhysicsSystem(MODEL_DATA.physics)
    const animator = new Live2DAnimator(MODEL_DATA, physics)
    animator.pointerFollow = useMascotStore.getState().pointerFollow

    engineRef.current = engine
    physicsRef.current = physics
    animatorRef.current = animator
    setLoadState('loading')

    const controller = new AbortController()
    const onContextLost = (event: Event) => {
      event.preventDefault()
      setLoadState('error')
    }
    glCanvas.addEventListener('webglcontextlost', onContextLost)

    void engine
      .loadModel(MODEL_DATA, controller.signal)
      .then(() => {
        if (controller.signal.aborted) return
        setLoadState('ready')
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoadState('error')
        }
      })

    return () => {
      controller.abort()
      glCanvas.removeEventListener('webglcontextlost', onContextLost)
      engine.dispose()
      engineRef.current = null
      physicsRef.current = null
      animatorRef.current = null
    }
  }, [shouldKeepEngineAlive])

  // 展开且渲染就绪后，自动回放收起期间暂存的高价值未读播报
  useEffect(() => {
    if (!enabled || collapsed || loadState !== 'ready') return
    if (pendingCollapsedReactionsRef.current.length === 0) return
    const queued = pendingCollapsedReactionsRef.current.splice(0)
    setOrbUnreadCount(0)
    const timerId = window.setTimeout(() => {
      burstTimersRef.current.delete(timerId)
      emitReactions(queued)
    }, 260)
    burstTimersRef.current.add(timerId)
  }, [enabled, collapsed, loadState, emitReactions])

  // 根据画布尺寸与缩放实时调整镜头拟合（预留挥袖与底部微工具条安全呼吸边距，确保青灯与裙摆完整无裁切）
  useEffect(() => {
    const engine = engineRef.current
    if (!engine || loadState !== 'ready' || collapsed) return
    engine.resize(stageWidth, stageHeight)
    const fitScale = Math.min((stageWidth - 16) / 810, (stageHeight - 24) / 950)
    engine.zoom = Math.max(0.16, Math.min(1.2, fitScale))
    engine.panX = 2 * engine.zoom
    engine.panY = -6 * engine.zoom
  }, [stageWidth, stageHeight, loadState, collapsed])

  // 主渲染循环：仅在展开、就绪且页面标签可见时运行，后台 0 耗电
  useEffect(() => {
    if (loadState !== 'ready' || collapsed || !documentVisible) return undefined

    let rafId = 0
    let lastTs = performance.now()

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000))
      lastTs = now
      const engine = engineRef.current
      const physics = physicsRef.current
      const animator = animatorRef.current
      if (engine && physics && animator) {
        const params = animator.update(dt)
        const phys = physics.update(dt, params)
        engine.render(dt, params, phys, physics)
      }
      rafId = window.requestAnimationFrame(tick)
    }

    rafId = window.requestAnimationFrame(tick)
    return () => window.cancelAnimationFrame(rafId)
  }, [loadState, collapsed, documentVisible])

  // 全局温和视线追踪（零 React setState，直接更新 ref，并做柔和双曲正切阻尼）
  useEffect(() => {
    if (!pointerFollow || collapsed || !documentVisible || loadState !== 'ready') return undefined

    const onPointerMove = (event: PointerEvent) => {
      const animator = animatorRef.current
      const shell = shellRef.current
      if (!animator || !shell) return
      const rect = shell.getBoundingClientRect()
      const cx = rect.left + rect.width * 0.48
      const cy = rect.top + rect.height * 0.34
      const normX = Math.tanh((event.clientX - cx) / 420)
      const normY = Math.tanh(-(event.clientY - cy) / 360)
      animator.pointerX = Math.max(-1, Math.min(1, normX))
      animator.pointerY = Math.max(-1, Math.min(1, normY))
    }

    const onPointerLeave = () => {
      if (animatorRef.current) {
        animatorRef.current.pointerX = 0
        animatorRef.current.pointerY = 0
      }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true })
    window.addEventListener('blur', onPointerLeave)
    document.addEventListener('mouseleave', onPointerLeave)
    return () => {
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('blur', onPointerLeave)
      document.removeEventListener('mouseleave', onPointerLeave)
    }
  }, [pointerFollow, collapsed, documentVisible, loadState])

  // 1. 核心游戏状态深度订阅（破境、证丹、待突破、稀世掉落、传书、组队邀请、好友申请、论坛回复、队列受阻、血危落败）
  useEffect(() => {
    if (!enabled || !eventsEnabled) return undefined

    const evaluateCurrent = () => {
      const gs = useGameStore.getState()
      if (!gs.hasReceivedSnapshot || !gs.playerId) return

      const ms = useMailStore.getState()
      const social = useSocialStore.getState()
      const forum = useForumStore.getState()
      const market = useMarketStore.getState()

      const headEntry = gs.queue.entries[0] ?? null
      const inCombat = Boolean(headEntry && (headEntry.type === 'combat' || headEntry.expedition?.phase === 'combat'))
      const res = gs.combatResources
      const hpRatio =
        res && res.maxHitpoints > 0 ? Math.max(0, Math.min(1, res.hitpoints / res.maxHitpoints)) : null

      const incomingIds: string[] = []
      const incomingNames: Record<string, string> = {}
      for (const req of social.incomingRequests) {
        incomingIds.push(req.requestId)
        incomingNames[req.requestId] = req.displayName
      }

      const reactions = evaluateMascotGameEvents(eventTrackerRef.current, {
        playerId: gs.playerId,
        realmLevel: gs.stats.realmLevel ?? 0,
        isPendingBreakthrough: gs.isPendingBreakthrough,
        jindanMaxGrade: gs.stats.jindanMaxGrade ?? 0,
        combatLosses: gs.stats.combatLosses ?? 0,
        duelLosses: gs.stats.duelLosses ?? 0,
        hpRatio,
        inCombat,
        headQueueEntryId: headEntry?.entryId ?? null,
        headQueueType: headEntry?.type ?? null,
        headQueueExecutionKind: headEntry?.executionKind ?? null,
        headQueueStatus: headEntry?.status ?? null,
        headQueueName: headEntry?.actionName ?? '',
        mailPendingCount: (ms.summary.unreadCount ?? 0) + (ms.summary.claimableCount ?? 0),
        mailForceRedDot: Boolean(ms.summary.forceRedDot),
        npcOfferBadgeCount: featureLevel(gs) >= unlock.market ? market.npcOfferBadgeCount : 0,
        partyInvitationId: social.partyInvitation?.partyId ?? null,
        partyInviterName: social.partyInvitation?.inviterName ?? '',
        incomingFriendRequestIds: incomingIds,
        incomingFriendRequestNames: incomingNames,
        forumUnreadCount: featureLevel(gs) >= unlock.social ? forum.unreadQuestionCount : 0,
        inventory: gs.inventory,
        itemsCatalog: gs.items,
        equipmentCatalog: gs.equipment,
        rareDropIds: rareDropIdsRef.current,
        suppressLootUntilMs: getMascotLootSuppressUntilMs(),
      })

      if (reactions.length > 0) {
        emitReactions(reactions)
      }
    }

    evaluateCurrent()
    const unsubGame = useGameStore.subscribe(evaluateCurrent)
    const unsubMail = useMailStore.subscribe(evaluateCurrent)
    const unsubSocial = useSocialStore.subscribe(evaluateCurrent)
    const unsubForum = useForumStore.subscribe(evaluateCurrent)
    const unsubMarket = useMarketStore.subscribe(evaluateCurrent)
    return () => {
      unsubGame()
      unsubMail()
      unsubSocial()
      unsubForum()
      unsubMarket()
    }
  }, [enabled, eventsEnabled, emitReactions])

  // 2. 实时传音监听（仅订阅增量实时消息：@ 艾特、引用回复我的消息、非当前直视的好友私聊）
  useEffect(() => {
    if (!enabled || !eventsEnabled) return undefined

    return chatService.subscribeIncoming(message => {
      const gs = useGameStore.getState()
      if (!gs.hasReceivedSnapshot || !gs.playerId) return

      const logState = useLogUnreadStore.getState()
      const social = useSocialStore.getState()
      const viewingFriend =
        message.channel === 'friend'
        && logState.panelVisible
        && logState.activeGroup === 'friend'
        && social.activeFriendId === message.senderId

      const reaction = evaluateIncomingChatBroadcast(
        eventTrackerRef.current,
        {
          channel: message.channel,
          senderId: message.senderId,
          senderName: message.senderName,
          body: message.body,
          quoteSenderName: message.quote?.senderName ?? null,
        },
        {
          selfPlayerId: gs.playerId,
          selfDisplayName: gs.name,
          isViewingFriendThread: viewingFriend,
        },
      )

      if (reaction) emitReaction(reaction)
    })
  }, [enabled, eventsEnabled, emitReaction])

  // 3. 坊市成交与云游散修议价精确差分监听（与 MarketPage 共享订单缓存；仅存在活跃挂单时低频轮询）
  useEffect(() => {
    if (!enabled || !eventsEnabled || !playerId || !hasReceivedSnapshot || connection !== 'online') {
      return undefined
    }

    const runOrderDiff = () => {
      const market = useMarketStore.getState()
      if (market.trackedOrdersPlayerId !== playerId) return
      const translate = getT()
      const reactions = evaluateMarketOrderDiff(eventTrackerRef.current, {
        playerId,
        orders: market.trackedOrders,
        locallyCancelledOrderIds: market.locallyCancelledOrderIds,
        resolveItemLabel: (itemId, enhancementLevel) => {
          const gs = useGameStore.getState()
          const catalogName =
            gs.equipment.find(e => e.equipmentId === itemId)?.name
            ?? gs.items.find(i => i.itemId === itemId)?.name
          const baseName = resolveAssetName(translate, itemId, catalogName)
          return enhancementLevel > 0 ? `${baseName} +${enhancementLevel}` : baseName
        },
      })
      if (reactions.length > 0) {
        if (reactions.some(r => r.kind === 'market_trade_filled')) {
          suppressMascotLootAlert(3_500)
        }
        emitReactions(reactions)
      }
    }

    // 监听来自 MarketPage 或本轮询回写的最新挂单快照
    let prevOrdersRef = useMarketStore.getState().trackedOrders
    const unsubOrders = useMarketStore.subscribe(state => {
      if (state.trackedOrders !== prevOrdersRef) {
        prevOrdersRef = state.trackedOrders
        runOrderDiff()
      }
    })

    let disposed = false
    let activeController: AbortController | null = null
    const generation = getSessionGeneration()

    const fetchAndSync = (force: boolean) => {
      if (disposed || document.visibilityState !== 'visible') return
      if (useUiStore.getState().idleModeOpen) return
      const market = useMarketStore.getState()
      const now = Date.now()
      if (!force && market.trackedOrdersPlayerId === playerId && now - market.trackedOrdersUpdatedAtMs < MARKET_ORDER_FRESH_WINDOW_MS) {
        return
      }
      // 已建基线且当前无活跃挂单时，完全休眠不发后台轮询（等待玩家新挂单 ordersDirtySeq 唤醒）
      if (!force && eventTrackerRef.current.marketInitialized && eventTrackerRef.current.marketPlayerId === playerId && market.trackedOrders.length === 0) {
        return
      }
      activeController?.abort()
      const controller = new AbortController()
      activeController = controller
      void fetchMarketOrders(playerId, controller.signal)
        .then(orders => {
          if (disposed || controller.signal.aborted || generation !== getSessionGeneration()) return
          const store = useMarketStore.getState()
          store.setNpcOfferBadgeCount(countActiveNpcOffers(orders))
          store.syncTrackedOrders(playerId, orders, Date.now())
        })
        .catch(() => {})
    }

    // 首次上线或刚下完单后短暂延迟同步一次最新挂单
    const kickoffDelay = ordersDirtySeq > 0 ? 280 : 1200
    const kickoffTimer = window.setTimeout(() => fetchAndSync(true), kickoffDelay)
    const intervalTimer = window.setInterval(() => fetchAndSync(false), MARKET_ORDER_POLL_INTERVAL_MS)
    const onVisible = () => {
      if (document.visibilityState === 'visible') fetchAndSync(false)
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      disposed = true
      activeController?.abort()
      window.clearTimeout(kickoffTimer)
      window.clearInterval(intervalTimer)
      document.removeEventListener('visibilitychange', onVisible)
      unsubOrders()
    }
  }, [enabled, eventsEnabled, playerId, hasReceivedSnapshot, connection, ordersDirtySeq, emitReactions])

  // 4. 每日未签到一次性价值提醒（若今日已签或关闭事件联动，则安静伴修绝不开口）
  useEffect(() => {
    if (!enabled || !eventsEnabled || !playerId || !hasReceivedSnapshot) return undefined
    if (checkinRemindedPlayerRef.current === playerId) return undefined

    const checkAndRemind = () => {
      if (checkinRemindedPlayerRef.current === playerId) return
      const checkin = useCheckinStore.getState()
      if (!hasCheckinRedDot(checkin.summary, checkin.status)) return
      checkinRemindedPlayerRef.current = playerId
      emitReaction(buildCheckinReadyReaction())
    }

    const timer = window.setTimeout(checkAndRemind, 2200)
    const unsubCheckin = useCheckinStore.subscribe(() => {
      if (checkinRemindedPlayerRef.current === playerId) return
      const checkin = useCheckinStore.getState()
      if (hasCheckinRedDot(checkin.summary, checkin.status)) {
        checkinRemindedPlayerRef.current = playerId
        emitReaction(buildCheckinReadyReaction())
      }
    })

    return () => {
      window.clearTimeout(timer)
      unsubCheckin()
    }
  }, [enabled, eventsEnabled, playerId, hasReceivedSnapshot, emitReaction])

  // 统一处理展开态与收起态浮标的拖动与无声部位物理互动（点击身体只产生轻柔物理反馈，不弹闲聊也不张嘴）
  const startPointerInteraction = useCallback(
    (event: React.PointerEvent<HTMLElement>, mode: 'stage' | 'orb') => {
      if (!event.isPrimary || event.button !== 0) return
      if (mode === 'stage' && (event.target as HTMLElement).closest('.mascot-toolbar, .mascot-bubble-stack')) return

      // 由实际停靠框起拖，保留安全区偏移。指针捕获限定在当前组件，卸载后不会残留全局监听。
      const target = event.currentTarget
      const pointerId = event.pointerId
      target.setPointerCapture(pointerId)
      const startClientX = event.clientX
      const startClientY = event.clientY
      const startOrigin = target.getBoundingClientRect()
      const curW = boxWidth
      const curH = boxHeight
      let moved = false
      let latestPos: MascotPosition = { x: startOrigin.x, y: startOrigin.y }

      const onMove = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return
        const dx = e.clientX - startClientX
        const dy = e.clientY - startClientY
        if (!moved && Math.hypot(dx, dy) >= DRAG_THRESHOLD_PX) {
          moved = true
          setDragging(true)
          setMenuOpen(false)
        }
        if (moved) {
          latestPos = clampPositionToViewport({ x: startOrigin.x + dx, y: startOrigin.y + dy }, curW, curH)
          setDragPos(latestPos)
        }
      }

      const onUp = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return
        target.removeEventListener('pointermove', onMove)
        target.removeEventListener('pointerup', onUp)
        target.removeEventListener('lostpointercapture', onUp)

        if (moved) {
          setDragging(false)
          setDragPos(null)
          if (e.type === 'pointerup') setPosition(latestPos)
          return
        }
        if (e.type !== 'pointerup') return

        if (mode === 'orb') {
          setCollapsed(false)
          return
        }

        const engine = engineRef.current
        const animator = animatorRef.current
        if (!engine || !animator) return
        const zone = engine.hitTest(e.clientX, e.clientY)
        animator.triggerHit(zone)
      }

      target.addEventListener('pointermove', onMove)
      target.addEventListener('pointerup', onUp)
      target.addEventListener('lostpointercapture', onUp)
    },
    [boxWidth, boxHeight, setPosition, setCollapsed],
  )

  const handleWheelZoom = useCallback(
    (event: React.WheelEvent<HTMLDivElement>) => {
      if (!event.altKey) return
      event.preventDefault()
      adjustScale(event.deltaY < 0 ? 0.1 : -0.1)
    },
    [adjustScale],
  )

  const handleSelectExpression = useCallback((exprId: MascotExpressionId) => {
    setActiveExpression(exprId)
    animatorRef.current?.setExpression(exprId)
  }, [])

  const handleSelectMotion = useCallback((motionId: MascotMotionId) => {
    setActiveMotion(motionId)
    animatorRef.current?.playMotion(motionId)
  }, [])

  const handleCollapse = useCallback(() => {
    setMenuOpen(false)
    clearAllBubbles()
    setCollapsed(true)
  }, [clearAllBubbles, setCollapsed])

  const handleBubbleClick = useCallback(
    (item: MascotBroadcastBubble) => {
      if (item.phase === 'exiting') return
      if (item.action) {
        executeBroadcastAction(item.action, isMobile)
      }
      dismissBubble(item.id)
    },
    [dismissBubble, isMobile],
  )

  const ageRanks = useMemo(() => computeBubbleAgeRanks(bubbles), [bubbles])

  if (!enabled) return null

  // 按视口边界自适应气泡堆栈朝向（避免左右和上沿裁切）
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const bubbleAlignClass =
    resolvedPos.x + boxWidth * 0.5 > vw - 154
      ? ' is-align-right'
      : resolvedPos.x + boxWidth * 0.5 < 154
        ? ' is-align-left'
        : ''
  const bubbleVerticalClass = resolvedPos.y < 256 ? ' is-below' : ''

  return (
    <div
      ref={shellRef}
      className={`mascot-shell${dragging ? ' is-dragging' : ''}${dockedOrb ? ' is-docked-orb' : ''}`}
      style={dockedOrb ? undefined : { left: `${resolvedPos.x}px`, top: `${resolvedPos.y}px` }}
      aria-label={t('app.mascot.name')}
    >
      {collapsed ? (
        <FloatingTooltip placement="left" title={t('app.mascot.expandTooltip')} tone="jade">
          <button
            type="button"
            className={`mascot-dock-orb${orbUnreadCount > 0 ? ' has-unread' : ''}`}
            aria-label={t('app.mascot.expandTooltip')}
            onPointerDown={e => startPointerInteraction(e, 'orb')}
            onClick={event => { if (event.detail === 0) setCollapsed(false) }}
          >
            <LotusLanternGlyph />
            {orbUnreadCount > 0 && (
              <span className="mascot-dock-badge" aria-hidden="true">
                {orbUnreadCount}
              </span>
            )}
          </button>
        </FloatingTooltip>
      ) : (
        <div
          className={`mascot-stage${menuOpen ? ' is-controls-pinned' : ''}`}
          style={{ width: `${stageWidth}px`, height: `${stageHeight}px` }}
          onPointerDown={e => startPointerInteraction(e, 'stage')}
          onWheel={handleWheelZoom}
        >
          {bubbles.length > 0 && (
            <div
              className={`mascot-bubble-stack${bubbleAlignClass}${bubbleVerticalClass}${stackHovered ? ' is-paused' : ''}`}
              aria-live="polite"
              onMouseEnter={handleStackMouseEnter}
              onMouseLeave={handleStackMouseLeave}
            >
              {bubbles.map(item => {
                const rank = ageRanks.get(item.id) ?? 0
                const isLatest = item.phase === 'active' && rank === 0
                return (
                  <div
                    key={item.id}
                    className={`mascot-bubble-slot${item.phase === 'exiting' ? ' is-exiting' : ''}`}
                  >
                    <div className="mascot-bubble-clip">
                      <div
                        role="status"
                        data-age-rank={Math.min(rank, MASCOT_MAX_VISIBLE_BUBBLES)}
                        className={`mascot-bubble-card mascot-bubble--${item.tone}${isLatest ? ' is-latest' : ''}${item.action ? ' is-clickable' : ''}`}
                        style={{ '--mascot-bubble-duration': `${item.durationMs}ms` } as React.CSSProperties}
                        onClick={() => handleBubbleClick(item)}
                      >
                        <span className="mascot-bubble-sheen" aria-hidden="true" />
                        <div className="mascot-bubble-head">
                          <span className="mascot-bubble-tag">
                            <span className="mascot-bubble-dot" aria-hidden="true" />
                            <span>{item.badgeText}</span>
                          </span>
                          <button
                            type="button"
                            className="mascot-bubble-close"
                            aria-label={t('app.mascot.dismissBubbleAria')}
                            onClick={event => {
                              event.stopPropagation()
                              dismissBubble(item.id)
                            }}
                          >
                            ×
                          </button>
                        </div>
                        <div className="mascot-bubble-body">
                          <span className="mascot-bubble-text">
                            {item.itemRef && item.text.includes(ITEM_REF_SENTINEL)
                              ? (() => {
                                  const parts = item.text.split(ITEM_REF_SENTINEL)
                                  const ref = item.itemRef
                                  // 将紧随物品胶囊后的句末标点与胶囊绑在一起，防止孤立标点折到行首
                                  const nodes: React.JSX.Element[] = []
                                  for (let idx = 0; idx < parts.length; idx += 1) {
                                    let segment = parts[idx]
                                    if (idx > 0 && /^[！。!.,，；;？?]/.test(segment)) {
                                      segment = segment.slice(1)
                                    }
                                    if (segment) {
                                      nodes.push(<span key={`t-${idx}`}>{segment}</span>)
                                    }
                                    if (idx < parts.length - 1) {
                                      const nextSeg = parts[idx + 1] ?? ''
                                      const trailingPunct = nextSeg.match(/^[！。!.,，；;？?]/)?.[0] ?? ''
                                      nodes.push(
                                        <span key={`r-${idx}`} className="mascot-bubble-item-wrap">
                                          <ItemReference
                                            amount={ref.amount}
                                            className="mascot-bubble-item-ref"
                                            disableActionMenu
                                            enhancementLevel={ref.enhancementLevel}
                                            itemId={ref.itemId}
                                            label={ref.label}
                                          />
                                          {trailingPunct}
                                        </span>,
                                      )
                                    }
                                  }
                                  return nodes
                                })()
                              : item.text}
                          </span>
                          {item.action && (
                            <span className="mascot-bubble-arrow" aria-hidden="true">›</span>
                          )}
                        </div>
                        <span className="mascot-bubble-progress" aria-hidden="true" />
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}

          <canvas ref={glCanvasRef} className="mascot-canvas" />
          <canvas ref={overlayCanvasRef} className="mascot-overlay" />

          {loadState === 'loading' && (
            <div className="mascot-loading">
              <span className="mascot-loading-badge">{t('app.mascot.loading')}</span>
            </div>
          )}

          {loadState === 'error' && (
            <div className="mascot-loading">
              <span className="mascot-loading-badge">{t('app.mascot.webglUnavailable')}</span>
            </div>
          )}

          <div className="mascot-toolbar" role="toolbar" aria-label={t('app.mascot.toolbarAria')}>
            <FloatingPopover
              interactive
              open={menuOpen}
              onOpenChange={setMenuOpen}
              placement="top"
              size="auto"
              trigger="click"
              content={() => (
                <div className="mascot-menu-popover">
                  <div className="mascot-menu-section-title">{t('app.mascot.menuExpressions')}</div>
                  <div className="mascot-menu-grid">
                    {EXPRESSION_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`mascot-menu-chip${activeExpression === opt.id ? ' is-active' : ''}`}
                        onClick={() => handleSelectExpression(opt.id)}
                      >
                        {t(opt.labelKey)}
                      </button>
                    ))}
                  </div>
                  <div className="mascot-menu-section-title">{t('app.mascot.menuMotions')}</div>
                  <div className="mascot-menu-grid">
                    {MOTION_OPTIONS.map(opt => (
                      <button
                        key={opt.id}
                        type="button"
                        className={`mascot-menu-chip${activeMotion === opt.id ? ' is-active' : ''}`}
                        onClick={() => handleSelectMotion(opt.id)}
                      >
                        {t(opt.labelKey)}
                      </button>
                    ))}
                  </div>
                  <div className="mascot-menu-footer">
                    <button
                      type="button"
                      className="mascot-menu-action"
                      onClick={() => {
                        resetLayout()
                        setMenuOpen(false)
                      }}
                    >
                      {t('app.mascot.resetLayout')}
                    </button>
                    <button
                      type="button"
                      className="mascot-menu-action"
                      onClick={handleCollapse}
                    >
                      {t('app.mascot.collapse')}
                    </button>
                  </div>
                </div>
              )}
            >
              <button
                type="button"
                className={`mascot-tool-btn${menuOpen ? ' is-active' : ''}`}
                title={t('app.mascot.menuTooltip')}
                aria-label={t('app.mascot.menuTooltip')}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M9 10h.01M15 10h.01" />
                  <path d="M8.8 14.4c.9 1.1 2 1.6 3.2 1.6s2.3-.5 3.2-1.6" />
                </svg>
              </button>
            </FloatingPopover>

            <FloatingTooltip placement="top" title={t('app.mascot.zoomOutTooltip')} tone="jade">
              <button
                type="button"
                className="mascot-tool-btn"
                disabled={scale <= MASCOT_MIN_SCALE}
                aria-label={t('app.mascot.zoomOutTooltip')}
                onClick={() => adjustScale(-0.15)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M6 12h12" />
                </svg>
              </button>
            </FloatingTooltip>

            <FloatingTooltip placement="top" title={t('app.mascot.zoomInTooltip')} tone="jade">
              <button
                type="button"
                className="mascot-tool-btn"
                disabled={scale >= MASCOT_MAX_SCALE}
                aria-label={t('app.mascot.zoomInTooltip')}
                onClick={() => adjustScale(0.15)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M12 6v12M6 12h12" />
                </svg>
              </button>
            </FloatingTooltip>

            <FloatingTooltip placement="top" title={t(pointerFollow ? 'app.mascot.pointerFollowOn' : 'app.mascot.pointerFollowOff')} tone="jade">
              <button
                type="button"
                className={`mascot-tool-btn${pointerFollow ? ' is-active' : ''}`}
                aria-pressed={pointerFollow}
                aria-label={t(pointerFollow ? 'app.mascot.pointerFollowOn' : 'app.mascot.pointerFollowOff')}
                onClick={() => setPointerFollow(!pointerFollow)}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
                  <circle cx="12" cy="12" r="2.6" />
                </svg>
              </button>
            </FloatingTooltip>

            <FloatingTooltip placement="top" title={t('app.mascot.collapse')} tone="jade">
              <button
                type="button"
                className="mascot-tool-btn"
                aria-label={t('app.mascot.collapse')}
                onClick={handleCollapse}
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M6 15l6-6 6 6" />
                </svg>
              </button>
            </FloatingTooltip>
          </div>
        </div>
      )}
    </div>
  )
})
