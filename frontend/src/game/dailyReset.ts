import { fetchMailSummary, resolveApiErrorMessage } from '../network/apiClient'
import { getSessionGeneration } from '../network/sessionState'
import { useUiStore } from '../uiStore'
import {
  checkinNowSeconds, CHINA_OFFSET_SECONDS, computeMsUntilNextChinaMidnight, getChinaDayIndex,
  getNextChinaResetUnixSeconds, SECONDS_PER_DAY, useCheckinStore,
} from './checkinStore'
import { useGameStore } from './gameStore'
import { useMailStore } from './mailStore'

async function refreshMonthlyMail(signal: AbortSignal) {
  const mail = useMailStore.getState()
  if (useUiStore.getState().mailOpen) return mail.refreshList({ silent: true })

  // 同步期间若 WS、阅信或领奖已推进摘要，不用旧的零点查询覆盖它。
  const generation = getSessionGeneration()
  const current = () => !signal.aborted && generation === getSessionGeneration() && mail.summary === useMailStore.getState().summary
  try {
    const summary = await fetchMailSummary(signal)
    if (current()) mail.applySummary(summary)
  } catch (error) {
    if (current()) useMailStore.setState({ error: resolveApiErrorMessage(error, undefined, 'app.mail.loadFailed') })
  }
}

/** 服务端时间推进、零点定时器和标签页恢复只认领一次跨日，并同时处理签到和月卡。 */
export function watchDailyReset(): () => void {
  const controller = new AbortController()
  const initialDay = useCheckinStore.getState().summary?.dayIndex
    ?? getChinaDayIndex(useGameStore.getState().serverTimeUnixMilliseconds / 1000)
  let nextReset = (initialDay + 1) * SECONDS_PER_DAY - CHINA_OFFSET_SECONDS
  let timer: number | undefined
  const schedule = () => {
    window.clearTimeout(timer)
    if (document.visibilityState !== 'visible') return
    const now = checkinNowSeconds()
    if (now >= nextReset) {
      const crossed = nextReset
      nextReset = getNextChinaResetUnixSeconds(now)
      const { status, summary, refreshStatus } = useCheckinStore.getState()
      if (!summary?.isBot && (!status || status.dayIndex < getChinaDayIndex(now))) {
        void refreshStatus({ silent: true })
      }
      // 长时间挂起后，月卡可能已到期，但第一次跨过零点时仍有效。
      const expiry = status?.monthlyCardExpiresAtUnixSeconds ?? summary?.monthlyCardExpiresAtUnixSeconds
      if (expiry && expiry > crossed) void refreshMonthlyMail(controller.signal)
    }
    timer = window.setTimeout(schedule, computeMsUntilNextChinaMidnight(now))
  }
  const unsubscribe = useGameStore.subscribe((state, previous) => {
    if (state.serverTimeUnixMilliseconds !== previous.serverTimeUnixMilliseconds &&
      state.serverTimeUnixMilliseconds >= nextReset * 1000 && document.visibilityState === 'visible') schedule()
  })
  document.addEventListener('visibilitychange', schedule)
  schedule()
  return () => {
    controller.abort()
    window.clearTimeout(timer)
    document.removeEventListener('visibilitychange', schedule)
    unsubscribe()
  }
}
