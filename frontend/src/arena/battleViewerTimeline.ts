import type { ArenaEvent, ArenaGame, Fighter } from './types'

/** 按现实秒显示赛制加速，不叠加观众选用的播放速度。 */
export function battlePace(seconds: number) {
  const speed = seconds < 60 ? 1 : 2 + Math.max(0, seconds - 120) / 30
  const bonus = seconds < 60 ? 0 : 50 + Math.floor((seconds - 60) / 10) * 10
  return { speed, bonus }
}

function initialSide({ hp, mp }: Fighter) {
  return { hp, mp, shield: 0, damage: 0, healing: 0, critical: 0, dodged: 0, buffs: [] as (VisibleBuff & { duration: number })[],
    castEnd: 0, castStart: 0, castingId: '', itemId: '', itemUntil: 0 }
}

export type BattleSide = ReturnType<typeof initialSide>

export type VisibleBuff = NonNullable<ArenaEvent['buffs']>[number]
type BuffChange = { buff: VisibleBuff; delta: number; total: number }
export type BattleLine = ArenaEvent & { changes?: BuffChange[]; burning?: VisibleBuff; reflected?: boolean }

export function isBasicAttack(e: ArenaEvent) {
  return !e.sync && !e.abilityId && e.fromA !== e.toA && e.duration > 0
}

/** 反伤没有技能标识。按同刻已结算的反向命中核对，不要求紧邻（可能夹有汲取、装备反应）。 */
function isReflectedHit(events: ArenaEvent[], index: number) {
  const e = events[index]
  if (e.sync || e.abilityId || e.duration !== 0 || e.fromA === e.toA || !e.hit || e.critical || e.damage <= 0) return false
  for (let i = index - 1; i >= 0 && events[i].time === e.time; i--) {
    const hit = events[i]
    if (!hit.sync && hit.fromA === e.toA && hit.toA === e.fromA && hit.hit && hit.damage > 0
      && (hit.abilityId || isBasicAttack(hit))) return true
  }
  return false
}

/** 状态是受影响一侧的全量快照。缺省表示未变，空数组才是清空；同刻只报告净变化。 */
function buffChanges(before: VisibleBuff[], after: VisibleBuff[]) {
  const changes: BuffChange[] = []
  const previous = new Map(before.map(buff => [buff.id, buff]))
  for (const buff of after) {
    const old = previous.get(buff.id)
    previous.delete(buff.id)
    const delta = buff.stacks - (old?.stacks ?? 0)
    if (delta || (old && buff.until > old.until)) changes.push({ buff, delta, total: buff.stacks })
  }
  for (const buff of previous.values()) changes.push({ buff, delta: -buff.stacks, total: 0 })
  return changes
}

/** 按事件下标截取已公开的日志，回拖不重新计算层数，也不把读条、计分同步误报为普攻。 */
export function battleLog(events: ArenaEvent[]) {
  const sides: VisibleBuff[][] = [[], []]
  const lines: BattleLine[] = []
  const ends = [0]
  for (const [index, e] of events.entries()) {
    const target = e.toA ? 0 : 1
    const before = sides[target]
    const changes = e.buffs && buffChanges(before, e.buffs)
    if (e.buffs) sides[target] = e.buffs
    if (changes?.length || e.healing > 0 || (!e.sync && (e.abilityId || e.fromA !== e.toA || e.damage > 0))) {
      const burning = e.abilityId === 'trait.ranhun' && before.find(b => b.id === 'buff.ranhun')
      lines.push({ ...e, ...(changes?.length && { changes }), ...(burning && { burning }),
        ...(isReflectedHit(events, index) && { reflected: true }) })
    }
    ends.push(lines.length)
  }
  return (count: number) => lines.slice(0, ends[count] ?? 0)
}

/** 同刻事件沿用服务端顺序。每次轮询仅建一次索引，回拖时不逆推资源或重复累加伤害。 */
export function battleTimeline(a: Fighter, b: Fighter, game: ArenaGame) {
  const frames = [{ a: initialSide(a), b: initialSide(b) }]
  for (const event of game.events) {
    const last = frames[frames.length - 1]
    const frame = { a: { ...last.a }, b: { ...last.b } }
    const source = event.fromA ? frame.a : frame.b
    const target = event.toA ? frame.a : frame.b
    source.mp = event.sourceMp
    source.shield = event.sourceShield
    source.healing += event.healing
    if (event.buffs) target.buffs = event.buffs.map(buff => {
      const previous = target.buffs.find(old => old.id === buff.id && old.until === buff.until)
      return { ...buff, duration: previous?.duration ?? buff.until - event.time }
    })
    if (!event.sync && source !== target) {
      source.damage += event.damage
      if (event.critical) source.critical++
      if (!event.hit) target.dodged++
    }
    if (event.effectiveDamageAfter != null) target.damage = event.effectiveDamageAfter
    if (event.castEnd != null && (event.castEnd !== target.castEnd || (event.castingId ?? '') !== target.castingId)) {
      target.castStart = event.time
      target.castEnd = event.castEnd
      target.castingId = event.castingId ?? ''
    }
    if (event.abilityId?.startsWith('item.')) {
      source.itemId = event.abilityId
      source.itemUntil = event.time + 1.5
    }
    target.hp = event.hp
    target.mp = event.mp
    target.shield = event.shield
    frames.push(frame)
  }
  return (time: number) => {
    const seconds = Math.max(0, Math.min(game.seconds, time))
    let lo = 0, hi = game.events.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (game.events[mid].time <= seconds) lo = mid + 1
      else hi = mid
    }
    return { ...frames[lo], count: lo, seconds, winner: seconds === game.seconds ? game.winner : '' }
  }
}

export function toCombatEvent(event: ArenaEvent, index: number) {
  return {
    key: String(index), delay: 0, comboIndex: 0,
    event: {
      at: event.time, attackerId: event.fromA ? 'player' : 'enemy:0', targetId: event.toA ? 'player' : 'enemy:0',
      abilityId: event.abilityId, hit: event.hit, critical: event.critical, damage: event.damage,
      targetHp: event.hp, targetShield: event.shield, attackerShield: event.sourceShield,
    },
  }
}
