import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArenaActionTrack, ArenaBuffSquare, ArenaResource, ArenaShieldSquare } from '../components/CombatArena'
import { AbilityReference, BuffCardDescription, BuffReference, RichContentSegmentView, TraitReference, useResolvedBuffCard } from '../components/EntityReference'
import { FloatingInfoCard, FloatingPopover, FloatingTooltip } from '../components/FloatingPopover'
import { createAbilityMorphAsideCard } from '../components/EffectTooltip'
import { StatGlyph } from '../components/StatGlyph'
import { formatNumber } from '../game/format'
import { CharacterAvatar } from '../components/CharacterAvatar'
import { DropdownSelect } from '../components/DropdownSelect'
import { Modal } from '../components/Modal'
import { UnitNumber } from '../components/UnitNumber'
import { ItemIcon } from '../components/ItemIcon'
import { isExternalLocaleActive, resolveAssetName, resolveLocalizedEntityName, stripPerCasterBuffSuffix } from '../game/entityNames'
import { combatSourceKind } from '../game/duelRecordFormatter'
import { hasTranslation, useT } from '../i18n'
import { useGameStore } from '../game/gameStore'
import { findAbilityInCatalog } from '../game/ids'
import { resolvePlayerActorId } from '../game/avatarStore'
import { useCombatVfxStore, useDocumentVisible } from '../game/combatVfxStore'
import { mountViewerFx } from './battleViewerFx'
import { actorKey as unitKey, type BattleTeam, battleLog, battlePace, battleTimeline, resolveBattleEvents, toCombatEvent, type BattleLine, type BattleSide } from './battleViewerTimeline'
import type { ArenaGame, ArenaReplay, Fighter } from './types'
import './battleViewer.css'

interface ViewerProps {
  replay: ArenaReplay
  onClose: () => void
  onPrev?: () => void
  onNext?: () => void
}

type ViewerGame = Omit<ArenaGame, 'events'> & { events: BattleLine[] }

const speeds = [0.25, 0.5, 1, 1.5, 2, 4, 8].map(n => ({ id: String(n), label: `${n}×` }))

function clock(time: number) {
  return `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`
}

const ReplayBuff = memo(function ReplayBuff({ buff, remaining }: { buff: BattleSide['buffs'][number]; remaining: number }) {
  const t = useT()
  const card = useResolvedBuffCard(buff.id)
  const name = resolveLocalizedEntityName(t, 'buff', buff.id, buff.name, card?.title)
  return <ArenaBuffSquare buff={{ buffId: buff.id, name, stacks: buff.stacks, effects: [],
    expiresAtUnixSeconds: buff.until, frozenRemainingSeconds: remaining }}
    replay={{ duration: buff.duration, tone: card?.tone, tooltip: <FloatingInfoCard
      title={name} badgeTone={card?.tone} badge={t('combat.arena.buffStacks', { n: buff.stacks })}
      subtitle={t('combat.arena.buffRemaining', { n: remaining })}
      description={card && <BuffCardDescription card={card} />}
      lines={card?.cardLines} footer={card?.subtitle} /> }} />
})

