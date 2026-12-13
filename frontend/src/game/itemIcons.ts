import { resolveCdnAssetUrl } from './cdnAssets.ts'

/**
 * 图标资源注册表。
 *
 * 约定：只要在 `frontend/src/assets/items/` 下放入以「资源 ID」命名的图片，
 * 前端就会自动用该图片替代纯文本名称渲染；没有对应图片的条目自动回退为原有的文字瓦片。
 *
 * 资源 ID 即配置表里的 `id`，覆盖三类：
 * - 物品 / 材料：`item.qi-gathering-pill`、`currency.spirit-stone`
 * - 装备：`equipment.qingfeng-sword`
 * - 功法战技：`ability.heavy-slash`
 *
 * 双源分发：
 * - 官方构建挂载私有 HD CDN 清单且 CDN 正常时，自动优先返回高清 CDN 地址并登记同源回退映射；
 * - 开源构建或 CDN 故障/单图加载失败时，自动无缝回退至随前端发布的同源 48px `.webp`。
 */
const webpModules = typeof import.meta.env?.MODE === 'string'
  ? (import.meta.glob('../assets/items/*.webp', {
      eager: true,
      query: '?url',
      import: 'default',
    }) as Record<string, string>)
  : {}

const ICONS_BY_ITEM_ID = new Map<string, string>()

/** 按「去扩展名的文件名 = 资源 ID」把 glob 结果登记进映射。 */
function registerIconModules(modules: Record<string, string>): void {
  for (const [modulePath, url] of Object.entries(modules)) {
    const fileName = modulePath.slice(modulePath.lastIndexOf('/') + 1)
    ICONS_BY_ITEM_ID.set(fileName.replace(/\.webp$/i, ''), url)
  }
}

registerIconModules(webpModules)

/**
 * 解析资源图标同源标清兜底地址（不经过 CDN）。
 */
export function resolveItemIconFallbackUrl(itemId?: string | null): string | undefined {
  if (!itemId) return undefined
  return ICONS_BY_ITEM_ID.get(itemId.trim())
}

/**
 * 解析资源图标地址（CDN 正常时自动采用 HD 高清图，异常或开源部署时返回同源标清图）。
 * @param itemId 资源唯一 ID（物品 / 装备 / 功法，如 `item.qi-gathering-pill`、`ability.heavy-slash`）
 * @returns 图标 URL；该资源没有配备图片时返回 `undefined`，调用方需回退到文本渲染。
 */
export function resolveItemIconUrl(itemId?: string | null): string | undefined {
  if (!itemId) return undefined
  const key = itemId.trim()
  const localUrl = ICONS_BY_ITEM_ID.get(key)
  if (!localUrl) return undefined
  return resolveCdnAssetUrl(`item:${key}`, localUrl) ?? localUrl
}

/** 该资源是否配有专用图标。 */
export function hasItemIcon(itemId?: string | null): boolean {
  return resolveItemIconFallbackUrl(itemId) !== undefined
}
