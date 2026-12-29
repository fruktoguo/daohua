import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import {
  FORMATION_BUFF_TO_VFX,
  FORMATION_ITEM_TO_BUFF,
  FORMATION_PROC_MAP,
  INSTANT_CONSUMABLE_ITEM_IDS,
  INSTANT_CONSUMABLE_NAME_TO_ITEM,
  PILL_BUFF_TO_ITEM,
  detectDuelZhanyuMorph,
  detectZhanyuTayunMorph,
  groupCombatEventBatches,
  hasCombatVfxChanges,
  isActorIdMatchingDomKey,
  normalizeActorCanonicalKey,
  parseAutoUseActivatedItemId,
  resolveRegisteredVfxId,
  resolveZeroDamageSupportExpansion,
} from './vfxRouting.ts'

test('战场特效只跟随队首、战斗消耗栏、资源、技能槽、增益和功法目录', () => {
  const head = { entryId: 'current' }
  const queue = { entries: [head], autoUseSlots: { combat: [] } }
  const base = { queue, combat: { abilitySlots: [] }, combatResources: {}, buffs: [], abilities: [] }
  const changed = patch => hasCombatVfxChanges({ ...base, ...patch }, base)
  assert.equal(changed({ inventory: [], notice: '提示', combat: { ...base.combat } }), false)
  assert.equal(changed({ queue: { entries: [head, {}], autoUseSlots: { ...queue.autoUseSlots, alchemy: [] } } }), false)
  assert.equal(changed({ queue: { ...queue, entries: [] } }), true)
  assert.equal(changed({ queue: { ...queue, entries: [{ ...head }] } }), true)
  assert.equal(changed({ queue: { ...queue, autoUseSlots: { combat: [] } } }), true)
  assert.equal(changed({ combatResources: {} }), true)
  assert.equal(changed({ combat: { abilitySlots: [] } }), true)
  assert.equal(changed({ buffs: [] }), true)
  assert.equal(changed({ abilities: [] }), true)
})

test('vfxRouting：实体 ID 归一化与 DOM actorKey 全形态精确匹配', () => {
  assert.equal(normalizeActorCanonicalKey('player', 1), 'player')
  assert.equal(normalizeActorCanonicalKey('ally:1', 1), 'player')
  assert.equal(normalizeActorCanonicalKey('ally:0', null), 'player')
  assert.equal(normalizeActorCanonicalKey('ally:2:林师兄', 1), 'ally:2')
  assert.equal(normalizeActorCanonicalKey('enemy:3:1:enemy.wolf', 0), 'enemy:1')
  assert.equal(normalizeActorCanonicalKey('enemy:duel:青云道友', 0), 'enemy:0')

  // 本机与组队换位匹配
  assert.equal(isActorIdMatchingDomKey('player', 'player', 0), true)
  assert.equal(isActorIdMatchingDomKey('ally:0', 'player', 0), true)
  assert.equal(isActorIdMatchingDomKey('ally:2', 'player', 2), true)
  assert.equal(isActorIdMatchingDomKey('ally:1', 'player', 2), false)
  assert.equal(isActorIdMatchingDomKey('ally:1', 'ally:1:苏师妹', 2), true)
  assert.equal(isActorIdMatchingDomKey('player', 'ally:2:本机', 2), true)

  // 远征多波敌怪（enemy:wave:idx:enemyId）与斗法（enemy:duel:name）
  assert.equal(isActorIdMatchingDomKey('enemy:0', 'enemy:4:0:enemy.wood-spirit'), true)
  assert.equal(isActorIdMatchingDomKey('enemy:1', 'enemy:4:0:enemy.wood-spirit'), false)
  assert.equal(isActorIdMatchingDomKey('enemy:2', 'enemy:4:2:enemy.iron-puppet'), true)
  assert.equal(isActorIdMatchingDomKey('enemy:0', 'enemy:duel:玄冥子'), true)
  assert.equal(isActorIdMatchingDomKey('enemy', 'enemy:duel:玄冥子'), true)
  assert.equal(isActorIdMatchingDomKey('enemy:1', 'enemy:duel:玄冥子'), false)
})

