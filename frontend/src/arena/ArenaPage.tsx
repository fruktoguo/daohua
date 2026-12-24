import { useEffect, useRef, useState } from 'react'
import { ValuationDisplay } from '../components/ValuationDisplay'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { requestJson } from '../network/apiClient'
import { entryMode, startTime } from './arenaModel'
import { ArenaProfileButton } from './ArenaProfile'
import { Icon } from '../components/Icon'
import { hasOpenEscPopover, hasOpenModalLayer, isImeComposingKeyEvent } from '../components/Modal'
import { CharacterAvatar } from '../components/CharacterAvatar'
import { resolvePlayerActorId } from '../game/avatarStore'
import { arenaError, ArenaPreset, useArenaQuery } from './arenaShared'
import { ArenaResults, ArenaRules, Spotlight, type ResultTab } from './ArenaResults'
import type { ArenaEntry, ArenaHome, Fighter } from './types'

const tabs = ['home', 'schedule', 'mine', 'bracket', 'places', 'history', 'honors'] as const
function homeInterval(home: ArenaHome) {
  if (home.entries.some(e => e.locked)) return 5000
  const next = home.entries.flatMap(e => [e.cutoffMs, e.cutoffMs - (e.realm ? 18 : 162) * 3600000])
    .filter(ms => ms > home.nowMs).map(ms => ms - home.nowMs + 100)
  return Math.min(home.cups.some(cup => !cup.finished) ? 5000 : 60000, ...next)
}

export function ArenaPage() {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const [tab, setTab] = useState<'home' | ResultTab>('home')
  const [cupKey, setCupKey] = useState('')
  const [rules, setRules] = useState(false)
  const [full, setFull] = useState(false)
  const ownsFullscreen = useRef(false)
  useEffect(() => {
    if (!full) return
    function onChange() {
      if (ownsFullscreen.current && document.fullscreenElement !== document.documentElement) setFull(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeComposingKeyEvent(event)
        && !hasOpenModalLayer() && !hasOpenEscPopover()) setFull(false)
    }
    document.addEventListener('fullscreenchange', onChange)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('fullscreenchange', onChange)
      window.removeEventListener('keydown', onKey)
      if (ownsFullscreen.current && document.fullscreenElement === document.documentElement) {
        void document.exitFullscreen().catch(() => setError(t('social.doudizhu.fullscreenUnavailable')))
      }
      ownsFullscreen.current = false
    }
  }, [full, t])
  function toggleFull() {
    setFull(!full)
    // 弹窗和下拉框挂在 body，原生全屏需包含这些浮层；不支持时仍可铺满游戏视口。
    if (full || !document.fullscreenEnabled || document.fullscreenElement) return
    ownsFullscreen.current = true
    void document.documentElement.requestFullscreen().catch(() => { ownsFullscreen.current = false })
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const home = useArenaQuery<ArenaHome>('', homeInterval, busy)
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function submit(entry: ArenaEntry, presetId: string, auto: boolean, enrolled: boolean) {
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const result = await requestJson<ArenaHome>('/api/v1/arena/entry', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ realm: entry.realm, date: entry.date, presetId, auto, enrolled }),
      })
      home.setData(result)
    } catch (err) {
      if (!controller.signal.aborted) setError(arenaError(err, t))
    } finally {
      setBusy(false)
    }
  }
  const data = home.data
  const live = data?.cups.find(c => c.matches.some(m => m.live))
  return <div className={`social-page-body arena-page${full ? ' ar-full' : ''}`}>
    <header className="ar-mast arena-line">
      <h2><Icon name="combat" size={21} />{t('social.arena.arenaTitle')}</h2>
      {live && <button type="button" className="ar-live" onClick={() => { setCupKey(live.key); setTab('schedule') }}>
        {t('social.arena.toLive', { count: live.matches.filter(m => m.live).length })}</button>}
      {data && <time>{startTime(data.nowMs)}</time>}
      <button type="button" disabled={busy} onClick={() => { setError(''); home.refresh() }}>{t('social.arena.refresh')}</button>
      <button type="button" onClick={() => setRules(true)}>{t('social.arena.rules')}</button>
      <button type="button" className="ar-full-toggle" aria-pressed={full} onClick={toggleFull}
        aria-label={t(full ? 'social.doudizhu.exitFullscreen' : 'social.doudizhu.fullscreen')}
        title={t(full ? 'social.doudizhu.exitFullscreen' : 'social.doudizhu.fullscreen')}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d={full ? 'M8 3v5H3M16 3v5h5M8 21v-5H3m13 5v-5h5' : 'M3 8V3h5M21 8V3h-5M3 16v5h5m13-5v5h-5'} />
        </svg>
        <span>{t(full ? 'social.doudizhu.exitFullscreen' : 'social.doudizhu.fullscreen')}</span>
      </button>
    </header>
    <nav className="market-tabs party-mode-tabs" aria-label={t('social.sub.arena')} role="tablist">
      {tabs.map(id => <button key={id} type="button" role="tab" aria-selected={id === tab} className={id === tab ? 'active' : ''}
        onClick={() => setTab(id)}>{t(`social.arena.${id}`)}</button>)}
    </nav>
    {(home.error || error) && <div role="alert">{error || home.error}</div>}
    {!data && !home.error && <p>{t('social.arena.loading')}</p>}
    {data && tab === 'home' && <>
      <div className="arena-entries">
        {data.entries.map(entry => <Registration key={`${entry.realm}:${entry.date}:${entry.presetId}:${entry.auto}:${entry.enrolled}`}
          entry={entry} busy={busy} now={data.nowMs} submit={submit} />)}
      </div>
      <footer className="ar-foot"><span>{t('social.arena.entryTip')}</span><span>{t('social.arena.mirrorTip')}</span></footer>
      {playerId && <Spotlight home={data} playerId={playerId} openSchedule={key => { setCupKey(key); setTab('schedule') }} />}
    </>}
    {data && tab !== 'home' && playerId && <ArenaResults key={tab} tab={tab} home={data} playerId={playerId} cupKey={cupKey}
      selectCup={setCupKey} navigate={next => { setTab(next); home.refresh() }} />}
    {rules && <ArenaRules onClose={() => setRules(false)} />}
  </div>
}

