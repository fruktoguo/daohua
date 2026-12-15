import { create } from 'zustand'
import { collectAccountSignals } from './accountSignals'
import { useAvatarStore } from '../game/avatarStore'
import { useGameStore } from '../game/gameStore'
import { useMailStore } from '../game/mailStore'
import { useCheckinStore } from '../game/checkinStore'
import { useForumStore } from '../game/forumStore'
import { useMarketStore } from '../game/marketStore'
import { useSimulatorStore } from '../game/simulator/simulatorStore'
import { useZongmenStore } from '../game/zongmenStore'
import { useDongfuStore } from '../game/dongfuStore'
import { gameLogService } from '../logging/gameLogService'
import { useLogUnreadStore } from '../logging/logUnreadStore'
import { useUiStore } from '../uiStore'
import { resetMascotLootSuppress } from '../mascot/mascotLootGuard'
import { requestJson, resolveApiErrorMessage } from './apiClient'
import { gameClient } from './gameClient'
import { getSessionGeneration, setSessionAccount, updateSessionDisplayName } from './sessionState'
import { chatStickerService } from '../game/chatStickerService'

/** 浏览器仅保存非敏感的账号显示信息；认证凭据永远由 HttpOnly Cookie 持有。 */
export interface StoredAccountInfo {
  accountId: string
  playerId: string
  account: string
  name: string
  /** 角色序号（服务端下发的玩家自增编号，旧缓存缺省为 0） */
  sequenceId?: number
  /** 最近登录时间（客户端 Date.now() 毫秒，仅供快捷列表排序） */
  lastLoginAt: number
}

/** 认证接口归一化响应（register/login/session 统一形态；message 为可展示的服务端错误文案） */
export interface AuthResponseDto {
  /** 认证是否成功 */
  success: boolean
  /** 账号 ID */
  accountId?: string
  /** 绑定的玩家 ID */
  playerId?: string
  /** 登录账号名 */
  account?: string
  /** 显示道号 */
  displayName?: string
  /** 角色序号（服务端自增编号） */
  sequenceId?: number
  /** 服务端返回的错误/提示文案 */
  message?: string
  /** 本次登录触发同设备单活限制而强制下线的账号列表 */
  evictedAccounts?: import('./protocol').EvictedDeviceAccountDto[] | null
}

interface ServerAuthDto {
  accountId: string
  playerId: string
  account: string
  displayName: string
  sequenceId?: number
  evictedAccounts?: import('./protocol').EvictedDeviceAccountDto[] | null
}

const CURRENT_ACCOUNT_KEY = 'daohua.account.v1'
const SAVED_ACCOUNTS_KEY = 'daohua.accounts.v1'

function isAccount(value: unknown): value is StoredAccountInfo {
  if (value === null || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return typeof row.accountId === 'string'
    && typeof row.playerId === 'string'
    && typeof row.account === 'string'
    && typeof row.name === 'string'
    && row.accountId.length > 0
    && row.playerId.length > 0
}

function loadJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(key) ?? 'null')
    return value as T
  } catch {
    return fallback
  }
}

function loadSavedAccounts(): StoredAccountInfo[] {
  const value = loadJson<unknown>(SAVED_ACCOUNTS_KEY, [])
  return Array.isArray(value) ? value.filter(isAccount) : []
}

function persistAccount(account: StoredAccountInfo | null): void {
  if (typeof window === 'undefined') return
  try {
    if (account) window.localStorage.setItem(CURRENT_ACCOUNT_KEY, JSON.stringify(account))
    else window.localStorage.removeItem(CURRENT_ACCOUNT_KEY)
  } catch {
    // 私密模式或存储配额不足时，认证仍由 HttpOnly Cookie 维持。
  }
}

function persistSavedAccounts(accounts: readonly StoredAccountInfo[]): void {
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(accounts)) } catch { /* 非关键显示缓存 */ }
}

function authSuccess(dto: ServerAuthDto): AuthResponseDto {
  return {
    success: true,
    accountId: dto.accountId,
    playerId: dto.playerId,
    account: dto.account,
    displayName: dto.displayName,
    sequenceId: dto.sequenceId,
    evictedAccounts: dto.evictedAccounts,
  }
}

