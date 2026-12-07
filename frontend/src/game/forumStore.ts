import { create } from 'zustand'
import type { ForumSummaryDto } from '../network/protocol'

/** 道友论坛红点摘要状态（由 WS ForumSummary 推送及论坛详情/列表交互即时同步）。 */
export interface ForumStore {
  /** 本人未结帖提问中存在他人新回复的帖子数量（> 0 时亮红点） */
  unreadQuestionCount: number
  /** 应用服务端推送或响应携带的论坛红点摘要 */
  applySummary: (summary: ForumSummaryDto) => void
  /** 直接覆盖未读提问计数 */
  setUnreadQuestionCount: (count: number) => void
  /** 登出或切号时清零 */
  reset: () => void
}

export const useForumStore = create<ForumStore>(set => ({
  unreadQuestionCount: 0,
  applySummary: summary => {
    const next = Number.isFinite(summary?.unreadQuestionCount)
      ? Math.max(0, Math.floor(summary.unreadQuestionCount))
      : 0
    set(state => (state.unreadQuestionCount === next ? state : { unreadQuestionCount: next }))
  },
  setUnreadQuestionCount: count => {
    const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
    set(state => (state.unreadQuestionCount === next ? state : { unreadQuestionCount: next }))
  },
  reset: () => set({ unreadQuestionCount: 0 }),
}))
