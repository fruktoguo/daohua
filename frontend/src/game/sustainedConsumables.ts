import { sustainedEffectScale } from './qiwu.ts'
import { ENHANCE_ACTION_ID, TECHNIQUE_IDS } from './combatConstants'
import type { ActionDefinition, AutoUseBarType, AutoUseSlot, CombatEquipmentDefinition, EquippedItem, InventoryItem, ItemDefinition, QueueEntry } from './types'

export type SustainedDurationClock =
  | { mode: 'frozen' }
  | { mode: 'action'; progressAtSyncSeconds: number; elapsedSinceSyncSeconds: number; durationSeconds: number }
  | { mode: 'combat'; elapsedSinceSyncSeconds: number }

export interface EnhancementConsumableBonusItem {
  itemId: string
  name: string
  bonus: number
}

export interface EffectiveEnhancementConsumables {
  totalBonus: number
  items: EnhancementConsumableBonusItem[]
}

export interface ConsumableSpeedBonusItem {
  itemId: string
  name: string
  ratio: number
}

export interface EffectiveConsumableSpeedBonuses {
  totalRatio: number
  items: ConsumableSpeedBonusItem[]
}

function getUnvariantInventoryAmount(
  inventory: readonly InventoryItem[] | Readonly<Record<string, number>>,
  itemId: string,
): number {
  if (Array.isArray(inventory)) {
    let total = 0
    for (const entry of inventory) {
      if (entry.itemId === itemId && !entry.variant) total += entry.amount
    }
    return total
  }
  return (inventory as Readonly<Record<string, number>>)[itemId] ?? 0
}

/**
 * 统计强化栏位当前可即时生效的成功率加成（含已充能残余与开轮可自动充能的库存）：
 * 与服务端 EffectiveEnhancementSuccessBonus + PrepareSustainedAutoUse 同口径，按 itemId 预约库存防止重复计数；
 * 声明非零 uniqueEffectType 的同组消耗品仅保留最高等级（level → tier → bonus）的一件生效。
 */
export function resolveEffectiveEnhancementSuccessBonuses(
  slots: readonly AutoUseSlot[] | undefined,
  items: readonly ItemDefinition[],
  inventory: readonly InventoryItem[] | Readonly<Record<string, number>>,
  effectPoints = 0,
): EffectiveEnhancementConsumables {
  if (!slots || slots.length === 0) return { totalBonus: 0, items: [] }
  const itemById = new Map(items.map(item => [item.itemId, item]))
  const reservedByItem = new Map<string, number>()
  const candidates: Array<{
    slotOrder: number
    uniqueEffectType: number
    level: number
    tier: number
    entry: EnhancementConsumableBonusItem
  }> = []

  let slotOrder = 0
  for (const slot of slots) {
    slotOrder += 1
    if (!slot.enabled || !slot.itemId) continue
    const item = itemById.get(slot.itemId)
    const bonus = item?.enhancementSuccessBonus
    if (!item || bonus === undefined || !Number.isFinite(bonus) || bonus <= 0) continue

    const remaining = slot.remainingDurationSeconds ?? 0
    if (remaining <= 0) {
      const canActivate = item.isContinuous === true
        && (item.durationSeconds ?? 0) > 0
        && item.durable !== true
        && item.usableBars.includes('enhancement')
      if (!canActivate) continue
      const reserved = reservedByItem.get(item.itemId) ?? 0
      if (getUnvariantInventoryAmount(inventory, item.itemId) - reserved + 1e-12 < 1) continue
      reservedByItem.set(item.itemId, reserved + 1)
    }

    candidates.push({
      slotOrder,
      uniqueEffectType: item.uniqueEffectType ?? 0,
      level: item.level ?? 1,
      tier: item.tier ?? 1,
      entry: { itemId: item.itemId, name: item.name, bonus: bonus * sustainedEffectScale(slot, effectPoints) },
    })
  }

  const uniqueWinners = new Map<number, (typeof candidates)[number]>()
  for (const c of candidates) {
    if (c.uniqueEffectType <= 0) continue
    const cur = uniqueWinners.get(c.uniqueEffectType)
    if (
      !cur
      || c.level > cur.level
      || (c.level === cur.level && c.tier > cur.tier)
      || (c.level === cur.level && c.tier === cur.tier && c.entry.bonus > cur.entry.bonus)
    ) {
      uniqueWinners.set(c.uniqueEffectType, c)
    }
  }

  const bonusItems: EnhancementConsumableBonusItem[] = []
  let totalBonus = 0
  for (const c of candidates) {
    if (c.uniqueEffectType > 0 && uniqueWinners.get(c.uniqueEffectType) !== c) continue
    totalBonus += c.entry.bonus
    bonusItems.push(c.entry)
  }

  return { totalBonus, items: bonusItems }
}

