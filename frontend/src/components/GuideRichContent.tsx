import React, { memo, useMemo, useState } from 'react'
import { parseGuideBlocks, type GuideInlineNode, type GuideLinggenElement } from '../game/guideMarkup'
import {
  isDefaultZongmenResidenceLabel,
  isExternalLocaleActive,
  resolveLocalizedEntityName,
  resolveLocalizedLocationDescription,
  resolveMapOrNodeTarget,
} from '../game/entityNames'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import { useGameStore } from '../game/gameStore'
import { isWorldNodePerceived } from '../game/queueLocation'
import { useUiStore } from '../uiStore'
import { useT } from '../i18n'
import { ChatImageLightbox } from './ChatImageLightbox'
import { RichContentSegmentView } from './EntityReference'
import { FloatingInfoCard, FloatingPopover, FloatingTooltip, type FloatingTone } from './FloatingPopover'
import { Icon } from './Icon'
import { ItemReference } from './ItemDisplay'
import { QqEmoji } from './QqEmoji'

/** 攻略内嵌图片：支持自适应加载、加载失败提示与点击打开全屏灯箱缩放 */
const GuideInlineImage = memo(function GuideInlineImage({
  url,
  alt,
  onZoom,
}: {
  url: string
  alt: string
  onZoom: (src: string, alt: string) => void
}): React.JSX.Element {
  const t = useT()
  const [failed, setFailed] = useState(false)

  if (failed) {
    return (
      <span className="guide-rich-img-fallback">
        <Icon name="image" size={14} />
        <span>{t('social.guide.imageLoadFailed')}</span>
      </span>
    )
  }

  return (
    <span className="guide-rich-img-wrap">
      <button
        aria-label={alt || t('social.guide.zoomImageAria')}
        className="guide-rich-img-btn"
        onClick={() => onZoom(url, alt)}
        type="button"
      >
        <img
          alt={alt}
          className="guide-rich-img"
          decoding="async"
          loading="lazy"
          onError={() => setFailed(true)}
          referrerPolicy="no-referrer"
          src={url}
        />
      </button>
      {alt && <span className="guide-rich-img-caption">{alt}</span>}
    </span>
  )
})

/** 攻略内嵌大世界地点胶囊：点击定位地图节点 */
const GuideLocationReference = memo(function GuideLocationReference({
  nodeId,
  name,
  disableNavigation = false,
}: {
  nodeId: string
  name?: string
  disableNavigation?: boolean
}): React.JSX.Element {
  const t = useT()
  const maps = useGameStore(state => state.maps)
  const consciousnessLevel = useGameStore(state =>
    resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0),
  )
  const currentWorldNodeId = useGameStore(state => state.world?.nodeId ?? null)
  const target = useMemo(
    () =>
      resolveMapOrNodeTarget(maps, nodeId, n =>
        isWorldNodePerceived(n, consciousnessLevel, currentWorldNodeId),
      ),
    [consciousnessLevel, currentWorldNodeId, maps, nodeId],
  )
  const isPerceived = target ? target.isPerceived : true

  const candidateName = isDefaultZongmenResidenceLabel(name)
    ? t('social.zongmen.residenceLabel')
    : name
  const displayName = resolveLocalizedEntityName(
    t,
    'location',
    nodeId,
    candidateName,
    target?.node?.name ?? target?.map.name,
  )
  const localizedMapName = target?.node
    ? resolveLocalizedEntityName(t, 'location', target.map.mapId, target.map.name)
    : null
  const localizedDesc = target
    ? resolveLocalizedLocationDescription(t, target.map, target.node)
    : undefined
  const canLocate = Boolean(!disableNavigation && target?.targetNodeId)

  const handleLocate = (): void => {
    if (!canLocate || !target?.targetNodeId) return
    const targetNode =
      target.node ?? target.map.nodes.find(n => n.nodeId === target.targetNodeId) ?? null
    if (targetNode && !isWorldNodePerceived(targetNode, consciousnessLevel, currentWorldNodeId)) {
      useGameStore.getState().setNotice(t('common.net.cmdError.consciousnessTooLow'))
      return
    }
    useUiStore.getState().navigateToMapNode(target.targetNodeId)
    useGameStore.getState().setNotice(t('combat.chat.locationLocated', { name: displayName }))
  }

  const tooltipTitle = !isPerceived
    ? t('common.net.cmdError.consciousnessTooLow')
    : target && !target.node
      ? (localizedDesc ? `${displayName} · ${localizedDesc}` : displayName)
      : (localizedMapName ? `${localizedMapName} · ${displayName}` : displayName)

  return (
    <FloatingTooltip
      placement="top"
      title={tooltipTitle}
      tone="jade"
    >
      {canLocate ? (
        <button className="chat-location-link guide-location-pill" onClick={handleLocate} type="button">
          <Icon name="pin" size={11} />
          <span>{displayName}</span>
        </button>
      ) : (
        <span className="chat-location-link guide-location-pill" style={{ cursor: 'default' }}>
          <Icon name="pin" size={11} />
          <span>{displayName}</span>
        </span>
      )}
    </FloatingTooltip>
  )
})

