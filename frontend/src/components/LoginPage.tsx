import { memo, useState, useEffect, useRef } from 'react'
import { isExternalLocaleActive } from '../game/entityNames'
import { resolveTapTapLoginErrorKey, useAccountStore } from '../network/account'
import { getApiUrl } from '../network/apiUrl'
import { useT } from '../i18n'
import { isImeComposingKeyEvent } from './Modal'

/** 登录注册页 Props */
interface LoginPageProps {
  /** 登录/注册成功后的回调 */
  onLoggedIn?: () => void
}

/** 认证模式：登录或注册 */
type AuthMode = 'login' | 'register'

/** 账号字符格式校验规则（服务端登录键只允许 ASCII 字母、数字与下划线） */
const ACCOUNT_REGEX = /^[a-zA-Z0-9_]+$/
/** 道号字符格式校验规则 */
const NAME_REGEX = /^[\u4e00-\u9fa5a-zA-Z0-9_]+$/

/** 随机修仙道号词库 */
const RANDOM_DAO_NAMES = [
  '太玄真君', '凌霄散人', '紫府剑仙', '青云修士', '落霞真人',
  '忘忧居士', '丹阳道者', '清虚道君', '九天玄圣', '南华羽士',
  '灵源真人', '玉鼎道尊', '逍遥剑客', '天枢散人', '玄霄上人',
  '云水行者', '纯阳剑修', '妙法散人', '寒霄道人', '乾元真仙',
]

/** 外语环境纯 ASCII 修仙风格随机道号词根（词根 <= 10 字母，拼 2 位数字总长 7..12 位，严格符合 NAME_REGEX） */
export const RANDOM_DAO_NAMES_EN = [
  'Taixuan', 'Lingxiao', 'ZifuSword', 'Qingyun', 'Luoxia',
  'Wangyou', 'Danyang', 'Qingxu', 'Jiutian', 'Nanhua',
  'Lingyuan', 'Yuding', 'Xiaoyao', 'Tianshu', 'Xuanxiao',
  'Yunshui', 'Chunyang', 'Miaofa', 'Hanxiao', 'Qianyuan',
] as const

/** 按当前语言生成符合 NAME_REGEX 与 2..12 长度上限的随机修仙道号 */
export function generateRandomDaoName(
  externalLocale = isExternalLocaleActive(),
  rng: () => number = Math.random,
): string {
  const pool = externalLocale ? RANDOM_DAO_NAMES_EN : RANDOM_DAO_NAMES
  const picked = pool[Math.min(pool.length - 1, Math.max(0, Math.floor(rng() * pool.length)))]
  const suffix = Math.min(99, Math.max(10, Math.floor(rng() * 90 + 10)))
  return `${picked}${suffix}`
}

/**
 * 账号登录与注册认证主页面组件 (LoginPage)
 *
 * 功能与交互特性：
 * 1. 登录模式：展示已记住的本机本地账号列表（支持点击快捷选择与删除），并提供账号密码表单提交；
 * 2. 注册模式：支持账号、修仙道号（支持一键随机起名）、密码及确认密码校验；
 * 3. 严格的前端格式校验与错误提示，并连接底层 account 鉴权仓库 (useAccountStore)。
 */
/** 从当前 URL 查询串读取邀请码（?invite=<code>）；无参数或非法值返回空串。 */
function readInviteCodeFromLocation(): string {
  const code = new URLSearchParams(window.location.search).get('invite')
  return code?.trim() ?? ''
}

/** 桥接回调只属于当前这次授权。完成、启动失败或页面卸载后都不能再消费它。 */
export function beginNativeTapTapLogin(onResult: (result: TapTapNativeLoginResult) => void): (() => void) | null {
  const bridge = window.DaoHuaNative
  if (!bridge?.hasNativeTapTapLogin?.()) return null
  if (typeof bridge.startNativeTapTapLogin !== 'function') throw new Error('缺少原生授权入口')
  const release = () => {
    if (window.onTapTapNativeLogin === complete) delete window.onTapTapNativeLogin
  }
  const complete = (result: TapTapNativeLoginResult) => {
    if (window.onTapTapNativeLogin !== complete) return
    release()
    onResult(result)
  }
  window.onTapTapNativeLogin = complete
  try {
    bridge.startNativeTapTapLogin()
    return release
  } catch (error) {
    release()
    throw error
  }
}

