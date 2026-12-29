import { normalizePlayerAvatarId, useAvatarStore } from '../game/avatarStore'
import { useGameStore } from '../game/gameStore'
import { useMailStore } from '../game/mailStore'
import { useMarketStore } from '../game/marketStore'
import { useCheckinStore } from '../game/checkinStore'
import { suppressMascotLootAlert } from '../mascot/mascotLootGuard'
import { useForumStore } from '../game/forumStore'
import { useSocialStore } from '../game/socialStore'
import { finishPendingAwakening } from '../game/traitAwakeningSettlement'
import { isExternalLocaleActive, localeListSep, resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { refreshTraitCatalog } from '../game/useTraitCatalog'
import { getT, type TFunction } from '../i18n'
import { useChatDraftStore } from '../logging/chatDraftStore'
import { chatService } from '../logging/chatService'
import { gameLogService } from '../logging/gameLogService'
import { notifyIncomingChatMessage, notifyIncomingLogEvents, useLogUnreadStore } from '../logging/logUnreadStore'
import { clearStoredAccount } from './account'
import {
  createRequestId,
  decodeEnvelope,
  decodeJsonPayload,
  encodeJsonEnvelope,
  type ChatChannel,
  type ChatHistoryDto,
  type ChatHistoryRequestDto,
  type ChatLikeChangedDto,
  type ChatLikeSetDto,
  type ChatMessageDto,
  type ChatSendDto,
  type CheckinSummaryDto,
  type ForumSummaryDto,
  type CommandResultDto,
  CommandResultSnapshotForm,
  type ErrorDto,
  type HelloResponse,
  type LogBatchDto,
  type MailSummaryDto,
  type PartyLobbyDto,
  type PartyLobbyRequestDto,
  type PartyProfileDto,
  type PlayerCardDto,
  type PlayerCardRequestDto,
  type PlayerSnapshotDeltaDto,
  type PlayerSnapshotDto,
  type PongResponse,
  type SocialAction,
  type SocialActionDto,
  type SocialPresenceDeltaDto,
  type SocialStateDto,
  UnknownWireMessageTypeError,
  WireMessageType,
} from './protocol'
import { decodePlayerSnapshotDeltaDto, decodePlayerSnapshotDto } from './snapshot'
import { fetchMarketStats, getCatalogFingerprint } from './apiClient'
import { getApiUrl } from './apiUrl'
import { getSessionAccount, getSessionGeneration, setReplyHelloId } from './sessionState'
import { SnapshotUpgradeRequiredError } from './snapshotSchemaGate'
import { useUiStore } from '../uiStore'
import type { AwakenedTraitResult } from '../game/types'
import { collectAccountSignals } from './accountSignals'
import {
  ANTI_MULTI_CLOSE_NOTICE_KEYS,
  sessionNotices,
  applyAntiMultiOpenConfig,
  getModuleDeclaration,
  isTabBlocked,
  registerBlockedTeardown,
} from '../private'
import { checkVersionFromApi, notifyServerVersion } from './versionManager'

const APP_VERSION = String(import.meta.env.VITE_APP_VERSION ?? 'dev')

/** 配表指纹不匹配事件：服务端拒绝 Hello 后派发，App 监听该事件重新拉取配表并放行重连。 */
export const GAME_DATA_MISMATCH_EVENT = 'daohua:game-data-mismatch'

/** 时间窗内连续解析失败达到该帧数时，触发一次快照重建（resync）。 */
const PARSE_FAILURE_RESYNC_THRESHOLD = 5
/** 时间窗内连续解析失败达到该帧数时，断开并交给指数退避重连。 */
const PARSE_FAILURE_FATAL_COUNT = 20
/** 解析失败计数的滑动时间窗长度。 */
const PARSE_FAILURE_WINDOW_MS = 30_000
/** 同类解析错误提示的节流间隔，避免坏帧连发刷屏。 */
const PARSE_FAILURE_NOTICE_THROTTLE_MS = 4_000

type UnitInspectTarget = { side: 'enemy' | 'ally'; index: number }

/** WebSocket 端点：默认同源 /ws（https 自动切 wss），仅外部后端场景用 VITE_WS_URL 覆盖 */
function getEndpoint(): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined
  if (configured) return configured
  return `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`
}

/**
 * 道化太初客户端核心网络管理器（基于 wire.v1 二进制信封）。
 *
 * 核心架构原则：
 * 1. 鉴权通过 HttpOnly 会话 Cookie 维护，URL 中绝不携带 token 或明文密码；
 * 2. 状态下发只接受全量 SnapshotDto 或增量 SnapshotDeltaDto；
 * 3. 具备指数退避自动重连（500ms -> 8000ms）、心跳探活（25s Ping）与解析异常自愈重建机制。
 */
export class GameClient {
  /** 由游戏界面挂载，队列编辑成功后才展示基于编辑前顺序计算的提醒。 */
  prepareQueueHint?: (command: string, edit: object) => (() => void) | undefined
  private socket: WebSocket | null = null
  private reconnectTimer: number | undefined
  private heartbeatTimer: number | undefined
  private disposed = false
  /** 会话世代：账号切换、连接重建和 dispose 后，旧 socket 的异步回调一律失效。 */
  private sessionGeneration = 0
  private accountGeneration = getSessionGeneration()
  private firstSnapshotTimer: number | undefined
  private hasConnectionBaseline = false
  private baselineSince: number | null = null
  private snapshotRecoveryPending = false
  private snapshotRecoveryAttempts = 0
  private snapshotTerminal: 'common.net.snapshotUnavailable' | 'common.net.snapshotUpdateRequired' | null = null
  private static readonly FIRST_SNAPSHOT_TIMEOUT_MS = 20_000
  private static readonly MAX_SNAPSHOT_REBUILDS = 3
  private reconnectDelay = 500
  private lastServerSequence = 0
  private outboundSequence = 0
  private parseFailureCount = 0
  private parseFailureWindowStart = 0
  private parseFailureResynced = false
  private lastParseErrorKey = ''
  private lastParseErrorAt = 0
  /** 配表指纹不匹配后挂起自动重连，等待 App 重新拉取配表（connect() 时清除）。 */
  private catalogRefreshPending = false
  /** 最近一次登记的单位详情观察目标；重连握手完成后按原样重放，恢复按需属性投影。 */
  private lastInspectTarget: UnitInspectTarget | null = null
  /** 仅记录本连接成功写入的目标，握手中或发送失败的意图不能挡住后续重试。 */
  private sentInspectTarget: UnitInspectTarget | null = null
  /** 待处理请求计时器；连接关闭后保留元数据，避免把可能已执行的命令静默判定为失败。 */
  private readonly pendingRequests = new Map<string, { timer: number; onResult?: (ok: boolean, code?: string) => void; command?: string }>()
  private readonly pendingChatSends = new Map<string, { finish: (ok: boolean) => void; timer: number }>()
  /** 手动测速与周期探活共用一份在途探测。 */
  private pendingPing: { requestId: string; sentAt: number; timer: number } | undefined
  private lastPingAt = -Infinity
  private readonly awaitingReconnectRequests = new Map<string, string | undefined>()
  /** 当前连接是否已完成 HelloAck：区分「从未握上就断」与「正常会话中断」 */
  private helloAckReceived = false
  /** 只取本连接最近成功合入的社交帧序号，其他业务帧可在两次社交更新间穿插。 */
  private lastSocialSequence = 0
  /** 连续握手未成次数：达到阈值后探测 HTTP 会话有效性，把「会话已过期」从无限静默重连中识别出来 */
  private consecutiveConnectFailures = 0
  /** 连续自动重连次数：超过熔断上限后停止后台无限空转重连，转入手动重试 */
  private reconnectAttempts = 0
  /** 最近一次 HTTP 会话探测识别到的服务端更新/异常原因键（用于重连熔断展示精准状态） */
  private lastOutageReasonKey: 'common.net.serverUpdating' | 'common.net.serverUnavailable' | null = null
  /** 坊市行情统计轮询计时器：仅在会话在线期间运行，连接断开即停。 */
  private marketStatsTimer: number | undefined
  private marketStatsController: AbortController | undefined
  /**
   * 入站帧串行链：delta 的 section checksum 解码是真异步（crypto.subtle），
   * 并发处理会让多帧共享同一旧基线互相覆盖应用结果；串行后应用顺序恒等于通道到达序。
   */
  private messageChain: Promise<void> = Promise.resolve()
  private static readonly REQUEST_TIMEOUT_MS = 15_000
  private static readonly HEARTBEAT_INTERVAL_MS = 25_000
  /** Ping 发送后等待 Pong 响应的超时上限：超时视为半开死连接，主动关闭触发重连。 */
  private static readonly PONG_TIMEOUT_MS = 10_000
  /** 自动重连熔断上限（约 70 秒退避累加后暂停后台自动重连，由用户点击重试恢复）。 */
  private static readonly MAX_RECONNECT_ATTEMPTS = 12
  /** 已建立快照基线的连接持续一段时间，才视为恢复，避免短连反复重置退避。 */
  private static readonly RECONNECT_STABLE_MS = 30_000
  private static readonly SESSION_PROBE_FAILURE_INTERVAL = 3
  /** 坊市行情统计轮询间隔（15 秒）：悬浮行情卡为低频只读面，不需要盘口级实时性。 */
  private static readonly MARKET_STATS_REFRESH_INTERVAL_MS = 15_000
  /** 行情轮询的页面可见性监听句柄：随 start/stop 成对挂载卸载。 */
  private marketStatsVisibilityHandler: (() => void) | undefined

