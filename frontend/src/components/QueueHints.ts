import { getT } from '../i18n'
import { resolveLocalizedEntityName } from '../game/entityNames'
import { useGameStore } from '../game/gameStore'
import type { QueueState, WorldState } from '../game/types'
import { resolveQueueActionName } from '../game/ids'
import { movedBlocker, queueRisk } from '../game/operationHints'
import { showFloatingHint } from './FloatingHint'

interface QueueActor {
  queue: QueueState
  world: WorldState
}

interface QueueEdit {
  yuanshen?: boolean
  actionId?: string
  priority?: boolean
  repeatCount?: number
  anchorNodeId?: string
  actionInstanceId?: string
  direction?: number
  loopEnabled?: boolean
}

/** 在发出操作时读取旧顺序，只在该操作成功回执后提示，无快照订阅。 */
export function prepareQueueHint(command: string, edit: QueueEdit) {
  const state = useGameStore.getState()
  const location: WorldState & { yuanshen?: QueueActor } = state.world
  const unit = edit.yuanshen ? location.yuanshen : state
  if (!unit) return
  const { queue, world } = unit
  const t = getT()
  const anchor = (id?: string) => {
    const selector = edit.yuanshen ? '.yuanshen-queue' : '.queue-center'
    const root = document.querySelector<HTMLElement>(selector)
    if (!root) return null
    const point = id && Array.from(root.querySelectorAll<HTMLElement>(`[data-repeat-id="${CSS.escape(id)}"]`)).reverse()
      .find(el => el.getClientRects().length > 0)
    return point || root.querySelector<HTMLElement>('.qc-expand, .yuanshen-row') || root
  }
  const blocker = command === 'queue.move' && edit.actionInstanceId && edit.direction
    ? movedBlocker(queue, edit.actionInstanceId, edit.direction)
    : edit.loopEnabled ? queue.entries.find(entry => entry.remainingRepeats < 0 && !entry.participation) : undefined
  if (blocker) {
    const name = resolveQueueActionName(blocker, state.actions, world, state.maps)
    const content = edit.loopEnabled || queue.loopEnabled ? t('hints.loop', { name }) : t('hints.blocked', { name })
    return () => showFloatingHint('infiniteQueueBlocking', content, anchor(blocker.entryId))
  }
  if (command !== 'action.enqueue' || !edit.actionId) return
  const actionId = edit.actionId
  const definition = state.actions.find(a => a.id === actionId)
  const risk = queueRisk(queue, { ...edit, actionId }, world.anchorNodeId ?? world.nodeId, definition)
  if (!risk) return
  if (risk.kind === 'paused') return () => showFloatingHint('pausedQueue', t('hints.paused'), anchor(), 'info')
  if (risk.kind === 'remote') {
    const node = state.maps.flatMap(map => map.nodes).find(n => n.nodeId === edit.anchorNodeId)
    const name = resolveLocalizedEntityName(t, 'location', edit.anchorNodeId!, node?.name)
    return () => showFloatingHint('remoteQueue', t('hints.remote', { name }), anchor())
  }
  const name = resolveQueueActionName(risk.blocker ?? { actionId, actionName: definition?.name ?? '' }, state.actions, world, state.maps)
  const content = risk.kind === 'loop' ? t('hints.loop', { name }) : t('hints.blocked', { name })
  return () => showFloatingHint('infiniteQueueBlocking', content, anchor(risk.blocker?.entryId))
}
