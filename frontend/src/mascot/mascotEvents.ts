import type {
  ActionExecutionKind,
  ActionType,
  CombatEncounterDefinition,
  CombatEquipmentDefinition,
  DungeonDefinition,
  InventoryItem,
  ItemDefinition,
  MarketOrder,
  QueueEntryStatus,
} from '../game/types'
import type { ChatChannel } from '../network/protocol'
import type {
  MascotBroadcastAction,
  MascotBroadcastItemRef,
  MascotBubbleTone,
  MascotExpressionId,
  MascotMotionId,
} from './types'

/** 看板娘高价值播报事件种类（严格聚焦对玩家有实际价值的提醒，拒绝无意义闲聊与日常产出刷屏） */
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
  /** 气泡内嵌的系统原生物品高亮链接（替换文案中的 `{item}` 占位符） */
  readonly itemRef?: MascotBroadcastItemRef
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
  readonly headQueueType: ActionType | null
  readonly headQueueExecutionKind?: ActionExecutionKind | null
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
  /** 由配表怪物与副本掉落表动态派生的真实低爆率（<=5%）稀有掉落 ID 集合 */
  readonly rareDropIds?: ReadonlySet<string>
  /** 显式资产操作（买东西/坊市成交/撤单/领邮件/使用道具）后的稀有掉落静默截止时刻 */
  readonly suppressLootUntilMs?: number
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
  rare_loot: 2_000,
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

const RARE_LOOT_PER_ITEM_COOLDOWN_MS = 8_000
const MARKET_EXPIRY_GRACE_MS = 5_000
/** 怪物/秘境配表中视为「稀世掉落」的基准掉率上限（5%） */
const RARE_DROP_CHANCE_THRESHOLD = 0.05

/**
 * 显式排除的货币与常驻资源 ID：
 * 感悟（item.ganwu）、功德（item.gongde / item.gongde-bound）在前端元数据中具有高品阶展示色，
 * 但本质属于日常高频积累的货币/资源，绝不可误报为稀世掉落。
 */
const EXCLUDED_CURRENCY_OR_RESOURCE_IDS = new Set<string>([
  'item.ganwu',
  'item.gongde',
  'item.gongde-bound',
])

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

