import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../i18n'

/** 可聚焦元素选择器列表，用于弹窗内焦点循环锁定 (Focus Trap) */
const FOCUSABLE_SELECTOR = [
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  'a[href]',
  'details > summary:first-of-type',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/** 响应式弹窗会同时保留横、竖屏控件，隐藏或禁用的节点不能充当循环边界。 */
function isTabStop(element: HTMLElement): boolean {
  return (element.tabIndex >= 0 || (element.isContentEditable && !element.hasAttribute('tabindex'))) &&
    !element.matches(':disabled') &&
    !element.closest('[inert]') &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible'
}

/** 模态窗预设尺寸规格 */
export type ModalSize = 'small' | 'medium' | 'large'

/**
 * 通用模态弹窗组件 Props
 */
interface ModalProps {
  /** 弹窗是否开启显示 */
  open: boolean
  /** 关联标题无障碍 ID (aria-labelledby) */
  labelledBy: string
  /** 关闭弹窗回调 */
  onClose: () => void
  /** 弹窗主体子内容 */
  children: ReactNode
  /** 弹窗尺寸规格（默认 'medium'） */
  size?: ModalSize
  /** 外部样式类名 */
  className?: string
  /** 关闭按钮提示文本（默认取 common.close） */
  closeLabel?: string
  /** 初始聚焦元素 Ref */
  initialFocusRef?: RefObject<HTMLElement | null>
  /** 是否允许通过 ESC 键或点击遮罩层关闭（默认 true） */
  dismissible?: boolean
  /** 可选外部栈层标识，供 ConfirmDialog 等包装组件校验自身是否处于全局弹层栈顶 */
  layerToken?: symbol
}

/** 全局打开弹层栈（含 Modal 与 ChatImageLightbox）：仅栈顶响应 Escape，栈空时才恢复 body 滚动。 */
interface ModalStackEntry {
  token: symbol
  canClose: () => boolean
  close: () => void
}

const openModalStack: ModalStackEntry[] = []
const modalLayerListeners = new Set<() => void>()
const dismissibleDialogs = new WeakMap<HTMLElement, () => void>()

/** 引导回退时按弹窗实例请求关闭，不模拟用户点击或绕过不可关闭约束。 */
export function requestModalClose(dialog: HTMLElement): void {
  dismissibleDialogs.get(dialog)?.()
}

/** 全局已打开且支持 Escape 关闭的浮层栈：嵌套浮层按 Esc 仅关闭最内层栈顶浮层。 */
const openEscPopoverStack: symbol[] = []
let savedBodyOverflow: string | null = null
let stackKeydownBound = false

/** 返回当前是否存在支持 Escape 关闭的打开态浮层。 */
export function hasOpenEscPopover(): boolean {
  return openEscPopoverStack.length > 0
}

/** 压入一个支持 Escape 关闭的浮层令牌。 */
export function pushEscPopover(token = Symbol('floating-esc')): symbol {
  openEscPopoverStack.push(token)
  return token
}

/** 判断给定浮层令牌是否处于 Escape 浮层栈的最顶层。 */
export function isTopEscPopover(token: symbol | null | undefined): boolean {
  return Boolean(
    token &&
      openEscPopoverStack.length > 0 &&
      openEscPopoverStack[openEscPopoverStack.length - 1] === token,
  )
}

/** 从 Escape 浮层栈移除指定浮层令牌。 */
export function popEscPopover(token: symbol | null | undefined): void {
  if (!token) return
  const idx = openEscPopoverStack.lastIndexOf(token)
  if (idx !== -1) openEscPopoverStack.splice(idx, 1)
}

/** 返回当前是否存在已打开的全局模态层（用于全屏面板决定 Escape 键归属） */
export function hasOpenModalLayer(): boolean {
  return openModalStack.length > 0
}

function subscribeModalLayer(listener: () => void): () => void {
  modalLayerListeners.add(listener)
  return () => { modalLayerListeners.delete(listener) }
}

/** 自动提示只关心栈空和非空的切换，嵌套弹窗的开合不触发重绘。 */
export function useModalLayerOpen(): boolean {
  return useSyncExternalStore(subscribeModalLayer, hasOpenModalLayer, hasOpenModalLayer)
}

/** 判断键盘事件是否处于输入法组合态（含 Chromium/WebKit 的 keyCode 229 兼容判定），防止 IME 选词误触全局快捷键。 */
export function isImeComposingKeyEvent(event: { isComposing?: boolean; keyCode?: number }): boolean {
  return Boolean(event.isComposing || event.keyCode === 229)
}

/** 判断给定弹层令牌是否正处于全局模态栈的最顶层（防止多层弹层重叠时底层监听穿透响应快捷键）。 */
export function isTopModalLayer(token: symbol | null | undefined): boolean {
  return Boolean(
    token && openModalStack.length > 0 && openModalStack[openModalStack.length - 1].token === token,
  )
}

function handleModalStackKeyDown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || isImeComposingKeyEvent(event) || openModalStack.length === 0) return
  const top = openModalStack[openModalStack.length - 1]
  if (!top.canClose()) return
  event.preventDefault()
  top.close()
}

