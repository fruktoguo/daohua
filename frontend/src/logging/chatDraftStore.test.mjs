import test from 'node:test'
import assert from 'node:assert/strict'
import { parseChatMarkup } from '../game/chatMarkup.ts'
import {
  alignUtf16CodeUnitOffset,
  clampDraftNodesToLimit,
  createDraftTokenNode,
  EMPTY_CHAT_DRAFT,
  mapCaretOffsetAfterClamp,
  MAX_CHAT_BODY_LENGTH,
  serializeChatDraftNodes,
  useChatDraftStore,
} from './chatDraftStore.ts'
import { conversationKey } from './chatService.ts'

test('手机切页前写入的链接和引文不丢失、不会串会话或跨账号', () => {
  const store = useChatDraftStore.getState
  const world = conversationKey('world', '')
  const party = conversationKey('party', 'party-a')
  const quote = { messageId: 'm1', senderName: '道友', body: '早上好' }
  store().activate('player-a')
  store().edit(world, () => ({ body: '已有草稿', quote }))
  assert.equal(store().append(world, '{{item:item.example:0}}'), true)
  store().requestFocus(world)
  assert.equal(store().focusKey, world)
  store().consumeFocus(party)
  assert.equal(store().focusKey, world)
  store().consumeFocus(world)
  assert.equal(store().focusKey, null)

  const worldDraft = store().drafts.get(world)
  assert.ok(worldDraft)
  assert.equal(worldDraft.body, '已有草稿 {{item:item.example:0}}')
  assert.deepEqual(worldDraft.quote, quote)
  assert.equal(worldDraft.nodes.length, 2)
  assert.deepEqual(worldDraft.nodes[0], { type: 'text', text: '已有草稿 ' })
  assert.equal(worldDraft.nodes[1].type, 'token')
  if (worldDraft.nodes[1].type === 'token') {
    assert.equal(worldDraft.nodes[1].raw, '{{item:item.example:0}}')
    assert.equal(worldDraft.nodes[1].segment.type, 'item')
  }

  assert.equal(store().append(world, '道'.repeat(200)), false)
  assert.deepEqual(store().drafts.get(party) ?? EMPTY_CHAT_DRAFT, EMPTY_CHAT_DRAFT)
  store().edit(world, current => ({ ...current, quote: null }))
  assert.equal(store().drafts.get(world)?.body, '已有草稿 {{item:item.example:0}}')
  store().activate('player-b')
  assert.equal(store().drafts.size, 0)
})

test('结构化草稿防篡改：分享芯片原样保留，纯文本手打原始标记自动防伪降级', () => {
  const realToken = createDraftTokenNode('{{item:equipment.weapon-sword-t1-iron:20}}')
  assert.ok(realToken)

  const serialized = serializeChatDraftNodes([
    { type: 'text', text: '真装备 ' },
    realToken,
    { type: 'text', text: ' 假装备 {{item:equipment.weapon-sword-t1-iron:99}}' },
  ])

  const parsed = parseChatMarkup(serialized)
  const itemSegments = parsed.filter(seg => seg.type === 'item')
  assert.equal(itemSegments.length, 1, '仅受信任原子芯片应被解析为物品胶囊')
  assert.equal(itemSegments[0].enhancementLevel, 20)
  assert.ok(
    parsed.some(seg => seg.type === 'text' && seg.text.includes('item:equipment.weapon-sword-t1-iron:99')),
    '手打的伪造标记应以纯文本保留而非解析为物品胶囊',
  )
})

test('clampDraftNodesToLimit 超限时优先保留原子芯片并截断纯文本', () => {
  const token = createDraftTokenNode('{{item:equipment.weapon-sword-t1-iron:20}}')
  assert.ok(token)

  const { nodes, truncated } = clampDraftNodesToLimit([
    token,
    { type: 'text', text: '道'.repeat(MAX_CHAT_BODY_LENGTH) },
  ])
  assert.equal(truncated, true)
  assert.equal(nodes[0]?.type, 'token')
  assert.ok(serializeChatDraftNodes(nodes).length <= MAX_CHAT_BODY_LENGTH)
})

test('alignUtf16CodeUnitOffset 与 mapCaretOffsetAfterClamp：防劈裂 Emoji 代理对且芯片前截断不越过芯片跳尾', () => {
  // '剑😀道' 的 UTF-16 索引：0='剑', 1=高代理, 2=低代理, 3='道'
  const emojiText = '剑😀道'
  assert.equal(alignUtf16CodeUnitOffset(emojiText, 2, 'backward'), 1)
  assert.equal(alignUtf16CodeUnitOffset(emojiText, 2, 'forward'), 3)
  assert.equal(alignUtf16CodeUnitOffset(emojiText, 1, 'backward'), 1)
  assert.equal(alignUtf16CodeUnitOffset(emojiText, 3, 'backward'), 3)

  const token = createDraftTokenNode('{{item:item.ganwu:0}}')
  assert.ok(token)
  const beforeNodes = [
    { type: 'text', text: '道'.repeat(190) },
    token,
    { type: 'text', text: '尾部补充' },
  ]
  const { nodes: clamped, truncated } = clampDraftNodesToLimit(beforeNodes, MAX_CHAT_BODY_LENGTH)
  assert.equal(truncated, true)
  assert.equal(clamped.length, 2)
  assert.equal(clamped[0].type, 'text')
  assert.equal(clamped[1].type, 'token')
  const keptTextLen = clamped[0].type === 'text' ? clamped[0].text.length : 0

  // 光标原本位于芯片前方（偏移 185 > keptTextLen）：映射后必须紧贴在芯片左侧（keptTextLen），绝不能越过芯片跳到 keptTextLen + 1
  assert.equal(mapCaretOffsetAfterClamp(beforeNodes, clamped, 185), keptTextLen)
  // 光标原本位于芯片紧右侧（190 + 1 = 191）：映射后保持在芯片右侧（keptTextLen + 1）
  assert.equal(mapCaretOffsetAfterClamp(beforeNodes, clamped, 191), keptTextLen + 1)
  // 光标位于前半段未截断区域（偏移 12）：原位保留
  assert.equal(mapCaretOffsetAfterClamp(beforeNodes, clamped, 12), 12)
})
