import React from 'react'
import { applyCdnImageFallback, isCdnAssetUrl } from '../game/cdnAssets'
import { resolveItemIconUrl } from '../game/itemIcons'

/**
 * 物品内联小图标组件 (ItemIcon)
 *
 * 物品 ID 配有图标资源时渲染一枚内联小图标（CDN 正常优先 HD，失败自动无缝回退同源标清图）；
 * 没有图标时**不渲染任何节点**（由调用方回退文本）。
 * 用于行内文本、列表行等不适合放整块瓦片的位置。
 */
export function ItemIcon({
  itemId,
  name,
  size,
  className = 'item-reference-icon',
}: {
  /** 物品唯一 ID */
  itemId: string
  /** 可选物品名称（仅作辅助悬浮标题，装饰图标保持 alt="" aria-hidden="true"） */
  name?: string
  /** 可选像素宽高覆写 */
  size?: number
  /** 外部样式类名（默认与行内物品引用共用一套尺寸） */
  className?: string
}): React.JSX.Element | null {
  const url = resolveItemIconUrl(itemId)
  if (!url) return null
  const isHdCdn = isCdnAssetUrl(url)
  return (
    <img
      alt=""
      aria-hidden="true"
      className={className}
      data-hd-cdn={isHdCdn ? 'true' : undefined}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={isHdCdn ? (e => applyCdnImageFallback(e.currentTarget)) : undefined}
      src={url}
      style={size ? { width: size, height: size } : undefined}
      title={name}
    />
  )
}
