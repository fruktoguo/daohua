import { getSessionGeneration } from '../network/sessionState'
import { create } from 'zustand'
import { getT } from '../i18n'
import { useUiStore } from '../uiStore'
import {
  claimAllMailAttachments,
  claimMailAttachments,
  deleteMail,
  deleteReadMails,
  fetchMailDetail,
  fetchMailList,
  resolveApiErrorMessage,
} from '../network/apiClient'
import type { MailAttachmentDto, MailClaimResponseDto, MailDetailDto, MailListItemDto, MailListResponseDto, MailSummaryDto } from '../network/protocol'
import { isExternalLocaleActive } from './entityNames'
import { formatNumber } from './format'
import { useGameStore } from './gameStore'
import { findEquipmentInCatalog, findItemInCatalog, resolveCatalogItemMetadata } from './ids'
import { suppressMascotLootAlert } from '../mascot/mascotLootGuard'

/** 邮件列表筛选器：全部 / 仅未读 / 仅可领附件 */
export type MailFilter = 'all' | 'unread' | 'claimable'

/** 初始空闲摘要状态（无红点） */
export const EMPTY_MAIL_SUMMARY: MailSummaryDto = {
  unreadCount: 0,
  claimableCount: 0,
  forceRedDot: false,
}

/** 判断顶栏邮件角标是否应当亮起红点（存在未读、可领附件，或全服广播冷推强制红点时为 true）。 */
export function hasMailRedDot(summary: MailSummaryDto): boolean {
  return summary.unreadCount > 0 || summary.claimableCount > 0 || Boolean(summary.forceRedDot)
}

/** 按指定筛选条件过滤邮件列表。 */
export function filterMailItems(mails: readonly MailListItemDto[], filter: MailFilter): MailListItemDto[] {
  if (filter === 'unread') return mails.filter(item => !item.isRead)
  if (filter === 'claimable') return mails.filter(item => item.hasAttachments && !item.isClaimed)
  return [...mails]
}

/** 邮件全局状态接口 */
export interface MailStore {
  /** 顶栏红点与待办计数摘要 */
  summary: MailSummaryDto
  /** 即使未读数相同，另一端删除已读信或收到群发也会让列表过期。 */
  listRevision: number
  /** 当前列表投影（不含正文 body） */
  mails: MailListItemDto[]
  /** 已按需拉取并缓存的邮件详情映射（mailKey -> detail） */
  detailsByKey: Record<string, MailDetailDto>
  /** 当前选中的邮件键 */
  selectedMailKey: string | null
  /** 当前筛选页签 */
  filter: MailFilter
  /** 列表加载状态 */
  loadingList: boolean
  /** 当前正在拉取详情的邮件键 */
  loadingDetailKey: string | null
  /** 当前正在执行领取/删除动作的键标识（含 'claim-all' / 'delete-read' / 'claim:<key>' / 'delete:<key>'） */
  actionBusyKey: string | null
  /** 是否已完成至少一次列表加载 */
  listLoaded: boolean
  /** 最近一次错误信息 */
  error: string | null

  /** 应用 WebSocket 或接口返回的新邮件摘要 */
  applySummary: (summary: MailSummaryDto) => void
  /** 切换列表筛选并自动对齐当前选中项 */
  setFilter: (filter: MailFilter) => void
  /** 从服务端刷新邮件列表（list 接口同时返回最新精确 summary，可消除零查库广播 forceRedDot） */
  refreshList: (options?: { silent?: boolean }) => Promise<void>
  /** 选中一封邮件并在需要时按需拉取正文详情（首读时后端同步置为已读） */
  selectMail: (mailKey: string) => Promise<void>
  /** 清空当前选中的邮件 */
  clearSelection: () => void
  /** 领取单封邮件全部附件 */
  claimMail: (mailKey: string) => Promise<void>
  /** 一键领取当前可领的全部邮件附件 */
  claimAllMails: () => Promise<void>
  /** 删除单封已无未领附件的邮件 */
  deleteOneMail: (mailKey: string) => Promise<void>
  /** 批量删除已读且无可领附件的邮件 */
  deleteAllReadMails: () => Promise<void>
  /** 清空邮件内存缓存（登出或重置本地状态时调用） */
  reset: () => void
}