export const LoginPage = memo(function LoginPage({ onLoggedIn }: LoginPageProps): React.JSX.Element {
  const t = useT()
  // 邀请链接进入时自动切到注册页并预填邀请码（仍可手动修改）。
  const initialInviteCode = useState(readInviteCodeFromLocation)[0]
  const [mode, setMode] = useState<AuthMode>(initialInviteCode ? 'register' : 'login')
  const logoutState = useAccountStore(state => state.logoutState)
  const logoutPending = logoutState === 'pending'
  const savedAccounts = useAccountStore(state => state.savedAccounts)
  const loginWithAuth = useAccountStore(state => state.loginWithAuth)
  const registerWithAuth = useAccountStore(state => state.registerWithAuth)
  const removeAccountAction = useAccountStore(state => state.removeSavedAccount)

  // 登录表单状态
  const [loginAccount, setLoginAccount] = useState('')
  const [loginPassword, setLoginPassword] = useState('')

  // 注册表单状态
  const [regAccount, setRegAccount] = useState('')
  const [regCharName, setRegCharName] = useState('')
  const [regPassword, setRegPassword] = useState('')
  const [regConfirmPassword, setRegConfirmPassword] = useState('')
  const [regInviteCode, setRegInviteCode] = useState(initialInviteCode)

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const releaseNative = useRef<(() => void) | null>(null)
  useEffect(() => () => releaseNative.current?.(), [])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    if (params.get('login_success') === 'taptap') {
      window.history.replaceState({}, document.title, window.location.pathname)
      onLoggedIn?.()
    } else if (params.get('login_error')) {
      const errCode = params.get('login_error')
      window.history.replaceState({}, document.title, window.location.pathname)
      setError(t(resolveTapTapLoginErrorKey(errCode)))
    }
  }, [onLoggedIn, t])

  const handleTapTapLogin = async () => {
    if (logoutPending || loading) return
    setLoading(true)
    setError(null)

    try {
      releaseNative.current = beginNativeTapTapLogin(async result => {
        if (!result || !result.success || !result.openId) {
          setLoading(false)
          if (result?.error !== 'canceled') {
            setError(t('app.login.tapTapLaunchFailed'))
          }
          return
        }
        try {
          const res = await useAccountStore.getState().loginWithNativeTapTap({
            openId: result.openId,
            name: result.name,
            unionId: result.unionId,
            kid: result.kid,
            macKey: result.macKey,
          })
          if (!res.success) {
            setError(res.message || t('app.login.tapTapLaunchFailed'))
            setLoading(false)
            return
          }
          setLoading(false)
          onLoggedIn?.()
        } catch {
          setError(t('app.login.tapTapLaunchFailed'))
          setLoading(false)
        }
      })
      if (releaseNative.current) return

      // 普通浏览器走网页授权。声明原生支持但启动失败时直接提示重试。
      const res = await fetch(getApiUrl('/api/v1/auth/taptap/url'), { credentials: 'include', signal: AbortSignal.timeout(10_000) })
      if (!res.ok) throw new Error('Failed to get TapTap auth url')
      const data = await res.json()
      if (data?.url) {
        window.location.href = data.url
        return
      }
      throw new Error('Empty TapTap auth url')
    } catch {
      setError(t('app.login.tapTapLaunchFailed'))
      setLoading(false)
    }
  }

  const handleSelectSaved = (account: string) => {
    if (account !== loginAccount) setLoginPassword('')
    setLoginAccount(account)
    setError(null)
    const pwdInput = document.getElementById('login-pwd-input')
    pwdInput?.focus()
  }

  const handleRemoveSaved = (e: React.MouseEvent, account: string) => {
    e.stopPropagation()
    if (account === loginAccount) {
      setLoginAccount('')
      setLoginPassword('')
    }
    removeAccountAction(account)
  }

  const handleRandomName = () => {
    setRegCharName(generateRandomDaoName())
    setError(null)
  }

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (logoutPending || loading) return
    const cleanAcc = loginAccount.trim()
    if (!cleanAcc) {
      setError(t('app.login.errorEmptyAccount'))
      return
    }
    if (!loginPassword) {
      setError(t('app.login.errorEmptyPassword'))
      return
    }

    setLoading(true)
    setError(null)
    try {
      const res = await loginWithAuth(cleanAcc, loginPassword)
      if (!res.success) {
        setError(res.message || t('app.login.errorLoginFailed'))
      } else {
        onLoggedIn?.()
      }
    } catch {
      setError(t('app.login.errorNetworkFailed'))
    } finally {
      setLoading(false)
    }
  }

  const handleRegisterSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (logoutPending || loading) return
    const cleanAcc = regAccount.trim()
    const cleanName = (regCharName || cleanAcc).trim()

    if (!cleanAcc) {
      setError(t('app.login.errorEmptyAccount'))
      return
    }
    if (cleanAcc.length < 3 || cleanAcc.length > 32) {
      setError(t('app.login.errorAccountLength'))
      return
    }
    if (!ACCOUNT_REGEX.test(cleanAcc)) {
      setError(t('app.login.errorAccountFormat'))
      return
    }
    if (cleanName.length < 1 || cleanName.length > 64) {
      setError(t('app.login.errorNameLength'))
      return
    }
    if (!NAME_REGEX.test(cleanName)) {
      setError(t('app.login.errorNameFormat'))
      return
    }
    if (!regPassword || regPassword.length < 6 || regPassword.length > 24) {
      setError(t('app.login.errorPasswordLength'))
      return
    }
    if (regPassword !== regConfirmPassword) {
      setError(t('app.login.errorPasswordMismatch'))
      return
    }

    setLoading(true)
    setError(null)
    try {
      const res = await registerWithAuth(cleanAcc, regPassword, cleanName, regInviteCode.trim() || undefined)
      if (!res.success) {
        setError(res.message || t('app.login.errorRegisterFailed'))
      } else {
        onLoggedIn?.()
      }
    } catch {
      setError(t('app.login.errorNetworkFailed'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="login-screen">
      <div className="motes" aria-hidden="true">
        <i /><i /><i /><i /><i /><i />
      </div>
      <div className="login-card panel">
        <div className="login-badge-aura" aria-hidden="true">
          <span className="login-yin-yang" />
        </div>
        <h1 className="login-title">{t('app.login.gameTitle')}</h1>
        <p className="login-subtitle">{t('app.login.subtitle')}</p>

        {logoutPending && <p role="status">{t('app.login.logoutPending')}</p>}
        {logoutState === 'failed' && (
          <div className="login-error-msg" role="alert">
            {t('app.login.logoutFailed')}{' '}
            <button type="button" disabled={loading} onClick={() => void useAccountStore.getState().logout()}>{t('app.settings.logoutBtn')}</button>
          </div>
        )}

        <div className="auth-tab-bar" role="tablist" aria-label={t('app.login.tabBarAria')}>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`auth-tab-btn${mode === 'login' ? ' active' : ''}`}
            onClick={() => {
              setMode('login')
              setError(null)
            }}
          >
            {t('app.login.tabLogin')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`auth-tab-btn${mode === 'register' ? ' active' : ''}`}
            onClick={() => {
              setMode('register')
              setError(null)
            }}
          >
            {t('app.login.tabRegister')}
          </button>
        </div>

        {mode === 'login' && (
          <div className="auth-content auth-content--login">
            <div className="taptap-login-banner">
              <button
                type="button"
                className="taptap-auth-btn"
                onClick={handleTapTapLogin}
                disabled={loading || logoutPending}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '8px',
                  backgroundColor: '#00c7b3',
                  color: '#070604',
                  fontWeight: 600,
                  fontSize: '15px',
                  borderRadius: '6px',
                  padding: '11px 16px',
                  border: '1px solid rgba(0, 199, 179, 0.4)',
                  cursor: loading ? 'not-allowed' : 'pointer',
                  boxShadow: '0 2px 10px rgba(0, 199, 179, 0.3)',
                  transition: 'all 0.2s ease',
                }}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 14.5v-9l7 4.5-7 4.5z"/>
                </svg>
                <span>{t('app.login.tapTapLoginBtn')}</span>
              </button>
              <div className="auth-divider">
                <span>{t('app.login.orAccountPasswordDivider')}</span>
              </div>
            </div>
            {savedAccounts.length > 0 && (
              <div className="saved-accounts-section">
                <div className="saved-accounts-label">{t('app.login.savedAccountsLabel')}</div>
                <div className="saved-accounts-list">
                  {savedAccounts.map(item => (
                    <div
                      key={item.account}
                      className={`saved-account-chip${loginAccount === item.account ? ' selected' : ''}`}
                      onClick={() => handleSelectSaved(item.account)}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget || isImeComposingKeyEvent(e.nativeEvent)) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          handleSelectSaved(item.account)
                        }
                      }}
                      role="button"
                      tabIndex={0}
                    >
                      <div className="saved-account-info">
                        <strong className="saved-account-name">{item.name}</strong>
                        <span className="saved-account-id">{t('app.login.accountPrefix', { account: item.account })}</span>
                      </div>
                      <button
                        aria-label={`${t('app.login.removeSavedTitle')} ${item.account}`}
                        type="button"
                        className="saved-account-remove"
                        onClick={e => handleRemoveSaved(e, item.account)}
                        title={t('app.login.removeSavedTitle')}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
                <div className="auth-divider"><span>{t('app.login.manualInputDivider')}</span></div>
              </div>
            )}

            <form onSubmit={handleLoginSubmit} className="login-form">
              <div className="login-field">
                <label htmlFor="login-acc-input" className="login-label">
                  {t('app.login.loginAccountLabel')}
                </label>
                <input
                  id="login-acc-input"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="login-input"
                  type="text"
                  placeholder={t('app.login.loginAccountPlaceholder')}
                  value={loginAccount}
                  onChange={e => {
                    setLoginAccount(e.target.value)
                    setError(null)
                  }}
                  autoFocus
                />
              </div>

              <div className="login-field">
                <label htmlFor="login-pwd-input" className="login-label">
                  {t('app.login.loginPasswordLabel')}
                </label>
                <input
                  id="login-pwd-input"
                  autoComplete="current-password"
                  className="login-input"
                  type="password"
                  placeholder={t('app.login.loginPasswordPlaceholder')}
                  value={loginPassword}
                  onChange={e => {
                    setLoginPassword(e.target.value)
                    setError(null)
                  }}
                />
              </div>

              {error && <div className="login-error-msg" role="alert">{error}</div>}

              <button type="submit" className="login-submit-btn" disabled={loading || logoutPending}>
                {loading ? t('app.login.loginLoading') : t('app.login.loginBtn')}
              </button>
            </form>
          </div>
        )}

        {mode === 'register' && (
          <div className="auth-content auth-content--register">
            <form onSubmit={handleRegisterSubmit} className="login-form">
              <div className="login-field">
                <label htmlFor="reg-acc-input" className="login-label">
                  {t('app.login.regAccountLabel')}
                </label>
                <input
                  id="reg-acc-input"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="login-input"
                  type="text"
                  placeholder={t('app.login.regAccountPlaceholder')}
                  value={regAccount}
                  onChange={e => {
                    setRegAccount(e.target.value)
                    setError(null)
                  }}
                  autoFocus
                />
              </div>

              <div className="login-field">
                <div className="login-label-row">
                  <label htmlFor="reg-char-input" className="login-label">
                    {t('app.login.regCharNameLabel')}
                  </label>
                  <button
                    type="button"
                    className="random-name-btn"
                    onClick={handleRandomName}
                    title={t('app.login.randomNameTitle')}
                  >
                    {t('app.login.randomNameBtn')}
                  </button>
                </div>
                <input
                  id="reg-char-input"
                  autoComplete="nickname"
                  className="login-input"
                  type="text"
                  maxLength={64}
                  placeholder={t('app.login.regCharNamePlaceholder')}
                  value={regCharName}
                  onChange={e => {
                    setRegCharName(e.target.value)
                    setError(null)
                  }}
                />
              </div>

              <div className="login-field">
                <label htmlFor="reg-pwd-input" className="login-label">
                  {t('app.login.regPasswordLabel')}
                </label>
                <input
                  id="reg-pwd-input"
                  autoComplete="new-password"
                  className="login-input"
                  type="password"
                  minLength={6}
                  maxLength={24}
                  placeholder={t('app.login.regPasswordPlaceholder')}
                  value={regPassword}
                  onChange={e => {
                    setRegPassword(e.target.value)
                    setError(null)
                  }}
                />
              </div>

              <div className="login-field">
                <label htmlFor="reg-confirm-pwd-input" className="login-label">
                  {t('app.login.regConfirmPasswordLabel')}
                </label>
                <input
                  id="reg-confirm-pwd-input"
                  autoComplete="new-password"
                  className="login-input"
                  type="password"
                  minLength={6}
                  maxLength={24}
                  placeholder={t('app.login.regConfirmPasswordPlaceholder')}
                  value={regConfirmPassword}
                  onChange={e => {
                    setRegConfirmPassword(e.target.value)
                    setError(null)
                  }}
                />
              </div>

              <div className="login-field">
                <label htmlFor="reg-invite-input" className="login-label">
                  {t('app.login.regInviteLabel')}
                </label>
                <input
                  id="reg-invite-input"
                  className="login-input"
                  type="text"
                  maxLength={16}
                  placeholder={t('app.login.regInvitePlaceholder')}
                  value={regInviteCode}
                  onChange={e => {
                    setRegInviteCode(e.target.value)
                    setError(null)
                  }}
                />
              </div>

              {error && <div className="login-error-msg" role="alert">{error}</div>}

              <button type="submit" className="login-submit-btn" disabled={loading || logoutPending}>
                {loading ? t('app.login.registerLoading') : t('app.login.registerBtn')}
              </button>
            </form>
          </div>
        )}

      </div>
    </div>
  )
})
