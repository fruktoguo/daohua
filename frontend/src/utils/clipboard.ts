function saveSelection(focused: Element | null): (() => void) | undefined {
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd, selectionDirection } = focused
    if (selectionStart === null || selectionEnd === null) return
    return () => focused.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined)
  }
  const selection = document.getSelection()
  if (!selection?.rangeCount) return
  // 保留反向选区，原节点因失焦更新时由 Range 跟踪新的文本边界。
  const range = selection.getRangeAt(0).cloneRange()
  const backwards = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset
  return () => {
    const { startContainer, startOffset, endContainer, endOffset } = range
    if (backwards) selection.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset)
    else selection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset)
  }
}

/** 写入剪贴板，局域网 HTTP 等场景保留原生复制回退。 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 浏览器拒绝异步写入时使用原生复制命令。
  }
  // 等权限请求结束再记录当前选区，避免把用户在等待期间移到别处的光标拉回。
  const focused = document.activeElement
  const restoreSelection = saveSelection(focused)
  const input = document.createElement('textarea')
  input.value = text
  input.readOnly = true
  input.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
  document.body.appendChild(input)
  try {
    input.select()
    input.setSelectionRange(0, input.value.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    input.remove()
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true })
    restoreSelection?.()
  }
}