/** 登记全局弹层栈成员并托管 body 滚动锁与顶层 Escape 关闭。 */
export function useModalStackLayer(
  active: boolean,
  canClose: () => boolean,
  close: () => void,
  externalToken?: symbol,
): void {
  const canCloseRef = useRef(canClose)
  const closeRef = useRef(close)
  canCloseRef.current = canClose
  closeRef.current = close

  useEffect(() => {
    if (!active) return undefined
    const token = externalToken ?? Symbol('modal-layer')
    if (openModalStack.length === 0) {
      savedBodyOverflow = document.body.style.overflow
      document.body.style.overflow = 'hidden'
    }
    if (!stackKeydownBound) {
      document.addEventListener('keydown', handleModalStackKeyDown)
      stackKeydownBound = true
    }
    openModalStack.push({
      token,
      canClose: () => canCloseRef.current(),
      close: () => closeRef.current(),
    })
    if (openModalStack.length === 1) modalLayerListeners.forEach(notify => notify())
    return () => {
      const index = openModalStack.findIndex(entry => entry.token === token)
      if (index !== -1) openModalStack.splice(index, 1)
      if (openModalStack.length === 0) {
        document.body.style.overflow = savedBodyOverflow ?? ''
        savedBodyOverflow = null
        if (stackKeydownBound) {
          document.removeEventListener('keydown', handleModalStackKeyDown)
          stackKeydownBound = false
        }
        modalLayerListeners.forEach(notify => notify())
      }
    }
  }, [active, externalToken])
}

/**
 * 通用修仙风模态弹窗基础组件 (Modal)
 *
 * 核心特性与无障碍支持：
 * 1. 使用 createPortal 挂载至 document.body，彻底隔离层叠上下文与父级 overflow 裁剪；
 * 2. 焦点陷阱 (Focus Trap)：按下 Tab/Shift+Tab 时自动在弹窗内首尾可聚焦元素之间循环，防止焦点逃逸；
 * 3. 自动还原焦点：弹窗销毁时自动还原至唤起前的活跃 DOM 元素；
 * 4. 滚动穿透锁定：打开弹窗时锁定 document.body 页面滚动；
 * 5. 键盘与遮罩交互：支持 Escape 键关闭与点击背景蒙层关闭 (dismissible=true 时)。
 */
export function Modal({
  open,
  labelledBy,
  onClose,
  children,
  size = 'medium',
  className = '',
  closeLabel,
  initialFocusRef,
  dismissible = true,
  layerToken,
}: ModalProps): React.JSX.Element | null {
  const t = useT()
  // 关闭按钮文案默认取 common.close；默认参数无法调用 hook，改在组件体内解析。
  const resolvedCloseLabel = closeLabel ?? t('common.close')
  const dialogRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  // onClose 走 ref：父级每次渲染常会新建回调引用，若作为 effect 依赖会导致
  // 焦点陷阱反复重挂——cleanup 还原焦点会直接把输入中焦点抢走（AGENTS：高频更新不得打断交互）。
  const onCloseRef = useRef(onClose)
  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  const [ownToken] = useState(() => Symbol('modal'))
  const token = layerToken ?? ownToken
  useModalStackLayer(open, () => dismissible, () => onCloseRef.current(), token)

  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(() =>
    typeof document === 'undefined'
      ? null
      : document.fullscreenElement instanceof HTMLElement
        ? document.fullscreenElement
        : document.body,
  )

  useEffect(() => {
    const dialog = dialogRef.current
    if (!open || !dismissible || !dialog) return
    dismissibleDialogs.set(dialog, () => onCloseRef.current())
    return () => { dismissibleDialogs.delete(dialog) }
  }, [open, dismissible, portalTarget])

  useEffect(() => {
    if (!open || typeof document === 'undefined') return undefined
    const syncTarget = () => {
      setPortalTarget(
        document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body,
      )
    }
    syncTarget()
    document.addEventListener('fullscreenchange', syncTarget)
    return () => document.removeEventListener('fullscreenchange', syncTarget)
  }, [open])

  useEffect(() => {
    if (!open) return undefined
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusFrame = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current
      if (!dialog || !isTopModalLayer(token)) return
      initialFocusRef?.current?.focus()
      if (!dialog.contains(document.activeElement)) (closeRef.current ?? dialog).focus()
    })

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented || !isTopModalLayer(token)) return
      const dialog = dialogRef.current
      const active = document.activeElement
      if (!dialog || active?.closest('.daohua-floating-layer')) return
      // 列表可能包含上百个选择按钮。只从两端向内查找，避免每次 Tab 读取全部节点的布局。
      const nodes = dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      let first = 0
      let last = nodes.length - 1
      while (first <= last && !isTabStop(nodes[first])) first++
      while (last > first && !isTabStop(nodes[last])) last--
      if (first > last || active === dialog || !dialog.contains(active) || active === nodes[event.shiftKey ? first : last]) {
        event.preventDefault()
        const target = first > last ? dialog : nodes[event.shiftKey ? last : first]
        target.focus()
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => {
      window.cancelAnimationFrame(focusFrame)
      document.removeEventListener('keydown', handleKeyDown)
      previouslyFocused?.focus({ preventScroll: true })
    }
  }, [initialFocusRef, open, token])

  if (!open) return null

  return createPortal(
    <div
      className="modal-backdrop"
      onMouseDown={event => {
        if (dismissible && event.target === event.currentTarget) onClose()
      }}
    >
      <div
        aria-labelledby={labelledBy}
        aria-modal="true"
        className={`modal-shell modal-shell--${size} panel ${className}`.trim()}
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
      >
        {dismissible && (
          <button
            aria-label={resolvedCloseLabel}
            className="modal-close"
            onClick={onClose}
            ref={closeRef}
            title={resolvedCloseLabel}
            type="button"
          >×</button>
        )}
        {children}
      </div>
    </div>,
    portalTarget ?? document.body,
  )
}
