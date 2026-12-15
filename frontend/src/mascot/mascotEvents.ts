import type {
  CombatEquipmentDefinition,
  InventoryItem,
  ItemDefinition,
  MarketOrder,
  QueueEntryStatus,
} from '../game/types'
import type { ChatChannel } from '../network/protocol'
import type {
  MascotBroadcastAction,
  MascotBubbleTone,
  MascotExpressionId,
  MascotMotionId,
} from './types'

/** 看板娘高价值播报事件种类（严格聚焦对玩家有实际价值的提醒，拒绝无意义闲聊） */
export type MascotGameEventKind =
  | 'market_trade_filled'
  | 'market_npc_offer'
  | 'chat_mention'
  | 'chat_reply'
  | 'chat_friend_dm'
  | 'new_mail'
  | 'rare_loot'
  | 'party_invitation'
  | 'friend_request'
  | 'forum_reply'
  | 'realm_breakthrough'
  | 'jindan_ascend'
  | 'breakthrough_ready'
  | 'queue_blocked'
  | 'combat_loss'
  | 'low_hp'
  | 'checkin_ready'

/** 单条看板娘高价值播报指令（文本与玉签均采用 i18n 键，渲染层统一翻译） */
export interface MascotEventReaction {
  readonly kind: MascotGameEventKind
  readonly badgeKey: string
  readonly motion?: MascotMotionId
  readonly expression: MascotExpressionId
  readonly expressionDurationSec: number
  readonly tone: MascotBubbleTone
  readonly messageKey: string
  readonly messageParams?: Readonly<Record<string, string | number>>
  /** 传音频道名称的 i18n 键（渲染时先翻译为 `{ channel }` 填入 messageParams） */
  readonly channelLabelKey?: string
  readonly bubbleDurationMs: number
  readonly speakDurationSec: number
  readonly action?: MascotBroadcastAction
}

/** 用于差分对比的轻量玩家运行态快照（纯数据，便于单测直接驱动） */
export interface MascotGameStateSample {
  readonly playerId: string
  readonly realmLevel: number
  readonly isPendingBreakthrough: boolean
  readonly jindanMaxGrade: number
  readonly combatLosses: number
  readonly duelLosses: number
  readonly hpRatio: number | null
  readonly inCombat: boolean
  readonly headQueueEntryId: string | null
  readonly headQueueStatus: QueueEntryStatus | null
  readonly headQueueName: string
  readonly mailPendingCount: number
  readonly mailForceRedDot: boolean
  readonly npcOfferBadgeCount: number
  readonly partyInvitationId: string | null
  readonly partyInviterName: string
  readonly incomingFriendRequestIds: readonly string[]
  readonly incomingFriendRequestNames: Readonly<Record<string, string>>
  readonly forumUnreadCount: number
  readonly inventory: readonly InventoryItem[]
  readonly itemsCatalog: readonly ItemDefinition[]
  readonly equipmentCatalog: readonly CombatEquipmentDefinition[]
}

/** 轻量坊市活跃挂单快照（用于无误报差分检测成交与散修议价） */
interface TrackedMarketOrderSnapshot {
  readonly orderId: string
  readonly itemId: string
  readonly enhancementLevel: number
  readonly side: 'buy' | 'sell'
  readonly price: number
  readonly remainingQuantity: number
  readonly filledQuantity: number
  readonly expiresAtMs: number
  readonly npcOfferStatus: string | null
}

/** 内部基线追踪状态 */
export interface MascotEventTrackerState {
  playerId: string
  initialized: boolean
  realmLevel: number
  isPendingBreakthrough: boolean
  jindanMaxGrade: number
  combatLosses: number
  duelLosses: number
  lowHpAlerted: boolean
  headQueueEntryId: string | null
  headQueueStatus: QueueEntryStatus | null
  mailPendingCount: number
  mailForceRedDot: boolean
  npcOfferBadgeCount: number
  partyInvitationId: string | null
  incomingFriendRequestIds: Set<string>
  forumUnreadCount: number
  inventoryAmounts: Map<string, number>
  lastEmitByKind: Map<string, number>
  marketPlayerId: string
  marketInitialized: boolean
  marketOrders: Map<string, TrackedMarketOrderSnapshot>
}

