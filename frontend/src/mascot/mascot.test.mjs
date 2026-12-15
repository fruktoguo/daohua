import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Live2DPhysicsSystem } from './physics.ts'
import { Live2DAnimator, MASCOT_MOTIONS } from './motions.ts'
import {
  clampMascotScale,
  MASCOT_DEFAULT_SCALE,
  MASCOT_MAX_SCALE,
  MASCOT_MIN_SCALE,
  MASCOT_PREFS_STORAGE_KEY,
  persistMascotPrefs,
  readStoredMascotPrefs,
} from './mascotStore.ts'
import {
  computeBubbleAgeRanks,
  enqueueBroadcastBubble,
  estimateSpeakDurationSec,
  markBubbleExiting,
  MASCOT_MAX_VISIBLE_BUBBLES,
  removeBubbleById,
} from './mascotBubbleQueue.ts'
import {
  createMascotEventTrackerState,
  evaluateIncomingChatBroadcast,
  evaluateMarketOrderDiff,
  evaluateMascotGameEvents,
  isNotableLootItem,
  isPlayerMentionedInChat,
} from './mascotEvents.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const modelData = JSON.parse(fs.readFileSync(path.join(__dirname, 'qingdengModelData.json'), 'utf8'))

test('青灯模型清单图集 UV 与参数上限收敛校验（转动幅度 <= 15°）', () => {
  assert.equal(modelData.layers.length, 76)
  assert.ok(modelData.atlases.diffuse.width % 2 === 0 && modelData.atlases.diffuse.height % 2 === 0)
  assert.ok(modelData.atlases.normal.width % 2 === 0 && modelData.atlases.normal.height % 2 === 0)

  let normalCount = 0
  for (const layer of modelData.layers) {
    const [u, v, uw, vh] = layer.uv
    assert.ok(u >= 0 && v >= 0 && uw > 0 && vh > 0 && u + uw <= 1.0001 && v + vh <= 1.0001, `invalid uv on ${layer.id}`)
    if (layer.nuv) {
      normalCount++
      const [nu, nv, nuw, nvh] = layer.nuv
      assert.ok(nu >= 0 && nv >= 0 && nuw > 0 && nvh > 0 && nu + nuw <= 1.0001 && nv + nvh <= 1.0001, `invalid nuv on ${layer.id}`)
    }
  }
  assert.equal(normalCount, 18)

  const paramById = new Map(modelData.parameters.map(p => [p.id, p]))
  assert.ok(Math.abs(paramById.get('ParamAngleX').max) <= 15)
  assert.ok(Math.abs(paramById.get('ParamAngleY').max) <= 15)
  assert.ok(Math.abs(paramById.get('ParamAngleZ').max) <= 15)
  assert.ok(Math.abs(paramById.get('ParamBodyAngleX').max) <= 12)
  assert.ok(Math.abs(paramById.get('ParamBodyLean').max) <= 15)
})

