import { useEffect, useRef, useState } from 'react'
import type { ExpeditionProgress } from '../game/types'
import { useT } from '../i18n'
import { UnitNumber } from './UnitNumber'
import '../styles/pojing.css'

export function PoJingBanner({ state, animate }: { state: NonNullable<ExpeditionProgress['poJing']>; animate: boolean }) {
  const t = useT()
  const { stage, enemyName, stageSeconds, progress, danMaxHp, windowSeconds, threshold } = state
  const previous = useRef(stage)
  const [shattered, setShattered] = useState(false)
  useEffect(() => {
    // 只在亲历转场时播一次；切页和断线恢复不重演，也不干预供灵计时。
    if (previous.current === 'suidan' && stage === 'jieying') setShattered(true)
    previous.current = stage
  }, [stage])
  useEffect(() => {
    if (!shattered) return
    const timer = window.setTimeout(() => setShattered(false), 1800)
    return () => window.clearTimeout(timer)
  }, [shattered])
  const forming = stage === 'jieying'
  const capacity = 2 * danMaxHp
  return <div className="arena-dungeon-banner pojing-banner">
    <strong>{t(`insight.poJing.${stage}`)} · {Math.max(0, Math.ceil(300 - stageSeconds))}s</strong>
    {!forming ? <span>{enemyName}</span> : <>
      <progress max={100} value={progress} aria-label={t('insight.poJing.jieying')} />
      <span>{progress}% · <UnitNumber value={capacity * progress / 100} /> / <UnitNumber value={capacity} /></span>
      <span>{t('insight.poJing.drain')} <UnitNumber value={capacity * (threshold === 30 && windowSeconds > 0 ? .02 : .01)} /></span>
      {windowSeconds > 0 && threshold > 0 && <strong>{t(`insight.poJing.window${threshold}`)} · {Math.ceil(windowSeconds)}s</strong>}
      {shattered && <div className="pojing-shatter" role="status">
        {animate && <i aria-hidden="true" />}{t('insight.poJing.transition')}
      </div>}
    </>}
  </div>
}