/**
 * 统计指定栏位当前可即时生效的持续消耗品通用百艺速度加成（含已充能残余与开轮可自动充能的库存）：
 * 与服务端 TimedActionDurationRules.EffectiveConsumableSpeedRatio + PrepareSustainedAutoUse 同口径，
 * `slots` 由调用方按栏位取出；按 itemId 预约扣减库存，防止背包仅 1 份消耗品被多个空槽重复计入。
 */
export function resolveEffectiveConsumableSpeedBonuses(
  slots: readonly AutoUseSlot[] | undefined,
  items: readonly ItemDefinition[],
  inventory: readonly InventoryItem[] | Readonly<Record<string, number>>,
  bar: AutoUseBarType = 'enhancement',
  effectPoints = 0,
): EffectiveConsumableSpeedBonuses {
  if (!slots || slots.length === 0) return { totalRatio: 0, items: [] }
  const itemById = new Map(items.map(item => [item.itemId, item]))
  const reservedByItem = new Map<string, number>()
  const bonusItems: ConsumableSpeedBonusItem[] = []
  let totalRatio = 0

  for (const slot of slots) {
    if (!slot.enabled || !slot.itemId) continue
    const item = itemById.get(slot.itemId)
    const ratio = item?.techniqueSpeedRatio
    if (!item || ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) continue
    if (!item.usableBars.includes(bar)) continue

    const remaining = slot.remainingDurationSeconds ?? 0
    if (remaining <= 0) {
      const canActivate = item.isContinuous === true
        && (item.durationSeconds ?? 0) > 0
        && item.durable !== true
      if (!canActivate) continue
      const reserved = reservedByItem.get(item.itemId) ?? 0
      if (getUnvariantInventoryAmount(inventory, item.itemId) - reserved + 1e-12 < 1) continue
      reservedByItem.set(item.itemId, reserved + 1)
    }

    const effective = ratio * sustainedEffectScale(slot, effectPoints)
    totalRatio += effective
    bonusItems.push({ itemId: item.itemId, name: item.name, ratio: effective })
  }

  return { totalRatio, items: bonusItems }
}

/**
 * 统计已穿戴强化技艺工具（techniqueBonus.technique === 'enhancement'）提供的固定强化成功率加成：
 * 与服务端 TechniqueCatalog.EquippedToolEnhancementSuccessBonus 同口径，按白板固定值累加，不随工具强化等级缩放。
 */
export function resolveEquippedEnhancementToolBonuses(
  equipped: readonly EquippedItem[] | undefined,
  equipmentCatalog: readonly CombatEquipmentDefinition[],
): EffectiveEnhancementConsumables {
  if (!equipped || equipped.length === 0 || equipmentCatalog.length === 0) {
    return { totalBonus: 0, items: [] }
  }
  const byId = new Map(equipmentCatalog.map(eq => [eq.equipmentId, eq]))
  const items: EnhancementConsumableBonusItem[] = []
  let totalBonus = 0
  for (const eq of equipped) {
    const def = byId.get(eq.itemId)
    const bonus = def?.techniqueBonus
    if (!def || !bonus || bonus.technique !== 'enhancement') continue
    const rate = bonus.enhancementSuccessBonus
    if (rate === undefined || !Number.isFinite(rate) || rate <= 0) continue
    totalBonus += rate
    items.push({ itemId: def.equipmentId, name: def.name, bonus: rate })
  }
  return { totalBonus, items }
}

