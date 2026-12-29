import { create } from 'zustand'
import { requestJson, resolveApiErrorMessage } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import { useGameStore } from './gameStore'

import type { PlayerResidencesDto, ZongmenStateDto } from '../network/protocol'
import { chatService } from '../logging/chatService'
import { captureDongfuReceiver } from './dongfuStore'

let refreshSeq = 0
let pendingVisibleSeq = 0
let refreshAbortController: AbortController | null = null

/** 宗门读投影独立于角色快照，命令仍通过现有权威命令通道提交。 */
export const useZongmenStore = create<ZongmenStateDto & {
  residence: PlayerResidencesDto['zongmen']
  detailsReady: boolean
  loading: boolean; pending: boolean; error: string; searchQuery: string
  refresh: (search?: string, options?: { silent?: boolean; poll?: boolean; residencesOnly?: boolean }) => Promise<void>
  act: (action: string, payload?: Record<string, unknown>) => void
  reset: () => void
}>((set, get) => ({
  residence: null, detailsReady: false,
  zongmen: null, directory: [], invitations: [], applications: [], loading: false, pending: false, error: '', searchQuery: '',
  refresh: async (search, options) => {
    if (options?.poll && refreshAbortController) return
    const playerId = useGameStore.getState().playerId
    const sessionGen = getSessionGeneration()
    const query = search ?? get().searchQuery
    const seq = ++refreshSeq
    const showLoading = !options?.silent
    refreshAbortController?.abort()
    const controller = new AbortController()
    refreshAbortController = controller
    if (showLoading) {
      pendingVisibleSeq = seq
    }
    if (showLoading || search !== undefined) {
      set({ ...(showLoading ? { loading: true } : {}), ...(search !== undefined ? { searchQuery: query } : {}) })
    }
    try {
      const receiveDongfu = options?.residencesOnly ? captureDongfuReceiver() : null
      const state = receiveDongfu
        ? await requestJson<PlayerResidencesDto>('/api/v1/world/residences', { signal: controller.signal })
        : await requestJson<ZongmenStateDto>(`/api/v1/zongmen?search=${encodeURIComponent(query)}`, { signal: controller.signal })
      if (controller.signal.aborted || seq !== refreshSeq || sessionGen !== getSessionGeneration()) return
      if (playerId !== useGameStore.getState().playerId || useGameStore.getState().connection !== 'online') return
      const residence = state.zongmen ?? null
      const changed = get().residence?.zongmenId !== residence?.zongmenId
      if (changed) chatService.clearChannel('sect')
      if ('directory' in state) {
        set({ ...state, residence, detailsReady: true, error: '' })
      } else {
        receiveDongfu!(state.dongfu ?? null)
        set({
          residence, invitations: state.invitations, error: '',
          ...(changed ? { zongmen: null, directory: [], applications: [], detailsReady: false } : {}),
        })
      }
      useGameStore.getState().syncZongmenResidence(residence)
    } catch (error) {
      if (controller.signal.aborted) return
      if (seq === refreshSeq && sessionGen === getSessionGeneration() && playerId === useGameStore.getState().playerId) {
        set({ error: resolveApiErrorMessage(error, undefined, 'social.zongmen.loadFailed') })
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
    if (gameClient.sendCommand(`zongmen.${action}`, payload)) set({ pending: true })
  },
  reset: () => {
    refreshSeq += 1
    pendingVisibleSeq = 0
    refreshAbortController?.abort()
    refreshAbortController = null
    set({ residence: null, detailsReady: false, zongmen: null, directory: [], invitations: [], applications: [], loading: false, pending: false, error: '', searchQuery: '' })
    useGameStore.getState().syncZongmenResidence(null)
  },
}))

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('daohua:zongmen-result', () => {
    const state = useZongmenStore.getState()
    if (state.pending) useZongmenStore.setState({ pending: false })
    if (useGameStore.getState().connection === 'online') void state.refresh()
  })
}