/** 各类事件独立防抖冷却（不同类事件互不阻塞，可同时进入多气泡队列展示） */
const COOLDOWN_BY_KIND_MS: Readonly<Record<MascotGameEventKind, number>> = {
  market_trade_filled: 0,
  market_npc_offer: 4_000,
  chat_mention: 2_000,
  chat_reply: 2_000,
  chat_friend_dm: 6_000,
  new_mail: 4_000,
  rare_loot: 1_500,
  party_invitation: 3_000,
  friend_request: 4_000,
  forum_reply: 8_000,
  realm_breakthrough: 2_000,
  jindan_ascend: 2_000,
  breakthrough_ready: 15_000,
  queue_blocked: 15_000,
  combat_loss: 18_000,
  low_hp: 20_000,
  checkin_ready: 60_000,
}

const MARKET_EXPIRY_GRACE_MS = 5_000

/** 构造空事件追踪器状态。 */
export function createMascotEventTrackerState(): MascotEventTrackerState {
  return {
    playerId: '',
    initialized: false,
    realmLevel: 0,
    isPendingBreakthrough: false,
    jindanMaxGrade: 0,
    combatLosses: 0,
    duelLosses: 0,
    lowHpAlerted: false,
    headQueueEntryId: null,
    headQueueStatus: null,
    mailPendingCount: 0,
    mailForceRedDot: false,
    npcOfferBadgeCount: 0,
    partyInvitationId: null,
    incomingFriendRequestIds: new Set<string>(),
    forumUnreadCount: 0,
    inventoryAmounts: new Map<string, number>(),
    lastEmitByKind: new Map<string, number>(),
    marketPlayerId: '',
    marketInitialized: false,
    marketOrders: new Map<string, TrackedMarketOrderSnapshot>(),
  }
}

function allowKind(tracker: MascotEventTrackerState, kind: MascotGameEventKind, nowMs: number, subKey?: string): boolean {
  const cooldown = COOLDOWN_BY_KIND_MS[kind]
  if (cooldown <= 0) return true
  const bucketKey = subKey ? `${kind}:${subKey}` : kind
  const lastAt = tracker.lastEmitByKind.get(bucketKey) ?? Number.NEGATIVE_INFINITY
  if (nowMs - lastAt < cooldown) return false
  tracker.lastEmitByKind.set(bucketKey, nowMs)
  return true
}

function inventoryRowKey(item: Pick<InventoryItem, 'itemId' | 'variant'>): string {
  return item.variant ? `${item.itemId}|${item.variant}` : item.itemId
}

function parseVariantLevel(variant?: string | null): number {
  if (!variant) return 0
  const m = variant.match(/^\+(\d+)$/)
  return m ? Number(m[1]) : 0
}

/**
 * 判定物品是否属于值得青灯少女主动播报的稀世珍宝：
 * - 地品 Q4+ 装备或强化 +10 以上装备；
 * - 完整功法秘籍、觉醒石、月令、储物袋/宝箱类奇遇珍品；
 * - 5 阶及以上非普通堆叠素材道具。
 */
export function isNotableLootItem(
  row: InventoryItem,
  itemsCatalog: readonly ItemDefinition[],
  equipmentCatalog: readonly CombatEquipmentDefinition[],
): boolean {
  const id = row.itemId
  if (!id || id.startsWith('currency.')) return false
  if (parseVariantLevel(row.variant) >= 10) return true
  if (
    id.startsWith('item.tome.')
    || id.includes('awaken-stone')
    || id.includes('monthly-card')
    || id.includes('storage-bag')
  ) {
    return true
  }

  const equipDef = equipmentCatalog.find(e => e.equipmentId === id)
  if (equipDef) {
    const quality = equipDef.quality ?? equipDef.tier
    return quality >= 4
  }

  const itemDef = itemsCatalog.find(i => i.itemId === id)
  if (itemDef) {
    if (itemDef.category === 'chest') return true
    if (itemDef.tier >= 5 && itemDef.kind !== 'material') return true
    if (itemDef.category === 'manual' && id.startsWith('item.tome.')) return true
  }

  if (row.subCategory === 'chest') return true
  return (row.tier ?? 0) >= 5 && row.subCategory !== 'material'
}

