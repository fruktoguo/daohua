/**
 * PixelFX V2 正式生产桥接适配器加载器。
 * 注意：不得在此文件内 `import './pixelModules'`，防止 Vite `import.meta.glob(..., { eager: true })`
 * 提升到模块最顶部导致适配器先于 `pixelCore` / `pixelModules` 执行；
 * 严格求值顺序统一由 `engine.ts` 顶层兄弟导入链（`pixelCore` -> `pixelModules` -> `pixelAdapter`）保证。
 */
const PIXEL_FX_PROD_ADAPTER = import.meta.glob('../../../docs/design/战斗演武画廊/v2/engine/pixelfx-prod-adapter.js', { eager: true })

export const PIXEL_FX_ADAPTER_READY = Object.keys(PIXEL_FX_PROD_ADAPTER).length > 0
