import App from './App'
import { useGameStore } from './game/gameStore'
import { installCdnImageFallbackWatcher } from './game/cdnAssets'
import { getT } from './i18n'
import './styles/item-atlas.css'
import './styles/heaven-gate-artifact.css'
import './styles/selection-grid.css'
import './styles/expedition.css'
import './styles/dungeon.css'
import './styles/floating-popover.css'
import './styles/vfx.css'
import './styles/theme.css'
import './styles/tutorial.css'
import './styles/codex.css'
import './styles/leaderboard.css'
import './styles/changelog.css'
import './styles/checkin.css'
import './styles/help.css'
import './styles/mail.css'
import './styles/shop.css'
import './styles/market-npc-offer.css'
import './styles/queue-location-picker.css'
import './styles/simulator.css'
import './styles/wasm-simulator.css'
import './styles/terminal-idle.css'
import './styles/jindan.css'

// 仅玩家端初始化游戏状态与 CDN 兜底，运维面板不接入玩家会话。
installCdnImageFallbackWatcher()
window.addEventListener('daohua:version-update', () => useGameStore.getState().setNotice(getT()('common.net.versionUpdating')))
window.addEventListener('daohua:version-circuit-broken', () => useGameStore.getState().setNotice(getT()('common.net.versionCircuitBroken')))

export { App }
export { resetAllLocalData as clearLocalData } from './network/account'
