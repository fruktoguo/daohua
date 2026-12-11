import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import {
  alignUtf16CodeUnitOffset,
  chatDraftNodesEqual,
  clampDraftNodesToLimit,
  createDraftTokenNode,
  getDraftSerializedLength,
  mapCaretOffsetAfterClamp,
  MAX_CHAT_BODY_LENGTH,
  normalizeDraftNodes,
  type ChatDraftNode,
  type ChatDraftTokenNode,
} from '../logging/chatDraftStore'
import { ChatMarkupTokenPreview } from './ChatMessageContent'

export interface ChatRichInputHandle {
  /** 聚焦输入框并将光标移至末尾 */
  focusToEnd: () => void
  /** 在当前（或上次记忆的）光标处插入受信任的富文本原子芯片或纯文本；超长返回 false */
  insertToken: (raw: string) => boolean
}

interface ChatRichInputProps {
  nodes: readonly ChatDraftNode[]
  onChange: (nodes: readonly ChatDraftNode[]) => void
  onTooLong: () => void
  onPasteImage: (blob: Blob) => void
  onSubmit: () => void
  disabled?: boolean
  placeholder: string
  ariaLabel: string
}

interface TokenHostBinding {
  readonly node: ChatDraftTokenNode
  readonly host: HTMLSpanElement
}

function isTokenElement(node: Node | null): node is HTMLSpanElement {
  return (
    node instanceof HTMLSpanElement &&
    typeof node.dataset.tokenId === 'string' &&
    node.dataset.tokenId.length > 0
  )
}

function sanitizeInputText(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\u200B/g, '')
}

/** 遍历 contentEditable 子树并还原结构化草稿节点数组（绝不读取原子芯片内部渲染文本） */
function readNodesFromEditor(
  root: HTMLElement,
  tokenMap: ReadonlyMap<string, ChatDraftTokenNode>,
): ChatDraftNode[] {
  const collected: ChatDraftNode[] = []

  const visit = (parent: Node): void => {
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      if (isTokenElement(child)) {
        const id = child.dataset.tokenId!
        const token = tokenMap.get(id)
        if (token) collected.push(token)
        continue
      }
      if (child.nodeType === Node.TEXT_NODE) {
        const text = sanitizeInputText(child.nodeValue ?? '')
        if (text) collected.push({ type: 'text', text })
        continue
      }
      if (child instanceof HTMLBRElement) {
        continue
      }
      if (child.hasChildNodes()) {
        visit(child)
      }
    }
  }

  visit(root)
  return normalizeDraftNodes(collected)
}

/** 查找折叠光标紧邻左侧的原子芯片节点（处理根容器与文本偏移 0 两种落点） */
function findAdjacentTokenBeforeCaret(root: HTMLElement, range: Range): HTMLSpanElement | null {
  if (!range.collapsed) return null
  const { startContainer, startOffset } = range

  if (startContainer === root) {
    const prev = startOffset > 0 ? root.childNodes[startOffset - 1] : null
    return isTokenElement(prev) ? prev : null
  }

  if (startContainer.nodeType === Node.TEXT_NODE && startOffset === 0) {
    let cursor: Node | null = startContainer
    while (cursor && cursor !== root) {
      let sib = cursor.previousSibling
      while (sib && sib.nodeType === Node.TEXT_NODE && (sib.nodeValue ?? '').length === 0) {
        sib = sib.previousSibling
      }
      if (sib) return isTokenElement(sib) ? sib : null
      cursor = cursor.parentNode
    }
  }
  return null
}

/** 查找折叠光标紧邻右侧的原子芯片节点 */
function findAdjacentTokenAfterCaret(root: HTMLElement, range: Range): HTMLSpanElement | null {
  if (!range.collapsed) return null
  const { startContainer, startOffset } = range

  if (startContainer === root) {
    const next = root.childNodes[startOffset] ?? null
    return isTokenElement(next) ? next : null
  }

  if (startContainer.nodeType === Node.TEXT_NODE) {
    const len = (startContainer.nodeValue ?? '').length
    if (startOffset === len) {
      let cursor: Node | null = startContainer
      while (cursor && cursor !== root) {
        let sib = cursor.nextSibling
        while (sib && sib.nodeType === Node.TEXT_NODE && (sib.nodeValue ?? '').length === 0) {
          sib = sib.nextSibling
        }
        if (sib) return isTokenElement(sib) ? sib : null
        cursor = cursor.parentNode
      }
    }
  }
  return null
}