function buildInventoryMap(inventory: readonly InventoryItem[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const row of inventory) {
    map.set(inventoryRowKey(row), row.amount)
  }
  return map
}

function syncTrackerSnapshot(tracker: MascotEventTrackerState, sample: MascotGameStateSample): void {
  tracker.playerId = sample.playerId
  tracker.initialized = true
  tracker.realmLevel = sample.realmLevel
  tracker.isPendingBreakthrough = sample.isPendingBreakthrough
  tracker.jindanMaxGrade = sample.jindanMaxGrade
  tracker.combatLosses = sample.combatLosses
  tracker.duelLosses = sample.duelLosses
  tracker.headQueueEntryId = sample.headQueueEntryId
  tracker.headQueueStatus = sample.headQueueStatus
  tracker.mailPendingCount = sample.mailPendingCount
  tracker.mailForceRedDot = sample.mailForceRedDot
  tracker.npcOfferBadgeCount = sample.npcOfferBadgeCount
  tracker.partyInvitationId = sample.partyInvitationId
  tracker.incomingFriendRequestIds = new Set(sample.incomingFriendRequestIds)
  tracker.forumUnreadCount = sample.forumUnreadCount
  tracker.inventoryAmounts = buildInventoryMap(sample.inventory)
  if (!sample.inCombat || (sample.hpRatio !== null && sample.hpRatio > 0.42)) {
    tracker.lowHpAlerted = false
  }
}

/**
 * 对比前后游戏运行态快照，提取本次全部有价值的并发播报事件列表：
 * - 首次加载或切换角色时仅锚定基线，绝不把存量数据误报为新事件；
 * - 不同类别事件互不屏蔽，支持同一刻同时推入多气泡堆栈（如破境+掉落+传书）；
 * - 仅针对同类高频事件执行独立防抖。
 */
