/**
 * ==============================================================================
 * 文件名称: versionManager.ts
 * 主要职责: 道化太初 客户端版本更新感知、平滑自愈与防死循环刷新管理中心。
 *
 * 核心机制：
 * 1. 运行基准建立与版本对齐：
 *    - 读取构建期注入的 VITE_APP_VERSION 作为客户端静态包版本；
 *    - 维护当前会话与服务端的握手版本基线 baselineServerVersion；
 * 2. 多重感知通道：
 *    - WebSocket 握手 (HelloAck)：重连后收到新版 serverVersion 立即触发自动重载；
 *    - 后台轮询与唤醒探针：45 秒周期探针，并在 visibilitychange / focus 时主动拉取 /api/v1/version；
 *    - 动态分包异常自愈：监听 vite:preloadError 与模块 404 异常，自动重载冲刷旧资源；
 * 3. 防无限重载死循环熔断保护 (Anti-Loop Guard)：
 *    - 基于 sessionStorage 记录短期内的重载目标与频次；
 *    - 20 秒内针对同一目标版本重试刷新超限 (>=2 次) 判定为持久强缓存阻断，立即熔断自动刷新，
 *      降级为展示引导修士按 Ctrl+F5 强制刷新的友好提示，杜绝死循环白屏或闪烁风暴。
 * ==============================================================================
 */
import { getApiUrl } from './apiUrl'

/** 客户端构建注入的完整版本标识（含 +sha8 构建指纹，用于精准比对更新），缺省为 'dev' */
export const CLIENT_VERSION = String(import.meta.env.VITE_APP_VERSION ?? 'dev')

/** 剥离 SemVer `+sha` 构建元数据后的纯净展示版本号（如 `v0.3.28+a8f0e0d6` → `v0.3.28`）。 */
export function formatDisplayVersion(version: string): string {
  const plusIndex = version.indexOf('+')
  return plusIndex > 0 ? version.slice(0, plusIndex) : version
}

/** 面向玩家界面展示的纯净版本号 */
export const CLIENT_DISPLAY_VERSION = formatDisplayVersion(CLIENT_VERSION)

const RELOAD_GUARD_KEY = 'daohua.version.reload_guard'
const GUARD_WINDOW_MS = 20_000
const MAX_RELOAD_ATTEMPTS = 2

interface ReloadGuardRecord {
  targetVersion: string
  count: number
  timestamp: number
}