test('vfxRouting：groupCombatEventBatches 合并同帧多目标 AoE 并保留同目标连击拆分', () => {
  const scheduled = [
    {
      key: 'k1',
      delay: 10,
      comboIndex: 0,
      event: { at: 5.2, attackerId: 'ally:1', targetId: 'enemy:0', abilityId: 'ability.huoyan-fengbao', damage: 120, hit: true, critical: false },
    },
    {
      key: 'k2',
      delay: 25,
      comboIndex: 0,
      event: { at: 5.2, attackerId: 'player', targetId: 'enemy:1', abilityId: 'ability.huoyan-fengbao', damage: 160, hit: true, critical: true },
    },
    // 同目标同秒第二击：不得挤进同一 AoE 批，需拆为连击第二段
    {
      key: 'k3',
      delay: 120,
      comboIndex: 1,
      event: { at: 5.2, attackerId: 'player', targetId: 'enemy:0', abilityId: 'ability.huoyan-fengbao', damage: 80, hit: true },
    },
    // 普攻分别出手不合并
    {
      key: 'k4',
      delay: 200,
      comboIndex: 0,
      event: { at: 5.5, attackerId: 'enemy:0', targetId: 'player', abilityId: null, damage: 45, hit: true, parried: true },
    },
  ]

  const batches = groupCombatEventBatches(scheduled, 1)
  assert.equal(batches.length, 3)

  assert.equal(batches[0].canonicalAttackerKey, 'player')
  assert.deepEqual(batches[0].targetIds, ['enemy:0', 'enemy:1'])
  assert.equal(batches[0].totalDamage, 280)
  assert.equal(batches[0].perTargetDamage, 140)
  assert.equal(batches[0].anyCrit, true)
  assert.equal(batches[0].delayMs, 10)

  assert.deepEqual(batches[1].targetIds, ['enemy:0'])
  assert.equal(batches[1].delayMs, 120)

  assert.equal(batches[2].abilityId, null)
  assert.equal(batches[2].anyParried, true)

  const swords = groupCombatEventBatches(scheduled.slice(0, 3).map(item => ({
    ...item, event: { ...item.event, abilityId: 'ability.wanjianguizong' },
  })), 1)
  assert.equal(swords.length, 1)
  assert.deepEqual(swords[0].targetIds, ['enemy:0', 'enemy:1'])
  assert.equal(swords[0].events.length, 3)
  assert.equal(swords[0].totalDamage, 360)
})

test('vfxRouting：斩玉→踏云化形（实时战与斗法剧本）与阵盘反击路由', () => {
  assert.equal(detectZhanyuTayunMorph({
    targetCount: 3,
    hasYixingBuff: false,
    yixingWasConsumed: false,
    hasRecentYueqian: false,
    hasRecentTayunLog: false,
  }), true)

  assert.equal(detectZhanyuTayunMorph({
    targetCount: 1,
    hasYixingBuff: false,
    yixingWasConsumed: true,
    hasRecentYueqian: false,
    hasRecentTayunLog: false,
  }), true)

  assert.equal(detectZhanyuTayunMorph({
    targetCount: 1,
    hasYixingBuff: false,
    yixingWasConsumed: false,
    hasRecentYueqian: false,
    hasRecentTayunLog: false,
  }), false)

  const duelEvents = [
    { atSeconds: 2.0, attackerIsInitiator: true, targetIsInitiator: true, abilityId: 'ability.yueqian', attackerManapointsAfter: 50, targetManapointsAfter: 50, hit: true },
    { atSeconds: 4.5, attackerIsInitiator: true, targetIsInitiator: false, abilityId: 'ability.zhanyu', attackerManapointsAfter: 40, targetManapointsAfter: 50, hit: true, damage: 90 },
    { atSeconds: 6.2, attackerIsInitiator: true, targetIsInitiator: false, abilityId: 'ability.zhanyu', attackerManapointsAfter: 30, targetManapointsAfter: 50, hit: true, damage: 45 },
  ]
  assert.equal(detectDuelZhanyuMorph(duelEvents, 1), true)
  assert.equal(detectDuelZhanyuMorph(duelEvents, 2), false)

  const known = new Set(['ability.zhanyu', 'ability.zhanyu.tayun', 'item.tianlei-formation-disk.proc', 'feedback.burst', 'feedback.attack'])
  const hasVfx = id => known.has(id)
  assert.equal(resolveRegisteredVfxId(null, false, hasVfx), 'feedback.attack')
  assert.equal(resolveRegisteredVfxId('ability.zhanyu', false, hasVfx), 'ability.zhanyu')
  assert.equal(resolveRegisteredVfxId('ability.zhanyu', true, hasVfx), 'ability.zhanyu.tayun')
  assert.equal(resolveRegisteredVfxId('item.tianlei-formation-disk', false, hasVfx), 'item.tianlei-formation-disk.proc')
  assert.equal(resolveRegisteredVfxId('ability.unknown-future', false, hasVfx), 'feedback.burst')
})

test('vfxRouting：消耗品自动使用日志解析与 18 项消耗品字典完备性', () => {
  assert.equal(parseAutoUseActivatedItemId('自动使用 雷击符，造成 182.4 点伤害。'), 'item.leiji-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 雷击符，被目标闪避。'), 'item.leiji-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 血剑符，造成 350 点伤害（暴击）。'), 'item.jian-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 怒焰符，施加 25 层燃烧。'), 'item.nuyan-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 定神符。'), 'item.dingshen-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 神行符。'), 'item.shenxing-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 隐身符。'), 'item.yinshen-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 止血散。'), 'item.zhixue-powder')
  assert.equal(parseAutoUseActivatedItemId('自动使用 {{item:item.heqi-pill|合气丹}}。'), 'item.heqi-pill')
  assert.equal(parseAutoUseActivatedItemId('自动使用 惊涛符，造成 420 点伤害。'), 'item.jingtao-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 玄盾符，获得 1000 点护盾。'), 'item.xuandun-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 破罡符。'), 'item.pogang-talisman')
  assert.equal(parseAutoUseActivatedItemId('自动使用 九转还灵丹，恢复 1200 点气血。'), 'item.jiuzhuan-pill')
  assert.equal(parseAutoUseActivatedItemId('自动使用 聚气香，可生效 300 秒。'), null)
  assert.equal(parseAutoUseActivatedItemId('{{ability:ability.zhanyu|斩玉}}造成 100 点伤害。'), null)

  assert.equal(Object.keys(FORMATION_BUFF_TO_VFX).length, 9)
  assert.equal(FORMATION_BUFF_TO_VFX['formation.mizong'].teamWide, true)
  assert.equal(FORMATION_BUFF_TO_VFX['formation.jingang'].teamWide, true)
  assert.equal(FORMATION_BUFF_TO_VFX['formation.pojun'].teamWide, true)
  assert.equal(Object.keys(FORMATION_ITEM_TO_BUFF).length, 9)
  assert.equal(Object.keys(FORMATION_PROC_MAP).length, 5)
  assert.equal(Object.keys(PILL_BUFF_TO_ITEM).length, 8)
  assert.equal(Object.keys(INSTANT_CONSUMABLE_NAME_TO_ITEM).length, 21)
  assert.equal(INSTANT_CONSUMABLE_ITEM_IDS.size, 21)
})

