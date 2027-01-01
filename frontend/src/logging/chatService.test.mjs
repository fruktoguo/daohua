import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chatService,
  selectAggregateMessages,
  selectChannelMessages,
  selectFriendMessages,
} from './chatService.ts'

const message = (id, channel, scopeKey, body, sentAtMs, senderId = 'p-sender', senderName = '青云子') => ({
  messageId: id, channel, scopeKey, senderId, senderName, body, sentAtUnixMilliseconds: sentAtMs,
})

test('chatService：实时消息按会话分组、同 ID 去重、组内时间正序', () => {
  chatService.reset()
  chatService.activate('p-self')
  chatService.appendMessage(message('m2', 'world', '', '第二条', 2000))
  chatService.appendMessage(message('m1', 'world', '', '第一条', 1000))
  chatService.appendMessage(message('m1', 'world', '', '第一条', 1000))

  const snapshot = chatService.getSnapshot()
  const world = selectChannelMessages(snapshot, 'world')
  assert.deepEqual(world.map(entry => entry.body), ['第一条', '第二条'])
  assert.equal(snapshot.receivedCount, 2)
})

test('chatService：历史回放整段替换会话并登记作用域键', () => {
  chatService.reset()
  chatService.activate('p-self')
  chatService.appendMessage(message('stale', 'nearby', 'node-a', '旧节点消息', 500))
  chatService.applyHistory({
    channel: 'nearby',
    scopeKey: 'node-b',
    targetPlayerId: null,
    messages: [message('h1', 'nearby', 'node-b', '新节点消息', 1000)],
  })

  const snapshot = chatService.getSnapshot()
  assert.deepEqual(selectChannelMessages(snapshot, 'nearby').map(entry => entry.body), ['新节点消息'])
})

test('chatService：好友私聊按 targetPlayerId 登记的作用域键隔离不同会话', () => {
  chatService.reset()
  chatService.activate('p-self')
  chatService.applyHistory({
    channel: 'friend',
    scopeKey: 'a:b',
    targetPlayerId: 'friend-a',
    messages: [message('f1', 'friend', 'a:b', '给甲的密语', 1000)],
  })
  chatService.applyHistory({
    channel: 'friend',
    scopeKey: 'a:c',
    targetPlayerId: 'friend-b',
    messages: [message('f2', 'friend', 'a:c', '给乙的密语', 2000)],
  })

  const snapshot = chatService.getSnapshot()
  assert.deepEqual(selectFriendMessages(snapshot, 'friend-a').map(entry => entry.body), ['给甲的密语'])
  assert.deepEqual(selectFriendMessages(snapshot, 'friend-b').map(entry => entry.body), ['给乙的密语'])
})

test('chatService：综合分组只合并好友私聊与队伍群聊，不包含世界/附近', () => {
  chatService.reset()
  chatService.activate('p-self')
  chatService.applyHistory({
    channel: 'party', scopeKey: 'party-1', targetPlayerId: null,
    messages: [message('p1', 'party', 'party-1', '队伍消息', 3000)],
  })
  chatService.applyHistory({
    channel: 'friend', scopeKey: 'a:b', targetPlayerId: 'friend-a',
    messages: [message('f1', 'friend', 'a:b', '好友消息', 1000)],
  })
  chatService.appendMessage(message('w1', 'world', '', '世界消息', 2000))
  chatService.appendMessage(message('n1', 'nearby', 'node-a', '附近消息', 2500))

  const aggregate = selectAggregateMessages(chatService.getSnapshot())
  assert.deepEqual(aggregate.map(entry => entry.body), ['好友消息', '队伍消息'])
})

test('chatService：每个会话只保留最近 100 条', () => {
  chatService.reset()
  chatService.activate('p-self')
  for (let index = 0; index < 130; index += 1) {
    chatService.appendMessage(message(`m${index}`, 'world', '', `第 ${index} 条`, 1000 + index))
  }

  const world = selectChannelMessages(chatService.getSnapshot(), 'world')
  assert.equal(world.length, 100)
  assert.equal(world[0].body, '第 30 条')
  assert.equal(world[99].body, '第 129 条')
})

