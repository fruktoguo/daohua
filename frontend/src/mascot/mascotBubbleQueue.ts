import type { MascotBroadcastBubble } from './types'

/** 同屏最多保留的活跃播报气泡数（超出时将最顶部旧气泡平滑上推并渐隐退场） */
export const MASCOT_MAX_VISIBLE_BUBBLES = 3
/** 同时允许处于渐隐上飘退场过渡态的气泡上限，防止瞬时连发造成 DOM 堆积 */
export const MASCOT_MAX_EXITING_BUBBLES = 3
/** 气泡上飘渐隐退场动画时长（毫秒，需与 mascot.css 中退场过渡保持一致） */
export const MASCOT_BUBBLE_EXIT_MS = 380

/** 入队结果：包含更新后的队列与本次因超容被推挤进入退场态的气泡 ID 列表 */
export interface EnqueueBubbleResult {
  readonly queue: readonly MascotBroadcastBubble[]
  readonly evictedIds: readonly number[]
}

/**
 * 将一条新播报气泡追加到队列末尾（紧贴看板娘侧），
 * 若活跃气泡数超出上限，则将最旧（位于栈顶）的活跃气泡标记为 `exiting`，
 * 触发平滑向上推挤与渐隐退场动画。
 */
export function enqueueBroadcastBubble(
  queue: readonly MascotBroadcastBubble[],
  incoming: Omit<MascotBroadcastBubble, 'phase'>,
  maxVisible = MASCOT_MAX_VISIBLE_BUBBLES,
  maxExiting = MASCOT_MAX_EXITING_BUBBLES,
): EnqueueBubbleResult {
  const next: MascotBroadcastBubble[] = [...queue, { ...incoming, phase: 'active' }]
  const evictedIds: number[] = []

  let activeCount = 0
  for (const item of next) {
    if (item.phase === 'active') activeCount += 1
  }

  for (let i = 0; i < next.length && activeCount > maxVisible; i += 1) {
    if (next[i].phase === 'active') {
      next[i] = { ...next[i], phase: 'exiting' }
      evictedIds.push(next[i].id)
      activeCount -= 1
    }
  }

  let exitingCount = 0
  for (const item of next) {
    if (item.phase === 'exiting') exitingCount += 1
  }

  if (exitingCount > maxExiting) {
    let toDrop = exitingCount - maxExiting
    const trimmed: MascotBroadcastBubble[] = []
    for (const item of next) {
      if (item.phase === 'exiting' && toDrop > 0) {
        toDrop -= 1
        continue
      }
      trimmed.push(item)
    }
    return { queue: trimmed, evictedIds }
  }

  return { queue: next, evictedIds }
}

/** 将指定气泡标记为退场渐隐态；若不存在或已处于退场态则保持引用不变。 */
export function markBubbleExiting(
  queue: readonly MascotBroadcastBubble[],
  id: number,
): { readonly queue: readonly MascotBroadcastBubble[]; readonly changed: boolean } {
  let changed = false
  const next = queue.map(item => {
    if (item.id === id && item.phase !== 'exiting') {
      changed = true
      return { ...item, phase: 'exiting' as const }
    }
    return item
  })
  return { queue: changed ? next : queue, changed }
}

/** 从队列中彻底移除已完成渐隐退场的指定气泡。 */
export function removeBubbleById(
  queue: readonly MascotBroadcastBubble[],
  id: number,
): readonly MascotBroadcastBubble[] {
  const next = queue.filter(item => item.id !== id)
  return next.length === queue.length ? queue : next
}

/**
 * 计算队列中每条气泡的视觉新鲜度层级（ageRank）：
 * - 最新一条活跃气泡为 `0`（100% 清晰、带指向少女的玉尾尖）；
 * - 往栈顶推挤的次旧气泡依次为 `1`、`2`（柔和缩放与渐淡透视）；
 * - 正在退场的气泡固定为 `maxVisible`。
 */
export function computeBubbleAgeRanks(
  queue: readonly MascotBroadcastBubble[],
  maxVisible = MASCOT_MAX_VISIBLE_BUBBLES,
): ReadonlyMap<number, number> {
  const ranks = new Map<number, number>()
  let activeRank = 0
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const item = queue[i]
    if (item.phase === 'active') {
      ranks.set(item.id, activeRank)
      activeRank += 1
    } else {
      ranks.set(item.id, maxVisible)
    }
  }
  return ranks
}

/** 根据播报文案字数估算自然朗读口型持续时长（1.4s ~ 3.4s）。 */
export function estimateSpeakDurationSec(text: string): number {
  const trimmedLen = text.trim().length
  return Math.min(3.4, Math.max(1.4, Number((0.95 + trimmedLen * 0.08).toFixed(2))))
}
