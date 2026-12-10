import { create } from 'zustand'
import type { LogEvent } from '../game/types'
import type { ChatMessageDto } from '../network/protocol'

/**
 * 日志面板分组标识。
 * 综合 = 系统日志 + 好友私聊 + 队伍群聊；世界/附近/好友/宗门/队伍为传音频道；系统/战斗为服务端日志分组。
 */
export type LogGroupId = 'all' | 'world' | 'nearby' | 'system' | 'combat' | 'friend' | 'sect' | 'party'

interface LogUnreadState {
  /** 当前选中的 Tab 分组 */
  activeGroup: LogGroupId
  /** 日志面板当前是否处于可见挂载态（桌面端常驻为 true；移动端仅 activeTab === 'log' 时为 true） */
  panelVisible: boolean
  /** 各分组未读计数（combat 战斗恒为 0） */
  unreadCounts: Record<LogGroupId, number>
  /** 综合（all）未读计数中来自系统日志（system）的份额，用于综合与系统同源互消而保留未读传音计数 */
  systemUnreadInAll: number
  /** 综合（all）未读计数中来自好友私聊（friend）的份额 */
  friendUnreadInAll: number
  /** 综合（all）未读计数中来自队伍群聊（party）的份额 */
  partyUnreadInAll: number
  /** 切换当前选中的 Tab 并自动清零该分组未读 */
  setActiveGroup: (group: LogGroupId) => void
  /** 同步日志面板可见性；从隐藏切回可见时自动消化当前激活分组的未读 */
  setPanelVisible: (visible: boolean) => void
  /** 收到新消息时增加未读（combat 恒不增加） */
  incrementUnread: (group: LogGroupId, delta?: number) => void
  /** 记录综合未读中新增的系统日志份额 */
  addSystemUnreadInAll: (delta: number) => void
  /** 记录综合未读中新增的好友私聊份额 */
  addFriendUnreadInAll: (delta: number) => void
  /** 记录综合未读中新增的队伍群聊份额 */
  addPartyUnreadInAll: (delta: number) => void
  /** 清零指定分组未读 */
  clearUnread: (group: LogGroupId) => void
  /** 清空所有未读（登出或切换角色时） */
  resetAll: () => void
}

const initialUnreadCounts: Record<LogGroupId, number> = {
  all: 0,
  world: 0,
  nearby: 0,
  system: 0,
  combat: 0,
  friend: 0,
  sect: 0,
  party: 0,
}

function buildMarkGroupReadPatch(
  state: Pick<LogUnreadState, 'unreadCounts' | 'systemUnreadInAll' | 'friendUnreadInAll' | 'partyUnreadInAll'>,
  group: LogGroupId,
): Partial<LogUnreadState> {
  if (group === 'all') {
    return {
      systemUnreadInAll: 0,
      friendUnreadInAll: 0,
      partyUnreadInAll: 0,
      unreadCounts: {
        ...state.unreadCounts,
        all: 0,
        system: 0,
      },
    }
  }
  if (group === 'system') {
    return {
      systemUnreadInAll: 0,
      unreadCounts: {
        ...state.unreadCounts,
        system: 0,
        all: Math.max(0, (state.unreadCounts.all ?? 0) - state.systemUnreadInAll),
      },
    }
  }
  if (group === 'friend') {
    return {
      friendUnreadInAll: 0,
      unreadCounts: {
        ...state.unreadCounts,
        friend: 0,
        all: Math.max(0, (state.unreadCounts.all ?? 0) - state.friendUnreadInAll),
      },
    }
  }
  if (group === 'party') {
    return {
      partyUnreadInAll: 0,
      unreadCounts: {
        ...state.unreadCounts,
        party: 0,
        all: Math.max(0, (state.unreadCounts.all ?? 0) - state.partyUnreadInAll),
      },
    }
  }
  return {
    unreadCounts: {
      ...state.unreadCounts,
      [group]: 0,
    },
  }
}

/**
 * 计算底部导航「更多 -> 日志」汇总未读角标：
 * 综合（all）已精确承载未在综合或各自分项中读过的 system/friend/party 未读份额，
 * 加上三个独立频道（world/nearby/sect），阅读综合后不会因分项残留导致底部角标卡死。
 */
export function computeTotalLogUnreadBadge(unreadCounts: Readonly<Record<LogGroupId, number>>): number {
  return (
    (unreadCounts.world ?? 0)
    + (unreadCounts.nearby ?? 0)
    + (unreadCounts.sect ?? 0)
    + (unreadCounts.all ?? 0)
  )
}

