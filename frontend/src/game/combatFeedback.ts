import type { CombatRecentEvent } from './types'

/**
 * 战斗事件表现调度（纯函数，供 `CombatArena` 的 `ArenaActor` / `ArenaResource` 共用）。
 *
 * 服务端按资源自然窗口（默认 5 秒）批量结算并下发战斗事件，一次快照可能同时携带
 * 数秒内的多次出手。若全部按「收到即播」处理，整段伤害会在同一帧爆开、与血条同步
 * 跳变；若只播最后一条，又会吞掉前面的伤害数字。这里把同一批**新**事件压缩到
 * `COMBAT_EVENT_REPLAY_BUDGET_MS` 内按出手时序重放，并保留同一时刻多段连击的错峰。
 */

/** 普攻动作前摇/命中时刻（毫秒）：对应 @keyframes arena-attack-lunge 43% 突进峰值 */
export const COMBAT_ATTACK_HIT_DELAY_MS = 200

/** 技能法术蓄力/爆发命中时刻（毫秒）：对应 @keyframes arena-cast-pulse 爆发峰值 */
export const COMBAT_CAST_HIT_DELAY_MS = 280

/** 单个快照批次的表现重放预算（毫秒）：跨度更长的历史事件按比例压缩到该预算内 */
export const COMBAT_EVENT_REPLAY_BUDGET_MS = 520

/** 单个快照批次最多重放的事件条数：离线补算可能一次携带整段战斗事件，避免计时器风暴 */
export const COMBAT_EVENT_REPLAY_LIMIT = 32

/** 单次调度最多扫描的事件条数：超长离线批次只扫描尾部，限定逐卡面的 O(n) 成本 */
export const COMBAT_EVENT_SCAN_LIMIT = 512

/** 同一时刻多段连击的逐段错开（毫秒） */
export const COMBAT_COMBO_STEP_MS = 110

/** 单张卡面同时保留的浮字/切片上限：避免连续多段与多单位集火时数字被挤出画面 */
export const COMBAT_RESOURCE_EFFECT_LIMIT = 24

/** 浮字表现存活时间（毫秒）：与 React 清理定时器保持一致，用于活跃位置占用裁剪 */
export const COMBAT_FLOAT_LIFETIME_MS = 1_100

/** 一条仍占用屏幕位置的战斗浮字 Placement（坐标均为资源条局部 px） */
export interface CombatFloatPlacement {
  /** 跳字锚点（占资源条宽度比例 0~1） */
  anchorRatio: number
  /** 水平错位车道（px，正值向右） */
  lane: number
  /** 纵向错位（px，正值向下；与上浮/下沉动画位移叠加） */
  spreadY: number
  /** 估算文本宽度（px，含特殊标签图标） */
  width: number
  /** 估算文本高度（px） */
  height: number
  /** 生成时刻（`performance.now()` 毫秒） */
  createdAt: number
}

/** 活跃位置感知的一次浮字车道解算请求 */
export interface CombatFloatPlacementRequest {
  anchorRatio: number
  containerWidth: number
  now: number
  activePlacements: readonly CombatFloatPlacement[]
  /** 单调递增的表现序号，仅用于对称候选的稳定轮换 */
  sequence: number
  /** 浮字主运动方向：气血上浮 / 灵力下沉 */
  direction: 'up' | 'down'
  width: number
  height: number
}

/**
 * 估算战斗浮字文本宽度：Impact/Arial Black 数字较窄、中文按近全宽计；
 * 只用于避让评分，不参与真实排版，宁可略宽也不能把两条长数字判成不重叠。
 */
export function estimateCombatFloatWidth(text: string, fontSize: number, badgeIconCount = 0): number {
  let units = 0
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (/\s/u.test(char)) units += 0.35
    else if (code > 0xff) units += 0.95
    else if (char >= '0' && char <= '9') units += 0.58
    else if ('+-×x.,%'.includes(char)) units += 0.48
    else units += 0.62
  }
  const badgeWidth = badgeIconCount > 0
    ? badgeIconCount * 17 + Math.max(0, badgeIconCount - 1)
    : 0
  return Math.max(18, Math.ceil(units * fontSize + badgeWidth + 5))
}

/**
 * 为一条新浮字选择水平车道与纵向错位。
 *
 * 候选点覆盖资源条两侧的多档车道；评分同时考虑：
 * 1. 与活跃浮字估算矩形是否重叠（活跃浮字按年龄折算当前上浮/下沉位置）；
 * 2. 文本溢出资源条两侧的程度；
 * 3. 无冲突时尽量贴近原受击锚点。
 * 输出是确定性评分结果，不引入随机数，便于单测与回放复现。
 */
