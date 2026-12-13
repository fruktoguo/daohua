/**
 * PixelFX V2 正式生产桥接适配器加载器（依赖核心引擎与全部特效模块注册完毕）。
 */
import { PIXEL_FX_MODULE_COUNT } from './pixelModules'

const PIXEL_FX_PROD_ADAPTER = import.meta.glob('../../../docs/design/战斗演武画廊/v2/engine/pixelfx-prod-adapter.js', { eager: true })

export const PIXEL_FX_ADAPTER_READY =
  PIXEL_FX_MODULE_COUNT > 0 && Object.keys(PIXEL_FX_PROD_ADAPTER).length > 0
