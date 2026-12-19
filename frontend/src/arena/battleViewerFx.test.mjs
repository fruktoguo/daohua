import '../../test-loader.mjs'
import { register } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'

// 只隔离依赖 Vite glob 的引擎入口，测试真实的观战批处理、动作与注册项选择。
register('data:text/javascript,' + encodeURIComponent(`
  export function resolve(id, context, next) {
    return id === '../vfx/engine' ? { url: 'data:text/javascript,', shortCircuit: true } : next(id, context)
  }
`))
const { mountViewerFx } = await import('./battleViewerFx.ts')

function play(t, events) {
  const motions = [], effects = [], timers = []
  const actor = side => ({ classList: { remove() {}, add(name) { motions.push([side, name]) } } })
  const registered = new Set(['ability.zhanyu', 'ability.zhanyu.tayun', 'feedback.attack', 'feedback.burst',
    'item.xuesha-formation-disk', 'item.xuesha-formation-disk.proc', 'equip.xingyun',
    'item.tianlei-formation-disk', 'item.tianlei-formation-disk.proc', 'trait.ranhun', 'equip.elei'])
  globalThis.window = {
    setTimeout(fn) { return timers.push(fn) },
    DaoHuaPixelFX: {
      resolve: id => registered.has(id) ? id : undefined,
      PixelStage: class {
        measureEl() { return {} }
        spawn(id, ctx) { effects.push([id, ctx.primaryTarget.id]) }
      },
    },
  }
  t.after(() => { delete globalThis.window })
  const viewer = mountViewerFx({}, {}, {}, actor('A'), actor('B'))
  viewer.play(events.map(e => ({ time: 1, fromA: true, toA: false, hit: true, damage: 10, duration: 0, ...e })))
  timers.forEach(fn => fn())
  return { motions, effects }
}

test('同刻布阵与阵法反击独立播放，汲取、消耗和同步不追加出手', t => {
  const abilityId = 'item.tianlei-formation-disk'
  const { motions, effects } = play(t, [
    { kind: 'item', abilityId, toA: true, damage: 0 },
    { kind: 'passive', abilityId },
    { kind: 'passive', abilityId: 'item.xuesha-formation-disk', toA: true, damage: 0, healing: 12 },
    { kind: 'item', abilityId: 'item.xueji-formation-disk', toA: true, damage: 0 },
    { kind: 'passive', abilityId: 'item.xueji-formation-disk' },
    ...['hpDrain', 'mpDrain', 'hpCost', 'sync'].map(kind => ({ kind, abilityId, toA: true })),
  ])
  assert.deepEqual(motions.filter(([, motion]) => motion !== 'is-hit'), [['A', 'is-action-cast'], ['A', 'is-action-cast']])
  assert.deepEqual(effects, [[abilityId, 'player'], [`${abilityId}.proc`, 'enemy:0'],
    ['item.xuesha-formation-disk', 'player'], ['item.xuesha-formation-disk.proc', 'enemy:0']])
})

test('反弹与周期保留受击，特质和装备只播专属反应，来源功法和未知事件不兜底普攻', t => {
  const { motions, effects } = play(t, [
    { kind: 'reflect', fromA: false, toA: true },
    { kind: 'periodic', abilityId: 'trait.ranhun' },
    { kind: 'passive', abilityId: 'equipment.changhu-pendant' },
    { kind: 'passive', abilityId: 'equipment.starfall-crown' },
    { kind: 'periodic', abilityId: 'ability.zhanyu' },
    { kind: 'unknown', abilityId: 'ability.zhanyu', damage: 0 },
  ])
  assert.deepEqual(motions, [['A', 'is-hit'], ['B', 'is-hit'], ['B', 'is-hit'], ['B', 'is-hit'], ['B', 'is-hit']])
  assert.deepEqual(effects, [['trait.ranhun', 'enemy:0'], ['equip.elei', 'enemy:0'], ['equip.xingyun', 'enemy:0']])
})

test('同步穿插零时长追加段不打乱斩玉与踏云，普攻仅播一次并保留闪避', t => {
  const { motions, effects } = play(t, [
    { kind: 'sync' }, { kind: 'skill', abilityId: 'ability.zhanyu', morphed: true },
    { kind: 'skill', abilityId: 'ability.zhanyu' }, { kind: 'basic', hit: false, damage: 0 },
  ])
  assert.deepEqual(effects.map(([id]) => id), ['ability.zhanyu.tayun', 'ability.zhanyu', 'feedback.attack'])
  assert.deepEqual(motions.at(-1), ['B', 'is-dodging'])
})
