import { useId } from 'react'
import { useT } from '../i18n'
import type { EvictedDeviceAccountDto } from '../network/protocol'
import { useUiStore } from '../uiStore'
import { Icon } from './Icon'
import { Modal } from './Modal'

/** 格式化被下线账号的可读名称：优先展示「道号（账号名）」，同名或无账号名时仅展示其一。 */
function formatEvictedAccountLabel(item: EvictedDeviceAccountDto): string {
  const displayName = item.displayName?.trim() ?? ''
  const account = item.account?.trim() ?? ''
  if (displayName && account && displayName !== account) return `${displayName}（${account}）`
  return displayName || account
}

/**
 * 同设备单活限制下线提示弹窗：
 * 当玩家在当前设备登录或进入新账号、导致同设备其他在线或离线挂机账号被强制下线（停止离线挂机）时，
 * 醒目告知受影响的账号名称，点击确认后关闭。
 */
export function DeviceEvictedModal(): React.JSX.Element | null {
  const t = useT()
  const titleId = useId()
  const accounts = useUiStore(state => state.evictedDeviceAccounts)
  const clear = useUiStore(state => state.clearEvictedDeviceAccounts)

  if (accounts.length === 0) return null

  const labels = accounts.map(formatEvictedAccountLabel).filter(Boolean)

  return (
    <Modal
      className="help-prompt-modal"
      labelledBy={titleId}
      onClose={clear}
      open={accounts.length > 0}
      size="small"
    >
      <div className="help-prompt-container">
        <header className="help-prompt-header">
          <span aria-hidden="true" className="help-prompt-icon">
            <Icon name="alert" size={20} />
          </span>
          <div className="help-prompt-title-group">
            <span className="help-prompt-kicker">{t('app.help.deviceEvicted.kicker')}</span>
            <h2 className="help-prompt-heading" id={titleId}>
              {t('app.help.deviceEvicted.title')}
            </h2>
          </div>
        </header>

        <div className="help-prompt-body">
          {labels.length === 1 ? (
            <p>{t('app.help.deviceEvicted.singleBody', { account: labels[0] })}</p>
          ) : (
            <>
              <p>{t('app.help.deviceEvicted.multiBody')}</p>
              <ul style={{ margin: '6px 0 0', paddingLeft: '1.25em' }}>
                {labels.map((label, index) => (
                  <li key={`${accounts[index]?.playerId ?? index}`}>{label}</li>
                ))}
              </ul>
            </>
          )}
          <p>{t('app.help.deviceEvicted.queueHint')}</p>
        </div>

        <footer className="help-prompt-footer">
          <button
            className="help-btn help-btn--primary"
            onClick={clear}
            type="button"
          >
            {t('app.help.deviceEvicted.confirm')}
          </button>
        </footer>
      </div>
    </Modal>
  )
}
