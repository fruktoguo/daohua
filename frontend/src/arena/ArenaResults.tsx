import { useEffect, useMemo, useState } from 'react'
import { CharacterAvatar } from '../components/CharacterAvatar'
import { DropdownSelect } from '../components/DropdownSelect'
import { ItemIcon } from '../components/ItemIcon'
import { Modal } from '../components/Modal'
import { UnitNumber } from '../components/UnitNumber'
import { ValuationDisplay } from '../components/ValuationDisplay'
import { resolvePlayerActorId } from '../game/avatarStore'
import { useSocialStore } from '../game/socialStore'
import { useT, type TFunction } from '../i18n'
import { schedule, standings, startTime, watchable, liveStream, spotlight } from './arenaModel'
import { useArenaQuery } from './arenaShared'
import { BattleViewer } from './BattleViewer'
import { ArenaProfileButton } from './ArenaProfile'
import { ArenaDraw } from './ArenaDraw'
import type { ArenaCup, ArenaHome, ArenaMatch, ArenaReplay, Fighter } from './types'

export type ResultTab = 'schedule' | 'mine' | 'bracket' | 'places' | 'history' | 'honors'
type Fixture = ReturnType<typeof schedule>[number]

function label(cup: ArenaCup, t: TFunction) {
  return `${cup.date} · ${cup.realm ? `${t('social.arena.realm')} · ${cup.group}` : t('social.arena.world')}`
}

function MatchClock({ now, match }: { now: number; match: ArenaMatch }) {
  const t = useT()
  const [clock, setClock] = useState(now)
  useEffect(() => {
    const start = performance.now()
    setClock(now)
    if (match.winner) return
    const id = window.setInterval(() => setClock(now + performance.now() - start), 1000)
    return () => window.clearInterval(id)
  }, [now, match.winner])
  if (match.winner) return <time>{startTime(match.startMs)} · {t('social.arena.finished')}</time>
  const seconds = Math.max(0, Math.floor((match.live ? clock - match.startMs : match.startMs - clock) / 1000))
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(v => String(v).padStart(2, '0')).join(':')
  return <time>{t(match.live ? 'social.arena.elapsed' : 'social.arena.countdown', { time })}</time>
}

export function Spotlight({ home, playerId, openSchedule }: { home: ArenaHome; playerId: string; openSchedule: (key: string) => void }) {
  const t = useT()
  const [watch, setWatch] = useState<Fixture>()
  const fixture = useMemo(() => spotlight(home.cups, playerId), [home.cups, playerId])
  if (!fixture) return null
  const { cup, match } = fixture
  function portrait(id: string, flipped: boolean) {
    const p = cup.players.find(f => f.id === id)!
    return <div className={flipped ? 'ar-red' : 'ar-blue'}>
      <CharacterAvatar actorId={resolvePlayerActorId(p.avatar)} name={p.name} isFlipped={flipped} />
      <div><strong>{p.name}</strong><small>{p.realm}</small><ValuationDisplay valuation={p.score} /></div>
    </div>
  }
  return <section className="ar-focus">
    <header className="arena-line"><strong>{t('social.arena.spotlight')}</strong><span>{label(cup, t)} · {match.round}</span>
      {(match.a === playerId || match.b === playerId) && watchable(match) && <ArenaProfileButton cup={cup.key} match={match.key} />}
      <button type="button" onClick={() => openSchedule(cup.key)}>{t('social.arena.schedule')}</button></header>
    {portrait(match.a, false)}
    <div className="ar-versus">
      <b>VS</b><strong>{match.winsA} : {match.winsB}</strong>
      <MatchClock now={home.nowMs} match={match} />
      {watchable(match) && <button type="button" className={match.live ? 'ar-live' : ''} onClick={() => setWatch(fixture)}>
        {t(match.live ? 'social.arena.live' : 'social.arena.replay')}</button>}
    </div>
    {portrait(match.b, true)}
    {watch && <MatchViewer fixture={watch} onClose={() => setWatch(undefined)} />}
  </section>
}

function Competitor({ fighter, me }: { fighter: Fighter; me: boolean }) {
  const t = useT()
  return <button type="button" className="arena-person" onClick={() => useSocialStore.getState().requestPlayerCard(fighter.id)}>
    <CharacterAvatar actorId={resolvePlayerActorId(fighter.avatar)} role="player" name={fighter.name} style={{ width: 28, height: 28 }} />
    <span>{fighter.name}</span>{me && <strong>{t('social.arena.me')}</strong>}
  </button>
}

