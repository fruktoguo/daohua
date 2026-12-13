/**
 * PixelFX V2 全量战斗视觉特效模块加载器（依赖 pixelCore 已求值）。
 */
import { PIXEL_FX_CORE_LOADED } from './pixelCore'

const PIXEL_FX_MODULES = import.meta.glob('../../../docs/design/战斗演武画廊/v2/fx/*.js', { eager: true })

export const PIXEL_FX_MODULE_COUNT = PIXEL_FX_CORE_LOADED ? Object.keys(PIXEL_FX_MODULES).length : 0
