import type { CombatEquipmentDefinition, InventoryItem, ItemDefinition } from '../game/types'
import type { MascotExpressionId, MascotMotionId } from './types'

/** 看板娘游戏深度联动事件种类 */
export type MascotGameEventKind =
  | 'realm_breakthrough'
  | 'jindan_ascend'
  | 'breakthrough_ready'
  | 'rare_loot'
  | 'boss_kill'
  | 'duel_win'
  | 'combat_loss'
  | 'low_hp'
  | 'new_mail'
  | 'checkin_ready'

/** 单次看板娘事件响应指令（全部文本采用 i18n 词条键，组件层渲染时再翻译） */
export interface MascotEventReaction {
  readonly kind: MascotGameEventKind
  readonly priority: 'high' | 'normal'
  readonly motion?: MascotMotionId
  readonly expression: MascotExpressionId
  readonly expressionDurationSec: number
  readonly tone: 'jade' | 'gold' | 'rose'
  readonly messageKey: string
  readonly messageParams?: Readonly<Record<string, string | number>>
  readonly bubbleDurationMs: number
  readonly speakDurationSec: number
}

/** 用于差分对比的轻量玩家运行快照（纯数据，便于单测直接驱动） */
export interface MascotGameStateSample {
  readonly playerId: string
  readonly realmLevel: number
  readonly isPendingBreakthrough: boolean
  readonly jindanMaxGrade: number
  readonly bossKills: number
  readonly duelWins: number
  readonly combatLosses: number
  readonly duelLosses: number
  readonly hpRatio: number | null
  readonly inCombat: boolean
  readonly mailPendingCount: number
  readonly mailForceRedDot: boolean
  readonly inventory: readonly InventoryItem[]
  readonly itemsCatalog: readonly ItemDefinition[]
  readonly equipmentCatalog: readonly CombatEquipmentDefinition[]
}

/** 内部基线追踪状态 */
export interface MascotEventTrackerState {
  playerId: string
  initialized: boolean
  realmLevel: number
  isPendingBreakthrough: boolean
  jindanMaxGrade: number
  bossKills: number
  duelWins: number
  combatLosses: number
  duelLosses: number
  lowHpAlerted: boolean
  mailPendingCount: number
  mailForceRedDot: boolean
  inventoryAmounts: Map<string, number>
  lastHighEventAtMs: number
  lastNormalEventAtMs: number
}

const HIGH_EVENT_COOLDOWN_MS = 3_000
const NORMAL_EVENT_COOLDOWN_MS = 22_000

/** 构造空事件追踪器状态。 */
export function createMascotEventTrackerState(): MascotEventTrackerState {
  return {
    playerId: '',
    initialized: false,
    realmLevel: 0,
    isPendingBreakthrough: false,
    jindanMaxGrade: 0,
    bossKills: 0,
    duelWins: 0,
    combatLosses: 0,
    duelLosses: 0,
    lowHpAlerted: false,
    mailPendingCount: 0,
    mailForceRedDot: false,
    inventoryAmounts: new Map<string, number>(),
    lastHighEventAtMs: Number.NEGATIVE_INFINITY,
    lastNormalEventAtMs: Number.NEGATIVE_INFINITY,
  }
}

function inventoryRowKey(item: Pick<InventoryItem, 'itemId' | 'variant'>): string {
  return item.variant ? `${item.itemId}|${item.variant}` : item.itemId
}

function parseVariantLevel(variant?: string | null): number {
  if (!variant) return 0
  const m = variant.match(/^\+(\d+)$/)
  return m ? Number(m[1]) : 0
}

