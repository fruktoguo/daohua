import { useEffect, useRef, useState } from 'react'
import { ValuationDisplay } from '../components/ValuationDisplay'
import { useGameStore } from '../game/gameStore'
import { useT } from '../i18n'
import { requestJson } from '../network/apiClient'
import { canEnter } from './arenaModel'
import { arenaError, ArenaPreset, useArenaQuery } from './arenaShared'
import { ArenaResults, ArenaRules, type ResultTab } from './ArenaResults'
import type { ArenaEntry, ArenaHome, Fighter } from './types'

const tabs = ['home', 'schedule', 'mine', 'bracket', 'places', 'history', 'honors'] as const
function homeInterval(home: ArenaHome) {
  return home.cups.some(cup => !cup.finished) ? 5000 : 60000
}

export function ArenaPage() {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const [tab, setTab] = useState<'home' | ResultTab>('home')
  const [cupKey, setCupKey] = useState('')
  const [rules, setRules] = useState(false)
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
  return <div className="social-page-body arena-page">
    <nav className="market-tabs party-mode-tabs" aria-label={t('social.sub.arena')} role="tablist">
      {tabs.map(id => <button key={id} type="button" role="tab" aria-selected={id === tab} className={id === tab ? 'active' : ''}
        onClick={() => setTab(id)}>{t(`social.arena.${id}`)}</button>)}
    </nav>
    <div className="arena-line">
      {data && <time>{new Date(data.nowMs).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}</time>}
      <button type="button" disabled={busy} onClick={() => { setError(''); home.refresh() }}>{t('social.arena.refresh')}</button>
      <button type="button" onClick={() => setRules(true)}>{t('social.arena.rules')}</button>
    </div>
    {(home.error || error) && <div role="alert">{error || home.error}</div>}
    {!data && !home.error && <p>{t('social.arena.loading')}</p>}
    {data && tab === 'home' && <>
      <div className="arena-entries">
        {data.entries.map(entry => <Registration key={`${entry.realm}:${entry.date}:${entry.presetId}:${entry.auto}:${entry.enrolled}`}
          entry={entry} busy={busy} now={data.nowMs} submit={submit} />)}
      </div>
      <small>{t('social.arena.cutoffRule')}{t('social.arena.mirror')}</small>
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
  const open = canEnter(entry, now)
  const changed = preset !== entry.presetId || auto !== entry.auto
  return <section className="party-card">
    <div className="arena-line">
      <h3>{entry.realm ? t('social.arena.realm') : t('social.arena.world')}</h3>
      <strong>{entry.enrolled ? t('social.arena.enrolled') : now >= entry.cutoffMs ? t('social.arena.ended') : open ? t('social.arena.skipped') : t('social.arena.closed')}</strong>
      <span>{t('social.arena.count', { count: entry.count })}</span>
    </div>
    <small>{entry.realm ? t('social.arena.realmTime') : t('social.arena.worldTime')}</small>
    <div className="arena-line">
      <time>{t('social.arena.cutoff', { date: entry.date })}</time>
      <label><input type="checkbox" checked={auto} disabled={busy || !open} onChange={e => setAuto(e.target.checked)} />{t('social.arena.auto')}</label>
    </div>
    <div className="arena-line">
      <ArenaPreset disabled={busy || !open} value={preset} onSelect={setPreset} />
      <button className="confirm-primary" type="button" disabled={busy || !open || (entry.enrolled && !changed && !entry.error)}
        onClick={() => submit(entry, preset, auto, true)}>{entry.enrolled ? t('social.arena.update') : t('social.arena.enroll')}</button>
      {(entry.enrolled || entry.error) && <button type="button" disabled={busy || !open} onClick={() => submit(entry, preset, auto, false)}>{t('social.arena.cancel')}</button>}
      {!entry.enrolled && entry.auto && changed && <button type="button" disabled={busy || !open} onClick={() => submit(entry, preset, auto, false)}>{t('social.arena.update')}</button>}
    </div>
    {entry.error && <span role="alert">{entry.error}</span>}
    {preset !== entry.presetId && <PresetPreview key={preset} preset={preset} />}
    {entry.preview && preset === entry.presetId && <div className="arena-line">
      <span>{t('social.arena.preview')}</span>{entry.preview.realm}<ValuationDisplay valuation={entry.preview.score} />
    </div>}
  </section>
}

function PresetPreview({ preset }: { preset: string }) {
  const { data, error } = useArenaQuery<Fighter>(`/preview?presetId=${encodeURIComponent(preset)}`)
  const t = useT()
  return <div className="arena-line">{error || (data ? <>
    <span>{t('social.arena.preview')}</span>{data.realm}<ValuationDisplay valuation={data.score} />
  </> : t('social.arena.loading'))}</div>
}
