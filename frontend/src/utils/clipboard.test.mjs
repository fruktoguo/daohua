import '../../test-loader.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { copyTextToClipboard } from './clipboard.ts'

test('原生复制回退无论成功还是抛错均移除临时节点，保留等待授权后最新的焦点和反向选区', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const nodes = new Set()
  let focused, rejectWriting, blocked
  class Element {
    focus() { focused = this }
  }
  class Input extends Element {
    selectionStart = 2
    selectionEnd = 7
    selectionDirection = 'backward'
    setSelectionRange(start, end, direction) {
      this.selectionStart = start
      this.selectionEnd = end
      this.selectionDirection = direction
    }
  }
  const start = {}, end = {}
  const range = { startContainer: start, startOffset: 3, endContainer: end, endOffset: 8 }
  const selection = {
    rangeCount: 1, anchorNode: end, anchorOffset: 8,
    getRangeAt: () => ({ cloneRange: () => range }),
    setBaseAndExtent: t.mock.fn(),
  }
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    clipboard: { writeText: () => new Promise((_, reject) => { rejectWriting = reject }) },
  } })
  globalThis.HTMLElement = Element
  globalThis.HTMLInputElement = globalThis.HTMLTextAreaElement = Input
  globalThis.document = {
    get activeElement() { return focused },
    getSelection: () => selection,
    body: { appendChild: field => nodes.add(field) },
    createElement: () => ({
      style: {},
      select() { focused.setSelectionRange?.(0, 0, 'none'); focused = this },
      setSelectionRange() {},
      remove() { nodes.delete(this) },
    }),
    execCommand(command) {
      if (blocked) throw Error('拒绝原生复制')
      return command === 'copy' && focused.value === '待复制内容'
    },
  }
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original)
    else delete globalThis.navigator
    delete globalThis.document
    delete globalThis.HTMLElement
    delete globalThis.HTMLInputElement
    delete globalThis.HTMLTextAreaElement
  })

  const pending = copyTextToClipboard('待复制内容')
  const field = new Input()
  field.focus()
  rejectWriting(Error('权限被拒绝'))
  assert.equal(await pending, true)
  assert.equal(nodes.size, 0)
  assert.equal(focused, field)
  assert.deepEqual([field.selectionStart, field.selectionEnd, field.selectionDirection], [2, 7, 'backward'])

  blocked = true
  navigator.clipboard = undefined
  const button = new Element()
  button.focus()
  assert.equal(await copyTextToClipboard('拒绝复制'), false)
  assert.equal(focused, button)
  assert.equal(nodes.size, 0)
  assert.deepEqual(selection.setBaseAndExtent.mock.calls[0].arguments, [end, 8, start, 3])
})
