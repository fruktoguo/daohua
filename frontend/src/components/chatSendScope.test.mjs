import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { compileFunction } from 'node:vm'
import { transformSync } from 'esbuild'
import * as jsx from 'react/jsx-runtime'

// 真实输入框提交闭包和会话解析器；只驱动一次渲染，手动控制贴图准备和换队的先后。
function load(file, dependencies) {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const { code } = transformSync(source, { loader: 'tsx', jsx: 'automatic', format: 'cjs' })
  const module = { exports: {} }
  compileFunction(code, ['module', 'require'])(module, name => dependencies[name] ?? {})
  return module.exports
}

test('准备贴图时换队，不把旧队草稿发给新队；回到原队后可重发', async () => {
  const current = { party: { partyId: 'A' } }
  const game = { playerId: 'me', world: {}, setNotice: () => {} }
  const draft = { body: '旧队图片', nodes: [] }
  const drafts = new Map([['party:A', draft]])
  const submitted = []
  const store = state => Object.assign(select => select(state), { getState: () => state })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  let prepared
  const dependencies = {
    'react/jsx-runtime': jsx,
    react: {
      memo: component => component, useRef: current => ({ current }), useMemo: fn => fn(), useState: initial => [initial, () => {}],
      useEffect: () => {}, useLayoutEffect: () => {}, useSyncExternalStore: () => ({ revision: 1 }),
    },
    '../i18n': { useT: () => key => key },
    '../game/gameStore': { useGameStore: store(game) },
    '../game/socialStore': { useSocialStore: store(current) },
    './gameStore': { useGameStore: store(game) },
    './socialStore': { useSocialStore: store(current) },
    '../game/zongmenStore': { useZongmenStore: store({}) },
    './useChatImageLease': { useChatImageGeneration: () => 1 },
    './Modal': { useModalLayerOpen: () => false },
    './LogFeed': { toChatFeedItems: () => [], useStickyScroll: () => ({}) },
    '../logging/chatService': { chatService: {}, conversationKey: (channel, scope) => `${channel}:${scope}`, selectChannelMessages: () => [] },
    '../logging/chatDraftStore': {
      useChatDraftStore: store({ drafts, edit: (key, fn) => drafts.set(key, fn(drafts.get(key))) }),
      EMPTY_CHAT_DRAFT: { body: '' }, hasSendableDraftContent: () => true, MAX_CHAT_BODY_LENGTH: 100,
    },
    '../game/chatStickerService': { chatStickerService: {
      getGeneration: () => 1,
      prepareDraftStickersForSend: body => new Promise(resolve => { prepared = () => resolve({ ok: true, body }) }),
    } },
    '../network/gameClient': { gameClient: { sendChat: (channel, body, _, quote, done) => { submitted.push(body); done(true); return true } } },
  }
  dependencies['../game/chatShare'] = load('../game/chatShare.ts', dependencies)
  const { ChatChannelPanel } = load('./ChatPanel.tsx', dependencies)
  function submit() {
    const composer = ChatChannelPanel({ channel: 'party' }).props.children[1]
    const session = composer.type(composer.props)
    session.type(session.props).props.onSubmit({ preventDefault() {} })
  }
  submit()
  current.party = { partyId: 'B' }
  prepared()
  await tick()
  assert.deepEqual(submitted, [])
  assert.equal(drafts.get('party:A'), draft)
  current.party = { partyId: 'A' }
  submit()
  prepared()
  await tick()
  assert.deepEqual(submitted, ['旧队图片'])
  assert.equal(drafts.get('party:A').body, '')
})
