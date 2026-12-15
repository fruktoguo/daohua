import '../styles/mascot.css'
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { FloatingPopover, FloatingTooltip } from './FloatingPopover'
import { MOBILE_LAYOUT_QUERY } from '../game/chatShare'
import { useDocumentVisible } from '../game/combatVfxStore'
import { hasCheckinRedDot, useCheckinStore } from '../game/checkinStore'
import { useGameStore } from '../game/gameStore'
import { useMailStore } from '../game/mailStore'
import { getT, useT } from '../i18n'
import { Live2DAtlasEngine } from '../mascot/atlasMeshEngine'
import {
  createMascotEventTrackerState,
  evaluateMascotGameEvent,
  resolveIdleCompanionKey,
  resolveTimeGreetingKey,
} from '../mascot/mascotEvents'
import { MASCOT_MAX_SCALE, MASCOT_MIN_SCALE, useMascotStore, type MascotPosition } from '../mascot/mascotStore'
import { Live2DAnimator } from '../mascot/motions'
import { Live2DPhysicsSystem } from '../mascot/physics'
import rawModelData from '../mascot/qingdengModelData.json'
import type {
  MascotAtlasModelData,
  MascotBubbleMessage,
  MascotExpressionId,
  MascotHitZone,
  MascotMotionId,
} from '../mascot/types'

const MODEL_DATA = rawModelData as unknown as MascotAtlasModelData

const EXPRESSION_OPTIONS: ReadonlyArray<{ id: MascotExpressionId; labelKey: string }> = [
  { id: 'default', labelKey: 'app.mascot.expressions.default' },
  { id: 'gentle', labelKey: 'app.mascot.expressions.gentle' },
  { id: 'happy', labelKey: 'app.mascot.expressions.happy' },
  { id: 'wink', labelKey: 'app.mascot.expressions.wink' },
  { id: 'shy', labelKey: 'app.mascot.expressions.shy' },
  { id: 'puff_pout', labelKey: 'app.mascot.expressions.puffPout' },
  { id: 'tongue_play', labelKey: 'app.mascot.expressions.tonguePlay' },
  { id: 'surprised', labelKey: 'app.mascot.expressions.surprised' },
  { id: 'calm', labelKey: 'app.mascot.expressions.calm' },
  { id: 'lean_in', labelKey: 'app.mascot.expressions.leanIn' },
]

const MOTION_OPTIONS: ReadonlyArray<{ id: MascotMotionId; labelKey: string }> = [
  { id: 'wave_hello', labelKey: 'app.mascot.motions.waveHello' },
  { id: 'lantern_lift', labelKey: 'app.mascot.motions.lanternLift' },
  { id: 'breeze', labelKey: 'app.mascot.motions.breeze' },
  { id: 'joyful_arms', labelKey: 'app.mascot.motions.joyfulArms' },
  { id: 'lean_closer', labelKey: 'app.mascot.motions.leanCloser' },
  { id: 'idle', labelKey: 'app.mascot.motions.idle' },
]

const HIT_LINE_KEYS: Readonly<Record<Exclude<MascotHitZone, 'background'>, readonly string[]>> = {
  head: ['app.mascot.hits.head1', 'app.mascot.hits.head2'],
  cheek: ['app.mascot.hits.cheek1', 'app.mascot.hits.cheek2'],
  lantern: ['app.mascot.hits.lantern1', 'app.mascot.hits.lantern2'],
  right_arm: ['app.mascot.hits.rightArm1', 'app.mascot.hits.rightArm2'],
  left_arm: ['app.mascot.hits.leftArm1', 'app.mascot.hits.leftArm2'],
  skirt: ['app.mascot.hits.skirt1', 'app.mascot.hits.skirt2'],
}