export function evaluateMascotGameEvents(
  tracker: MascotEventTrackerState,
  sample: MascotGameStateSample,
  nowMs = Date.now(),
): MascotEventReaction[] {
  if (!sample.playerId) return []

  if (!tracker.initialized || tracker.playerId !== sample.playerId) {
    tracker.lastEmitByKind.clear()
    syncTrackerSnapshot(tracker, sample)
    return []
  }

  const emitted: MascotEventReaction[] = []

  // 1. 境界突破与金丹证道升品
  if (sample.jindanMaxGrade > tracker.jindanMaxGrade && allowKind(tracker, 'jindan_ascend', nowMs)) {
    emitted.push({
      kind: 'jindan_ascend',
      badgeKey: 'app.mascot.badges.realm',
      motion: 'joyful_arms',
      expression: 'happy',
      expressionDurationSec: 5.2,
      tone: 'gold',
      messageKey: 'app.mascot.events.jindanAscend',
      bubbleDurationMs: 6400,
      speakDurationSec: 2.4,
      action: { type: 'open-insight' },
    })
  } else if (
    sample.realmLevel > tracker.realmLevel
    && tracker.realmLevel > 0
    && allowKind(tracker, 'realm_breakthrough', nowMs)
  ) {
    emitted.push({
      kind: 'realm_breakthrough',
      badgeKey: 'app.mascot.badges.realm',
      motion: 'joyful_arms',
      expression: 'happy',
      expressionDurationSec: 5.0,
      tone: 'gold',
      messageKey: 'app.mascot.events.realmBreakthrough',
      bubbleDurationMs: 6200,
      speakDurationSec: 2.3,
      action: { type: 'open-insight' },
    })
  } else if (
    sample.isPendingBreakthrough
    && !tracker.isPendingBreakthrough
    && allowKind(tracker, 'breakthrough_ready', nowMs)
  ) {
    emitted.push({
      kind: 'breakthrough_ready',
      badgeKey: 'app.mascot.badges.realm',
      motion: 'lantern_lift',
      expression: 'wink',
      expressionDurationSec: 4.5,
      tone: 'gold',
      messageKey: 'app.mascot.events.breakthroughReady',
      bubbleDurationMs: 6000,
      speakDurationSec: 2.1,
      action: { type: 'open-insight' },
    })
  }

  // 2. 稀世珍宝掉落/获取（同拍至多展开 2 条，避免开大箱刷屏）
  const notableGains: { name: string; delta: number }[] = []
  for (const row of sample.inventory) {
    const prevAmt = tracker.inventoryAmounts.get(inventoryRowKey(row)) ?? 0
    const delta = row.amount - prevAmt
    if (delta > 0 && isNotableLootItem(row, sample.itemsCatalog, sample.equipmentCatalog)) {
      const displayName = row.variant ? `${row.name} ${row.variant}` : row.name
      notableGains.push({ name: displayName, delta })
    }
  }
  if (notableGains.length > 0 && allowKind(tracker, 'rare_loot', nowMs)) {
    const first = notableGains[0]
    emitted.push({
      kind: 'rare_loot',
      badgeKey: 'app.mascot.badges.loot',
      motion: 'wave_hello',
      expression: 'wink',
      expressionDurationSec: 4.4,
      tone: 'gold',
      messageKey: notableGains.length > 1 ? 'app.mascot.events.rareLootMulti' : 'app.mascot.events.rareLoot',
      messageParams: notableGains.length > 1
        ? { name: first.name, count: notableGains.length }
        : { name: first.name },
      bubbleDurationMs: 6200,
      speakDurationSec: 2.2,
      action: { type: 'open-inventory' },
    })
  }

  // 3. 新仙门传书 / 待领附件
  if (
    (sample.mailPendingCount > tracker.mailPendingCount || (sample.mailForceRedDot && !tracker.mailForceRedDot))
    && allowKind(tracker, 'new_mail', nowMs)
  ) {
    emitted.push({
      kind: 'new_mail',
      badgeKey: 'app.mascot.badges.mail',
      motion: 'lantern_lift',
      expression: 'gentle',
      expressionDurationSec: 4.2,
      tone: 'jade',
      messageKey: 'app.mascot.events.newMail',
      bubbleDurationMs: 6000,
      speakDurationSec: 2.0,
      action: { type: 'open-mail' },
    })
  }

  // 4. 坊市云游散修传音议价红点（未开启详细订单差分时的兜底路径）
  if (
    !tracker.marketInitialized
    && sample.npcOfferBadgeCount > tracker.npcOfferBadgeCount
    && allowKind(tracker, 'market_npc_offer', nowMs)
  ) {
    emitted.push({
      kind: 'market_npc_offer',
      badgeKey: 'app.mascot.badges.market',
      motion: 'lantern_lift',
      expression: 'wink',
      expressionDurationSec: 4.4,
      tone: 'gold',
      messageKey: 'app.mascot.events.marketNpcOfferGeneric',
      messageParams: { count: sample.npcOfferBadgeCount },
      bubbleDurationMs: 6200,
      speakDurationSec: 2.1,
      action: { type: 'open-market-orders' },
    })
  }

  // 5. 组队邀请
  if (
    sample.partyInvitationId
    && sample.partyInvitationId !== tracker.partyInvitationId
    && allowKind(tracker, 'party_invitation', nowMs)
  ) {
    const inviterName = sample.partyInviterName.trim()
    emitted.push({
      kind: 'party_invitation',
      badgeKey: 'app.mascot.badges.social',
      motion: 'wave_hello',
      expression: 'happy',
      expressionDurationSec: 4.4,
      tone: 'jade',
      messageKey: inviterName ? 'app.mascot.events.partyInvitation' : 'app.mascot.events.partyInvitationAnon',
      ...(inviterName ? { messageParams: { name: inviterName } } : {}),
      bubbleDurationMs: 6400,
      speakDurationSec: 2.1,
      action: { type: 'open-social', subTab: 'party' },
    })
  }

  // 6. 新好友申请
  const newFriendReqIds = sample.incomingFriendRequestIds.filter(id => !tracker.incomingFriendRequestIds.has(id))
  if (newFriendReqIds.length > 0 && allowKind(tracker, 'friend_request', nowMs)) {
    const firstName = sample.incomingFriendRequestNames[newFriendReqIds[0]] ?? ''
    emitted.push({
      kind: 'friend_request',
      badgeKey: 'app.mascot.badges.social',
      motion: 'wave_hello',
      expression: 'gentle',
      expressionDurationSec: 4.2,
      tone: 'jade',
      messageKey: firstName ? 'app.mascot.events.friendRequestNamed' : 'app.mascot.events.friendRequest',
      ...(firstName ? { messageParams: { name: firstName } } : {}),
      bubbleDurationMs: 6000,
      speakDurationSec: 2.0,
      action: { type: 'open-chat', channel: 'friend' },
    })
  }

  // 7. 道友论坛提问新回复
  if (sample.forumUnreadCount > tracker.forumUnreadCount && allowKind(tracker, 'forum_reply', nowMs)) {
    emitted.push({
      kind: 'forum_reply',
      badgeKey: 'app.mascot.badges.social',
      motion: 'lantern_lift',
      expression: 'gentle',
      expressionDurationSec: 4.0,
      tone: 'jade',
      messageKey: 'app.mascot.events.forumReply',
      messageParams: { count: sample.forumUnreadCount },
      bubbleDurationMs: 5800,
      speakDurationSec: 1.9,
      action: { type: 'open-social', subTab: 'guide' },
    })
  }

  // 8. 挂机队列队首受阻中断（极高实用价值：避免玩家挂机停了不知情）
  const becameBlocked =
    sample.headQueueEntryId !== null
    && sample.headQueueStatus === 'blocked'
    && (tracker.headQueueEntryId !== sample.headQueueEntryId || tracker.headQueueStatus !== 'blocked')
  if (becameBlocked && allowKind(tracker, 'queue_blocked', nowMs)) {
    emitted.push({
      kind: 'queue_blocked',
      badgeKey: 'app.mascot.badges.practice',
      motion: 'lean_closer',
      expression: 'surprised',
      expressionDurationSec: 4.4,
      tone: 'rose',
      messageKey: sample.headQueueName ? 'app.mascot.events.queueBlockedNamed' : 'app.mascot.events.queueBlocked',
      ...(sample.headQueueName ? { messageParams: { action: sample.headQueueName } } : {}),
      bubbleDurationMs: 6400,
      speakDurationSec: 2.2,
      action: { type: sample.inCombat ? 'open-combat' : 'open-exploration' },
    })
  }

  // 9. 讨伐/斗法落败 & 战斗血线告急
  if (
    (sample.combatLosses > tracker.combatLosses || sample.duelLosses > tracker.duelLosses)
    && allowKind(tracker, 'combat_loss', nowMs)
  ) {
    emitted.push({
      kind: 'combat_loss',
      badgeKey: 'app.mascot.badges.practice',
      motion: 'breeze',
      expression: 'puff_pout',
      expressionDurationSec: 4.4,
      tone: 'rose',
      messageKey: 'app.mascot.events.combatLoss',
      bubbleDurationMs: 5800,
      speakDurationSec: 2.0,
      action: { type: 'open-combat' },
    })
  } else if (
    sample.inCombat
    && sample.hpRatio !== null
    && sample.hpRatio > 0
    && sample.hpRatio <= 0.25
    && !tracker.lowHpAlerted
    && allowKind(tracker, 'low_hp', nowMs)
  ) {
    tracker.lowHpAlerted = true
    emitted.push({
      kind: 'low_hp',
      badgeKey: 'app.mascot.badges.practice',
      motion: 'lean_closer',
      expression: 'surprised',
      expressionDurationSec: 4.0,
      tone: 'rose',
      messageKey: 'app.mascot.events.lowHp',
      bubbleDurationMs: 5600,
      speakDurationSec: 1.9,
      action: { type: 'open-combat' },
    })
  }

  syncTrackerSnapshot(tracker, sample)
  return emitted
}