const LINGGEN_META: Readonly<Record<GuideLinggenElement, {
  nameKey:
    | 'insight.heavenGate.element.metal'
    | 'insight.heavenGate.element.wood'
    | 'insight.heavenGate.element.water'
    | 'insight.heavenGate.element.fire'
    | 'insight.heavenGate.element.earth'
  routeKey:
    | 'insight.heavenGate.guide.route.metal'
    | 'insight.heavenGate.guide.route.wood'
    | 'insight.heavenGate.guide.route.water'
    | 'insight.heavenGate.guide.route.fire'
    | 'insight.heavenGate.guide.route.earth'
  descKey:
    | 'insight.heavenGate.guide.desc.metal'
    | 'insight.heavenGate.guide.desc.wood'
    | 'insight.heavenGate.guide.desc.water'
    | 'insight.heavenGate.guide.desc.fire'
    | 'insight.heavenGate.guide.desc.earth'
  tone: FloatingTone
}>> = {
  metal: {
    nameKey: 'insight.heavenGate.element.metal',
    routeKey: 'insight.heavenGate.guide.route.metal',
    descKey: 'insight.heavenGate.guide.desc.metal',
    tone: 'gold',
  },
  wood: {
    nameKey: 'insight.heavenGate.element.wood',
    routeKey: 'insight.heavenGate.guide.route.wood',
    descKey: 'insight.heavenGate.guide.desc.wood',
    tone: 'emerald',
  },
  water: {
    nameKey: 'insight.heavenGate.element.water',
    routeKey: 'insight.heavenGate.guide.route.water',
    descKey: 'insight.heavenGate.guide.desc.water',
    tone: 'cyan',
  },
  fire: {
    nameKey: 'insight.heavenGate.element.fire',
    routeKey: 'insight.heavenGate.guide.route.fire',
    descKey: 'insight.heavenGate.guide.desc.fire',
    tone: 'crimson',
  },
  earth: {
    nameKey: 'insight.heavenGate.element.earth',
    routeKey: 'insight.heavenGate.guide.route.earth',
    descKey: 'insight.heavenGate.guide.desc.earth',
    tone: 'amber',
  },
}

/** 攻略内嵌五行灵根胶囊：悬浮弹出游戏同款 FloatingInfoCard 展示满值加成与擅长路线 */
const GuideLinggenReference = memo(function GuideLinggenReference({
  element,
  label,
}: {
  element: GuideLinggenElement
  label?: string
}): React.JSX.Element {
  const t = useT()
  const meta = LINGGEN_META[element]
  const elemChar = t(meta.nameKey)
  const fullName = t('social.guide.linggenTitle', { element: elemChar })
  const ignoreCjkAlias = Boolean(label && isExternalLocaleActive() && /[\u4e00-\u9fff]/.test(label))
  const displayLabel = !label || ignoreCjkAlias ? fullName : label

  return (
    <FloatingPopover
      content={(
        <FloatingInfoCard
          badge={t('social.guide.linggenBadge')}
          badgeTone={meta.tone}
          description={t(meta.descKey)}
          footer={t('social.guide.linggenFooter')}
          subtitle={t(meta.routeKey)}
          title={fullName}
        />
      )}
      interactive={false}
      placement="top"
      size="medium"
      trigger="hover"
    >
      <span className={`guide-linggen-pill guide-linggen-pill--${element}`}>
        {displayLabel}
      </span>
    </FloatingPopover>
  )
})

/** 攻略内嵌自定义悬浮提示词条：悬浮弹出游戏同款 FloatingTooltip */
const GuideTipReference = memo(function GuideTipReference({
  label,
  tooltip,
}: {
  label: string
  tooltip: string
}): React.JSX.Element {
  return (
    <FloatingTooltip placement="top" size="small" title={tooltip} tone="gold">
      <span className="guide-tip-pill">{label}</span>
    </FloatingTooltip>
  )
})

