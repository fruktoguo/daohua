import { memo, useEffect, useId, useRef, useState } from 'react'
import { calculateRealmInfo, HALF_STEP_JINDAN_REALM_LEVEL } from '../game/combatConstants'
import { levelGoal, type GuideTarget } from '../game/featureGuide'
import { useGameStore } from '../game/gameStore'
import { crossedGuides } from '../game/realmMilestones'
import { useT } from '../i18n'
import { useUiStore } from '../uiStore'
import { RichTemplateText } from './EntityReference'
import { hasOpenModalLayer, Modal, useModalLayerOpen } from './Modal'
import '../styles/realm-milestone.css'

type Guide = ReturnType<typeof crossedGuides>[number]

function followGuide(target: GuideTarget, mobile: boolean) {
  const ui = useUiStore.getState()
  switch (target.tab) {
    case 'auction': ui.setActiveTab('auction'); break
    case 'simulator': ui.setSimulatorOpen(true); break
    case 'bag':
      ui.setRightColumnTab(target.page)
      if (mobile) ui.setActiveTab('inventory')
      break
    case 'peak': ui.navigateToMapNode('node.cloud-peak'); break
    case 'dungeon': ui.navigateToExplorationNode('node.cloud-peak'); break
    default: ui.executeHelpJump(target)
  }
}

/** 首份快照只作基线。按角色挂载，切换页面不影响异步破境结果。 */
export const RealmMilestoneModal = memo(function RealmMilestoneModal({ hidden, mobile }: { hidden: boolean; mobile: boolean }) {
  const t = useT()
  const titleId = useId()
  const dismiss = useRef<HTMLButtonElement>(null)
  const level = useGameStore(state => state.stats.realmLevel)
  const previous = useRef(level)
  const [pending, setPending] = useState<Guide[]>([])
  const [current, setCurrent] = useState<Guide | null>(null)
  const tutorial = useUiStore(state => state.tutorialOverlayActive)
  const blocked = useModalLayerOpen()
  const paused = hidden || tutorial

  useEffect(() => {
    const crossed = crossedGuides(previous.current, level)
    previous.current = level
    if (crossed.length) setPending(queue => [...queue, ...crossed])
  }, [level])

  useEffect(() => {
    if (paused || current || blocked || !pending.length || hasOpenModalLayer()) return
    setCurrent(pending[0])
    setPending(pending.slice(1))
  }, [paused, blocked, current, pending])

  if (paused || !current) return null
  const golden = current.level === HALF_STEP_JINDAN_REALM_LEVEL + 1
  const special = current.tips[0]
  const { key, target } = levelGoal(current.level)
  const close = () => {
    setCurrent(null)
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    for (const entry of document.querySelectorAll(`[data-unlock~="${current.level}"]`)) {
      entry.animate([{ backgroundColor: 'transparent' }, { backgroundColor: 'var(--gold-faint)' }, { backgroundColor: 'transparent' }],
        { duration: 850, iterations: 2 })
    }
  }
  const go = () => {
    close()
    if (!special) followGuide(target, mobile)
    else if (special === 'curio') {
      followGuide({ tab: 'crafting', craftingMode: 'forging' }, mobile)
      useUiStore.getState().setForgingSubTab('qiwu')
    } else followGuide({ tab: 'insight' }, mobile)
  }
  const showAction = special !== 'cap' && special !== 'soul' && special !== 'spirit'
  return (
    <Modal key={current.level} open size="small" className="realm-milestone" labelledBy={titleId}
      initialFocusRef={dismiss} onClose={close}>
      <header>
        {golden && <div className="realm-core" aria-hidden="true"><i /><i /><i /></div>}
        <span>{t('insight.milestone.success')} · Lv.{current.level}</span>
        <h2 id={titleId}>{calculateRealmInfo(0, current.level).minorName}</h2>
      </header>
      <dl>
        {!special && <div>
          <dt>{t(`app.guide.${key}.title`)}</dt>
          <dd>{t(`app.guide.${key}.body`)}</dd>
        </div>}
        {current.tips.map(tip => (
          <div key={tip}>
            <dt>{t(`insight.milestone.${tip}Title`)}</dt>
            <dd><RichTemplateText template={t(`insight.milestone.${tip}Body`)} /></dd>
          </div>
        ))}
      </dl>
      <footer className="guide-actions">
        <button className={showAction ? 'ghost-button' : 'primary-btn'} ref={dismiss} onClick={close} type="button">
          {t(showAction ? 'app.guide.later' : 'insight.heavenGate.guide.dismissBtn')}
        </button>
        {showAction && <button className="primary-btn" onClick={go} type="button">
          {special ? t(special === 'curio' ? 'app.guide.curio' : 'app.guide.insight') : t(`app.guide.${key}.go`)}
        </button>}
      </footer>
    </Modal>
  )
})
