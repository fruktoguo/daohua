/**
 * 私有游戏资源 CDN 清单唯一出口：
 * - 开源构建直接透传同目录空实现 `./cdnImpl`；
 * - 完整构建（检测到 `frontend/src/private-cdn/manifest.json` 时）由 Vite 插件将 `./cdnImpl` 精确重定向为真实私有清单。
 */
export { CDN_ASSET_MANIFEST, type CdnAssetManifest } from './cdnImpl.ts'