const ORB_SIZE = 44
const VIEWPORT_MARGIN = 10
const DRAG_THRESHOLD_PX = 6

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
 * - 桌面端右下角自由悬浮（支持拖拽、缩放、收起为青玉莲灯浮标）；移动端竖屏默认收起为浮标；
 * - 底层采用图集化 WebGL2 引擎（2 张合图，CDN HD 优先 + 同源 SD 自动容灾兜底，<= 15° 黄金视觉角度护栏）；
 * - 支持全局温和视线追踪、六部位点击物理互动、表情/动作快速切换与游戏核心事件深度联动。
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

  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [activeExpression, setActiveExpression] = useState<MascotExpressionId>('default')
  const [activeMotion, setActiveMotion] = useState<MascotMotionId>('idle')
  const [menuOpen, setMenuOpen] = useState(false)
  const [bubble, setBubble] = useState<MascotBubbleMessage | null>(null)
  const [orbUnreadDot, setOrbUnreadDot] = useState(false)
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
  const bubbleTimerRef = useRef<number | null>(null)
  const eventTrackerRef = useRef(createMascotEventTrackerState())
  const greetedPlayerRef = useRef<string | null>(null)
  const hitCycleRef = useRef<Record<string, number>>({})
  const collapsedRef = useRef(collapsed)
  collapsedRef.current = collapsed

  const baseWidth = isMobile ? 206 : 254
  const baseHeight = isMobile ? 236 : 292
  const stageWidth = Math.round(baseWidth * scale)
  const stageHeight = Math.round(baseHeight * scale)
  const boxWidth = collapsed ? ORB_SIZE : stageWidth
  const boxHeight = collapsed ? ORB_SIZE : stageHeight

  const resolvedPos = dragPos ?? clampPositionToViewport(
    storedPosition ?? computeDefaultDockPosition(boxWidth, boxHeight, isMobile),
    boxWidth,
    boxHeight,
  )

  const showBubble = useCallback((text: string, options?: { tone?: 'jade' | 'gold' | 'rose'; durationMs?: number; speakSec?: number }) => {
    const durationMs = options?.durationMs ?? 4200
    bubbleSeqRef.current += 1
    setBubble({
      id: bubbleSeqRef.current,
      text,
      tone: options?.tone ?? 'jade',
      durationMs,
    })
    if (options?.speakSec && options.speakSec > 0) {
      animatorRef.current?.speakFor(options.speakSec)
    }
    if (bubbleTimerRef.current !== null) {
      window.clearTimeout(bubbleTimerRef.current)
    }
    bubbleTimerRef.current = window.setTimeout(() => {
      setBubble(null)
      bubbleTimerRef.current = null
    }, durationMs)
  }, [])

  useEffect(() => {
    return () => {
      if (bubbleTimerRef.current !== null) {
        window.clearTimeout(bubbleTimerRef.current)
      }
    }
  }, [])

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

  // 游戏状态深度联动订阅（突破、证丹、稀世掉落、斩首、斗法、血危、新仙门传书）
  useEffect(() => {
    if (!enabled || !eventsEnabled) return undefined

    const evaluateCurrent = () => {
      const gs = useGameStore.getState()
      const ms = useMailStore.getState()
      if (!gs.hasReceivedSnapshot || !gs.playerId) return

      const headEntry = gs.queue.entries[0]
      const inCombat = Boolean(headEntry && (headEntry.type === 'combat' || headEntry.expedition?.phase === 'combat'))
      const res = gs.combatResources
      const hpRatio =
        res && res.maxHitpoints > 0 ? Math.max(0, Math.min(1, res.hitpoints / res.maxHitpoints)) : null

      const reaction = evaluateMascotGameEvent(eventTrackerRef.current, {
        playerId: gs.playerId,
        realmLevel: gs.stats.realmLevel ?? 0,
        isPendingBreakthrough: gs.isPendingBreakthrough,
        jindanMaxGrade: gs.stats.jindanMaxGrade ?? 0,
        bossKills: gs.stats.bossKills ?? 0,
        duelWins: gs.stats.duelWins ?? 0,
        combatLosses: gs.stats.combatLosses ?? 0,
        duelLosses: gs.stats.duelLosses ?? 0,
        hpRatio,
        inCombat,
        mailPendingCount: (ms.summary.unreadCount ?? 0) + (ms.summary.claimableCount ?? 0),
        mailForceRedDot: Boolean(ms.summary.forceRedDot),
        inventory: gs.inventory,
        itemsCatalog: gs.items,
        equipmentCatalog: gs.equipment,
      })

      if (!reaction) return
      if (collapsedRef.current) {
        setOrbUnreadDot(true)
        return
      }

      const animator = animatorRef.current
      if (animator) {
        animator.triggerTemporaryExpression(reaction.expression, reaction.expressionDurationSec)
        if (reaction.motion) animator.playMotion(reaction.motion)
      }
      showBubble(getT()(reaction.messageKey, reaction.messageParams as Record<string, string | number> | undefined), {
        tone: reaction.tone,
        durationMs: reaction.bubbleDurationMs,
        speakSec: reaction.speakDurationSec,
      })
    }

    evaluateCurrent()
    const unsubGame = useGameStore.subscribe(evaluateCurrent)
    const unsubMail = useMailStore.subscribe(evaluateCurrent)
    return () => {
      unsubGame()
      unsubMail()
    }
  }, [enabled, eventsEnabled, showBubble])

  // 首次进游温润问候 / 每日未签到温柔提醒（每个角色会话仅触发一次）
  useEffect(() => {
    if (!enabled || collapsed || loadState !== 'ready') return undefined
    const playerId = useGameStore.getState().playerId
    if (!playerId || greetedPlayerRef.current === playerId) return undefined

    const timer = window.setTimeout(() => {
      if (greetedPlayerRef.current === playerId || collapsedRef.current) return
      greetedPlayerRef.current = playerId

      const checkin = useCheckinStore.getState()
      const canCheckin = eventsEnabled && hasCheckinRedDot(checkin.summary, checkin.status)
      const msgKey = canCheckin ? 'app.mascot.events.checkinReady' : resolveTimeGreetingKey()
      animatorRef.current?.playMotion(canCheckin ? 'lantern_lift' : 'wave_hello')
      animatorRef.current?.triggerTemporaryExpression('gentle', 4.0)
      showBubble(getT()(msgKey), {
        tone: canCheckin ? 'gold' : 'jade',
        durationMs: 4800,
        speakSec: 1.9,
      })
    }, 1800)

    return () => window.clearTimeout(timer)
  }, [enabled, collapsed, loadState, eventsEnabled, showBubble])

  // 静默期偶发修仙伴修轻语（每 4 分钟至多一句，不抢占用户交互）
  useEffect(() => {
    if (!enabled || !eventsEnabled || collapsed || !documentVisible || loadState !== 'ready') return undefined

    const intervalId = window.setInterval(() => {
      if (collapsedRef.current || document.visibilityState === 'hidden') return
      const actionType = useGameStore.getState().queue.entries[0]?.type ?? null
      const msgKey = resolveIdleCompanionKey(actionType)
      animatorRef.current?.triggerTemporaryExpression('gentle', 3.4)
      showBubble(getT()(msgKey), {
        tone: 'jade',
        durationMs: 4200,
        speakSec: 1.6,
      })
    }, 240_000)

    return () => window.clearInterval(intervalId)
  }, [enabled, eventsEnabled, collapsed, documentVisible, loadState, showBubble])

  // 统一处理展开态与收起态浮标的拖动与轻触互动（移动 > 6px 为拖动，<= 6px 为点击）
  const startPointerInteraction = useCallback(
    (event: React.PointerEvent<HTMLElement>, mode: 'stage' | 'orb') => {
      if (event.button !== 0) return
      if (mode === 'stage' && (event.target as HTMLElement).closest('.mascot-toolbar, .mascot-bubble')) return

      const startClientX = event.clientX
      const startClientY = event.clientY
      const startOrigin = resolvedPos
      const curW = boxWidth
      const curH = boxHeight
      let moved = false
      let latestPos = startOrigin

      const onMove = (e: PointerEvent) => {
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
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)

        if (moved) {
          setDragging(false)
          setDragPos(null)
          setPosition(latestPos)
          return
        }

        if (mode === 'orb') {
          setOrbUnreadDot(false)
          setCollapsed(false)
          return
        }

        const engine = engineRef.current
        const animator = animatorRef.current
        if (!engine || !animator) return
        const zone = engine.hitTest(e.clientX, e.clientY)
        const hit = animator.triggerHit(zone)
        if (!hit) return

        const pool = HIT_LINE_KEYS[hit]
        const nextIdx = (hitCycleRef.current[hit] ?? 0) % pool.length
        hitCycleRef.current[hit] = nextIdx + 1
        showBubble(getT()(pool[nextIdx]), {
          tone: hit === 'lantern' ? 'gold' : hit === 'cheek' ? 'rose' : 'jade',
          durationMs: 3800,
          speakSec: 1.6,
        })
      }

      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    },
    [resolvedPos, boxWidth, boxHeight, setPosition, setCollapsed, showBubble],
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
    setBubble(null)
    setCollapsed(true)
  }, [setCollapsed])

  if (!enabled) return null

  // 按视口边界自适应气泡朝向（避免左右和上沿裁切）
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const bubbleAlignClass =
    resolvedPos.x + boxWidth * 0.5 > vw - 140
      ? ' is-align-right'
      : resolvedPos.x + boxWidth * 0.5 < 140
        ? ' is-align-left'
        : ''
  const bubbleVerticalClass = resolvedPos.y < 92 ? ' is-below' : ''

  return (
    <div
      ref={shellRef}
      className={`mascot-shell${dragging ? ' is-dragging' : ''}`}
      style={{ left: `${resolvedPos.x}px`, top: `${resolvedPos.y}px` }}
      aria-label={t('app.mascot.name')}
    >
      {collapsed ? (
        <FloatingTooltip placement="left" title={t('app.mascot.expandTooltip')} tone="jade">
          <button
            type="button"
            className="mascot-dock-orb"
            aria-label={t('app.mascot.expandTooltip')}
            onPointerDown={e => startPointerInteraction(e, 'orb')}
          >
            <LotusLanternGlyph />
            {orbUnreadDot && <span className="mascot-dock-dot" aria-hidden="true" />}
          </button>
        </FloatingTooltip>
      ) : (
        <div
          className={`mascot-stage${menuOpen ? ' is-controls-pinned' : ''}`}
          style={{ width: `${stageWidth}px`, height: `${stageHeight}px` }}
          onPointerDown={e => startPointerInteraction(e, 'stage')}
          onWheel={handleWheelZoom}
        >
          {bubble && (
            <div
              key={bubble.id}
              role="status"
              className={`mascot-bubble mascot-bubble--${bubble.tone ?? 'jade'}${bubbleAlignClass}${bubbleVerticalClass}`}
              onClick={() => setBubble(null)}
            >
              {bubble.text}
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
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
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