function createHeadlessPixelFxSandbox(observeBand) {
  const __dirname = path.dirname(fileURLToPath(import.meta.url))
  const v2Dir = path.resolve(__dirname, '../../../docs/design/战斗演武画廊/v2')
  const coreSrc = fs.readFileSync(path.join(v2Dir, 'engine/pixelfx-core.js'), 'utf8')
  const adapterSrc = fs.readFileSync(path.join(v2Dir, 'engine/pixelfx-prod-adapter.js'), 'utf8')
  const fxFiles = fs.readdirSync(path.join(v2Dir, 'fx')).filter(f => f.endsWith('.js')).sort()
  const fxModules = fxFiles.map(file => ({
    name: `fx/${file}`,
    src: fs.readFileSync(path.join(v2Dir, 'fx', file), 'utf8'),
  }))

  let nowMs = 1000
  let nextTimerId = 1
  const timerQueue = []
  let nextRafId = 1
  const rafQueue = new Map()

  function make2dContext() {
    return {
      imageSmoothingEnabled: false,
      clearRect() {},
      createImageData(w, h) {
        return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }
      },
      putImageData() {},
    }
  }

  class FakeElement {
    constructor(tag, classes = [], rect = { left: 0, top: 0, width: 100, height: 100 }, actorKey = '') {
      this.nodeType = 1
      this.tagName = tag.toUpperCase()
      this._classes = new Set(classes)
      this._rect = rect
      this._actorKey = actorKey
      this._children = []
      this.parentNode = null
      this.style = {}
      this.className = classes.join(' ')
      this.width = rect.width
      this.height = rect.height
      this.classList = {
        add: c => this._classes.add(c),
        remove: c => this._classes.delete(c),
        contains: c => this._classes.has(c),
        toggle: (c, force) => (force === undefined ? (this._classes.has(c) ? (this._classes.delete(c), false) : (this._classes.add(c), true)) : (force ? (this._classes.add(c), true) : (this._classes.delete(c), false))),
      }
    }
    set innerHTML(_v) { this._children = [] }
    get innerHTML() { return '' }
    getAttribute(name) { return name === 'data-actor-key' ? this._actorKey : null }
    appendChild(child) {
      child.parentNode = this
      this._children.push(child)
      return child
    }
    removeChild(child) {
      this._children = this._children.filter(c => c !== child)
      child.parentNode = null
      return child
    }
    getBoundingClientRect() {
      const { left, top, width, height } = this._rect
      return { left, top, width, height, right: left + width, bottom: top + height }
    }
    getContext() { return make2dContext() }
  }

  const sandbox = {
    Math, Number, String, Array, Object, Set, Map, WeakMap,
    Uint8Array, Int8Array, Uint32Array, Float32Array, Uint8ClampedArray,
    parseInt, parseFloat, isNaN, isFinite, console,
    performance: { now: () => nowMs },
    requestAnimationFrame: fn => {
      const id = nextRafId++
      rafQueue.set(id, fn)
      return id
    },
    cancelAnimationFrame: id => {
      rafQueue.delete(id)
    },
    setTimeout: (fn, ms = 0) => {
      const id = nextTimerId++
      timerQueue.push({ id, at: nowMs + Math.max(0, ms), fn })
      timerQueue.sort((a, b) => a.at - b.at || a.id - b.id)
      return id
    },
    clearTimeout: id => {
      const idx = timerQueue.findIndex(t => t.id === id)
      if (idx >= 0) timerQueue.splice(idx, 1)
    },
    document: {
      visibilityState: 'visible',
      createElement: tag => new FakeElement(tag),
    },
  }
  sandbox.window = sandbox

  vm.runInNewContext(coreSrc, sandbox, { filename: 'pixelfx-core.js' })
  if (observeBand) {
    const original = sandbox.DaoHuaPixelFX.band
    sandbox.DaoHuaPixelFX.band = (...args) => {
      observeBand(...args)
      return original(...args)
    }
  }
  for (const mod of fxModules) {
    vm.runInNewContext(mod.src, sandbox, { filename: mod.name })
  }
  vm.runInNewContext(adapterSrc, sandbox, { filename: 'pixelfx-prod-adapter.js' })

  const stage = new FakeElement('div', ['combat-arena-shell'], { left: 0, top: 0, width: 640, height: 360 })
  const sky = new FakeElement('div', ['vfx-stage-overlay'], { left: 0, top: 0, width: 640, height: 360 })
  const ground = new FakeElement('div', ['vfx-ground-overlay'], { left: 0, top: 0, width: 640, height: 360 })
  stage.appendChild(ground)
  stage.appendChild(sky)

  const allyEl = new FakeElement('div', ['arena-actor', 'arena-actor--player', 'is-ally'], { left: 90, top: 130, width: 92, height: 100 }, 'player')
  const enemyEl = new FakeElement('div', ['arena-actor', 'arena-actor--enemy', 'is-enemy'], { left: 450, top: 130, width: 92, height: 100 }, 'enemy:1:0:enemy.wolf')
  const topEnemyEl = new FakeElement('div', ['arena-actor', 'arena-actor--enemy', 'is-enemy'], { left: 260, top: 30, width: 92, height: 100 }, 'enemy:1:1:enemy.crow')
  const bottomAllyEl = new FakeElement('div', ['arena-actor', 'arena-actor--player', 'is-ally'], { left: 260, top: 230, width: 92, height: 100 }, 'ally:1:青蘅')
  stage.appendChild(allyEl)
  stage.appendChild(enemyEl)
  stage.appendChild(topEnemyEl)
  stage.appendChild(bottomAllyEl)

  const pixelStage = sandbox.DaohuaVFX.mount(stage, sky, ground, { mode: 'production' })

  const stepTimers = (advanceMs = 200) => {
    const limit = nowMs + advanceMs
    while (timerQueue.length > 0 && timerQueue[0].at <= limit) {
      const next = timerQueue.shift()
      nowMs = next.at
      next.fn()
    }
    nowMs = limit
  }

  const stepRaf = (dtMs = 34) => {
    nowMs += dtMs
    const callbacks = [...rafQueue.values()]
    rafQueue.clear()
    for (const cb of callbacks) cb(nowMs)
  }

  return {
    VFX: sandbox.DaohuaVFX,
    PixelFX: sandbox.DaoHuaPixelFX,
    pixelStage,
    sandbox,
    rafQueue,
    timerQueue,
    allyEl,
    enemyEl,
    topEnemyEl,
    bottomAllyEl,
    stepTimers,
    stepRaf,
  }
}

