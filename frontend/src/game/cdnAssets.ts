import { CDN_ASSET_MANIFEST, type CdnAssetManifest } from '../private/cdnManifest.ts'

/**
 * 游戏静态图片 HD CDN 解析、自动降级与会话熔断中心
 *
 * 核心行为：
 * 1. 当官方私有清单注入了对应资源的 HD CDN URL 且熔断器未开启时，优先返回 CDN HD URL；
 * 2. 任何单张 CDN 图加载失败（onError），立即原地无刷新回退至同源标清资源并记忆该失败 URL；
 * 3. 若短时间内连续多张不同 CDN 图加载失败（CDN 宕机或网络受限），自动触发会话熔断（冷却 5 分钟），
 *    后续所有图片直接零等待走本机同源资源；
 * 4. 开源部署默认清单为空，所有查询直接 O(1) 返回同源资源，不发起任何外部请求。
 */

const CIRCUIT_WINDOW_MS = 15_000
const CIRCUIT_FAILURE_THRESHOLD = 4
const CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000

let activeManifest: CdnAssetManifest = CDN_ASSET_MANIFEST
let activeCdnUrlSet: Set<string> = new Set(Object.values(CDN_ASSET_MANIFEST.entries))

/** 已经确认加载失败的单张 CDN URL，会话内直接回退同源 */
const failedCdnUrls = new Set<string>()
/** CDN URL -> 对应同源兜底 URL 反向表（供全局捕获阶段 error 监听器兜底） */
const cdnUrlToLocalFallback = new Map<string, string>()

/** 熔断器窗口状态：记录最近失败的去重 URL 时间戳 */
const recentFailureTimestamps: number[] = []
let circuitOpenedUntil = 0
let watcherInstalled = false

/** 当前会话是否启用了有效 CDN 清单（非空且包含至少一条映射）。 */
export function hasCdnAssetManifest(): boolean {
  return activeCdnUrlSet.size > 0
}

