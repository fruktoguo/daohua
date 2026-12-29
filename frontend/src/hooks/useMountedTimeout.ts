import { useCallback, useEffect, useRef } from 'react'

/**
 * 卸载安全的定时器调度：返回的调度函数行为与 window.setTimeout 等价，
 * 组件卸载时自动清理全部在途定时器，避免卸载后回调触发 setState 或外部副作用。
 */
export function useMountedTimeout(): (callback: () => void, delayMs: number) => void {
  const timersRef = useRef<Set<number> | null>(null)
  useEffect(() => {
    const timers = new Set<number>()
    timersRef.current = timers
    return () => {
      timersRef.current = null
      for (const id of timers) window.clearTimeout(id)
    }
  }, [])
  return useCallback((callback: () => void, delayMs: number) => {
    // 权限请求或网络回执可能在卸载后才返回，此时不再接受新的调度。
    const timers = timersRef.current
    if (timers === null) return
    const id = window.setTimeout(() => {
      timers.delete(id)
      callback()
    }, delayMs)
    timers.add(id)
  }, [])
}