test('动画与物理极端叠加下所有转动角均严守 <= 15° 且非播报态严格闭嘴', () => {
  const physics = new Live2DPhysicsSystem(modelData.physics)
  const animator = new Live2DAnimator(modelData, physics)
  animator.pointerFollow = true

  for (const expr of modelData.expressions) {
    animator.setExpression(expr.id)
    for (const motion of MASCOT_MOTIONS) {
      animator.playMotion(motion.id)
      for (const px of [-1, 1]) {
        for (const py of [-1, 1]) {
          animator.pointerX = px
          animator.pointerY = py
          for (let step = 0; step < 30; step++) {
            const params = animator.update(1 / 30)
            const phys = physics.update(1 / 30, params)
            assert.ok(Math.abs(params.ParamAngleX) <= 15, `ParamAngleX=${params.ParamAngleX}`)
            assert.ok(Math.abs(params.ParamAngleY) <= 15, `ParamAngleY=${params.ParamAngleY}`)
            assert.ok(Math.abs(params.ParamAngleZ) <= 15, `ParamAngleZ=${params.ParamAngleZ}`)
            assert.ok(Math.abs(params.ParamBodyAngleX) <= 12, `ParamBodyAngleX=${params.ParamBodyAngleX}`)
            assert.ok(Math.abs(params.ParamBodyLean) <= 15, `ParamBodyLean=${params.ParamBodyLean}`)
            assert.ok(Math.abs(phys.bodyYaw) <= 12, `phys.bodyYaw=${phys.bodyYaw}`)
            assert.equal(params.ParamMouthOpenY, 0, `非播报态禁止张嘴: expr=${expr.id}, motion=${motion.id}`)
            assert.equal(params.ParamTongueOut, 0, `非播报态禁止吐舌: expr=${expr.id}, motion=${motion.id}`)
          }
        }
      }
    }
  }

  // 六部位点击互动同样严禁张嘴
  for (const zone of ['head', 'cheek', 'lantern', 'right_arm', 'left_arm', 'skirt']) {
    animator.triggerHit(zone)
    for (let step = 0; step < 40; step++) {
      const params = animator.update(1 / 30)
      assert.equal(params.ParamMouthOpenY, 0, `点击部位 ${zone} 不得张嘴`)
      assert.equal(params.ParamTongueOut, 0)
    }
  }
})

test('仅调用 speakFor 播报时张嘴，播报结束或 stopSpeaking 后平滑合嘴', () => {
  const physics = new Live2DPhysicsSystem(modelData.physics)
  const animator = new Live2DAnimator(modelData, physics)
  animator.setExpression('default')

  assert.equal(animator.update(1 / 30).ParamMouthOpenY, 0)
  assert.equal(animator.isSpeaking, false)

  animator.speakFor(1.2)
  let maxOpen = 0
  for (let step = 0; step < 25; step++) {
    maxOpen = Math.max(maxOpen, animator.update(1 / 30).ParamMouthOpenY)
  }
  assert.ok(maxOpen > 0.15, `播报期间应当张嘴，实测峰值=${maxOpen}`)
  assert.equal(animator.isSpeaking, true)

  // 主动停止播报后，经过平滑收口应完全闭合回 0
  animator.stopSpeaking()
  let lastOpen = 1
  for (let step = 0; step < 60; step++) {
    lastOpen = animator.update(1 / 30).ParamMouthOpenY
  }
  assert.equal(lastOpen, 0)
  assert.equal(animator.isSpeaking, false)
})

test('mascotStore 偏好持久化、默认折叠策略与缩放钳制', () => {
  const bag = new Map()
  const storage = {
    getItem: key => bag.get(key) ?? null,
    setItem: (key, val) => bag.set(key, val),
  }

  assert.equal(readStoredMascotPrefs(storage, false).collapsed, false)
  assert.equal(readStoredMascotPrefs(storage, true).collapsed, true)
  assert.equal(clampMascotScale(0.1), MASCOT_MIN_SCALE)
  assert.equal(clampMascotScale(9.9), MASCOT_MAX_SCALE)
  assert.equal(clampMascotScale(Number.NaN), MASCOT_DEFAULT_SCALE)

  persistMascotPrefs(
    {
      enabled: true,
      collapsed: false,
      position: { x: 120, y: 240 },
      scale: 1.25,
      pointerFollow: false,
      eventsEnabled: true,
    },
    storage,
  )
  assert.ok(bag.has(MASCOT_PREFS_STORAGE_KEY))
  const loaded = readStoredMascotPrefs(storage, true)
  assert.deepEqual(loaded.position, { x: 120, y: 240 })
  assert.equal(loaded.scale, 1.25)
  assert.equal(loaded.pointerFollow, false)
  assert.equal(loaded.collapsed, false)
})

