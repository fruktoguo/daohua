import { create } from 'zustand'
import {
  escapePlainChatMarkup,
  parseSingleChatMarkupToken,
  type ChatTokenSegment,
} from '../game/chatMarkup.ts'
import type { ChatQuoteDto } from '../network/protocol'

export const MAX_CHAT_BODY_LENGTH = 200

/** 传音草稿纯文本节点（键盘输入或纯文本粘贴，发送时会自动防伪转义手打的 `{{...}}` 标记） */
export interface ChatDraftTextNode {
  readonly type: 'text'
  readonly text: string
}

/** 传音草稿原子富文本节点（仅由受信任分享/表情/贴图入口创建，在输入框内直接渲染且不可拆改） */
export interface ChatDraftTokenNode {
  readonly type: 'token'
  readonly id: string
  readonly raw: string
  readonly segment: ChatTokenSegment
}

/** 传音草稿结构化节点联合类型 */
export type ChatDraftNode = ChatDraftTextNode | ChatDraftTokenNode

export interface ChatDraft {
  readonly nodes: readonly ChatDraftNode[]
  readonly body: string
  readonly quote: ChatQuoteDto | null
}

/** 供 edit 回调返回的草稿增量类型：允许仅更新 nodes 或仅更新 quote */
export type ChatDraftUpdate = {
  readonly nodes?: readonly ChatDraftNode[]
  readonly body?: string
  readonly quote: ChatQuoteDto | null
}

export const EMPTY_CHAT_DRAFT: ChatDraft = {
  nodes: [],
  body: '',
  quote: null,
}

let nextDraftTokenSeq = 1

/** 生成进程内唯一的草稿原子芯片 ID（用于 React key 与 contentEditable 节点绑定） */
function allocateDraftTokenId(): string {
  const id = `chat-tok-${nextDraftTokenSeq}`
  nextDraftTokenSeq += 1
  return id
}

/**
 * 将单个受信任的富文本标记构建为不可编辑原子节点；
 * 非合法单一标记串返回 null。
 */
export function createDraftTokenNode(raw: string, explicitId?: string): ChatDraftTokenNode | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const segment = parseSingleChatMarkupToken(trimmed)
  if (!segment) return null
  return {
    type: 'token',
    id: explicitId ?? allocateDraftTokenId(),
    raw: trimmed,
    segment,
  }
}

/** 规范化草稿节点数组：过滤空纯文本节点并合并相邻纯文本节点 */
export function normalizeDraftNodes(nodes: readonly ChatDraftNode[]): ChatDraftNode[] {
  const result: ChatDraftNode[] = []
  for (const node of nodes) {
    if (node.type === 'text') {
      if (!node.text) continue
      const prev = result[result.length - 1]
      if (prev && prev.type === 'text') {
        result[result.length - 1] = { type: 'text', text: prev.text + node.text }
      } else {
        result.push({ type: 'text', text: node.text })
      }
    } else {
      result.push(node)
    }
  }
  return result
}

/**
 * 将结构化草稿序列化为最终发送字符串：
 * - 原子芯片直接输出其受信任原始标记 `raw`；
 * - 纯文本段自动执行 `escapePlainChatMarkup`，杜绝手打或粘贴 `{{item:...:99}}` 绕过防篡改。
 */
export function serializeChatDraftNodes(nodes: readonly ChatDraftNode[]): string {
  let out = ''
  let prevWasBareStickerUrl = false
  for (const node of nodes) {
    const part = node.type === 'text' ? escapePlainChatMarkup(node.text) : node.raw
    if (!part) continue
    // 裸图片直链表情包芯片后紧接非空白内容时补单空格，防止后续标点/字母/数字与直链粘连破坏解析
    if (prevWasBareStickerUrl && !/^\s/.test(part) && !/\s$/.test(out)) {
      out += ' '
    }
    out += part
    prevWasBareStickerUrl =
      node.type === 'token' &&
      node.segment.type === 'sticker' &&
      /^https?:\/\//i.test(part.trim())
  }
  return out
}

/** 计算结构化草稿的最终发送长度 */
export function getDraftSerializedLength(nodes: readonly ChatDraftNode[]): number {
  return serializeChatDraftNodes(nodes).length
}

/** 判断草稿节点是否包含可发送内容（存在任意原子芯片或非空白纯文本） */
export function hasSendableDraftContent(nodes: readonly ChatDraftNode[]): boolean {
  for (const node of nodes) {
    if (node.type === 'token') return true
    if (node.text.trim().length > 0) return true
  }
  return false
}

/**
 * 将纯文本裁剪至不超过指定序列化预算（按码点安全截断，避免拆坏代理对与转义前缀）。
 */
