import { getSessionGeneration } from '../network/sessionState'
import { create } from 'zustand'
import { getT } from '../i18n'
import { claimDailyCheckin, fetchCheckinStatus, resolveApiErrorMessage } from '../network/apiClient'
import type { CheckinClaimResponseDto, CheckinStatusDto, CheckinSummaryDto } from '../network/protocol'
import { invalidateMemberUploadCapability } from './chatImageUploadService'
import { useGameStore } from './gameStore'

/** UTC+8 偏移秒数（与服务端 ShopDailyWindow / DailyCheckinRules 一致） */
export const CHINA_OFFSET_SECONDS = 28_800
/** 一自然日秒数 */
export const SECONDS_PER_DAY = 86_400
/** 签到奖励物品 ID（绑定功德） */
export const CHECKIN_REWARD_ITEM_ID = 'item.gongde-bound'

const DISMISSED_STORAGE_PREFIX = 'daohua.checkin.dismissed.'

const CHECKIN_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
  CHECKIN_BOT_RESTRICTED: 'app.checkin.errorBotRestricted',
}

/** 由 Unix 秒戳换算 UTC+8 自然日序号 */
export function getChinaDayIndex(unixSeconds: number): number {
  return Math.floor((unixSeconds + CHINA_OFFSET_SECONDS) / SECONDS_PER_DAY)
}

/** 倒计时和跨日调度共用最近一次服务端时刻，避免用户调整系统时间造成误刷新。 */
export function checkinNowSeconds(): number {
  const state = useGameStore.getState()
  if (!state.hasReceivedSnapshot) return Date.now() / 1000
  return (state.serverTimeUnixMilliseconds + Math.max(0, performance.now() - state.lastSyncPerformanceTime)) / 1000
}

/** 计算指定时刻在 UTC+8 自然周内的偏移索引（周一=0 .. 周日=6） */
export function getChinaDayOfWeekIndexMonday(unixSeconds: number): number {
  const utcDay = new Date((unixSeconds + CHINA_OFFSET_SECONDS) * 1000).getUTCDay()
  return (utcDay + 6) % 7
}

/** 计算指定时刻之后的下一个 UTC+8 零点 Unix 秒戳 */
export function getNextChinaResetUnixSeconds(unixSeconds: number): number {
  return (getChinaDayIndex(unixSeconds) + 1) * SECONDS_PER_DAY - CHINA_OFFSET_SECONDS
}

/** 计算距离下一个 UTC+8 零点的延迟毫秒数（附带 1.5s 缓冲，确保服务端时钟同步跨日） */
export function computeMsUntilNextChinaMidnight(serverNowUnixSeconds: number): number {
  const remainingSec = getNextChinaResetUnixSeconds(serverNowUnixSeconds) - serverNowUnixSeconds
  return Math.max(1_000, Math.ceil(remainingSec * 1000) + 1_500)
}

/** 判断入口是否应当展示「今日可签到」红点 */
export function hasCheckinRedDot(
  summary: CheckinSummaryDto | null,
  status: CheckinStatusDto | null,
): boolean {
  if (summary?.isBot) return false
  if (status) return status.canClaimToday
  if (summary) return summary.canClaimToday
  return false
}

/** 格式化剩余倒计时为 HH:MM:SS */
export function formatCountdownClock(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds))
  const hours = Math.floor(clamped / 3600)
  const minutes = Math.floor((clamped % 3600) / 60)
  const seconds = clamped % 60
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

/** 格式化月卡剩余时长（如「29天23时」「5时12分」「不足1分钟」） */
export function formatMonthlyCardRemaining(
  remainingSeconds: number,
  t: (key: string, params?: Record<string, string | number>) => string = getT(),
): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds))
  if (clamped < 60) return t('app.checkin.monthlyCardLessThanMinute')
  const days = Math.floor(clamped / 86_400)
  const hours = Math.floor((clamped % 86_400) / 3_600)
  const minutes = Math.floor((clamped % 3_600) / 60)
  if (days > 0) return t('app.checkin.monthlyCardRemainingDaysHours', { days, hours })
  if (hours > 0) return t('app.checkin.monthlyCardRemainingHoursMinutes', { hours, minutes })
  return t('app.checkin.monthlyCardRemainingMinutes', { minutes })
}

/** 道劫签运档位键集合 */
export type CheckinFortuneTier =
  | 'very_bad'
  | 'bad'
  | 'neutral'
  | 'good'
  | 'great'
  | 'transcendent_1'
  | 'transcendent_2'
  | 'transcendent_3'
  | 'transcendent_4'
  | 'perfect'

