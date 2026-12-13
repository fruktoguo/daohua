/**
 * PixelFX V2 全量战斗视觉特效模块加载器。
 * 注意：不得在此文件内 `import './pixelCore'`，因为 Vite 会将 `import.meta.glob(..., { eager: true })`
 * 展开为提升到模块最顶部的静态 `import`，导致特效模块抢跑在 `pixelCore` 之前执行；
 * 严格求值顺序统一由 `engine.ts` 顶层兄弟导入链（`pixelCore` -> `pixelModules` -> `pixelAdapter`）保证。
 */
const PIXEL_FX_MODULES = import.meta.glob('../../../docs/design/战斗演武画廊/v2/fx/*.js', { eager: true })

export const PIXEL_FX_MODULE_COUNT = Object.keys(PIXEL_FX_MODULES).length