/** 判定物品是否属于值得青灯少女主动贺喜的稀世珍宝（地品 Q4+ 装备、完整秘籍、觉醒石、月令或高阶强化品）。 */
export function isNotableLootItem(
  row: InventoryItem,
  itemsCatalog: readonly ItemDefinition[],
  equipmentCatalog: readonly CombatEquipmentDefinition[],
): boolean {
  const id = row.itemId
  if (!id || id.startsWith('currency.')) return false
  if (parseVariantLevel(row.variant) >= 10) return true
  if (id.startsWith('item.tome.') || id.includes('awaken-stone') || id.includes('monthly-card')) return true

  const equipDef = equipmentCatalog.find(e => e.equipmentId === id)
  if (equipDef) {
    const quality = equipDef.quality ?? equipDef.tier
    return quality >= 4
  }

  const itemDef = itemsCatalog.find(i => i.itemId === id)
  if (itemDef) {
    // 跳过日常堆叠素材，仅对高阶丹药/秘宝/藏箱或 5 阶以上珍稀道具触发贺喜
    if (itemDef.tier >= 5 && itemDef.kind !== 'material') return true
    if (itemDef.category === 'manual' && id.startsWith('item.tome.')) return true
  }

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
  tracker.bossKills = sample.bossKills
  tracker.duelWins = sample.duelWins
  tracker.combatLosses = sample.combatLosses
  tracker.duelLosses = sample.duelLosses
  tracker.mailPendingCount = sample.mailPendingCount
  tracker.mailForceRedDot = sample.mailForceRedDot
  tracker.inventoryAmounts = buildInventoryMap(sample.inventory)
  if (!sample.inCombat || (sample.hpRatio !== null && sample.hpRatio > 0.42)) {
    tracker.lowHpAlerted = false
  }
}

/**
 * 对比前后游戏状态快照，提取本次最高优先级的看板娘联动事件。
 * - 首次接收快照或切换角色 ID 时仅建立基线不误报；
 * - 内置高/中优先级冷却闸门，防止挂机高频战斗刷屏扰民。
 */
