/**
 * PixelFX V2 核心双缓冲像素引擎加载模块（通过静态导入链保证最早求值）。
 */
const PIXEL_FX_CORE = import.meta.glob('../../../docs/design/战斗演武画廊/v2/engine/pixelfx-core.js', { eager: true })

export const PIXEL_FX_CORE_LOADED = Object.keys(PIXEL_FX_CORE).length > 0
