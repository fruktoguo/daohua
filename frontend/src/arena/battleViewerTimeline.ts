import type { ArenaEvent, ArenaEventKind, ArenaGame, Fighter } from './types'

/** 按现实秒显示赛制加速，不叠加观众选用的播放速度。 */
export function battlePace(seconds: number) {
  const speed = seconds < 60 ? 1 : 2 + Math.max(0, seconds - 120) / 30
  const bonus = seconds < 60 ? 0 : 50 + Math.floor((seconds - 60) / 10) * 10
  return { speed, bonus }
}

function initialSide({ hp, mp }: Pick<Fighter, 'hp' | 'mp'>) {
  return { hp, mp, jindanMana: undefined as number | undefined, fabaoMana: undefined as number | undefined, shield: 0, damage: 0, healing: 0, critical: 0, dodged: 0, buffs: [] as (VisibleBuff & { duration: number })[],
    castEnd: 0, castStart: 0, castingId: '', itemId: '', itemUntil: 0 }
}

export type BattleSide = ReturnType<typeof initialSide>
export type BattleTeam = BattleSide & { yuanshen?: BattleSide }

function team(fighter: Fighter): BattleTeam {
  const side: BattleTeam = initialSide(fighter)
  if (fighter.yuanshenHp != null && fighter.yuanshenMp != null) {
    side.yuanshen = initialSide({ hp: fighter.yuanshenHp, mp: fighter.yuanshenMp })
  }
  return side
}

function copyTeam(side: BattleTeam): BattleTeam {
  return side.yuanshen ? { ...side, yuanshen: { ...side.yuanshen } } : { ...side }
}

/** 仅携带元神的阵营将下标 1 解释为元神；其他非零下标是召唤物，不改写主角资源。 */
function member(side: BattleTeam, index = 0): BattleSide {
  if (!index) return side
  return index === 1 && side.yuanshen ? side.yuanshen : { ...side }
}

export type VisibleBuff = NonNullable<ArenaEvent['buffs']>[number]
type BuffChange = { buff: VisibleBuff; delta: number; total: number }
export type BattleLine = ArenaEvent & {
  sourceShen?: boolean; targetShen?: boolean
  kind: ArenaEventKind; changes?: BuffChange[]; burning?: VisibleBuff; morphed?: boolean
  hpDelta?: number; shieldDelta?: number; sourceShieldDelta?: number
}

function isBasicAttack(e: ArenaEvent) {
  return !e.sync && !e.abilityId && e.fromA !== e.toA && e.duration > 0
}

