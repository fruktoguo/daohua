import '../vfx/engine'
import { combatHitDelayMilliseconds } from '../game/combatFeedback'
import { stripPerCasterBuffSuffix } from '../game/entityNames'
import { FORMATION_BUFF_TO_VFX, PILL_BUFF_TO_ITEM, groupCombatEventBatches, resolveRegisteredVfxId } from '../vfx/vfxRouting'
import { isBasicAttack, toCombatEvent, type BattleSide } from './battleViewerTimeline'
import type { ArenaEvent } from './types'

interface PixelStage {
  measureEl(el: HTMLElement): { x: number; y: number; headY: number; footY: number; w: number; h: number } | null
  spawn(definition: unknown, context: object): void
  setPersistent(key: string, definition: unknown, context: object): { t: number } | null
  stopPersistent(key: string, fadeMs: number): void
  clear(keepPersistents: boolean): void
  dispose(): void
}

/** 正式桥接器的 mount 会销毁上一个战场。观战与本体可同时存在，单独持有 PixelStage，共享引擎、特效包和出招路由。 */
export function mountViewerFx(shellEl: HTMLElement, groundHost: HTMLElement, skyHost: HTMLElement, left: HTMLElement, right: HTMLElement) {
  const { DaoHuaPixelFX: fx } = window as Window & typeof globalThis & { DaoHuaPixelFX: {
    PixelStage: new (options: object) => PixelStage
    resolve(id: string): { createPersistent?: unknown; element?: string } | undefined
  } }
  const stage = new fx.PixelStage({ shellEl, groundHost, skyHost, pixelScale: 2, production: true })
  const combos = { player: 0, enemy: 0 }
  const active = new Set<string>()
  const timers = new Set<number>()
  const actions = ['is-action-attack', 'is-action-cast', 'is-dodging']
  const motions = [...actions, 'is-hit']

  function reset() {
    timers.forEach(id => window.clearTimeout(id))
    timers.clear()
    active.clear()
    for (const el of [left, right]) el.classList.remove(...motions)
    stage.clear(false)
  }

  function animate(el: HTMLElement, motion: string) {
    // 闪避与出招共用外层，受击后仰独立叠在内层。
    if (motion === 'is-hit') el.classList.remove(motion)
    else el.classList.remove(...actions)
    // 连续同招也从第一帧起手，不重挂立绘或丢失测量锚点。
    void el.offsetWidth
    el.classList.add(motion)
  }

  return {
    clear: reset,
    dispose() { reset(); stage.dispose() },
    sync(a: BattleSide, b: BattleSide, seconds: number) {
      const next = new Set<string>()
      function syncActor(el: HTMLElement, side: string, state: BattleSide) {
        if (state.hp <= 0) return
        const resolveAnchor = () => {
          const pos = stage.measureEl(el)
          return pos && { ...pos, halfW: Math.max(22, pos.w * 0.65), halfH: Math.max(26, pos.h * 0.55) }
        }
        function keep(id: string, key: string, extra?: object) {
          const def = fx.resolve(id)
          if (!def?.createPersistent) return
          const k = `${side}:${key}`
          if (!active.has(k)) {
            const entry = stage.setPersistent(k, def, { side, resolveAnchor, extra })
            if (!entry) return
            if (id === 'feedback.castRing') entry.t = seconds - state.castStart
            active.add(k)
          }
          next.add(k)
        }
        if (state.castEnd > seconds) {
          keep('feedback.castRing', `cast:${state.castEnd}:${state.castingId}`, {
            castMs: (state.castEnd - state.castStart) * 1000,
            element: state.castingId ? fx.resolve(state.castingId)?.element : 'none',
          })
        }
        for (const buff of state.buffs) {
          if (buff.until <= seconds) continue
          const id = stripPerCasterBuffSuffix(buff.id)
          keep(FORMATION_BUFF_TO_VFX[id]?.vfxId ?? PILL_BUFF_TO_ITEM[id] ?? id.replace(/^ability-buff:/, ''), id)
        }
      }
      syncActor(left, 'ally', a)
      syncActor(right, 'enemy', b)
      for (const key of active) if (!next.has(key)) {
        stage.stopPersistent(key, 120)
        active.delete(key)
      }
    },
    play(events: ArenaEvent[]) {
      const a = stage.measureEl(left), b = stage.measureEl(right)
      if (!a || !b) return
      const ally = { ...a, id: 'player' }, enemy = { ...b, id: 'enemy:0' }
      const actions = events.filter(e => !e.sync && (e.abilityId || isBasicAttack(e))).map(toCombatEvent)
      for (const batch of groupCombatEventBatches(actions)) {
        const fromA = batch.attackerId === ally.id
        const caster = fromA ? ally : enemy
        const primaryTarget = batch.targetIds[0] === ally.id ? ally : enemy
        animate(fromA ? left : right, batch.abilityId ? 'is-action-cast' : 'is-action-attack')
        if (primaryTarget !== caster) {
          const timer = window.setTimeout(() => {
            timers.delete(timer)
            animate(fromA ? right : left, batch.anyHit ? 'is-hit' : 'is-dodging')
          }, combatHitDelayMilliseconds(batch))
          timers.add(timer)
        }
        const id = resolveRegisteredVfxId(batch.abilityId, false, key => Boolean(fx.resolve(key)))
        stage.spawn(fx.resolve(id), {
          caster, primaryTarget, targets: [primaryTarget], secondaryTargets: [], allies: [ally], enemies: [enemy],
          allyCenter: ally, sideCenter: fromA ? enemy : ally, isPortrait: false,
          extra: {
            side: fromA ? 'ally' : 'enemy', attackerKey: caster.id,
            attackVariant: batch.abilityId ? undefined : combos[fromA ? 'player' : 'enemy']++ % 6,
            crit: batch.anyCrit, hit: batch.anyHit, damage: batch.totalDamage,
          },
        })
      }
    },
  }
}