test('高价值游戏事件并发追踪：建基线不误报、多类事件并发不互相吞噬、队列受阻与社交红点准确命中', () => {
  const tracker = createMascotEventTrackerState()
  const equipmentCatalog = [
    { equipmentId: 'equipment.sky-sword', name: '天枢古剑', slot: 'weapon', tier: 5, quality: 5 },
    { equipmentId: 'equipment.iron-blade', name: '精铁刀', slot: 'weapon', tier: 1, quality: 1 },
  ]
  const itemsCatalog = [
    { itemId: 'item.tome.qinglian', name: '青莲剑诀', description: '', kind: 'consumable', category: 'manual', tier: 3, sellPrice: 100, isTradable: true, usableBars: [], cooldownSeconds: 0, hitpointRestore: 0 },
    { itemId: 'item.broken-storage-bag', name: '破损的储物袋', description: '', kind: 'consumable', category: 'chest', tier: 2, sellPrice: 50, isTradable: true, usableBars: [], cooldownSeconds: 0, hitpointRestore: 0 },
  ]

  const base = {
    playerId: 'p1',
    realmLevel: 10,
    isPendingBreakthrough: false,
    jindanMaxGrade: 0,
    combatLosses: 0,
    duelLosses: 0,
    hpRatio: 1,
    inCombat: false,
    headQueueEntryId: 'q1',
    headQueueStatus: 'running',
    headQueueName: '青云采药',
    mailPendingCount: 0,
    mailForceRedDot: false,
    npcOfferBadgeCount: 0,
    partyInvitationId: null,
    partyInviterName: '',
    incomingFriendRequestIds: [],
    incomingFriendRequestNames: {},
    forumUnreadCount: 0,
    inventory: [],
    itemsCatalog,
    equipmentCatalog,
  }

  // 1. 首次建立基线，不误报
  assert.deepEqual(evaluateMascotGameEvents(tracker, base, 1_000), [])

  // 2. 同一刻并发发生「新传书 + 掉落稀世珍宝 + 收到组队邀请 + 队列受阻」，不同类事件全部输出不互相吞噬
  const burst = evaluateMascotGameEvents(
    tracker,
    {
      ...base,
      mailPendingCount: 1,
      headQueueStatus: 'blocked',
      partyInvitationId: 'party-77',
      partyInviterName: '墨渊真君',
      inventory: [
        { itemId: 'equipment.sky-sword', name: '天枢古剑', subCategory: 'weapon', amount: 1, tone: 'gold', glyph: '剑' },
      ],
    },
    5_000,
  )
  const kinds = burst.map(e => e.kind)
  assert.ok(kinds.includes('new_mail'))
  assert.ok(kinds.includes('rare_loot'))
  assert.ok(kinds.includes('party_invitation'))
  assert.ok(kinds.includes('queue_blocked'))

  // 3. 珍品识别：储物袋宝箱与地品以上装备命中，低阶铁刀排除
  assert.equal(isNotableLootItem({ itemId: 'item.broken-storage-bag', name: '破损的储物袋', subCategory: 'chest', amount: 1, tone: 'gold', glyph: '袋' }, itemsCatalog, equipmentCatalog), true)
  assert.equal(isNotableLootItem({ itemId: 'equipment.iron-blade', name: '精铁刀', subCategory: 'weapon', amount: 1, tone: 'jade', glyph: '刀' }, itemsCatalog, equipmentCatalog), false)

  // 4. 论坛提问回复与好友申请
  const socialEvt = evaluateMascotGameEvents(
    tracker,
    {
      ...base,
      mailPendingCount: 1,
      headQueueStatus: 'blocked',
      partyInvitationId: 'party-77',
      partyInviterName: '墨渊真君',
      forumUnreadCount: 2,
      incomingFriendRequestIds: ['req-1'],
      incomingFriendRequestNames: { 'req-1': '玄清道友' },
      inventory: [
        { itemId: 'equipment.sky-sword', name: '天枢古剑', subCategory: 'weapon', amount: 1, tone: 'gold', glyph: '剑' },
      ],
    },
    12_000,
  )
  assert.deepEqual(socialEvt.map(e => e.kind), ['friend_request', 'forum_reply'])
})

