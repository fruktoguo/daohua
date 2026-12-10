import test from 'node:test'
import assert from 'node:assert/strict'
import {
  computeTotalLogUnreadBadge,
  notifyIncomingChatMessage,
  notifyIncomingLogEvents,
  useLogUnreadStore,
} from './logUnreadStore.ts'

test('logUnreadStore：消息未读计数递增、切换分组自动清零、战斗分组严格不计未读', () => {
  useLogUnreadStore.getState().resetAll()
  useLogUnreadStore.getState().setActiveGroup('all')

  // 1. 收到世界频道消息：world 未读 +1，all 作为当前选中激活组保持 0
  notifyIncomingChatMessage({
    messageId: 'msg-1',
    channel: 'world',
    scopeKey: '',
    senderId: 'other-player',
    senderName: '道友甲',
    body: '世界好',
    sentAtUnixMilliseconds: 1000,
  }, 'self-player')

  let state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.world, 1)
  assert.equal(state.unreadCounts.all, 0)

  // 2. 自己发出的消息严格不计未读
  notifyIncomingChatMessage({
    messageId: 'msg-2',
    channel: 'world',
    scopeKey: '',
    senderId: 'self-player',
    senderName: '自己',
    body: '我发的话',
    sentAtUnixMilliseconds: 1001,
  }, 'self-player')

  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.world, 1)

  // 3. 收到队伍消息：party +1，且因当前激活在 all，all 保持 0；若切到 world，再收队伍消息 all 应 +1
  useLogUnreadStore.getState().setActiveGroup('world')
  state = useLogUnreadStore.getState()
  // 切换到 world 时，world 未读自动清零！
  assert.equal(state.unreadCounts.world, 0)

  notifyIncomingChatMessage({
    messageId: 'msg-3',
    channel: 'party',
    scopeKey: 'party-1',
    senderId: 'teammate',
    senderName: '队友',
    body: '准备开怪',
    sentAtUnixMilliseconds: 1002,
  }, 'self-player')

  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.party, 1)
  assert.equal(state.unreadCounts.all, 1)

  // 4. 收到日志批次：system 增加未读，combat 严格不增加未读
  notifyIncomingLogEvents([
    { sequence: 1, timestampUnixMilliseconds: 1003, template: '系统提示：服务器将在 10 分钟后维护', channel: 'system' },
    { sequence: 2, timestampUnixMilliseconds: 1004, template: '你施放 连环，对铁甲熊造成 141.92 点伤害。', channel: 'combat' },
  ])

  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.system, 1)
  assert.equal(state.unreadCounts.combat, 0, '战斗频道绝不增加未读')
  assert.equal(state.unreadCounts.all, 2)

  // 5. 切换到 party：party 清零，同时综合（all）同步扣回已消化的 party 份额（仅剩 system 的 1 条）
  useLogUnreadStore.getState().setActiveGroup('party')
  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.party, 0)
  assert.equal(state.unreadCounts.system, 1)
  assert.equal(state.unreadCounts.all, 1)

  // 再切换到 system：剩余系统份额消化完毕，综合（all）同步归零无残留幽灵红点
  useLogUnreadStore.getState().setActiveGroup('system')
  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.system, 0)
  assert.equal(state.unreadCounts.all, 0)

  // 6. resetAll 全部清零
  useLogUnreadStore.getState().resetAll()
  state = useLogUnreadStore.getState()
  assert.equal(state.activeGroup, 'all', 'resetAll 必须将激活分组复位回 all')
  assert.equal(state.unreadCounts.system, 0)
  assert.equal(state.unreadCounts.all, 0)
})