/** 构造每日待签到提醒指令（仅在确实可签时触发）。 */
export function buildCheckinReadyReaction(): MascotEventReaction {
  return {
    kind: 'checkin_ready',
    badgeKey: 'app.mascot.badges.checkin',
    motion: 'lantern_lift',
    expression: 'gentle',
    expressionDurationSec: 4.2,
    tone: 'gold',
    messageKey: 'app.mascot.events.checkinReady',
    bubbleDurationMs: 6000,
    speakDurationSec: 2.1,
    action: { type: 'open-checkin' },
  }
}

// ============================================================================
// 坊市成交 & 云游散修议价精确差分引擎
// ============================================================================

export interface MarketOrderDiffContext {
  readonly playerId: string
  readonly orders: readonly MarketOrder[]
  readonly locallyCancelledOrderIds: Readonly<Record<string, number>>
  readonly resolveItemLabel: (itemId: string, enhancementLevel: number) => string
  readonly nowMs?: number
}

function toOrderSnapshot(order: MarketOrder): TrackedMarketOrderSnapshot {
  const expiresAtMs = order.expiresAt ? Date.parse(order.expiresAt) : 0
  return {
    orderId: order.orderId,
    itemId: order.itemId,
    enhancementLevel: order.enhancementLevel,
    side: order.side,
    price: order.price,
    remainingQuantity: order.remainingQuantity,
    filledQuantity: order.filledQuantity,
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : 0,
    npcOfferStatus: order.npcOffer?.status ?? null,
  }
}

