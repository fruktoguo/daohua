import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react'
import { CharacterAvatar } from '../components/CharacterAvatar'
import { DropdownSelect } from '../components/DropdownSelect'
import { Modal } from '../components/Modal'
import { UnitNumber } from '../components/UnitNumber'
import { ItemIcon } from '../components/ItemIcon'
import { resolveAssetName } from '../game/entityNames'
import { useT } from '../i18n'
import { resolvePlayerActorId } from '../game/avatarStore'
import { useCombatVfxStore, useDocumentVisible } from '../game/combatVfxStore'
import { mountViewerFx } from './battleViewerFx'
import { battlePace, battleTimeline, type BattleSide } from './battleViewerTimeline'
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

function Resources({ fighter, side, seconds, wins, won }: {
  fighter: Fighter; side: BattleSide; seconds: number; wins: number; won: boolean
}) {
  const t = useT()
  const active = seconds < side.castEnd
  return <div className="bv-side">
    <div className="bv-name"><strong>{fighter.name}</strong><span>{won ? '本局胜' : fighter.realm} · {wins}胜</span></div>
    {(['hp', 'mp', 'shield'] as const).map(kind => {
      const max = kind === 'mp' ? fighter.mp : fighter.hp
      return <div className={`bv-bar bv-${kind}`} key={kind}>
        <i style={{ width: `${max > 0 ? Math.min(100, side[kind] / max * 100) : 0}%` }} />
        <span>{kind === 'hp' ? '血' : kind === 'mp' ? '蓝' : '盾'} <UnitNumber value={side[kind]} disableTooltip />
          {kind !== 'shield' && <> / <UnitNumber value={max} disableTooltip /></>}</span>
      </div>
    })}
    <div className="bv-bar bv-cast">
      {active && <i style={{ width: `${100 * (seconds - side.castStart) / (side.castEnd - side.castStart)}%` }} />}
      <span>{active ? side.castingId ? <><ItemIcon itemId={side.castingId} size={14} />{resolveAssetName(t, side.castingId)}</> : '普攻' : '—'}</span>
    </div>
    <div className="bv-buffs">
      {seconds < side.itemUntil && <ItemIcon itemId={side.itemId} size={22} name={resolveAssetName(t, side.itemId)} />}
      {side.buffs.filter(b => b.until > seconds).map(buff => <span className="arena-buff-square arena-buff-square--gold"
        key={buff.id} title={`${buff.name} · ${Math.ceil(buff.until - seconds)}秒`}>
        <span className="arena-buff-glyph">{buff.name.slice(0, 1)}</span>
        {buff.stacks > 1 && <span className="arena-buff-stack">{buff.stacks}</span>}
      </span>)}
    </div>
  </div>
}

function Stats({ side }: { side: BattleSide }) {
  return <div className="bv-stats">
    <span>伤害 <UnitNumber value={side.damage} /></span><span>治疗 <UnitNumber value={side.healing} /></span>
    <span>暴击 {side.critical}</span><span>闪避 {side.dodged}</span>
  </div>
}

function Stage({ replay, game, count, seek, deadA, deadB }: {
  replay: ArenaReplay; game: ArenaGame; count: number; seek: number; deadA: boolean; deadB: boolean
}) {
  const shell = useRef<HTMLDivElement>(null), sky = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null)
  const left = useRef<HTMLDivElement>(null), right = useRef<HTMLDivElement>(null)
  const fx = useRef<ReturnType<typeof mountViewerFx> | null>(null)
  const visible = useDocumentVisible()
  const enabled = useCombatVfxStore(state => state.vfxEnabled)
  const [floats, setFloats] = useState<{ event: ArenaEvent; id: number }[]>([])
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
      setFloats([])
      return
    }
    if (count === prev.count) return
    const start = Math.max(prev.count, count - 48)
    const events = game.events.slice(start, count)
    fx.current?.play(events)
    const added = events.map((event, i) => ({ event, id: start + i }))
      .filter(({ event }) => event.healing > 0 || event.damage > 0 || (!event.sync && !event.hit))
    if (added.length) setFloats(old => [...old, ...added].slice(-24))
  }, [game, count, seek, visible])

  return <div className="bv-field" ref={shell}>
    <div className="vfx-ground-overlay" ref={ground} />
    {[replay.a, replay.b].map((fighter, i) => <div key={fighter.id} className="bv-position">
      <div className="bv-portrait" ref={i ? right : left}>
        <CharacterAvatar actorId={resolvePlayerActorId(fighter.avatar)} name={fighter.name} isFlipped={!!i} isDead={i ? deadB : deadA} />
      </div>
      <div className="arena-resource-floats">
        {floats.filter(({ event }) => event.toA === (i === 0)).map(({ event, id }) => {
          const heal = event.healing > 0
          const lane = ((id % 3) - 1) * 26
          return <em key={id} className={heal ? 'is-positive' : !event.hit ? 'is-dodge' : event.critical ? 'is-crit' : 'is-negative'}
            style={{ '--float-drift': `${lane}px`, '--float-drift-start': `${lane / 2}px`, '--float-spread-y': `${id % 4 * 8}px` } as CSSProperties}>
            <span className="arena-float-text">{heal ? `+${Math.ceil(event.healing)}` : !event.hit ? '闪避' : `${event.critical ? '暴击 ' : ''}−${Math.max(1, Math.round(event.damage))}`}</span>
          </em>
        })}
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
      <span>战速 ×{Number(pace.speed.toFixed(2))} · 增伤 +{pace.bonus}%</span>
    </div>
    <div className="bv-pair">
      <Resources fighter={a} side={frame.a} seconds={frame.seconds} wins={score(a.id)} won={frame.winner === a.id} />
      <Resources fighter={b} side={frame.b} seconds={frame.seconds} wins={score(b.id)} won={frame.winner === b.id} />
    </div>
    <Stage key={index} replay={replay} game={game} count={frame.count} seek={seek} deadA={frame.a.hp <= 0} deadB={frame.b.hp <= 0} />
    <div className="bv-pair"><Stats side={frame.a} /><Stats side={frame.b} /></div>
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
  const title = useId()
  const [full, setFull] = useState(false)
  const key = `${replay.a.id}:${replay.b.id}:${replay.round}:${replay.games[0]?.startMs}`
  return <Modal open size="large" className={`battle-viewer${full ? ' bv-full' : ''}`} labelledBy={title} onClose={onClose}>
    <header className="bv-row">
      <strong id={title}>{replay.round} · {replay.bestOf}局{Math.ceil(replay.bestOf / 2)}胜</strong>
      {onPrev && <button type="button" onClick={onPrev}>上一场</button>}
      {onNext && <button type="button" onClick={onNext}>下一场</button>}
      <button type="button" onClick={() => setFull(v => !v)}>{full ? '退出全屏' : '全屏'}</button>
    </header>
    {replay.games.length ? <Playback key={key} replay={replay} /> : <p>等待开战</p>}
  </Modal>
}