function Resources({ fighter, side, seconds, wins, won, role, events, count, shen = false }: {
  fighter: Fighter; side: BattleSide; seconds: number; wins: number; won: boolean
  role: 'player' | 'enemy'; events: BattleLine[]; count: number; shen?: boolean
}) {
  const t = useT()
  const visible = useDocumentVisible()
  const enabled = useCombatVfxStore(state => state.vfxEnabled)
  const actorKey = unitKey(role === 'player', shen)
  // 切局或拖动时从当前帧重新挂载，只让详情组件消费此后新到的受击事件。
  const [start] = useState(count)
  const recentEvents = useMemo(() => events.slice(Math.max(start, count - 48), count)
    .filter(e => !e.sync && (shen ? e.targetShen : !e.targetUnitIndex) && e.toA === (role === 'player') && (!e.hit || e.damage > 0))
    .map((e, i) => toCombatEvent(e, i).event), [events, count, start, role, shen])
  const active = side.hp > 0 && seconds < side.castEnd
  const progress = active ? (seconds - side.castStart) / (side.castEnd - side.castStart) : 0
  return <div className={`bv-side bv-side--${role}${shen ? ' bv-side--shen' : ''}`}>
    <div className="bv-name"><strong>{shen ? t('insight.unit.shen') : fighter.name}</strong>{!shen && <span>{won ? '本局胜' : fighter.realm} · {wins}胜</span>}</div>
    <div className="arena-vitals">
      <ArenaResource actorKey={actorKey} tone="hp" value={side.hp} max={shen ? fighter.yuanshenHp! : fighter.hp} recentEvents={recentEvents} isVisible={visible} vfxEnabled={enabled} />
      <ArenaResource actorKey={actorKey} tone="mp" value={side.mp} max={shen ? fighter.yuanshenMp! : fighter.mp} frozen={side.hp <= 0} isVisible={visible} vfxEnabled={enabled} />
      <ArenaActionTrack role={role} kind={!active ? 'wait' : side.castingId ? 'cast' : 'attack'}
        fill={<b style={{ transform: `scaleX(${progress})` }} />}
        badge={active && <span className="arena-action-badge">
          {side.castingId ? <><ItemIcon itemId={side.castingId} size={14} />{resolveAssetName(t, side.castingId)}</> : '普攻'}
          {(side.castEnd - seconds).toFixed(1)}s
        </span>} />
    </div>
    <div className="bv-buffs">
      {side.jindanMana != null && <span>丹 <UnitNumber value={side.jindanMana} /></span>}
      {side.fabaoMana != null && <span>宝 <UnitNumber value={side.fabaoMana} /></span>}
      {side.shield > 0 && <ArenaShieldSquare shield={side.shield} />}
      {seconds < side.itemUntil && <ItemIcon itemId={side.itemId} size={22} name={resolveAssetName(t, side.itemId)} />}
      {side.buffs.filter(b => b.until > seconds).map(buff => <ReplayBuff key={buff.id} buff={buff}
        remaining={Math.ceil((buff.until - seconds) * 10) / 10} />)}
    </div>
  </div>
}

const metrics = [
  ['damage', '伤害', 'phys-atk'], ['healing', '治疗', 'hp-regen'],
  ['critical', '暴击', 'crit'], ['dodged', '闪避', 'evasion'],
] as const

function Stats({ side }: { side: BattleTeam }) {
  const total = (key: typeof metrics[number][0]) => side[key] + (side.yuanshen?.[key] ?? 0)
  return <div className="bv-stats">
    {metrics.map(([key, label, glyph]) => <FloatingTooltip key={key} title={`${label} · ${formatNumber(total(key))}`}>
      <span className={`bv-stat bv-stat--${key}`} aria-label={`${label} ${side[key]}`}>
        <StatGlyph glyph={glyph} size={15} /><UnitNumber value={total(key)} disableTooltip />
      </span>
    </FloatingTooltip>)}
  </div>
}

/** 变招与原招共用标识和图标，但名称、目标和说明均取实际变招，不能被原招译名覆盖。 */
function MorphReference({ id, name }: { id: string; name?: string | null }) {
  const t = useT()
  const ability = useGameStore(state => findAbilityInCatalog(state.abilities, id))
  const card = ability && createAbilityMorphAsideCard(ability)
  const key = `game.ability.${id}.morphName`
  const title = name && !isExternalLocaleActive() ? name
    : hasTranslation(key) ? t(key) : name || card?.title || resolveAssetName(t, id)
  return <FloatingPopover trigger="hover" triggerClassName="log-reference log-reference--ability"
    content={<FloatingInfoCard title={title} badge={card?.mark} badgeTone="qi" subtitle={resolveAssetName(t, id)} description={card?.content} />}>
    <ItemIcon itemId={id} />{title}
  </FloatingPopover>
}

function BattleSource({ id, event }: { id: string; event: BattleLine }) {
  const t = useT()
  const baseId = stripPerCasterBuffSuffix(id)
  switch (combatSourceKind(baseId)) {
    case 'trait': return <TraitReference traitId={baseId} />
    case 'buff': return <BuffReference buffId={baseId} />
    case 'ability': return event.morphed || event.abilityNameOverride
      ? <MorphReference id={baseId} name={event.abilityNameOverride} /> : <AbilityReference abilityId={baseId} />
    case 'item': return <RichContentSegmentView segment={{ type: 'reference', kind: 'item', id: baseId, label: resolveAssetName(t, baseId) }} />
  }
}

