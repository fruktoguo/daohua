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

export const useLogUnreadStore = create<LogUnreadState>((set, get) => ({
  activeGroup: 'all',
  unreadCounts: { ...initialUnreadCounts },
  systemUnreadInAll: 0,
  friendUnreadInAll: 0,
  partyUnreadInAll: 0,
  setActiveGroup: (group: LogGroupId) => {
    set(state => {
      // 综合包含全部系统日志与好友/队伍传音：切到综合时消去系统重复红点；切到系统/好友/队伍时从综合扣回对应份额。
      if (group === 'all') {
        return {
          activeGroup: group,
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
          activeGroup: group,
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
          activeGroup: group,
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
          activeGroup: group,
          partyUnreadInAll: 0,
          unreadCounts: {
            ...state.unreadCounts,
            party: 0,
            all: Math.max(0, (state.unreadCounts.all ?? 0) - state.partyUnreadInAll),
          },
        }
      }
      return {
        activeGroup: group,
        unreadCounts: {
          ...state.unreadCounts,
          [group]: 0,
        },
      }
    })
  },
  incrementUnread: (group: LogGroupId, delta = 1) => {
    if (group === 'combat') return // 战斗严格不计未读
    const state = get()
    if (state.activeGroup === group) return // 当前正处于该分组，不需要增加未读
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
    set(state => {
      if (group === 'all') {
        return {
          systemUnreadInAll: 0,
          friendUnreadInAll: 0,
          partyUnreadInAll: 0,
          unreadCounts: { ...state.unreadCounts, all: 0, system: 0 },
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
    })
  },
  resetAll: () => {
    set({
      activeGroup: 'all',
      unreadCounts: { ...initialUnreadCounts },
      systemUnreadInAll: 0,
      friendUnreadInAll: 0,
      partyUnreadInAll: 0,
    })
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
  if (channel === 'world') {
    store.incrementUnread('world', 1)
  } else if (channel === 'nearby') {
    store.incrementUnread('nearby', 1)
  } else if (channel === 'party') {
    if (store.activeGroup !== 'party') {
      store.incrementUnread('party', 1)
      if (store.activeGroup !== 'all') {
        store.incrementUnread('all', 1)
        store.addPartyUnreadInAll(1)
      }
    }
  } else if (channel === 'friend') {
    if (store.activeGroup !== 'friend') {
      store.incrementUnread('friend', 1)
      if (store.activeGroup !== 'all') {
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
    // 综合与系统展示同一套系统日志流：当前正停留在任一分组时均已实时可见，不制造对侧冗余红点（含刷新/重连初始在综合时的历史回放）。
    if (store.activeGroup === 'all' || store.activeGroup === 'system') return
    store.incrementUnread('system', systemCount)
    store.incrementUnread('all', systemCount)
    store.addSystemUnreadInAll(systemCount)
  }
}
