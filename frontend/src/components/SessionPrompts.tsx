import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import { dismissChangelogNotice, readDismissedNoticeIds, resolveLatestNoticeEntry, shouldShowChangelogNotice } from '../data/changelog'
import { hasCheckinRedDot, readDismissedCheckinDay, useCheckinStore } from '../game/checkinStore'
import { useGameStore } from '../game/gameStore'
import { TUTORIAL_DONE } from '../tutorial/steps'
import { useUiStore } from '../uiStore'
import { hasOpenModalLayer, useModalLayerOpen } from './Modal'

const ChangelogNoticeModal = lazy(() => import('./ChangelogNoticeModal').then(module => ({ default: module.ChangelogNoticeModal })))
const latestNotice = resolveLatestNoticeEntry()

/** 只调度自动弹窗。手动打开签到不受今日已关闭记录影响。 */
export const SessionPrompts = memo(function SessionPrompts({ ready, online, playerId }: {
  ready: boolean
  online: boolean
  playerId: string
}) {
  const firstSession = useGameStore(state => state.firstTutorialSession)
  const tutorialDone = useGameStore(state => state.tutorialStep >= TUTORIAL_DONE)
  // 懒加载的对话框在组件挂载前尚未进入弹窗栈，也要让出焦点。
  const busy = useUiStore(state => state.tutorialOverlayActive || state.helpModalOpen ||
    Boolean(state.awakenResults || state.itemCodexTarget) || state.checkinModalOpen || state.mailOpen ||
    state.auctionModalOpen || state.simulatorOpen || state.mobileChatOpen)
  const modalOpen = useModalLayerOpen()
  const available = ready && tutorialDone && !busy
  const [notice, setNotice] = useState<'pending' | 'open' | 'dismissed'>('pending')
  const firstDay = useRef<number | null>(null)
  const checkinDay = useCheckinStore(state => {
    if (!hasCheckinRedDot(state.summary, state.status)) return 0
    const day = state.status?.dayIndex ?? state.summary?.dayIndex ?? 0
    return day === state.dismissedDayIndex ? 0 : day
  })

  useEffect(() => {
    if (!ready || !firstSession) return
    // 首日保留手动签到与红点。用现有的当日关闭记录避免刷新后补弹，次日照常提醒。
    if (checkinDay > 0 && firstDay.current === null) {
      firstDay.current = checkinDay
      useCheckinStore.getState().markDismissedForDay(playerId, checkinDay)
    }
  }, [firstSession, ready, playerId, checkinDay])

  useEffect(() => {
    if (ready && firstSession && latestNotice?.noticeId) {
      try { localStorage.setItem(`daohua.initialNotice.${playerId}`, latestNotice.noticeId) }
      catch { /* 禁用存储时仍保持首次会话安静。 */ }
    }
  }, [firstSession, ready, playerId])

  useEffect(() => {
    // 同一轮渲染中，其他弹层可能刚完成登记。公告和签到只能选择一个。
    if (!available || notice === 'open' || modalOpen || hasOpenModalLayer()) return
    let historical = false
    try { historical = localStorage.getItem(`daohua.initialNotice.${playerId}`) === latestNotice?.noticeId }
    catch { /* 本机无法读取新角色公告记录，沿用会话去重。 */ }
    if (!firstSession && !historical && notice === 'pending' && shouldShowChangelogNotice(latestNotice, readDismissedNoticeIds())) {
      setNotice('open')
      return
    }
    if (firstSession && checkinDay === firstDay.current) return
    if (online && checkinDay > 0 && readDismissedCheckinDay(playerId) !== checkinDay) {
      useUiStore.getState().setCheckinModalOpen(true)
    }
  }, [available, notice, modalOpen, online, checkinDay, playerId, firstSession])

  if (!available || notice !== 'open') return null
  const dismiss = () => {
    if (latestNotice?.noticeId) dismissChangelogNotice(latestNotice.noticeId)
    setNotice('dismissed')
  }
  const viewAll = () => {
    dismiss()
    useUiStore.getState().setOtherNavExpanded(true)
    useUiStore.getState().setActiveTab('changelog')
  }
  return (
    <Suspense fallback={null}>
      <ChangelogNoticeModal entry={latestNotice} onDismiss={dismiss} onViewAll={viewAll} open />
    </Suspense>
  )
})