function EventKind({ event: e }: { event: BattleLine }) {
  const t = useT()
  const formation = e.abilityId?.endsWith('-formation-disk')
  function tag(label: string, glyph?: string, hint?: string) {
    const mark = <span className="log-reference bv-kind">{glyph && <StatGlyph glyph={glyph} size={12} />}{label}</span>
    return hint ? <FloatingTooltip title={hint}>{mark}</FloatingTooltip> : mark
  }
  switch (e.kind) {
    case 'basic': return tag(t('social.arenaLog.basic'), 'phys-atk')
    case 'skill': return e.abilityId ? null : tag(t('combat.simulator.thSkill'), 'skill-bonus')
    case 'reflect': return tag(t('combat.stats.sourceReflect'), 'damage-reflect', t('insight.combat.damageReflectTooltip'))
    case 'hpDrain': return tag(t('insight.combat.hpDrain'), 'hp-drain', t('insight.combat.hpDrainTooltip'))
    case 'mpDrain': return tag(t('insight.combat.mpDrain'), 'mp-drain', t('insight.combat.mpDrainTooltip'))
    case 'item': return formation ? tag(t('social.arenaLog.deploy'), 'formation') : tag(t('social.arenaLog.use'))
    case 'periodic': return tag(t('combat.stats.duelRecordPeriodicAction'), formation ? 'formation' : undefined)
    case 'passive':
      if (!formation) return tag(t('social.arenaLog.passive'))
      if (e.abilityId === 'item.zhenyue-formation-disk' && e.fromA !== e.toA) return tag(t('social.arenaLog.counter'), 'formation')
      if (e.abilityId === 'item.xueji-formation-disk' && e.fromA !== e.toA) return tag(t('social.arenaLog.burst'), 'formation')
      return tag(t('social.arenaLog.formation'), 'formation')
    case 'unknown': case 'sync': case 'hpCost': return null
  }
}

function Amount({ label, value, signed = false, tone = '' }: { label: string; value: number; signed?: boolean; tone?: string }) {
  const number = `${signed && value > 0 ? '+' : ''}${formatNumber(value)}`
  return <span className={`bv-amount ${tone}`}><RichContentSegmentView segment={{ type: 'text', value: `${label} ${number}` }} /></span>
}

function ResultDetails({ event: e }: { event: BattleLine }) {
  const t = useT()
  const mechanic = (id: 'break' | 'parry' | 'crit' | 'dodge') =>
    <RichContentSegmentView segment={{ type: 'reference', kind: 'mechanic', id, label: t(`combat.arena.${id}`) }} />
  const miss = !e.hit && !e.parried && e.fromA !== e.toA && !e.sync && e.kind !== 'mpDrain'
  const showDamage = e.damage > 0 || (e.hit && !e.healing && (e.damageKind || e.critical || e.kind === 'basic' || e.kind === 'reflect'))
  const damage = e.damageKind === 'physical' ? t('combat.stats.duelRecordDamageTypePhysical')
    : e.damageKind === 'spell' ? t('combat.stats.duelRecordDamageTypeSpell')
      : e.damageKind === 'true' ? t('combat.stats.duelRecordDamageTypeTrue') : t('social.arenaLog.damage')
  // 历史记录缺项时不推算溢出；同刻多段伤害的盾值由时间线统一扣除已显示的抵扣。
  const overflow = e.hpLost != null && e.shieldAbsorbed != null ? e.damage - e.hpLost - e.shieldAbsorbed : 0
  const shield = e.shieldDelta ?? 0
  return <>
    {e.break && mechanic('break')}{e.parried && mechanic('parry')}{e.critical && mechanic('crit')}
    {miss && mechanic('dodge')}
    {showDamage && <Amount label={damage} value={e.damage} tone="bv-loss" />}
    {!!e.shieldAbsorbed && <Amount label={t('social.arenaLog.absorbed')} value={e.shieldAbsorbed} tone="bv-shield" />}
    {e.hpLost != null && e.kind !== 'hpCost' && (e.damage > 0 || e.hpLost > 0) &&
      <Amount label={t('combat.log.statHp')} value={-e.hpLost} tone="bv-loss" />}
    {overflow > 1e-8 && <Amount label={t('social.arenaLog.overflow')} value={overflow} tone="bv-overflow" />}
    {!!shield && <Amount label={t('combat.arena.shieldName')} value={shield} signed tone="bv-shield" />}
    {e.hpCost != null && <Amount label={t('social.arenaLog.cost')} value={e.hpCost} tone="bv-loss" />}
    {e.hpDelta != null && e.hpDelta < 0 && e.hpLost == null && e.hpCost == null && <span className="bv-net">
      <StatGlyph glyph="hp" size={13} /><Amount label={t('social.arenaLog.hpDelta')} value={e.hpDelta} tone="bv-loss" />
    </span>}
    {e.manaDrained != null && <Amount label={t('combat.log.statMp')} value={-e.manaDrained} tone="bv-shield" />}
    {(e.healing > 0 || e.kind === 'hpDrain') && <Amount label={t(e.kind === 'hpDrain' ? 'combat.log.statHp' : 'combat.stats.healing')}
      value={e.healing} signed tone="bv-gain" />}
  </>
}

