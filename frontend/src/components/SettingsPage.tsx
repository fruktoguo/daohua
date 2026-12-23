import '../styles/guide.css'
import { copyTextToClipboard } from '../utils/clipboard'
import { memo, useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ConfirmDialog } from './ConfirmDialog'
import { Icon } from './Icon'
import { ItemIcon, ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { RenameModal } from './RenameModal'
import { ChangePasswordModal } from './ChangePasswordModal'
import { formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { findEquipmentInCatalog, findItemInCatalog, resolveCatalogItemMetadata } from '../game/ids'
import { redeemGiftCode, resolveApiErrorMessage } from '../network/apiClient'
import { gameClient } from '../network/gameClient'
import { getSessionGeneration } from '../network/sessionState'
import type { RedeemCodeResponseDto, RedeemRewardDto } from '../network/protocol'
import { LOCALES, resolveLocaleDisplayName, useI18nStore, useT } from '../i18n'
import { AVATAR_OPTIONS, getPlayerAvatarSrc, normalizePlayerAvatarId, useAvatarStore, type AvatarOption } from '../game/avatarStore'
import { useCheckinStore } from '../game/checkinStore'
import { useThemeStore } from '../game/themeStore'
import { useMascotStore } from '../mascot/mascotStore'
import { useUiStore } from '../uiStore'
import { TUTORIAL_DONE } from '../tutorial/steps'
import { resetFloatingHints } from './FloatingHint'
import { CLIENT_DISPLAY_VERSION, CLIENT_VERSION } from '../network/versionManager'
import {
  OFFICIAL_QQ_GROUP,
  GITHUB_REPO_URL,
  GITHUB_LATEST_APK_DOWNLOAD_URL,
  resolveQqGroupLink,
  openProtocolUrl,
} from './TopbarCommunityLinks'
import { useMountedTimeout } from '../hooks/useMountedTimeout'


/** 设置页面分类（账号、显示偏好、隐私、形象、引导、关于） */
type SettingsTab = 'account' | 'display' | 'privacy' | 'avatar' | 'tutorial' | 'about'

/** 设置分类导航配置：顺序即左栏展示顺序 */
const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; labelKey: 'tabAccount' | 'tabDisplay' | 'tabPrivacy' | 'tabAvatar' | 'tabTutorial' | 'tabAbout' }> = [
  { id: 'account', labelKey: 'tabAccount' },
  { id: 'display', labelKey: 'tabDisplay' },
  { id: 'privacy', labelKey: 'tabPrivacy' },
  { id: 'avatar', labelKey: 'tabAvatar' },
  { id: 'tutorial', labelKey: 'tabTutorial' },
  { id: 'about', labelKey: 'tabAbout' },
]

/** 左栏分类小图标（22px 格内 13px 描边矢量，与全局 Icon 同风格） */
const SETTINGS_NAV_ICONS: Record<SettingsTab, React.JSX.Element> = {
  account: (
    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <circle cx="12" cy="8" r="3.4" />
      <path d="M5.5 19.5c1.3-3.6 3.9-5.3 6.5-5.3s5.2 1.7 6.5 5.3" />
    </svg>
  ),
  display: (
    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <rect x="3.5" y="5" width="17" height="11.5" rx="1.5" />
      <path d="M9.5 20h5M12 16.5V20" />
    </svg>
  ),
  privacy: (
    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <rect x="5" y="10.5" width="14" height="9.5" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </svg>
  ),
  avatar: (
    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <rect x="5" y="3.5" width="14" height="17" rx="1.5" />
      <circle cx="12" cy="9.5" r="2.4" />
      <path d="M7.8 17.2c.9-2.5 2.5-3.7 4.2-3.7s3.3 1.2 4.2 3.7" />
    </svg>
  ),
  tutorial: (
    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <path d="M4.5 5.5A2 2 0 0 1 6.5 3.5h11a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-11a2 2 0 0 1-2-2z" />
      <path d="M9 8.5h6M9 12h6M9 15.5h3.5" />
    </svg>
  ),
  about: (
    <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 16v-4M12 8h.01" />
    </svg>
  ),
}
/** 格式化绝对时间戳为 YYYY-MM-DD HH:mm:ss 字符串 */
function formatDateTime(unixSeconds: number, fallbackText: string): string {
  if (!unixSeconds || unixSeconds <= 0) return fallbackText
  const date = new Date(unixSeconds * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const y = date.getFullYear()
  const m = pad(date.getMonth() + 1)
  const d = pad(date.getDate())
  const hh = pad(date.getHours())
  const mm = pad(date.getMinutes())
  const ss = pad(date.getSeconds())
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}`
}

/** 格式化改名冷却时间文案（时/分/秒） */
function formatCooldown(seconds: number, t: (key: string, params?: Record<string, string | number>) => string): string {
  if (seconds <= 0) return ''
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  if (h > 0) {
    return t('app.settings.timeHoursMinutes', { h, m })
  }
  if (m > 0) {
    return t('app.settings.timeMinutesSeconds', { m, s })
  }
  return t('app.settings.timeSeconds', { s })
}

/** 兑换码所获奖励紧凑展示卡：强制显式透传 itemId 与强化等级，复用 ItemTooltipTarget + ItemTile。 */
const RedeemRewardCard = memo(function RedeemRewardCard({
  reward,
}: {
  reward: RedeemRewardDto
}): React.JSX.Element {
  const t = useT()
  const itemsCatalog = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)
  const itemDef = findItemInCatalog(itemsCatalog, reward.itemId) ?? null
  const equipmentDef = findEquipmentInCatalog(equipmentCatalog, reward.itemId) ?? null
  const meta = resolveCatalogItemMetadata(reward.itemId, {
    itemDefinition: itemDef,
    equipmentDefinition: equipmentDef,
    t,
  })
  const enhancementLevel = reward.enhancementLevel ?? 0
  const formattedQty = formatNumber(reward.quantity, { showDecimals: false })
  const displayLabel = enhancementLevel > 0 ? `${meta.label} +${enhancementLevel}` : meta.label

  return (
    <div className="redeem-reward-card">
      <ItemTooltipTarget
        amount={reward.quantity}
        className="redeem-reward-anchor"
        definition={itemDef ?? undefined}
        enhancementLevel={enhancementLevel}
        equipmentDefinition={equipmentDef ?? undefined}
        itemId={reward.itemId}
      >
        <ItemTile
          amount={reward.quantity}
          category={meta.category}
          className="redeem-reward-tile"
          enhancementLevel={enhancementLevel}
          itemId={reward.itemId}
          level={meta.level}
          name={meta.label}
          rarity={meta.rarity}
        />
      </ItemTooltipTarget>
      <div className="redeem-reward-info">
        <span className="redeem-reward-name" title={displayLabel}>{displayLabel}</span>
        <span className="redeem-reward-qty">×{formattedQty}</span>
      </div>
    </div>
  )
})

/**
 * 游戏设置中心主页面组件 (SettingsPage)
 *
 * 布局结构（经典游戏设置范式）：
 * - 左侧竖排分类栏（账号 / 显示 / 形象，含图标格与金色高亮态），移动端降级为顶部横向分类条；
 * - 右侧为限宽（640px）的设置内容列，由若干 `settings-group` 分组卡片组成；
 * - 分组内统一使用 `setting-row`「标签 + 说明 | 控件」设置行。
 *
 * 功能模块：
 * 1. 账号：修士资料卡（立绘 + 道号 + 序号 ID + 改名入口/冷却）、登录账号（含序号）、注册时间与密码修改；会话分组承载退出登录；
 * 2. 显示：界面主题与语言（分段按钮）；
 * 3. 形象：本命形象选择瓦片（图标 + 名称），供后续扩展更多形象。
 */
export const SettingsPage = memo(function SettingsPage(): React.JSX.Element {
  const t = useT()
  const mountedTimeout = useMountedTimeout()
  const [activeTab, setActiveTab] = useState<SettingsTab>('account')
  const [renameModalOpen, setRenameModalOpen] = useState(false)
  const [passwordModalOpen, setPasswordModalOpen] = useState(false)
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const [restartConfirmOpen, setRestartConfirmOpen] = useState(false)
  const [skipConfirmOpen, setSkipConfirmOpen] = useState(false)
  const [redeemInput, setRedeemInput] = useState('')
  const [redeeming, setRedeeming] = useState(false)
  const [redeemError, setRedeemError] = useState<string | null>(null)
  const [redeemResult, setRedeemResult] = useState<RedeemCodeResponseDto | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const tutorialStep = useGameStore(state => state.tutorialStep)
  const playerId = useGameStore(state => state.playerId)

  useEffect(() => {
    setRenameModalOpen(false)
    setPasswordModalOpen(false)
    setLogoutConfirmOpen(false)
    setRestartConfirmOpen(false)
    setSkipConfirmOpen(false)
    setPendingUnlockAvatar(null)
    setRedeemInput('')
    setRedeeming(false)
    setRedeemError(null)
    setRedeemResult(null)
  }, [playerId])

  const name = useGameStore(state => state.name)
  const account = useGameStore(state => state.account)
  const sequenceId = useGameStore(state => state.sequenceId)
  const createdAtUnixSeconds = useGameStore(state => state.createdAtUnixSeconds)
  const renameCooldownSeconds = useGameStore(state => state.renameCooldownSeconds)

  const locale = useI18nStore(state => state.locale)
  const setLocale = useI18nStore(state => state.setLocale)
  const localeError = useI18nStore(state => state.error)
  const publicLoadoutVisible = useGameStore(state => state.publicLoadoutVisible)
  const loadoutInspectPrice = useGameStore(state => state.loadoutInspectPrice)
  const [inspectPriceInput, setInspectPriceInput] = useState<string>(() => String(loadoutInspectPrice > 0 ? loadoutInspectPrice : 50))

  useEffect(() => {
    if (loadoutInspectPrice > 0) {
      setInspectPriceInput(String(Math.floor(loadoutInspectPrice)))
    }
  }, [loadoutInspectPrice])

  const theme = useThemeStore(state => state.theme)
  const setTheme = useThemeStore(state => state.setTheme)
  const setIdleModeOpen = useUiStore(state => state.setIdleModeOpen)
  const mascotEnabled = useMascotStore(state => state.enabled)
  const mascotPointerFollow = useMascotStore(state => state.pointerFollow)
  const mascotEventsEnabled = useMascotStore(state => state.eventsEnabled)
  const setMascotEnabled = useMascotStore(state => state.setEnabled)
  const setMascotPointerFollow = useMascotStore(state => state.setPointerFollow)
  const setMascotEventsEnabled = useMascotStore(state => state.setEventsEnabled)
  const resetMascotLayout = useMascotStore(state => state.resetLayout)

  const avatarId = useAvatarStore(state => state.avatarId)
  const setAvatarId = useAvatarStore(state => state.setAvatarId)
  const avatarSrc = getPlayerAvatarSrc(avatarId)
  const isUnlocked = useAvatarStore(state => state.isUnlocked)
  const boundMerit = useGameStore(state => state.inventory.find(item => item.itemId === 'item.gongde-bound')?.amount ?? 0)
  const normalMerit = useGameStore(state => state.inventory.find(item => item.itemId === 'item.gongde')?.amount ?? 0)
  const hasFreeAvatarUnlock = useCheckinStore(state => Boolean(state.status?.monthlyCardFreeAvatarAvailable ?? state.summary?.monthlyCardFreeAvatarAvailable))
  const [pendingUnlockAvatar, setPendingUnlockAvatar] = useState<AvatarOption | null>(null)

  const totalMerit = boundMerit + normalMerit
  const [remainingCooldown, setRemainingCooldown] = useState(renameCooldownSeconds)
  const cooldownDeadlineMsRef = useRef<number>(
    renameCooldownSeconds > 0 ? Date.now() + renameCooldownSeconds * 1000 : 0,
  )

  useEffect(() => {
    cooldownDeadlineMsRef.current = renameCooldownSeconds > 0 ? Date.now() + renameCooldownSeconds * 1000 : 0
    setRemainingCooldown(renameCooldownSeconds)
  }, [renameCooldownSeconds])

  const hasRenameCooldown = remainingCooldown > 0
  useEffect(() => {
    if (!hasRenameCooldown) return undefined
    let timer: number | null = null
    const syncRemaining = (): number => {
      const next = Math.max(0, Math.ceil((cooldownDeadlineMsRef.current - Date.now()) / 1000))
      setRemainingCooldown(next)
      if (next <= 0 && timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
      return next
    }
    const startTimer = () => {
      if (timer !== null) return
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      timer = window.setInterval(syncRemaining, 1000)
    }
    const stopTimer = () => {
      if (timer !== null) {
        window.clearInterval(timer)
        timer = null
      }
    }
    const handleVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        stopTimer()
        return
      }
      if (syncRemaining() > 0) startTimer()
    }
    startTimer()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    return () => {
      stopTimer()
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    }
  }, [hasRenameCooldown])

  const cooldownStr = formatCooldown(remainingCooldown, t)
  const accountValue = `${account || name}${sequenceId > 0 ? `#${sequenceId}` : ''}`

  const handleOpenQqInSettings = useCallback(async () => {
    const deepLink = resolveQqGroupLink()
    const copyPromise = copyTextToClipboard(OFFICIAL_QQ_GROUP)
    const opened = openProtocolUrl(deepLink)
    const copied = await copyPromise

    mountedTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return
      }
      if (!opened) {
        useGameStore.getState().setNotice(t('app.topbar.qqLaunchBlocked', { group: OFFICIAL_QQ_GROUP }))
      } else if (copied) {
        useGameStore.getState().setNotice(t('app.topbar.qqLaunchedWithCopied', { group: OFFICIAL_QQ_GROUP }))
      } else {
        useGameStore.getState().setNotice(t('app.topbar.qqLaunched', { group: OFFICIAL_QQ_GROUP }))
      }
    }, 600)
  }, [mountedTimeout, t])

  const handleCopyQqOnly = useCallback(async () => {
    await copyTextToClipboard(OFFICIAL_QQ_GROUP)
    useGameStore.getState().setNotice(t('app.topbar.qqCopied', { group: OFFICIAL_QQ_GROUP }))
  }, [t])

  const handleRedeemSubmit = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (redeeming) return
    const trimmed = redeemInput.trim()
    if (!trimmed) {
      setRedeemError(t('app.settings.redeemEmptyError'))
      return
    }
    const sessionGen = getSessionGeneration()
    setRedeeming(true)
    setRedeemError(null)
    try {
      const response = await redeemGiftCode(trimmed)
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      setRedeemInput('')
      setRedeemResult(response)
      useGameStore.getState().setNotice(t('app.settings.redeemSuccessNotice', { title: response.title }))
    } catch (error) {
      if (!mountedRef.current || sessionGen !== getSessionGeneration()) return
      const codeKeyMap: Record<string, string> = {
        REDEEM_INVALID_CODE: 'app.settings.redeemErrorInvalidCode',
        REDEEM_INVALID_ARGUMENT: 'app.settings.redeemErrorInvalidCode',
        REDEEM_NOT_FOUND: 'app.settings.redeemErrorNotFound',
        REDEEM_DISABLED: 'app.settings.redeemErrorDisabled',
        REDEEM_EXPIRED: 'app.settings.redeemErrorExpired',
        REDEEM_EXHAUSTED: 'app.settings.redeemErrorExhausted',
        REDEEM_CODE_USED: 'app.settings.redeemErrorCodeUsed',
        REDEEM_ALREADY_CLAIMED: 'app.settings.redeemErrorAlreadyClaimed',
        REDEEM_BOT_RESTRICTED: 'app.settings.redeemErrorBotRestricted',
        REDEEM_CODE_CONFLICT: 'app.settings.redeemErrorConflict',
        REDEEM_UNAVAILABLE: 'app.settings.redeemFailedFallback',
      }
      setRedeemError(resolveApiErrorMessage(error, codeKeyMap, 'app.settings.redeemFailedFallback', t))
    } finally {
      if (mountedRef.current && sessionGen === getSessionGeneration()) setRedeeming(false)
    }
  }, [redeemInput, redeeming, t])

  const isNative = typeof window !== 'undefined' && Boolean(window.DaoHuaNative)
  const nativeVersion = typeof window !== 'undefined' ? (window.DaoHuaNative?.getAppVersion() || '1.0.0') : '1.0.0'

  const isTapTap = typeof window !== 'undefined' && window.DaoHuaNative?.getChannel?.() === 'taptap'

  const handleCheckNativeUpdate = useCallback(() => {
    if (typeof window !== 'undefined' && window.DaoHuaNative?.checkUpdate) {
      window.DaoHuaNative.checkUpdate()
      if (window.DaoHuaNative.getChannel?.() === 'taptap') {
        useGameStore.getState().setNotice(t('app.settings.tapAutoUpdateNotice'))
      } else {
        useGameStore.getState().setNotice(t('app.settings.nativeUpdateChecking'))
      }
    }
  }, [t])

  return (
    <section className="panel settings-page">
      <header className="panel-header">
        <h2>{t('app.settings.title')}</h2>
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" role="tablist" aria-label={t('app.settings.categoryAria')}>
          {SETTINGS_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`settings-nav-item${activeTab === tab.id ? ' active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span className="settings-nav-glyph" aria-hidden="true">{SETTINGS_NAV_ICONS[tab.id]}</span>
              <span className="settings-nav-label">{t(`app.settings.${tab.labelKey}`)}</span>
            </button>
          ))}
        </nav>

        <div className="settings-content" role="tabpanel">
          {activeTab === 'account' && (
            <>
              <section className="settings-group" aria-label={t('app.settings.accountHeading')}>
                <h3 className="settings-group-title">{t('app.settings.accountHeading')}</h3>
                <div className="settings-profile">
                  <span className="settings-profile-avatar">
                    <img decoding="async" alt="" draggable={false} src={avatarSrc} />
                  </span>
                  <div className="settings-profile-main">
                    <span className="settings-profile-name">
                      {name}
                      <span className="sequence-id-tag">{sequenceId > 0 ? `#${sequenceId}` : '-'}</span>
                    </span>
                    <span className="settings-profile-meta">{accountValue}</span>
                  </div>
                  {remainingCooldown > 0 ? (
                    <span className="cooldown-tag" title={t('app.settings.cooldownTitle', { time: cooldownStr })}>
                      {t('app.settings.cooldownTag', { time: cooldownStr })}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="inline-modify-btn"
                      onClick={() => setRenameModalOpen(true)}
                    >
                      {t('app.settings.modifyNameBtn')}
                    </button>
                  )}
                </div>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.accountLabel')}</span>
                  <span className="setting-value">{accountValue}</span>
                </div>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.registeredTimeLabel')}</span>
                  <span className="setting-value">{formatDateTime(createdAtUnixSeconds, t('app.settings.unknownTime'))}</span>
                </div>
              </section>

              <section className="settings-group" aria-label={t('app.settings.redeemHeading')}>
                <h3 className="settings-group-title">{t('app.settings.redeemHeading')}</h3>
                <form className="settings-redeem-form" onSubmit={event => void handleRedeemSubmit(event)}>
                  <input
                    type="text"
                    className="settings-redeem-input"
                    value={redeemInput}
                    maxLength={32}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    spellCheck={false}
                    disabled={redeeming}
                    aria-label={t('app.settings.redeemInputAria')}
                    placeholder={t('app.settings.redeemInputPlaceholder')}
                    onChange={event => {
                      setRedeemInput(event.target.value)
                      if (redeemError) setRedeemError(null)
                    }}
                  />
                  <button
                    type="submit"
                    className="inline-modify-btn settings-redeem-submit"
                    disabled={redeeming || redeemInput.trim().length === 0}
                  >
                    {redeeming ? t('app.settings.redeemSubmittingBtn') : t('app.settings.redeemSubmitBtn')}
                  </button>
                </form>
                {redeemError && (
                  <p className="settings-redeem-error" role="alert">{redeemError}</p>
                )}
                {redeemResult && redeemResult.rewards.length > 0 && (
                  <div className="settings-redeem-result" aria-live="polite">
                    <span className="settings-redeem-result-title">
                      {t('app.settings.redeemObtainedTitle', { title: redeemResult.title })}
                    </span>
                    <div className="redeem-reward-grid">
                      {redeemResult.rewards.map(reward => (
                        <RedeemRewardCard
                          key={`${reward.itemId}:${reward.enhancementLevel ?? 0}`}
                          reward={reward}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </section>

              <section className="settings-group" aria-label={t('app.settings.securityHeading')}>
                <h3 className="settings-group-title">{t('app.settings.securityHeading')}</h3>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.passwordLabel')}</span>
                  <button
                    type="button"
                    className="inline-modify-btn"
                    onClick={() => setPasswordModalOpen(true)}
                  >
                    {t('app.settings.changePasswordBtn')}
                  </button>
                </div>
              </section>

              <section className="settings-group settings-group--danger" aria-label={t('app.settings.sessionHeading')}>
                <h3 className="settings-group-title">{t('app.settings.sessionHeading')}</h3>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.logoutBtn')}</span>
                  <button
                    type="button"
                    className="danger logout-action-btn"
                    onClick={() => setLogoutConfirmOpen(true)}
                  >
                    {t('app.settings.logoutBtn')}
                  </button>
                </div>
              </section>
            </>
          )}

          {activeTab === 'display' && (
            <>
              <section className="settings-group" aria-label={t('app.settings.themeHeading')}>
                <h3 className="settings-group-title">{t('app.settings.themeHeading')}</h3>
                <div className="presence-options" role="group" aria-label={t('app.settings.themeHeading')}>
                  {(['light', 'dark'] as const).map(option => (
                    <button
                      key={option}
                      aria-pressed={theme === option}
                      className={theme === option ? 'active' : ''}
                      onClick={event => setTheme(option, { x: event.clientX, y: event.clientY })}
                      type="button"
                    >
                      {t(option === 'light' ? 'app.settings.themeLight' : 'app.settings.themeDark')}
                    </button>
                  ))}
                </div>
              </section>
              <section className="settings-group" aria-label={t('app.settings.languageHeading')}>
                <h3 className="settings-group-title">{t('app.settings.languageHeading')}</h3>
                {localeError && <p role="alert">{localeError}</p>}
                <div className="presence-options" role="group" aria-label={t('app.settings.languageAria')}>
                  {LOCALES.map(code => ({ code, label: resolveLocaleDisplayName(code) })).map(loc => (
                    <button
                      key={loc.code}
                      aria-pressed={locale === loc.code}
                      className={locale === loc.code ? 'active' : ''}
                      onClick={() => setLocale(loc.code)}
                      type="button"
                    >
                      {loc.label}
                    </button>
                  ))}
                </div>
              </section>
              <section className="settings-group" aria-label={t('app.settings.idleModeHeading')}>
                <h3 className="settings-group-title">{t('app.settings.idleModeHeading')}</h3>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.idleModeLabel')}</span>
                  <button
                    type="button"
                    className="inline-modify-btn"
                    onClick={() => setIdleModeOpen(true)}
                  >
                    {t('app.settings.idleModeEnterBtn')}
                  </button>
                </div>
                <p className="setting-desc">{t('app.settings.idleModeDesc')}</p>
              </section>
              <section className="settings-group" aria-label={t('app.settings.mascotHeading')}>
                <h3 className="settings-group-title">{t('app.settings.mascotHeading')}</h3>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.mascotEnabledLabel')}</span>
                  <div className="presence-options" role="group" aria-label={t('app.settings.mascotEnabledLabel')}>
                    <button
                      aria-pressed={mascotEnabled}
                      className={mascotEnabled ? 'active' : ''}
                      onClick={() => setMascotEnabled(true)}
                      type="button"
                    >
                      {t('app.settings.mascotOn')}
                    </button>
                    <button
                      aria-pressed={!mascotEnabled}
                      className={!mascotEnabled ? 'active' : ''}
                      onClick={() => setMascotEnabled(false)}
                      type="button"
                    >
                      {t('app.settings.mascotOff')}
                    </button>
                  </div>
                </div>
                {mascotEnabled && (
                  <>
                    <div className="setting-row">
                      <span className="setting-label">{t('app.settings.mascotPointerFollowLabel')}</span>
                      <div className="presence-options" role="group" aria-label={t('app.settings.mascotPointerFollowLabel')}>
                        <button
                          aria-pressed={mascotPointerFollow}
                          className={mascotPointerFollow ? 'active' : ''}
                          onClick={() => setMascotPointerFollow(true)}
                          type="button"
                        >
                          {t('app.settings.mascotOn')}
                        </button>
                        <button
                          aria-pressed={!mascotPointerFollow}
                          className={!mascotPointerFollow ? 'active' : ''}
                          onClick={() => setMascotPointerFollow(false)}
                          type="button"
                        >
                          {t('app.settings.mascotOff')}
                        </button>
                      </div>
                    </div>
                    <div className="setting-row">
                      <span className="setting-label">{t('app.settings.mascotEventsLabel')}</span>
                      <div className="presence-options" role="group" aria-label={t('app.settings.mascotEventsLabel')}>
                        <button
                          aria-pressed={mascotEventsEnabled}
                          className={mascotEventsEnabled ? 'active' : ''}
                          onClick={() => setMascotEventsEnabled(true)}
                          type="button"
                        >
                          {t('app.settings.mascotOn')}
                        </button>
                        <button
                          aria-pressed={!mascotEventsEnabled}
                          className={!mascotEventsEnabled ? 'active' : ''}
                          onClick={() => setMascotEventsEnabled(false)}
                          type="button"
                        >
                          {t('app.settings.mascotOff')}
                        </button>
                      </div>
                    </div>
                    <div className="setting-row">
                      <span className="setting-label">{t('app.settings.mascotResetLabel')}</span>
                      <button
                        type="button"
                        className="inline-modify-btn"
                        onClick={() => {
                          resetMascotLayout()
                          useGameStore.getState().setNotice(t('app.settings.mascotResetDone'))
                        }}
                      >
                        {t('app.settings.mascotResetBtn')}
                      </button>
                    </div>
                  </>
                )}
                <p className="setting-desc">{t('app.settings.mascotDesc')}</p>
              </section>
            </>
          )}

          {activeTab === 'privacy' && (() => {
            const privacyMode: 'public' | 'paid' | 'hidden' = publicLoadoutVisible
              ? 'public'
              : loadoutInspectPrice > 0
                ? 'paid'
                : 'hidden'
            const applyInspectPrice = (raw: string): void => {
              const parsed = Number(raw)
              if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1 || parsed > 100_000) {
                useGameStore.getState().setNotice(t('app.settings.privacyPriceInvalid'))
                return
              }
              const sent = gameClient.sendCommand('player.set_privacy', {
                publicLoadoutVisible: false,
                loadoutInspectPrice: parsed,
              })
              if (!sent) return
              useGameStore.getState().setNotice(t('app.settings.privacyPriceSaved', { price: parsed }))
            }
            return (
              <section className="settings-group" aria-label={t('app.settings.privacyHeading')}>
                <h3 className="settings-group-title">{t('app.settings.privacyHeading')}</h3>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.privacyPublicLoadoutLabel')}</span>
                  <div className="presence-options" role="group" aria-label={t('app.settings.privacyPublicLoadoutLabel')}>
                    {([
                      { mode: 'public', labelKey: 'app.settings.privacyPublic' },
                      { mode: 'paid', labelKey: 'app.settings.privacyPaid' },
                      { mode: 'hidden', labelKey: 'app.settings.privacyHidden' },
                    ] as const).map(opt => (
                      <button
                        key={opt.mode}
                        aria-pressed={privacyMode === opt.mode}
                        className={privacyMode === opt.mode ? 'active' : ''}
                        onClick={() => {
                          if (privacyMode === opt.mode) return
                          if (opt.mode === 'public') {
                            const sent = gameClient.sendCommand('player.set_privacy', { publicLoadoutVisible: true, loadoutInspectPrice: 0 })
                            if (!sent) return
                          } else if (opt.mode === 'hidden') {
                            const sent = gameClient.sendCommand('player.set_privacy', { publicLoadoutVisible: false, loadoutInspectPrice: 0 })
                            if (!sent) return
                          } else {
                            const fallback = Number(inspectPriceInput)
                            const validPrice = Number.isFinite(fallback) && Number.isInteger(fallback) && fallback >= 1 && fallback <= 100_000
                              ? fallback
                              : 50
                            const sent = gameClient.sendCommand('player.set_privacy', {
                              publicLoadoutVisible: false,
                              loadoutInspectPrice: validPrice,
                            })
                            if (!sent) return
                            setInspectPriceInput(String(validPrice))
                          }
                        }}
                        type="button"
                      >
                        {t(opt.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>

                {privacyMode === 'paid' && (
                  <div className="privacy-paid-config-row">
                    <span className="setting-label">{t('app.settings.privacyPriceLabel')}</span>
                    <div className="privacy-paid-controls">
                      <div className="guide-price-presets">
                        {[10, 50, 100, 500, 1000].map(preset => (
                          <button
                            className={loadoutInspectPrice === preset ? 'active' : ''}
                            key={preset}
                            onClick={() => {
                              const sent = gameClient.sendCommand('player.set_privacy', {
                                publicLoadoutVisible: false,
                                loadoutInspectPrice: preset,
                              })
                              if (!sent) return
                              setInspectPriceInput(String(preset))
                            }}
                            type="button"
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      <ItemIcon itemId="currency.spirit-stone" />
                      <input
                        aria-label={t('app.settings.privacyPriceLabel')}
                        max={100000}
                        min={1}
                        onChange={e => setInspectPriceInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                            e.preventDefault()
                            applyInspectPrice(inspectPriceInput)
                          }
                        }}
                        step={1}
                        type="number"
                        value={inspectPriceInput}
                      />
                      <button
                        className="inline-modify-btn"
                        onClick={() => applyInspectPrice(inspectPriceInput)}
                        type="button"
                      >
                        {t('app.settings.privacyPriceSaveBtn')}
                      </button>
                    </div>
                  </div>
                )}

                <p className="setting-desc">{t('app.settings.privacyPublicLoadoutDesc')}</p>
              </section>
            )
          })()}

          {activeTab === 'tutorial' && (
            <section className="settings-group" aria-label={t('app.settings.tutorialHeading')}>
              <h3 className="settings-group-title">{t('app.settings.tutorialHeading')}</h3>
              <div className="setting-row">
                <span className="setting-label">{t('app.settings.tutorialHeading')}</span>
                <span className="setting-value">
                  {tutorialStep >= TUTORIAL_DONE
                    ? t('app.settings.tutorialStatusDone')
                    : t('app.settings.tutorialStatusInProgress', { step: tutorialStep + 1 })}
                </span>
              </div>
              {tutorialStep < TUTORIAL_DONE && (
                <div className="setting-row">
                  <span className="setting-label">{t('app.tutorial.skip')}</span>
                  <button
                    type="button"
                    className="inline-modify-btn"
                    onClick={() => setSkipConfirmOpen(true)}
                  >
                    {t('app.tutorial.skip')}
                  </button>
                </div>
              )}
              <div className="setting-row">
                <span className="setting-label">{t('app.settings.tutorialRestartLabel')}</span>
                <button
                  type="button"
                  className="inline-modify-btn"
                  onClick={() => setRestartConfirmOpen(true)}
                >
                  {t('app.settings.tutorialRestartBtn')}
                </button>
              </div>
              <p className="setting-desc">{t('app.settings.tutorialRestartDesc')}</p>
              <div className="setting-row">
                <span className="setting-label">{t('hints.label')}</span>
                <button type="button" className="inline-modify-btn" onClick={() => {
                  useGameStore.getState().setNotice(resetFloatingHints() ? t('hints.restored') : t('hints.restoreFailed'))
                }}>{t('hints.reset')}</button>
              </div>
            </section>
          )}

          {activeTab === 'avatar' && (
            <section className="settings-group" aria-label={t('app.settings.avatarHeading')}>
              <h3 className="settings-group-title">{t('app.settings.avatarHeading')}</h3>
              <div className="avatar-selection-grid" role="radiogroup" aria-label={t('app.settings.avatarHeading')}>
                {AVATAR_OPTIONS.map(opt => {
                  const isSelected = normalizePlayerAvatarId(avatarId) === opt.id
                  const unlocked = isUnlocked(opt.id)
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      className={`avatar-tile${isSelected ? ' active' : ''}${!unlocked ? ' is-locked' : ''}`}
                      onClick={() => {
                        if (unlocked) {
                          const sent = gameClient.sendCommand('player.set_avatar', { avatar: opt.id })
                          if (!sent) return
                          setAvatarId(opt.id)
                        } else {
                          setPendingUnlockAvatar(opt)
                        }
                      }}
                    >
                      <img decoding="async" className="avatar-tile-icon" alt="" draggable={false} src={opt.src} />
                      <span className="avatar-tile-name">{t(opt.nameKey)}</span>
                      {!unlocked && (
                        <span
                          className={`avatar-tile-lock-badge${hasFreeAvatarUnlock ? ' is-free' : ''}`}
                          title={hasFreeAvatarUnlock ? t('app.settings.unlockAvatarFreeBadge') : t('app.settings.unlockAvatarCostBadge', { cost: 5000 })}
                        >
                          <Icon name="lock" size={10} />
                          <span className="avatar-tile-lock-cost">
                            {hasFreeAvatarUnlock ? t('app.settings.unlockAvatarFreeBadge') : '5000'}
                          </span>
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          {activeTab === 'about' && (
            <>
              <section className="settings-group" aria-label={t('app.settings.aboutHeading')}>
                <h3 className="settings-group-title">{t('app.settings.aboutHeading')}</h3>
                <div className="setting-row">
                  <span className="setting-label">{t('app.settings.versionLabel')}</span>
                  <span className="setting-value font-mono" title={CLIENT_VERSION}>
                    {CLIENT_DISPLAY_VERSION}
                  </span>
                </div>
                {typeof window !== 'undefined' && window.DaoHuaNative && (
                  <div className="setting-row">
                    <div>
                      <span className="setting-label">{t('app.settings.nativeVersionLabel')}</span>
                      <p className="setting-desc font-mono">
                        {window.DaoHuaNative.getAppVersion()}
                        {isTapTap && <span style={{ marginLeft: 6, fontSize: '0.85em', opacity: 0.8 }}>({t('app.settings.tapManagedBadge')})</span>}
                      </p>
                    </div>
                    <button
                      type="button"
                      className="inline-modify-btn"
                      onClick={handleCheckNativeUpdate}
                    >
                      {t('app.settings.checkUpdateBtn')}
                    </button>
                  </div>
                )}
                <div className="setting-row">
                  <div>
                    <span className="setting-label">{t('app.settings.qqGroupLabel')}</span>
                    <p className="setting-desc">{OFFICIAL_QQ_GROUP}</p>
                  </div>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button
                      type="button"
                      className="inline-modify-btn"
                      onClick={handleOpenQqInSettings}
                    >
                      {t('app.settings.qqActionBtn')}
                    </button>
                    <button
                      type="button"
                      className="inline-modify-btn"
                      onClick={handleCopyQqOnly}
                    >
                      {t('app.settings.qqCopyBtn')}
                    </button>
                  </div>
                </div>
                <div className="setting-row">
                  <div>
                    <span className="setting-label">{t('app.settings.githubLabel')}</span>
                    <p className="setting-desc">fruktoguo/daohua</p>
                  </div>
                  <a
                    className="inline-modify-btn"
                    href={GITHUB_REPO_URL}
                    rel="noopener noreferrer"
                    target="_blank"
                    style={{ textDecoration: 'none' }}
                  >
                    {t('app.settings.githubActionBtn')}
                  </a>
                </div>
                <div className="setting-row">
                  <div>
                    <span className="setting-label">
                      {isNative ? t('app.settings.nativeUpdateLabel') : t('app.settings.downloadLabel')}
                    </span>
                    <p className="setting-desc">
                      {isNative
                        ? t('app.settings.nativeUpdateDesc', { version: nativeVersion })
                        : t('app.settings.downloadDesc')}
                    </p>
                  </div>
                  {isNative ? (
                    <button
                      className="inline-modify-btn"
                      onClick={handleCheckNativeUpdate}
                      type="button"
                    >
                      {t('app.settings.nativeUpdateBtn')}
                    </button>
                  ) : (
                    <a
                      className="inline-modify-btn"
                      download="daohua.apk"
                      href={GITHUB_LATEST_APK_DOWNLOAD_URL}
                      onClick={() => useGameStore.getState().setNotice(t('app.topbar.downloadStarted'))}
                      rel="noopener noreferrer"
                      target="_blank"
                      style={{ textDecoration: 'none' }}
                    >
                      {t('app.settings.downloadActionBtn')}
                    </a>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      <RenameModal
        open={renameModalOpen}
        onClose={() => setRenameModalOpen(false)}
      />

      <ChangePasswordModal
        open={passwordModalOpen}
        onClose={() => setPasswordModalOpen(false)}
      />

      <ConfirmDialog
        open={logoutConfirmOpen}
        title={t('app.settings.logoutConfirmTitle')}
        description={t('app.settings.logoutConfirmDesc')}
        confirmLabel={t('app.settings.logoutConfirmBtn')}
        danger
        onConfirm={() => {
          setLogoutConfirmOpen(false)
          gameClient.logout()
        }}
        onClose={() => setLogoutConfirmOpen(false)}
      />

      <ConfirmDialog
        open={restartConfirmOpen}
        title={t('app.settings.tutorialRestartConfirmTitle')}
        description={t('app.settings.tutorialRestartConfirmDesc')}
        confirmLabel={t('app.settings.tutorialRestartConfirmBtn')}
        onConfirm={() => {
          const sent = gameClient.sendCommand('tutorial.restart', {})
          if (!sent) return
          setRestartConfirmOpen(false)
        }}
        onClose={() => setRestartConfirmOpen(false)}
      />
      <ConfirmDialog
        open={skipConfirmOpen}
        title={t('app.tutorial.skipConfirm.title')}
        description={t('app.tutorial.skipConfirm.body')}
        confirmLabel={t('app.tutorial.skipConfirm.confirm')}
        onConfirm={() => {
          const sent = gameClient.sendCommand('tutorial.skip', {})
          if (!sent) return
          setSkipConfirmOpen(false)
          useUiStore.getState().notifyTutorialExternalSkip()
        }}
        onClose={() => setSkipConfirmOpen(false)}
      />
      <ConfirmDialog
        open={pendingUnlockAvatar !== null}
        title={t('app.settings.unlockAvatarTitle')}
        description={
          hasFreeAvatarUnlock
            ? t('app.settings.unlockAvatarFreeDesc', {
                name: pendingUnlockAvatar ? t(pendingUnlockAvatar.nameKey) : '',
              })
            : totalMerit >= 5000
            ? t('app.settings.unlockAvatarConfirmDesc', {
                name: pendingUnlockAvatar ? t(pendingUnlockAvatar.nameKey) : '',
                bound: Math.min(boundMerit, 5000),
                normal: Math.max(0, 5000 - boundMerit),
              })
            : t('app.settings.unlockAvatarInsufficientDesc', {
                name: pendingUnlockAvatar ? t(pendingUnlockAvatar.nameKey) : '',
                current: totalMerit,
              })
        }
        confirmLabel={
          hasFreeAvatarUnlock
            ? t('app.settings.unlockAvatarFreeBtn')
            : totalMerit >= 5000
              ? t('app.settings.unlockAvatarConfirmBtn')
              : undefined
        }
        cancelLabel={hasFreeAvatarUnlock || totalMerit >= 5000 ? t('common.cancel') : t('common.close')}
        onConfirm={() => {
          if (pendingUnlockAvatar && (hasFreeAvatarUnlock || totalMerit >= 5000)) {
            const sent = gameClient.sendCommand('player.unlock_avatar', {
              avatar: pendingUnlockAvatar.id,
              ...(hasFreeAvatarUnlock ? { expectFree: true } : {}),
            })
            if (!sent) return
            setPendingUnlockAvatar(null)
          }
        }}
        onClose={() => setPendingUnlockAvatar(null)}
      />
    </section>
  )
})
