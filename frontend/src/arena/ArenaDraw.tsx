import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../i18n'
import { buildDraw, cardH, cardW, swissTable, type DrawNode } from './arenaBracket'
import { startTime, watchable } from './arenaModel'
import { ArenaProfileButton } from './ArenaProfile'
import type { ArenaCup, ArenaMatch } from './types'

export function SwissTable({ cup, playerId }: { cup: ArenaCup; playerId: string }) {
  const t = useT()
  const rows = useMemo(() => swissTable(cup), [cup])
  return <details className="ar-table" open={!cup.matches.some(m => m.key.startsWith('s'))}>
    <summary>{t('social.arena.swiss')} · {t('social.arena.swissHint')}</summary>
    <div><table><thead><tr><th>{t('social.arena.swiss')}</th><th>{t('social.arena.points')}</th>
      <th>{t('social.arena.opponentAvg')}</th><th>{t('social.arena.beaten')}</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={r.player.id} className={r.player.id === playerId ? 'is-mine' : ''}>
        <td>{i + 1} · {r.player.name} {r.byes > 0 && <small>{t('social.arena.swissBye', { count: r.byes })}</small>}</td>
        <td>{r.points}</td><td>{r.avg.toFixed(2)}</td><td>{r.strength}</td>
      </tr>)}</tbody></table></div>
  </details>
}

/** 赛果从上游卡片右沿连到下游的具体席位，交叉落败线走列间空隙。 */
function routes(nodes: DrawNode[], playerId: string) {
  const byKey = new Map(nodes.map(n => [n.key, n]))
  return nodes.flatMap(n => n.slots.flatMap((s, index) => {
    const prev = s.source && byKey.get(s.source)
    if (!prev) return []
    const x = prev.x + cardW, y = prev.y + cardH / 2
    const end = n.y + 41 + index * 21
    const mid = n.key === 'l4-0' && s.lower ? n.x - 16 : x + (s.lower ? 8 + Number(prev.key.split('-')[1]) * 5 : 29)
    // 胜者组冠军进入总决赛的长线横穿上半区；负者经列间下落，再沿下方空列入位。
    const d = `M${x},${y} H${mid} V${end} H${n.x}`
    return [<path key={`${n.key}:${index}`} d={d} className={`${s.lower ? 'ar-fall' : ''} ${s.id === playerId ? 'ar-path' : ''}`} />]
  }))
}