const REGISTER_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
  INVALID_ACCOUNT: 'app.login.errorAccountFormat',
  INVALID_PASSWORD: 'app.login.errorPasswordLength',
  INVALID_DISPLAY_NAME: 'app.login.errorNameLength',
  INVALID_INVITATION_CODE: 'app.login.errorInvalidInvitationCode',
  INVITE_CODE_CONFLICT: 'app.login.errorRegisterFailed',
  DISPLAY_NAME_CONFLICT: 'app.login.errorDuplicateAccountOrName',
  DUPLICATE_ACCOUNT_OR_NAME: 'app.login.errorDuplicateAccountOrName',
  REGISTRATION_FAILED: 'app.login.errorRegisterFailed',
  ACCOUNT_DISABLED: 'app.login.errorAccountDisabled',
  ACCOUNT_RISK_REJECTED: 'app.login.errorRiskCheckFailed',
  INVALID_RISK_SIGNALS: 'app.login.errorRiskCheckFailed',
  RISK_SIGNAL_REQUIRED: 'app.login.errorRiskCheckFailed',
  HEADLESS_BROWSER_BLOCKED: 'app.login.errorRiskCheckFailed',
  DEVICE_ALREADY_REGISTERED: 'app.login.errorRiskCheckFailed',
  PERSON_ACCOUNT_LIMIT: 'app.login.errorRiskCheckFailed',
  RISK_SCORE_TOO_HIGH: 'app.login.errorRiskCheckFailed',
}

const LOGIN_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
  INVALID_CREDENTIALS: 'app.login.errorLoginFailed',
  ACCOUNT_DISABLED: 'app.login.errorAccountDisabled',
  ACCOUNT_RISK_REJECTED: 'app.login.errorRiskCheckFailed',
  INVALID_RISK_SIGNALS: 'app.login.errorRiskCheckFailed',
  RISK_SIGNAL_REQUIRED: 'app.login.errorRiskCheckFailed',
  HEADLESS_BROWSER_BLOCKED: 'app.login.errorRiskCheckFailed',
  DEVICE_ALREADY_REGISTERED: 'app.login.errorRiskCheckFailed',
  PERSON_ACCOUNT_LIMIT: 'app.login.errorRiskCheckFailed',
  RISK_SCORE_TOO_HIGH: 'app.login.errorRiskCheckFailed',
}

const CHANGE_PASSWORD_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
  INVALID_CREDENTIALS: 'app.password.errorWrongCurrent',
  INVALID_PASSWORD: 'app.login.errorPasswordLength',
  UNAUTHENTICATED: 'app.password.errorFailed',
  CHANGE_PASSWORD_FAILED: 'app.password.errorFailed',
}

const TAPTAP_LOGIN_ERROR_CODE_MAP: Readonly<Record<string, string>> = {
  TAPTAP_INVALID_CREDENTIALS: 'app.login.tapTapAuthFailed',
  TAPTAP_UNAUTHORIZED: 'app.login.tapTapAuthFailed',
  TAPTAP_OPENID_MISMATCH: 'app.login.tapTapAuthFailed',
  INVALID_OPENID: 'app.login.tapTapAuthFailed',
  TAPTAP_DUPLICATE: 'app.login.errorTapTapDuplicate',
  DISPLAY_NAME_CONFLICT: 'app.login.errorTapTapConflict',
  INVITE_CODE_CONFLICT: 'app.login.errorTapTapConflict',
  ACCOUNT_DISABLED: 'app.login.errorAccountDisabled',
  LOGIN_FAILED: 'app.login.tapTapAuthFailed',
  ACCOUNT_RISK_REJECTED: 'app.login.errorRiskCheckFailed',
  INVALID_RISK_SIGNALS: 'app.login.errorRiskCheckFailed',
  RISK_SIGNAL_REQUIRED: 'app.login.errorRiskCheckFailed',
  HEADLESS_BROWSER_BLOCKED: 'app.login.errorRiskCheckFailed',
  DEVICE_ALREADY_REGISTERED: 'app.login.errorRiskCheckFailed',
  PERSON_ACCOUNT_LIMIT: 'app.login.errorRiskCheckFailed',
  RISK_SCORE_TOO_HIGH: 'app.login.errorRiskCheckFailed',
}

/**
 * 将网页版 TapTap OAuth 回调 `?login_error=` 或接口返回的错误码映射为双语词典键。
 */
