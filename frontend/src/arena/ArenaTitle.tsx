import { useEffect } from 'react'
import { create } from 'zustand'
import { requestJson } from '../network/apiClient'

// 仅全服现任冠军，每个画面共用一份，不为每条聊天或每行排名发请求。
const useTitles = create<Record<string, string[]>>(() => ({}))

export function useArenaTitles(online: boolean) {
  useEffect(() => {
    if (!online) return
    const controller = new AbortController()
    async function update() {
      if (document.hidden) return
      try {
        const result = await requestJson<Record<string, string[]>>('/api/v1/arena/titles', { signal: controller.signal })
        if (!controller.signal.aborted) useTitles.setState(result, true)
      } catch {
        // 称号不可用时不显示旧冠军，赛事中心单独显示错误与重试入口。
        if (!controller.signal.aborted) useTitles.setState({}, true)
      }
    }
    void update()
    const timer = window.setInterval(update, 60000)
    document.addEventListener('visibilitychange', update)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
      useTitles.setState({}, true)
    }
  }, [online])
}

export function ArenaTitle({ id }: { id?: string | null }) {
  const title = useTitles(state => id ? state[id]?.[0] : undefined)
  return title ? <span className="jindan-title-badge" title={title}>{title}</span> : null
}
