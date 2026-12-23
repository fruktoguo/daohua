import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { create } from 'zustand'
import { useT } from '../i18n'

const useHint = create<{ current: { key: string; content: ReactNode } | null }>(() => ({ current: null }))
const muted = new Set<string>()

/** 同时只展示最近一次操作提醒，按提醒类别记忆“不再提示”。 */
export function showFloatingHint(category: string, content: ReactNode): void {
  const key = `daohua.hint.muted.${category}`
  if (muted.has(key)) return
  try {
    if (localStorage.getItem(key) === '1') return
  } catch {
    // 浏览器禁用存储时仍允许本页提醒和关闭。
  }
  useHint.setState({ current: { key, content } })
}

function closeHint(): void {
  useHint.setState({ current: null })
}

/** 独立于选择器生命周期，避免选中后随选择器卸载。 */
export function FloatingHint(): React.JSX.Element | null {
  const current = useHint(state => state.current)
  const t = useT()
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
    <aside className="notice floating-hint">
      <div role="status">{current.content}</div>
      <button type="button" onClick={mute}>{t('common.dontRemindAgain')}</button>
      <button type="button" onClick={closeHint}>{t('common.close')}</button>
    </aside>,
    document.body,
  )
}
