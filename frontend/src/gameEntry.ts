import { GameSession as App } from './GameSession'
import { useGameStore } from './game/gameStore'
import { installCdnImageFallbackWatcher } from './game/cdnAssets'
import { getT } from './i18n'
import './styles/theme.css'

// 仅玩家端初始化游戏状态与 CDN 兜底，运维面板不接入玩家会话。
installCdnImageFallbackWatcher()
window.addEventListener('daohua:version-update', () => useGameStore.getState().setNotice(getT()('common.net.versionUpdating')))
window.addEventListener('daohua:version-circuit-broken', () => useGameStore.getState().setNotice(getT()('common.net.versionCircuitBroken')))

export { App }
export { resetAllLocalData as clearLocalData } from './network/account'
