import { memo, useEffect, useMemo, useReducer, type ReactElement } from 'react'
import { useGameStore } from '../game/gameStore'
import { resolvePlayerPresenceStatus, type PlayerPresenceFields } from '../game/presence'
import { useT } from '../i18n'

/** 估算当前服务端 Unix 毫秒：快照权威时间 + 距最近一次同步的本地流逝。 */
function estimateServerNowUnixMilliseconds(): number {
  const state = useGameStore.getState()
  if (Number.isFinite(state.serverTimeUnixMilliseconds) && Number.isFinite(state.lastSyncPerformanceTime)) {
    return state.serverTimeUnixMilliseconds + Math.max(0, performance.now() - state.lastSyncPerformanceTime)
  }
  return Date.now()
}

/**
 * 玩家三态存在感徽标：在线 / 挂机中 / 离线。
 * 挂机截止时间由服务端下发；到达边界时组件只翻转自身，不触发列表整体重渲染。
 */
export const PresenceBadge = memo(function PresenceBadge(fields: PlayerPresenceFields): ReactElement {
  const t = useT()
  const [transitionTick, bumpTransitionTick] = useReducer(value => value + 1, 0)
  const status = useMemo(
    () => resolvePlayerPresenceStatus(fields, estimateServerNowUnixMilliseconds()),
    // transitionTick 用于截止时间到达后的本地翻转。
    [fields.online, fields.presenceStatus, fields.offlineIdleDeadlineUnixMilliseconds, transitionTick],
  )

  useEffect(() => {
    const deadline = fields.offlineIdleDeadlineUnixMilliseconds
    if (status !== 'idle' || typeof deadline !== 'number' || !Number.isFinite(deadline)) return undefined
    const remaining = deadline - estimateServerNowUnixMilliseconds()
    if (remaining <= 0) {
      bumpTransitionTick()
      return undefined
    }
    const timer = window.setTimeout(bumpTransitionTick, Math.min(2_147_000_000, Math.ceil(remaining) + 50))
    return () => window.clearTimeout(timer)
  }, [fields.offlineIdleDeadlineUnixMilliseconds, status])

  const label = status === 'online' ? t('social.online') : status === 'idle' ? t('social.idle') : t('social.offline')
  return <span className={`chat-presence chat-presence--${status}`}>{label}</span>
})