test('火焰风暴：前后半环跨像素倍率仍以敌阵为中心，主目标和次目标分段命中', () => {
  const rings = []
  const { pixelStage, PixelFX } = createHeadlessPixelFxSandbox((p, x, y, radius, _ratio, _width, _alpha, _colors, half) => {
    if (half) rings.push({ p, x, y, radius })
  })
  const effect = PixelFX.effects.find(fx => fx.id === 'ability.huoyan-fengbao')
  const targets = [35, 90, 145].map((y, i) => ({ id: 'enemy-' + i, x: 224, y, footY: y + 20, headY: y - 20, w: 32, h: 40 }))
  for (const scale of [1, 2, 4]) {
    pixelStage.clear()
    pixelStage.setPixelScale(scale)
    rings.length = 0
    const hits = []
    let step = 0
    pixelStage.triggerHit = info => hits.push([step, info.casterAction ?? Array.from(info.targetIds)])
    const { inst, duration } = pixelStage.spawn(effect, {
      caster: { ...targets[1], id: 'player', x: 52 }, primaryTarget: targets[0], secondaryTargets: targets.slice(1),
    })
    assert.equal(duration, 0.6)
    for (step = 1; step <= 24; step++) inst.update(1 / 120)
    assert.deepEqual(hits, [[2, 'cast'], [12, ['enemy-0']], [20, ['enemy-1', 'enemy-2']]])
    inst.drawBack(pixelStage.gPainter.reset())
    inst.draw(pixelStage.sPainter.reset())
    const halves = painter => rings.filter(ring => ring.p === painter).map(({ x, y, radius }) => [x, y, radius])
    const back = halves(pixelStage.gPainter)
    assert.deepEqual(back.map(([x, y]) => [x, y]), targets.map(target => [target.x, target.footY]))
    assert.deepEqual(halves(pixelStage.sPainter), back)
  }
})

