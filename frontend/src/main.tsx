import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './components/ErrorBoundary'
import { installChunkLoadErrorWatcher, startVersionWatcher } from './network/versionManager'
import { installInteractionGuard } from './network/interactionGuard'
import './styles.css'

installChunkLoadErrorWatcher()
installInteractionGuard()

// 服务端只放行当前激活的后台路径。两端按路由分别加载，不让运维登录拉起玩家状态树。
async function loadEntry() {
  // 必须分别 await，避免压缩器将两条动态导入合成一次预加载，导致后台误取游戏样式。
  if (/^\/ops(-[a-zA-Z0-9_-]+)?(\/|$)/.test(window.location.pathname)) {
    const { OpsApp, clearLocalData } = await import('./ops/OpsApp')
    return { App: OpsApp, clearLocalData }
  }
  const { App, clearLocalData } = await import('./gameEntry')
  return { App, clearLocalData }
}

const entry = loadEntry()
const App = lazy(async () => {
  const page = await entry
  startVersionWatcher()
  return { default: page.App }
})

const container = document.getElementById('root')
if (!container) throw new Error('找不到应用挂载点。')
createRoot(container).render(
  <ErrorBoundary onClearCache={async () => (await entry).clearLocalData()}>
    <Suspense fallback={null}>
      <App />
    </Suspense>
  </ErrorBoundary>,
)
