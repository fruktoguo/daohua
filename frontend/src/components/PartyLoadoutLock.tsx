import { useState } from 'react'
import { selectSoloCombatId, selectSoloLoadoutLocked, useGameStore, useGameStoreWhenVisible } from '../game/gameStore'
import { selectPartyLoadoutLocked, useSocialStore } from '../game/socialStore'
import { useT } from '../i18n'
import { ConfirmDialog } from './ConfirmDialog'

/** 会话推送和行动队列可能分帧到达，组队期间以会话锁为准。 */
export function useCombatLoadoutLocked(hidden = false): boolean {
  const partyLocked = useSocialStore(state => !hidden && state.party?.activeSession ? selectPartyLoadoutLocked(state) : null)
  const soloLocked = useGameStoreWhenVisible(hidden || partyLocked !== null, selectSoloLoadoutLocked, false)
  return partyLocked ?? soloLocked
}

/** 各入口共享解锁状态；旧确认框不能解锁新行动。 */
export function PartyLoadoutLock(): React.JSX.Element | null {
  const t = useT()
  const partyId = useSocialStore(state => state.party?.activeSession?.sessionId)
  const soloId = useGameStore(selectSoloCombatId)
  const sessionId = partyId ?? soloId
  const locked = useCombatLoadoutLocked()
  const poJing = useGameStore(s => !!s.queue.entries[0]?.expedition?.poJing)
  const unlockParty = useSocialStore(state => state.unlockPartyLoadout)
  const unlockSolo = useGameStore(state => state.unlockSoloLoadout)
  const [pendingSessionId, setPendingSessionId] = useState<string | null>(null)

  if (poJing) return <span role="status">{t('insight.poJing.locked')}</span>
  if (sessionId === null) return null

  return (
    <div className="party-loadout-lock">
      <span role="status">{locked ? t('app.partyLoadout.locked') : t('app.partyLoadout.nextSession')}</span>
      {locked && (
        <button className="ghost-button" onClick={() => setPendingSessionId(sessionId)} type="button">
          {t('app.partyLoadout.unlock')}
        </button>
      )}
      <ConfirmDialog
        confirmLabel={t('app.partyLoadout.unlock')}
        description={t('app.partyLoadout.confirmDescription')}
        onClose={() => setPendingSessionId(null)}
        onConfirm={() => partyId ? unlockParty(partyId) : unlockSolo(sessionId)}
        open={locked && pendingSessionId === sessionId}
        title={t('app.partyLoadout.confirmTitle')}
      />
    </div>
  )
}
