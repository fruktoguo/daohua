import { resolveCdnAssetUrl } from './cdnAssets.ts'

/**
 * 建筑图标资源注册表。
 *
 * 约定：只要在 `frontend/src/assets/buildings/` 下放入以「建筑 ID」命名的图片，
 * 前端就会自动用该图片替代矢量占位图标或纯文本名称渲染；没有对应图片的条目自动回退为原有占位。
 * 官方构建启用私有 HD CDN 且正常时优先返回 HD 链接，异常或开源构建自动回退同源标清图。
 *
 * 建筑 ID 即配置表里的 `id`（如 `building.meditation-circle`、`building.demon-seal-array` 等）。
 */
const webpModules = import.meta.glob('../assets/buildings/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>

const ICONS_BY_BUILDING_ID = new Map<string, string>()

for (const [modulePath, url] of Object.entries(webpModules)) {
  const fileName = modulePath.slice(modulePath.lastIndexOf('/') + 1)
  ICONS_BY_BUILDING_ID.set(fileName.replace(/\.webp$/i, ''), url)
}

/** 解析建筑图标同源兜底地址（不经过 CDN）。 */
export function resolveBuildingIconFallbackUrl(buildingId?: string | null): string | undefined {
  if (!buildingId) return undefined
  return ICONS_BY_BUILDING_ID.get(buildingId.trim())
}

/**
 * 解析建筑图标地址（CDN 正常时优先采用 HD 高清图，异常或开源构建回退同源图）。
 * @param buildingId 建筑唯一 ID（如 `building.meditation-circle`）
 * @returns 图标 URL；未配置时返回 undefined
 */
export function resolveBuildingIconUrl(buildingId?: string | null): string | undefined {
  if (!buildingId) return undefined
  const key = buildingId.trim()
  const localUrl = ICONS_BY_BUILDING_ID.get(key)
  if (!localUrl) return undefined
  return resolveCdnAssetUrl(`building:${key}`, localUrl) ?? localUrl
}

/** 该建筑是否配有专用图标。 */
export function hasBuildingIcon(buildingId?: string | null): boolean {
  return resolveBuildingIconFallbackUrl(buildingId) !== undefined
}
