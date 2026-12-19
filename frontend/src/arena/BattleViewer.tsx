import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArenaActionTrack, ArenaBuffSquare, ArenaResource, ArenaShieldSquare } from '../components/CombatArena'
import { AbilityReference, BuffCardDescription, BuffReference, RichContentSegmentView, TraitReference, useResolvedBuffCard } from '../components/EntityReference'
import { FloatingInfoCard, FloatingTooltip } from '../components/FloatingPopover'
import { StatGlyph } from '../components/StatGlyph'
import { formatNumber } from '../game/format'
import { CharacterAvatar } from '../components/CharacterAvatar'
import { DropdownSelect } from '../components/DropdownSelect'
import { Modal } from '../components/Modal'
import { UnitNumber } from '../components/UnitNumber'
import { ItemIcon } from '../components/ItemIcon'
import { resolveAssetName, resolveLocalizedEntityName, stripPerCasterBuffSuffix } from '../game/entityNames'
import { combatSourceKind } from '../game/duelRecordFormatter'
import { useT } from '../i18n'
import { resolvePlayerActorId } from '../game/avatarStore'
import { useCombatVfxStore, useDocumentVisible } from '../game/combatVfxStore'
import { mountViewerFx } from './battleViewerFx'
import { battleLog, battlePace, battleTimeline, isBasicAttack, toCombatEvent, type BattleLine, type BattleSide } from './battleViewerTimeline'
import type { ArenaEvent, ArenaGame, ArenaReplay, Fighter } from './types'
import './battleViewer.css'

interface ViewerProps {
  replay: ArenaReplay
  onClose: () => void
  onPrev?: () => void
  onNext?: () => void
}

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

