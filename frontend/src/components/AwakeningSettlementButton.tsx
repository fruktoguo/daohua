import { useState } from 'react'
import { useGameStore } from '../game/gameStore'
import { finishPendingAwakening, queryAwakeningSettlement } from '../game/traitAwakeningSettlement'
import { useT } from '../i18n'
import { gameClient } from '../network/gameClient'

/** 查原请求不扣石；未查到时保留原请求，避免仍在途的觉醒与新请求各结算一次。 */
export function AwakeningSettlementButton({ playerId, requestId, className, disabled, onConfirmed }: {
  playerId: string
  requestId: string
  className: string
  disabled?: boolean
  onConfirmed?: () => void
}): React.JSX.Element {
  const t = useT()
  const [checking, setChecking] = useState(false)

  const check = async () => {
    setChecking(true)
    const notify = (message: string) => {
      if (useGameStore.getState().playerId === playerId) useGameStore.getState().setNotice(message)
    }
    try {
      if (!await queryAwakeningSettlement(playerId, requestId)) {
        if (gameClient.canReleaseUnconfirmedAwakening(playerId, requestId)) {
          finishPendingAwakening(playerId, requestId)
        }
        notify(t('app.awakeningPool.notConfirmed'))
      } else if (finishPendingAwakening(playerId, requestId) && useGameStore.getState().playerId === playerId) {
        notify(t('app.awakeningPool.confirmed'))
        gameClient.requestSnapshotOrResync()
        onConfirmed?.()
      }
    } catch {
      notify(t('app.awakeningPool.checkUnavailable'))
    } finally {
      setChecking(false)
    }
  }

  return (
    <button className={className} disabled={disabled || checking} onClick={() => void check()} type="button">
      {checking ? t('app.awakeningPool.checking') : t('app.awakeningPool.checkSettlement')}
    </button>
  )
}
