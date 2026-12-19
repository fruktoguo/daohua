import type { ArenaEvent, ArenaGame, Fighter } from './types'

/** 按现实秒显示赛制加速，不叠加观众选用的播放速度。 */
export function battlePace(seconds: number) {
  const speed = seconds < 60 ? 1 : 2 + Math.max(0, seconds - 120) / 30
  const bonus = seconds < 60 ? 0 : 50 + Math.floor((seconds - 60) / 10) * 10
  return { speed, bonus }
}

function initialSide({ hp, mp }: Fighter) {
  return { hp, mp, shield: 0, damage: 0, healing: 0, critical: 0, dodged: 0, buffs: [] as NonNullable<ArenaEvent['buffs']>,
    castEnd: 0, castStart: 0, castingId: '', itemId: '', itemUntil: 0 }
}

export type BattleSide = ReturnType<typeof initialSide>

/** 资源同步中只有实际回血形成日志，避免把读条、面板或计分刷新误报为普攻。 */
export function battleLog(events: ArenaEvent[], count: number) {
  return events.slice(0, count).filter(e => e.healing > 0 || (!e.sync && (e.abilityId || e.fromA !== e.toA || e.damage > 0)))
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
    if (event.buffs) target.buffs = event.buffs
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