/** 规范化后端下发的签运档位（兜底 null） */
export function normalizeCheckinFortuneTier(tier: string | null | undefined): CheckinFortuneTier | null {
  switch (tier) {
    case 'very_bad':
    case 'bad':
    case 'neutral':
    case 'good':
    case 'great':
    case 'transcendent_1':
    case 'transcendent_2':
    case 'transcendent_3':
    case 'transcendent_4':
    case 'perfect':
      return tier
    default:
      return null
  }
}

/** 签运档位对应的修仙色系类别 */
export function resolveFortuneVisualTone(tier: CheckinFortuneTier | null): 'bad' | 'neutral' | 'good' | 'gold' {
  switch (tier) {
    case 'very_bad':
    case 'bad':
      return 'bad'
    case 'neutral':
      return 'neutral'
    case 'good':
    case 'great':
      return 'good'
    case 'transcendent_1':
    case 'transcendent_2':
    case 'transcendent_3':
    case 'transcendent_4':
    case 'perfect':
      return 'gold'
    default:
      return 'neutral'
  }
}

function dismissedStorageKey(playerId: string | null): string | null {
  if (!playerId) return null
  return `${DISMISSED_STORAGE_PREFIX}${playerId}`
}

/** 读取指定玩家上次在本地主动关闭签到自动弹窗的 UTC+8 自然日序号 */
export function readDismissedCheckinDay(playerId: string | null): number | null {
  const key = dismissedStorageKey(playerId)
  if (!key || typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(key)
    if (!raw) return null
    const parsed = Number.parseInt(raw, 10)
    return Number.isFinite(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 记录指定玩家已在今日主动关闭自动弹窗，本日后续刷新不再打扰，次日/过零点自动恢复 */
export function writeDismissedCheckinDay(playerId: string | null, dayIndex: number): void {
  const key = dismissedStorageKey(playerId)
  if (!key || typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, String(dayIndex))
  } catch {
    // 隐私模式或存储满时忽略，至少保留内存态记忆
  }
}

function summaryFromStatus(status: CheckinStatusDto): CheckinSummaryDto {
  return {
    canClaimToday: status.canClaimToday,
    todayDate: status.todayDate,
    dayIndex: status.dayIndex,
    streakDays: status.streakDays,
    totalDays: status.totalDays,
    lastRewardMerit: status.lastRewardMerit,
    isBot: false,
    monthlyCardExpiresAtUnixSeconds: status.monthlyCardExpiresAtUnixSeconds ?? null,
    monthlyCardFreeAvatarAvailable: Boolean(status.monthlyCardFreeAvatarAvailable),
  }
}

export interface CheckinStore {
  /** WS 握手下发的轻量签到摘要 */
  summary: CheckinSummaryDto | null
  /** 完整每日签到状态（打开弹窗或跨日刷新时拉取） */
  status: CheckinStatusDto | null
  /** 状态拉取中 */
  loading: boolean
  /** 领奖提交中 */
  claiming: boolean
  /** 最近一次错误消息 */
  error: string | null
  /** 本次刚签到成功的回执（用于在弹窗内高亮反馈） */
  lastClaimResult: CheckinClaimResponseDto | null
  /** 当前会话/本地已关闭自动弹窗的自然日序号 */
  dismissedDayIndex: number | null

  /** 应用 WS Hello 握手下发的签到摘要 */
  applySummary: (summary: CheckinSummaryDto) => void
  /** 拉取完整签到状态，并同步刷新红点摘要 */
  refreshStatus: (options?: { silent?: boolean }) => Promise<CheckinStatusDto | null>
  /** 执行签到领奖 */
  claim: () => Promise<CheckinClaimResponseDto | null>
  /** 标记当日自动弹窗已被玩家关闭 */
  markDismissedForDay: (playerId: string | null, dayIndex: number) => void
  /** 清理上次领取结果高亮 */
  clearLastClaimResult: () => void
  /** 登出或重置缓存 */
  reset: () => void
}

let activeRefreshPromise: Promise<CheckinStatusDto | null> | null = null
let activeRefreshDay = 0
let checkinMutationEpoch = 0

export const useCheckinStore = create<CheckinStore>((set, get) => ({
  summary: null,
  status: null,
  loading: false,
  claiming: false,
  error: null,
  lastClaimResult: null,
  dismissedDayIndex: null,

  applySummary: summary => {
    const prevSummary = get().summary
    const prevStatus = get().status
    // 同一自然日领取不可逆。较早查询的摘要迟到时不能把已领状态改回可领。
    if (prevSummary && (summary.dayIndex < prevSummary.dayIndex ||
      (summary.dayIndex === prevSummary.dayIndex && !prevSummary.isBot &&
        !prevSummary.canClaimToday && summary.canClaimToday))) return
    if ((prevSummary?.monthlyCardExpiresAtUnixSeconds ?? null) !== (summary.monthlyCardExpiresAtUnixSeconds ?? null)) {
      invalidateMemberUploadCapability()
    }
    const stale = prevStatus !== null && (prevStatus.dayIndex !== summary.dayIndex ||
      prevStatus.canClaimToday !== summary.canClaimToday || prevStatus.totalDays !== summary.totalDays)
    set({
      summary,
      ...(stale
        ? { status: null, lastClaimResult: null }
        : prevStatus !== null
          ? {
              status: {
                ...prevStatus,
                monthlyCardExpiresAtUnixSeconds: summary.monthlyCardExpiresAtUnixSeconds ?? null,
                monthlyCardFreeAvatarAvailable: Boolean(summary.monthlyCardFreeAvatarAvailable),
              },
            }
          : {}),
    })
  },

  refreshStatus: async options => {
    if (!options?.silent) {
      set({ loading: true, error: null })
    }
    const day = getChinaDayIndex(checkinNowSeconds())
    if (activeRefreshPromise && activeRefreshDay === day) return activeRefreshPromise
    activeRefreshDay = day
    const generation = getSessionGeneration()
    const mutationEpoch = checkinMutationEpoch
    const promise = (async () => {
      try {
        const status = await fetchCheckinStatus()
        if (generation !== getSessionGeneration() || mutationEpoch !== checkinMutationEpoch || day !== activeRefreshDay) return null
        const latest = get().summary
        if (latest && (status.dayIndex < latest.dayIndex ||
          (status.dayIndex === latest.dayIndex && !latest.canClaimToday && status.canClaimToday))) {
          set({ loading: false })
          return null
        }
        const prevDay = get().status?.dayIndex
        set({
          status,
          summary: summaryFromStatus(status),
          loading: false,
          error: null,
          ...(prevDay !== undefined && prevDay !== status.dayIndex ? { lastClaimResult: null } : {}),
        })
        return status
      } catch (err) {
        if (generation !== getSessionGeneration() || mutationEpoch !== checkinMutationEpoch || day !== activeRefreshDay) return null
        const message = resolveApiErrorMessage(err, CHECKIN_ERROR_CODE_MAP, 'app.checkin.loadFailed')
        set({ loading: false, error: message })
        return null
      }
    })().finally(() => {
      if (activeRefreshPromise === promise) activeRefreshPromise = null
    })
    activeRefreshPromise = promise
    return promise
  },

  claim: async () => {
    if (get().claiming) return null
    const generation = getSessionGeneration()
    checkinMutationEpoch += 1
    activeRefreshPromise = null
    const claimEpoch = checkinMutationEpoch
    set({ claiming: true, loading: false, error: null })
    try {
      const result = await claimDailyCheckin()
      if (generation !== getSessionGeneration() || claimEpoch !== checkinMutationEpoch) return null
      checkinMutationEpoch += 1
      set({
        claiming: false,
        loading: false,
        status: result.status,
        summary: summaryFromStatus(result.status),
        lastClaimResult: result.claimed ? result : get().lastClaimResult,
      })
      if (result.claimed) {
        useGameStore.getState().setNotice(
          getT()('app.checkin.claimSuccessNotice', { amount: result.rewardMerit }),
        )
      }
      return result
    } catch (err) {
      if (generation !== getSessionGeneration() || claimEpoch !== checkinMutationEpoch) return null
      const message = resolveApiErrorMessage(err, CHECKIN_ERROR_CODE_MAP, 'app.checkin.claimFailed')
      set({ claiming: false, loading: false, error: message })
      useGameStore.getState().setNotice(message)
      return null
    }
  },

  markDismissedForDay: (playerId, dayIndex) => {
    writeDismissedCheckinDay(playerId, dayIndex)
    set({ dismissedDayIndex: dayIndex })
  },

  clearLastClaimResult: () => set({ lastClaimResult: null }),

  reset: () => {
    checkinMutationEpoch += 1
    activeRefreshPromise = null
    set({
      summary: null,
      status: null,
      loading: false,
      claiming: false,
      error: null,
      lastClaimResult: null,
      dismissedDayIndex: null,
    })
  },
}))