function placeCaretAtEnd(editor: HTMLElement): Range | null {
  const selection = window.getSelection()
  if (!selection) return null
  const range = document.createRange()
  range.selectNodeContents(editor)
  range.collapse(false)
  selection.removeAllRanges()
  selection.addRange(range)
  return range.cloneRange()
}

function placeCaretAfterNode(node: Node): Range | null {
  const selection = window.getSelection()
  if (!selection) return null
  const range = document.createRange()
  range.setStartAfter(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  return range.cloneRange()
}

function placeCaretBeforeNode(node: Node): Range | null {
  const selection = window.getSelection()
  if (!selection) return null
  const range = document.createRange()
  range.setStartBefore(node)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
  return range.cloneRange()
}

/** 递归统计任意 DOM 子树的逻辑光标单位长度（纯文本按净化后 UTF-16 长度计，原子芯片计 1） */
function measureSubtreeLogicalUnits(node: Node): number {
  if (isTokenElement(node)) return 1
  if (node.nodeType === Node.TEXT_NODE) return sanitizeInputText(node.nodeValue ?? '').length
  if (node instanceof HTMLBRElement) return 0
  let total = 0
  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    total += measureSubtreeLogicalUnits(child)
  }
  return total
}

/** 计算当前折叠光标相对编辑器起点的逻辑偏移（每个纯文本字符计 1，每个原子芯片计 1） */
function measureLogicalCaretOffset(root: HTMLElement): number | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer)) return null

  const { startContainer, startOffset } = range
  let units = 0
  let found = false

  const walk = (parent: Node): void => {
    if (found) return
    if (parent === startContainer) {
      for (let i = 0; i < startOffset && i < parent.childNodes.length; i += 1) {
        units += measureSubtreeLogicalUnits(parent.childNodes[i])
      }
      found = true
      return
    }
    for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
      if (found) return
      if (isTokenElement(child)) {
        if (child.contains(startContainer)) {
          found = true
          return
        }
        units += 1
        continue
      }
      if (child.nodeType === Node.TEXT_NODE) {
        if (child === startContainer) {
          const prefix = (child.nodeValue ?? '').slice(0, startOffset)
          units += sanitizeInputText(prefix).length
          found = true
          return
        }
        units += sanitizeInputText(child.nodeValue ?? '').length
        continue
      }
      if (child.hasChildNodes()) {
        walk(child)
      }
    }
  }

  walk(root)
  return found ? units : null
}

/** 按逻辑偏移在重绘后的编辑器子节点中还原光标位置；超出总长时回退至末尾 */
function placeCaretAtLogicalOffset(editor: HTMLElement, targetUnits: number): Range | null {
  const selection = window.getSelection()
  if (!selection) return null
  let remaining = Math.max(0, targetUnits)

  for (let i = 0; i < editor.childNodes.length; i += 1) {
    const child = editor.childNodes[i]
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child.nodeValue ?? ''
      const len = text.length
      if (remaining <= len) {
        const safeOffset = alignUtf16CodeUnitOffset(text, remaining, 'backward')
        const range = document.createRange()
        range.setStart(child, safeOffset)
        range.collapse(true)
        selection.removeAllRanges()
        selection.addRange(range)
        return range.cloneRange()
      }
      remaining -= len
    } else if (isTokenElement(child)) {
      if (remaining === 0) {
        return placeCaretBeforeNode(child)
      }
      remaining -= 1
      if (remaining === 0) {
        return placeCaretAfterNode(child)
      }
    }
  }
  return placeCaretAtEnd(editor)
}

