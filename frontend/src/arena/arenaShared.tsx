import { lazy, Suspense, useEffect, useId, useState, type ComponentProps } from 'react'
import { DropdownSelect } from '../components/DropdownSelect'
import { LoadoutPresetPanel } from '../components/LoadoutPresetPanel'
import { Modal } from '../components/Modal'
import { useGameStore } from '../game/gameStore'
import { useT, type TFunction } from '../i18n'
import { ApiResponseError, requestJson } from '../network/apiClient'
import './arena.css'

// 名片常驻游戏主界面，只有主动观战才需要回放时间线、战斗组件和像素引擎。
const Viewer = lazy(() => import('./BattleViewer').then(module => ({ default: module.BattleViewer })))

export function BattleViewer(props: ComponentProps<typeof Viewer>): React.JSX.Element {
  const t = useT()
  const loadingId = useId()
  return <Suspense fallback={
    <Modal open size="small" labelledBy={loadingId} onClose={props.onClose}>
      <p id={loadingId} role="status">{t('social.arena.loading')}</p>
    </Modal>
  }>
    <Viewer {...props} />
  </Suspense>
}

export function arenaError(error: unknown, t: TFunction) {
  return error instanceof ApiResponseError ? error.message : t('social.arena.failure')
}

/** 每次响应后才安排下一次读取；切场、关闭或提交时取消旧请求。失败暂停，保留上次画面。 */
export function useArenaQuery<T>(path: string, interval?: (data: T) => number, paused = false,
  stream?: { cursor: (data: T) => number; merge: (current: T, update: T) => T }) {
  const t = useT()
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (paused) return
    const controller = new AbortController()
    let timer: number | undefined
    let previous: T | undefined
    async function read() {
      try {
        const cursor = previous && stream ? `&seen=${stream.cursor(previous)}` : ''
        const data = await requestJson<T>(`/api/v1/arena${path}${cursor}`, { signal: controller.signal })
        if (controller.signal.aborted) return
        const result = previous && stream ? stream.merge(previous, data) : data
        previous = result
        setData(result)
        setError('')
        const delay = interval?.(result)
        if (delay) timer = window.setTimeout(read, delay)
      } catch (err) {
        if (!controller.signal.aborted) setError(arenaError(err, t))
      }
    }
    void read()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [path, revision, paused, interval, t, stream])
  return { data, setData, error, refresh: () => setRevision(value => value + 1) }
}

export function ArenaPreset({ value, onSelect, disabled }: {
  value: string; onSelect: (id: string) => void; disabled: boolean
}) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const presets = useGameStore(state => state.combat?.presets)
  const options = [{ id: '', label: t('social.arena.current') }, ...(presets ?? []).map(p => ({ id: p.id, label: p.name }))]
  return <>
    <DropdownSelect className="arena-preset" disabled={disabled} label={value && !options.some(p => p.id === value) ? t('social.arena.invalid') : t('social.arena.preset')}
      onSelect={onSelect} options={options} value={value} />
    <button type="button" disabled={disabled} onClick={() => setEditing(true)}>{t('social.arena.edit')}</button>
    {editing && <Modal open size="large" labelledBy="arena-editor-title" onClose={() => setEditing(false)}>
      <h2 id="arena-editor-title">{t('social.arena.edit')}</h2>
      <LoadoutPresetPanel mirrorOnly />
    </Modal>}
  </>
}
