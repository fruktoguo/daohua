import { memo, useEffect } from 'react'
import { useT } from '../i18n'
import { useUiStore } from '../uiStore'
import { computeTotalLogUnreadBadge, useLogUnreadStore } from '../logging/logUnreadStore'
import { GameLogPanel } from './GameLogPanel'
import { Icon } from './Icon'
import { Modal } from './Modal'

/** 竖屏固定传音入口；浮层复用 Modal，不保存聊天抽屉的开合状态。 */
export const MobileChatBubble = memo(function MobileChatBubble({ hidden = false }: { hidden?: boolean }): React.JSX.Element {
  const t = useT()
  const open = useUiStore(s => s.mobileChatOpen)
  const setOpen = useUiStore(s => s.setMobileChatOpen)
  const unread = useLogUnreadStore(s => computeTotalLogUnreadBadge(s.unreadCounts))
  useEffect(() => {
    const viewport = window.visualViewport
    const sync = () => {
      document.documentElement.style.setProperty('--chat-viewport-height', `${viewport?.height ?? window.innerHeight}px`)
      document.documentElement.style.setProperty('--chat-viewport-top', `${viewport?.offsetTop ?? 0}px`)
    }
    sync()
    window.addEventListener('resize', sync)
    viewport?.addEventListener('resize', sync)
    viewport?.addEventListener('scroll', sync)
    return () => {
      window.removeEventListener('resize', sync)
      viewport?.removeEventListener('resize', sync)
      viewport?.removeEventListener('scroll', sync)
      document.documentElement.style.removeProperty('--chat-viewport-height')
      document.documentElement.style.removeProperty('--chat-viewport-top')
    }
  }, [])
  useEffect(() => {
    if (hidden && open) setOpen(false)
  }, [hidden, open, setOpen])

  return <>
    <button type="button" className="mobile-chat-bubble" aria-label={`${t('combat.chat.openMobileChat')}${unread ? ` (${unread})` : ''}`}
      aria-haspopup="dialog" aria-expanded={open} hidden={hidden || open}
      onClick={() => setOpen(true)}>
      <Icon name="log" size={24} />
      {unread > 0 && <span className="mobile-chat-badge">{unread > 99 ? '99+' : unread}</span>}
    </button>
    {open && !hidden && <Modal open labelledBy="mobile-chat-title" onClose={() => setOpen(false)} className="mobile-chat-drawer">
      <h2 id="mobile-chat-title" className="mobile-chat-title">{t('combat.chat.openMobileChat')}</h2>
      <GameLogPanel className="mobile-chat-log-panel" expandable={false} />
    </Modal>}
  </>
})