function readGuard(): ReloadGuardRecord | null {
  try {
    const storage = typeof window !== 'undefined' ? window.sessionStorage : globalThis.sessionStorage
    const raw = storage?.getItem(RELOAD_GUARD_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as ReloadGuardRecord
    if (!parsed || typeof parsed.targetVersion !== 'string' || !Number.isSafeInteger(parsed.count) || parsed.count < 0 || !Number.isFinite(parsed.timestamp)) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

function writeGuard(targetVersion: string, count: number): boolean {
  try {
    const storage = typeof window !== 'undefined' ? window.sessionStorage : globalThis.sessionStorage
    if (!storage) return false
    storage.setItem(
      RELOAD_GUARD_KEY,
      JSON.stringify({
        targetVersion,
        count,
        timestamp: Date.now(),
      }),
    )
    return true
  } catch {
    // 无法跨刷新记住次数时，必须让用户手动刷新，防止隐私模式下无限重载。
    return false
  }
}


function recentReloadCount(targetVersion: string): number {
  const guard = readGuard()
  if (!guard || guard.targetVersion !== targetVersion) return 0
  const elapsed = Date.now() - guard.timestamp
  return elapsed >= 0 && elapsed < GUARD_WINDOW_MS ? guard.count : 0
}

/** 是否处于死循环熔断态 */
export function isReloadCircuitBroken(targetVersion: string): boolean {
  return recentReloadCount(targetVersion) >= MAX_RELOAD_ATTEMPTS
}

let baselineServerVersion: string | null = null
let isReloading = false
let lastVersionETag: string | null = null

/** 仅供测试环境重置会话内版本状态 */
export function _resetVersionStateForTest(): void {
  lastVersionETag = null
  baselineServerVersion = null
  isReloading = false
  lastApiCheckAt = 0
}


/** 触发版本更新与页面自动重载 */
export function triggerVersionReload(newVersion: string, reason: string): void {
  if (isReloading) return

  const nextCount = recentReloadCount(newVersion) + 1
  if (nextCount > MAX_RELOAD_ATTEMPTS || !writeGuard(newVersion, nextCount)) {
    console.warn(`[VersionManager] 已停止自动重载，目标版本 ${newVersion}，原因 ${reason}`)
    window.dispatchEvent(
      new CustomEvent('daohua:version-circuit-broken', {
        detail: { targetVersion: newVersion, reason },
      }),
    )
    return
  }

  isReloading = true

  console.log(`[VersionManager] 检测到仙途版本更新 (${reason}): ${baselineServerVersion ?? CLIENT_VERSION} -> ${newVersion}，正在自动刷新...`)
  window.dispatchEvent(
    new CustomEvent('daohua:version-update', {
      detail: { currentVersion: baselineServerVersion ?? CLIENT_VERSION, newVersion, reason },
    }),
  )

  window.setTimeout(() => {
    window.location.reload()
  }, 300)
}

/**
 * 接收来自 WebSocket 握手或 API 探针的服务端版本更新通知
 */
export function notifyServerVersion(serverVersion: string): void {
  if (!serverVersion || serverVersion === 'unknown') return

  // 1. 首次建立服务端版本基线
  if (baselineServerVersion === null) {
    baselineServerVersion = serverVersion

    // 检查生产环境下是否从旧浏览器缓存拉起：
    // 非开发态且客户端版本有真实值且服务端也有真实值时，若静态代码版本直接落后于服务端当前版本，判定缓存过期
    if (!import.meta.env.DEV && CLIENT_VERSION !== 'dev' && serverVersion !== 'dev') {
      if (CLIENT_VERSION !== serverVersion) {
        triggerVersionReload(serverVersion, '静态包版本落后于服务端最新版本')
        return
      }
    }

    // 若当前版本已成功追赶到历史熔断目标，解除熔断限制
    const guard = readGuard()
    if (guard && guard.targetVersion === serverVersion) {
      try { window.sessionStorage.removeItem(RELOAD_GUARD_KEY) } catch {}
    }
    return
  }

  // 2. 会话生命周期内服务端版本发生漂移（如服务发布新镜像后 WebSocket 重连成功）
  if (serverVersion !== baselineServerVersion) {
    triggerVersionReload(serverVersion, '会话内服务端版本变更')
  }
}

let lastApiCheckAt = 0

/** 通过服务端轻量公开版本端点主动校验版本 */
export async function checkVersionFromApi(): Promise<void> {
  const now = Date.now()
  if (isReloading || (now >= lastApiCheckAt && now - lastApiCheckAt < 10_000)) return
  lastApiCheckAt = now

  try {
    const headers: Record<string, string> = { Accept: 'application/json' }
    if (lastVersionETag) headers['If-None-Match'] = lastVersionETag
    const response = await fetch(getApiUrl('/api/v1/version'), {
      method: 'GET',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    })
    if (response.status === 304) return
    if (!response.ok) return
    const data = (await response.json()) as { version?: string }
    const version = typeof data?.version === 'string' ? data.version.trim() : ''
    if (version && version !== 'unknown') {
      // 只确认读过的有效正文。坏包提前记入 ETag 会让后续请求一直拿到空的 304。
      lastVersionETag = response.headers.get('ETag')
      notifyServerVersion(version)
    }
  } catch {
    // 离线态静默放过，等待下次心跳或重连
  }
}

/**
 * 启动后台版本探针守护（45s 定时轮询 + 切前台唤醒检查）
 */
export function startVersionWatcher(): () => void {
  let pollTimer: number | undefined
  const onVisibilityChange = () => {
    if (document.visibilityState !== 'visible') {
      window.clearInterval(pollTimer)
      pollTimer = undefined
      return
    }
    if (pollTimer !== undefined) return
    void checkVersionFromApi()
    pollTimer = window.setInterval(() => void checkVersionFromApi(), 45_000)
  }
  const onFocus = () => {
    if (document.visibilityState === 'visible') void checkVersionFromApi()
  }
  onVisibilityChange()
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('focus', onFocus)

  return () => {
    window.clearInterval(pollTimer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('focus', onFocus)
  }
}

/**
 * 安装动态模块 (Chunk) 加载失败异常自愈监听器
 */
export function installChunkLoadErrorWatcher(): void {
  // Vite 原生分包加载失败事件
  window.addEventListener('vite:preloadError', event => {
    triggerVersionReload('chunk-preload-failed', '动态分包资源404')
    // 未能自动重载时继续抛给顶层错误边界，保留手动刷新入口。
    if (isReloading) event.preventDefault()
  })

  // 全局未捕获异常检查
  window.addEventListener('error', event => {
    const message = event?.message || ''
    if (
      typeof message === 'string' &&
      (message.includes('Failed to fetch dynamically imported module') ||
        message.includes('error loading dynamically imported module') ||
        message.includes('Importing a module script failed') ||
        message.includes("Cannot read properties of null (reading 'useCallback')") ||
        message.includes("Cannot read properties of null (reading 'useState')") ||
        message.includes('Invalid hook call'))
    ) {
      console.warn('[VersionManager] 捕获到动态模块或React多实例调度器失效异常，执行自愈刷新:', message)
      triggerVersionReload('dynamic-import-failed', '模块版本失效')
    }
  })
}
