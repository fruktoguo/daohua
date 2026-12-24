import '../vfx/engine'
import { combatHitDelayMilliseconds } from '../game/combatFeedback'
import { stripPerCasterBuffSuffix } from '../game/entityNames'
import { FORMATION_BUFF_TO_VFX, FORMATION_PROC_MAP, PILL_BUFF_TO_ITEM, groupCombatEventBatches, resolveRegisteredVfxId } from '../vfx/vfxRouting'
import { actorKey, type BattleTeam, toCombatEvent, type BattleLine, type BattleSide } from './battleViewerTimeline'

const equipmentTriggers: Readonly<Record<string, string>> = {
  'equipment.changhu-pendant': 'equip.elei',
  'equipment.starfall-crown': 'equip.xingyun',
}

// 血祭与共享触发路由一致，借用血煞的布阵、常驻和爆发三种独立演出。
const bloodDisk = 'item.xuesha-formation-disk'

function formationFx(id: string | null | undefined) {
  if (!id?.endsWith('-formation-disk')) return undefined
  return id === 'item.xueji-formation-disk' ? bloodDisk : id
}

interface PixelStage {
  measureEl(el: HTMLElement): { x: number; y: number; headY: number; footY: number; w: number; h: number } | null
  spawn(definition: unknown, context: object): void
  setPersistent(key: string, definition: unknown, context: object): { t: number } | null
  stopPersistent(key: string, fadeMs: number): void
  clear(keepPersistents: boolean): void
  dispose(): void
}

/** 正式桥接器的 mount 会销毁上一个战场。观战与本体可同时存在，单独持有 PixelStage，共享引擎、特效包和出招路由。 */
export function mountViewerFx(shellEl: HTMLElement, groundHost: HTMLElement, skyHost: HTMLElement, left: HTMLElement, right: HTMLElement, leftShen?: HTMLElement | null, rightShen?: HTMLElement | null) {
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
    for (const el of [left, right, leftShen, rightShen]) el?.classList.remove(...motions)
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
    sync(a: BattleTeam, b: BattleTeam, seconds: number) {
      const next = new Set<string>()
      function syncActor(el: HTMLElement, side: string, state: BattleSide, slot = 0) {
        if (state.hp <= 0) return
        const resolveAnchor = () => {
          const pos = stage.measureEl(el)
          return pos && { ...pos, halfW: Math.max(22, pos.w * 0.65), halfH: Math.max(26, pos.h * 0.55) }
        }
        function keep(id: string, key: string, extra?: object) {
          const def = fx.resolve(id)
          if (!def?.createPersistent) return
          const k = `${side}:${slot}:${key}`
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
          keep(id === 'formation.xueji' ? bloodDisk : FORMATION_BUFF_TO_VFX[id]?.vfxId ?? PILL_BUFF_TO_ITEM[id] ?? id.replace(/^ability-buff:/, ''), id)
        }
      }
      syncActor(left, 'ally', a)
      syncActor(right, 'enemy', b)
      if (leftShen && a.yuanshen) syncActor(leftShen, 'ally', a.yuanshen, 1)
      if (rightShen && b.yuanshen) syncActor(rightShen, 'enemy', b.yuanshen, 1)
      for (const key of active) if (!next.has(key)) {
        stage.stopPersistent(key, 120)
        active.delete(key)
      }
    },
    play(events: BattleLine[]) {
      const a = stage.measureEl(left), b = stage.measureEl(right)
      if (!a || !b) return
      const ally = { ...a, id: 'player' }, enemy = { ...b, id: 'enemy:0' }
      const isPortrait = shellEl.clientHeight > shellEl.clientWidth
      const anchors = new Map([[ally.id, ally], [enemy.id, enemy]])
      const actors = new Map([[ally.id, left], [enemy.id, right]])
      for (const [el, id] of [[leftShen, 'ally:1'], [rightShen, 'enemy:1']] as const) {
        if (!el) continue
        const position = stage.measureEl(el)
        if (position) anchors.set(id, { ...position, id })
        actors.set(id, el)
      }
      function spawn(id: string, line: BattleLine, extra: object) {
        const { fromA, toA } = line
        const definition = fx.resolve(id)
        if (!definition) return
        const caster = anchors.get(actorKey(fromA, line.sourceShen))
        const primaryTarget = anchors.get(actorKey(toA, line.targetShen))
        if (!caster || !primaryTarget) return
        stage.spawn(definition, {
          caster, primaryTarget, targets: [primaryTarget], secondaryTargets: [], allies: [ally], enemies: [enemy],
          allyCenter: ally, sideCenter: fromA ? enemy : ally, isPortrait,
          extra: { side: fromA ? 'ally' : 'enemy', attackerKey: caster.id, ...extra },
        })
      }
      // 同刻布阵、反击和汲取可能带相同物品 ID。只合并主动事件，不能把结算回声并进出手批次。
      const actions = events.flatMap((e, i) => e.kind === 'basic' || e.kind === 'skill' || e.kind === 'item'
        ? [toCombatEvent(e, i)] : [])
      const batches = new Map(groupCombatEventBatches(actions).map(batch => [batch.key, batch]))
      for (const [index, line] of events.entries()) {
        const batch = batches.get(String(index))
        const source = actors.get(actorKey(line.fromA, line.sourceShen))
        const target = actors.get(actorKey(line.toA, line.targetShen))
        if (!source || !target) continue
        if (!batch) {
          if (line.kind !== 'passive' && line.kind !== 'periodic' && line.kind !== 'reflect' && line.kind !== 'unknown') continue
          if (line.hit && line.damage > 0) animate(target, 'is-hit')
          // 被动只认专属触发特效，不按来源功法重播，也不走普攻兜底。
          const id = line.abilityId
          // 旧战报的血煞汲取也标作阵盘被动，只有对敌段才触发反击。
          if (!id || line.kind === 'unknown') continue
          const disk = formationFx(id)
          const proc = disk ? line.fromA !== line.toA && FORMATION_PROC_MAP[disk]
            : equipmentTriggers[id] ?? (id.startsWith('trait.') ? id : undefined)
          if (proc) spawn(proc, line, { crit: line.critical, hit: line.hit, damage: line.damage })
          continue
        }
        const { fromA, toA } = line
        const basic = line.kind === 'basic'
        animate(source, basic ? 'is-action-attack' : 'is-action-cast')
        if (toA !== fromA) {
          const timer = window.setTimeout(() => {
            timers.delete(timer)
            animate(target, batch.anyHit ? 'is-hit' : 'is-dodging')
          }, combatHitDelayMilliseconds(batch))
          timers.add(timer)
        }
        // 通用解析器将阵盘 ID 默认视为反击，首次布阵必须直接取原始注册项。
        const ability = batch.abilityId
        const id = basic ? 'feedback.attack' : formationFx(ability)
          ?? resolveRegisteredVfxId(ability, Boolean(line.morphed), key => Boolean(fx.resolve(key)))
        if (!basic && id === 'feedback.attack') continue
        spawn(id, line, {
          attackVariant: basic ? combos[fromA ? 'player' : 'enemy']++ % 6 : undefined,
          crit: batch.anyCrit, hit: batch.anyHit, damage: batch.totalDamage, morphed: line.morphed,
          broken: line.break, parried: line.parried,
        })
      }
    },
  }
}