  /** 当前登录的角色 ID */
  playerId = getSessionAccount()?.playerId ?? ''
  /** 当前登录的账号名 */
  account = getSessionAccount()?.account ?? ''
  /** 当前角色的服务端序号（快照注入用，缺省 0） */
  sequenceId = getSessionAccount()?.sequenceId ?? 0

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== undefined) {
      window.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = undefined
    }
  }

  private armHeartbeat(sourceSocket: WebSocket, sourceGeneration: number, sourcePlayerId: string): void {
    window.clearTimeout(this.heartbeatTimer)
    this.heartbeatTimer = window.setTimeout(() => {
      this.sendPing(sourceSocket, sourceGeneration, sourcePlayerId)
    }, GameClient.HEARTBEAT_INTERVAL_MS)
  }

  /** 单飞探活：主动测速也续订下一次心跳，不重复消耗 Ping 序号与服务端 Pong 统计。 */
  private sendPing(sourceSocket: WebSocket, sourceGeneration: number, sourcePlayerId: string): void {
    if (!this.helloAckReceived || this.pendingPing || sourceSocket.readyState !== WebSocket.OPEN
      || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
    const requestId = createRequestId()
    const sentAt = performance.now()
    this.lastPingAt = sentAt
    this.armHeartbeat(sourceSocket, sourceGeneration, sourcePlayerId)
    const timer = window.setTimeout(() => {
      if (this.pendingPing?.requestId !== requestId) return
      this.pendingPing = undefined
      if (this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId) && sourceSocket.readyState === WebSocket.OPEN) {
        sourceSocket.close(4000, '心跳响应超时')
      }
    }, GameClient.PONG_TIMEOUT_MS)
    this.pendingPing = { requestId, sentAt, timer }
    try {
      sourceSocket.send(encodeJsonEnvelope(WireMessageType.Ping, requestId, this.nextOutboundSequence(), { clientTime: Date.now() }))
    } catch {
      window.clearTimeout(timer)
      this.pendingPing = undefined
      // 发送失败由 WebSocket close 事件统一处理。
    }
  }

  /** 握手完成后可主动测速；距离任意 Ping 不足 1 秒时复用最近探测。 */
  pingNow(): void {
    const socket = this.socket
    if (!socket || performance.now() - this.lastPingAt < 1000) return
    this.sendPing(socket, this.sessionGeneration, this.playerId)
  }

  private stopHeartbeat(): void {
    window.clearTimeout(this.heartbeatTimer)
    this.heartbeatTimer = undefined
    window.clearTimeout(this.pendingPing?.timer)
    this.pendingPing = undefined
    this.lastPingAt = -Infinity
  }

  /**
   * 握手成功后按登录世代协商行情，重连复用 ETag。后台停表，短暂切回前台时沿用剩余间隔，
   * 超过轮询周期才立即补拉，避免可见性通知和定时器重复请求。
   */
  private startMarketStatsSync(socket: WebSocket, generation: number, playerId: string): void {
    this.stopMarketStatsSync()
    const controller = new AbortController()
    this.marketStatsController = controller
    let inFlight = false
    let nextRefreshAt = 0
    const isCurrent = () => !controller.signal.aborted && this.isCurrentSession(socket, generation, playerId)
    const tick = async () => {
      if (!isCurrent() || inFlight || document.visibilityState !== 'visible') return
      inFlight = true
      try {
        const stats = await fetchMarketStats(controller.signal)
        const store = useGameStore.getState()
        if (isCurrent() && stats !== store.marketStats) store.setMarketStats(stats)
      } catch {
        // 行情为只读背景数据：单轮失败静默等待下一周期，不产生用户态噪音。
      } finally {
        inFlight = false
        nextRefreshAt = performance.now() + GameClient.MARKET_STATS_REFRESH_INTERVAL_MS
        if (isCurrent()) schedule()
      }
    }
    const schedule = () => {
      if (this.marketStatsTimer !== undefined) window.clearTimeout(this.marketStatsTimer)
      this.marketStatsTimer = undefined
      if (inFlight || document.visibilityState !== 'visible') return
      const delay = nextRefreshAt - performance.now()
      if (delay <= 0) void tick()
      else this.marketStatsTimer = window.setTimeout(() => void tick(), delay)
    }
    this.marketStatsVisibilityHandler = schedule
    document.addEventListener('visibilitychange', schedule)
    schedule()
  }

  private stopMarketStatsSync(): void {
    this.marketStatsController?.abort()
    this.marketStatsController = undefined
    if (this.marketStatsTimer !== undefined) {
      window.clearTimeout(this.marketStatsTimer)
      this.marketStatsTimer = undefined
    }
    if (this.marketStatsVisibilityHandler !== undefined) {
      document.removeEventListener('visibilitychange', this.marketStatsVisibilityHandler)
      this.marketStatsVisibilityHandler = undefined
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== undefined) return
    this.reconnectAttempts += 1
    if (this.reconnectAttempts > GameClient.MAX_RECONNECT_ATTEMPTS) {
      this.stopHeartbeat()
      const reasonKey = this.lastOutageReasonKey ?? 'common.net.reconnectCircuitBroken'
      useGameStore.getState().setConnection('offline')
      useGameStore.getState().setDisconnectReason(reasonKey)
      useGameStore.getState().setNotice(getT()(reasonKey))
      return
    }
    useGameStore.getState().setConnection('reconnecting')
    const generation = this.sessionGeneration
    const accountGeneration = this.accountGeneration
    // 同一批客户端故障恢复时打散拨号；达到 8 秒上界后仍保留抖动区间。
    const delay = this.reconnectDelay - Math.floor(Math.random() * (this.reconnectDelay / 5))
    this.reconnectDelay = Math.min(8_000, this.reconnectDelay * 2)
    this.reconnectTimer = window.setTimeout(() => {
      if (!this.isCurrentDisconnectedGeneration(generation, accountGeneration)) return
      this.reconnectTimer = undefined
      this.open()
    }, delay)
  }

  /**
   * 会话有效性探测：连续多次连接未握上时调用。浏览器对 WS 握手 401 只给出 close 1006，
   * 与服务不可达不可区分；这里经 HTTP 会话端点甄别——401 按认证失败终态处置（停连+过期提示），
   * 避免 cookie 过期/会话被吊销后陷入无上限的静默重连；其余情况继续既有退避重连。
   */
  private isCurrentDisconnectedGeneration(generation: number, accountGeneration: number): boolean {
    return !this.disposed && this.socket === null && generation === this.sessionGeneration
      && accountGeneration === this.accountGeneration && accountGeneration === getSessionGeneration()
  }

  private async probeSessionValidity(): Promise<void> {
    const generation = this.sessionGeneration
    const accountGeneration = this.accountGeneration
    const isCurrent = () => this.isCurrentDisconnectedGeneration(generation, accountGeneration)
    if (!isCurrent()) return
    try {
      const response = await fetch(getApiUrl('/api/v1/auth/session'), {
        credentials: 'include',
        cache: 'no-store',
        signal: AbortSignal.timeout(8_000),
      })
      if (!isCurrent()) return
      if (response.status === 401) {
        this.consecutiveConnectFailures = 0
        this.lastOutageReasonKey = null
        useGameStore.getState().setConnection('offline')
        useGameStore.getState().setDisconnectReason('common.net.sessionExpired')
        useGameStore.getState().setNotice(getT()('common.net.sessionExpired'))
        return
      }
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        let code: string | undefined
        try {
          const payload = await response.json() as { code?: unknown }
          if (typeof payload?.code === 'string') code = payload.code
        } catch {
          // 非 JSON 网关错误按服务暂不可用处理。
        }
        if (!isCurrent()) return
        const nextReason = code === 'SERVER_UPDATING' ? 'common.net.serverUpdating' : 'common.net.serverUnavailable'
        const noticeKey = code === 'SERVER_UPDATING' ? 'common.net.serverUpdatingNotice' : 'common.net.serverUnavailableNotice'
        if (this.lastOutageReasonKey !== nextReason) {
          this.lastOutageReasonKey = nextReason
          useGameStore.getState().setNotice(getT()(noticeKey))
        }
      } else if (response.ok) {
        this.lastOutageReasonKey = null
      }
    } catch {
      // 探测请求自身失败按「服务不可达」处理，继续退避重连。
    }
    if (isCurrent()) this.scheduleReconnect()
  }

  /** 建立/恢复游戏连接：重置退避与序列号后打开 socket；被互斥阻断或未登录时静默置为 offline */
  connect(): void {
    this.clearReconnectTimer()
    // 标签页被互斥守卫阻断时禁止任何连接尝试（含重试按钮触发的手动重连）。
    if (isTabBlocked()) {
      useGameStore.getState().setConnection('offline')
      return
    }
    const accountInfo = getSessionAccount()
    if (!accountInfo) {
      useGameStore.getState().setConnection('offline')
      return
    }
    const accountGeneration = getSessionGeneration()
    const accountChanged = accountGeneration !== this.accountGeneration || accountInfo.playerId !== this.playerId
      || accountInfo.account !== this.account
      || (accountInfo.sequenceId ?? 0) !== this.sequenceId
    if (accountChanged) {
      this.sessionGeneration += 1
      const staleSocket = this.socket
      this.socket = null
      this.clearFirstSnapshotTimer()
      this.stopHeartbeat()
      this.stopMarketStatsSync()
      useGameStore.getState().setConnection('offline')
      this.clearPendingRequests()
      this.awaitingReconnectRequests.clear()
      useSocialStore.getState().reset()
      if (staleSocket && (staleSocket.readyState === WebSocket.OPEN || staleSocket.readyState === WebSocket.CONNECTING)) {
        staleSocket.close(1000, '账号会话已切换')
      }
    }
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) return
    this.sessionGeneration += 1
    if (!accountChanged && this.snapshotTerminal === 'common.net.snapshotUpdateRequired') return
    this.accountGeneration = accountGeneration
    this.snapshotTerminal = null
    this.snapshotRecoveryAttempts = 0
    if (accountChanged) this.lastInspectTarget = null
    this.playerId = accountInfo.playerId
    this.account = accountInfo.account
    this.sequenceId = accountInfo.sequenceId ?? 0
    gameLogService.activate(this.playerId)
    chatService.activate(this.playerId)
    useChatDraftStore.getState().activate(this.playerId)
    if (accountChanged) {
      useLogUnreadStore.getState().resetAll()
    }
    this.disposed = false
    this.catalogRefreshPending = false
    this.reconnectDelay = 500
    this.consecutiveConnectFailures = 0
    this.reconnectAttempts = 0
    this.lastOutageReasonKey = null
    this.outboundSequence = 0
    this.lastServerSequence = 0
    // 新会话起一条干净的入站串行链；旧链残留任务由 handleMessage 的 socket 一致性检查拦截。
    this.messageChain = Promise.resolve()
    this.open()
  }

  /** 登出：断开连接并清空本地账号态 */
  logout(): void {
    clearStoredAccount()
  }

  /** 彻底停用客户端：停心跳/重连/挂起请求并关闭 socket；dispose 后不再自动重连 */
  dispose(): void {
    setReplyHelloId(null)
    this.sessionGeneration += 1
    this.disposed = true
    this.clearFirstSnapshotTimer()
    this.clearReconnectTimer()
    this.stopHeartbeat()
    this.stopMarketStatsSync()
    useGameStore.getState().setConnection('offline')
    this.clearPendingRequests()
    this.awaitingReconnectRequests.clear()
    gameLogService.reset()
    chatService.reset()
    useChatDraftStore.getState().activate(null)
    useLogUnreadStore.getState().resetAll()
    useSocialStore.getState().reset()
    const socket = this.socket
    this.socket = null
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) socket.close(1000, '客户端断开')
  }

  /** 触发快照重建：断开当前连接（走统一重连路径换取全量 Snapshot），未连接时直接重开 */
  requestSnapshotOrResync(): void {
    if (this.disposed || this.snapshotTerminal || this.snapshotRecoveryPending) return
    const socket = this.socket
    if (!socket) this.open()
    else if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
      socket.close(1000, '协议序列断层，重新建立快照')
    }
  }

  /**
   * 发送新的通用命令信封；命令名和载荷由 wire.v1 直接定义。
   * @param command 领域命令名（如 action.enqueue、loadout.replace 等）
   * @param payload 命令载荷
   * @param expectedStateVersion 期望状态版本；缺省为 0 表示不做乐观并发校验（契约定义）。
   *   常规业务操作单写者隔离与内部不变量由服务端保证，不与后台持续模拟推进的 StateVersion 竞争，
   *   避免频繁误报「玩家状态版本已变化」。
   * @param onResult 配对回执回调；没有错误码的失败表示没有收到权威回执。
   * @param requestId 需要独立核对原请求时由调用方先生成。
   */
  private readonly zongmenRequests = new Set<string>()
  private readonly dongfuRequests = new Set<string>()
  private readonly lingtianRequests = new Set<string>()

  sendCommand<T extends object>(command: string, payload: T, expectedStateVersion = 0,
    onResult?: (ok: boolean, code?: string) => void, requestId = createRequestId()): boolean {
    if (!command || command.length > 96) {
      useGameStore.getState().setNotice(getT()('common.net.invalidCommand'))
      return false
    }
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      useGameStore.getState().setNotice(getT()('common.net.queueOffline'))
      return false
    }
    const commandPayload = { ...payload, requestId }
    const hint = command === 'action.enqueue' || command === 'queue.move' || command === 'queue.configure'
      ? this.prepareQueueHint?.(command, payload) : undefined
    try {
      socket.send(encodeJsonEnvelope(WireMessageType.Command, requestId, this.nextOutboundSequence(), {
        requestId,
        command,
        payload: commandPayload,
        expectedStateVersion,
      }))
      if (command.startsWith('zongmen.')) this.zongmenRequests.add(requestId)
      if (command.startsWith('dongfu.')) this.dongfuRequests.add(requestId)
      if (command.startsWith('lingtian.')) this.lingtianRequests.add(requestId)
      if (
        command === 'shop.buy'
        || command === 'market.place'
        || command === 'market.cancel'
        || command === 'market.claim'
        || command === 'item.use'
      ) {
        suppressMascotLootAlert(3_800)
      }
      if (command === 'market.cancel') {
        const orderId = (payload as { orderId?: unknown }).orderId
        if (typeof orderId === 'string' && orderId.length > 0) {
          useMarketStore.getState().markLocallyCancelledOrder(orderId)
        }
      }
      this.trackRequest(requestId, hint ? (ok, code) => {
        onResult?.(ok, code)
        if (ok) hint()
      } : onResult, command === 'trait.awaken' || command === 'trait.awaken.choose', command)
      return true
    } catch {
      useGameStore.getState().setNotice(getT()('common.net.queueOffline'))
      return false
    }
  }

  /**
   * 发送传音发言（ChatSend 信封）。
   * 消息权威落库在服务端，本方法只负责上行；回显由服务端广播的 ChatMessage 帧驱动。
   */
  sendChat(channel: ChatChannel, body: string, targetPlayerId?: string | null, quoteMessageId?: string, onResult?: (ok: boolean) => void): boolean {
    const socket = this.ensureOpenSocket()
    if (!socket || !this.isCurrentSession(socket, this.sessionGeneration, this.playerId)) return false
    const requestId = createRequestId()
    const payload: ChatSendDto = { requestId, channel, body, targetPlayerId, quoteMessageId }
    if (!this.trySend(socket, WireMessageType.ChatSend, requestId, payload)) return false
    if (onResult) {
      const timer = window.setTimeout(() => {
        this.finishChatSend(requestId, false)
        useGameStore.getState().setNotice(getT()('common.net.requestTimeout'))
      }, 15_000)
      this.pendingChatSends.set(requestId, { finish: onResult, timer })
    }
    return true
  }

  setChatLike(payload: ChatLikeSetDto): boolean {
    const socket = this.ensureOpenSocket()
    if (!socket || !this.isCurrentSession(socket, this.sessionGeneration, this.playerId)) return false
    return this.trySend(socket, WireMessageType.ChatLikeSet, createRequestId(), payload)
  }

  /** 请求某频道历史回放（ChatHistoryRequest 信封）；服务端以 ChatHistory 应答。 */
  requestChatHistory(channel: ChatChannel, targetPlayerId?: string | null): boolean {
    const socket = this.ensureOpenSocket()
    if (!socket) return false
    const payload: ChatHistoryRequestDto = { channel, ...(targetPlayerId ? { targetPlayerId } : {}) }
    return this.trySend(socket, WireMessageType.ChatHistoryRequest, createRequestId(), payload)
  }

  /**
   * 登记/清除单位详情观察目标（UnitInspect 火忘帧，无回执）。
   * 服务端仅对命中下标的敌怪/斗法镜像/盟友单位随快照投影属性面板；target=null 清除。
   */
  sendUnitInspect(target: UnitInspectTarget | null): boolean {
    this.lastInspectTarget = target
    const socket = this.socket
    if (!this.helloAckReceived || socket?.readyState !== WebSocket.OPEN) return false
    const last = this.sentInspectTarget
    if (target === last || (target !== null && last !== null && target.side === last.side && target.index === last.index))
      return true
    if (!this.trySend(socket, WireMessageType.UnitInspect, createRequestId(), { side: target?.side ?? null, index: target?.index ?? null }))
      return false
    this.sentInspectTarget = target
    return true
  }

  /**
   * 发送社交指令（SocialAction 信封）；服务端以带 requestId 的 SocialState 应答，失败走 Error 帧。
   * 队伍类指令通过 extras 携带扩展载荷：party.join 用 partyId，party.share 用 channel，
   * party.create/party.update/party.match.set 用 party 档案补丁；斗地主动作携带牌局版本与操作数据。
   */
  sendSocialAction(
    action: SocialAction,
    targetPlayerId?: string | null,
    targetName?: string | null,
    extras?: {
      partyId?: string | null
      channel?: ChatChannel | null
      party?: PartyProfileDto | null
      gameId?: string | null
      gameVersion?: number | null
      bidAction?: 'pass' | 'call' | 'rob' | null
      cards?: number[] | null
      interaction?: string | null
      assistMode?: boolean | null
      douDiZhuTier?: number | null
      presetId?: string | null
      bossPresetId?: string | null
      duelPresetId?: string | null
      bringYuanshen?: boolean
      preparationGeneration?: string | null
    },
    onResult?: (ok: boolean) => void,
  ): boolean {
    const socket = this.ensureOpenSocket()
    if (!socket) return false
    const requestId = createRequestId()
    const payload: SocialActionDto = {
      requestId,
      action,
      ...(targetPlayerId ? { targetPlayerId } : {}),
      ...(targetName ? { targetName } : {}),
      ...(extras?.partyId ? { partyId: extras.partyId } : {}),
      ...(extras?.channel ? { channel: extras.channel } : {}),
      ...(extras?.party ? { party: extras.party } : {}),
      ...(extras?.gameId ? { gameId: extras.gameId } : {}),
      ...(extras?.gameVersion !== undefined ? { gameVersion: extras.gameVersion } : {}),
      ...(extras?.bidAction ? { bidAction: extras.bidAction } : {}),
      ...(extras?.cards ? { cards: extras.cards } : {}),
      ...(extras?.interaction ? { interaction: extras.interaction } : {}),
      ...(extras?.assistMode !== undefined ? { assistMode: extras.assistMode } : {}),
      ...(extras?.douDiZhuTier !== undefined && extras.douDiZhuTier !== null ? { douDiZhuTier: extras.douDiZhuTier } : {}),
      ...(extras?.presetId ? { presetId: extras.presetId } : {}),
      ...(extras?.bossPresetId ? { bossPresetId: extras.bossPresetId } : {}),
      ...(extras?.duelPresetId ? { duelPresetId: extras.duelPresetId } : {}),
      ...(extras?.bringYuanshen && { bringYuanshen: true }),
      ...(extras?.preparationGeneration ? { preparationGeneration: extras.preparationGeneration } : {}),
    }
    if (!this.trySend(socket, WireMessageType.SocialAction, requestId, payload)) return false
    // 社交成功应答是带 requestId 的 SocialState（必达）、失败是 Error 帧：登记超时计时器做兜底，
    // 超时仅提示——状态由重连全量握手或下一次 StateChanged 广播最终一致。
    this.trackRequest(requestId, onResult)
    return true
  }

  /** 请求组队大厅视图（PartyLobbyRequest 信封）；服务端以 PartyLobby 应答，结果整体替换 socialStore.lobby。 */
  requestPartyLobby(filter: { activityKind?: string | null; nodeId?: string | null; minValuation?: number | null } = {}): boolean {
    const socket = this.ensureOpenSocket()
    if (!socket) return false
    const payload: PartyLobbyRequestDto = {
      requestId: createRequestId(),
      ...(filter.activityKind ? { activityKind: filter.activityKind as PartyLobbyRequestDto['activityKind'] } : {}),
      ...(filter.nodeId ? { nodeId: filter.nodeId } : {}),
      ...(filter.minValuation !== undefined && filter.minValuation !== null ? { minValuation: filter.minValuation } : {}),
    }
    return this.trySend(socket, WireMessageType.PartyLobbyRequest, payload.requestId, payload)
  }

  /**
   * 请求队伍成员角色信息卡（PlayerCardRequest 信封）；服务端以 PlayerCard 必达应答。
   * 返回本次请求 ID（用于和应答 requestId 配对）；发送失败为 null。
   */
  requestPlayerCard(playerId: string): string | null {
    const socket = this.ensureOpenSocket()
    if (!socket) {
      useGameStore.getState().setNotice(getT()('common.net.queueOffline'))
      return null
    }
    const payload: PlayerCardRequestDto = { requestId: createRequestId(), playerId }
    if (!this.trySend(socket, WireMessageType.PlayerCardRequest, payload.requestId, payload)) {
      useGameStore.getState().setNotice(getT()('common.net.queueOffline'))
      return null
    }
    return payload.requestId
  }

  private clearFirstSnapshotTimer(): void {
    if (this.firstSnapshotTimer !== undefined) window.clearTimeout(this.firstSnapshotTimer)
    this.firstSnapshotTimer = undefined
  }

  private acceptFullSnapshot(snapshot: Awaited<ReturnType<typeof decodePlayerSnapshotDto>>): void {
    const store = useGameStore.getState()
    if (snapshot.playerId !== this.playerId) throw new Error('快照角色不匹配。')
    if (store.hasReceivedSnapshot && snapshot.version < store.version) {
      if (!this.hasConnectionBaseline) throw new Error('重连快照早于当前进度。')
      return
    }
    store.applySnapshot(snapshot)
    applySnapshotAvatar(snapshot, true)
    if (!this.hasConnectionBaseline) this.baselineSince = Date.now()
    this.hasConnectionBaseline = true
    this.clearFirstSnapshotTimer()
    this.awaitingReconnectRequests.clear()
    if (this.helloAckReceived) store.setConnection('online')
  }

  private acceptSnapshotPatch(patch: Awaited<ReturnType<typeof decodePlayerSnapshotDeltaDto>>, allowSameVersion: boolean): void {
    const store = useGameStore.getState()
    if (patch.version < store.version || (patch.version === store.version && !allowSameVersion)) return
    store.applyPatch(patch, { allowSameVersion })
    applySnapshotAvatar(patch, false)
  }

  private failSnapshot(error: unknown, socket: WebSocket): void {
    if (this.snapshotRecoveryPending) return
    this.snapshotRecoveryPending = true
    this.hasConnectionBaseline = false
    this.clearFirstSnapshotTimer()
    if (error instanceof SnapshotUpgradeRequiredError) {
      this.snapshotTerminal = 'common.net.snapshotUpdateRequired'
    } else {
      // 健康运行一段时间后再恢复预算，避免每次成功收到全量、下一帧又坏的重连循环。
      if (this.baselineSince !== null && Date.now() - this.baselineSince >= PARSE_FAILURE_WINDOW_MS) {
        this.snapshotRecoveryAttempts = 0
      }
      if (++this.snapshotRecoveryAttempts > GameClient.MAX_SNAPSHOT_REBUILDS) {
        this.snapshotTerminal = 'common.net.snapshotUnavailable'
      }
    }
    const store = useGameStore.getState()
    if (this.snapshotTerminal) {
      store.setDisconnectReason(this.snapshotTerminal)
      store.setConnection('offline')
      store.setNotice(getT()(this.snapshotTerminal))
    } else {
      store.setConnection('reconnecting')
    }
    socket.close(1000, '重新建立权威快照')
  }

  private isCurrentSession(sourceSocket: WebSocket, sourceGeneration: number, sourcePlayerId: string): boolean {
    return !this.disposed
      && this.accountGeneration === getSessionGeneration()
      && this.socket === sourceSocket
      && this.sessionGeneration === sourceGeneration
      && this.playerId === sourcePlayerId
      && getSessionAccount()?.playerId === sourcePlayerId
  }

  private ensureOpenSocket(): WebSocket | null {
    const socket = this.socket
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      useGameStore.getState().setNotice(getT()('common.net.queueOffline'))
      return null
    }
    return socket
  }

  private trySend<T extends object>(socket: WebSocket, messageType: WireMessageType, requestId: string, payload: T): boolean {
    try {
      socket.send(encodeJsonEnvelope(messageType, requestId, this.nextOutboundSequence(), payload))
      return true
    } catch {
      useGameStore.getState().setNotice(getT()('common.net.queueOffline'))
      return false
    }
  }

  private open(): void {
    this.clearReconnectTimer()
    const session = getSessionAccount()
    if (this.disposed || this.snapshotTerminal || this.accountGeneration !== getSessionGeneration() || !session || session.playerId !== this.playerId || session.account !== this.account || (session.sequenceId ?? 0) !== this.sequenceId) return
    this.sessionGeneration += 1
    this.stopHeartbeat()
    this.stopMarketStatsSync()
    this.helloAckReceived = false
    setReplyHelloId(null)
    this.sentInspectTarget = null
    this.lastSocialSequence = 0
    this.hasConnectionBaseline = false
    this.baselineSince = null
    this.snapshotRecoveryPending = false
    this.clearFirstSnapshotTimer()
    this.messageChain = Promise.resolve()
    this.outboundSequence = 0
    this.lastServerSequence = 0
    // 新连接发起即清除上一次的终态断连原因，避免旧原因残留到下一次断连。
    useGameStore.getState().setDisconnectReason(null)
    useGameStore.getState().setConnection(this.reconnectDelay > 500 ? 'reconnecting' : 'connecting')
    let socket: WebSocket
    try {
      socket = new WebSocket(getEndpoint())
    } catch {
      // 配置错误或浏览器拒绝建立连接时，转入与 close 事件相同的退避路径。
      this.scheduleReconnect()
      return
    }
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    const sourceGeneration = this.sessionGeneration
    const sourcePlayerId = this.playerId
    this.firstSnapshotTimer = window.setTimeout(() => {
      if (this.isCurrentSession(socket, sourceGeneration, sourcePlayerId) && !this.hasConnectionBaseline) {
        this.failSnapshot(new Error('首个快照等待超时。'), socket)
      }
    }, GameClient.FIRST_SNAPSHOT_TIMEOUT_MS)

    socket.addEventListener('open', () => {
      if (!this.isCurrentSession(socket, sourceGeneration, sourcePlayerId)) {
        socket.close(1000, '客户端已停止')
        return
      }
      // WebSocket 打开不代表会话就绪；等待合法 HelloAck 后才开始探活。
      void this.sendHello(socket, sourceGeneration, sourcePlayerId)
    })
    socket.addEventListener('message', event => {
      const data = event.data
      // handleMessage 自身消化协议解析异常；链上兜底防意外异常永久阻塞后续全部帧。
      this.messageChain = this.messageChain
        .then(() => this.handleMessage(data, socket, sourceGeneration, sourcePlayerId))
        .catch(error => {
          if (this.isCurrentSession(socket, sourceGeneration, sourcePlayerId)) this.handleParseFailure(error)
        })
    })
    socket.addEventListener('error', () => {
      // close 事件统一重连，避免重复提示。
    })
    socket.addEventListener('close', event => {
      // 旧连接关闭不能停止新连接心跳，也不能改变新会话状态。
      if (!this.isCurrentSession(socket, sourceGeneration, sourcePlayerId)) return
      setReplyHelloId(null)
      this.clearFirstSnapshotTimer()
      this.stopHeartbeat()
      this.stopMarketStatsSync()
      this.socket = null
      this.markPendingRequestsAwaitingReconnect()
      // 连接中断时在途名片/队友战报/模拟器导入请求必然失效：统一清理，避免加载态永久悬挂。
      useSocialStore.getState().cancelPendingCardRequests()
      if (this.disposed || this.snapshotTerminal) return
      if (this.helloAckReceived && this.baselineSince !== null && Date.now() - this.baselineSince >= GameClient.RECONNECT_STABLE_MS) {
        this.reconnectDelay = 500
        this.reconnectAttempts = 0
      }
      if (this.snapshotRecoveryPending) {
        this.scheduleReconnect()
        return
      }
      // 配表指纹不匹配：挂起自动重连，等待 App 重新拉取配表成功后显式 connect() 放行。
      if (this.catalogRefreshPending) {
        useGameStore.getState().setConnection('reconnecting')
        return
      }
      const authFailure = event.code === 1008 || (event.code >= 4001 && event.code <= 4004)
      if (authFailure) {
        useGameStore.getState().setConnection('offline')
        useGameStore.getState().setDisconnectReason('common.net.sessionExpired')
        useGameStore.getState().setNotice(getT()('common.net.sessionExpired'))
        return
      }
      // 防多开关闭码（4005-4008）：被顶替/配额拒绝/重复连接均禁止自动重连，否则两端互踢形成乒乓风暴。
      const antiMultiNoticeKey = ANTI_MULTI_CLOSE_NOTICE_KEYS[event.code]
      if (antiMultiNoticeKey) {
        // 同一关闭码也用于握手阶段的通用账号保护。优先保留本次握手已收到的明确拒绝原因。
        const store = useGameStore.getState()
        const reasonKey = !this.helloAckReceived && store.disconnectReason ? store.disconnectReason : antiMultiNoticeKey
        store.setConnection('offline')
        store.setDisconnectReason(reasonKey)
        store.setNotice(getT()(reasonKey))
        return
      }
      if (!this.helloAckReceived) this.consecutiveConnectFailures += 1
      else this.consecutiveConnectFailures = 0
      if (this.consecutiveConnectFailures > 0 && this.consecutiveConnectFailures % GameClient.SESSION_PROBE_FAILURE_INTERVAL === 0) {
        // 首次达到阈值仍探测会话；持续失败时限频，避免每轮都串行等待 HTTP 超时。
        void this.probeSessionValidity()
        return
      }
      this.scheduleReconnect()
    })
  }

  private finishChatSend(requestId: string, ok: boolean): void {
    const request = this.pendingChatSends.get(requestId)
    if (!request) return
    window.clearTimeout(request.timer)
    this.pendingChatSends.delete(requestId)
    request.finish(ok)
  }

  /** UI 只在配对的权威回执到达时确认成功；失败、超时或断线仅结束等待。 */
  private trackRequest(
    requestId: string,
    onResult?: (ok: boolean, code?: string) => void,
    isAwakening = false,
    command?: string,
  ): void {
    this.awaitingReconnectRequests.delete(requestId)
    const timer = window.setTimeout(() => {
      this.finishRequest(requestId, false)
      this.awaitingReconnectRequests.set(requestId, command)
      if (this.zongmenRequests.delete(requestId)) window.dispatchEvent(new Event('daohua:zongmen-result'))
      if (this.dongfuRequests.delete(requestId)) window.dispatchEvent(new Event('daohua:dongfu-result'))
      if (this.lingtianRequests.delete(requestId)) window.dispatchEvent(new Event('daohua:lingtian-result'))
      useGameStore.getState().setNotice(getT()(isAwakening ? 'app.awakeningPool.pending' : 'common.net.requestTimeout'))
    }, GameClient.REQUEST_TIMEOUT_MS)
    this.pendingRequests.set(requestId, { timer, onResult, command })
  }

  /** 仅在连接完成握手且非当前在途请求时，服务端单写者门闸返回的 confirmed=false 才代表可安全解除待查锁死。 */
  public canReleaseUnconfirmedAwakening(playerId: string, requestId: string): boolean {
    return this.playerId === playerId
      && this.helloAckReceived
      && !this.pendingRequests.has(requestId)
      && !this.awaitingReconnectRequests.has(requestId)
  }

  private finishRequest(requestId: string, ok: boolean, code?: string): void {
    const request = this.pendingRequests.get(requestId)
    if (!request) return
    window.clearTimeout(request.timer)
    this.pendingRequests.delete(requestId)
    request.onResult?.(ok, code)
  }

  private clearPendingRequests(): void {
    for (const id of this.pendingChatSends.keys()) this.finishChatSend(id, false)
    for (const id of this.pendingRequests.keys()) this.finishRequest(id, false)
    if (this.zongmenRequests.size > 0) {
      this.zongmenRequests.clear()
      window.dispatchEvent(new Event('daohua:zongmen-result'))
    }
    if (this.dongfuRequests.size > 0) {
      this.dongfuRequests.clear()
      window.dispatchEvent(new Event('daohua:dongfu-result'))
    }
    if (this.lingtianRequests.size > 0) {
      this.lingtianRequests.clear()
      window.dispatchEvent(new Event('daohua:lingtian-result'))
    }
  }

  private markPendingRequestsAwaitingReconnect(): void {
    for (const id of this.pendingChatSends.keys()) this.finishChatSend(id, false)
    for (const requestId of this.pendingRequests.keys()) {
      const command = this.pendingRequests.get(requestId)?.command
      this.finishRequest(requestId, false)
      this.awaitingReconnectRequests.set(requestId, command)
    }
    if (this.zongmenRequests.size > 0) {
      this.zongmenRequests.clear()
      window.dispatchEvent(new Event('daohua:zongmen-result'))
    }
    if (this.dongfuRequests.size > 0) {
      this.dongfuRequests.clear()
      window.dispatchEvent(new Event('daohua:dongfu-result'))
    }
    if (this.lingtianRequests.size > 0) {
      this.lingtianRequests.clear()
      window.dispatchEvent(new Event('daohua:lingtian-result'))
    }
    if (this.awaitingReconnectRequests.size > 0) {
      useGameStore.getState().setNotice(getT()('common.net.requestAwaitingReconnect'))
    }
  }

  private async sendHello(sourceSocket: WebSocket, sourceGeneration: number, sourcePlayerId: string): Promise<void> {
    const socket = sourceSocket
    if (!this.isCurrentSession(socket, sourceGeneration, sourcePlayerId) || socket.readyState !== WebSocket.OPEN) return
    // 设备指纹采集是异步的：等待其完成再发送 Hello，避免配额开启时因缺指纹被拒。
    const accountSignals = await collectAccountSignals()
    const deviceFingerprint = accountSignals.browserFingerprint
    if (!this.isCurrentSession(socket, sourceGeneration, sourcePlayerId) || socket.readyState !== WebSocket.OPEN) return
    try {
      socket.send(encodeJsonEnvelope(WireMessageType.Hello, createRequestId(), this.nextOutboundSequence(), {
        clientVersion: APP_VERSION,
        gameDataFingerprint: getCatalogFingerprint(),
        deviceFingerprint,
        deviceConfigHash: accountSignals.deviceConfigHash,
        deviceId: accountSignals.deviceId,
        moduleDeclaration: getModuleDeclaration(),
      }))
    } catch {
      socket.close(1011, '握手发送失败')
    }
  }

  private nextOutboundSequence(): number {
    const next = this.outboundSequence + 1
    if (!Number.isSafeInteger(next)) throw new Error('客户端协议序列号耗尽。')
    this.outboundSequence = next
    return next
  }

  private async handleMessage(data: unknown, sourceSocket: WebSocket, sourceGeneration: number, sourcePlayerId: string): Promise<void> {
    if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
    let bytes: Uint8Array
    if (data instanceof ArrayBuffer) bytes = new Uint8Array(data)
    else if (data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer())
    else throw new Error('协议帧载荷类型无效。')
    if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return

    let authoritative = false
    try {
      const envelope = decodeEnvelope(bytes)
      if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
      if (envelope.sequence <= this.lastServerSequence) return
      if (this.lastServerSequence > 0 && envelope.sequence > this.lastServerSequence + 1
        && envelope.messageType !== WireMessageType.Snapshot) {
        console.warn(`[gameClient] 检测到服务端协议序号断层：期望 ${this.lastServerSequence + 1}，实际 ${envelope.sequence}，触发重同步。`)
        this.lastServerSequence = envelope.sequence
        this.requestSnapshotOrResync()
        return
      }
      this.lastServerSequence = envelope.sequence
      authoritative = envelope.messageType === WireMessageType.Snapshot
        || envelope.messageType === WireMessageType.SnapshotDelta
        || envelope.messageType === WireMessageType.CommandResult
        || envelope.messageType === WireMessageType.SocialPresenceDelta
      let appliedBusinessPayload = false

      switch (envelope.messageType) {
        case WireMessageType.HelloAck: {
          const hello = decodeJsonPayload<HelloResponse>(envelope)
          const expectedFingerprint = getCatalogFingerprint()
          if (!hello || hello.protocolVersion !== 1 || typeof hello.serverVersion !== 'string' || hello.serverVersion.length === 0
            || typeof hello.gameDataFingerprint !== 'string' || hello.gameDataFingerprint.length === 0
            || !Number.isSafeInteger(hello.serverSequence) || hello.serverSequence !== envelope.sequence || hello.serverSequence <= 0) {
            throw new Error('服务端 HelloAck 载荷无效。')
          }
          notifyServerVersion(hello.serverVersion)
          sessionNotices?.receive(hello.evictedAccounts)
          if (expectedFingerprint && hello.gameDataFingerprint !== expectedFingerprint) {
            this.catalogRefreshPending = true
            sourceSocket.close(1000, '服务端配表指纹不匹配')
            window.dispatchEvent(new Event(GAME_DATA_MISMATCH_EVENT))
            return
          }
          if (hello.presenceStats) {
            useGameStore.getState().setPresenceStats(
              hello.presenceStats.onlineCount,
              hello.presenceStats.offlineIdleCount,
              hello.presenceStats.nodeDuelCombatTeamCount,
              hello.presenceStats.offlineCount,
              hello.presenceStats.nodeDuelCombatTeamsByBracket,
            )
          }
          applyAntiMultiOpenConfig(hello.antiMultiOpen)
          this.helloAckReceived = true
          setReplyHelloId(envelope.requestId)
          if (this.hasConnectionBaseline) useGameStore.getState().setConnection('online')
          this.consecutiveConnectFailures = 0
          this.lastOutageReasonKey = null
          // HelloAck 已携带在线统计，不在每次重连后立即再发一轮 Ping。
          this.armHeartbeat(sourceSocket, sourceGeneration, sourcePlayerId)
          this.startMarketStatsSync(sourceSocket, sourceGeneration, sourcePlayerId)
          if (this.lastInspectTarget) this.sendUnitInspect(this.lastInspectTarget)
          break
        }
        case WireMessageType.Snapshot: {
          const dto = decodeJsonPayload<PlayerSnapshotDto>(envelope)
          // 传入信封原始字节：section checksum 校验直接对线上 data 成员字节区间复算。
          const snapshot = await decodePlayerSnapshotDto(dto, envelope.payload, this.account, this.sequenceId)
          if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
          this.acceptFullSnapshot(snapshot)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.SnapshotDelta: {
          const dto = decodeJsonPayload<PlayerSnapshotDeltaDto>(envelope)
          if (!this.hasConnectionBaseline) break
          const current = useGameStore.getState().toSnapshotView()
          const patch = await decodePlayerSnapshotDeltaDto(dto, current, envelope.payload)
          if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
          // 同版本也可单独推进时钟、更新储灵、钱包或内视。未随包重复发送的道号、法宝沿用当前值。
          this.acceptSnapshotPatch(
            patch,
            Boolean(dto.changedAssets?.length || dto.changedSections?.length || dto.displayName || dto.avatarId
              || dto.fabao || patch.serverTimeUnixSeconds > current.serverTimeUnixSeconds),
          )
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.CommandResult: {
          const result = decodeJsonPayload<CommandResultDto>(envelope)
          authoritative = result.snapshot != null
          if (result.requestId !== envelope.requestId) {
            if (authoritative) throw new Error('命令回执与信封不匹配。')
            return
          }
          const trackedCommand =
            this.pendingRequests.get(result.requestId)?.command ??
            this.awaitingReconnectRequests.get(result.requestId)
          this.awaitingReconnectRequests.delete(result.requestId)
          if (this.zongmenRequests.delete(result.requestId)) window.dispatchEvent(new Event('daohua:zongmen-result'))
          if (this.dongfuRequests.delete(result.requestId)) window.dispatchEvent(new Event('daohua:dongfu-result'))
          if (this.lingtianRequests.delete(result.requestId)) window.dispatchEvent(new Event('daohua:lingtian-result'))
          // 超 15s 晚到的回执仍要合入快照：pending 计时器只负责超时提示，资产差额仅由回执
          // 携带（推送基线已前移后不再重发），整帧丢弃会造成永久缺失；过旧/重复内容
          // 由 applyPatch/applySnapshot 的版本门禁幂等丢弃，requestId 必须与信封一致。
          if (authoritative && result.snapshotForm === CommandResultSnapshotForm.Delta) {
            // 全量快照未到达前的命令回执增量无处合并（同 SnapshotDelta 分支兜底口径）；
            // 仅跳过快照合并，回执的 message/notice 照常展示，状态差额由随后握手全量快照覆盖。
            if (!isPlayerSnapshotDeltaDto(result.snapshot)) throw new Error('命令回执增量快照无效。')
            if (this.hasConnectionBaseline) {
              const current = useGameStore.getState().toSnapshotView()
              const patch = await decodePlayerSnapshotDeltaDto(result.snapshot, current, envelope.payload, ['snapshot', 'changedSections'])
              if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
              // 钱包类命令（market.*/item.*）不推状态版本：同版本回执仍携带资产差额必须合入，仅丢弃严格更旧的回执。
              this.acceptSnapshotPatch(patch, true)
            }
          } else if (authoritative && result.snapshotForm === CommandResultSnapshotForm.Snapshot) {
            if (!isPlayerSnapshotDto(result.snapshot)) throw new Error('命令回执全量快照无效。')
            // 内嵌全量快照的 sections 位于信封 JSON 的 snapshot 成员内，按路径定位 data 字节区间。
            const snapshot = await decodePlayerSnapshotDto(result.snapshot, envelope.payload, this.account, this.sequenceId, ['snapshot', 'sections'])
            if (this.snapshotRecoveryPending || !this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
            this.acceptFullSnapshot(snapshot)
          } else if (authoritative) {
            throw new Error('命令回执快照形态无效。')
          }
          const commandNotice = resolveCommandResultNotice(result, trackedCommand)
          if (commandNotice) {
            useGameStore.getState().setNotice(commandNotice)
          }
          // 迟到的明确回执仍结清原请求；不能依赖已超时的弹窗回调。
          if (result.code !== 'AWAKENING_SETTLEMENT_UNKNOWN' && finishPendingAwakening(sourcePlayerId, result.requestId)
            && result.code === 'AWAKENING_CATALOG_CHANGED') void refreshTraitCatalog()
          this.finishRequest(result.requestId, result.succeeded, result.code)
          if (result.succeeded && trackedCommand === 'market.place') {
            useMarketStore.getState().bumpOrdersDirty()
          }
          if (result.succeeded && result.data && typeof result.data === 'object') {
            const custom = result.data as Record<string, unknown>
            if (Array.isArray(custom.awakenedTraits) && custom.awakenedTraits.length > 0) {
              useUiStore.getState().openAwakenResult(custom.awakenedTraits as AwakenedTraitResult[])
            }
          }
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.ActionResult: {
          // ActionIntent 的专用回执只确认排队结果；权威状态随后由 snapshot/delta 推送。
          const actionResult = decodeJsonPayload<{ requestId?: unknown }>(envelope)
          if (!actionResult || actionResult.requestId !== envelope.requestId) return
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.Error: {
          const error = decodeJsonPayload<ErrorDto>(envelope)
          if (!error || typeof error.code !== 'string' || typeof error.message !== 'string') throw new Error('协议错误载荷无效。')
          if (error.requestId && error.requestId !== envelope.requestId) return
          useSocialStore.getState().failCardRequest(error.requestId ?? envelope.requestId, error.code)
          this.finishChatSend(envelope.requestId, false)
          if (error.requestId) {
            if (
              error.code === 'INVALID_COMMAND'
              || error.code === 'HANDSHAKE_REQUIRED'
              || error.code === 'INVALID_SEQUENCE'
              || error.code === 'SESSION_CLOSED'
            ) {
              finishPendingAwakening(sourcePlayerId, error.requestId)
            }
            this.finishRequest(error.requestId, false, error.code)
            this.awaitingReconnectRequests.delete(error.requestId)
            if (this.zongmenRequests.delete(error.requestId)) {
              window.dispatchEvent(new Event('daohua:zongmen-result'))
            }
            if (this.dongfuRequests.delete(error.requestId)) {
              window.dispatchEvent(new Event('daohua:dongfu-result'))
            }
            if (this.lingtianRequests.delete(error.requestId)) {
              window.dispatchEvent(new Event('daohua:lingtian-result'))
            }
          }
          if (error.code === 'GAME_DATA_MISMATCH') {
            // 客户端配表落后于服务端：服务端保持连接但不放行握手，
            // 此处主动断开并挂起自动重连，通知 App 重新拉取配表后再 connect()。
            this.catalogRefreshPending = true
            sourceSocket.close(1000, '客户端配表指纹不匹配')
            window.dispatchEvent(new Event(GAME_DATA_MISMATCH_EVENT))
          }
          const errorKey = WS_ERROR_I18N_KEYS[error.code]
          if (!this.helloAckReceived && errorKey === 'common.net.wsError.riskCheckFailed') {
            useGameStore.getState().setDisconnectReason(errorKey)
          } else {
            useGameStore.getState().setNotice(resolveWsErrorNotice(error))
          }
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.LogBatch: {
          const batch = decodeJsonPayload<LogBatchDto>(envelope)
          if (!batch || !Array.isArray(batch.events)) throw new Error('日志批次载荷无效。')
          if (batch.events.length > 0) {
            // 新解析的行只属于本帧。还原批头标识后，未读计数与回放去重共用原有逐流语义。
            if (batch.streamId != null) {
              if (typeof batch.streamId !== 'string') throw new Error(getT()('common.net.parsePacketFailed'))
              for (const event of batch.events) {
                if (event.streamId != null) throw new Error(getT()('common.net.parsePacketFailed'))
                event.streamId = batch.streamId
              }
            }
            const newEvents = gameLogService.ingestBatch(this.playerId, batch.events)
            notifyIncomingLogEvents(newEvents)
          }
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.ChatMessage: {
          const message = decodeJsonPayload<ChatMessageDto>(envelope)
          if (!message || typeof message.messageId !== 'string' || !message.messageId) throw new Error('传音消息载荷无效。')
          if (message.senderId === this.playerId) this.finishChatSend(envelope.requestId, true)
          chatService.appendMessage(message)
          notifyIncomingChatMessage(message, this.playerId)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.ChatLikeChanged: {
          const change = decodeJsonPayload<ChatLikeChangedDto>(envelope)
          if (!change?.messageId || !Number.isSafeInteger(change.likeVersion)) throw new Error('传音点赞载荷无效。')
          chatService.applyLike(change)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.ChatHistory: {
          const history = decodeJsonPayload<ChatHistoryDto>(envelope)
          if (!history || typeof history.channel !== 'string' || !Array.isArray(history.messages)) throw new Error('传音历史载荷无效。')
          chatService.applyHistory(history)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.SocialState: {
          const state = decodeJsonPayload<SocialStateDto>(envelope)
          // 带 requestId 的应答即社交指令成功回执：配对清除超时计时器；主动推送无 requestId。
          if (!state) throw new Error('社交状态载荷无效。')
          useSocialStore.getState().applyState(state)
          this.lastSocialSequence = envelope.sequence
          if (state.requestId === envelope.requestId) {
            this.finishRequest(state.requestId, true)
            this.awaitingReconnectRequests.delete(state.requestId)
          }
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.SocialPresenceDelta: {
          const delta = decodeJsonPayload<SocialPresenceDeltaDto>(envelope)
          if (!this.lastSocialSequence || delta?.baseSequence !== this.lastSocialSequence) {
            throw new Error('同道状态已过期。')
          }
          useSocialStore.getState().applyPresenceDelta(delta)
          this.lastSocialSequence = envelope.sequence
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.PartyLobby: {
          const lobby = decodeJsonPayload<PartyLobbyDto>(envelope)
          if (!lobby) throw new Error('组队大厅载荷无效。')
          useSocialStore.getState().applyLobby(lobby)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.PlayerCard: {
          const card = decodeJsonPayload<PlayerCardDto>(envelope)
          if (!card || card.requestId !== envelope.requestId) break
          useSocialStore.getState().applyPlayerCard(card)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.MailSummary: {
          const summary = decodeJsonPayload<MailSummaryDto>(envelope)
          if (!summary) throw new Error('邮件摘要载荷无效。')
          useMailStore.getState().applySummary(summary)
          // 若玩家正停留在邮件界面且收到新广播/私信推送，后台刷新列表以便新邮件即时可见
          if (useUiStore.getState().mailOpen) {
            void useMailStore.getState().refreshList({ silent: true })
          }
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.CheckinSummary: {
          const summary = decodeJsonPayload<CheckinSummaryDto>(envelope)
          if (!summary) throw new Error('每日签到摘要载荷无效。')
          useCheckinStore.getState().applySummary(summary)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.ForumSummary: {
          const summary = decodeJsonPayload<ForumSummaryDto>(envelope)
          if (!summary) throw new Error('论坛未读摘要载荷无效。')
          useForumStore.getState().applySummary(summary)
          appliedBusinessPayload = true
          break
        }
        case WireMessageType.Pong: {
          const pending = this.pendingPing
          if (pending?.requestId === envelope.requestId) {
            window.clearTimeout(pending.timer)
            this.pendingPing = undefined
            useGameStore.getState().setLatencyMs(Math.max(0, Math.round(performance.now() - pending.sentAt)))
          }
          const pong = decodeJsonPayload<PongResponse>(envelope)
          if (pong && typeof pong.onlineCount === 'number') {
            useGameStore.getState().setPresenceStats(
              pong.onlineCount,
              pong.offlineIdleCount ?? 0,
              pong.nodeDuelCombatTeamCount,
              pong.offlineCount,
              pong.nodeDuelCombatTeamsByBracket,
            )
          }
          return
        }
        case WireMessageType.AssetView:
        case WireMessageType.MarketBook:
        case WireMessageType.MarketOrder:
        case WireMessageType.ComputeAdvanceRequest:
        case WireMessageType.ComputeAdvanceResponse:
        case WireMessageType.ChatSend:
        case WireMessageType.ChatLikeSet:
        case WireMessageType.ChatHistoryRequest:
        case WireMessageType.SocialAction:
        case WireMessageType.PartyLobbyRequest:
        case WireMessageType.PlayerCardRequest:
          // 这些类型是客户端上行回显，服务端不会作为业务帧下发；合法 envelope 不代表业务成功。
          return
        default:
          throw new Error('收到未知协议消息。')
      }
      if (appliedBusinessPayload) this.resetParseFailureState()
    } catch (error) {
      if (!this.isCurrentSession(sourceSocket, sourceGeneration, sourcePlayerId)) return
      // 合法信封头但消息号超出本端已知枚举：推进序号避免后续帧误判序号断层引发重连死循环，
      // 同时主动拉取 /api/v1/version 触发旧前端自动更新刷新。
      if (error instanceof UnknownWireMessageTypeError) {
        if (error.sequence > this.lastServerSequence) {
          if (this.lastServerSequence > 0 && error.sequence > this.lastServerSequence + 1) {
            this.lastServerSequence = error.sequence
            this.requestSnapshotOrResync()
            return
          }
          this.lastServerSequence = error.sequence
        }
        console.warn(`[gameClient] 忽略服务端前向新增协议消息 type=${error.rawType} seq=${error.sequence}，主动检测前端版本更新。`)
        void checkVersionFromApi()
        return
      }
      if (authoritative) this.failSnapshot(error, sourceSocket)
      else this.handleParseFailure(error)
    }
  }

  private resetParseFailureState(): void {
    this.parseFailureCount = 0
    this.parseFailureWindowStart = 0
    this.parseFailureResynced = false
    this.lastParseErrorKey = ''
  }

  private handleParseFailure(error: unknown): void {
    if (this.disposed || !this.socket) return
    const now = Date.now()
    if (now - this.parseFailureWindowStart > PARSE_FAILURE_WINDOW_MS) {
      this.parseFailureWindowStart = now
      this.parseFailureCount = 0
      this.parseFailureResynced = false
    }
    this.parseFailureCount += 1

    const message = isExternalLocaleActive()
      ? getT()('common.net.parsePacketFailed')
      : (error instanceof Error && error.message ? error.message : getT()('common.net.parsePacketFailed'))
    if (message !== this.lastParseErrorKey || now - this.lastParseErrorAt > PARSE_FAILURE_NOTICE_THROTTLE_MS) {
      this.lastParseErrorKey = message
      this.lastParseErrorAt = now
      useGameStore.getState().setNotice(message)
    }

    if (this.parseFailureCount >= PARSE_FAILURE_FATAL_COUNT) {
      this.resetParseFailureState()
      useGameStore.getState().setNotice(getT()('common.net.parseUnstable'))
      // close 事件统一进入指数退避重连路径，重连成功后若仍有好帧到达即恢复。
      this.socket?.close(1000, '协议解析持续失败，重建连接')
      return
    }
    if (this.parseFailureCount >= PARSE_FAILURE_RESYNC_THRESHOLD && !this.parseFailureResynced) {
      this.parseFailureResynced = true
      this.requestSnapshotOrResync()
    }
  }
}

/** 只有通过连接与版本检查的权威快照才可更新头像缓存。 */
function applySnapshotAvatar(snapshot: { avatarId?: string; unlockedAvatars?: string[] }, isFullSnapshot = false): void {
  const avatars = useAvatarStore.getState()
  if (isFullSnapshot) {
    avatars.setUnlockedAvatars(snapshot.unlockedAvatars ?? [])
    avatars.setAvatarId(normalizePlayerAvatarId(snapshot.avatarId ?? 'default'))
  } else {
    if (snapshot.unlockedAvatars) avatars.setUnlockedAvatars(snapshot.unlockedAvatars)
    if (snapshot.avatarId !== undefined) avatars.setAvatarId(normalizePlayerAvatarId(snapshot.avatarId))
  }
}

/** 全局游戏网络客户端单例（UI 与账号 Store 统一经它收发指令与状态） */
export const WS_ERROR_I18N_KEYS: Readonly<Record<string, string>> = {
  GAME_DATA_MISMATCH: 'common.net.catalogVersionMismatch',
  SESSION_REPLACED: 'common.net.kickedByOther',
  DUPLICATE_SESSION: 'common.net.duplicateSession',
  DEVICE_QUOTA_EXCEEDED: 'common.net.deviceQuotaExceeded',
  DEVICE_ACCOUNT_SWITCHED: 'common.net.deviceQuotaExceeded',
  DEVICE_CHECK_FAILED: 'common.net.deviceCheckFailed',
  RISK_SIGNAL_REQUIRED: 'common.net.deviceCheckFailed',
  HEADLESS_BROWSER_BLOCKED: 'common.net.wsError.riskCheckFailed',
  DEVICE_ALREADY_REGISTERED: 'common.net.wsError.riskCheckFailed',
  PERSON_ACCOUNT_LIMIT: 'common.net.wsError.riskCheckFailed',
  RISK_SCORE_TOO_HIGH: 'common.net.wsError.riskCheckFailed',
  ACCOUNT_RISK_REJECTED: 'common.net.wsError.riskCheckFailed',
  INVALID_RISK_SIGNALS: 'common.net.wsError.riskCheckFailed',
  DEDICATED_CLIENT_REQUIRED: 'common.net.dedicatedClientRequired',
  SESSION_EXPIRED: 'common.net.sessionExpired',
  SESSION_CLOSED: 'common.net.sessionExpired',
  UNAUTHENTICATED: 'common.net.sessionExpired',
  UNAUTHORIZED: 'common.net.sessionExpired',
  HANDSHAKE_REQUIRED: 'common.net.queueOffline',
  HELLO_ALREADY_COMPLETED: 'common.net.invalidCommand',
  AWAKENING_SETTLEMENT_UNKNOWN: 'common.net.wsError.awakeningSettlementUnknown',
  MESSAGE_FAILED: 'common.net.wsError.messageFailed',
  OFFER_SETTLING: 'market.npcOffer.cancelBlockedTitle',
  INVALID_COMMAND: 'common.net.invalidCommand',
  INVALID_PACKET: 'common.net.invalidCommand',
  INVALID_SEQUENCE: 'common.net.invalidCommand',
  INVALID_HELLO: 'common.net.invalidCommand',
  INVALID_ACTION: 'common.net.invalidCommand',
  REQUEST_ID_MISMATCH: 'common.net.invalidCommand',
  INVALID_CHAT: 'common.net.invalidCommand',
  INVALID_CHAT_HISTORY: 'common.net.invalidCommand',
  INVALID_SOCIAL: 'common.net.invalidCommand',
  INVALID_PARTY_LOBBY: 'common.net.invalidCommand',
  INVALID_PLAYER_CARD: 'common.net.invalidCommand',
  INVALID_INSPECT: 'common.net.invalidCommand',
  UNSUPPORTED_MESSAGE: 'common.net.invalidCommand',
  CHAT_RATE_LIMITED: 'common.net.wsError.chatRateLimited',
  CHAT_INVALID_BODY: 'common.net.wsError.chatInvalidBody',
  CHAT_QUOTE_UNAVAILABLE: 'common.net.wsError.chatQuoteUnavailable',
  CHAT_CHANNEL_UNAVAILABLE: 'common.net.wsError.chatChannelUnavailable',
  CHAT_LIKE_UNAVAILABLE: 'common.net.wsError.chatLikeUnavailable',
  SOCIAL_INVALID_ACTION: 'common.net.invalidCommand',
  SOCIAL_TARGET_NOT_FOUND: 'common.net.wsError.socialTargetNotFound',
  SOCIAL_SELF_TARGET: 'common.net.wsError.socialSelfTarget',
  SOCIAL_ALREADY_FRIENDS: 'common.net.wsError.socialAlreadyFriends',
  SOCIAL_NOT_FRIENDS: 'common.net.wsError.socialNotFriends',
  SOCIAL_REQUEST_EXISTS: 'common.net.wsError.socialRequestExists',
  SOCIAL_REQUEST_NOT_FOUND: 'common.net.wsError.socialRequestNotFound',
  SOCIAL_TARGET_IN_PARTY: 'common.net.wsError.socialTargetInParty',
  SOCIAL_ALREADY_IN_PARTY: 'common.net.wsError.socialAlreadyInParty',
  SOCIAL_NOT_IN_PARTY: 'common.net.wsError.socialNotInParty',
  SOCIAL_PARTY_FULL: 'common.net.wsError.socialPartyFull',
  SOCIAL_NOT_LEADER: 'common.net.wsError.socialNotLeader',
  SOCIAL_INVITATION_NOT_FOUND: 'common.net.wsError.socialInvitationNotFound',
  SOCIAL_PARTY_NOT_FOUND: 'common.net.wsError.socialPartyNotFound',
  SOCIAL_VALUATION_TOO_LOW: 'common.net.wsError.socialValuationTooLow',
  SOCIAL_INVALID_PARTY_PROFILE: 'common.net.wsError.socialInvalidPartyProfile',
  SOCIAL_SEEKING_NOT_FOUND: 'common.net.wsError.socialSeekingNotFound',
  SOCIAL_RATE_LIMITED: 'common.net.wsError.socialRateLimited',
  SOCIAL_CHANNEL_UNAVAILABLE: 'common.net.wsError.socialChannelUnavailable',
  SOCIAL_DOUDIZHU_UNAVAILABLE: 'common.net.wsError.socialDoudizhuUnavailable',
  SOCIAL_DOUDIZHU_INVALID: 'common.net.wsError.socialDoudizhuInvalid',
  SOCIAL_FAILED: 'common.net.wsError.socialFailed',
}

export const COMMAND_ERROR_I18N_KEYS: Readonly<Record<string, string>> = {
  IN_COMBAT: 'common.net.cmdError.inCombat',
  DUEL_IN_PROGRESS: 'common.net.cmdError.duelInProgress',
  TELEPORT_ANCHOR_EMPTY: 'common.net.cmdError.teleportAnchorEmpty',
  COOLDOWN_ACTIVE: 'common.net.cmdError.cooldownActive',
  ALREADY_AT_TARGET: 'common.net.cmdError.alreadyAtTarget',
  WRONG_LOCATION: 'common.net.cmdError.wrongLocation',
  SLOT_LOCKED: 'common.net.cmdError.slotLocked',
  INSUFFICIENT_RESOURCE: 'common.net.cmdError.insufficientResource',
  INSUFFICIENT_ITEM: 'common.net.cmdError.insufficientItem',
  INSUFFICIENT_MERIT: 'common.net.cmdError.insufficientMerit',
  INSUFFICIENT_TILI: 'common.net.cmdError.insufficientTili',
  INSUFFICIENT_FOUNDATION: 'common.net.cmdError.insufficientFoundation',
  INSUFFICIENT_BALANCE: 'common.net.cmdError.insufficientResource',
  INSUFFICIENTBALANCE: 'common.net.cmdError.insufficientResource',
  INSUFFICIENT_MATERIALS: 'common.net.cmdError.insufficientMaterials',
  CONSCIOUSNESS_TOO_LOW: 'common.net.cmdError.consciousnessTooLow',
  NODE_ACTION_UNAVAILABLE: 'common.net.cmdError.nodeActionUnavailable',
  IN_PARTY: 'common.net.cmdError.inParty',
  IN_PARTY_EXPEDITION: 'common.net.cmdError.inPartyExpedition',
  IN_TRIBULATION: 'common.net.cmdError.inTribulation',
  TRIBULATION_DEDICATED_ENTRY_ONLY: 'common.net.cmdError.tribulationDedicatedEntryOnly',
  NODE_NOT_FOUND: 'common.net.cmdError.nodeNotFound',
  ACTION_NOT_FOUND: 'common.net.cmdError.actionNotFound',
  ACTION_LOCKED: 'common.net.cmdError.actionLocked',
  RECIPE_LOCKED: 'common.net.cmdError.recipeLocked',
  REALM_TOO_LOW: 'common.net.cmdError.realmTooLow',
  EXPERIENCE_NOT_FULL: 'common.net.cmdError.experienceNotFull',
  HEAVEN_GATE_NOT_ROLLED: 'common.net.cmdError.heavenGateNotRolled',
  HEAVEN_GATE_ALREADY_ROLLED: 'common.net.cmdError.heavenGateAlreadyRolled',
  HEAVEN_GATE_NOT_ENTERED: 'common.net.cmdError.heavenGateNotEntered',
  HEAVEN_GATE_ALREADY_ENTERED: 'common.net.cmdError.heavenGateAlreadyEntered',
  NO_PENDING_REROLL: 'common.net.cmdError.noPendingReroll',
  INVALID_ALLOCATION: 'common.net.cmdError.invalidAllocation',
  AWAKENING_CATALOG_CHANGED: 'common.net.cmdError.awakeningCatalogChanged',
  AWAKENING_NOT_APPLIED: 'common.net.cmdError.awakeningNotApplied',
  SHOP_OFFER_NOT_FOUND: 'common.net.cmdError.shopOfferNotFound',
  SHOP_LIMIT_REACHED: 'common.net.cmdError.shopLimitReached',
  ITEM_EQUIPPED: 'common.net.cmdError.itemEquipped',
  ITEM_ENHANCE_LOCKED: 'common.net.cmdError.itemEnhanceLocked',
  NAME_TAKEN: 'common.net.cmdError.nameTaken',
  TRANSACTION_REJECTED: 'common.net.cmdError.transactionRejected',
  INVALID_QUANTITY: 'common.net.cmdError.invalidQuantity',
  INVALID_REQUEST_ID: 'common.net.invalidCommand',
  QUEUE_EMPTY: 'common.net.cmdError.queueEmpty',
  INVALID_CONSUMABLE: 'common.net.cmdError.invalidConsumable',
  INVALID_MANUAL: 'common.net.cmdError.invalidManual',
  INVALID_ABILITY: 'common.net.cmdError.invalidAbility',
  ABILITY_NOT_LEARNED: 'common.net.cmdError.abilityNotLearned',
  ZONGMEN_UNAVAILABLE: 'common.net.cmdError.zongmenUnavailable',
  BUILDING_NOT_FOUND: 'common.net.cmdError.buildingNotFound',
  BUILDING_LOCKED: 'common.net.cmdError.buildingLocked',
  BUILDING_UNAVAILABLE: 'common.net.cmdError.buildingUnavailable',
  BUILD_FAILED: 'common.net.cmdError.buildFailed',
  UPGRADE_FAILED: 'common.net.cmdError.upgradeFailed',
  CONTRIBUTE_FAILED: 'common.net.cmdError.contributeFailed',
  INVALID_MATERIALS: 'common.net.cmdError.invalidMaterials',
  BUILDING_EXISTS: 'common.net.cmdError.buildingExists',
  BUILDING_INCOMPLETE: 'common.net.cmdError.buildingIncomplete',
  BUILDING_BUSY: 'common.net.cmdError.buildingBusy',
  BUILDING_IDLE: 'common.net.cmdError.buildingIdle',
  NOTHING_TO_CONTRIBUTE: 'common.net.cmdError.nothingToContribute',
  MARKET_UNAVAILABLE: 'common.net.cmdError.marketUnavailable',
  MARKET_CLAIM_UNAVAILABLE: 'common.net.cmdError.marketClaimUnavailable',
  OWNER_ORDER_EXISTS: 'common.net.cmdError.ownerOrderExists',
  OWNERORDEREXISTS: 'common.net.cmdError.ownerOrderExists',
  INVALID_ORDER: 'common.net.cmdError.invalidOrder',
  INVALID_VARIANT: 'common.net.cmdError.invalidOrder',
  PRICE_BELOW_VENDOR_FLOOR: 'common.net.cmdError.priceBelowVendorFloor',
  ITEM_NOT_TRADABLE: 'common.net.cmdError.itemNotTradable',
  ORDER_NOT_FOUND: 'common.net.cmdError.orderNotFound',
  ITEM_NOT_DISCARDABLE: 'common.net.cmdError.itemNotDiscardable',
  ITEM_NOT_FOUND: 'common.net.cmdError.itemNotFound',
  ITEM_NOT_SELLABLE: 'common.net.cmdError.itemNotSellable',
  AVATAR_LOCKED: 'common.net.cmdError.avatarLocked',
  FREE_AVATAR_UNAVAILABLE: 'common.net.cmdError.freeAvatarUnavailable',
  INVALID_AVATAR: 'common.net.cmdError.invalidAvatar',
  DUPLICATE: 'common.net.cmdError.duplicate',
  EXPIRED: 'common.net.cmdError.expired',
  INVALID_ACTION_TYPE: 'common.net.invalidCommand',
  INVALID_TARGET: 'common.net.invalidCommand',
  INVALID_PAYLOAD: 'common.net.invalidCommand',
  INVALID_ARGUMENT: 'common.net.invalidCommand',
  INVALIDARGUMENT: 'common.net.invalidCommand',
  INVALID_TRANSITION: 'common.net.cmdError.invalidTransition',
  INVALIDTRANSITION: 'common.net.cmdError.invalidTransition',
  NOT_FOUND: 'common.net.cmdError.notFound',
  NOTFOUND: 'common.net.cmdError.notFound',
  CONFLICT: 'common.net.cmdError.conflict',
  INVARIANT_VIOLATION: 'common.net.cmdError.conflict',
  INVARIANTVIOLATION: 'common.net.cmdError.conflict',
  UNSUPPORTED_ITEM: 'common.net.invalidCommand',
  UNKNOWN_COMMAND: 'common.net.invalidCommand',
  REQUEST_ID_CONFLICT: 'common.net.invalidCommand',
  STATE_VERSION_CONFLICT: 'common.net.cmdError.stateVersionConflict',
  PLAYER_OWNERSHIP_LOST: 'common.net.serverUnavailable',
  LOADOUT_PRESET_TOO_LARGE: 'common.net.cmdSuccess.loadoutPresetTooLarge',
}

export const COMMAND_SUCCESS_I18N_KEYS: Readonly<Record<string, string>> = {
  'ability.learn': 'common.net.cmdSuccess.abilityLearn',
  'progression.breakthrough': 'common.net.cmdSuccess.breakthrough',
  'progression.heaven_gate': 'common.net.cmdSuccess.heavenGate',
  'progression.genji': 'common.net.cmdSuccess.genji',
  'progression.jindan.select': 'common.net.cmdSuccess.jindanSelect',
  'progression.jindan.tribulation': 'common.net.cmdSuccess.jindanTribulation',
  'world.travel': 'common.net.cmdSuccess.worldTravel',
  'building.build': 'common.net.cmdSuccess.buildingBuild',
  'building.upgrade': 'common.net.cmdSuccess.buildingUpgrade',
  'building.contribute': 'common.net.cmdSuccess.buildingContribute',
  'market.claim': 'common.net.cmdSuccess.marketClaim',
  'item.discard': 'common.net.cmdSuccess.itemDiscard',
  'item.sell': 'common.net.cmdSuccess.itemSell',
  'player.rename': 'common.net.cmdSuccess.playerRename',
  'player.set_avatar': 'common.net.cmdSuccess.playerSetAvatar',
  'player.set_privacy': 'common.net.cmdSuccess.playerSetPrivacy',
  'player.unlock_avatar': 'common.net.cmdSuccess.playerUnlockAvatar',
  'trait.set': 'common.net.cmdSuccess.traitSet',
  'trait.awaken': 'common.net.cmdSuccess.traitAwakened',
  'trait.awaken.choose': 'common.net.cmdSuccess.traitAwakened',
  'loadout.preset.apply': 'common.net.cmdSuccess.loadoutPresetApply',
  'loadout.preset.delete': 'common.net.cmdSuccess.loadoutPresetDelete',
  'loadout.preset.save': 'common.net.cmdSuccess.loadoutPresetSave',
  'equipment.stat_order': 'common.net.cmdSuccess.equipmentStatOrder',
  'shop.buy': 'common.net.cmdSuccess.shopBuy',
}

const LOADOUT_PRESET_SKIP_SENTINEL_KEYS: Readonly<Record<string, string>> = {
  '武器组合': 'common.net.cmdSuccess.loadoutPresetSkipReasonWeaponCombo',
  '未觉醒或重复的特质': 'common.net.cmdSuccess.loadoutPresetSkipReasonInvalidTraits',
  '特质容量': 'common.net.cmdSuccess.loadoutPresetSkipReasonTraitCapacity',
}

export function localizeLoadoutPresetSkippedEntry(t: TFunction, entry: string): string {
  const sentinelKey = LOADOUT_PRESET_SKIP_SENTINEL_KEYS[entry]
  if (sentinelKey) return t(sentinelKey)
  if (entry.startsWith('equipment.') || entry.startsWith('item.')) {
    return resolveAssetName(t, entry)
  }
  if (entry.startsWith('ability.')) {
    return resolveLocalizedEntityName(t, 'ability', entry)
  }
  if (entry.startsWith('trait.')) {
    return resolveLocalizedEntityName(t, 'trait', entry)
  }
  if (entry.startsWith('jindan.')) {
    const slug = entry.slice('jindan.'.length)
    const key = `insight.jindan.pathName.${slug}`
    const translated = t(key)
    if (translated && translated !== key) return translated
  }
  return entry
}

/**
 * 解析 WebSocket CommandResult 的顶栏提示文案：
 * - 对含结构化 `data`（命石刻印/传送、碎灵丹、筑基丹、太初月令、特质觉醒、储物袋开启）及无载荷成功命令统一映射双语词条；
 * - 外语激活时将命令失败码映射至本地化词条（未知错误码安全回退 `common.net.invalidCommand`），阻断中文与全大写错误码泄露。
 */
export function resolveCommandResultNotice(
  result: Pick<CommandResultDto, 'succeeded' | 'code' | 'message' | 'data'>,
  command?: string,
): string | null {
  const t = getT()
  if (result.code === 'OFFER_SETTLING') {
    return t('market.npcOffer.cancelBlockedTitle')
  }
  if (result.succeeded && result.data && typeof result.data === 'object') {
    const payload = result.data as Record<string, unknown>
    const mingshi = payload.mingshi
    if (mingshi && typeof mingshi === 'object') {
      const row = mingshi as Record<string, unknown>
      const mode = row.mode
      const nodeId = typeof row.nodeId === 'string' ? row.nodeId : ''
      const nodeName = typeof row.nodeName === 'string' ? row.nodeName : undefined
      if (nodeId && (mode === 'inscribe' || mode === 'teleport')) {
        const location = resolveLocalizedEntityName(t, 'location', nodeId, nodeName)
        return mode === 'inscribe'
          ? t('app.mingshiModal.noticeInscribed', { location })
          : t('app.mingshiModal.noticeTeleported', { location })
      }
    }
    if (Array.isArray(payload.loadoutPresetSkipped) && payload.loadoutPresetSkipped.length > 0) {
      const items = payload.loadoutPresetSkipped
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map(entry => localizeLoadoutPresetSkippedEntry(t, entry))
      if (items.length > 0) {
        return t('common.net.cmdSuccess.loadoutPresetApplyPartial', { items: items.join(localeListSep()) })
      }
    }
    if (isExternalLocaleActive()) {
      if (payload.suilingPill && typeof payload.suilingPill === 'object') {
        return t('common.net.cmdSuccess.suilingPillUsed')
      }
      if (payload.zhujiPill && typeof payload.zhujiPill === 'object') {
        const row = payload.zhujiPill as Record<string, unknown>
        const qty = typeof row.quantity === 'number' && Number.isFinite(row.quantity)
          ? Math.max(1, Math.trunc(row.quantity))
          : 1
        const gain = typeof row.foundationGain === 'number' && Number.isFinite(row.foundationGain)
          ? row.foundationGain
          : 0
        return qty === 1
          ? t('common.net.cmdSuccess.zhujiPillSingle', { foundation: formatNumber(gain) })
          : t('common.net.cmdSuccess.zhujiPillBatch', { count: formatNumber(qty), foundation: formatNumber(gain) })
      }
      if (payload.ganwu && typeof payload.ganwu === 'object') {
        const row = payload.ganwu as Record<string, unknown>
        const gain = typeof row.foundationGain === 'number' && Number.isFinite(row.foundationGain)
          ? row.foundationGain
          : 0
        return t('common.net.cmdSuccess.ganwuUsed', { foundation: formatNumber(gain) })
      }
      if (payload.monthlyCard && typeof payload.monthlyCard === 'object') {
        const row = payload.monthlyCard as Record<string, unknown>
        const days = typeof row.addDays === 'number' && Number.isFinite(row.addDays)
          ? Math.max(1, Math.trunc(row.addDays))
          : 30
        return row.grantedFreeAvatar === true
          ? t('common.net.cmdSuccess.monthlyCardActivated', { days: formatNumber(days) })
          : t('common.net.cmdSuccess.monthlyCardRenewed', { days: formatNumber(days) })
      }
      if (Array.isArray(payload.awakenedTraits)) {
        return t('common.net.cmdSuccess.traitAwakened')
      }
      if (payload.storageBagResult && typeof payload.storageBagResult === 'object') {
        const row = payload.storageBagResult as Record<string, unknown>
        const stones = typeof row.spiritStones === 'number' && Number.isFinite(row.spiritStones) ? row.spiritStones : 0
        const gongde = typeof row.gongde === 'number' && Number.isFinite(row.gongde) ? row.gongde : 0
        const awakening = typeof row.awakeningStones === 'number' && Number.isFinite(row.awakeningStones) ? row.awakeningStones : 0
        let extras = ''
        if (gongde > 0) extras += t('common.net.cmdSuccess.storageBagExtraGongde', { count: formatNumber(gongde) })
        if (awakening > 0) extras += t('common.net.cmdSuccess.storageBagExtraAwakening', { count: formatNumber(awakening) })
        return t('common.net.cmdSuccess.storageBagOpened', { stones: formatNumber(stones), extras })
      }
    }
  }
  if (result.succeeded && isExternalLocaleActive()) {
    if (command && COMMAND_SUCCESS_I18N_KEYS[command]) {
      return t(COMMAND_SUCCESS_I18N_KEYS[command])
    }
    if (command?.startsWith('zongmen.')) {
      return t('common.net.cmdSuccess.zongmenAction')
    }
    if (result.message && /[\u4e00-\u9fff]/.test(result.message)) {
      return null
    }
  }
  if (!result.succeeded && result.data && typeof result.data === 'object') {
    const payload = result.data as Record<string, unknown>
    if (Array.isArray(payload.loadoutPresetRejected) && payload.loadoutPresetRejected.length > 0) {
      const items = payload.loadoutPresetRejected
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .map(entry => localizeLoadoutPresetSkippedEntry(t, entry))
      if (items.length > 0) {
        return t('common.net.cmdSuccess.loadoutPresetRejected', { items: items.join(localeListSep()) })
      }
    }
  }
  if (!result.succeeded && (isExternalLocaleActive() || !result.message)) {
    const mappedKey = COMMAND_ERROR_I18N_KEYS[result.code] ?? WS_ERROR_I18N_KEYS[result.code]
    if (mappedKey) return t(mappedKey)
    if (isExternalLocaleActive()) return t('common.net.invalidCommand')
  }
  return result.message || null
}

export function resolveWsErrorNotice(error: ErrorDto): string {
  if (!isExternalLocaleActive() && error.message) {
    if (error.code === 'OFFER_SETTLING') return getT()('market.npcOffer.cancelBlockedTitle')
    return error.message
  }
  const mappedKey = WS_ERROR_I18N_KEYS[error.code] ?? COMMAND_ERROR_I18N_KEYS[error.code]
  if (mappedKey) return getT()(mappedKey)
  if (isExternalLocaleActive()) return getT()('common.net.invalidCommand')
  return error.message || error.code
}

export const gameClient = new GameClient()

// 标签页被互斥守卫阻断时拆除网络层：断开 socket、停止心跳并禁止自动重连。
registerBlockedTeardown(() => gameClient.dispose())

/** 识别 CommandResult.snapshot 是否为全量快照（snapshotForm=snapshot 时应用） */
function isPlayerSnapshotDto(value: unknown): value is PlayerSnapshotDto {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.playerId === 'string'
    && typeof row.displayName === 'string'
    && Array.isArray(row.sections)
    && Array.isArray(row.assets)
}

/** 识别 CommandResult.snapshot 是否为增量快照（snapshotForm=delta 时应用） */
function isPlayerSnapshotDeltaDto(value: unknown): value is PlayerSnapshotDeltaDto {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.playerId === 'string' && Array.isArray(row.changedSections)
}