function Resources({ fighter, side, seconds, wins, won, role, events, count }: {
  fighter: Fighter; side: BattleSide; seconds: number; wins: number; won: boolean
  role: 'player' | 'enemy'; events: ArenaEvent[]; count: number
}) {
  const t = useT()
  const visible = useDocumentVisible()
  const enabled = useCombatVfxStore(state => state.vfxEnabled)
  const actorKey = role === 'player' ? 'player' : 'enemy:0'
  // 切局或拖动时从当前帧重新挂载，只让详情组件消费此后新到的受击事件。
  const [start] = useState(count)
  const recentEvents = useMemo(() => events.slice(Math.max(start, count - 48), count)
    .filter(e => !e.sync && e.toA === (role === 'player') && (!e.hit || e.damage > 0))
    .map((e, i) => toCombatEvent(e, i).event), [events, count, start, role])
  const active = seconds < side.castEnd
  const progress = active ? (seconds - side.castStart) / (side.castEnd - side.castStart) : 0
  return <div className="bv-side">
    <div className="bv-name"><strong>{fighter.name}</strong><span>{won ? '本局胜' : fighter.realm} · {wins}胜</span></div>
    <div className="arena-vitals">
      <ArenaResource actorKey={actorKey} tone="hp" value={side.hp} max={fighter.hp} recentEvents={recentEvents} isVisible={visible} vfxEnabled={enabled} />
      <ArenaResource actorKey={actorKey} tone="mp" value={side.mp} max={fighter.mp} frozen={side.hp <= 0} isVisible={visible} vfxEnabled={enabled} />
      <ArenaActionTrack role={role} kind={!active ? 'wait' : side.castingId ? 'cast' : 'attack'}
        fill={<b style={{ transform: `scaleX(${progress})` }} />}
        badge={active && <span className="arena-action-badge">
          {side.castingId ? <><ItemIcon itemId={side.castingId} size={14} />{resolveAssetName(t, side.castingId)}</> : '普攻'}
          {(side.castEnd - seconds).toFixed(1)}s
        </span>} />
    </div>
    <div className="bv-buffs">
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

function Stats({ side }: { side: BattleSide }) {
  return <div className="bv-stats">
    {metrics.map(([key, label, glyph]) => <FloatingTooltip key={key} title={`${label} · ${formatNumber(side[key])}`}>
      <span className={`bv-stat bv-stat--${key}`} aria-label={`${label} ${side[key]}`}>
        <StatGlyph glyph={glyph} size={15} /><UnitNumber value={side[key]} disableTooltip />
      </span>
    </FloatingTooltip>)}
  </div>
}

function BattleSource({ id }: { id: string }) {
  const t = useT()
  const baseId = stripPerCasterBuffSuffix(id)
  switch (combatSourceKind(baseId)) {
    case 'trait': return <TraitReference traitId={id} />
    case 'buff': return <BuffReference buffId={baseId} />
    case 'ability': return <AbilityReference abilityId={id} />
    case 'item': return <RichContentSegmentView segment={{ type: 'reference', kind: 'item', id, label: resolveAssetName(t, id) }} />
  }
}

const LogLine = memo(function LogLine({ event: e, a, b }: { event: BattleLine; a: string; b: string }) {
  const t = useT()
  const actor = (left: boolean) => <RichContentSegmentView segment={{ type: 'reference', kind: 'character',
    id: left ? 'player' : 'enemy:0', label: left ? a : b }} />
  return <div className="bv-log-line">
    <time>{clock(e.time)}</time>
    <span className={`log-message ${e.fromA ? 'bv-from-left' : 'bv-from-right'}`}>
      {actor(e.fromA)}
      {!e.sync && (e.abilityId ? <BattleSource id={e.abilityId} />
        : isBasicAttack(e) && <span className="log-reference"><StatGlyph glyph="phys-atk" size={12} />普攻</span>)}
      {e.reflected && <FloatingTooltip title={t('insight.combat.damageReflectTooltip')}>
        <span className="log-reference"><StatGlyph glyph="damage-reflect" size={12} />{t('combat.stats.sourceReflect')}</span>
      </FloatingTooltip>}
      {e.fromA !== e.toA && <>→{actor(e.toA)}</>}
      {e.burning && <><BuffReference buffId={e.burning.id} label={e.burning.name} />{t('combat.arena.buffStacks', { n: e.burning.stacks })}</>}
      {!e.sync && !e.hit ? <RichContentSegmentView segment={{ type: 'reference', kind: 'mechanic', id: 'dodge', label: '闪避' }} />
        : e.damage > 0 && <>
          {e.critical && <RichContentSegmentView segment={{ type: 'reference', kind: 'mechanic', id: 'crit', label: '暴击' }} />}
          <RichContentSegmentView segment={{ type: 'text', value: `-${formatNumber(e.damage)}` }} />
        </>}
      {e.healing > 0 && <RichContentSegmentView segment={{ type: 'text', value: `治疗 +${formatNumber(e.healing)}` }} />}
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
  game: ArenaGame; count: number; seek: number; a: string; b: string; winner: string
}) {
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const logAt = useMemo(() => battleLog(game.events), [game.events])
  const lines = useMemo(() => logAt(count), [logAt, count])
  useLayoutEffect(() => { follow.current = true }, [seek])
  useLayoutEffect(() => {
    const el = box.current!
    if (follow.current) el.scrollTop = el.scrollHeight
  }, [lines.length, winner, seek])
  return <div className="bv-log" role="log" aria-label="战斗日志" ref={box} onScroll={e => {
    const el = e.currentTarget
    follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 12
  }}>
    {!lines.length && !winner && <span>等待出招</span>}
    {lines.map((event, i) => <LogLine key={i} event={event} a={a} b={b} />)}
    {winner && <div><time>{clock(game.seconds)}</time><strong>{winner} 本局胜</strong></div>}
  </div>
})

function Stage({ replay, game, count, seek, a, b, seconds }: {
  replay: ArenaReplay; game: ArenaGame; count: number; seek: number; a: BattleSide; b: BattleSide; seconds: number
}) {
  const shell = useRef<HTMLDivElement>(null), sky = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null)
  const left = useRef<HTMLDivElement>(null), right = useRef<HTMLDivElement>(null)
  const fx = useRef<ReturnType<typeof mountViewerFx> | null>(null)
  const visible = useDocumentVisible()
  const enabled = useCombatVfxStore(state => state.vfxEnabled)
  const cursor = useRef({ count: game.events[count - 1]?.time === 0 ? 0 : count, seek, visible })

  useEffect(() => {
    if (!enabled || !visible) return
    const runtime = mountViewerFx(shell.current!, ground.current!, sky.current!, left.current!, right.current!)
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
  const game = games[index]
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
