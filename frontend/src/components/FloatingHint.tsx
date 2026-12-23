import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useT } from '../i18n'
import { computeSafeFloatingPosition } from './floatingPosition'

type Tone = 'info' | 'warning' | 'danger'
type Hint = { key: string; content: ReactNode; anchor: HTMLElement | null; tone: Tone }
const prefix = 'daohua.hint.muted.'
const useHint = create<{ current: Hint | null }>(() => ({ current: null }))
const muted = new Set<string>()

/** 同时只展示最近一次操作提醒，按提醒类别记忆“不再提示”。 */
export function showFloatingHint(category: string, content: ReactNode, anchor: HTMLElement | null = null, tone: Tone = 'warning'): boolean {
  const key = prefix + category
  if (muted.has(key)) return false
  try {
    if (localStorage.getItem(key) === '1') return false
  } catch {
    // 浏览器禁用存储时仍允许本页提醒和关闭。
  }
  useHint.setState({ current: { key, content, anchor, tone } })
  return true
}

export function resetFloatingHints(): boolean {
  muted.clear()
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(prefix)) localStorage.removeItem(key)
    }
    return true
  } catch {
    return false
  }
}

export function dismissFloatingHint(anchor: HTMLElement): void {
  const current = useHint.getState().current
  if (current?.anchor && anchor.contains(current.anchor)) closeHint()
}

function closeHint(): void {
  useHint.setState({ current: null })
}

/** 独立于选择器生命周期，避免选中后随选择器卸载。 */
export function FloatingHint(): React.JSX.Element | null {
  const current = useHint(state => state.current)
  const t = useT()
  const ref = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const anchor = current?.anchor
    const hint = ref.current
    if (!anchor || !hint) return

    const position = () => {
      const rect = anchor.getBoundingClientRect()
      if (!rect.width || !rect.height) {
        closeHint()
        return
      }
      const { left, top, actualPlacement } = computeSafeFloatingPosition(rect, {
        width: hint.offsetWidth, height: hint.offsetHeight,
      }, 'top', { gap: 12, minScale: 1 })
      hint.dataset.side = actualPlacement
      hint.style.left = `${left}px`
      hint.style.top = `${top}px`
      // 靠近视口边缘时卡片会平移，箭头仍指向槽位中心。
      hint.style.setProperty('--hint-arrow-x', `${rect.left + rect.width / 2 - left - hint.clientLeft}px`)
    }
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) position()
    }
    position()
    const resize = new ResizeObserver(position)
    resize.observe(anchor)
    resize.observe(hint)
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting && useHint.getState().current === current) closeHint()
    })
    visibility.observe(anchor)
    window.addEventListener('scroll', scroll, true)
    window.addEventListener('resize', position)
    return () => {
      resize.disconnect()
      visibility.disconnect()
      window.removeEventListener('scroll', scroll, true)
      window.removeEventListener('resize', position)
    }
  }, [current])
  if (!current) return null
  const mute = () => {
    muted.add(current.key)
    try {
      localStorage.setItem(current.key, '1')
    } catch {
      // 写入受限时仅在本页记忆。
    }
    closeHint()
  }
  return createPortal(
    <aside data-tone={current.tone} key={current.anchor ? 'anchor' : 'bottom'} ref={ref} className={`notice floating-hint${current.anchor ? ' is-anchored' : ''}`}>
      <div role="status">{current.content}</div>
      <button type="button" onClick={mute}>{t('common.dontRemindAgain')}</button>
      <button type="button" onClick={closeHint}>{t('common.close')}</button>
    </aside>,
    document.body,
  )
}
