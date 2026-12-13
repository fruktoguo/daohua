/**
 * 游戏资源 CDN 映射清单类型定义与开源默认实现。
 *
 * 开源隔离边界：
 * - 主仓库仅保留空清单，不包含任何指向官方个人账号或第三方图床的外部链接；
 * - 他人拉取开源仓库直接构建部署时，所有游戏资源自动 100% 走本机同源静态资源；
 * - 官方完整部署通过兄弟私有仓库挂载 `frontend/src/private-cdn/manifest.json`，
 *   由 `vite.config.ts` 在构建期定向注入 HD 资源 CDN 映射，运行时仍保留同源自动降级兜底。
 */
export interface CdnAssetManifest {
  readonly version: number
  readonly generatedAt?: string
  readonly entries: Readonly<Record<string, string>>
}

/** 开源默认空清单（零外链，全部资源走同源静态目录）。 */
export const CDN_ASSET_MANIFEST: CdnAssetManifest = {
  version: 0,
  entries: {},
}
