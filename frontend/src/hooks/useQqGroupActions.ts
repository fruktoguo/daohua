import { useCallback } from 'react'
import { useGameStore } from '../game/gameStore'
import type { TFunction } from '../i18n'
import { copyTextToClipboard } from '../utils/clipboard'
import { useMountedTimeout } from './useMountedTimeout'

/** 官方 QQ 群号 */
export const OFFICIAL_QQ_GROUP = '940886387'
const QQ_GROUP_MOBILE_DEEP_LINK = `mqqapi://card/show_pslcard?src_type=internal&version=1&uin=${OFFICIAL_QQ_GROUP}&card_type=group&source=qrcode`
const QQ_GROUP_DESKTOP_DEEP_LINK = `tencent://AddContact/?fromId=45&fromSubId=1&subcmd=all&uin=${OFFICIAL_QQ_GROUP}`

/** 根据运行环境解析 QQ 群 DeepLink 协议地址 */
function resolveQqGroupLink(): string {
  if (typeof navigator === 'undefined') return QQ_GROUP_DESKTOP_DEEP_LINK
  const ua = navigator.userAgent.toLowerCase()
  const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua)
  return isMobile ? QQ_GROUP_MOBILE_DEEP_LINK : QQ_GROUP_DESKTOP_DEEP_LINK
}

/** 原地尝试唤起本地客户端协议链接，杜绝空白标签页弹出 */
function openProtocolUrl(url: string): boolean {
  try {
    const link = document.createElement('a')
    link.href = url
    link.style.display = 'none'
    document.body.appendChild(link)
    try {
      link.click()
    } finally {
      link.remove()
    }
    return true
  } catch {
    try {
      window.location.href = url
      return true
    } catch {
      return false
    }
  }
}

/** 两个入口都先在点击手势内发起复制与唤起，等复制有结果后再提示。 */
export function useQqGroupActions(t: TFunction) {
  const mountedTimeout = useMountedTimeout()

  const handleOpenQq = useCallback(async () => {
    const copyPromise = copyTextToClipboard(OFFICIAL_QQ_GROUP)
    const opened = openProtocolUrl(resolveQqGroupLink())
    const copied = await copyPromise

    mountedTimeout(() => {
      // 若已切出至 QQ 客户端（浏览器进入后台），不弹出额外气泡打扰
      if (document.visibilityState !== 'visible') return
      const params = { group: OFFICIAL_QQ_GROUP }
      const notice = !copied ? t('app.topbar.qqLaunched', params)
        : opened ? t('app.topbar.qqLaunchedWithCopied', params) : t('app.topbar.qqLaunchBlocked', params)
      useGameStore.getState().setNotice(notice)
    }, 600)
  }, [mountedTimeout, t])

  const handleCopyQqOnly = useCallback(async () => {
    const copied = await copyTextToClipboard(OFFICIAL_QQ_GROUP)
    mountedTimeout(() => {
      useGameStore.getState().setNotice(copied
        ? t('app.topbar.qqCopied', { group: OFFICIAL_QQ_GROUP })
        : t('combat.chat.messageCopyFailed'))
    }, 0)
  }, [mountedTimeout, t])

  return { handleOpenQq, handleCopyQqOnly }
}
