import { create } from 'zustand'
import { requestJson, resolveApiErrorMessage } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import { useGameStore } from './gameStore'
import type { DongfuStateDto } from '../network/protocol'

let refreshSeq = 0
let pendingVisibleSeq = 0
let refreshAbortController: AbortController | null = null

/** 合并轮询不得覆盖更晚发起的洞府命令回读，或登录后已重置的状态。 */
export function captureDongfuReceiver(): (dongfu: DongfuStateDto['dongfu']) => void {
  const seq = refreshSeq
  return dongfu => {
    if (refreshSeq !== seq || refreshAbortController) return
    useDongfuStore.setState({ dongfu, error: '' })
    useGameStore.getState().syncDongfuResidence(dongfu)
  }
}

/** 个人洞府读投影独立于角色快照，命令仍经权威 WebSocket 命令通道提交。 */
export const useDongfuStore = create<DongfuStateDto & {
  loading: boolean
  pending: boolean
  error: string
  refresh: (options?: { silent?: boolean; poll?: boolean }) => Promise<void>
  act: (action: 'create' | 'relocate' | 'rename', payload?: Record<string, unknown>) => void
  reset: () => void
}>((set, get) => ({
  dongfu: null,
  loading: false,
  pending: false,
  error: '',
  refresh: async (options) => {
    if (options?.poll && refreshAbortController) return
    const playerId = useGameStore.getState().playerId
    const sessionGen = getSessionGeneration()
    const seq = ++refreshSeq
    const showLoading = !options?.silent
    refreshAbortController?.abort()
    const controller = new AbortController()
    refreshAbortController = controller
    if (showLoading) {
      pendingVisibleSeq = seq
      set({ loading: true })
    }
    try {
      const state = await requestJson<DongfuStateDto>('/api/v1/dongfu', { signal: controller.signal })
      if (controller.signal.aborted || seq !== refreshSeq || sessionGen !== getSessionGeneration()) return
      if (playerId !== useGameStore.getState().playerId || useGameStore.getState().connection !== 'online') return
      set({ dongfu: state.dongfu ?? null, error: '' })
      useGameStore.getState().syncDongfuResidence(state.dongfu ?? null)
    } catch (error) {
      if (controller.signal.aborted) return
      if (seq === refreshSeq && sessionGen === getSessionGeneration() && playerId === useGameStore.getState().playerId) {
        set({ error: resolveApiErrorMessage(error, undefined, 'social.dongfu.loadFailed') })
      }
    } finally {
      if (refreshAbortController === controller) {
        refreshAbortController = null
      }
      if (seq === refreshSeq && (pendingVisibleSeq > 0 || get().loading)) {
        pendingVisibleSeq = 0
        set({ loading: false })
      }
    }
  },
  act: (action, payload = {}) => {
    if (get().pending) return
    if (gameClient.sendCommand(`dongfu.${action}`, payload)) set({ pending: true })
  },
  reset: () => {
    refreshSeq += 1
    pendingVisibleSeq = 0
    refreshAbortController?.abort()
    refreshAbortController = null
    set({ dongfu: null, loading: false, pending: false, error: '' })
    useGameStore.getState().syncDongfuResidence(null)
  },
}))

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('daohua:dongfu-result', () => {
    const state = useDongfuStore.getState()
    if (state.pending) useDongfuStore.setState({ pending: false })
    if (useGameStore.getState().connection === 'online') void state.refresh({ silent: true })
  })
}