test('logUnreadStore：停留在好友频道收私聊不计未读，分项读完 friend/party/system 后综合零幽灵红点', () => {
  useLogUnreadStore.getState().resetAll()
  useLogUnreadStore.getState().setActiveGroup('friend')

  // 1. 当前激活在 friend 时收到好友私聊：friend 与 all 均不得增加未读
  notifyIncomingChatMessage({
    messageId: 'f-1',
    channel: 'friend',
    scopeKey: 'friend-a',
    senderId: 'friend-a',
    senderName: '挚友甲',
    body: '在吗',
    sentAtUnixMilliseconds: 2000,
  }, 'self-player')

  let state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.friend, 0)
  assert.equal(state.unreadCounts.all, 0)
  assert.equal(state.friendUnreadInAll, 0)

  // 2. 切到 world 后依次收到 1 条好友私聊、1 条队伍消息、2 条系统日志 -> all = 4
  useLogUnreadStore.getState().setActiveGroup('world')
  notifyIncomingChatMessage({
    messageId: 'f-2',
    channel: 'friend',
    scopeKey: 'friend-a',
    senderId: 'friend-a',
    senderName: '挚友甲',
    body: '速来秘境',
    sentAtUnixMilliseconds: 2001,
  }, 'self-player')
  notifyIncomingChatMessage({
    messageId: 'p-2',
    channel: 'party',
    scopeKey: 'party-1',
    senderId: 'teammate',
    senderName: '队友',
    body: '集合',
    sentAtUnixMilliseconds: 2002,
  }, 'self-player')
  notifyIncomingLogEvents([
    { sequence: 10, timestampUnixMilliseconds: 2003, template: '系统一', channel: 'system', count: 2 },
  ])

  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.friend, 1)
  assert.equal(state.unreadCounts.party, 1)
  assert.equal(state.unreadCounts.system, 2)
  assert.equal(state.unreadCounts.all, 4)

  // 3. 逐个切入 friend -> party -> system 分项读完后，综合未读必须精确归零
  useLogUnreadStore.getState().setActiveGroup('friend')
  assert.equal(useLogUnreadStore.getState().unreadCounts.all, 3)
  useLogUnreadStore.getState().setActiveGroup('party')
  assert.equal(useLogUnreadStore.getState().unreadCounts.all, 2)
  useLogUnreadStore.getState().setActiveGroup('system')
  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.all, 0)
  assert.equal(state.friendUnreadInAll, 0)
  assert.equal(state.partyUnreadInAll, 0)
  assert.equal(state.systemUnreadInAll, 0)
})

test('logUnreadStore：移动端日志面板隐藏时不吞掉未读，切回可见并阅读综合后底部汇总角标精确归零', () => {
  useLogUnreadStore.getState().setPanelVisible(true)
  useLogUnreadStore.getState().resetAll()
  useLogUnreadStore.getState().setActiveGroup('all')

  // 1. 移动端不在日志 Tab：面板隐藏但 activeGroup 仍停在 all
  useLogUnreadStore.getState().setPanelVisible(false)

  notifyIncomingLogEvents([
    { sequence: 21, timestampUnixMilliseconds: 3001, template: '系统公告', channel: 'system', count: 1 },
  ])
  notifyIncomingChatMessage({
    messageId: 'f-mobile-1',
    channel: 'friend',
    scopeKey: 'friend-b',
    senderId: 'friend-b',
    senderName: '道友乙',
    body: '私聊消息',
    sentAtUnixMilliseconds: 3002,
  }, 'self-player')
  notifyIncomingChatMessage({
    messageId: 'w-mobile-1',
    channel: 'world',
    scopeKey: '',
    senderId: 'world-user',
    senderName: '路人',
    body: '世界发言',
    sentAtUnixMilliseconds: 3003,
  }, 'self-player')

  let state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.system, 1, '隐藏态不得因 activeGroup=all 吞掉系统未读')
  assert.equal(state.unreadCounts.friend, 1, '隐藏态不得吞掉好友私聊未读')
  assert.equal(state.unreadCounts.all, 2, '综合未读应累计系统与好友份额')
  assert.equal(state.unreadCounts.world, 1)
  assert.equal(computeTotalLogUnreadBadge(state.unreadCounts), 3)

  // 2. 用户打开日志 Tab（panelVisible: false -> true，当前在 all）：综合自动消化，底部角标仅剩独立频道 world=1
  useLogUnreadStore.getState().setPanelVisible(true)
  state = useLogUnreadStore.getState()
  assert.equal(state.unreadCounts.all, 0)
  assert.equal(state.unreadCounts.system, 0)
  assert.equal(
    computeTotalLogUnreadBadge(state.unreadCounts),
    1,
    '阅读综合后即使 friend 分项保留子签计数，底部汇总角标也不得卡死残留好友红点',
  )

  // 3. 再切到 world 阅读完毕，底部总角标彻底清零
  useLogUnreadStore.getState().setActiveGroup('world')
  state = useLogUnreadStore.getState()
  assert.equal(computeTotalLogUnreadBadge(state.unreadCounts), 0)
})