export const useLogUnreadStore = create<LogUnreadState>((set, get) => ({
  activeGroup: 'all',
  panelVisible: true,
  unreadCounts: { ...initialUnreadCounts },
  systemUnreadInAll: 0,
  friendUnreadInAll: 0,
  partyUnreadInAll: 0,
  setActiveGroup: (group: LogGroupId) => {
    set(state => {
      if (!state.panelVisible) {
        return { activeGroup: group }
      }
      return {
        activeGroup: group,
        ...buildMarkGroupReadPatch(state, group),
      }
    })
  },
  setPanelVisible: (visible: boolean) => {
    set(state => {
      if (state.panelVisible === visible) return state
      if (visible) {
        return {
          panelVisible: true,
          ...buildMarkGroupReadPatch(state, state.activeGroup),
        }
      }
      return { panelVisible: false }
    })
  },
  incrementUnread: (group: LogGroupId, delta = 1) => {
    if (group === 'combat' || delta <= 0) return // 战斗严格不计未读
    const state = get()
    if (state.panelVisible && state.activeGroup === group) return // 面板可见且正处于该分组，不需要增加未读
    set(s => ({
      unreadCounts: {
        ...s.unreadCounts,
        [group]: (s.unreadCounts[group] ?? 0) + delta,
      },
    }))
  },
  addSystemUnreadInAll: (delta: number) => {
    if (delta <= 0) return
    set(s => ({ systemUnreadInAll: s.systemUnreadInAll + delta }))
  },
  addFriendUnreadInAll: (delta: number) => {
    if (delta <= 0) return
    set(s => ({ friendUnreadInAll: s.friendUnreadInAll + delta }))
  },
  addPartyUnreadInAll: (delta: number) => {
    if (delta <= 0) return
    set(s => ({ partyUnreadInAll: s.partyUnreadInAll + delta }))
  },
  clearUnread: (group: LogGroupId) => {
    set(state => buildMarkGroupReadPatch(state, group))
  },
  resetAll: () => {
    set(state => ({
      activeGroup: 'all',
      panelVisible: state.panelVisible,
      unreadCounts: { ...initialUnreadCounts },
      systemUnreadInAll: 0,
      friendUnreadInAll: 0,
      partyUnreadInAll: 0,
    }))
  },
}))

/**
 * 收到实时传音消息时推进未读
 */
export function notifyIncomingChatMessage(dto: ChatMessageDto, currentUserId?: string | null): void {
  // 自己发送的消息不计未读
  if (currentUserId && dto.senderId === currentUserId) return
  const store = useLogUnreadStore.getState()
  const channel = dto.channel
  const viewingAll = store.panelVisible && store.activeGroup === 'all'
  if (channel === 'world') {
    store.incrementUnread('world', 1)
  } else if (channel === 'nearby') {
    store.incrementUnread('nearby', 1)
  } else if (channel === 'party') {
    if (!(store.panelVisible && store.activeGroup === 'party')) {
      store.incrementUnread('party', 1)
      if (!viewingAll) {
        store.incrementUnread('all', 1)
        store.addPartyUnreadInAll(1)
      }
    }
  } else if (channel === 'friend') {
    if (!(store.panelVisible && store.activeGroup === 'friend')) {
      store.incrementUnread('friend', 1)
      if (!viewingAll) {
        store.incrementUnread('all', 1)
        store.addFriendUnreadInAll(1)
      }
    }
  } else if (channel === 'sect') {
    store.incrementUnread('sect', 1)
  }
}

/**
 * 收到服务端推送日志事件批次时推进未读（仅 system，combat 严格排除）
 */
export function notifyIncomingLogEvents(events: readonly LogEvent[]): void {
  let systemCount = 0
  for (const event of events) {
    const channel = event.channel ?? 'system'
    if (channel === 'system') {
      systemCount += event.count ?? 1
    }
  }
  if (systemCount > 0) {
    const store = useLogUnreadStore.getState()
    // 综合与系统展示同一套系统日志流：仅当日志面板当前可见且正停留在任一分组时才视为实时已读。
    if (store.panelVisible && (store.activeGroup === 'all' || store.activeGroup === 'system')) return
    store.incrementUnread('system', systemCount)
    store.incrementUnread('all', systemCount)
    store.addSystemUnreadInAll(systemCount)
  }
}