export function resolveCombatFloatPlacement({
  anchorRatio,
  containerWidth,
  now,
  activePlacements,
  sequence,
  direction,
  width,
  height,
}: CombatFloatPlacementRequest): Omit<CombatFloatPlacement, 'anchorRatio' | 'createdAt'> {
  const widthPx = Math.max(40, Number.isFinite(containerWidth) ? containerWidth : 0)
  const anchor = Math.max(0, Math.min(1, anchorRatio))
  const maxLane = Math.min(58, Math.max(42, widthPx * 0.6))
  const laneFractions = [0, 0.55, -0.55, 1, -1, 0.78, -0.78, 0.28, -0.28]
  // 顺运动方向允许拉开一整行，逆运动方向保持小幅，避免浮字压回资源条或相邻行动条。
  const spreadCandidates = direction === 'up' ? [0, -8, 4] : [0, 8, -4]
  const candidates: Array<{ lane: number; spreadY: number }> = []
  for (const fraction of laneFractions) {
    for (const spreadY of spreadCandidates) {
      candidates.push({ lane: maxLane * fraction, spreadY })
    }
  }

  const directionSign = direction === 'up' ? -1 : 1
  const candidateAnchorX = (anchor - 0.5) * widthPx
  const rotation = ((Math.floor(sequence) % candidates.length) + candidates.length) % candidates.length
  let best: { lane: number; spreadY: number; score: number } | null = null

  for (let order = 0; order < candidates.length; order += 1) {
    const candidate = candidates[(order + rotation) % candidates.length]
    const candidateX = candidateAnchorX + candidate.lane
    let score = Math.abs(candidate.lane) * 0.45 + Math.abs(candidate.spreadY) * 0.7

    // 边缘软化约束：窄卡片允许适度外溢换取可读性，但避免无意义地压到相邻单位。
    const centerFromLeft = anchor * widthPx + candidate.lane
    const halfWidth = width / 2
    const allowedOverflow = 18
    const leftOverflow = Math.max(0, -allowedOverflow - (centerFromLeft - halfWidth))
    const rightOverflow = Math.max(0, centerFromLeft + halfWidth - (widthPx + allowedOverflow))
    score += (leftOverflow + rightOverflow) * 1.2

    for (const active of activePlacements) {
      const age = now - active.createdAt
      if (!Number.isFinite(age) || age < 0 || age >= COMBAT_FLOAT_LIFETIME_MS) continue
      const progress = Math.min(1, age / 1_020)
      const activeX = (active.anchorRatio - 0.5) * widthPx + active.lane
      const activeY = active.spreadY + directionSign * 39 * progress
      const dx = Math.abs(candidateX - activeX)
      const dy = Math.abs(candidate.spreadY - activeY)
      const requiredX = Math.max(1, (width + active.width) / 2 + 5)
      const requiredY = Math.max(1, (height + active.height) / 2 + 3)
      const nx = dx / requiredX
      const ny = dy / requiredY
      const recencyWeight = 1 - Math.min(0.35, (age / COMBAT_FLOAT_LIFETIME_MS) * 0.35)
      if (nx < 1 && ny < 1) {
        score += (1 - nx) * (1 - ny) * 380 * recencyWeight
      }
      if (nx < 1.35 && ny < 1.35) {
        score += (1.35 - nx) * (1.35 - ny) * 32 * recencyWeight
      }
    }

    if (!best || score < best.score - 0.0001) {
      best = { lane: candidate.lane, spreadY: candidate.spreadY, score }
    }
  }

  const chosen = best ?? { lane: 0, spreadY: 0 }
  return {
    lane: Math.round(chosen.lane * 100) / 100,
    spreadY: chosen.spreadY,
    width,
    height,
  }
}

/** 一条被排期的新战斗事件 */
export interface ScheduledCombatEvent {
  event: CombatRecentEvent
  /** 稳定去重键：同一事件在后续快照中重新下发时保持一致（不随数组下标漂移） */
  key: string
  /** 相对批次起点的表现延迟（毫秒），未含击中帧前摇；已含连击错峰 */
  delay: number
  /** 同一出手时刻、同一攻守双方中的第几段（0 起） */
  comboIndex: number
}

/**
 * 命中帧前摇：技能（有 abilityId）走施法爆发帧，普攻走挥砍命中帧。
 */
export function combatHitDelayMilliseconds(event: Pick<CombatRecentEvent, 'abilityId'>): number {
  return event.abilityId ? COMBAT_CAST_HIT_DELAY_MS : COMBAT_ATTACK_HIT_DELAY_MS
}

