import { useEffect, useRef, useState } from 'react'
import { Modal } from '../components/Modal'
import { useT } from '../i18n'
import { requestJson } from '../network/apiClient'
import { arenaError, ArenaPreset, useArenaQuery } from './arenaShared'
import { BattleViewer } from './BattleViewer'
import type { ArenaReplay } from './types'

/** 不根据名片可见的装备推断权限：付费查看与队友可见都不等于主动公开。 */
export function ArenaCardActions({ targetId, name, self }: { targetId: string; name: string; self: boolean }) {
  const t = useT()
  const access = useArenaQuery<{ allowed: boolean; titles: string[] }>(`/access?targetId=${encodeURIComponent(targetId)}`)
  const [open, setOpen] = useState(false)
  if (access.error) return <div className="arena-line" role="alert">{access.error}
    <button type="button" onClick={access.refresh}>{t('social.arena.retry')}</button>
  </div>
  if (!access.data || (self && !access.data.titles.length)) return null
  return <div className="arena-line">
    {access.data.titles.map(title => <span className="jindan-title-badge" key={title}>{title}</span>)}
    {!self && (access.data.allowed
      ? <button type="button" className="confirm-primary" onClick={() => setOpen(true)}>{t('social.arena.spar')}</button>
      : <small>{t('social.arena.denied')}</small>)}
    {open && <SparDialog name={name} targetId={targetId} onClose={() => { setOpen(false); access.refresh() }} />}
  </div>
}

function SparDialog({ targetId, name, onClose }: { targetId: string; name: string; onClose: () => void }) {
  const t = useT()
  const [presetId, setPresetId] = useState('')
  const [result, setResult] = useState<ArenaReplay>()
  const [watch, setWatch] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])
  async function simulate() {
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError('')
    try {
      const replay = await requestJson<ArenaReplay>('/api/v1/arena/simulate', {
        method: 'POST', body: JSON.stringify({ targetId, presetId }), signal: controller.signal,
      })
      setResult(replay)
      setWatch(true)
    } catch (err) {
      if (!controller.signal.aborted) setError(arenaError(err, t))
    } finally {
      setBusy(false)
    }
  }
  return <>
    <Modal open size="small" labelledBy="arena-spar-title" onClose={onClose}>
      <h2 id="arena-spar-title">{t('social.arena.against', { name })}</h2>
      <p>{t('social.arena.mirror')}{t('social.arena.noReward')}</p>
      <div className="arena-line">
        <ArenaPreset value={presetId} onSelect={setPresetId} disabled={busy} />
        <button type="button" className="confirm-primary" disabled={busy} onClick={simulate}>
          {busy ? t('social.arena.loading') : result ? t('social.arena.again') : t('social.arena.start')}
        </button>
        {result && <button type="button" disabled={busy} onClick={() => setWatch(true)}>{t('social.arena.last')}</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </Modal>
    {watch && result && <BattleViewer replay={result} onClose={() => setWatch(false)} />}
  </>
}