function resolveAttachmentLabel(attachment: MailAttachmentDto): string {
  const { items, equipment } = useGameStore.getState()
  const meta = resolveCatalogItemMetadata(attachment.itemId, {
    itemDefinition: findItemInCatalog(items, attachment.itemId) ?? null,
    equipmentDefinition: findEquipmentInCatalog(equipment, attachment.itemId) ?? null,
  })
  return `${meta.label} ×${formatNumber(attachment.quantity, { showDecimals: false })}`
}

function formatClaimedSummaryNotice(granted: readonly MailAttachmentDto[]): string {
  const t = getT()
  if (granted.length === 0) return t('app.mail.claimEmptyNotice')
  const preview = granted.slice(0, 3).map(resolveAttachmentLabel).join(isExternalLocaleActive() ? ', ' : '、')
  return granted.length > 3
    ? t('app.mail.claimSuccessMoreNotice', { items: preview, total: granted.length })
    : t('app.mail.claimSuccessNotice', { items: preview })
}

const MAIL_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
  MAIL_HAS_UNCLAIMED_ATTACHMENTS: 'app.mail.deleteBlockedUnclaimed',
  MAIL_NOT_FOUND: 'app.mail.errorNotFound',
  MAIL_BOT_RESTRICTED: 'app.mail.errorBotRestricted',
}

function extractErrorMessage(cause: unknown, fallbackKey: string): string {
  return resolveApiErrorMessage(cause, MAIL_ERROR_CODE_MAP, fallbackKey)
}

/**
 * 列表刷新、切换筛选或删除后对齐当前选中键：
 * 仅当原选中键仍在当前可见列表中时予以保留，绝不擅自回退选中未点击的邮件（避免静默标为已读或悬空无正文）。
 */
function resolveRetainedSelection(
  currentKey: string | null,
  mails: readonly MailListItemDto[],
  filter: MailFilter,
): string | null {
  if (!currentKey) return null
  const visible = filterMailItems(mails, filter)
  return visible.some(item => item.mailKey === currentKey) ? currentKey : null
}

// 操作途中若收到其他连接的变化，保留新红点，等列表核实两次修改的先后顺序。
function receiptSummary(state: MailStore, revision: number, summary: MailSummaryDto) {
  return state.listRevision === revision ? { summary } : { listRevision: state.listRevision + 1 }
}

/** 领取后月卡合并信件已经结清，普通邮件则保留已领取的记录。 */
function applyClaim(state: MailStore, response: MailClaimResponseDto, revision: number): Partial<MailStore> {
  const claimed = new Set(response.claimedMailKeys)
  const nextMails: MailListItemDto[] = []
  const nextDetails = { ...state.detailsByKey }
  for (const item of state.mails) {
    const key = item.mailKey
    if (!claimed.has(key)) {
      nextMails.push(item)
    } else if (key.startsWith('mc:')) {
      delete nextDetails[key]
    } else {
      nextMails.push({ ...item, isRead: true, isClaimed: true })
      if (nextDetails[key]) nextDetails[key] = { ...nextDetails[key], isRead: true, isClaimed: true }
    }
  }
  return {
    ...receiptSummary(state, revision, response.summary),
    mails: nextMails,
    detailsByKey: nextDetails,
    selectedMailKey: resolveRetainedSelection(state.selectedMailKey, nextMails, state.filter),
    actionBusyKey: null,
  }
}

function applyList(state: MailStore, response: MailListResponseDto): Partial<MailStore> {
  const { mails, summary } = response
  // 304 且没有本地变更时，保留列表和正文的对象引用。
  if (mails === state.mails) return { summary, loadingList: false, listLoaded: true, error: null }
  const nextDetails: Record<string, MailDetailDto> = {}
  const byKey = new Map(mails.map(m => [m.mailKey, m]))
  let selected = resolveRetainedSelection(state.selectedMailKey, mails, state.filter)
  for (const [key, detail] of Object.entries(state.detailsByKey)) {
    const updated = byKey.get(key)
    if (!updated) continue
    // 月卡连续多日未领取时复用同一个键，正文里的日期、天数与功德数量已经变化。
    if (key.startsWith('mc:') && updated.createdAt !== detail.createdAt) {
      if (selected === key) selected = null
      continue
    }
    nextDetails[key] = { ...detail, ...updated }
  }
  return {
    mails, summary, detailsByKey: nextDetails, selectedMailKey: selected,
    loadingList: false, listLoaded: true, error: null,
  }
}