export function ArenaDraw({ cup, playerId, onWatch }: {
  cup: ArenaCup; playerId: string; onWatch: (match: ArenaMatch) => void
}) {
  const t = useT()
  const view = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const [fit, setFit] = useState(1)
  const drag = useRef<{ x:number; y:number; left:number; top:number } | null>(null)
  const nodes = useMemo(() => buildDraw(cup), [cup])
  const roster = new Map(cup.players.map((p, i) => [p.id, { name: p.name, seed: i + 1 }]))
  const mine = nodes.filter(n => n.slots.some(s => s.id === playerId))
  const width = Math.max(...nodes.map(n => n.x)) + cardW + 12
  const height = Math.max(...nodes.map(n => n.y)) + cardH + 12
  useLayoutEffect(() => {
    const el = view.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      // 展开瑞士轮积分时签表不占空间，保留上一次有效的缩放比例。
      if (el.clientWidth > 2 && el.clientHeight > 2) setFit(Math.min(1, (el.clientWidth - 2) / width, (el.clientHeight - 2) / height))
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [width, height])
  const scale = zoom || fit
  const [target, setTarget] = useState<{ x: number; y: number }>()
  function center({ x, y }: DrawNode) {
    setZoom(1)
    setTarget({ x, y })
  }
  // 恢复原始比例后的布局才有可滚动范围。
  useLayoutEffect(() => {
    const el = view.current
    if (target && el) el.scrollTo(target.x + (cardW - el.clientWidth) / 2, target.y + (cardH - el.clientHeight) / 2)
  }, [target])
  if (!nodes.length) return <small>{t('social.arena.empty')}</small>
  return <>
    {!cup.realm && cup.players.length > 128 && <SwissTable cup={cup} playerId={playerId} />}
    <div className="arena-line ar-legend">
      <button type="button" aria-pressed={!zoom} onClick={() => setZoom(0)}>{t('social.arena.fit')}</button>
      <button type="button" aria-label={t('social.arena.zoomOut')} disabled={scale <= fit} onClick={() => setZoom(Math.max(fit, scale - .2))}>−</button>
      <span>{Math.round(scale * 100)}%</span>
      <button type="button" aria-label={t('social.arena.zoomIn')} disabled={scale >= 1.6} onClick={() => setZoom(Math.min(1.6, scale + .2))}>+</button>
      <button type="button" onClick={() => center(nodes[0])}>{t('social.arena.overview')}</button>
      <button type="button" disabled={!mine.length} onClick={() => center(mine[mine.length - 1])}>
        {t(mine.length ? 'social.arena.myPath' : 'social.arena.notInCup')}</button>
      <small>{t('social.arena.upper')}</small>
      {!cup.realm && cup.players.length > 2 && <small>{t('social.arena.lower')}</small>}
      <small>{t('social.arena.drag')}</small>
    </div>
    <div className="ar-viewport" ref={view} tabIndex={0} aria-label={t('social.arena.bracket')}
      onPointerDown={e => {
        if (e.pointerType !== 'mouse' || e.button !== 0 || (e.target as HTMLElement).closest('button')) return
        const el = e.currentTarget
        el.setPointerCapture(e.pointerId)
        drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop }
      }} onPointerMove={e => {
        const d = drag.current
        if (d) e.currentTarget.scrollTo(d.left + d.x - e.clientX, d.top + d.y - e.clientY)
      }} onLostPointerCapture={() => { drag.current = null }}>
      <div className="ar-extent" style={{ width: width * scale, height: height * scale, overflow: 'clip', marginInline: 'auto' }}>
      <div className="ar-board" style={{ width, height, transformOrigin: 'top left', transform: `scale(${scale})` }}>
        <svg width={width} height={height} aria-hidden="true">{routes(nodes, playerId)}</svg>
        {nodes.map(n => {
          const m = n.match, own = n.slots.some(s => s.id === playerId)
          const playable = m && watchable(m)
          const title = n.key === 'r-0' ? t('social.arena.reset') : n.section === 'finals' ? t('social.arena.final') : t(`social.arena.${n.section}`)
          return <article key={n.key} className={`ar-node ar-${n.section}${own ? ' is-mine' : ''}${m?.live ? ' is-live' : ''}`}
            style={{ left: n.x, top: n.y, width: cardW, height: cardH }}>
            <header><strong>{title}</strong><span>{n.title}</span>{m && <time>{startTime(m.startMs)}</time>}</header>
            {n.slots.map((s, i) => {
              const p = s.id && roster.get(s.id)
              return <div key={i} className={`${i ? 'ar-red' : 'ar-blue'}${s.id === playerId ? ' ar-self' : ''}`}>
                {p ? <><small>#{p.seed}</small><span>{p.name}</span></> : <small>{t(s.id === '' ? 'social.arena.bye' : 'social.arena.pendingSeat')}</small>}
                {playable && <b className={m.winner === s.id ? 'ar-on' : ''}>{i ? m.winsB : m.winsA}</b>}
              </div>
            })}
            <footer>{playable ? <>
              <button type="button" className={m.live ? 'ar-live' : ''} onClick={() => onWatch(m)}>{t(m.live ? 'social.arena.live' : 'social.arena.replay')}</button>
              {own && <ArenaProfileButton cup={cup.key} match={m.key} />}
            </> : <small>{n.bye ? t('social.arena.bye') : n.key === 'r-0' ? t('social.arena.optionalFinal') : m?.round ?? t('social.arena.upcoming')}</small>}</footer>
          </article>
        })}
      </div>
      </div>
    </div>
  </>
}
