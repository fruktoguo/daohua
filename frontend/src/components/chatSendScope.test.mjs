import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import * as jsx from 'react/jsx-runtime'
import * as chat from '../logging/chatService.ts'

// 每次取表单都重新挂载输入框，复用真实会话服务和提交闭包；手动推进贴图准备和回执。
function load(file, dependencies) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'tsx', jsx: 'automatic', format: 'cjs' })
  const module = { exports: {} }
  compileFunction(code, ['module', 'require'])(module, name => dependencies[name] ?? {})
  return module.exports
}

const partyKey = chat.conversationKey('party', 'A')
const nodeKey = chat.conversationKey('nearby', 'X')
const friendKey = id => chat.conversationKey('friend', chat.friendScopeKey('me', id))

function chatFixture() {
  const current = {
    generation: 1, party: { partyId: 'A' }, activeFriendId: 'a', friends: [{ playerId: 'a' }, { playerId: 'b' }],
    incomingRequests: [], outgoingRequests: [],
  }
  const game = { playerId: 'me', world: { nodeId: 'X' }, setNotice: () => {} }
  const draft = { body: '旧队图片', nodes: [] }
  const drafts = new Map([[partyKey, draft], [nodeKey, draft],
    [friendKey('a'), { body: '给甲', nodes: [] }], [friendKey('b'), { body: '给乙', nodes: [] }]])
  const submitted = [], preparations = [], receipts = []
  const store = state => Object.assign(select => select(state), { getState: () => state })
  chat.chatService.reset()
  chat.chatService.activate('me')
  const dependencies = {
    'react/jsx-runtime': jsx,
    react: {
      memo: component => component, useRef: current => ({ current }), useMemo: fn => fn(), useState: initial => [initial, () => {}],
      useEffect: () => {}, useLayoutEffect: () => {}, useSyncExternalStore: (_, snapshot) => snapshot(),
    },
    '../i18n': { useT: () => key => key },
    '../game/gameStore': { useGameStore: store(game) },
    '../game/socialStore': { useSocialStore: store(current) },
    './gameStore': { useGameStore: store(game) },
    './socialStore': { useSocialStore: store(current) },
    '../game/zongmenStore': { useZongmenStore: store({}) },
    './useChatImageLease': { useChatImageGeneration: () => current.generation },
    './Modal': { useModalLayerOpen: () => false },
    './LogFeed': { toChatFeedItems: () => [], useStickyScroll: () => ({}) },
    '../logging/chatService': chat,
    '../logging/chatDraftStore': {
      useChatDraftStore: store({ drafts, edit: (key, fn) => drafts.set(key, fn(drafts.get(key))) }),
      EMPTY_CHAT_DRAFT: { body: '' }, hasSendableDraftContent: () => true, MAX_CHAT_BODY_LENGTH: 100,
    },
    '../game/chatStickerService': { chatStickerService: {
      getGeneration: () => current.generation,
      prepareDraftStickersForSend: body => new Promise(resolve => { preparations.push(() => resolve({ ok: true, body })) }),
    } },
    '../network/gameClient': { gameClient: { sendChat: (channel, body, target, quote, done) => {
      submitted.push([channel, target, body]); receipts.push(done); return true
    } } },
  }
  dependencies['../game/chatShare'] = load('../game/chatShare.ts', dependencies)
  const { ChatChannelPanel, FriendChannelPanel } = load('./ChatPanel.tsx', dependencies)
  function form(channel = 'party') {
    const composer = channel === 'friend'
      ? FriendChannelPanel().props.children[1].props.children[1]
      : ChatChannelPanel({ channel }).props.children[1]
    const session = composer.type(composer.props)
    return session.type(session.props).props
  }
  const submit = channel => form(channel).onSubmit({ preventDefault() {} })
  return { current, game, draft, drafts, submit, submitted, preparations, receipts, form }
}

const tick = () => new Promise(resolve => setImmediate(resolve))

test('准备贴图时换队，不把旧队草稿发给新队；回到原队后可重发', async () => {
  const { submit, current, preparations, submitted, drafts, draft, receipts } = chatFixture()
  submit()
  current.party = { partyId: 'B' }
  preparations.shift()()
  await tick()
  assert.deepEqual(submitted, [])
  assert.equal(drafts.get(partyKey), draft)
  current.party = { partyId: 'A' }
  submit()
  preparations.shift()()
  await tick()
  assert.deepEqual(submitted, [['party', undefined, '旧队图片']])
  receipts.shift()(true)
  await tick()
  assert.equal(drafts.get(partyKey).body, '')
})

test('好友切换回来后旧图仍在准备或等待回执，不得重发；另一位好友不受阻，等待期新增草稿保留', async () => {
  const { current, submit, preparations, submitted, drafts, receipts, form } = chatFixture()
  submit('friend')
  current.activeFriendId = 'b'
  submit('friend')
  current.activeFriendId = 'a'
  submit('friend')
  assert.equal(preparations.length, 2)
  assert.equal(form('friend').children.at(-1).props.disabled, true)
  preparations.shift()()
  preparations.shift()()
  await tick()
  assert.deepEqual(submitted, [['friend', 'a', '给甲'], ['friend', 'b', '给乙']])
  submit('friend')
  assert.equal(preparations.length, 0)
  drafts.set(friendKey('a'), { body: '等待期间新增内容', nodes: [] })
  receipts.shift()(true)
  receipts.shift()(false)
  await tick()
  assert.equal(drafts.get(friendKey('a')).body, '等待期间新增内容')
  assert.equal(drafts.get(friendKey('b')).body, '给乙')
  assert.equal(form('friend').children.at(-1).props.disabled, false)
  current.activeFriendId = 'b'
  assert.equal(form('friend').children.at(-1).props.disabled, false)
})

test('附近贴图准备时离开再返回同一节点只发一次；到达其他节点时不发也不清原稿', async () => {
  const { game, submit, preparations, receipts, submitted, drafts, draft } = chatFixture()
  submit('nearby')
  game.world.nodeId = 'Y'
  preparations.shift()()
  await tick()
  assert.deepEqual(submitted, [])
  assert.equal(drafts.get(nodeKey), draft)
  game.world.nodeId = 'X'
  submit('nearby')
  game.world.nodeId = 'Y'
  game.world.nodeId = 'X'
  submit('nearby')
  for (const finish of preparations) finish()
  await tick()
  assert.equal(submitted.length, 1)
  receipts.shift()(true)
  await tick()
  assert.equal(drafts.get(nodeKey).body, '')
})

test('新会话可在相同队伍发图，上一会话的迟到回执不能解除新等待或清稿', async () => {
  const { submit, current, preparations, receipts, form, drafts, draft } = chatFixture()
  submit()
  preparations.shift()()
  await tick()
  current.generation++
  submit()
  assert.equal(preparations.length, 1)
  receipts.shift()(true)
  await tick()
  assert.equal(form().children.at(-1).props.disabled, true)
  assert.equal(drafts.get(partyKey), draft)
  preparations.shift()()
  await tick()
  receipts.shift()(true)
  await tick()
  assert.equal(drafts.get(partyKey).body, '')
})