test('feedback.attack：PixelFX 六式随机普攻与五态随机结算（普通/命中/未命中/破招/被化解/暴击均清晰可见）', () => {
  const { VFX, pixelStage, allyEl, enemyEl, topEnemyEl, bottomAllyEl, stepRaf } = createHeadlessPixelFxSandbox()
  assert.equal(VFX.isPixelFX, true)
  assert.equal(pixelStage.pixelScale, 2, '正式生产模式默认使用 2x 原版复古像素粒度')
  assert.equal(pixelStage.resScale, 1)
  assert.equal(VFX.has('feedback.attack'), true)
  assert.equal(VFX.has('feedback.miss'), true)
  assert.equal(VFX.has('feedback.break'), true)
  assert.equal(VFX.has('feedback.parry'), true)
  assert.equal(VFX.has('feedback.crit'), true)
  assert.equal(VFX.has('basic.wave-6'), true)

  const measurePeakPixels = () => {
    let peak = 0
    for (let f = 0; f < 10; f++) {
      stepRaf(30)
      let nonZero = 0
      const buf = pixelStage.sOut32
      for (let k = 0; k < buf.length; k++) if (buf[k] !== 0) nonZero++
      if (nonZero > peak) peak = nonZero
    }
    return peak
  }

  // 1. 显式播放第 0..5 式与别名，确保六式均在 <= 600ms 内绘制出高密度清晰像素
  const aliases = ['slash-down', 'slash-up', 'thrust', 'sweep', 'cross', 'crescent-wave']
  for (let i = 0; i < 6; i++) {
    VFX.clear()
    const dur = VFX.play('feedback.attack', {
      side: 'ally',
      attackVariant: i % 2 === 0 ? i : aliases[i],
      resultVariant: i % 3,
      casterEl: allyEl,
      targetEl: enemyEl,
      element: 'none',
      damage: 100 + i * 15,
      hit: true,
    })
    assert.ok(dur > 0 && dur <= 600, `第 ${i} 式普攻时长应在 (0, 600] ms 内，实际 ${dur}`)
    assert.ok(VFX.activeCount().total > 0)
    const peak = measurePeakPixels()
    assert.ok(peak >= 600, `第 ${i} 式普攻（${aliases[i]}）可见像素偏低：${peak}`)
  }

  // 2. 五种普攻结果态（普通命中 / 未命中 / 破招 / 被化解 / 暴击 + 破招暴击双叠）× 各 3 种随机变体全覆盖验收
  const outcomeCases = [
    { label: '普通命中', flags: { hit: true, crit: false, broken: false, parried: false }, minPx: 700 },
    { label: '未命中闪避', flags: { hit: false, crit: false, broken: false, parried: false }, minPx: 500 },
    { label: '破招碎防', flags: { hit: true, crit: false, broken: true, parried: false }, minPx: 1100 },
    { label: '被化解格挡', flags: { hit: true, crit: false, broken: false, parried: true }, minPx: 900 },
    { label: '致命暴击', flags: { hit: true, crit: true, broken: false, parried: false }, minPx: 1400 },
    { label: '破招暴击双叠', flags: { hit: true, crit: true, broken: true, parried: false }, minPx: 1800 },
  ]
  for (const oc of outcomeCases) {
    for (let rv = 0; rv < 3; rv++) {
      VFX.clear()
      const dur = VFX.play('feedback.attack', {
        side: 'ally',
        attackVariant: rv,
        resultVariant: rv,
        casterEl: allyEl,
        targetEl: enemyEl,
        damage: oc.flags.hit ? 240 : 0,
        ...oc.flags,
      })
      assert.ok(dur > 0 && dur <= 600, `${oc.label} 变体 ${rv} 时长超标：${dur}`)
      const peak = measurePeakPixels()
      assert.ok(peak >= oc.minPx, `${oc.label} 变体 ${rv} 峰值可见像素 ${peak} < 下限 ${oc.minPx}`)
    }
  }

  // 3. 竖屏上下对阵 + 多出手单位独立轮换
  VFX.clear()
  for (let i = 0; i < 6; i++) {
    VFX.play('feedback.attack', {
      side: 'ally',
      attackerKey: 'player',
      casterEl: bottomAllyEl,
      targetEl: topEnemyEl,
      hit: i !== 2,
      broken: i === 3,
      parried: i === 4,
      crit: i === 5,
    })
    VFX.play('feedback.attack', {
      side: 'enemy',
      attackerKey: 'enemy:0',
      casterEl: topEnemyEl,
      targetEl: bottomAllyEl,
      hit: true,
    })
    stepRaf(34)
    assert.ok(VFX.activeCount().total > 0)
  }

  VFX.dispose()
})

test('雾梦泽与金丹五阶渡劫雷劫：PixelFX V2 完整注册、别名解析及斗法踏云推断', () => {
  // 1. 斗法推断：破军及首次无先导移形的瞬闪均应赋能紧接的斩玉化态为踏云；再连一次瞬闪会消耗移形，不误判踏云
  const eventsPojun = [
    { atSeconds: 1.5, attackerIsInitiator: true, abilityId: 'ability.pojun' },
    { atSeconds: 2.0, attackerIsInitiator: true, abilityId: 'ability.zhanyu' },
  ]
  assert.equal(detectDuelZhanyuMorph(eventsPojun, 1), true)

  const eventsShunshanGrant = [
    { atSeconds: 0.5, attackerIsInitiator: true, abilityId: 'ability.shunshan' },
    { atSeconds: 1.0, attackerIsInitiator: true, abilityId: 'ability.zhanyu' },
  ]
  assert.equal(detectDuelZhanyuMorph(eventsShunshanGrant, 1), true)

  const eventsShunshanConsumed = [
    { atSeconds: 0.5, attackerIsInitiator: true, abilityId: 'ability.shunshan' },
    { atSeconds: 1.0, attackerIsInitiator: true, abilityId: 'ability.shunshan' },
    { atSeconds: 1.5, attackerIsInitiator: true, abilityId: 'ability.zhanyu' },
  ]
  assert.equal(detectDuelZhanyuMorph(eventsShunshanConsumed, 2), false)

  // 2. 验证五门雾梦泽技能与五阶金丹渡劫天雷均可通过正式配表 ID 触发并渲染零异常
  const { VFX, allyEl, enemyEl, topEnemyEl, bottomAllyEl, stepRaf } = createHeadlessPixelFxSandbox()
  const expected = [
    'ability.tianlei-po',
    'ability.zhuoxin',
    'ability.shunshan',
    'ability.shangui-yao',
    'ability.pojun',
    'ability.tribulation-yimu',
    'ability.tribulation-binghuo',
    'ability.tribulation-jiuxiao',
    'ability.tribulation-dutian',
    'ability.tribulation-jimie',
  ]
  for (const id of expected) {
    assert.equal(VFX.has(id), true, `PixelFX V2 应已注册或别名映射 ${id}`)
    const duration = VFX.play(id, {
      casterEl: allyEl,
      targetEl: enemyEl,
      targetEls: id === 'ability.shangui-yao' ? [allyEl, bottomAllyEl] : [enemyEl, topEnemyEl],
      enemyEls: [enemyEl, topEnemyEl],
      allyEls: [allyEl, bottomAllyEl],
      damage: 180,
      crit: false,
    })
    assert.ok(duration > 0 && duration <= 600, `${id} 应返回 <= 600ms 的正数时长，实际 ${duration}`)
    stepRaf(34)
    stepRaf(34)
  }

  VFX.dispose()
})