export function ArenaResults({ tab, home, playerId, cupKey, selectCup, navigate }: {
  tab: ResultTab; home: ArenaHome; playerId: string; cupKey: string
  selectCup: (key: string) => void; navigate: (tab: ResultTab) => void
}) {
  const t = useT()
  const cups = useMemo(() => [...home.cups].sort((a, b) => b.date.localeCompare(a.date)), [home.cups])
  const selected = cups.find(c => c.key === cupKey) ?? cups.find(c => !c.finished && c.players.some(p => p.id === playerId)) ?? cups[0]
  const players = useMemo(() => {
    const names = new Map<string, Fighter>()
    for (const c of cups) for (const p of c.players) if (!names.has(p.id)) names.set(p.id, p)
    return names
  }, [cups])
  const [round, setRound] = useState('')
  const [status, setStatus] = useState('')
  const [watch, setWatch] = useState<Fixture>()
  const fixtures = useMemo(() => tab === 'mine' ? schedule(cups, playerId).reverse()
    : selected && (tab === 'schedule' || tab === 'bracket') ? schedule([selected]) : [], [tab, selected, cups, playerId])
  const rounds = [...new Set(fixtures.map(f => f.match.round))]
  const visible = fixtures.filter(({ match }) => (!round || round === match.round)
    && (!status || status === (match.live ? 'live' : match.winner ? 'finished' : 'upcoming')))
    .sort((a, b) => Number(b.match.live) - Number(a.match.live))
  const playable = visible.filter(f => watchable(f.match))
  const current = watch ? playable.findIndex(f => f.cup.key === watch.cup.key && f.match.key === watch.match.key) : -1
  const showCup = (cup: ArenaCup, page: ResultTab) => { selectCup(cup.key); navigate(page) }
  const titles = Object.entries(home.titles).filter(([, list]) => list.length)
  const records = cups.filter(c => c.finished && (tab !== 'honors' || Object.values(c.places).includes(1)))
  const places = selected && tab === 'places' ? standings(selected) : []
  if (tab === 'history' || tab === 'honors') return <>
    {tab === 'honors' && <section className="ar-hall">
      <h3>{t('social.arena.currentTitles')}</h3>
      {!titles.length && <small>{t('social.arena.none')}</small>}
      {titles.map(([id, list]) => {
        const player = players.get(id)
        return <div className="arena-line ar-laureate" key={id}>
          {player && <Competitor fighter={player} me={player.id === playerId} />}
          {list.map(title => <span className="jindan-title-badge" key={title}>{title}</span>)}
        </div>
      })}
    </section>}
    <h3>{tab === 'honors' ? t('social.arena.past') : t('social.arena.history')}</h3>
    {!records.length && <small>{t('social.arena.none')}</small>}
    {records.map(c => {
      const champion = c.players.find(p => c.places[p.id] === 1)
      return <div key={c.key} className="arena-line arena-record ar-archive">
        <strong>{label(c, t)}</strong>
        {champion && <>{t('social.arena.champion')}<Competitor fighter={champion} me={champion.id === playerId} /></>}
        {c.places[playerId] > 0 && <span>{t('social.arena.me')} · {t('social.arena.rank', { rank: c.places[playerId] })}</span>}
        <button type="button" onClick={() => showCup(c, 'places')}>{t('social.arena.places')}</button>
        <button type="button" onClick={() => showCup(c, 'bracket')}>{t('social.arena.bracket')}</button>
        <button type="button" onClick={() => showCup(c, 'schedule')}>{t('social.arena.replay')}</button>
      </div>
    })}
  </>
  if (!selected) return <small>{t('social.arena.empty')}</small>
  const rosters = new Map((tab === 'mine' ? cups : [selected]).map(c => [c.key, new Map(c.players.map((p, i) => [p.id, { fighter: p, seed: i + 1 }]))]))
  function row(f: Fixture) {
    const { match, cup } = f
    const lookup = rosters.get(cup.key)!
    const seat = (id: string, side: string) => {
      const seat = lookup.get(id)
      return <div className={`${side}${match.winner === id && id ? ' ar-won' : ''}`}>
        {seat ? <><small>#{seat.seed}</small><Competitor fighter={seat.fighter} me={id === playerId} /></> : t('social.arena.pending')}
      </div>
    }
    const mine = match.a === playerId || match.b === playerId
    return <article key={`${cup.key}:${match.key}`} className={`arena-match${mine ? ' is-mine' : ''}${match.live ? ' is-live' : ''}`}>
      <header className="arena-line"><time>{startTime(match.startMs)}</time>{tab === 'mine' && label(cup, t)} <b>{match.round}</b> <small>{t(`social.arena.best${match.bestOf}`)}</small></header>
      <div className="arena-pair">
        {seat(match.a, 'ar-blue')}
        <b>{match.live || match.winner ? `${match.winsA} : ${match.winsB}` : 'VS'}</b>
        {seat(match.b, 'ar-red')}
      </div>
      <footer className="arena-line">
      {mine && watchable(match) && <ArenaProfileButton cup={cup.key} match={match.key} />}
      {tab === 'mine' && <button type="button" onClick={() => showCup(cup, 'bracket')}>{t('social.arena.bracket')}</button>}
      <button type="button" className={match.live ? 'ar-live' : ''} disabled={!watchable(match)} onClick={() => setWatch(f)}>
        {match.live ? t('social.arena.live') : match.winner ? t('social.arena.replay') : t('social.arena.upcoming')}
      </button>
      </footer>
    </article>
  }
  return <>
    {tab !== 'mine' && <div className="arena-line ar-filters">
      <DropdownSelect label={t('social.arena.cup')} value={selected.key} options={cups.map(c => ({ id: c.key, label: label(c, t) }))}
        onSelect={key => { setRound(''); setStatus(''); selectCup(key) }} />
      {tab === 'schedule' && <DropdownSelect label={t('social.arena.schedule')} value={status} onSelect={setStatus}
        options={[{ id: '', label: t('social.arena.allStatus') }, ...['live', 'upcoming', 'finished'].map(id => ({ id, label: t(`social.arena.${id}`) }))]} />}
      {tab === 'schedule' && <DropdownSelect label={t('social.arena.all')} value={round} onSelect={setRound}
        options={[{ id: '', label: t('social.arena.all') }, ...rounds.map(r => ({ id: r, label: r }))]} />}
      <small>{t('social.arena.totalPlayers', { count: selected.players.length })} · {t(selected.finished ? 'social.arena.finished' : 'social.arena.inProgress')}</small>
      {tab !== 'places' && <button type="button" onClick={() => showCup(selected, 'places')}>{t('social.arena.places')}</button>}
      {tab !== 'bracket' && <button type="button" onClick={() => showCup(selected, 'bracket')}>{t('social.arena.bracket')}</button>}
      {tab !== 'schedule' && <button type="button" onClick={() => showCup(selected, 'schedule')}>{t('social.arena.schedule')}</button>}
    </div>}
    {tab === 'places' ? <>
      {!places.length && <small>{selected.finished ? t('social.arena.none') : t('social.arena.noPlaces')}</small>}
      {places.map(player => <div className={`arena-line arena-record ar-placement${player.id === playerId ? ' is-mine' : ''}`} data-place={selected.places[player.id]} key={player.id}>
        <strong>{t('social.arena.rank', { rank: selected.places[player.id] })}</strong>
        <Competitor fighter={player} me={player.id === playerId} />
        {player.realm}<ValuationDisplay valuation={player.score} />
      </div>)}
    </> : tab === 'bracket' ? <ArenaDraw key={selected.key} cup={selected} playerId={playerId} onWatch={match => setWatch({ cup: selected, match })} />
      : !visible.length ? <small>{t('social.arena.empty')}</small> : <div className="ar-fixtures">{visible.map(row)}</div>}
    {watch && <MatchViewer key={`${watch.cup.key}:${watch.match.key}`} fixture={watch}
      onPrev={current > 0 ? () => setWatch(playable[current - 1]) : undefined}
      onNext={current >= 0 && current + 1 < playable.length ? () => setWatch(playable[current + 1]) : undefined}
      onClose={() => setWatch(undefined)} />}
  </>
}

const watchDelay = (replay: ArenaReplay) => replay.finished ? 0 : 1000
function MatchViewer({ fixture, onClose, onPrev, onNext }: {
  fixture: Fixture; onClose: () => void; onPrev?: () => void; onNext?: () => void
}) {
  const t = useT()
  const query = new URLSearchParams({ cup: fixture.cup.key, match: fixture.match.key })
  const { data, error, refresh } = useArenaQuery<ArenaReplay>(`/watch?${query}`, watchDelay, false, liveStream)
  return <>
    {data && <BattleViewer replay={data} onClose={onClose} onPrev={onPrev} onNext={onNext} />}
    {(!data || error) && <Modal open size="small" labelledBy="arena-watch-status" onClose={onClose}>
      <p id="arena-watch-status" role="status">{error || t('social.arena.loading')}</p>
      {error && <button type="button" onClick={refresh}>{t('social.arena.retry')}</button>}
    </Modal>}
  </>
}

const prizes = [
  [[1,10000,10,20],[2,7000,7,14],[3,5000,5,10],[4,3500,4,8],[5,2500,3,6],[7,1800,2,4],[16,1000,1,2],[32,500,0,1],[64,200,0,0]],
  [[1,1500,2,3],[2,900,1,2],[3,500,0,1],[8,200,0,0]],
]
const items = ['item.gongde-bound', 'item.awakening-stone', 'item.zhuji-pill']
export function ArenaRules({ onClose }: { onClose: () => void }) {
  const t = useT()
  return <Modal open size="medium" labelledBy="arena-rules-title" onClose={onClose}>
    <h2 id="arena-rules-title">{t('social.arena.rules')}</h2>
    <p>{t('social.arena.cutoffRule')}{t('social.arena.mirror')}</p>
    <p>{t('social.arena.battleRule')}{t('social.arena.awardRule')}</p>
    <div className="arena-entries">{prizes.map((tiers, index) => <section className="party-card" key={index}>
      <h3>{index ? t('social.arena.realm') : t('social.arena.world')}</h3>
      <span>{index ? t('social.arena.realmRule') : t('social.arena.worldRule')}</span>
      {tiers.map(([rank, ...amounts]) => <div className="arena-prize" key={rank}>
        {rank >= 8 ? t('social.arena.top', { count: rank }) : t('social.arena.rank', { rank })}
        {items.map((itemId, i) => <span key={itemId}><ItemIcon itemId={itemId} size={15} name={t(`game.item.${itemId}.label`)} />
          <UnitNumber value={amounts[i]} tooltipLabel={t(`game.item.${itemId}.label`)} /></span>)}
      </div>)}
    </section>)}</div>
  </Modal>
}