/** 同页共用网络与故障状态，但每个槽位保留自己的同源回退地址。 */
function physicalUrl(url: string): string {
  return url.replace(/#dh-slot-\d+$/, '')
}

const supportsAtlas = typeof CSS !== 'undefined' && CSS.supports('object-view-box', 'inset(0% 75% 75% 0%)')

/** 判定给定 URL 是否属于当前生效的 CDN 清单。 */
export function isCdnAssetUrl(url?: string | null): boolean {
  if (!url) return false
  return activeCdnUrlSet.has(url)
}

/** 当前 CDN 熔断器是否处于打开状态（打开时整站直走同源兜底）。 */
export function isCdnCircuitOpen(now = Date.now()): boolean {
  return circuitOpenedUntil > now
}

/**
 * 查询某资源键（如 `avatar:player`、`item:equipment.qingfeng-sword`、`building:...`、`emote:14`）对应的 CDN HD URL。
 * 未配置清单、单图已失败或全局熔断时返回 `undefined`。
 */
export function resolveCdnAssetUrl(key: string, localFallbackUrl?: string): string | undefined {
  if (!key || activeCdnUrlSet.size === 0) return undefined
  if (isCdnCircuitOpen()) return undefined

  const cdnUrl = activeManifest.entries[key]
  if (!cdnUrl) return undefined
  if (!supportsAtlas && cdnUrl.includes('#dh-slot-')) return undefined
  if (failedCdnUrls.has(physicalUrl(cdnUrl))) return undefined

  if (localFallbackUrl && localFallbackUrl !== cdnUrl) {
    cdnUrlToLocalFallback.set(cdnUrl, localFallbackUrl)
  }
  return cdnUrl
}

/** 解析单资源的优先源与同源兜底源（CDN 正常时自动采用 HD，异常/开源时直接返回同源）。 */
export function resolveGameAssetSource(
  cdnKey: string,
  localUrl: string | undefined,
): { src: string | undefined; fallbackSrc: string | undefined; isCdnHd: boolean } {
  if (!localUrl) {
    return { src: undefined, fallbackSrc: undefined, isCdnHd: false }
  }
  const cdnUrl = resolveCdnAssetUrl(cdnKey, localUrl)
  if (cdnUrl) {
    return { src: cdnUrl, fallbackSrc: localUrl, isCdnHd: true }
  }
  return { src: localUrl, fallbackSrc: undefined, isCdnHd: false }
}

/** 上报某张 CDN 图片加载成功，清空连续失败窗口计数；已处于 5 分钟熔断冷却期内时不提前撤除熔断锁。 */
export function reportCdnAssetLoadSuccess(url?: string | null, now = Date.now()): void {
  if (url && !isCdnAssetUrl(url)) return
  recentFailureTimestamps.length = 0
  if (circuitOpenedUntil > 0 && circuitOpenedUntil <= now) {
    circuitOpenedUntil = 0
  }
}

/** 上报某张 CDN 图片加载失败；记录单图失败并在短时间多图失败时触发全局熔断。 */
export function reportCdnAssetLoadFailure(url?: string | null, now = Date.now()): void {
  if (!url || !isCdnAssetUrl(url)) return
  const page = physicalUrl(url)
  const isNewFailure = !failedCdnUrls.has(page)
  failedCdnUrls.add(page)
  if (!isNewFailure) return

  // 滑动窗口统计最近 15 秒内不同 CDN 资源失败次数
  const cutoff = now - CIRCUIT_WINDOW_MS
  while (recentFailureTimestamps.length > 0 && recentFailureTimestamps[0] < cutoff) {
    recentFailureTimestamps.shift()
  }
  recentFailureTimestamps.push(now)
  if (recentFailureTimestamps.length >= CIRCUIT_FAILURE_THRESHOLD) {
    circuitOpenedUntil = now + CIRCUIT_COOLDOWN_MS
    recentFailureTimestamps.length = 0
  }
}

/** 查询某 CDN URL 已登记的同源回退地址。 */
export function getLocalFallbackForCdnUrl(url?: string | null): string | undefined {
  if (!url) return undefined
  return cdnUrlToLocalFallback.get(url)
}

/**
 * 原地无重渲染将加载失败的 CDN `<img>` 切换至同源标清资源：
 * - 零 React state 变动，兼顾高密度网格（坊市/背包/图鉴）零重绘性能规范；
 * - 移除 `data-hd-cdn` 属性以恢复标清图标的既有像素渲染风格。
 */
export function applyCdnImageFallback(img: HTMLImageElement, explicitFallbackUrl?: string): boolean {
  if (!img) return false
  const currentUrl = img.getAttribute('src') || img.currentSrc || img.src
  if (!currentUrl) return false
  if (img.dataset.cdnFallbackFrom === currentUrl || img.dataset.cdnFallbackTo === currentUrl) {
    return false
  }

  const isKnownCdn = isCdnAssetUrl(currentUrl)
  if (isKnownCdn) {
    reportCdnAssetLoadFailure(currentUrl)
  }

  const fallback = explicitFallbackUrl || cdnUrlToLocalFallback.get(currentUrl)
  if (!fallback || fallback === currentUrl) return false

  img.dataset.cdnFallbackFrom = currentUrl
  img.dataset.cdnFallbackTo = fallback
  img.removeAttribute('data-hd-cdn')
  img.src = fallback
  return true
}

/** 复用 `<img>` 切换至新 CDN 资源并成功加载后，清理旧回退标记并恢复 `data-hd-cdn="true"`。 */
export function healCdnImageLoadState(img: HTMLImageElement): void {
  if (!img) return
  const currentUrl = img.getAttribute('src') || img.currentSrc || img.src
  if (!currentUrl || !isCdnAssetUrl(currentUrl)) return
  delete img.dataset.cdnFallbackFrom
  delete img.dataset.cdnFallbackTo
  if (img.getAttribute('data-hd-cdn') !== 'true') {
    img.setAttribute('data-hd-cdn', 'true')
  }
  reportCdnAssetLoadSuccess(currentUrl)
}

/**
 * 在浏览器全局捕获阶段挂载图片容灾监听器（`<img>` 的 error/load 事件不冒泡但会经捕获阶段）：
 * 无论页面中哪个组件直接渲染 `resolveItemIconUrl` / `resolveBuildingIconUrl` 返回的 CDN HD 链接，
 * 只要 CDN 偶发失败或宕机，均自动透明降级为对应同源静态资源，杜绝全站任何位置出现破图。
 */
export function installCdnImageFallbackWatcher(): void {
  if (watcherInstalled || typeof window === 'undefined') return
  watcherInstalled = true

  window.addEventListener(
    'error',
    event => {
      const target = event.target
      if (!(target instanceof HTMLImageElement)) return
      const currentUrl = target.getAttribute('src') || target.currentSrc || target.src
      if (!currentUrl || !isCdnAssetUrl(currentUrl)) return
      applyCdnImageFallback(target)
    },
    true,
  )

  window.addEventListener(
    'load',
    event => {
      const target = event.target
      if (!(target instanceof HTMLImageElement)) return
      healCdnImageLoadState(target)
    },
    true,
  )
}

/** 测试辅助：覆写运行期 CDN 清单并重置熔断器与失败记忆。 */
export function _setCdnManifestForTest(manifest: CdnAssetManifest | null): void {
  activeManifest = manifest ?? CDN_ASSET_MANIFEST
  activeCdnUrlSet = new Set(Object.values(activeManifest.entries))
  failedCdnUrls.clear()
  cdnUrlToLocalFallback.clear()
  recentFailureTimestamps.length = 0
  circuitOpenedUntil = 0
}