test('聊天实时提醒：精准检测 @ 艾特防撞名边界、引用回复与好友私聊', () => {
  assert.equal(isPlayerMentionedInChat('@青莲 快来打本', '青莲'), true)
  assert.equal(isPlayerMentionedInChat('打本吗＠青莲，缺奶', '青莲'), true)
  assert.equal(isPlayerMentionedInChat('@青莲剑仙 快来', '青莲'), false)
  assert.equal(isPlayerMentionedInChat('联系 test@alice.com', 'alice'), false)
  assert.equal(isPlayerMentionedInChat('hi @Alice!', 'alice'), true)

  const tracker = createMascotEventTrackerState()
  // 自己发的消息绝不提醒
  assert.equal(
    evaluateIncomingChatBroadcast(
      tracker,
      { channel: 'world', senderId: 'me', senderName: '青莲', body: '@青莲 测试' },
      { selfPlayerId: 'me', selfDisplayName: '青莲', nowMs: 1_000 },
    ),
    null,
  )

  // 世界频道被 @ 艾特
  const mention = evaluateIncomingChatBroadcast(
    tracker,
    { channel: 'world', senderId: 'u2', senderName: '玄霄', body: '@青莲 坊市刚上架了法宝' },
    { selfPlayerId: 'me', selfDisplayName: '青莲', nowMs: 2_000 },
  )
  assert.equal(mention?.kind, 'chat_mention')
  assert.equal(mention?.action?.type, 'open-chat')

  // 他人引用回复我的发言
  const reply = evaluateIncomingChatBroadcast(
    tracker,
    { channel: 'sect', senderId: 'u3', senderName: '长青', body: '好的我马上来', quoteSenderName: '青莲' },
    { selfPlayerId: 'me', selfDisplayName: '青莲', nowMs: 3_000 },
  )
  assert.equal(reply?.kind, 'chat_reply')

  // 好友私聊：正在直视该好友窗时不打扰，切离后提醒
  assert.equal(
    evaluateIncomingChatBroadcast(
      tracker,
      { channel: 'friend', senderId: 'u4', senderName: '云舒', body: '在吗' },
      { selfPlayerId: 'me', selfDisplayName: '青莲', isViewingFriendThread: true, nowMs: 4_000 },
    ),
    null,
  )
  const dm = evaluateIncomingChatBroadcast(
    tracker,
    { channel: 'friend', senderId: 'u4', senderName: '云舒', body: '在吗' },
    { selfPlayerId: 'me', selfDisplayName: '青莲', isViewingFriendThread: false, nowMs: 5_000 },
  )
  assert.equal(dm?.kind, 'chat_friend_dm')
})