export function resolveTapTapLoginErrorKey(errorCode: string | null | undefined): string {
  const trimmed = typeof errorCode === 'string' ? errorCode.trim() : ''
  if (!trimmed) return 'app.login.tapTapAuthFailed'
  const lower = trimmed.toLowerCase()
  if (lower === 'taptap_canceled' || lower === 'taptap_cancelled') {
    return 'app.login.tapTapCanceled'
  }
  return (
    TAPTAP_LOGIN_ERROR_CODE_MAP[trimmed]
    ?? TAPTAP_LOGIN_ERROR_CODE_MAP[trimmed.toUpperCase()]
    ?? 'app.login.tapTapAuthFailed'
  )
}

/** 认证失败归一化；TypeError 为 fetch 层网络故障（无可展示文案），其余异常按结构化错误码做多语言解析 */
function authFailure(
  error: unknown,
  codeKeyMap: Readonly<Record<string, string>>,
  fallbackKey: string,
): AuthResponseDto {
  if (error instanceof TypeError) return { success: false, message: undefined }
  return { success: false, message: resolveApiErrorMessage(error, codeKeyMap, fallbackKey) }
}

/** 注册账号并建立会话（HttpOnly Cookie 由服务端下发）；UI 层按返回 message 展示错误 */
async function requestRegister(account: string, password: string, displayName?: string, invitationCode?: string): Promise<AuthResponseDto> {
  try {
    const signals = await collectAccountSignals()
    const dto = await requestJson<ServerAuthDto>('/api/v1/auth/register', {
      method: 'POST',
      body: JSON.stringify({ account: account.trim(), password, displayName: displayName?.trim() || null, invitationCode: invitationCode?.trim() || null, riskSignals: signals }),
    })
    return authSuccess(dto)
  } catch (error) {
    return authFailure(error, REGISTER_ERROR_CODE_MAP, 'app.login.errorRegisterFailed')
  }
}

/** 账号密码登录；成功即由服务端写入会话 Cookie */
async function requestLogin(account: string, password: string): Promise<AuthResponseDto> {
  try {
    const signals = await collectAccountSignals()
    const dto = await requestJson<ServerAuthDto>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ account: account.trim(), password, riskSignals: signals }),
    })
    return authSuccess(dto)
  } catch (error) {
    return authFailure(error, LOGIN_ERROR_CODE_MAP, 'app.login.errorLoginFailed')
  }
}