test('vfxRouting：吸血自疗镜像不污染 targetIds 且零伤群辅/特质/心法路由准确', () => {
  // 1. 同一技能同时伴随自身零伤吸血回声（无论自身回血在前或在后），都不应把施法者混入 targetIds
  const withEchoAfter = groupCombatEventBatches([
    {
      key: 'hit1',
      delay: 10,
      comboIndex: 0,
      event: { at: 8.4, attackerId: 'player', targetId: 'enemy:0', abilityId: 'ability.shunshan', damage: 240, hit: true },
    },
    {
      key: 'drain1',
      delay: 10,
      comboIndex: 0,
      event: { at: 8.4, attackerId: 'ally:0', targetId: 'player', abilityId: 'ability.shunshan', damage: 0, hit: true },
    },
  ], 0)
  assert.equal(withEchoAfter.length, 1)
  assert.deepEqual(withEchoAfter[0].targetIds, ['enemy:0'])
  assert.deepEqual(withEchoAfter[0].consumeKeys, ['hit1', 'drain1'])
  assert.equal(withEchoAfter[0].totalDamage, 240)

  const withEchoBefore = groupCombatEventBatches([
    {
      key: 'drain0',
      delay: 10,
      comboIndex: 0,
      event: { at: 9.2, attackerId: 'player', targetId: 'player', abilityId: 'ability.pojun', damage: 0, hit: true },
    },
    {
      key: 'hit2a',
      delay: 10,
      comboIndex: 0,
      event: { at: 9.2, attackerId: 'player', targetId: 'enemy:0', abilityId: 'ability.pojun', damage: 180, hit: true },
    },
    {
      key: 'hit2b',
      delay: 10,
      comboIndex: 0,
      event: { at: 9.2, attackerId: 'player', targetId: 'enemy:1', abilityId: 'ability.pojun', damage: 160, hit: true },
    },
  ], 0)
  assert.equal(withEchoBefore.length, 1)
  assert.deepEqual(withEchoBefore[0].targetIds, ['enemy:0', 'enemy:1'])
  assert.deepEqual(withEchoBefore[0].consumeKeys, ['drain0', 'hit2a', 'hit2b'])
  assert.equal(withEchoBefore[0].totalDamage, 340)

  // 2. 纯零伤群辅/自增益（如山鬼谣/碎罡只发一条 targetId === attackerId）应保留自身占位并正确识别展开模式
  const shanguiBatch = groupCombatEventBatches([
    {
      key: 'sg1',
      delay: 15,
      comboIndex: 0,
      event: { at: 10.5, attackerId: 'ally:1', targetId: 'ally:1', abilityId: 'ability.shangui-yao', damage: 0, hit: true },
    },
  ], 0)
  assert.equal(shanguiBatch.length, 1)
  assert.deepEqual(shanguiBatch[0].targetIds, ['ally:1'])
  assert.equal(resolveZeroDamageSupportExpansion(shanguiBatch[0], 'all-allies', 0), 'all-allies')
  assert.equal(resolveZeroDamageSupportExpansion(shanguiBatch[0], 'allAllies', 0), 'all-allies')
  assert.equal(resolveZeroDamageSupportExpansion(shanguiBatch[0], 'lowest-hp-ally', 0), 'lowest-hp-ally')
  assert.equal(resolveZeroDamageSupportExpansion(shanguiBatch[0], 'lowestHitpointsAlly', 0), 'lowest-hp-ally')
  assert.equal(resolveZeroDamageSupportExpansion(withEchoAfter[0], 'all-allies', 0), null)

  // 3. 显式跨队友单疗不应再改写目标
  const explicitAllyHeal = groupCombatEventBatches([
    {
      key: 'gl1',
      delay: 12,
      comboIndex: 0,
      event: { at: 11.0, attackerId: 'player', targetId: 'ally:2', abilityId: 'ability.ganlu', damage: 0, hit: true },
    },
  ], 0)
  assert.equal(resolveZeroDamageSupportExpansion(explicitAllyHeal[0], 'lowest-hp-ally', 0), null)

  // 4. 特质反应与内功心法 ID 直通路由
  const knownIds = new Set(['trait.xuyi', 'trait.ranhun', 'ability.xuanyuan-yiqi-gong', 'feedback.burst'])
  const hasFn = id => knownIds.has(id)
  assert.equal(resolveRegisteredVfxId('trait.xuyi', false, hasFn), 'trait.xuyi')
  assert.equal(resolveRegisteredVfxId('trait.ranhun', false, hasFn), 'trait.ranhun')
  assert.equal(resolveRegisteredVfxId('ability.xuanyuan-yiqi-gong', false, hasFn), 'ability.xuanyuan-yiqi-gong')
})

