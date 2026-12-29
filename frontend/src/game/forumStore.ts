import { create } from 'zustand'
import type { ForumSummaryDto } from '../network/protocol'

/** 道友论坛红点摘要状态（由 WS ForumSummary 推送及论坛详情/列表交互即时同步）。 */
export interface ForumStore {
  /** 本人未结帖提问中存在他人新回复的帖子数量（> 0 时亮红点） */
  unreadQuestionCount: number
  /** HTTP 在请求开始时取号。推送、登出和更新的响应都能使迟到的旧计数失效。 */
  beginSummaryRead: () => number
  /** WS 主动推送不带请求号，摘要即使与现有数值相同也会更新水位。 */
  applySummary: (summary: ForumSummaryDto, read?: number) => void
  /** 登出或切号时清零 */
  reset: () => void
}

export const useForumStore = create<ForumStore>(set => {
  let issued = 0
  let applied = 0
  const publish = (count: number, read = ++issued) => {
    if (read <= applied) return
    applied = read
    const next = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
    set(state => (state.unreadQuestionCount === next ? state : { unreadQuestionCount: next }))
  }
  return {
    unreadQuestionCount: 0,
    beginSummaryRead: () => ++issued,
    applySummary: (summary, read) => publish(summary.unreadQuestionCount, read),
    reset: () => publish(0),
  }
})
