import { useSyncExternalStore } from 'react'
import { getT } from '../i18n'
import { requestJson } from '../network/apiClient'

const pending = new Map<string, string | null>()
const listeners = new Set<() => void>()
const activeInFlight = new Set<string>()
const settlementQueriesInFlight = new Map<string, Promise<boolean>>()

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function pendingKey(playerId: string): string {
  return `daohua:trait-awakening:${playerId}`
}

/** 只保留待查请求的标识；切换角色不复用，重开弹窗或刷新后不误发新的消费。 */
function readPendingAwakening(playerId: string): string | null {
  if (pending.has(playerId)) return pending.get(playerId) ?? null
  let requestId: string | null = null
  try {
    requestId = window.sessionStorage.getItem(pendingKey(playerId))
  } catch {
    // 存储受浏览器限制时，仍在本页面保留待查标识。
  }
  pending.set(playerId, requestId)
  return requestId
}

function writePendingAwakening(playerId: string, requestId: string | null, notifyListeners = true): void {
  pending.set(playerId, requestId)
  try {
    if (requestId) window.sessionStorage.setItem(pendingKey(playerId), requestId)
    else window.sessionStorage.removeItem(pendingKey(playerId))
  } catch {
    // 存储受浏览器限制时，仍在本页面保留待查标识。
  }
  if (notifyListeners) listeners.forEach(listener => listener())
}

export function rememberPendingAwakening(playerId: string, requestId: string, inFlight = true): void {
  const key = `${playerId}:${requestId}`
  if (inFlight) activeInFlight.add(key)
  writePendingAwakening(playerId, requestId, !inFlight)
}

/** 在途命令超时、断线或回执不明时升级为「待查态」，通知常驻储物袋露出补查按钮。 */
export function markPendingAwakeningUncertain(playerId: string, requestId?: string): void {
  const id = requestId ?? readPendingAwakening(playerId)
  if (!id) return
  if (activeInFlight.delete(`${playerId}:${id}`)) {
    listeners.forEach(listener => listener())
  }
}

/** 迟到回执或异步查询只能结清匹配的那次觉醒。 */
export function finishPendingAwakening(playerId: string, requestId: string): boolean {
  if (readPendingAwakening(playerId) !== requestId) return false
  activeInFlight.delete(`${playerId}:${requestId}`)
  writePendingAwakening(playerId, null)
  return true
}

export function usePendingAwakening(playerId: string | null): string | null {
  return useSyncExternalStore(subscribe, () => playerId ? readPendingAwakening(playerId) : null)
}

/** 常驻储物袋专用：忽略正常几十毫秒在途窗口，仅在刷新恢复或异常不明时展示补查按钮，避免每次抽卡顶栏闪跳。 */
export function useUncertainAwakening(playerId: string | null): string | null {
  return useSyncExternalStore(subscribe, () => {
    if (!playerId) return null
    const requestId = readPendingAwakening(playerId)
    if (!requestId) return null
    return activeInFlight.has(`${playerId}:${requestId}`) ? null : requestId
  })
}

/** 查无证据不等于未扣石；查询从不重发觉醒命令。 */
export async function queryAwakeningSettlement(playerId: string, requestId: string): Promise<boolean> {
  const key = `${playerId}:${requestId}`
  const existing = settlementQueriesInFlight.get(key)
  if (existing) return existing
  const promise = requestJson<{ confirmed?: unknown }>(
    `/api/v1/players/${encodeURIComponent(playerId)}/traits/awakening/${encodeURIComponent(requestId)}`,
    { cache: 'no-store' },
  ).then(result => {
    if (typeof result?.confirmed !== 'boolean') throw new TypeError(getT()('app.awakeningPool.receiptInvalid'))
    return result.confirmed
  }).finally(() => {
    settlementQueriesInFlight.delete(key)
  })
  settlementQueriesInFlight.set(key, promise)
  return promise
}