/**
 * 对比前后活跃坊市挂单，精准识别：
 * 1. 部分成交（同单 `filledQuantity` 增长）；
 * 2. 全部成交（活跃单消失，且非本地主动撤单、未超过 `expiresAt` 过期时间）；
 * 3. 新抵达的云游散修传音议价（`npcOffer.status === 'pending'`）。
 * 首次为该角色同步时仅建基线不误报。
 */
export function evaluateMarketOrderDiff(
  tracker: MascotEventTrackerState,
  ctx: MarketOrderDiffContext,
): MascotEventReaction[] {
  const nowMs = ctx.nowMs ?? Date.now()
  if (!ctx.playerId) return []

  const nextMap = new Map<string, TrackedMarketOrderSnapshot>()
  for (const order of ctx.orders) {
    nextMap.set(order.orderId, toOrderSnapshot(order))
  }

  // 首次初始化或切换账号：仅锚定基线，绝不误报既有挂单
  if (!tracker.marketInitialized || tracker.marketPlayerId !== ctx.playerId) {
    tracker.marketPlayerId = ctx.playerId
    tracker.marketInitialized = true
    tracker.marketOrders = nextMap
    return []
  }

  const emitted: MascotEventReaction[] = []
  const filledTrades: {
    readonly side: 'buy' | 'sell'
    readonly itemLabel: string
    readonly quantity: number
    readonly completed: boolean
  }[] = []

  // 检查仍在活跃列表中的订单：是否发生部分成交或出现新散修议价
  for (const order of ctx.orders) {
    const prev = tracker.marketOrders.get(order.orderId)
    if (prev) {
      const filledDelta = order.filledQuantity - prev.filledQuantity
      if (filledDelta > 0) {
        filledTrades.push({
          side: order.side,
          itemLabel: ctx.resolveItemLabel(order.itemId, order.enhancementLevel),
          quantity: Math.round(filledDelta * 100) / 100,
          completed: false,
        })
      }
    }

    const offer = order.npcOffer
    if (offer && offer.status === 'pending' && prev?.npcOfferStatus !== 'pending') {
      if (allowKind(tracker, 'market_npc_offer', nowMs, order.orderId)) {
        const itemLabel = ctx.resolveItemLabel(order.itemId, order.enhancementLevel)
        emitted.push({
          kind: 'market_npc_offer',
          badgeKey: 'app.mascot.badges.market',
          motion: 'lantern_lift',
          expression: 'wink',
          expressionDurationSec: 4.5,
          tone: 'gold',
          messageKey: 'app.mascot.events.marketNpcOfferNamed',
          messageParams: { item: itemLabel, price: Math.round(offer.quotedPrice) },
          bubbleDurationMs: 6500,
          speakDurationSec: 2.3,
          action: { type: 'open-market-orders' },
        })
      }
    }
  }

  // 检查先前活跃但本次已消失的订单：排除主动撤单与自然过期后，即为全部成交
  for (const [orderId, prev] of tracker.marketOrders.entries()) {
    if (nextMap.has(orderId)) continue
    if (ctx.locallyCancelledOrderIds[orderId] !== undefined) continue
    if (prev.expiresAtMs > 0 && nowMs >= prev.expiresAtMs - MARKET_EXPIRY_GRACE_MS) continue
    if (prev.remainingQuantity <= 0) continue
    filledTrades.push({
      side: prev.side,
      itemLabel: ctx.resolveItemLabel(prev.itemId, prev.enhancementLevel),
      quantity: Math.round(prev.remainingQuantity * 100) / 100,
      completed: true,
    })
  }

  tracker.marketOrders = nextMap

  if (filledTrades.length > 0) {
    const first = filledTrades[0]
    if (filledTrades.length === 1) {
      emitted.unshift({
        kind: 'market_trade_filled',
        badgeKey: 'app.mascot.badges.market',
        motion: 'joyful_arms',
        expression: 'happy',
        expressionDurationSec: 4.8,
        tone: 'gold',
        messageKey: first.side === 'sell'
          ? (first.completed ? 'app.mascot.events.marketSoldAll' : 'app.mascot.events.marketSoldPart')
          : (first.completed ? 'app.mascot.events.marketBoughtAll' : 'app.mascot.events.marketBoughtPart'),
        messageParams: { item: first.itemLabel, count: first.quantity },
        bubbleDurationMs: 6600,
        speakDurationSec: 2.4,
        action: { type: 'open-market-orders' },
      })
    } else {
      emitted.unshift({
        kind: 'market_trade_filled',
        badgeKey: 'app.mascot.badges.market',
        motion: 'joyful_arms',
        expression: 'happy',
        expressionDurationSec: 4.8,
        tone: 'gold',
        messageKey: 'app.mascot.events.marketTradesBatch',
        messageParams: { item: first.itemLabel, count: filledTrades.length },
        bubbleDurationMs: 6600,
        speakDurationSec: 2.4,
        action: { type: 'open-market-orders' },
      })
    }
  }

  return emitted
}