/** 只有未标注来源的公开记录才按可观察的动作和状态识别，未知衍生伤害不补成普攻。 */
function eventKind(events: ArenaEvent[], index: number): ArenaEventKind {
  const e = events[index]
  if (e.kind) return e.kind
  if (e.sync) return 'sync'
  if (isBasicAttack(e)) return 'basic'
  if (isReflectedHit(events, index)) return 'reflect'
  const id = e.abilityId
  if (!id) return 'unknown'
  if (id.startsWith('ability.')) return 'skill'
  if (id.startsWith('item.')) {
    if (id.endsWith('-formation-disk') && (e.fromA !== e.toA || e.healing > 0)) return 'passive'
    return 'item'
  }
  if (id === 'trait.ranhun' || id.startsWith('buff.yehuo')) return 'periodic'
  return 'passive'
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

// 同刻多段会回填相同的波末盾值。逐段展示吸收，只把扣除全部吸收后的净变化额外列一次。
function shieldTracker() {
  let shield = 0, start = 0, absorbed = 0
  let changed: BattleLine | undefined
  let onSource = false
  return {
    observe(line: BattleLine, source: boolean) {
      const next = source ? line.sourceShield : line.shield
      if (shield !== next) {
        changed = line
        onSource = source
      }
      shield = next
      if (!source) absorbed += line.shieldAbsorbed ?? 0
    },
    flush() {
      const delta = shield - start + absorbed
      if (changed && Math.abs(delta) > 1e-8) {
        if (onSource) changed.sourceShieldDelta = delta
        else changed.shieldDelta = delta
      }
      start = shield
      absorbed = 0
      changed = undefined
    },
  }
}

/** 日志、角色状态与表现共用一份按原下标解析的结果，不重排同刻事件，也不跨局借用状态。 */
export function resolveBattleEvents(events: ArenaEvent[], a?: Fighter, b?: Fighter): BattleLine[] {
  const initial = () => ({ buffs: [] as VisibleBuff[], shield: shieldTracker(), hp: undefined as number | undefined,
    cost: undefined as BattleLine | undefined })
  const units = new Map<string, ReturnType<typeof initial>>()
  function unit(side: boolean, index = 0) {
    const key = `${side}:${index}`
    if (!units.has(key)) units.set(key, initial())
    return units.get(key)!
  }
  return events.map((e, index) => {
    const source = unit(e.fromA, e.attackerUnitIndex), target = unit(e.toA, e.targetUnitIndex)
    const kind = eventKind(events, index)
    const line: BattleLine = { ...e, kind }
    if ((e.fromA ? a : b)?.yuanshenHp != null && e.attackerUnitIndex === 1) line.sourceShen = true
    if ((e.toA ? a : b)?.yuanshenHp != null && e.targetUnitIndex === 1) line.targetShen = true
    if (e.abilityNameOverride || (!e.kind && e.abilityId === 'ability.zhanyu'
      && source.buffs.some(buff => buff.id === 'buff.yixing' && buff.stacks > 0 && buff.until > e.time))) line.morphed = true
    if (kind === 'periodic' && e.abilityId === 'trait.ranhun') {
      line.burning = target.buffs.find(buff => buff.id === 'buff.ranhun' && buff.until >= e.time)
    }
    if (e.buffs) {
      const changes = buffChanges(target.buffs, e.buffs)
      if (changes.length) line.changes = changes
      target.buffs = e.buffs
    }
    // 仅同刻已经公开读条的代价可关联技能；终局前未公开的起手不能通过战报泄露。
    if (kind === 'hpCost' && !e.abilityId) source.cost = line
    if (e.castingId && target.cost?.time === e.time && !target.cost.abilityId) {
      target.cost.abilityId = e.castingId
      target.cost = undefined
    }
    if (target.hp != null && target.hp > e.hp && e.hpLost == null && e.hpCost == null) line.hpDelta = e.hp - target.hp
    if (source !== target) source.shield.observe(line, true)
    target.shield.observe(line, false)
    if (events[index + 1]?.time !== e.time) {
      for (const state of units.values()) state.shield.flush()
    }
    target.hp = e.hp
    return line
  })
}

/** 按事件下标截取已公开的日志，回拖不重新计算层数，也不把读条、计分同步误报为普攻。 */
export function battleLog(events: BattleLine[]) {
  const lines: BattleLine[] = []
  const ends = [0]
  for (const e of events) {
    if (e.changes || e.hpDelta || e.shieldDelta || e.sourceShieldDelta || e.hpCost || e.manaDrained || e.healing > 0
      || (!e.sync && (e.abilityId || e.fromA !== e.toA || e.damage > 0))) lines.push(e)
    ends.push(lines.length)
  }
  return (count: number) => lines.slice(0, ends[count] ?? 0)
}

/** 同刻事件沿用服务端顺序。每次轮询仅建一次索引，回拖时不逆推资源或重复累加伤害。 */
export function battleTimeline(a: Fighter, b: Fighter, game: ArenaGame) {
  const frames = [{ a: team(a), b: team(b) }]
  for (const event of game.events) {
    const last = frames[frames.length - 1]
    const frame = { a: copyTeam(last.a), b: copyTeam(last.b) }
    const source = member(event.fromA ? frame.a : frame.b, event.attackerUnitIndex)
    const target = member(event.toA ? frame.a : frame.b, event.targetUnitIndex)
    if (event.jindanManaAfter != null) target.jindanMana = event.jindanManaAfter
    if (event.fabaoManaAfter != null) target.fabaoMana = event.fabaoManaAfter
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
      if (!event.hit && !event.parried) target.dodged++
    }
    if (event.effectiveDamageAfter != null) target.damage = event.effectiveDamageAfter
    if (event.castEnd != null && (event.castEnd !== target.castEnd || (event.castingId ?? '') !== target.castingId)) {
      target.castStart = event.time
      target.castEnd = event.castEnd
      target.castingId = event.castingId ?? ''
    }
    if (event.kind === 'item' && event.abilityId) {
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

export function actorKey(left: boolean, shen = false) {
  return left ? (shen ? 'ally:1' : 'player') : (shen ? 'enemy:1' : 'enemy:0')
}

export function toCombatEvent(event: ArenaEvent & Pick<BattleLine, 'sourceShen' | 'targetShen'>, index: number) {
  return {
    key: String(index), delay: 0, comboIndex: 0,
    event: {
      at: event.time, attackerId: actorKey(event.fromA, event.sourceShen), targetId: actorKey(event.toA, event.targetShen),
      abilityId: event.abilityId, hit: event.hit, critical: event.critical, damage: event.damage,
      targetHp: event.hp, targetShield: event.shield, attackerShield: event.sourceShield,
    },
  }
}
