import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { hasMailRedDot, useMailStore } from '../game/mailStore'
import { useT } from '../i18n'
import { useUiStore } from '../uiStore'
import { FloatingTooltip } from './FloatingPopover'
import { hasOpenModalLayer, isImeComposingKeyEvent, isTopEscPopover, popEscPopover, pushEscPopover } from './Modal'

interface TopbarActionsMenuProps {
  children: ReactNode | ((expanded: boolean) => ReactNode)
}

/**
 * 顶栏右上角可展开/收起工具菜单：
 * - 横竖屏默认均收起，外部仅常驻一个方向指示切换按钮；
 * - 横屏下点击向左侧横向展开，竖屏/窄屏（orientation: portrait 或 ≤960px）下点击向正下方纵向展开；
 * - 展开后完整呈现全部顶栏工具（体力、社区外链、仙门传书与太极主题切换）；
 * - 收起态存在未读邮件或待领附件时，将红点角标上提至指示按钮右上角提示。
 */
export const TopbarActionsMenu = memo(function TopbarActionsMenu({
  children,
}: TopbarActionsMenuProps): React.JSX.Element {
  const t = useT()
  const [expanded, setExpanded] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const drawerId = useId()

  const mailSummary = useMailStore(state => state.summary)
  const mailOpen = useUiStore(state => state.mailOpen)
  const activeTab = useUiStore(state => state.activeTab)
  const prevTabRef = useRef(activeTab)
  const showMailRedDot = hasMailRedDot(mailSummary)
  const showCollapsedDot = !expanded && showMailRedDot

  // 唤起仙门传书弹窗时自动收起顶栏托盘，避免遮挡或滞留于弹窗背后
  useEffect(() => {
    if (mailOpen) {
      setExpanded(false)
    }
  }, [mailOpen])

  // 切换主界面页签（如点击体力胶囊跳转历练页）时自动收起顶栏托盘
  useEffect(() => {
    if (prevTabRef.current !== activeTab) {
      prevTabRef.current = activeTab
      setExpanded(false)
    }
  }, [activeTab])

  // 展开态支持点击容器外部与按 Esc 自动收起
  useEffect(() => {
    if (!expanded) return undefined

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (containerRef.current?.contains(target)) return
      // 忽略点击在 Portal 浮层上的事件，避免误关闭
      if (target.closest('.daohua-floating-layer')) return
      setExpanded(false)
    }

    const escToken = pushEscPopover()

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposingKeyEvent(event)) return
      // 若顶层存在模态弹层（含 Modal 与 ChatImageLightbox）或更内层浮层，交由栈顶优先响应 Esc
      if (hasOpenModalLayer() || !isTopEscPopover(escToken)) return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      setExpanded(false)
    }

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      popEscPopover(escToken)
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [expanded])

  const toggleLabel = expanded
    ? t('app.topbar.actionsCollapse')
    : showMailRedDot
      ? t('app.topbar.actionsExpandUnread')
      : t('app.topbar.actionsExpand')

  return (
    <div className={`topbar-actions${expanded ? ' is-expanded' : ''}`} ref={containerRef}>
      <div
        aria-hidden={!expanded}
        className={`topbar-actions-drawer${expanded ? ' is-expanded' : ''}`}
        id={drawerId}
        inert={!expanded}
      >
        {typeof children === 'function' ? children(expanded) : children}
      </div>
      <FloatingTooltip displayContents placement="bottom" title={toggleLabel} tone="gold">
        <button
          aria-controls={drawerId}
          aria-expanded={expanded}
          aria-label={toggleLabel}
          className={`topbar-actions-toggle${expanded ? ' is-expanded' : ''}${showCollapsedDot ? ' has-red-dot' : ''}`}
          onClick={() => setExpanded(prev => !prev)}
          type="button"
        >
          <svg
            aria-hidden="true"
            className="topbar-actions-toggle-arrow"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeLinejoin="round"
            strokeWidth="2"
            viewBox="0 0 24 24"
          >
            <polyline points="13 17 18 12 13 7" />
            <polyline points="6 17 11 12 6 7" />
          </svg>
          {showCollapsedDot && (
            <span aria-label={t('app.topbar.mailRedDotAria')} className="topbar-mail-dot" />
          )}
        </button>
      </FloatingTooltip>
    </div>
  )
})