test('满缓存时打开久未联系的好友，历史回放和后续其他会话来信都不挤掉当前页', () => {
  chatService.reset()
  chatService.activate('me')
  const receive = i => chatService.appendMessage(message(`n${i}`, 'friend', `f${i}:me`, '新消息', 1000 + i))
  for (let i = 0; i < 24; i++) receive(i)
  const leave = chatService.keepVisible('friend', 'me:old')
  try {
    chatService.applyHistory({
      channel: 'friend', scopeKey: 'me:old', targetPlayerId: 'old',
      messages: [message('old', 'friend', 'me:old', '旧消息', 1)],
    })
    for (let i = 24; i < 50; i++) receive(i)
    const snapshot = chatService.getSnapshot()
    assert.equal(snapshot.conversations.size, 24)
    assert.equal(selectFriendMessages(snapshot, 'old')[0]?.body, '旧消息')
    assert.equal(selectFriendMessages(snapshot, 'f49')[0]?.body, '新消息')
  } finally {
    leave()
  }
  receive(50)
  assert.deepEqual(selectFriendMessages(chatService.getSnapshot(), 'old'), [])
})

test('历史与实时点赞乱序时，分别保留最新总数和本人状态，不新增消息或未读', () => {
  chatService.reset()
  chatService.activate('me')
  const messages = [message('m', 'world', '', '你好', 123)]
  chatService.appendMessage(messages[0])
  const apply = (actorId, likeVersion, likeCount, liked) => chatService.applyLike({ channel: 'world', scopeKey: '', messageId: 'm', actorId, likeVersion, likeCount, liked })
  apply('other', 3, 2, true)
  apply('me', 2, 1, true)
  assert.equal(chatService.getSnapshot().receivedCount, 1)
  chatService.applyHistory({ channel: 'world', scopeKey: '', messages })
  apply('other', 1, 1, true)
  let [current] = selectChannelMessages(chatService.getSnapshot(), 'world')
  assert.equal(current.likeCount, 2)
  assert.equal(current.likedByMe, true)
  apply('me', 4, 1, false)
  ;[current] = selectChannelMessages(chatService.getSnapshot(), 'world')
  assert.equal(current.likeCount, 1)
  assert.equal(current.likedByMe, false)
})

test('私聊历史尚未返回时也只读选中好友的作用域', () => {
  chatService.reset()
  chatService.activate('me')
  chatService.appendMessage(message('a', 'friend', 'friend-a:me', '只给甲', 1000))
  chatService.appendMessage(message('b', 'friend', 'friend-b:me', '只给乙', 1001))
  assert.deepEqual(selectFriendMessages(chatService.getSnapshot(), 'friend-b').map(entry => entry.body), ['只给乙'])
})

test('chatService：实时消息与历史回放完整透传发送者最高排名徽标（缺省归 null）', () => {
  chatService.reset()
  chatService.activate('me')
  const badge = { boardId: 'duel', kind: 'duel', techniqueId: null, rank: 1 }
  chatService.appendMessage({ ...message('r1', 'world', '', '带榜发言', 1000), senderTopRank: badge })
  chatService.appendMessage(message('r2', 'world', '', '未上榜发言', 1001))

  const live = selectChannelMessages(chatService.getSnapshot(), 'world')
  assert.deepEqual(live[0].senderTopRank, badge)
  assert.equal(live[1].senderTopRank, null)

  chatService.applyHistory({
    channel: 'world',
    scopeKey: '',
    messages: [{ ...message('r3', 'world', '', '历史带榜', 1002), senderTopRank: { boardId: 'technique.alchemy', kind: 'technique', techniqueId: 'alchemy', rank: 3 } }],
  })
  const history = selectChannelMessages(chatService.getSnapshot(), 'world')
  assert.deepEqual(history[0].senderTopRank, { boardId: 'technique.alchemy', kind: 'technique', techniqueId: 'alchemy', rank: 3 })
})