function allowKind(
  tracker: MascotEventTrackerState,
  kind: MascotGameEventKind,
  nowMs: number,
  subKey?: string,
  overrideCooldownMs?: number,
): boolean {
  const cooldown = overrideCooldownMs ?? COOLDOWN_BY_KIND_MS[kind]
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
 * 判定物品是否属于必须严格排除的货币、资源（灵石/感悟/功德等）或高频功法残卷。
 */
export function isExcludedLootItem(
  row: Pick<InventoryItem, 'itemId' | 'subCategory'>,
  itemsCatalog: readonly ItemDefinition[],
): boolean {
  const id = row.itemId
  if (!id) return true
  if (
    id.startsWith('currency.')
    || id.startsWith('item.fragment.')
    || EXCLUDED_CURRENCY_OR_RESOURCE_IDS.has(id)
  ) {
    return true
  }
  if (row.subCategory === 'currency' || row.subCategory === 'resource') {
    return true
  }
  const itemDef = itemsCatalog.find(i => i.itemId === id)
  if (itemDef) {
    if (
      itemDef.kind === 'currency'
      || itemDef.kind === 'resource'
      || itemDef.category === 'currency'
      || itemDef.category === 'resource'
    ) {
      return true
    }
  }
  return false
}

/**
 * 从当前游戏静态配表（怪物遭遇与追忆秘境）动态提取真实低爆率（<= 5% 或 rare 标记）的稀世掉落 ID 集合，
 * 自动排除货币/资源与普通功法残卷，随版本新增 Boss 掉落自动生效。
 */
export function buildCatalogRareDropSet(
  encounters: readonly CombatEncounterDefinition[],
  dungeons: readonly DungeonDefinition[],
): ReadonlySet<string> {
  const rareIds = new Set<string>()

  const consider = (itemId: string | undefined, chance: number | undefined, isExplicitRare = false) => {
    if (!itemId) return
    if (
      itemId.startsWith('currency.')
      || itemId.startsWith('item.fragment.')
      || EXCLUDED_CURRENCY_OR_RESOURCE_IDS.has(itemId)
    ) {
      return
    }
    if (isExplicitRare || (typeof chance === 'number' && chance > 0 && chance <= RARE_DROP_CHANCE_THRESHOLD)) {
      rareIds.add(itemId)
    }
  }

  const scanDrops = (drops: readonly { readonly itemId: string; readonly dropChance: number }[] | undefined) => {
    if (!drops) return
    for (const drop of drops) {
      consider(drop.itemId, drop.dropChance, false)
    }
  }

  for (const encounter of encounters) {
    scanDrops(encounter.enemy?.drops)
    for (const spawn of encounter.randomSpawns ?? []) {
      scanDrops(spawn.enemy?.drops)
    }
    for (const enemy of encounter.eliteEnemies ?? []) {
      scanDrops(enemy?.drops)
    }
    for (const enemy of encounter.bossEnemies ?? []) {
      scanDrops(enemy?.drops)
    }
  }

  for (const dungeon of dungeons) {
    for (const entry of dungeon.clearLootTable ?? []) {
      consider(entry.itemId, entry.dropChance, entry.kind === 'rare')
    }
  }

  return rareIds
}

/**
 * 判定物品在指定获取语境下是否属于值得青灯少女主动播报的稀世掉落：
 * - 一律排除灵石、感悟、功德、资源及普通功法残卷；
 * - 战斗/副本语境：完整功法秘籍、储物袋/宝箱、觉醒石/月令、配表低爆率（<=5%）Boss 珍材或副本稀世装备、地品 Q4+ 掉落装备；
 * - 探索语境：仅放行储物袋/宝箱、完整秘籍、觉醒石/月令等奇遇珍品，绝不把常规采集草药矿石当成稀有掉落。
 */
export function isNotableLootItem(
  row: InventoryItem,
  itemsCatalog: readonly ItemDefinition[],
  equipmentCatalog: readonly CombatEquipmentDefinition[],
  options?: {
    readonly rareDropIds?: ReadonlySet<string>
    readonly mode?: 'combat' | 'exploration'
  },
): boolean {
  if (isExcludedLootItem(row, itemsCatalog)) return false

  const id = row.itemId
  const mode = options?.mode ?? 'combat'
  const itemDef = itemsCatalog.find(i => i.itemId === id)

  // 全场景通用奇遇珍品（完整秘籍、储物袋/宝箱、觉醒石、月令）
  if (
    id.startsWith('item.tome.')
    || id.startsWith('item.storage-bag')
    || id === 'item.awakening-stone'
    || id === 'item.monthly-card'
    || itemDef?.category === 'chest'
    || row.subCategory === 'chest'
  ) {
    return true
  }

  // 探索采集语境只认上述奇遇珍品，杜绝常规采集材料误报
  if (mode === 'exploration') {
    return false
  }

  // 战斗/副本语境：命中配表实测 <= 5% 爆率稀有掉落表（Boss 核心珍材 / 副本专属掉落装备）
  if (options?.rareDropIds?.has(id)) {
    return true
  }

  // 战斗掉落的高阶装备（地品 Q4+ 或高强变体）
  if (parseVariantLevel(row.variant) >= 10) return true
  const equipDef = equipmentCatalog.find(e => e.equipmentId === id)
  if (equipDef) {
    const quality = equipDef.quality ?? equipDef.tier
    return quality >= 4
  }

  return false
}

/** 根据当前行动上下文与显式资产操作静默窗，判定是否允许把背包增量解读为「稀世掉落」。 */
function resolveLootAlertMode(sample: MascotGameStateSample, nowMs: number): 'combat' | 'exploration' | 'none' {
  if (sample.suppressLootUntilMs !== undefined && nowMs < sample.suppressLootUntilMs) {
    return 'none'
  }
  // 制造（炼丹/炼器/符箓/阵法）、强化（强化/化灵/分解/转化）、打坐修炼绝不触发「稀有掉落」
  if (
    sample.headQueueType === 'alchemy'
    || sample.headQueueType === 'enhancement'
    || sample.headQueueType === 'cultivation'
  ) {
    return 'none'
  }
  if (
    sample.inCombat
    || sample.headQueueType === 'combat'
    || sample.headQueueExecutionKind === 'combat-encounter'
    || sample.headQueueExecutionKind === 'dungeon'
  ) {
    return 'combat'
  }
  if (sample.headQueueType === 'exploration') {
    return 'exploration'
  }
  return 'none'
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
 * - 稀有掉落严格结合行动情境（排除制造/强化/修炼/买卖/领奖）与配表货币/感悟黑名单；
 * - 不同类别事件互不屏蔽，支持同一刻同时推入多气泡堆栈。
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

  // 2. 智能稀世掉落检测（严格排除感悟/灵石/功德、制造/强化/修炼及主动买卖领奖静默窗）
  const lootMode = resolveLootAlertMode(sample, nowMs)
  if (lootMode !== 'none') {
    const notableGains: {
      readonly itemId: string
      readonly enhancementLevel: number
      readonly label: string
      readonly delta: number
    }[] = []

    for (const row of sample.inventory) {
      const prevAmt = tracker.inventoryAmounts.get(inventoryRowKey(row)) ?? 0
      const delta = row.amount - prevAmt
      if (
        delta > 0
        && isNotableLootItem(row, sample.itemsCatalog, sample.equipmentCatalog, {
          rareDropIds: sample.rareDropIds,
          mode: lootMode,
        })
      ) {
        const enhancementLevel = parseVariantLevel(row.variant)
        notableGains.push({
          itemId: row.itemId,
          enhancementLevel,
          label: row.name,
          delta: Math.round(delta * 100) / 100,
        })
      }
    }

    if (notableGains.length > 0) {
      const first = notableGains[0]
      const passPerItem = allowKind(tracker, 'rare_loot', nowMs, first.itemId, RARE_LOOT_PER_ITEM_COOLDOWN_MS)
      const passGlobal = passPerItem && allowKind(tracker, 'rare_loot', nowMs)
      if (passGlobal) {
        emitted.push({
          kind: 'rare_loot',
          badgeKey: 'app.mascot.badges.loot',
          motion: 'wave_hello',
          expression: 'wink',
          expressionDurationSec: 4.6,
          tone: 'gold',
          messageKey: notableGains.length > 1 ? 'app.mascot.events.rareLootMulti' : 'app.mascot.events.rareLoot',
          ...(notableGains.length > 1 ? { messageParams: { count: notableGains.length } } : {}),
          itemRef: {
            itemId: first.itemId,
            enhancementLevel: first.enhancementLevel,
            ...(first.delta > 1 ? { amount: first.delta } : {}),
            label: first.label,
          },
          bubbleDurationMs: 6800,
          speakDurationSec: 2.3,
          action: {
            type: 'locate-inventory-item',
            itemId: first.itemId,
            enhancementLevel: first.enhancementLevel,
          },
        })
      }
    }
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

  // 8. 挂机队列队首受阻中断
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

  if (!tracker.marketInitialized || tracker.marketPlayerId !== ctx.playerId) {
    tracker.marketPlayerId = ctx.playerId
    tracker.marketInitialized = true
    tracker.marketOrders = nextMap
    return []
  }

  const emitted: MascotEventReaction[] = []
  const filledTrades: {
    readonly itemId: string
    readonly enhancementLevel: number
    readonly side: 'buy' | 'sell'
    readonly itemLabel: string
    readonly quantity: number
    readonly completed: boolean
  }[] = []

  for (const order of ctx.orders) {
    const prev = tracker.marketOrders.get(order.orderId)
    if (prev) {
      const filledDelta = order.filledQuantity - prev.filledQuantity
      if (filledDelta > 0) {
        filledTrades.push({
          itemId: order.itemId,
          enhancementLevel: order.enhancementLevel,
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
          messageParams: { price: Math.round(offer.quotedPrice) },
          itemRef: {
            itemId: order.itemId,
            enhancementLevel: order.enhancementLevel,
            label: itemLabel,
          },
          bubbleDurationMs: 6600,
          speakDurationSec: 2.3,
          action: { type: 'open-market-orders' },
        })
      }
    }
  }

  for (const [orderId, prev] of tracker.marketOrders.entries()) {
    if (nextMap.has(orderId)) continue
    if (ctx.locallyCancelledOrderIds[orderId] !== undefined) continue
    if (prev.expiresAtMs > 0 && nowMs >= prev.expiresAtMs - MARKET_EXPIRY_GRACE_MS) continue
    if (prev.remainingQuantity <= 0) continue
    filledTrades.push({
      itemId: prev.itemId,
      enhancementLevel: prev.enhancementLevel,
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
        itemRef: {
          itemId: first.itemId,
          enhancementLevel: first.enhancementLevel,
          amount: first.quantity,
          label: first.itemLabel,
        },
        bubbleDurationMs: 6800,
        speakDurationSec: 2.4,
        // 买单购得物品已直接入袋：点击气泡定位背包该物品；卖单成交跳转坊市我的订单
        action: first.side === 'buy'
          ? { type: 'locate-inventory-item', itemId: first.itemId, enhancementLevel: first.enhancementLevel }
          : { type: 'open-market-orders' },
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
        messageParams: { count: filledTrades.length },
        itemRef: {
          itemId: first.itemId,
          enhancementLevel: first.enhancementLevel,
          label: first.itemLabel,
        },
        bubbleDurationMs: 6800,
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
