import { useEffect, useId, useRef } from 'react'
import { useT } from '../i18n'
import { hasOpenEscPopover, isImeComposingKeyEvent, isTopModalLayer, Modal } from './Modal'

/**
 * 二次确认通用对话框 Props
 */
interface ConfirmDialogProps {
  /** 弹窗是否开启 */
  open: boolean
  /** 确认框标题 */
  title: string
  /** 确认框内容描述文字 */
  description: string
  /** 确认按钮文案（默认 common.confirm） */
  confirmLabel?: string
  /** 取消按钮文案（默认 common.cancel） */
  cancelLabel?: string
  /** 是否为危险操作（如登出、销毁资产，启用红色警示样式） */
  danger?: boolean
  /** 点击确认后的回调（回调返回后组件自动触发 onClose 关闭弹窗） */
  onConfirm: () => void
  /** 关闭弹窗回调 */
  onClose: () => void
}

/**
 * 通用二次确认模态弹窗组件 (ConfirmDialog)
 *
 * 用于敏感操作（退出登录、放弃行动、批量售出等）的防误触确认。
 * 遵循前端公共弹窗规范，支持 danger 红色警示主题与无障碍焦点捕获。
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  danger = false,
  onConfirm,
  onClose,
}: ConfirmDialogProps): React.JSX.Element | null {
  const t = useT()
  // 默认按钮文案取 common.confirm/common.cancel；默认参数无法调用 hook，改在组件体内解析。
  const confirmText = confirmLabel ?? t('common.confirm')
  const cancelText = cancelLabel ?? t('common.cancel')
  const titleId = useId()
  const confirmRef = useRef<HTMLButtonElement>(null)
  const layerTokenRef = useRef<symbol>(Symbol('confirm-dialog-layer'))

  // Enter 快捷确认：仅当当前确认框位于全局弹层栈顶且无上层 Esc 浮层、无输入法组合态时生效；
  // 若焦点正位于输入框、选择器或取消/关闭等其他交互按钮上，不劫持 Enter 误触主确认；
  // repeat 拦截长按 Enter 的连续重复 keydown，防止弹窗由 Enter 唤起时被长按瞬间穿透确认。
  useEffect(() => {
    if (!open) return undefined
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Enter' ||
        event.repeat ||
        event.defaultPrevented ||
        isImeComposingKeyEvent(event) ||
        !isTopModalLayer(layerTokenRef.current) ||
        hasOpenEscPopover()
      ) {
        return
      }
      const activeEl = document.activeElement as HTMLElement | null
      if (activeEl && activeEl !== confirmRef.current) {
        const tag = activeEl.tagName
        const role = activeEl.getAttribute('role')
        if (
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          tag === 'BUTTON' ||
          tag === 'A' ||
          activeEl.isContentEditable ||
          role === 'button' ||
          role === 'menuitem' ||
          role === 'option'
        ) {
          return
        }
      }
      event.preventDefault()
      confirmRef.current?.click()
    }
    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open])

  return (
    <Modal
      initialFocusRef={confirmRef}
      labelledBy={titleId}
      layerToken={layerTokenRef.current}
      onClose={onClose}
      open={open}
      size="small"
    >
      <div className="confirm-dialog">
        <h2 id={titleId}>{title}</h2>
        <p>{description}</p>
        <div className="confirm-dialog-actions">
          <button onClick={onClose} type="button">{cancelText}</button>
          <button
            className={danger ? 'danger confirm-primary' : 'confirm-primary'}
            onClick={() => {
              onConfirm()
              onClose()
            }}
            ref={confirmRef}
            type="button"
          >{confirmText}</button>
        </div>
      </div>
    </Modal>
  )
}