test('浣溪沙：群疗批次保留施法者在内的全部真实目标', () => {
  const scheduled = ['ally:1', 'player', 'ally:2'].map((targetId, index) => ({
    key: `heal-${index}`,
    delay: 0,
    comboIndex: 0,
    event: { at: 3.2, attackerId: 'player', targetId, abilityId: 'ability.huanxisha', damage: 0, hit: true },
  }))

  const batches = groupCombatEventBatches(scheduled, 0)

  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].targetIds, ['ally:1', 'player', 'ally:2'])
  assert.equal(resolveZeroDamageSupportExpansion(batches[0], 'allAllies', 0), null)
})

test('全量共享 PixelFX V2：覆盖正式配表全部功法、丹符阵盘与反馈，并在横竖屏零异常渲染', () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url))
  const root = path.resolve(__dirname, '../../..')
  const v2Dir = path.join(root, 'docs/design/战斗演武画廊/v2')
  const abilitiesDir = path.join(root, 'config/game-data/abilities')
  const abilities = fs.readdirSync(abilitiesDir).filter(f => f.endsWith('.json')).flatMap(file =>
    JSON.parse(fs.readFileSync(path.join(abilitiesDir, file), 'utf8')),
  )
  const fxFiles = fs.readdirSync(path.join(v2Dir, 'fx')).filter(f => f.endsWith('.js')).sort()
  const v2Html = fs.readFileSync(path.join(v2Dir, 'index.html'), 'utf8')
  const htmlModules = Array.from(
    v2Html.matchAll(/<script src="\.\/fx\/([^"]+\.js)"/g),
    match => match[1],
  )
  assert.deepEqual(htmlModules.slice().sort(), fxFiles, '正式前端与 V2 画廊必须载入同一组 PixelFX 特效包')

  const { VFX, allyEl, enemyEl, topEnemyEl, bottomAllyEl, stepRaf } = createHeadlessPixelFxSandbox()
  assert.deepEqual(
    abilities.filter(ability => !VFX.has(ability.id)).map(ability => ability.id),
    [],
    '正式配表的全部功法（含金丹五阶渡劫雷劫）必须在 PixelFX V2 中注册',
  )

  const requiredIds = [
    // 8 通用反馈
    'feedback.attack',
    'feedback.impact',
    'feedback.crit',
    'feedback.castRing',
    'feedback.defeat',
    'feedback.revive',
    'feedback.regen',
    'feedback.burst',
    // 配表全部功法 + 踏云变招
    ...abilities.map(ability => ability.id),
    'ability.zhanyu.tayun',
    // 特质与装备反应
    'trait.xuyi',
    'trait.ranhun',
    'equip.elei',
    'equip.xingyun',
    // 全量 21 种即时丹药与符箓
    ...INSTANT_CONSUMABLE_ITEM_IDS,
    // 全量 9 张常驻阵盘 + 5 种阵盘反击
    ...Object.values(FORMATION_BUFF_TO_VFX).map(m => m.vfxId),
    ...Object.values(FORMATION_PROC_MAP),
  ]

  for (const id of requiredIds) {
    assert.equal(VFX.has(id), true, `PixelFX V2 缺失注册 ID: ${id}`)
  }

  const abilitiesById = new Map(abilities.map(ability => [ability.id, ability]))
  const setups = [
    {
      label: '横屏',
      casterEl: allyEl,
      targetEl: enemyEl,
      enemyEls: [enemyEl, topEnemyEl],
      allyEls: [allyEl, bottomAllyEl],
    },
    {
      label: '竖屏',
      casterEl: bottomAllyEl,
      targetEl: topEnemyEl,
      enemyEls: [topEnemyEl, enemyEl],
      allyEls: [bottomAllyEl, allyEl],
    },
  ]

  for (const setup of setups) {
    for (const id of requiredIds) {
      VFX.clear()
      const ability = abilitiesById.get(id)
      const isFriendlyTarget =
        ability?.discipline === 'internal' ||
        ['self', 'allAllies', 'lowestHitpointsAlly'].includes(ability?.targetType) ||
        id === 'feedback.castRing' ||
        id === 'feedback.revive' ||
        id === 'feedback.regen' ||
        id.endsWith('-pill') ||
        id.endsWith('-powder') ||
        id.endsWith('-balm') ||
        id.endsWith('-formation-disk')

      const res = VFX.play(id, {
        side: 'ally',
        casterEl: setup.casterEl,
        targetEl: isFriendlyTarget ? setup.casterEl : setup.targetEl,
        targetEls: isFriendlyTarget ? setup.allyEls : setup.enemyEls,
        allyEls: setup.allyEls,
        enemyEls: setup.enemyEls,
        damage: 240,
        perTargetDamage: 180,
        heal: 150,
        crit: true,
        hit: true,
        castMs: 1200,
        durationMs: 1200,
      })

      assert.ok(
        VFX.activeCount().total > 0,
        `${setup.label} 下播放 ${id} 应激活至少 1 个 PixelFX 实例`,
      )
      stepRaf(34)
      if (res && typeof res.stop === 'function') {
        if (typeof res.pulse === 'function') res.pulse()
        stepRaf(34)
        res.stop(100)
        stepRaf(150)
      }
    }
  }

  VFX.dispose()
})