function renderInlineList(
  nodes: readonly GuideInlineNode[],
  onZoom: (src: string, alt: string) => void,
  disableNavigation = false,
): React.ReactNode {
  return nodes.map((node, index) => {
    switch (node.type) {
      case 'text':
        return <React.Fragment key={index}>{node.text}</React.Fragment>
      case 'bold':
        return <strong className="guide-rich-bold" key={index}>{renderInlineList(node.children, onZoom, disableNavigation)}</strong>
      case 'code':
        return <code className="guide-rich-inline-code" key={index}>{node.code}</code>
      case 'qqEmoji':
        return <QqEmoji key={index} name={node.name} size={22} />
      case 'image':
        return <GuideInlineImage alt={node.alt} key={`${index}-${node.url}`} onZoom={onZoom} url={node.url} />
      case 'item':
        return (
          <ItemReference
            amount={node.amount}
            enhancementLevel={node.enhancementLevel}
            itemId={node.itemId}
            key={`${index}-${node.itemId}-${node.enhancementLevel}-${node.amount ?? ''}`}
          />
        )
      case 'entity':
        return (
          <RichContentSegmentView
            key={`${index}-${node.entityType}-${node.id}`}
            segment={{
              type: 'reference',
              kind: node.entityType,
              id: node.id,
              label: node.label ?? '',
            }}
          />
        )
      case 'location':
        return <GuideLocationReference disableNavigation={disableNavigation} key={`${index}-${node.nodeId}`} name={node.name} nodeId={node.nodeId} />
      case 'linggen':
        return <GuideLinggenReference element={node.element} key={`${index}-${node.element}`} label={node.label} />
      case 'tip':
        return <GuideTipReference key={`${index}-${node.label}`} label={node.label} tooltip={node.tooltip} />
    }
  })
}

/**
 * 道友攻略富文本安全渲染组件 (GuideRichContent)
 *
 * 将攻略纯文本解析为结构化 AST 后渲染，支持小标题、加粗、引用、列表、代码块、分割线、
 * 游戏内置动态表情、任意颜文字、自动图片链接解析（含点击灯箱缩放）与物品/地点胶囊悬浮详情。
 */
export const GuideRichContent = memo(function GuideRichContent({
  body,
  className = '',
  disableNavigation = false,
}: {
  body: string
  className?: string
  disableNavigation?: boolean
}): React.JSX.Element {
  const blocks = useMemo(() => parseGuideBlocks(body), [body])
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null)

  const handleZoom = (src: string, alt: string): void => {
    setLightbox({ src, alt })
  }

  return (
    <div className={`guide-rich-content ${className}`.trim()}>
      {blocks.map((block, index) => {
        switch (block.type) {
          case 'heading':
            if (block.level === 1) {
              return <h2 className="guide-rich-h1" key={index}>{renderInlineList(block.inlines, handleZoom, disableNavigation)}</h2>
            }
            if (block.level === 2) {
              return <h3 className="guide-rich-h2" key={index}>{renderInlineList(block.inlines, handleZoom, disableNavigation)}</h3>
            }
            return <h4 className="guide-rich-h3" key={index}>{renderInlineList(block.inlines, handleZoom, disableNavigation)}</h4>

          case 'hr':
            return <hr className="guide-rich-hr" key={index} />

          case 'codeBlock':
            return (
              <pre className="guide-rich-pre" key={index}>
                <code>{block.code}</code>
              </pre>
            )

          case 'blockquote':
            return (
              <blockquote className="guide-rich-quote" key={index}>
                {block.lines.map((lineNodes, lineIdx) => (
                  <p key={lineIdx}>{renderInlineList(lineNodes, handleZoom, disableNavigation)}</p>
                ))}
              </blockquote>
            )

          case 'unorderedList':
            return (
              <ul className="guide-rich-ul" key={index}>
                {block.items.map((itemNodes, itemIdx) => (
                  <li key={itemIdx}>{renderInlineList(itemNodes, handleZoom, disableNavigation)}</li>
                ))}
              </ul>
            )

          case 'orderedList':
            return (
              <ol className="guide-rich-ol" key={index}>
                {block.items.map((itemNodes, itemIdx) => (
                  <li key={itemIdx}>{renderInlineList(itemNodes, handleZoom, disableNavigation)}</li>
                ))}
              </ol>
            )

          case 'paragraph':
            return (
              <p className="guide-rich-p" key={index}>
                {block.lines.map((lineNodes, lineIdx) => (
                  <React.Fragment key={lineIdx}>
                    {lineIdx > 0 && <br />}
                    {renderInlineList(lineNodes, handleZoom, disableNavigation)}
                  </React.Fragment>
                ))}
              </p>
            )
        }
      })}

      {lightbox && (
        <ChatImageLightbox
          alt={lightbox.alt}
          onClose={() => setLightbox(null)}
          open
          src={lightbox.src}
        />
      )}
    </div>
  )
})
