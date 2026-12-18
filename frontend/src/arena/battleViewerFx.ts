import '../vfx/engine'
import { groupCombatEventBatches, resolveRegisteredVfxId } from '../vfx/vfxRouting'
import { toCombatEvent } from './battleViewerTimeline'
import type { ArenaEvent } from './types'

interface PixelStage {
  measureEl(el: HTMLElement): { x: number; y: number; headY: number; footY: number; w: number; h: number } | null
  spawn(definition: unknown, context: object): void
  clear(keepPersistents: boolean): void
  dispose(): void
}

/** 正式桥接器的 mount 会销毁上一个战场。观战与本体可同时存在，单独持有 PixelStage，共享引擎、特效包和出招路由。 */
export function mountViewerFx(shellEl: HTMLElement, groundHost: HTMLElement, skyHost: HTMLElement, left: HTMLElement, right: HTMLElement) {
  const { DaoHuaPixelFX: fx } = window as Window & typeof globalThis & { DaoHuaPixelFX: {
    PixelStage: new (options: object) => PixelStage
    resolve(id: string): unknown
  } }
  const stage = new fx.PixelStage({ shellEl, groundHost, skyHost, pixelScale: 2, production: true })
  const combos = { player: 0, enemy: 0 }
  return {
    clear: () => stage.clear(false),
    dispose: () => stage.dispose(),
    play(events: ArenaEvent[]) {
      const a = stage.measureEl(left), b = stage.measureEl(right)
      if (!a || !b) return
      const ally = { ...a, id: 'player' }, enemy = { ...b, id: 'enemy:0' }
      const actions = events.filter(e => !e.sync && (e.abilityId || e.fromA !== e.toA)).map(toCombatEvent)
      for (const batch of groupCombatEventBatches(actions)) {
        const fromA = batch.attackerId === ally.id
        const caster = fromA ? ally : enemy
        const primaryTarget = batch.targetIds[0] === ally.id ? ally : enemy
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
