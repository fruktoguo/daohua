import { useSyncExternalStore } from 'react'
import { getT } from '../i18n'
import { requestJson } from '../network/apiClient'

const pending = new Map<string, string | null>()
const listeners = new Set<() => void>()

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

function writePendingAwakening(playerId: string, requestId: string | null): void {
  pending.set(playerId, requestId)
  try {
    if (requestId) window.sessionStorage.setItem(pendingKey(playerId), requestId)
    else window.sessionStorage.removeItem(pendingKey(playerId))
  } catch {
    // 存储受浏览器限制时，仍在本页面保留待查标识。
  }
  listeners.forEach(listener => listener())
}

export function rememberPendingAwakening(playerId: string, requestId: string): void {
  writePendingAwakening(playerId, requestId)
}

/** 迟到回执或异步查询只能结清匹配的那次觉醒。 */
export function finishPendingAwakening(playerId: string, requestId: string): boolean {
  if (readPendingAwakening(playerId) !== requestId) return false
  writePendingAwakening(playerId, null)
  return true
}

export function usePendingAwakening(playerId: string | null): string | null {
  return useSyncExternalStore(subscribe, () => playerId ? readPendingAwakening(playerId) : null)
}

/** 查无证据不等于未扣石；查询从不重发觉醒命令。 */
export async function queryAwakeningSettlement(playerId: string, requestId: string): Promise<boolean> {
  const result = await requestJson<{ confirmed?: unknown }>(
    `/api/v1/players/${encodeURIComponent(playerId)}/traits/awakening/${encodeURIComponent(requestId)}`,
    { cache: 'no-store' },
  )
  if (typeof result?.confirmed !== 'boolean') throw new TypeError(getT()('app.awakeningPool.receiptInvalid'))
  return result.confirmed
}