test('pixelfx-prod-adapter：生产模式页面不可见时阻止新特效与定时器累积，clear 同步取消挂起 rAF', () => {
  const { VFX, sandbox, rafQueue, timerQueue, allyEl, enemyEl } = createHeadlessPixelFxSandbox()

  VFX.play('feedback.attack', {
    side: 'ally',
    casterEl: allyEl,
    targetEl: enemyEl,
    targetEls: [enemyEl],
    allyEls: [allyEl],
    enemyEls: [enemyEl],
    damage: 100,
    hit: true,
  })
  assert.ok(rafQueue.size > 0, '可见时 play 应注册动画帧')
  assert.ok(VFX.activeCount().total > 0)

  // clear() 必须同时清空在途定时器与挂起的 requestAnimationFrame，防止切回首帧集中爆播
  VFX.clear()
  assert.equal(rafQueue.size, 0, 'clear 后不应残留挂起的 rAF')
  assert.equal(timerQueue.length, 0, 'clear 后不应残留定时器')
  assert.equal(VFX.activeCount().total, 0)

  // 切到后台标签页后，生产模式 play() 与 after() 不再新增粒子、动画帧或定时器
  sandbox.document.visibilityState = 'hidden'
  const hiddenPlay = VFX.play('feedback.attack', {
    side: 'ally',
    casterEl: allyEl,
    targetEl: enemyEl,
    targetEls: [enemyEl],
    allyEls: [allyEl],
    enemyEls: [enemyEl],
    damage: 100,
    hit: true,
  })
  let afterFired = false
  VFX.after(120, () => {
    afterFired = true
  })
  assert.equal(hiddenPlay, null)
  assert.equal(rafQueue.size, 0, '后台状态不应排队新的 rAF')
  assert.equal(timerQueue.length, 0, '后台状态不应排队新的定时器')
  assert.equal(VFX.activeCount().total, 0)
  assert.equal(afterFired, false)

  sandbox.document.visibilityState = 'visible'
  VFX.dispose()
})

test('combatVfxStore：特效开关读写持久化与默认值兜底', async () => {
  const {
    COMBAT_VFX_STORAGE_KEY,
    readStoredCombatVfxEnabled,
    persistCombatVfxEnabled,
  } = await import('../game/combatVfxStore.ts')

  const backing = new Map()
  const mockStorage = {
    getItem: key => backing.get(key) ?? null,
    setItem: (key, value) => backing.set(key, value),
  }

  assert.equal(readStoredCombatVfxEnabled(mockStorage), true, '未配置时默认开启特效')
  persistCombatVfxEnabled(false, mockStorage)
  assert.equal(backing.get(COMBAT_VFX_STORAGE_KEY), 'false')
  assert.equal(readStoredCombatVfxEnabled(mockStorage), false)

  persistCombatVfxEnabled(true, mockStorage)
  assert.equal(backing.get(COMBAT_VFX_STORAGE_KEY), 'true')
  assert.equal(readStoredCombatVfxEnabled(mockStorage), true)
})

test('PixelFX V2 模块导入顺序门禁：防止 Vite eager glob 提升抢跑导致 CombatArena 初始化崩溃', () => {
  const vfxDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)))
  const engineSrc = fs.readFileSync(path.join(vfxDir, 'engine.ts'), 'utf8')
  const coreSrc = fs.readFileSync(path.join(vfxDir, 'pixelCore.ts'), 'utf8')
  const modulesSrc = fs.readFileSync(path.join(vfxDir, 'pixelModules.ts'), 'utf8')
  const adapterSrc = fs.readFileSync(path.join(vfxDir, 'pixelAdapter.ts'), 'utf8')

  // 三个子模块各用 import.meta.glob(..., { eager: true }) 时，内部绝不能含前置 import，否则 Vite 会把 glob 提升到文件顶行反超依赖。
  for (const [name, src] of [
    ['pixelCore.ts', coreSrc],
    ['pixelModules.ts', modulesSrc],
    ['pixelAdapter.ts', adapterSrc],
  ]) {
    assert.equal(
      /^\s*import\s+/m.test(src),
      false,
      `${name} 使用 eager import.meta.glob，禁止再包含静态 import 语句（否则 Vite glob 顶置会反转求值顺序）`,
    )
  }

  // engine.ts 必须按严格兄弟静态导入顺序先导入 core -> modules -> adapter。
  const idxCore = engineSrc.indexOf("'./pixelCore'")
  const idxModules = engineSrc.indexOf("'./pixelModules'")
  const idxAdapter = engineSrc.indexOf("'./pixelAdapter'")
  assert.ok(idxCore > 0 && idxModules > idxCore && idxAdapter > idxModules, 'engine.ts 必须严格按 pixelCore -> pixelModules -> pixelAdapter 顺序静态导入')
})
