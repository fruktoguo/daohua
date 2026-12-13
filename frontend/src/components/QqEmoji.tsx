import { memo, useState } from 'react'
import { reportCdnAssetLoadFailure, reportCdnAssetLoadSuccess } from '../game/cdnAssets.ts'
import { getQqEmojiUrls, QQ_EMOJI_MAP } from '../game/qqEmojis.ts'
import { useChatImageGeneration, useChatImageSource } from './useChatImageLease'

export interface QqEmojiProps {
  /** 经典表情名称，如 "微笑" 或 "呲牙" */
  name: string
  /** 尺寸（像素），聊天混排默认 20px，面板展示默认 28px */
  size?: number
  className?: string
  title?: string
}

/**
 * 经典 QQ 风格动态表情渲染组件 (QqEmoji)
 *
 * 容灾与加载流转机制：
 * 1. 本地离线检查：优先尝试从 IndexedDB (daohua_chat_stickers) 读取已解包的 Blob URL，秒开且零流量；
 * 2. 官方私有 CDN 优先：官方构建挂载私有 CDN 清单且未熔断时优先从 CDN 按需加载；
 * 3. 同源自动兜底：开源部署（无私有 CDN 清单）或 CDN 失败时无缝加载随前端发布的同源 `/emotes/s{qsid}.gif`；
 * 4. 离线沉淀：网络拉取成功后，自动写入 IndexedDB，后续离线脱机可用；
 * 5. 极端兜底：全部资源不可用时，优雅展示 [表情名] 文本徽章。
 */
export const QqEmoji = memo(function QqEmoji(props: QqEmojiProps): React.JSX.Element {
  const generation = useChatImageGeneration()
  const meta = QQ_EMOJI_MAP.get(props.name)
  if (!meta) return <span className="qq-emoji-fallback">[{props.name}]</span>

  return <QqEmojiImage key={`${generation}:${meta.qsid}`} {...props} generation={generation} qsid={meta.qsid} />
})

function QqEmojiImage({
  name,
  size = 20,
  className = '',
  title,
  generation,
  qsid,
}: QqEmojiProps & { generation: number; qsid: string }): React.JSX.Element {
  const { cdnUrl, localUrl } = getQqEmojiUrls(qsid)
  const [currentSource, setCurrentSource] = useState<'cdn' | 'local' | 'failed'>(cdnUrl ? 'cdn' : 'local')
  const effectiveSource = currentSource === 'cdn' && !cdnUrl ? 'local' : currentSource
  const imageUrl = effectiveSource === 'cdn' ? cdnUrl : effectiveSource === 'local' ? localUrl : null
  const displaySrc = useChatImageSource(imageUrl, generation)

  if (effectiveSource === 'failed') return <span className="qq-emoji-fallback">[{name}]</span>

  return (
    <span
      className={`qq-emoji-wrapper ${className}`.trim()}
      style={{ width: size, height: size }}
      title={title ?? `[${name}]`}
    >
      {displaySrc && <img
        alt={`[${name}]`}
        className="qq-emoji-img"
        height={size}
        loading="lazy"
        onError={() => {
          if (effectiveSource === 'cdn') {
            reportCdnAssetLoadFailure(cdnUrl)
            setCurrentSource('local')
          } else {
            setCurrentSource('failed')
          }
        }}
        onLoad={() => {
          if (effectiveSource === 'cdn') reportCdnAssetLoadSuccess(cdnUrl)
        }}
        src={displaySrc}
        style={{ width: size, height: size, objectFit: 'contain' }}
        width={size}
      />}
    </span>
  )
}