/** 修改当前账号登录密码；账号身份由会话 Cookie 承载，成功返回 204。服务端会吊销其他设备会话。 */
export async function requestChangePassword(currentPassword: string, newPassword: string): Promise<AuthResponseDto> {
  const generation = getSessionGeneration()
  return serializeAuth(async () => {
    if (generation !== getSessionGeneration()) return { success: false }
    try {
      await requestJson('/api/v1/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      return { success: true }
    } catch (error) {
      return authFailure(error, CHANGE_PASSWORD_ERROR_CODE_MAP, 'app.password.errorFailed')
    }
  })
}

/** 用现有会话 Cookie 探测登录态（启动时静默调用，不带任何凭据参数） */
async function requestSession(): Promise<AuthResponseDto> {
  try {
    const dto = await requestJson<ServerAuthDto>('/api/v1/auth/session')
    return authSuccess(dto)
  } catch {
    return { success: false }
  }
}

/** 账号会话状态 Store 契约 */
interface AccountStore {
  /** 当前登录账号的本地显示信息（null 表示未登录） */
  currentAccount: StoredAccountInfo | null
  /** 本机曾登录过的账号列表（供登录页快捷切换，按最近登录排序） */
  savedAccounts: StoredAccountInfo[]
  /** 启动时的会话探测是否已完成（App 据此决定是否展示登录页而非加载页） */
  sessionChecked: boolean
  logoutState: 'idle' | 'pending' | 'failed'
  /** 登录并同步会话状态；成功后立即触发 gameClient 连接 */
  loginWithAuth: (account: string, password: string) => Promise<AuthResponseDto>
  /** 注册并登录；成功后立即触发 gameClient 连接 */
  registerWithAuth: (account: string, password: string, displayName?: string, invitationCode?: string) => Promise<AuthResponseDto>
  /** TapTap 原生 SDK 授权登录：同步会话状态并建立游戏连接 */
  loginWithNativeTapTap: (data: {
    openId: string
    name?: string
    unionId?: string
    kid?: string
    macKey?: string
  }) => Promise<AuthResponseDto>
  /** 启动时用 Cookie 恢复会话；返回是否恢复成功 */
  restoreSession: () => Promise<boolean>
  /** 登出：通知服务端注销、清空本地账号态、断开游戏连接并重置游戏 Store */
  logout: () => Promise<boolean>
  /** 从快捷账号列表中移除指定账号 */
  removeSavedAccount: (account: string) => void
  /** 更新当前账号道号显示名（本地缓存与会话态同步刷新） */
  updateDisplayName: (newName: string) => void
}

function accountFromResponse(response: AuthResponseDto): StoredAccountInfo {
  if (!response.accountId || !response.playerId || !response.account) throw new Error('认证响应缺少身份字段。')
  return {
    accountId: response.accountId,
    playerId: response.playerId,
    account: response.account,
    name: response.displayName || response.account,
    sequenceId: response.sequenceId ?? 0,
    lastLoginAt: Date.now(),
  }
}

function rememberAccount(account: StoredAccountInfo, existing: readonly StoredAccountInfo[]): StoredAccountInfo[] {
  const result = [account, ...existing.filter(item => item.account !== account.account)]
  persistAccount(account)
  persistSavedAccounts(result)
  return result
}

// 认证入口与登出共用一条队列，前一请求结束才允许下一次写 Cookie。
let authTail: Promise<unknown> = Promise.resolve()
let logoutInFlight: Promise<boolean> | null = null

function serializeAuth<T>(operation: () => Promise<T>): Promise<T> {
  const result = authTail.then(operation)
  authTail = result.catch(() => undefined)
  return result
}

function activateSession(info: StoredAccountInfo | null): void {
  setSessionAccount(info)
  gameClient.dispose()
  if (info) gameLogService.activate(info.playerId)
  else gameLogService.reset()
  const ui = useUiStore.getState()
  ui.setMailOpen(false)
  ui.setCheckinModalOpen(false)
  ui.setHelpModalOpen(false)
  ui.setLoadoutEditorDraft(null)
  ui.closeAwakenResult()
  ui.closeItemCodex()
  ui.setSimulatorOpen(false)
  ui.setIdleModeOpen(false)
  ui.setHelpPromptOpen(false)
  ui.setTutorialOverlayActive(false)
  ui.setTutorialMapFocusNodeId(null)
  ui.setMapFocusNodeId(null)
  ui.setExplorationFocusNodeId(null)
  ui.setGuideFocusPostId(null)
  ui.clearInventoryFocus()
  resetMascotLootSuppress()
  ui.clearEvictedDeviceAccounts()
  useMailStore.getState().reset()
  useCheckinStore.getState().reset()
  useForumStore.getState().reset()
  useZongmenStore.getState().reset()
  useDongfuStore.getState().reset()
  useSimulatorStore.getState().resetSession()
  useAvatarStore.getState().reset(true)
  const market = useMarketStore.getState()
  market.setSelectedItemId(null)
  market.setActiveTab('browse')
  market.setNpcOfferBadgeCount(0)
  market.resetTrackedOrders()
  market.resetFilters()
  useGameStore.getState().resetGameStore()
  // 不等 App 刷新才切换收藏归属，同角色重登也断开旧任务。
  chatStickerService.setActivePlayer(info?.playerId ?? null)
}

function applyAuthResponse(response: AuthResponseDto): AuthResponseDto {
  if (!response.success) return response
  const info = accountFromResponse(response)
  activateSession(info)
  if (Array.isArray(response.evictedAccounts) && response.evictedAccounts.length > 0) {
    useUiStore.getState().setEvictedDeviceAccounts(response.evictedAccounts)
  }
  useAccountStore.setState({
    currentAccount: info,
    savedAccounts: rememberAccount(info, useAccountStore.getState().savedAccounts),
    sessionChecked: true,
    logoutState: 'idle',
  })
  gameClient.connect()
  return response
}

function authenticate(
  request: () => Promise<AuthResponseDto>,
  codeKeyMap: Readonly<Record<string, string>> = LOGIN_ERROR_CODE_MAP,
  fallbackKey = 'app.login.errorLoginFailed',
): Promise<AuthResponseDto> {
  return serializeAuth(async () => {
    if (useAccountStore.getState().currentAccount) {
      activateSession(null)
      persistAccount(null)
      useAccountStore.setState({ currentAccount: null })
    }
    try {
      return applyAuthResponse(await request())
    } catch (error) {
      return authFailure(error, codeKeyMap, fallbackKey)
    }
  })
}

/** 账号会话全局 Store（登录态、快捷账号列表、会话探测） */
export const useAccountStore = create<AccountStore>((set, get) => ({
  currentAccount: null,
  savedAccounts: loadSavedAccounts(),
  sessionChecked: false,
  logoutState: 'idle',

  loginWithAuth: (account, password) => authenticate(() => requestLogin(account, password)),
  registerWithAuth: (account, password, displayName, invitationCode) =>
    authenticate(() => requestRegister(account, password, displayName, invitationCode), REGISTER_ERROR_CODE_MAP, 'app.login.errorRegisterFailed'),
  loginWithNativeTapTap: data => authenticate(
    async () => {
      const riskSignals = await collectAccountSignals()
      return requestJson<AuthResponseDto>('/api/v1/auth/taptap/native-login', {
        method: 'POST',
        body: JSON.stringify({ ...data, riskSignals }),
      })
    },
    TAPTAP_LOGIN_ERROR_CODE_MAP,
    'app.login.tapTapAuthFailed',
  ),

  restoreSession: () => serializeAuth(async () => {
    if (get().sessionChecked) return get().currentAccount !== null
    try {
      if (applyAuthResponse(await requestSession()).success) return true
    } catch {
      // 不完整的恢复响应不能建立本地会话。
    }
    activateSession(null)
    persistAccount(null)
    set({ currentAccount: null, sessionChecked: true })
    return false
  }),

  logout: () => {
    if (logoutInFlight) return logoutInFlight
    const operation = serializeAuth(async () => {
      activateSession(null)
      persistAccount(null)
      set({ currentAccount: null, sessionChecked: true, logoutState: 'pending' })
      try {
        await requestJson('/api/v1/auth/logout', { method: 'POST' })
        set({ logoutState: 'idle' })
        return true
      } catch {
        set({ logoutState: 'failed' })
        return false
      }
    })
    logoutInFlight = operation.finally(() => { logoutInFlight = null })
    return logoutInFlight
  },

  removeSavedAccount: account => {
    const updated = get().savedAccounts.filter(item => item.account !== account.trim())
    persistSavedAccounts(updated)
    set({ savedAccounts: updated })
  },

  updateDisplayName: name => {
    const current = get().currentAccount
    if (!current) return
    const updatedCurrent = { ...current, name: name.trim() }
    const updatedSaved = get().savedAccounts.map(item => item.account === current.account ? updatedCurrent : item)
    persistAccount(updatedCurrent)
    persistSavedAccounts(updatedSaved)
    updateSessionDisplayName(updatedCurrent.name)
    set({ currentAccount: updatedCurrent, savedAccounts: updatedSaved })
  },
}))

/** 读取当前登录账号（供网络层握手等非 React 路径使用） */
export function getStoredAccount(): StoredAccountInfo | null {
  return useAccountStore.getState().currentAccount
}

/** 清空当前账号并登出（语义等同 logout） */
export function clearStoredAccount(): void {
  void useAccountStore.getState().logout()
}

/** 清理本应用浏览器缓存；不触碰服务端资产和会话以外的站点数据。 */
export function resetAllLocalData(): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(CURRENT_ACCOUNT_KEY)
      window.localStorage.removeItem(SAVED_ACCOUNTS_KEY)
    } catch { /* 非关键显示缓存 */ }
  }
  activateSession(null)
  useLogUnreadStore.getState().resetAll()
  useAvatarStore.getState().reset(true)
  useAccountStore.setState({ currentAccount: null, savedAccounts: [], sessionChecked: true, logoutState: 'idle' })
}


export function requestBindTapTap(code: string, state: string, redirectUri?: string): Promise<{ success: boolean; openId: string; name: string }> {
  return requestJson('/api/v1/auth/taptap/bind', {
    method: 'POST',
    body: JSON.stringify({ code, state, ...(redirectUri ? { redirectUri } : {}) }),
  })
}