const LogLine = memo(function LogLine({ event: e, a, b }: { event: BattleLine; a: string; b: string }) {
  const t = useT()
  const actor = (left: boolean) => <RichContentSegmentView segment={{ type: 'reference', kind: 'character',
    id: left ? 'player' : 'enemy:0', label: left ? a : b }} />
  return <div className="bv-log-line">
    <time>{clock(e.time)}</time>
    <span className={`log-message ${e.fromA ? 'bv-from-left' : 'bv-from-right'}`}>
      {actor(e.fromA)}{e.sourceShen ? `·${t('insight.unit.shen')}` : e.attackerUnitIndex ? `·召${e.attackerUnitIndex}` : null}
      {!!e.sourceShieldDelta && <Amount label={t('combat.arena.shieldName')} value={e.sourceShieldDelta} signed tone="bv-shield" />}
      <EventKind event={e} />
      {e.manaRestored != null && <Amount label={t('combat.log.statMp')} value={e.manaRestored} signed tone="bv-gain" />}
      {e.kind !== 'sync' && e.abilityId && <BattleSource id={e.abilityId} event={e} />}
      {(e.fromA !== e.toA || (e.attackerUnitIndex ?? 0) !== (e.targetUnitIndex ?? 0)) && <>→{actor(e.toA)}{e.targetShen ? `·${t('insight.unit.shen')}` : e.targetUnitIndex ? `·召${e.targetUnitIndex}` : null}</>}
      {e.burning && <><BuffReference buffId={e.burning.id} label={e.burning.name} />{t('combat.arena.buffStacks', { n: e.burning.stacks })}</>}
      <ResultDetails event={e} />
      {e.changes?.map(({ buff, delta, total }) => <span className="bv-change" key={buff.id}>
        <BuffReference buffId={buff.id} label={buff.name} />
        <strong className={delta < 0 ? 'bv-loss' : 'bv-gain'}>{delta
          ? `${delta > 0 ? '+' : ''}${delta} ${t('combat.trigger.buffStackUnit')}`
          : t('combat.stats.duelRecordRefresh')}</strong>
        {delta !== total && <span> · {t('combat.arena.buffStacks', { n: total })}</span>}
      </span>)}
    </span>
  </div>
})

const BattleLog = memo(function BattleLog({ game, count, seek, a, b, winner }: {
  game: ViewerGame; count: number; seek: number; a: string; b: string; winner: string
}) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const logAt = useMemo(() => battleLog(game.events), [game.events])
  const lines = useMemo(() => logAt(count), [logAt, count])
  useLayoutEffect(() => { follow.current = true }, [seek])
  useLayoutEffect(() => {
    const el = box.current!
    if (follow.current) el.scrollTop = el.scrollHeight
  }, [lines.length, winner, seek])
  return <div className="bv-log" role="log" aria-label={t('combat.simulator.resultTabLogs')} ref={box} onScroll={e => {
    const el = e.currentTarget
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
  }}>
    {!lines.length && !winner && <span>{t('social.arenaLog.waiting')}</span>}
    {lines.map((event, i) => <LogLine key={i} event={event} a={a} b={b} />)}
    {winner && <div><time>{clock(game.seconds)}</time><strong>{winner} {t('social.arenaLog.won')}</strong></div>}
  </div>
})