function truncatePlainTextToBudget(text: string, budget: number): string {
  if (budget <= 0 || !text) return ''
  if (escapePlainChatMarkup(text).length <= budget) return text
  const chars = Array.from(text)
  let low = 0
  let high = chars.length
  while (low < high) {
    const mid = (low + high + 1) >> 1
    const candidate = chars.slice(0, mid).join('')
    if (escapePlainChatMarkup(candidate).length <= budget) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return chars.slice(0, low).join('')
}

/**
 * 将草稿节点数组钳制在 `maxLength` 以内：优先保留已有原子芯片，优先截断末尾新增的纯文本。
 */
export function clampDraftNodesToLimit(
  nodes: readonly ChatDraftNode[],
  maxLength = MAX_CHAT_BODY_LENGTH,
): { nodes: ChatDraftNode[]; truncated: boolean } {
  const normalized = normalizeDraftNodes(nodes)
  if (getDraftSerializedLength(normalized) <= maxLength) {
    return { nodes: normalized, truncated: false }
  }

  let tokenBytes = 0
  for (const node of normalized) {
    if (node.type === 'token') tokenBytes += node.raw.length
  }

  let remainingTextBudget = Math.max(0, maxLength - tokenBytes)
  const kept: ChatDraftNode[] = []
  let usedTokenBytes = 0

  for (const node of normalized) {
    if (node.type === 'token') {
      if (usedTokenBytes + node.raw.length <= maxLength) {
        kept.push(node)
        usedTokenBytes += node.raw.length
      }
      continue
    }
    if (remainingTextBudget <= 0) continue
    const clipped = truncatePlainTextToBudget(node.text, remainingTextBudget)
    if (clipped) {
      kept.push({ type: 'text', text: clipped })
      remainingTextBudget -= escapePlainChatMarkup(clipped).length
    }
  }

  return { nodes: normalizeDraftNodes(kept), truncated: true }
}

/**
 * 将 UTF-16 代码单元偏移对齐到合法字符边界，防止将光标落入高低代理对（Surrogate Pair）中间劈裂 Emoji。
 */
export function alignUtf16CodeUnitOffset(
  text: string,
  offset: number,
  direction: 'backward' | 'forward' = 'backward',
): number {
  if (!text) return 0
  const clamped = Math.max(0, Math.min(text.length, Number.isFinite(offset) ? Math.floor(offset) : 0))
  if (clamped > 0 && clamped < text.length) {
    const prevCode = text.charCodeAt(clamped - 1)
    const currCode = text.charCodeAt(clamped)
    if (prevCode >= 0xd800 && prevCode <= 0xdbff && currCode >= 0xdc00 && currCode <= 0xdfff) {
      return direction === 'forward' ? clamped + 1 : clamped - 1
    }
  }
  return clamped
}

/**
 * 将截断前的编辑器逻辑光标偏移（每个 UTF-16 代码单元计 1，每个原子芯片计 1）精确映射至 `clampDraftNodesToLimit`
 * 截断后的节点列表逻辑偏移，保证当芯片前方的文本被截断时，光标贴合在芯片前而非越过芯片跳到末尾。
 */
export function mapCaretOffsetAfterClamp(
  beforeNodes: readonly ChatDraftNode[],
  afterNodes: readonly ChatDraftNode[],
  logicalOffsetBefore: number,
): number {
  const before = normalizeDraftNodes(beforeNodes)
  const after = normalizeDraftNodes(afterNodes)
  if (after.length === 0) return 0
  let remainingBefore = Math.max(0, Number.isFinite(logicalOffsetBefore) ? Math.floor(logicalOffsetBefore) : 0)
  if (remainingBefore === 0) return 0

  const keptTokens: ChatDraftTokenNode[] = []
  const afterTextSegments: string[] = []
  let currentAfterText = ''
  for (const node of after) {
    if (node.type === 'token') {
      afterTextSegments.push(currentAfterText)
      currentAfterText = ''
      keptTokens.push(node)
    } else {
      currentAfterText += node.text
    }
  }
  afterTextSegments.push(currentAfterText)

  let segIdx = 0
  let nextKeptToken = keptTokens[0] ?? null
  let segTextBeforeCursor = 0
  let mappedOffset = 0

  for (const node of before) {
    if (node.type === 'token' && nextKeptToken && node.id === nextKeptToken.id) {
      const afterSegText = afterTextSegments[segIdx] ?? ''
      if (remainingBefore === 0) {
        const clampedInSeg = Math.min(segTextBeforeCursor, afterSegText.length)
        return mappedOffset + alignUtf16CodeUnitOffset(afterSegText, clampedInSeg, 'backward')
      }
      mappedOffset += afterSegText.length
      // 穿过保留的原子芯片（计 1 逻辑单位）
      remainingBefore -= 1
      mappedOffset += 1
      segIdx += 1
      nextKeptToken = keptTokens[segIdx] ?? null
      segTextBeforeCursor = 0
      if (remainingBefore === 0) {
        return mappedOffset
      }
      continue
    }

    if (node.type === 'token') {
      // 被丢弃的芯片在原序列占 1 单位，在截断后序列占 0 单位
      if (remainingBefore <= 1) {
        const afterSegText = afterTextSegments[segIdx] ?? ''
        const clampedInSeg = Math.min(segTextBeforeCursor, afterSegText.length)
        return mappedOffset + alignUtf16CodeUnitOffset(afterSegText, clampedInSeg, 'backward')
      }
      remainingBefore -= 1
      continue
    }

    const len = node.text.length
    if (remainingBefore <= len) {
      segTextBeforeCursor += remainingBefore
      const afterSegText = afterTextSegments[segIdx] ?? ''
      const clampedInSeg = Math.min(segTextBeforeCursor, afterSegText.length)
      return mappedOffset + alignUtf16CodeUnitOffset(afterSegText, clampedInSeg, 'backward')
    }
    remainingBefore -= len
    segTextBeforeCursor += len
  }

  const tailAfterText = afterTextSegments[segIdx] ?? ''
  return mappedOffset + tailAfterText.length
}

function buildDraft(nodes: readonly ChatDraftNode[], quote: ChatQuoteDto | null): ChatDraft {
  const normalized = normalizeDraftNodes(nodes)
  const finalNodes = chatDraftNodesEqual(normalized, nodes) ? nodes : normalized
  const body = serializeChatDraftNodes(finalNodes)
  if (finalNodes.length === 0 && quote === null) return EMPTY_CHAT_DRAFT
  return { nodes: finalNodes, body, quote }
}

/** 结构化比较两份传音草稿节点数组是否语义等价（避免仅因数组引用重建触发输入框重绘与光标跳尾） */
export function chatDraftNodesEqual(
  left: readonly ChatDraftNode[],
  right: readonly ChatDraftNode[],
): boolean {
  if (left === right) return true
  if (left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (a.type !== b.type) return false
    if (a.type === 'text' && b.type === 'text') {
      if (a.text !== b.text) return false
    } else if (a.type === 'token' && b.type === 'token') {
      if (a.id !== b.id || a.raw !== b.raw) return false
    }
  }
  return true
}

interface ChatDraftState {
  playerId: string | null
  drafts: ReadonlyMap<string, ChatDraft>
  focusKey: string | null
  activate: (playerId: string | null) => void
  setNodes: (key: string, nodes: readonly ChatDraftNode[]) => void
  edit: (key: string, update: (draft: ChatDraft) => ChatDraftUpdate) => void
  /** 向草稿末尾追加受信任标记（自动封装为不可编辑原子芯片）或纯文本；超长返回 false */
  append: (key: string, text: string) => boolean
  requestFocus: (key: string) => void
  consumeFocus: (key: string) => void
}

export const useChatDraftStore = create<ChatDraftState>((set, get) => ({
  playerId: null,
  drafts: new Map(),
  focusKey: null,
  activate: playerId => {
    if (get().playerId !== playerId) set({ playerId, drafts: new Map(), focusKey: null })
  },
  setNodes: (key, nodes) => {
    get().edit(key, previous => ({ ...previous, nodes }))
  },
  edit: (key, update) => {
    set(state => {
      const previous = state.drafts.get(key) ?? EMPTY_CHAT_DRAFT
      const rawNext = update(previous)
      const nextNodes = rawNext.nodes !== undefined
        ? rawNext.nodes
        : rawNext.body !== undefined && rawNext.body !== previous.body
          ? (rawNext.body ? [{ type: 'text' as const, text: rawNext.body }] : [])
          : previous.nodes
      const next = buildDraft(nextNodes, rawNext.quote)
      if (
        next.body === previous.body &&
        next.quote === previous.quote &&
        chatDraftNodesEqual(next.nodes, previous.nodes)
      ) {
        return state
      }
      const drafts = new Map(state.drafts)
      if (next.nodes.length > 0 || next.quote) drafts.set(key, next)
      else drafts.delete(key)
      return { drafts }
    })
  },
  append: (key, text) => {
    const trimmed = text.trim()
    if (!trimmed) return true
    const previous = get().drafts.get(key) ?? EMPTY_CHAT_DRAFT
    const tokenNode = createDraftTokenNode(trimmed)
    const appendedNode: ChatDraftNode = tokenNode ?? { type: 'text', text: trimmed }

    // 末尾已有非空白内容时补一个空格分隔，确保多个分享芯片之间可读且方便落光标
    const nextNodes: ChatDraftNode[] = [...previous.nodes]
    const last = nextNodes[nextNodes.length - 1]
    if (last) {
      const needsSpace = last.type === 'token' || !/\s$/.test(last.text)
      if (needsSpace) nextNodes.push({ type: 'text', text: ' ' })
    }
    nextNodes.push(appendedNode)

    const normalized = normalizeDraftNodes(nextNodes)
    if (getDraftSerializedLength(normalized) > MAX_CHAT_BODY_LENGTH) return false
    get().edit(key, draft => ({ ...draft, nodes: normalized }))
    return true
  },
  requestFocus: focusKey => set({ focusKey }),
  consumeFocus: key => { if (get().focusKey === key) set({ focusKey: null }) },
}))