/** 判定持续消耗品是否会被当前行动实际消耗，保持与服务端生效守卫一致。 */
export function hasActiveSustainedEffect(
  item: ItemDefinition | undefined,
  action: ActionDefinition | null,
  bar: AutoUseBarType,
): boolean {
  if (!item || item.isContinuous !== true || (item.durationSeconds ?? 0) <= 0 || item.durable === true
    || !item.usableBars.includes(bar)) return false
  if (bar === 'combat') return true
  if (!action) return false

  const multiplier = action.type === 'cultivation' ? item.cultivationMultiplier
    : action.type === 'exploration' ? item.gatheringMultiplier
      : action.type === 'alchemy' ? item.alchemyMultiplier
        : undefined
  if (multiplier !== undefined && multiplier > 1) return true
  if (item.techniqueSpeedRatio && item.techniqueSpeedRatio > 0
    && action.technique != null && (TECHNIQUE_IDS as readonly string[]).includes(action.technique)) return true
  // 强化成功率加成仅装备强化结算消费；秘法行动同属 enhancement 大类但无成功率判定。
  return item.enhancementSuccessBonus !== undefined && item.enhancementSuccessBonus > 0
    && action.id === ENHANCE_ACTION_ID
}

/** 判定持续消耗品是否归属回复类墙钟（如聚灵阵盘）：寻怪/复活等待期间亦持续生效并扣减剩余时长。 */
export function isWallClockSustainedConsumable(item: ItemDefinition | undefined): boolean {
  if (!item?.buffEffects || item.buffEffects.length === 0) return false
  return item.buffEffects.some(b =>
    b.clockScope === 'wall'
    || (b.clockScope !== 'combat'
      && ((b.hpRegen ?? 0) !== 0
        || (b.mpRegen ?? 0) !== 0
        || (b.hpRegenPostRatio ?? 0) !== 0
        || (b.mpRegenPostRatio ?? 0) !== 0)))
}

/** 将非战斗行动进度、战斗存活时钟、回复类寻怪时钟和队列暂停统一为槽位显示时钟。 */
export function resolveSustainedDurationClock(
  bar: AutoUseBarType,
  item: ItemDefinition | undefined,
  action: ActionDefinition | null,
  entry: QueueEntry | null,
  queuePaused: boolean,
  elapsedSinceSyncSeconds: number,
): SustainedDurationClock {
  if (queuePaused || !entry || entry.status !== 'running') return { mode: 'frozen' }

  if (bar === 'combat') {
    const phase = entry.expedition?.phase
    if (phase === 'combat') {
      return { mode: 'combat', elapsedSinceSyncSeconds: Math.max(0, elapsedSinceSyncSeconds) }
    }
    if ((phase === 'initial-search' || phase === 'search' || phase === 'respawn')
      && isWallClockSustainedConsumable(item)) {
      return { mode: 'combat', elapsedSinceSyncSeconds: Math.max(0, elapsedSinceSyncSeconds) }
    }
    return { mode: 'frozen' }
  }

  if (!hasActiveSustainedEffect(item, action, bar)) return { mode: 'frozen' }
  return {
    mode: 'action',
    progressAtSyncSeconds: Math.max(0, entry.progressSeconds),
    elapsedSinceSyncSeconds: Math.max(0, elapsedSinceSyncSeconds),
    durationSeconds: Math.max(0, entry.durationSeconds),
  }
}
