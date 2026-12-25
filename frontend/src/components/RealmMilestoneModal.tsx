import { memo, useEffect, useId, useRef, useState } from 'react'
import { calculateRealmInfo, HALF_STEP_JINDAN_REALM_LEVEL } from '../game/combatConstants'
import { useGameStore } from '../game/gameStore'
import { crossedMilestones, type RealmMilestone } from '../game/realmMilestones'
import { useT } from '../i18n'
import { RichTemplateText } from './EntityReference'
import { Modal } from './Modal'
import '../styles/realm-milestone.css'

/** 首份快照只作基线。按角色挂载，切换页面不影响异步破境结果。 */
export const RealmMilestoneModal = memo(function RealmMilestoneModal({ hidden }: { hidden: boolean }) {
  const t = useT()
  const titleId = useId()
  const dismiss = useRef<HTMLButtonElement>(null)
  const level = useGameStore(state => state.stats.realmLevel)
  const previous = useRef(level)
  const [pending, setPending] = useState<RealmMilestone[]>([])

  useEffect(() => {
    const crossed = crossedMilestones(previous.current, level)
    previous.current = level
    if (crossed.length) setPending(queue => [...queue, ...crossed])
  }, [level])

  const current = pending[0]
  if (hidden || !current) return null
  const close = () => setPending(queue => queue.slice(1))
  const golden = current.level === HALF_STEP_JINDAN_REALM_LEVEL + 1
  return (
    <Modal key={current.level} open size="small" className="realm-milestone" labelledBy={titleId}
      initialFocusRef={dismiss} onClose={close}>
      <header>
        {golden && <div className="realm-core" aria-hidden="true"><i /><i /><i /></div>}
        <span>{t('insight.milestone.success')}</span>
        <h2 id={titleId}>{calculateRealmInfo(0, current.level).minorName}</h2>
      </header>
      <dl>
        {current.tips.map(tip => (
          <div key={tip}>
            <dt>{t(`insight.milestone.${tip}Title`)}</dt>
            <dd><RichTemplateText template={t(`insight.milestone.${tip}Body`)} /></dd>
          </div>
        ))}
      </dl>
      <button className="primary-btn" ref={dismiss} onClick={close} type="button">
        {t('insight.heavenGate.guide.dismissBtn')}
      </button>
    </Modal>
  )
})