let activeList: Promise<void> | null = null
let detailRequestSeq = 0
let mailResetEpoch = 0

/** 只有信箱打开且在前台时才取列表。后台只更新红点，恢复可见时合并处理积压通知。 */
export function watchOpenMailList(): () => void {
  const epoch = mailResetEpoch
  let requested = -1
  const refresh = () => {
    const state = useMailStore.getState()
    if (epoch !== mailResetEpoch || requested === state.listRevision || document.visibilityState !== 'visible' ||
        !useUiStore.getState().mailOpen) return
    const silent = requested >= 0
    requested = state.listRevision
    void state.refreshList({ silent })
  }
  const unsubscribe = useMailStore.subscribe((state, previous) => {
    if (state.listRevision !== previous.listRevision) refresh()
  })
  document.addEventListener('visibilitychange', refresh)
  refresh()
  return () => {
    document.removeEventListener('visibilitychange', refresh)
    unsubscribe()
  }
}

// 服务端可能已提交但 HTTP 回执在途中丢失。只重新核实列表，绝不重发领取或删除命令。
function recheckUnconfirmedChange(error: unknown): void {
  if (error instanceof TypeError || error instanceof SyntaxError ||
      (error instanceof Error && (('code' in error && error.code === 'REQUEST_TIMEOUT') ||
        ('status' in error && typeof error.status === 'number' && error.status >= 500)))) {
    void useMailStore.getState().refreshList({ silent: true })
  }
}

/**
 * 传书邮件前端状态机：
 * 1. 未打开邮件界面前只持有轻量 `summary`（来自 Hello 与广播推送 `MailSummary`）；
 * 2. 打开邮件面板才拉取列表（列表 SQL 不传输正文 `body`），点击具体信件才按需拉取详情并缓存；
 * 3. 领取附件成功后前端等待或配合 WS Zero-StateVersion `SnapshotDelta` 刷新资产面板，并通过 notice 反馈到账道具。
 */