// ============================================================================
// 实时传音 @ 艾特 / 引用回复 / 好友私聊检测
// ============================================================================

export interface IncomingChatEventInput {
  readonly channel: ChatChannel
  readonly senderId: string
  readonly senderName: string
  readonly body: string
  readonly quoteSenderName?: string | null
}

export interface ChatBroadcastContext {
  readonly selfPlayerId: string
  readonly selfDisplayName: string
  /** 当前玩家是否正直视该好友私聊窗口（面对面聊时不再重复弹气泡打扰） */
  readonly isViewingFriendThread?: boolean
  readonly nowMs?: number
}

const CHAT_MARKUP_TOKEN_PATTERN = /\{\{[^{}]+\}\}/g
const EMAIL_LOCAL_CHAR_PATTERN = /[A-Za-z0-9._+-]/
const NAME_CONTINUATION_CHAR_PATTERN = /[\p{L}\p{N}_]/u

/**
 * 精准检测传音正文中是否出现 `@道号` / `＠道号` 提及当前玩家：
 * - 忽略 `{{...}}` 富文本实体标记内部文本；
 * - 校验 `@` 前非邮箱前缀，校验道号后紧跟结尾/空白/标点，避免短名被长名误匹配（如「青」不误匹配 `@青莲剑仙`）。
 */
export function isPlayerMentionedInChat(body: string, selfDisplayName: string): boolean {
  const target = selfDisplayName.trim()
  if (!body || !target) return false
  const cleaned = body.replace(CHAT_MARKUP_TOKEN_PATTERN, ' ')
  const lowerBody = cleaned.toLowerCase()
  const lowerTarget = target.toLowerCase()

  let cursor = 0
  while (cursor < lowerBody.length) {
    const atAscii = lowerBody.indexOf('@', cursor)
    const atFull = lowerBody.indexOf('＠', cursor)
    let atIdx = -1
    if (atAscii >= 0 && atFull >= 0) atIdx = Math.min(atAscii, atFull)
    else atIdx = Math.max(atAscii, atFull)
    if (atIdx < 0) return false

    const prevChar = atIdx > 0 ? cleaned[atIdx - 1] : ''
    const validPrev = !prevChar || !EMAIL_LOCAL_CHAR_PATTERN.test(prevChar)

    if (validPrev && lowerBody.startsWith(lowerTarget, atIdx + 1)) {
      const afterIdx = atIdx + 1 + lowerTarget.length
      const nextChar = afterIdx < cleaned.length ? cleaned[afterIdx] : ''
      if (!nextChar || !NAME_CONTINUATION_CHAR_PATTERN.test(nextChar)) {
        return true
      }
    }

    cursor = atIdx + 1
  }
  return false
}

