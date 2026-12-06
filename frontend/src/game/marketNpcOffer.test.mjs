import test from 'node:test'
import assert from 'node:assert/strict'

test('marketNpcOffer: 5 秒持续交割进度条无视客户端系统时钟偏移精准推进', async () => {
  const { computeNpcOfferSettleProgress } = await import('./marketNpcOffer.ts')

  // 假设服务端当前是 12:00:01，已同意时刻 12:00:00，交割时刻 12:00:05；
  // 即使客户端本地钟快了 60 秒，收到瞬间仍应精确显示 20% / 剩 4.0s。
  const receivedAtMs = Date.parse('2026-12-06T12:01:01.000Z')
  const offer = {
    status: 'accepting',
    acceptedAt: '2026-12-06T12:00:00.000Z',
    settleAt: '2026-12-06T12:00:05.000Z',
    serverNow: '2026-12-06T12:00:01.000Z',
    receivedAtMs,
  }

  const atReceive = computeNpcOfferSettleProgress(offer, receivedAtMs)
  assert.equal(atReceive.ratio, 0.2)
  assert.equal(atReceive.remainingSeconds, 4)
  assert.equal(atReceive.readyToSettle, false)

  // 经过 2.5 秒本地时间 -> 累计 3.5s / 5s = 70%，剩 1.5s
  const mid = computeNpcOfferSettleProgress(offer, receivedAtMs + 2500)
  assert.equal(mid.ratio, 0.7)
  assert.equal(mid.remainingSeconds, 1.5)
  assert.equal(mid.readyToSettle, false)

  // 经过 4.0 秒本地时间 -> 到达 5s 满格 readyToSettle = true
  const done = computeNpcOfferSettleProgress(offer, receivedAtMs + 4000)
  assert.equal(done.ratio, 1)
  assert.equal(done.remainingSeconds, 0)
  assert.equal(done.readyToSettle, true)
})

test('marketNpcOffer: 准确核算买单补差、卖单 2% 税后预计净得与大额单部分吃单余量', async () => {
  const { computeNpcOfferTradePreview, countActiveNpcOffers } = await import('./marketNpcOffer.ts')

  // 买单：原求购 501 灵石 × 1 把，云游散修报价 1020 灵石 × 1 把 -> 需补差 519 灵石
  const buyPreview = computeNpcOfferTradePreview(
    { side: 'buy', price: 501, remainingQuantity: 1 },
    { quotedPrice: 1020, maxQuantity: 1 },
  )
  assert.equal(buyPreview.fillQuantity, 1)
  assert.equal(buyPreview.remainderQuantity, 0)
  assert.equal(buyPreview.isPartial, false)
  assert.equal(buyPreview.extraCoinsNeeded, 519)
  assert.equal(buyPreview.estimatedNetProceeds, 0)

  // 大额卖单：原挂 500 个 × 220 灵石，云游散修最多收 120 个 × 150 灵石 -> 余 380 个，2% 税 = 360，净得 17640
  const sellPreview = computeNpcOfferTradePreview(
    { side: 'sell', price: 220, remainingQuantity: 500 },
    { quotedPrice: 150, maxQuantity: 120 },
  )
  assert.equal(sellPreview.fillQuantity, 120)
  assert.equal(sellPreview.remainderQuantity, 380)
  assert.equal(sellPreview.isPartial, true)
  assert.equal(sellPreview.extraCoinsNeeded, 0)
  assert.equal(sellPreview.estimatedNetProceeds, 17640)

  // 红点计数只统计 pending + accepting
  assert.equal(
    countActiveNpcOffers([
      { npcOffer: null },
      { npcOffer: { status: 'pending' } },
      { npcOffer: { status: 'accepting' } },
    ]),
    2,
  )
})

test('marketNpcOffer: 本地乐观 accepting 状态在服务端返回 null（交割完或失效）时立即释放防死锁', async () => {
  const { countActiveNpcOffers, reconcileLocalNpcOffers, resolveEffectiveNpcOffers } = await import('./marketNpcOffer.ts')

  const localAccepting = {
    orderId: 'order-1',
    status: 'accepting',
    npcName: '云游散修',
    side: 'sell',
    quotedPrice: 120,
    maxQuantity: 10,
    message: '',
    createdAt: '2026-12-06T12:00:00.000Z',
    expiresAt: '2026-12-07T12:00:00.000Z',
    acceptedAt: '2026-12-06T12:00:01.000Z',
    settleAt: '2026-12-06T12:00:06.000Z',
    serverNow: '2026-12-06T12:00:01.000Z',
    receivedAtMs: 1000,
  }
  const prev = { 'order-1': localAccepting }

  // 1) 在途旧轮询仍返回 pending：保留本地 accepting 覆盖
  const kept = reconcileLocalNpcOffers(prev, [
    { orderId: 'order-1', npcOffer: { ...localAccepting, status: 'pending' } },
  ])
  assert.equal(kept['order-1']?.status, 'accepting')

  // 2) 服务端判定失效或交割完成返回 npcOffer = null：必须清空本地覆盖，释放撤单按钮与进度条
  const cleared = reconcileLocalNpcOffers(prev, [
    { orderId: 'order-1', npcOffer: null },
  ])
  assert.deepEqual(cleared, {})

  // 3) 玩家点击婉拒将本地覆盖置为 null 时，即时红点计数立即归零
  const effectiveAfterDecline = resolveEffectiveNpcOffers(
    [{ orderId: 'order-1', npcOffer: { ...localAccepting, status: 'pending' } }],
    { 'order-1': null },
  )
  assert.equal(countActiveNpcOffers(effectiveAfterDecline), 0)
})