export function evaluateMascotGameEvent(
  tracker: MascotEventTrackerState,
  sample: MascotGameStateSample,
  nowMs = Date.now(),
): MascotEventReaction | null {
  if (!sample.playerId) return null

  // 首次初始化或切换角色：仅锚定基线，绝不把存量历史数据误判为新事件
  if (!tracker.initialized || tracker.playerId !== sample.playerId) {
    syncTrackerSnapshot(tracker, sample)
    return null
  }

  let candidate: MascotEventReaction | null = null

  // 1. 高优先级：境界突破 / 金丹证道升品
  if (sample.jindanMaxGrade > tracker.jindanMaxGrade) {
    candidate = {
      kind: 'jindan_ascend',
      priority: 'high',
      motion: 'joyful_arms',
      expression: 'happy',
      expressionDurationSec: 5.5,
      tone: 'gold',
      messageKey: 'app.mascot.events.jindanAscend',
      bubbleDurationMs: 5600,
      speakDurationSec: 2.3,
    }
  } else if (sample.realmLevel > tracker.realmLevel && tracker.realmLevel > 0) {
    candidate = {
      kind: 'realm_breakthrough',
      priority: 'high',
      motion: 'joyful_arms',
      expression: 'happy',
      expressionDurationSec: 5.2,
      tone: 'gold',
      messageKey: 'app.mascot.events.realmBreakthrough',
      bubbleDurationMs: 5400,
      speakDurationSec: 2.2,
    }
  } else if (sample.isPendingBreakthrough && !tracker.isPendingBreakthrough) {
    candidate = {
      kind: 'breakthrough_ready',
      priority: 'normal',
      motion: 'lantern_lift',
      expression: 'wink',
      expressionDurationSec: 4.5,
      tone: 'gold',
      messageKey: 'app.mascot.events.breakthroughReady',
      bubbleDurationMs: 4800,
      speakDurationSec: 2.0,
    }
  } else {
    // 2. 稀世珍宝增量检测（挑出增量最大的一件展示）
    let bestLoot: InventoryItem | null = null
    for (const row of sample.inventory) {
      const prevAmt = tracker.inventoryAmounts.get(inventoryRowKey(row)) ?? 0
      if (row.amount > prevAmt && isNotableLootItem(row, sample.itemsCatalog, sample.equipmentCatalog)) {
        bestLoot = row
        break
      }
    }

    if (bestLoot) {
      const displayName = bestLoot.variant ? `${bestLoot.name} ${bestLoot.variant}` : bestLoot.name
      candidate = {
        kind: 'rare_loot',
        priority: 'normal',
        motion: 'wave_hello',
        expression: 'wink',
        expressionDurationSec: 4.5,
        tone: 'gold',
        messageKey: 'app.mascot.events.rareLoot',
        messageParams: { name: displayName },
        bubbleDurationMs: 5000,
        speakDurationSec: 2.1,
      }
    } else if (sample.bossKills > tracker.bossKills) {
      candidate = {
        kind: 'boss_kill',
        priority: 'normal',
        motion: 'joyful_arms',
        expression: 'happy',
        expressionDurationSec: 4.2,
        tone: 'jade',
        messageKey: 'app.mascot.events.bossKill',
        bubbleDurationMs: 4500,
        speakDurationSec: 1.9,
      }
    } else if (sample.duelWins > tracker.duelWins) {
      candidate = {
        kind: 'duel_win',
        priority: 'normal',
        motion: 'wave_hello',
        expression: 'happy',
        expressionDurationSec: 4.2,
        tone: 'gold',
        messageKey: 'app.mascot.events.duelWin',
        bubbleDurationMs: 4500,
        speakDurationSec: 1.9,
      }
    } else if (sample.combatLosses > tracker.combatLosses || sample.duelLosses > tracker.duelLosses) {
      candidate = {
        kind: 'combat_loss',
        priority: 'normal',
        motion: 'breeze',
        expression: 'puff_pout',
        expressionDurationSec: 4.4,
        tone: 'rose',
        messageKey: 'app.mascot.events.combatLoss',
        bubbleDurationMs: 4800,
        speakDurationSec: 2.0,
      }
    } else if (
      sample.inCombat &&
      sample.hpRatio !== null &&
      sample.hpRatio > 0 &&
      sample.hpRatio <= 0.25 &&
      !tracker.lowHpAlerted
    ) {
      tracker.lowHpAlerted = true
      candidate = {
        kind: 'low_hp',
        priority: 'normal',
        motion: 'lean_closer',
        expression: 'surprised',
        expressionDurationSec: 3.8,
        tone: 'rose',
        messageKey: 'app.mascot.events.lowHp',
        bubbleDurationMs: 4400,
        speakDurationSec: 1.8,
      }
    } else if (
      sample.mailPendingCount > tracker.mailPendingCount ||
      (sample.mailForceRedDot && !tracker.mailForceRedDot)
    ) {
      candidate = {
        kind: 'new_mail',
        priority: 'normal',
        motion: 'lantern_lift',
        expression: 'gentle',
        expressionDurationSec: 4.2,
        tone: 'jade',
        messageKey: 'app.mascot.events.newMail',
        bubbleDurationMs: 4800,
        speakDurationSec: 1.9,
      }
    }
  }

  // 无论本轮是否被冷却拦截，先推进基线快照防止下一帧重复检测
  syncTrackerSnapshot(tracker, sample)
  if (!candidate) return null

  if (candidate.priority === 'high') {
    if (nowMs - tracker.lastHighEventAtMs < HIGH_EVENT_COOLDOWN_MS) return null
    tracker.lastHighEventAtMs = nowMs
    tracker.lastNormalEventAtMs = nowMs
    return candidate
  }

  if (nowMs - tracker.lastNormalEventAtMs < NORMAL_EVENT_COOLDOWN_MS) return null
  tracker.lastNormalEventAtMs = nowMs
  return candidate
}

/** 按当地时辰返回开场问候词条键。 */
export function resolveTimeGreetingKey(date = new Date()): string {
  const h = date.getHours()
  if (h >= 5 && h < 11) return 'app.mascot.greetings.morning'
  if (h >= 11 && h < 14) return 'app.mascot.greetings.noon'
  if (h >= 14 && h < 18) return 'app.mascot.greetings.afternoon'
  if (h >= 18 && h < 23) return 'app.mascot.greetings.evening'
  return 'app.mascot.greetings.lateNight'
}

/** 按当前行动类型返回闲暇伴修轻语词条键。 */
export function resolveIdleCompanionKey(actionType?: string | null): string {
  switch (actionType) {
    case 'cultivation':
      return 'app.mascot.companion.cultivation'
    case 'alchemy':
      return 'app.mascot.companion.crafting'
    case 'combat':
      return 'app.mascot.companion.combat'
    case 'exploration':
      return 'app.mascot.companion.exploration'
    case 'enhancement':
      return 'app.mascot.companion.enhancement'
    default:
      return 'app.mascot.companion.idle'
  }
}