function Stage({ replay, game, count, seek, a, b, seconds }: {
  replay: ArenaReplay; game: ViewerGame; count: number; seek: number; a: BattleTeam; b: BattleTeam; seconds: number
}) {
  const shell = useRef<HTMLDivElement>(null), sky = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null)
  const left = useRef<HTMLDivElement>(null), right = useRef<HTMLDivElement>(null)
  const leftShen = useRef<HTMLDivElement>(null), rightShen = useRef<HTMLDivElement>(null)
  const fx = useRef<ReturnType<typeof mountViewerFx> | null>(null)
  const visible = useDocumentVisible()
  const enabled = useCombatVfxStore(state => state.vfxEnabled)
  const cursor = useRef({ count: game.events[count - 1]?.time === 0 ? 0 : count, seek, visible })

  useEffect(() => {
    if (!enabled || !visible) return
    const runtime = mountViewerFx(shell.current!, ground.current!, sky.current!, left.current!, right.current!, leftShen.current, rightShen.current)
    fx.current = runtime
    return () => { runtime.dispose(); fx.current = null }
  }, [enabled, visible])

  useEffect(() => {
    const prev = cursor.current
    cursor.current = { count, seek, visible }
    // 拖动、后台恢复及直播首帧只重建画面，不补演整段历史。
    if (seek !== prev.seek || !visible || !prev.visible || count < prev.count) {
      fx.current?.clear()
      return
    }
    if (count === prev.count) return
    const start = Math.max(prev.count, count - 48)
    const events = game.events.slice(start, count)
    fx.current?.play(events)
  }, [game, count, seek, visible])

  useEffect(() => {
    fx.current?.sync(a, b, seconds)
  }, [a, b, seconds, seek, enabled, visible])

  return <div className="bv-field" ref={shell}>
    <div className="vfx-ground-overlay" ref={ground} />
    {[replay.a, replay.b].map((fighter, i) => <div key={fighter.id} className="bv-position">
      <div className={`bv-portrait arena-actor arena-actor--${i ? 'enemy' : 'player'}`} ref={i ? right : left}>
        <div className="arena-avatar-stage"><div className="arena-avatar">
          <CharacterAvatar actorId={resolvePlayerActorId(fighter.avatar)} name={fighter.name} isFlipped={!!i} isDead={(i ? b : a).hp <= 0} />
        </div></div>
      </div>
      {(i ? b : a).yuanshen && <div className={`bv-portrait bv-shen arena-actor arena-actor--${i ? 'enemy' : 'player'}`} ref={i ? rightShen : leftShen}>
        <div className="arena-avatar-stage"><div className="arena-avatar">
          <CharacterAvatar actorId={resolvePlayerActorId(fighter.avatar)} name={fighter.name} isFlipped={!!i} isDead={(i ? b : a).yuanshen!.hp <= 0} />
        </div></div>
      </div>}
    </div>)}
    <div className="vfx-stage-overlay" ref={sky} />
  </div>
}

