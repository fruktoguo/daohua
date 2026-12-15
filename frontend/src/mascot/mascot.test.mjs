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
  createMascotEventTrackerState,
  evaluateMascotGameEvent,
  isNotableLootItem,
  resolveIdleCompanionKey,
  resolveTimeGreetingKey,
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

test('动画与物理极端叠加下所有转动角均严守 <= 15° 黄金视觉区间', () => {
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
          }
        }
      }
    }
  }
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

test('深度游戏事件差分追踪：建基线不误报、突破高优抢占、稀世珍宝提取与冷却节流', () => {
  const tracker = createMascotEventTrackerState()
  const equipmentCatalog = [
    { equipmentId: 'equipment.sky-sword', name: '天枢古剑', slot: 'weapon', tier: 5, quality: 5 },
    { equipmentId: 'equipment.iron-blade', name: '精铁刀', slot: 'weapon', tier: 1, quality: 1 },
  ]
  const itemsCatalog = [
    { itemId: 'item.tome.qinglian', name: '青莲剑诀', description: '', kind: 'consumable', category: 'manual', tier: 3, sellPrice: 100, isTradable: true, usableBars: [], cooldownSeconds: 0, hitpointRestore: 0 },
  ]

  const base = {
    playerId: 'p1',
    realmLevel: 10,
    isPendingBreakthrough: false,
    jindanMaxGrade: 0,
    bossKills: 1,
    duelWins: 0,
    combatLosses: 0,
    duelLosses: 0,
    hpRatio: 1,
    inCombat: false,
    mailPendingCount: 0,
    mailForceRedDot: false,
    inventory: [],
    itemsCatalog,
    equipmentCatalog,
  }

  // 1. 首次建立基线，不误报
  assert.equal(evaluateMascotGameEvent(tracker, base, 1_000), null)

  // 2. 新传书触发常规事件
  const mailEvt = evaluateMascotGameEvent(tracker, { ...base, mailPendingCount: 1 }, 5_000)
  assert.equal(mailEvt?.kind, 'new_mail')

  // 3. 22s 冷却内，普通事件被节流
  const throttledLoot = evaluateMascotGameEvent(
    tracker,
    {
      ...base,
      mailPendingCount: 1,
      inventory: [{ itemId: 'equipment.sky-sword', name: '天枢古剑', subCategory: 'weapon', amount: 1, tone: 'gold', glyph: '剑' }],
    },
    10_000,
  )
  assert.equal(throttledLoot, null)

  // 4. 高优先级境界突破无视常规冷却立即响应
  const btEvt = evaluateMascotGameEvent(
    tracker,
    {
      ...base,
      mailPendingCount: 1,
      realmLevel: 11,
      inventory: [{ itemId: 'equipment.sky-sword', name: '天枢古剑', subCategory: 'weapon', amount: 1, tone: 'gold', glyph: '剑' }],
    },
    12_000,
  )
  assert.equal(btEvt?.kind, 'realm_breakthrough')

  // 5. 冷却期过后，稀世珍宝掉落携带本地化名称
  const lootEvt = evaluateMascotGameEvent(
    tracker,
    {
      ...base,
      mailPendingCount: 1,
      realmLevel: 11,
      inventory: [
        { itemId: 'equipment.sky-sword', name: '天枢古剑', subCategory: 'weapon', amount: 1, tone: 'gold', glyph: '剑' },
        { itemId: 'item.tome.qinglian', name: '青莲剑诀', subCategory: 'manual', amount: 1, tone: 'violet', glyph: '籍' },
      ],
    },
    40_000,
  )
  assert.equal(lootEvt?.kind, 'rare_loot')
  assert.equal(lootEvt?.messageParams?.name, '青莲剑诀')

  // 6. 珍稀度判定边界与时段/行动辅助函数
  assert.equal(isNotableLootItem({ itemId: 'equipment.iron-blade', name: '精铁刀', subCategory: 'weapon', amount: 1, tone: 'green', glyph: '刀' }, itemsCatalog, equipmentCatalog), false)
  assert.equal(isNotableLootItem({ itemId: 'equipment.iron-blade', variant: '+12', name: '精铁刀', subCategory: 'weapon', amount: 1, tone: 'gold', glyph: '刀' }, itemsCatalog, equipmentCatalog), true)
  assert.equal(resolveTimeGreetingKey(new Date('2026-12-15T08:00:00')), 'app.mascot.greetings.morning')
  assert.equal(resolveIdleCompanionKey('cultivation'), 'app.mascot.companion.cultivation')
})