const CHAT_CHANNEL_LABEL_KEYS: Readonly<Record<ChatChannel, string>> = {
  world: 'app.mascot.channels.world',
  nearby: 'app.mascot.channels.nearby',
  sect: 'app.mascot.channels.sect',
  party: 'app.mascot.channels.party',
  friend: 'app.mascot.channels.friend',
}

/**
 * 检测实时传音消息是否需要青灯少女播报提醒：
 * 1. 他人在任意频道 `@` 艾特自己；
 * 2. 他人在频道中引用回复了自己的发言；
 * 3. 收到好友发来的私聊（且玩家当前未正打开该好友对话）。
 */
export function evaluateIncomingChatBroadcast(
  tracker: MascotEventTrackerState,
  message: IncomingChatEventInput,
  ctx: ChatBroadcastContext,
): MascotEventReaction | null {
  const nowMs = ctx.nowMs ?? Date.now()
  if (!ctx.selfPlayerId || !message.senderId || message.senderId === ctx.selfPlayerId) {
    return null
  }

  const sender = message.senderName.trim()
  const selfName = ctx.selfDisplayName.trim()
  const isFriendChannel = message.channel === 'friend'

  // 1. 被 @ 艾特（若已在当前好友私聊窗内直视则不重复打扰）
  if (selfName && isPlayerMentionedInChat(message.body, selfName)) {
    if (isFriendChannel && ctx.isViewingFriendThread) return null
    if (!allowKind(tracker, 'chat_mention', nowMs, message.senderId)) return null
    return {
      kind: 'chat_mention',
      badgeKey: 'app.mascot.badges.chat',
      motion: 'wave_hello',
      expression: 'wink',
      expressionDurationSec: 4.2,
      tone: 'jade',
      messageKey: sender ? 'app.mascot.events.chatMention' : 'app.mascot.events.chatMentionAnon',
      ...(sender ? { messageParams: { sender } } : {}),
      channelLabelKey: CHAT_CHANNEL_LABEL_KEYS[message.channel],
      bubbleDurationMs: 6200,
      speakDurationSec: 2.1,
      action: isFriendChannel
        ? { type: 'open-chat', channel: 'friend', friendId: message.senderId }
        : { type: 'open-chat', channel: message.channel },
    }
  }

  // 2. 自己的发言被他人引用回复
  if (
    selfName
    && message.quoteSenderName
    && message.quoteSenderName.trim().toLowerCase() === selfName.toLowerCase()
  ) {
    if (isFriendChannel && ctx.isViewingFriendThread) return null
    if (!allowKind(tracker, 'chat_reply', nowMs, message.senderId)) return null
    return {
      kind: 'chat_reply',
      badgeKey: 'app.mascot.badges.chat',
      motion: 'lantern_lift',
      expression: 'gentle',
      expressionDurationSec: 4.0,
      tone: 'jade',
      messageKey: sender ? 'app.mascot.events.chatReply' : 'app.mascot.events.chatReplyAnon',
      ...(sender ? { messageParams: { sender } } : {}),
      channelLabelKey: CHAT_CHANNEL_LABEL_KEYS[message.channel],
      bubbleDurationMs: 6000,
      speakDurationSec: 2.0,
      action: isFriendChannel
        ? { type: 'open-chat', channel: 'friend', friendId: message.senderId }
        : { type: 'open-chat', channel: message.channel },
    }
  }

  // 3. 好友私聊新消息（当前未直视该好友对话时提醒）
  if (isFriendChannel && !ctx.isViewingFriendThread) {
    if (!allowKind(tracker, 'chat_friend_dm', nowMs, message.senderId)) return null
    return {
      kind: 'chat_friend_dm',
      badgeKey: 'app.mascot.badges.chat',
      motion: 'lantern_lift',
      expression: 'gentle',
      expressionDurationSec: 4.0,
      tone: 'jade',
      messageKey: sender ? 'app.mascot.events.chatFriendDm' : 'app.mascot.events.chatFriendDmAnon',
      ...(sender ? { messageParams: { sender } } : {}),
      bubbleDurationMs: 5800,
      speakDurationSec: 1.9,
      action: { type: 'open-chat', channel: 'friend', friendId: message.senderId },
    }
  }

  return null
}