export const useMailStore = create<MailStore>((set, get) => ({
  summary: EMPTY_MAIL_SUMMARY,
  listRevision: 0,
  mails: [],
  detailsByKey: {},
  selectedMailKey: null,
  filter: 'all',
  loadingList: false,
  loadingDetailKey: null,
  actionBusyKey: null,
  listLoaded: false,
  error: null,

  applySummary: summary => {
    set(state => ({ summary, listRevision: state.listRevision + 1 }))
  },

  setFilter: filter => {
    set(state => ({
      filter,
      selectedMailKey: resolveRetainedSelection(state.selectedMailKey, state.mails, filter),
    }))
  },

  refreshList: options => {
    if (!options?.silent) set({ loadingList: true, error: null })
    if (activeList) return activeList
    const generation = getSessionGeneration()
    const resetEpoch = mailResetEpoch
    const current = () => generation === getSessionGeneration() && resetEpoch === mailResetEpoch
    const pending = (async () => {
      try {
        for (;;) {
          const before = get()
          const response = await fetchMailList()
          if (!current()) return
          // 列表在途时可能连续收到多封新信或完成领奖，丢弃先前结果并合并为一轮新读取。
          const after = get()
          if (before.summary !== after.summary || before.mails !== after.mails || before.listRevision !== after.listRevision) {
            if (document.visibilityState === 'visible' && useUiStore.getState().mailOpen) continue
            set({ loadingList: false, listRevision: after.listRevision + 1 })
            return
          }
          set(state => applyList(state, response))
          return
        }
      } catch (cause) {
        if (!current()) return
        set({ loadingList: false, error: extractErrorMessage(cause, 'app.mail.loadFailed') })
      }
    })().finally(() => {
      if (activeList === pending) activeList = null
    })
    activeList = pending
    return pending
  },

  clearSelection: () => {
    detailRequestSeq++
    set({ selectedMailKey: null, loadingDetailKey: null })
  },

  selectMail: async mailKey => {
    const generation = getSessionGeneration()
    const current = get()
    if (current.selectedMailKey === mailKey && current.loadingDetailKey === mailKey) return
    const seq = ++detailRequestSeq

    const cachedDetail = current.detailsByKey[mailKey]
    const listItem = current.mails.find(m => m.mailKey === mailKey)
    // 已缓存详情且早已标为已读时零网络请求直接切过去
    if (cachedDetail && (cachedDetail.isRead || listItem?.isRead)) {
      set({ selectedMailKey: mailKey, loadingDetailKey: null, error: null })
      return
    }

    const resetEpoch = mailResetEpoch
    set({ selectedMailKey: mailKey, loadingDetailKey: mailKey, error: null })
    try {
      const response = await fetchMailDetail(mailKey)
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      const detail = response.mail
      set(state => {
        const existingItem = state.mails.find(item => item.mailKey === mailKey)
        // 若飞行途中该信件已被删除，绝不借迟到详情响应复活列表或缓存，仅收敛当前加载态。
        if (!existingItem || (mailKey.startsWith('mc:') && Date.parse(existingItem.createdAt) > Date.parse(detail.createdAt))) {
          return {
            loadingDetailKey: seq === detailRequestSeq && state.loadingDetailKey === mailKey ? null : state.loadingDetailKey,
          }
        }
        // 单封邮件状态合并：保证已读/已领取标记单调不回退，连续快速点击多封未读信件时先发响应不丢已读状态。
        const mergedIsRead = Boolean(existingItem.isRead || detail.isRead)
        const mergedIsClaimed = Boolean(existingItem.isClaimed || detail.isClaimed)
        const mergedDetail: MailDetailDto = {
          ...detail,
          isRead: mergedIsRead,
          isClaimed: mergedIsClaimed,
        }
        const { body: _body, ...metadata } = mergedDetail
        const nextMails = state.mails.map(item =>
          item.mailKey === mailKey ? { ...item, ...metadata } : item,
        )
        const localUnreadCount = state.listLoaded
          ? nextMails.filter(item => !item.isRead).length
          : response.summary.unreadCount
        const nextSummary: MailSummaryDto = seq === detailRequestSeq
          ? {
              ...response.summary,
              unreadCount: Math.min(response.summary.unreadCount, localUnreadCount),
            }
          : {
              ...state.summary,
              unreadCount: Math.min(state.summary.unreadCount, response.summary.unreadCount),
            }
        return {
          ...receiptSummary(state, current.listRevision, nextSummary),
          detailsByKey: { ...state.detailsByKey, [mailKey]: mergedDetail },
          mails: nextMails,
          selectedMailKey: resolveRetainedSelection(state.selectedMailKey, nextMails, state.filter),
          loadingDetailKey: seq === detailRequestSeq && state.loadingDetailKey === mailKey ? null : state.loadingDetailKey,
        }
      })
    } catch (cause) {
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      recheckUnconfirmedChange(cause)
      if (seq !== detailRequestSeq) return
      const message = extractErrorMessage(cause, 'app.mail.detailFailed')
      set({ loadingDetailKey: null, error: message })
      useGameStore.getState().setNotice(message)
    }
  },

  claimMail: async mailKey => {
    const generation = getSessionGeneration()
    const resetEpoch = mailResetEpoch
    const busyKey = `claim:${mailKey}`
    const revision = get().listRevision
    if (get().actionBusyKey) return
    set({ actionBusyKey: busyKey, error: null })
    suppressMascotLootAlert(4_000)
    try {
      const response = await claimMailAttachments(mailKey)
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      set(state => applyClaim(state, response, revision))
      useGameStore.getState().setNotice(formatClaimedSummaryNotice(response.grantedAttachments))
    } catch (cause) {
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      recheckUnconfirmedChange(cause)
      const message = extractErrorMessage(cause, 'app.mail.claimFailed')
      set({ actionBusyKey: null, error: message })
      useGameStore.getState().setNotice(message)
    }
  },

  claimAllMails: async () => {
    const generation = getSessionGeneration()
    const resetEpoch = mailResetEpoch
    if (get().actionBusyKey) return
    const revision = get().listRevision
    set({ actionBusyKey: 'claim-all', error: null })
    suppressMascotLootAlert(4_000)
    try {
      const response = await claimAllMailAttachments()
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      set(state => applyClaim(state, response, revision))
      useGameStore.getState().setNotice(formatClaimedSummaryNotice(response.grantedAttachments))
    } catch (cause) {
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      recheckUnconfirmedChange(cause)
      const message = extractErrorMessage(cause, 'app.mail.claimFailed')
      set({ actionBusyKey: null, error: message })
      useGameStore.getState().setNotice(message)
    }
  },

  deleteOneMail: async mailKey => {
    const generation = getSessionGeneration()
    const resetEpoch = mailResetEpoch
    const stateSnapshot = get()
    if (stateSnapshot.actionBusyKey) return
    const target = stateSnapshot.detailsByKey[mailKey] ?? stateSnapshot.mails.find(m => m.mailKey === mailKey)
    if (target?.hasAttachments && !target.isClaimed) {
      useGameStore.getState().setNotice(getT()('app.mail.deleteBlockedUnclaimed'))
      return
    }

    set({ actionBusyKey: `delete:${mailKey}`, error: null })
    try {
      const response = await deleteMail(mailKey)
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      const deletedSet = new Set(response.deletedMailKeys)
      set(state => {
        const nextMails = state.mails.filter(item => !deletedSet.has(item.mailKey))
        const nextDetails = { ...state.detailsByKey }
        for (const key of deletedSet) delete nextDetails[key]
        const nextSelected = resolveRetainedSelection(state.selectedMailKey, nextMails, state.filter)
        return {
          ...receiptSummary(state, stateSnapshot.listRevision, response.summary),
          mails: nextMails,
          detailsByKey: nextDetails,
          selectedMailKey: nextSelected,
          actionBusyKey: null,
        }
      })
      useGameStore.getState().setNotice(getT()('app.mail.deleteSuccessNotice'))
    } catch (cause) {
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      recheckUnconfirmedChange(cause)
      const message = extractErrorMessage(cause, 'app.mail.deleteFailed')
      set({ actionBusyKey: null, error: message })
      useGameStore.getState().setNotice(message)
    }
  },

  deleteAllReadMails: async () => {
    const generation = getSessionGeneration()
    const resetEpoch = mailResetEpoch
    if (get().actionBusyKey) return
    const revision = get().listRevision
    set({ actionBusyKey: 'delete-read', error: null })
    try {
      const response = await deleteReadMails()
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      const deletedSet = new Set(response.deletedMailKeys)
      set(state => {
        const nextMails = state.mails.filter(item => !deletedSet.has(item.mailKey))
        const nextDetails = { ...state.detailsByKey }
        for (const key of deletedSet) delete nextDetails[key]
        const nextSelected = resolveRetainedSelection(state.selectedMailKey, nextMails, state.filter)
        return {
          ...receiptSummary(state, revision, response.summary),
          mails: nextMails,
          detailsByKey: nextDetails,
          selectedMailKey: nextSelected,
          actionBusyKey: null,
        }
      })
      const t = getT()
      const deletedCount = response.deletedMailKeys.length
      if (deletedCount === 0 && response.skippedUnclaimedCount > 0) {
        useGameStore.getState().setNotice(t('app.mail.deleteReadAllSkippedNotice', { skipped: response.skippedUnclaimedCount }))
      } else if (response.skippedUnclaimedCount > 0) {
        useGameStore.getState().setNotice(t('app.mail.deleteReadPartialNotice', { deleted: deletedCount, skipped: response.skippedUnclaimedCount }))
      } else if (deletedCount > 0) {
        useGameStore.getState().setNotice(t('app.mail.deleteReadSuccessNotice', { deleted: deletedCount }))
      } else {
        useGameStore.getState().setNotice(t('app.mail.deleteReadNoneNotice'))
      }
    } catch (cause) {
      if (generation !== getSessionGeneration() || resetEpoch !== mailResetEpoch) return
      recheckUnconfirmedChange(cause)
      const message = extractErrorMessage(cause, 'app.mail.deleteFailed')
      set({ actionBusyKey: null, error: message })
      useGameStore.getState().setNotice(message)
    }
  },

  reset: () => {
    activeList = null
    detailRequestSeq += 1
    mailResetEpoch += 1
    set({
      summary: EMPTY_MAIL_SUMMARY,
      listRevision: 0,
      mails: [],
      detailsByKey: {},
      selectedMailKey: null,
      filter: 'all',
      loadingList: false,
      loadingDetailKey: null,
      actionBusyKey: null,
      listLoaded: false,
      error: null,
    })
  },
}))