function Registration({ entry, now, busy, submit }: {
  entry: ArenaEntry; now: number; busy: boolean
  submit: (entry: ArenaEntry, presetId: string, auto: boolean, enrolled: boolean) => void
}) {
  const t = useT()
  const [preset, setPreset] = useState(entry.presetId)
  const [auto, setAuto] = useState(entry.auto)
  const mode = entryMode(entry, now)
  const open = mode === 'register'
  const editable = open || mode === 'change'
  const selected = editable ? preset : entry.presetId
  const changed = selected !== entry.presetId || (open && auto !== entry.auto)
  return <section className={`ar-entry ${entry.realm ? 'ar-jade' : 'ar-gold'}`}>
    <header>
      <span className="ar-seal" aria-hidden="true">{t(entry.realm ? 'social.arena.realmMark' : 'social.arena.grandMark')}</span>
      <div><h3>{t(entry.realm ? 'social.arena.realm' : 'social.arena.grand')}</h3>
        <small>{t(entry.realm ? 'social.arena.realmTime' : 'social.arena.worldTime')}</small></div>
      <strong>{t('social.arena.count', { count: entry.count })}</strong>
    </header>
    <div className="arena-line">
      <time>{t('social.arena.cutoff', { date: entry.date })}</time>
      <strong className={entry.enrolled ? 'ar-on' : ''}>{mode === 'locked' ? t('social.arena.frozen') : mode === 'change' ? t('social.arena.available') : entry.enrolled ? t('social.arena.enrolled') : now >= entry.cutoffMs ? t('social.arena.ended') : open ? t('social.arena.skipped') : t('social.arena.closed')}</strong>
      {entry.growthLocked && <small><Icon name="lock" size={12} /> {t('social.arena.growth')}</small>}
    </div>
    <div className="ar-preview arena-line">
      {selected !== entry.presetId ? <PresetPreview key={selected} preset={selected} realm={entry.realm} /> : entry.preview && <Preview fighter={entry.preview} />}
      {(now < entry.cutoffMs || entry.canChange || entry.locked) &&
        <ArenaProfileButton realm={entry.realm} presetId={selected} locked={entry.locked} />}
    </div>
    <div className="arena-line">
      <ArenaPreset disabled={busy || !editable} value={selected} onSelect={setPreset} />
      <label><input type="checkbox" checked={open ? auto : entry.auto} disabled={busy || !open} onChange={e => setAuto(e.target.checked)} />{t('social.arena.auto')}</label>
    </div>
    <div className="arena-line ar-submit">
      <button className="confirm-primary" type="button" disabled={busy || !editable || (entry.enrolled && entry.growthLocked && !changed && !entry.error)}
        onClick={() => submit(entry, selected, open ? auto : entry.auto, true)}>{mode === 'change' ? t('social.arena.change') : !entry.enrolled ? t('social.arena.enroll') : entry.growthLocked ? t('social.arena.update') : t('social.arena.confirm')}</button>
      {open && (entry.enrolled || entry.error) && <button type="button" disabled={busy} onClick={() => submit(entry, preset, auto, false)}>{t('social.arena.cancel')}</button>}
      {open && !entry.enrolled && entry.auto && changed && <button type="button" disabled={busy} onClick={() => submit(entry, preset, auto, false)}>{t('social.arena.update')}</button>}
    </div>
    {entry.error && <span role="alert">{entry.error}</span>}
  </section>
}

function Preview({ fighter }: { fighter: Fighter }) {
  const t = useT()
  return <div className="ar-fighter arena-line"><CharacterAvatar actorId={resolvePlayerActorId(fighter.avatar)} name={fighter.name} />
    <strong>{fighter.name}</strong><small>{fighter.realm}</small>
    {fighter.yuanshenHp != null && <span className="badge">{t('insight.unit.arena')}</span>}
    <ValuationDisplay valuation={fighter.score} /></div>
}

function PresetPreview({ preset, realm }: { preset: string; realm: boolean }) {
  const { data, error } = useArenaQuery<Fighter>(`/preview?realm=${realm}&presetId=${encodeURIComponent(preset)}`)
  const t = useT()
  return error ? <span role="alert">{error}</span> : data ? <Preview fighter={data} /> : <small>{t('social.arena.loading')}</small>
}
