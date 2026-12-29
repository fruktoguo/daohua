import { lazy, memo, Suspense, useCallback, useEffect, useState } from 'react'
import { ConnectingPage } from './components/ConnectingPage'
import { FloatingHint } from './components/FloatingHint'
import { LoginPage } from './components/LoginPage'
import { useGameStore } from './game/gameStore'
import { getT } from './i18n'
import { useAccountStore } from './network/account'
import { fetchGameCatalog, resolveApiErrorMessage } from './network/apiClient'
import { gameClient, GAME_DATA_MISMATCH_EVENT } from './network/gameClient'
import { getSessionGeneration } from './network/sessionState'
import { installAntiMultiOpen, disposeAntiMultiOpen, useAntiMultiOpenStore, MultiTabBlockedPage } from './private'
import { useUiStore } from './uiStore'

const PlayerApp = lazy(() => import('./App'))

const Notice = memo(function Notice(): React.JSX.Element | null {
  const notice = useGameStore(state => state.notice)
  const noticeSeq = useGameStore(state => state.noticeSeq)
  const setNotice = useGameStore(state => state.setNotice)
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(null), 2600)
    return () => window.clearTimeout(timer)
  }, [notice, noticeSeq, setNotice])
  return notice ? <div className="notice" key={noticeSeq} role="status">{notice}</div> : null
})

/** 主界面分包、配表和已发起的握手并行。切换账号时整个加载过程随会话一起释放。 */
function PlayerSession({ generation, blocked }: { generation: number; blocked: boolean }) {
  const logout = useAccountStore(state => state.logout)
  const [catalogAttempt, setCatalogAttempt] = useState(0)
  const [catalogReady, setCatalogReady] = useState(false)
  const [catalogError, setCatalogError] = useState<string | null>(null)
  const retryCatalog = useCallback(() => setCatalogAttempt(value => value + 1), [])

  useEffect(() => {
    window.addEventListener(GAME_DATA_MISMATCH_EVENT, retryCatalog)
    return () => window.removeEventListener(GAME_DATA_MISMATCH_EVENT, retryCatalog)
  }, [retryCatalog])

  useEffect(() => {
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && generation === getSessionGeneration()
    setCatalogError(null)
    setCatalogReady(false)
    void fetchGameCatalog(controller.signal)
      .then(catalog => {
        if (!current()) return
        useGameStore.getState().setCatalog(catalog)
        setCatalogReady(true)
        gameClient.connect()
      })
      .catch(error => {
        if (!current()) return
        const fallback = getT()('app.messages.catalogLoadFailed')
        const message = resolveApiErrorMessage(error, undefined, 'app.messages.catalogLoadFailed')
        setCatalogError(message)
        useGameStore.getState().setNotice(message === fallback
          ? fallback
          : getT()('app.messages.catalogLoadFailedDetail', { message }))
      })
    return () => controller.abort()
  }, [generation, catalogAttempt])

  return (
    <Suspense fallback={blocked ? <MultiTabBlockedPage /> : <ConnectingPage onCancel={logout} />}>
      <PlayerApp catalogReady={catalogReady} catalogError={catalogError} retryCatalog={retryCatalog} />
    </Suspense>
  )
}

export function GameSession(): React.JSX.Element {
  const blocked = useAntiMultiOpenStore(state => state.tabBlocked)
  const account = useAccountStore(state => state.currentAccount)
  const restoreSession = useAccountStore(state => state.restoreSession)
  const idle = useUiStore(state => state.idleModeOpen)
  const generation = getSessionGeneration()

  useEffect(() => {
    installAntiMultiOpen()
    void restoreSession()
    const onUnblocked = () => gameClient.connect()
    window.addEventListener('daohua:tab-unblocked', onUnblocked)
    return () => {
      window.removeEventListener('daohua:tab-unblocked', onUnblocked)
      gameClient.dispose()
      disposeAntiMultiOpen()
    }
  }, [restoreSession])

  return <>
    {account
      ? <PlayerSession key={generation} generation={generation} blocked={blocked} />
      : blocked ? <MultiTabBlockedPage /> : <LoginPage />}
    {(!account || blocked || !idle) && <><Notice /><FloatingHint /></>}
  </>
}