/**
 * 所见即所得传音富文本输入框 (ChatRichInput)
 *
 * 设计要点：
 * 1. DOM 层由 contentEditable 直接管理纯文本与不可编辑的 `<span contenteditable="false">` 宿主节点，
 *    React 通过 createPortal 将真实胶囊组件（物品/订单/队伍/地点/攻略/表情/缩略贴图）挂载进宿主，
 *    既保证中文 IME 与光标移动完全原生丝滑，又避免 React reconciliation 与浏览器编辑态冲突；
 * 2. 所有受信任分享微件作为不可编辑原子整体存在，无法把光标移入内部篡改强化等级等字段；
 * 3. 纯文本输入或粘贴绝不会触发富文本胶囊生成，且序列化时自动做防伪转义。
 */
export const ChatRichInput = forwardRef<ChatRichInputHandle, ChatRichInputProps>(function ChatRichInput(
  {
    nodes,
    onChange,
    onTooLong,
    onPasteImage,
    onSubmit,
    disabled = false,
    placeholder,
    ariaLabel,
  },
  ref,
): React.JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null)
  const tokenHostMapRef = useRef<Map<string, HTMLSpanElement>>(new Map())
  const tokenNodeMapRef = useRef<Map<string, ChatDraftTokenNode>>(new Map())
  const lastInternalNodesRef = useRef<readonly ChatDraftNode[] | null>(null)
  const latestNodesRef = useRef<readonly ChatDraftNode[]>(nodes)
  latestNodesRef.current = nodes

  const savedRangeRef = useRef<Range | null>(null)
  const composingRef = useRef(false)
  const [isComposing, setIsComposing] = useState(false)
  const [tokenHosts, setTokenHosts] = useState<TokenHostBinding[]>([])

  const getOrCreateTokenHost = useCallback((token: ChatDraftTokenNode): HTMLSpanElement => {
    tokenNodeMapRef.current.set(token.id, token)
    let host = tokenHostMapRef.current.get(token.id)
    if (!host) {
      host = document.createElement('span')
      host.className = 'chat-input-token'
      host.contentEditable = 'false'
      host.dataset.tokenId = token.id
      tokenHostMapRef.current.set(token.id, host)
    }
    return host
  }, [])

  const syncTokenBindings = useCallback((currentNodes: readonly ChatDraftNode[]) => {
    const activeIds = new Set<string>()
    const nextBindings: TokenHostBinding[] = []
    for (const node of currentNodes) {
      if (node.type === 'token') {
        activeIds.add(node.id)
        nextBindings.push({ node, host: getOrCreateTokenHost(node) })
      }
    }
    for (const id of tokenHostMapRef.current.keys()) {
      if (!activeIds.has(id)) {
        tokenHostMapRef.current.delete(id)
        tokenNodeMapRef.current.delete(id)
      }
    }
    setTokenHosts(prev => {
      if (
        prev.length === nextBindings.length &&
        prev.every(
          (item, idx) =>
            item.node.id === nextBindings[idx].node.id && item.host === nextBindings[idx].host,
        )
      ) {
        return prev
      }
      return nextBindings
    })
  }, [getOrCreateTokenHost])

  /** 将给定结构化节点数组强制同步到 contentEditable DOM 中 */
  const renderNodesToDom = useCallback((targetNodes: readonly ChatDraftNode[]) => {
    const editor = editorRef.current
    if (!editor) return
    const desiredDom: Node[] = []
    for (const node of targetNodes) {
      if (node.type === 'text') {
        if (node.text) desiredDom.push(document.createTextNode(node.text))
      } else {
        desiredDom.push(getOrCreateTokenHost(node))
      }
    }
    editor.replaceChildren(...desiredDom)
    syncTokenBindings(targetNodes)
  }, [getOrCreateTokenHost, syncTokenBindings])

  const captureSelection = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    if (editor.contains(range.commonAncestorContainer)) {
      savedRangeRef.current = range.cloneRange()
    }
  }, [])

  const restoreOrEndRange = useCallback((editor: HTMLElement): Range | null => {
    const selection = window.getSelection()
    if (!selection) return null
    if (savedRangeRef.current && editor.contains(savedRangeRef.current.commonAncestorContainer)) {
      const restored = savedRangeRef.current.cloneRange()
      selection.removeAllRanges()
      selection.addRange(restored)
      return restored
    }
    return placeCaretAtEnd(editor)
  }, [])

  /** 将当前 DOM 状态提交回外部 store；如超出 200 字符上限则钳制并回滚 DOM */
  const commitDomToStore = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const parsed = readNodesFromEditor(editor, tokenNodeMapRef.current)
    const { nodes: clamped, truncated } = clampDraftNodesToLimit(parsed, MAX_CHAT_BODY_LENGTH)
    if (truncated) {
      const caretOffset = measureLogicalCaretOffset(editor)
      const mappedOffset = caretOffset !== null
        ? mapCaretOffsetAfterClamp(parsed, clamped, caretOffset)
        : null
      onTooLong()
      renderNodesToDom(clamped)
      savedRangeRef.current = mappedOffset !== null
        ? placeCaretAtLogicalOffset(editor, mappedOffset)
        : placeCaretAtEnd(editor)
    } else {
      syncTokenBindings(clamped)
      captureSelection()
    }
    lastInternalNodesRef.current = clamped
    onChange(clamped)
  }, [captureSelection, onChange, onTooLong, renderNodesToDom, syncTokenBindings])

  /** 仅当 nodes 来自外部变化（分享插入、发送清空、切会话等）时才重写 DOM，避免打断原生编辑与光标 */
  useLayoutEffect(() => {
    if (
      lastInternalNodesRef.current !== null &&
      chatDraftNodesEqual(nodes, lastInternalNodesRef.current)
    ) {
      lastInternalNodesRef.current = nodes
      return
    }
    lastInternalNodesRef.current = nodes
    renderNodesToDom(nodes)
    const editor = editorRef.current
    if (editor && document.activeElement === editor) {
      savedRangeRef.current = placeCaretAtEnd(editor)
    }
  }, [nodes, renderNodesToDom])

  useEffect(() => {
    const onSelectionChange = (): void => {
      const editor = editorRef.current
      if (editor && document.activeElement === editor) {
        captureSelection()
      }
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [captureSelection])

  useImperativeHandle(ref, () => ({
    focusToEnd: () => {
      const editor = editorRef.current
      if (!editor || disabled) return
      editor.focus({ preventScroll: true })
      savedRangeRef.current = placeCaretAtEnd(editor)
    },
    insertToken: (raw: string): boolean => {
      const editor = editorRef.current
      if (!editor || disabled) return false
      const trimmed = raw.trim()
      if (!trimmed) return true

      const tokenNode = createDraftTokenNode(trimmed)
      editor.focus({ preventScroll: true })
      const range = restoreOrEndRange(editor)
      if (!range) return false
      const caretOffsetBeforeInsert = measureLogicalCaretOffset(editor)

      const domNode: Node = tokenNode
        ? getOrCreateTokenHost(tokenNode)
        : document.createTextNode(sanitizeInputText(raw))

      range.deleteContents()
      range.insertNode(domNode)

      const candidate = readNodesFromEditor(editor, tokenNodeMapRef.current)
      if (getDraftSerializedLength(candidate) > MAX_CHAT_BODY_LENGTH) {
        // 超限时立即恢复插入前的 DOM 与插入前逻辑光标位置，保持原草稿完整无损且不跳至末尾
        renderNodesToDom(latestNodesRef.current)
        savedRangeRef.current = caretOffsetBeforeInsert !== null
          ? placeCaretAtLogicalOffset(editor, caretOffsetBeforeInsert)
          : placeCaretAtEnd(editor)
        onTooLong()
        return false
      }

      savedRangeRef.current = placeCaretAfterNode(domNode)
      syncTokenBindings(candidate)
      lastInternalNodesRef.current = candidate
      onChange(candidate)
      return true
    },
  }), [disabled, getOrCreateTokenHost, onChange, onTooLong, renderNodesToDom, restoreOrEndRange, syncTokenBindings])

  const handleInput = (): void => {
    if (composingRef.current) return
    commitDomToStore()
  }

  const handleCompositionStart = (): void => {
    composingRef.current = true
    setIsComposing(true)
  }

  const handleCompositionEnd = (): void => {
    composingRef.current = false
    setIsComposing(false)
    commitDomToStore()
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (disabled) return
    if (composingRef.current || event.nativeEvent.isComposing) return

    if (event.key === 'Enter') {
      event.preventDefault()
      if (!event.shiftKey) onSubmit()
      return
    }

    const editor = editorRef.current
    if (!editor) return
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    if (!editor.contains(range.commonAncestorContainer)) return

    if (event.key === 'Backspace' && range.collapsed) {
      const tokenEl = findAdjacentTokenBeforeCaret(editor, range)
      if (tokenEl) {
        event.preventDefault()
        const nextRange = document.createRange()
        nextRange.setStartBefore(tokenEl)
        nextRange.collapse(true)
        tokenEl.remove()
        selection.removeAllRanges()
        selection.addRange(nextRange)
        savedRangeRef.current = nextRange.cloneRange()
        commitDomToStore()
      }
      return
    }

    if (event.key === 'Delete' && range.collapsed) {
      const tokenEl = findAdjacentTokenAfterCaret(editor, range)
      if (tokenEl) {
        event.preventDefault()
        const nextRange = document.createRange()
        nextRange.setStartBefore(tokenEl)
        nextRange.collapse(true)
        tokenEl.remove()
        selection.removeAllRanges()
        selection.addRange(nextRange)
        savedRangeRef.current = nextRange.cloneRange()
        commitDomToStore()
      }
    }
  }

  const handleMouseDown = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (disabled) return
    const target = event.target
    if (!(target instanceof Element)) return
    const tokenEl = target.closest('.chat-input-token')
    const editor = editorRef.current
    if (!tokenEl || !editor || !editor.contains(tokenEl)) return

    // 点击原子芯片时不进入内部编辑，而是根据点击偏左/偏右将光标精准放到芯片前或后
    event.preventDefault()
    editor.focus({ preventScroll: true })
    const rect = tokenEl.getBoundingClientRect()
    const midpoint = rect.left + rect.width / 2
    savedRangeRef.current = event.clientX < midpoint
      ? placeCaretBeforeNode(tokenEl)
      : placeCaretAfterNode(tokenEl)
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>): void => {
    if (disabled) return
    const items = event.clipboardData?.items
    if (items) {
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i]
        if (item.type.startsWith('image/')) {
          event.preventDefault()
          const blob = item.getAsFile()
          if (blob) onPasteImage(blob)
          return
        }
      }
    }

    // 非图片粘贴一律降级为纯文本节点，防止注入任意 HTML 或绕过原子芯片校验
    event.preventDefault()
    const rawText = sanitizeInputText(event.clipboardData?.getData('text/plain') ?? '')
    if (!rawText) return

    const editor = editorRef.current
    if (!editor) return
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return
    const range = selection.getRangeAt(0)
    if (!editor.contains(range.commonAncestorContainer)) return

    range.deleteContents()
    const textNode = document.createTextNode(rawText)
    range.insertNode(textNode)
    savedRangeRef.current = placeCaretAfterNode(textNode)
    commitDomToStore()
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
  }

  const isEmpty = !isComposing && nodes.length === 0

  return (
    <div className={`chat-rich-input-wrap${disabled ? ' is-disabled' : ''}`}>
      {isEmpty && (
        <span aria-hidden="true" className="chat-rich-input-placeholder">
          {placeholder}
        </span>
      )}
      <div
        aria-disabled={disabled}
        aria-label={ariaLabel}
        aria-multiline="false"
        className="chat-rich-input"
        contentEditable={!disabled}
        onBlur={captureSelection}
        onCompositionEnd={handleCompositionEnd}
        onCompositionStart={handleCompositionStart}
        onDrop={handleDrop}
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onKeyUp={captureSelection}
        onMouseDown={handleMouseDown}
        onMouseUp={captureSelection}
        onPaste={handlePaste}
        ref={editorRef}
        role="textbox"
        spellCheck={false}
        suppressContentEditableWarning
      />
      {tokenHosts.map(({ node, host }) =>
        createPortal(
          <ChatMarkupTokenPreview segment={node.segment} />,
          host,
          node.id,
        ),
      )}
    </div>
  )
})