test('坊市成交差分：精准捕获部分成交、全部成交与散修议价，严防主动撤单与过期误报', () => {
  const tracker = createMascotEventTrackerState()
  const resolveLabel = (id, enh) => (enh > 0 ? `${id}+${enh}` : id)
  const futureExpiry = new Date(100_000).toISOString()
  const pastExpiry = new Date(50_000).toISOString()

  const initialOrders = [
    { orderId: 'o-sell', itemId: 'item.pill', enhancementLevel: 0, side: 'sell', price: 120, originalQuantity: 10, remainingQuantity: 10, filledQuantity: 0, status: 'active', sequence: 1, createdAt: '', expiresAt: futureExpiry, npcOffer: null },
    { orderId: 'o-cancel', itemId: 'item.ore', enhancementLevel: 0, side: 'sell', price: 50, originalQuantity: 5, remainingQuantity: 5, filledQuantity: 0, status: 'active', sequence: 2, createdAt: '', expiresAt: futureExpiry, npcOffer: null },
    { orderId: 'o-expire', itemId: 'item.herb', enhancementLevel: 0, side: 'buy', price: 30, originalQuantity: 5, remainingQuantity: 5, filledQuantity: 0, status: 'active', sequence: 3, createdAt: '', expiresAt: pastExpiry, npcOffer: null },
  ]

  // 首次同步建立基线，不误报
  assert.deepEqual(
    evaluateMarketOrderDiff(tracker, {
      playerId: 'p1',
      orders: initialOrders,
      locallyCancelledOrderIds: {},
      resolveItemLabel: resolveLabel,
      nowMs: 10_000,
    }),
    [],
  )

  // 部分成交 + 新到云游散修议价 + o-cancel 主动撤单消失 + o-expire 到期消失
  const step1 = evaluateMarketOrderDiff(tracker, {
    playerId: 'p1',
    orders: [
      {
        ...initialOrders[0],
        remainingQuantity: 6,
        filledQuantity: 4,
        status: 'partially-filled',
        npcOffer: { offerId: 'nf1', orderId: 'o-sell', side: 'sell', quotedPrice: 112, maxQuantity: 6, status: 'pending', message: '', createdAt: '', expiresAt: futureExpiry, acceptedAt: null, settleAt: null, serverNowMs: 60_000, remainingSettleMs: 0 },
      },
    ],
    locallyCancelledOrderIds: { 'o-cancel': 58_000 },
    resolveItemLabel: resolveLabel,
    nowMs: 60_000,
  })
  assert.deepEqual(step1.map(e => e.kind), ['market_trade_filled', 'market_npc_offer'])
  assert.equal(step1[0].messageKey, 'app.mascot.events.marketSoldPart')
  assert.equal(step1[0].messageParams?.count, 4)

  // 随后 o-sell 在有效期内全部被吃光消失 -> 判定全部成交
  const step2 = evaluateMarketOrderDiff(tracker, {
    playerId: 'p1',
    orders: [],
    locallyCancelledOrderIds: {},
    resolveItemLabel: resolveLabel,
    nowMs: 70_000,
  })
  assert.equal(step2.length, 1)
  assert.equal(step2[0].kind, 'market_trade_filled')
  assert.equal(step2[0].messageKey, 'app.mascot.events.marketSoldAll')
  assert.equal(step2[0].messageParams?.count, 6)
})

test('多气泡堆栈状态机：超容自动推挤最旧条渐隐、ageRank 分层与退场移除', () => {
  let queue = []
  for (let i = 1; i <= MASCOT_MAX_VISIBLE_BUBBLES; i += 1) {
    const res = enqueueBroadcastBubble(queue, {
      id: i,
      kind: 'new_mail',
      badgeText: '传书',
      text: `提醒 ${i}`,
      tone: 'jade',
      durationMs: 6000,
      createdAtMs: i * 1000,
    })
    queue = res.queue
    assert.deepEqual(res.evictedIds, [])
  }
  const ranksBefore = computeBubbleAgeRanks(queue)
  assert.equal(ranksBefore.get(3), 0)
  assert.equal(ranksBefore.get(2), 1)
  assert.equal(ranksBefore.get(1), 2)

  // 推入第 4 条：最旧的 id=1 自动进入 exiting 上飘渐隐态
  const pushed4 = enqueueBroadcastBubble(queue, {
    id: 4,
    kind: 'market_trade_filled',
    badgeText: '坊市',
    text: '成交啦',
    tone: 'gold',
    durationMs: 6000,
    createdAtMs: 4000,
  })
  queue = pushed4.queue
  assert.deepEqual(pushed4.evictedIds, [1])
  assert.equal(queue.find(b => b.id === 1)?.phase, 'exiting')
  assert.equal(queue.filter(b => b.phase === 'active').length, MASCOT_MAX_VISIBLE_BUBBLES)

  // 手动关闭与动画完成后移除
  const marked = markBubbleExiting(queue, 4)
  assert.equal(marked.changed, true)
  assert.equal(marked.queue.find(b => b.id === 4)?.phase, 'exiting')
  const removed = removeBubbleById(marked.queue, 1)
  assert.equal(removed.some(b => b.id === 1), false)

  // 口型时长按文本长度自然伸缩
  assert.ok(estimateSpeakDurationSec('短句') < estimateSpeakDurationSec('坊市喜讯：挂单出售的天枢古剑已全部成交！'))
})