/**
 * 事件稳定键：包含全部可见结算字段。`occurrence` 只用于同一快照内完全相同的重复事件，
 * 避免同一时刻多段 0 伤害/闪避帧互相覆盖。
 */
function combatEventBaseKey(event: CombatRecentEvent): string {
  return [
    event.at.toFixed(3),
    event.attackerId,
    event.targetId,
    event.abilityId ?? '',
    event.damage,
    event.targetHp ?? '',
    event.hit ? 1 : 0,
    event.critical ? 1 : 0,
    event.broken ? 1 : 0,
    event.parried ? 1 : 0,
  ].join('|')
}

function identifyFreshCombatEvents(
  events: readonly CombatRecentEvent[],
  matches: (event: CombatRecentEvent) => boolean,
  handled: ReadonlySet<string>,
): Array<{ event: CombatRecentEvent; key: string }> {
  if (events.length === 0) return []
  const source = events.length > COMBAT_EVENT_SCAN_LIMIT
    ? events.slice(-COMBAT_EVENT_SCAN_LIMIT)
    : events

  // 先对扫描范围内的事件编号：即使本次只消费其中一部分，稳定键也不受过滤结果影响。
  const occurrences = new Map<string, number>()
  const identified: Array<{ event: CombatRecentEvent; key: string }> = []
  for (const event of source) {
    const base = combatEventBaseKey(event)
    const occurrence = occurrences.get(base) ?? 0
    occurrences.set(base, occurrence + 1)
    identified.push({ event, key: `${base}#${occurrence}` })
  }

  const fresh: Array<{ event: CombatRecentEvent; key: string }> = []
  for (const entry of identified) {
    if (!matches(entry.event) || handled.has(entry.key)) continue
    fresh.push(entry)
  }
  return fresh
}

/**
 * 将一批战斗事件中匹配当前单位的新事件静默记为已消费（不排期表现）。
 * 用于切页隐藏、切浏览器后台或关闭特效后恢复基线，避免积压历史事件在恢复可见时瞬间补播。
 */
export function markHandledCombatEvents(
  events: readonly CombatRecentEvent[],
  matches: (event: CombatRecentEvent) => boolean,
  handled: Set<string>,
  maxHandled = 200,
): void {
  const fresh = identifyFreshCombatEvents(events, matches, handled)
  for (const { key } of fresh) {
    handled.add(key)
    if (handled.size > maxHandled) {
      const oldest = handled.values().next().value
      if (oldest) handled.delete(oldest)
    }
  }
}

/**
 * 从一批战斗事件中挑出「匹配当前单位且尚未消费」的新事件，并按批次内时序排期。
 *
 * @param events 快照下发的最近事件（服务端按出手时序排列）
 * @param matches 当前单位关心的事件（受击方 / 出手方或受击方）
 * @param handled 该单位已消费的事件稳定键集合（跨快照复用）
 */
export function collectScheduledCombatEvents(
  events: readonly CombatRecentEvent[],
  matches: (event: CombatRecentEvent) => boolean,
  handled: ReadonlySet<string>,
): ScheduledCombatEvent[] {
  const fresh = identifyFreshCombatEvents(events, matches, handled)
  if (fresh.length === 0) return []

  // 离线补算可能一次携带整段战斗的成千上万条事件：只重放距当前最近的一小段，
  // 其余历史伤害已体现在最终血条里，不必逐条补播。
  const replay = fresh.length > COMBAT_EVENT_REPLAY_LIMIT
    ? fresh.slice(-COMBAT_EVENT_REPLAY_LIMIT)
    : fresh

  let earliest = Infinity
  let latest = -Infinity
  for (const { event } of replay) {
    if (event.at < earliest) earliest = event.at
    if (event.at > latest) latest = event.at
  }
  const spanMilliseconds = Math.max(0, (latest - earliest) * 1000)
  const scale = spanMilliseconds > COMBAT_EVENT_REPLAY_BUDGET_MS
    ? COMBAT_EVENT_REPLAY_BUDGET_MS / spanMilliseconds
    : 1

  const combos = new Map<string, number>()
  const scheduled: ScheduledCombatEvent[] = []
  for (const { event, key } of replay) {
    const comboKey = `${event.at.toFixed(2)}|${event.attackerId}|${event.targetId}`
    const comboIndex = combos.get(comboKey) ?? 0
    combos.set(comboKey, comboIndex + 1)
    const offset = Math.max(0, (event.at - earliest) * 1000 * scale)
    scheduled.push({
      event,
      key,
      delay: Math.round(offset + comboIndex * COMBAT_COMBO_STEP_MS),
      comboIndex,
    })
  }
  return scheduled
}