function Playback({ replay }: { replay: ArenaReplay }) {
  const { a, b, games } = replay
  // null 表示跟随直播边界；最后一次轮询宣告完赛时仍保留末帧。
  const [selected, setSelected] = useState<number | null>(replay.finished ? 0 : null)
  const [time, setTime] = useState(0)
  const [seek, setSeek] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [showLog, setShowLog] = useState(true)
  const visible = useDocumentVisible()
  const index = selected ?? games.length - 1
  const rawGame = games[index]
  const game = useMemo(() => ({ ...rawGame, events: resolveBattleEvents(rawGame.events, a, b) }), [rawGame, a, b])
  const timeline = useMemo(() => battleTimeline(a, b, game), [a, b, game])
  const frame = timeline(selected === null ? game.seconds : time)
  const pace = battlePace(frame.seconds)
  const end = frame.seconds >= game.seconds
  const following = selected === null && !replay.finished
  const liveEdge = !game.winner && end
  const running = playing && (!end || following)
  const score = (id: string) => games.slice(0, index).filter(g => g.winner === id).length + Number(frame.winner === id)

  useEffect(() => {
    if (!playing || !end || selected === null || index + 1 >= games.length) return
    const timer = window.setTimeout(() => { setSelected(index + 1); setTime(0) }, 1000)
    return () => window.clearTimeout(timer)
  }, [playing, end, selected, index, games.length])

  useEffect(() => {
    if (!visible || !running || selected === null) return
    let last = performance.now()
    const timer = window.setInterval(() => {
      const now = performance.now()
      const elapsed = (now - last) / 1000 * speed
      last = now
      setTime(t => Math.min(game.seconds, t + elapsed))
    }, 40)
    return () => window.clearInterval(timer)
  }, [visible, running, selected, game.seconds, speed, seek])

  function jump(t: number, next: number | null = index) {
    setSeek(n => n + 1)
    setSelected(next)
    setTime(Math.max(0, Math.min(game.seconds, t)))
  }

  return <>
    <div className="bv-row bv-rounds">
      {games.map((g, n) => <button type="button" key={g.startMs} aria-pressed={index === n}
        onClick={() => { jump(0, n); setPlaying(true) }}>第{n + 1}局</button>)}
      {!replay.finished && <button type="button" aria-pressed={following} onClick={() => { jump(0, null); setSpeed(1); setPlaying(true) }}>{following ? '直播中' : '回到直播'}</button>}
      <button type="button" aria-pressed={showLog} onClick={() => setShowLog(v => !v)}>战斗日志</button>
      <span>战速 ×{Number(pace.speed.toFixed(2))} · 增伤 +{pace.bonus}%</span>
    </div>
    <div className="bv-pair" key={`resources:${index}:${seek}`}>
      <Resources role="player" events={game.events} count={frame.count} fighter={a} side={frame.a} seconds={frame.seconds} wins={score(a.id)} won={frame.winner === a.id} />
      <Resources role="enemy" events={game.events} count={frame.count} fighter={b} side={frame.b} seconds={frame.seconds} wins={score(b.id)} won={frame.winner === b.id} />
      {frame.a.yuanshen && <Resources shen role="player" events={game.events} count={frame.count} fighter={a} side={frame.a.yuanshen} seconds={frame.seconds} wins={0} won={false} />}
      {frame.b.yuanshen && <Resources shen role="enemy" events={game.events} count={frame.count} fighter={b} side={frame.b.yuanshen} seconds={frame.seconds} wins={0} won={false} />}
    </div>
    <Stage key={index} replay={replay} game={game} count={frame.count} seek={seek} a={frame.a} b={frame.b} seconds={frame.seconds} />
    <div className="bv-pair"><Stats side={frame.a} /><Stats side={frame.b} /></div>
    {showLog && <BattleLog key={`log:${index}`} game={game} count={frame.count} seek={seek} a={a.name} b={b.name}
      winner={frame.winner === a.id ? a.name : frame.winner === b.id ? b.name : ''} />}
    <div className="bv-track">
      <time>{clock(frame.seconds)}</time>
      <input type="range" aria-label="观战进度" min={0} max={game.seconds} step="any" value={frame.seconds}
        onChange={e => jump(e.currentTarget.valueAsNumber)} />
      <time>{clock(game.seconds)}</time>
    </div>
    <div className="bv-row bv-controls">
      <button type="button" onClick={() => jump(frame.seconds - 10)} disabled={!frame.seconds}>−10秒</button>
      <button type="button" onClick={() => {
        if (following) jump(frame.seconds)
        else if (liveEdge) jump(0, null)
        else if (end) jump(0)
        setPlaying(!running)
      }}>{running ? '暂停' : liveEdge ? '直播' : end ? '重播' : '播放'}</button>
      <button type="button" onClick={() => jump(frame.seconds + 10)} disabled={end}>+10秒</button>
      <DropdownSelect label="播放速度" value={following ? '1' : String(speed)} options={speeds} disabled={following} onSelect={id => setSpeed(Number(id))} />
    </div>
  </>
}

export function BattleViewer({ replay, onClose, onPrev, onNext }: ViewerProps) {
  const t = useT()
  const title = useId()
  const [full, setFull] = useState(false)
  const key = `${replay.a.id}:${replay.b.id}:${replay.round}:${replay.games[0]?.startMs}`
  return <Modal open size="large" className={`battle-viewer${full ? ' bv-full' : ''}`} labelledBy={title} onClose={onClose}>
    <header className="bv-row bv-cast-head">
      <span className={replay.finished ? 'bv-replay-tag' : 'bv-live-tag'}>{t(replay.finished ? 'social.arena.replay' : 'social.arena.live')}</span>
      <strong id={title}>{replay.round} · {replay.bestOf}局{Math.ceil(replay.bestOf / 2)}胜</strong>
      {onPrev && <button type="button" onClick={onPrev}>上一场</button>}
      {onNext && <button type="button" onClick={onNext}>下一场</button>}
      <button type="button" onClick={() => setFull(v => !v)}>{full ? '退出全屏' : '全屏'}</button>
    </header>
    {replay.games.length ? <Playback key={key} replay={replay} /> : <p>等待开战</p>}
  </Modal>
}
