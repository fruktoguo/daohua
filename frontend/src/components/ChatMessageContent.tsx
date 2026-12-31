import { featureLevel, unlock } from '../game/featureGuide'
import { isFabao } from '../game/fabaoAssets'
import { memo, useMemo } from 'react'
import { ENHANCE_MAX_LEVEL } from '../game/combatConstants'
import {
  isDefaultZongmenResidenceLabel,
  resolveAssetName,
  resolveLocalizedEntityName,
  resolveLocalizedLocationDescription,
  resolveMapOrNodeTarget,
  resolvePartyLinkDisplay,
} from '../game/entityNames'
import { formatNumber, formatValuation } from '../game/format'
import { parseChatMarkup, type ChatMarkupSegment, type ChatTokenSegment } from '../game/chatMarkup'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import { findEquipmentInCatalog, findItemInCatalog } from '../game/ids'
import { isWorldNodePerceived } from '../game/queueLocation'
import { useGameStore } from '../game/gameStore'
import { useMarketStore } from '../game/marketStore'
import { useUiStore } from '../uiStore'
import { useSocialStore } from '../game/socialStore'
import { gameClient } from '../network/gameClient'
import { useT } from '../i18n'
import { FloatingTooltip } from './FloatingPopover'
import { ItemIcon, ItemReference, ItemTooltipTarget } from './ItemDisplay'
import { ChatSticker } from './ChatSticker'
import { Icon } from './Icon'
import { QqEmoji } from './QqEmoji'
import { UnitNumber } from './UnitNumber'
/** 单条订单超链接胶囊 (ChatOrderReference) */
const ChatOrderReference = memo(function ChatOrderReference({
  order,
  interactive: allowAction = true,
}: {
  order: Extract<ChatMarkupSegment, { type: 'order' }>
  /** 输入框预览态设为 false，保留悬停详情但禁用点击跳转 */
  interactive?: boolean
}): React.JSX.Element {
  const t = useT()
  const level = useGameStore(featureLevel)
  const interactive = allowAction && level >= unlock.market
  const definition = useGameStore((state) => findItemInCatalog(state.items, order.itemId))
  const equipmentDef = useGameStore((state) => findEquipmentInCatalog(state.equipment, order.itemId))
  const isEquip = Boolean(equipmentDef) || isFabao(order.itemId) || (!definition && order.itemId.startsWith('equipment.'))
  const effectiveEnhancementLevel = isEquip ? Math.max(0, Math.floor(order.enhancementLevel ?? 0)) : 0
  const baseLabel = resolveAssetName(t, order.itemId, definition?.name, equipmentDef?.name)
  const displayLabel = effectiveEnhancementLevel > 0 ? `${baseLabel} +${effectiveEnhancementLevel}` : baseLabel
  const isMaxEnhanced = isEquip && effectiveEnhancementLevel >= ENHANCE_MAX_LEVEL
  const sideLabel = order.side === 'buy' ? t('market.side.buy') : t('market.side.sell')
  const handleClick = (e: React.MouseEvent | React.KeyboardEvent): void => {
    if (!interactive) return
    // 允许冒泡或阻止冒泡：阻止冒泡避免触发整行的其他点击行为
    e.stopPropagation()
    useUiStore.getState().setActiveTab('market')
    const market = useMarketStore.getState()
    market.setActiveTab('browse')
    market.setSelectedItemId(order.itemId, effectiveEnhancementLevel)
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (!interactive) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleClick(e)
    }
  }

  return (
    <ItemTooltipTarget
      className="chat-order-link-anchor"
      definition={definition}
      disableActionMenu
      enhancementLevel={effectiveEnhancementLevel}
      equipmentDefinition={equipmentDef}
      itemId={order.itemId}
    >
      <span
        aria-label={t('market.chatOrderAria', {
          side: sideLabel,
          name: displayLabel,
          price: formatNumber(order.price, { showDecimals: false }),
          quantity: formatNumber(order.quantity, { showDecimals: false }),
        })}
        className={`chat-order-link chat-order-link--${order.side}${isMaxEnhanced ? ' is-max-enhanced' : ''}`}
        onClick={interactive ? handleClick : undefined}
        onKeyDown={interactive ? handleKeyDown : undefined}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        title={interactive ? t('market.chatOrderClickHint') : undefined}
      >
        {isMaxEnhanced && <span aria-hidden="true" className="item-ref-max-sheen" />}
        <span className={`chat-order-badge chat-order-badge--${order.side}`}>
          {sideLabel}
        </span>
        <ItemIcon itemId={order.itemId} />
        <span className="chat-order-name">{displayLabel}</span>
        <span className="chat-order-meta">
          <span className="chat-order-price">
            @<UnitNumber disableTooltip showDecimals={false} value={order.price} />
          </span>
          <span className="chat-order-qty">
            × <UnitNumber disableTooltip showDecimals={false} value={order.quantity} />
          </span>
        </span>
      </span>
    </ItemTooltipTarget>
  )
})

/** 单条队伍超链接胶囊 (ChatPartyReference) */
const ChatPartyReference = memo(function ChatPartyReference({
  party,
  interactive = true,
}: {
  party: Extract<ChatMarkupSegment, { type: 'party' }>
  interactive?: boolean
}): React.JSX.Element {
  const t = useT()
  const maps = useGameStore((state) => state.maps)
  const { partyTitle: displayName, activityLabel, nodeName } = useMemo(
    () => resolvePartyLinkDisplay(t, party, maps),
    [maps, party, t],
  )
  const memberCount = party.memberCount ?? 1
  const maxSlots = party.maxSlots ?? 3

  const handleClick = (e: React.MouseEvent | React.KeyboardEvent): void => {
    if (!interactive) return
    e.stopPropagation()
    const myParty = useSocialStore.getState().party
    if (myParty) {
      if (myParty.partyId === party.partyId) {
        useGameStore.getState().setNotice(t('combat.chat.partyAlreadyIn'))
      } else {
        useGameStore.getState().setNotice(t('combat.chat.partyLeaveFirst'))
      }
      useUiStore.getState().setActiveTab('social')
      useUiStore.getState().setSocialSubTab('party')
      return
    }
    gameClient.sendSocialAction('party.join', undefined, undefined, { partyId: party.partyId })
    useUiStore.getState().setActiveTab('social')
    useUiStore.getState().setSocialSubTab('party')
    useGameStore.getState().setNotice(t('combat.chat.partyJoinRequested'))
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (!interactive) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleClick(e)
    }
  }

  const tooltipContent = (
    <div className="chat-link-popover">
      <div className="chat-link-popover-header">
        <strong className="text-gold"><Icon name="social" size={12} /> {displayName}</strong>
      </div>
      <div className="chat-link-popover-body">
        {activityLabel && (
          <p>
            <span className="text-muted">{t('social.field.activity')}: </span>
            <span>{activityLabel}</span>
          </p>
        )}
        {nodeName && (
          <p>
            <span className="text-muted">{t('social.field.node')}: </span>
            <span>{nodeName}</span>
          </p>
        )}
        {Boolean(party.minValuation && party.minValuation > 0) && (
          <p>
            <span className="text-muted">{t('social.field.minValuation')}: </span>
            <span>{formatValuation(party.minValuation)}</span>
          </p>
        )}
        <p>
          <span className="text-muted">{t('social.field.openSlots')}: </span>
          <span>{memberCount} / {maxSlots}</span>
        </p>
      </div>
      {interactive && (
        <div className="chat-link-popover-hint">
          <small className="text-jade">{t('combat.chat.partyClickActionHint')}</small>
        </div>
      )}
    </div>
  )

  return (
    <FloatingTooltip placement="top" title={tooltipContent} tone="gold">
      <span
        aria-label={t('combat.chat.partyAria', {
          name: displayName,
          members: memberCount,
          slots: maxSlots,
        })}
        className="chat-party-link"
        onClick={interactive ? handleClick : undefined}
        onKeyDown={interactive ? handleKeyDown : undefined}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
      >
        <span className="chat-party-badge"><Icon name="social" size={10} /> {t('social.sub.party')}</span>
        <span className="chat-party-name">{displayName}</span>
        {activityLabel && <span className="chat-party-activity">{activityLabel}</span>}
        <span className="chat-party-slots">({memberCount}/{maxSlots})</span>
        <span className="chat-party-action-hint">{t('combat.chat.partyJoin')}</span>
      </span>
    </FloatingTooltip>
  )
})

/** 单条地点超链接胶囊 (ChatLocationReference) */
const ChatLocationReference = memo(function ChatLocationReference({
  location,
  interactive = true,
}: {
  location: Extract<ChatMarkupSegment, { type: 'location' }>
  interactive?: boolean
}): React.JSX.Element {
  const t = useT()
  const maps = useGameStore((state) => state.maps)
  const consciousnessLevel = useGameStore((state) =>
    resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0),
  )
  const currentWorldNodeId = useGameStore((state) => state.world?.nodeId ?? null)
  const target = useMemo(
    () =>
      resolveMapOrNodeTarget(maps, location.nodeId, (n) =>
        isWorldNodePerceived(n, consciousnessLevel, currentWorldNodeId),
      ),
    [consciousnessLevel, currentWorldNodeId, location.nodeId, maps],
  )
  const isPerceived = target ? target.isPerceived : true

  const candidateName = isDefaultZongmenResidenceLabel(location.name)
    ? t('social.zongmen.residenceLabel')
    : location.name
  const displayName = resolveLocalizedEntityName(
    t,
    'location',
    location.nodeId,
    candidateName,
    target?.node?.name ?? target?.map.name,
  )
  const localizedMapName = target?.node
    ? resolveLocalizedEntityName(t, 'location', target.map.mapId, target.map.name)
    : null
  const localizedDesc = target
    ? resolveLocalizedLocationDescription(t, target.map, target.node)
    : undefined
  const canLocate = Boolean(interactive && target?.targetNodeId)

  const handleClick = (e: React.MouseEvent | React.KeyboardEvent): void => {
    if (!canLocate || !target?.targetNodeId) return
    e.stopPropagation()
    const targetNode =
      target.node ?? target.map.nodes.find((n) => n.nodeId === target.targetNodeId) ?? null
    if (targetNode && !isWorldNodePerceived(targetNode, consciousnessLevel, currentWorldNodeId)) {
      useGameStore.getState().setNotice(t('common.net.cmdError.consciousnessTooLow'))
      return
    }
    useUiStore.getState().navigateToMapNode(target.targetNodeId)
    useGameStore.getState().setNotice(t('combat.chat.locationLocated', { name: displayName }))
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (!canLocate) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleClick(e)
    }
  }

  const hasPopoverBody = !isPerceived || Boolean(localizedMapName) || Boolean(localizedDesc)
  const tooltipContent = (
    <div className="chat-link-popover">
      <div className="chat-link-popover-header">
        <strong className="text-jade"><Icon name="pin" size={12} /> {displayName}</strong>
      </div>
      {hasPopoverBody && (
        <div className="chat-link-popover-body">
          {isPerceived ? (
            <>
              {localizedMapName && (
                <p>
                  <span className="text-muted">{t('social.field.region')}: </span>
                  <span>{localizedMapName}</span>
                </p>
              )}
              {localizedDesc && (
                <p className="chat-link-popover-desc">{localizedDesc}</p>
              )}
            </>
          ) : (
            <p className="chat-link-popover-desc">{t('common.net.cmdError.consciousnessTooLow')}</p>
          )}
        </div>
      )}
      {canLocate && isPerceived && (
        <div className="chat-link-popover-hint">
          <small className="text-jade">{t('combat.chat.locationClickActionHint')}</small>
        </div>
      )}
    </div>
  )

  return (
    <FloatingTooltip placement="top" title={tooltipContent} tone="jade">
      <span
        aria-label={t('combat.chat.locationAria', { name: displayName })}
        className="chat-location-link"
        onClick={canLocate ? handleClick : undefined}
        onKeyDown={canLocate ? handleKeyDown : undefined}
        role={canLocate ? 'button' : undefined}
        style={!canLocate ? { cursor: 'default' } : undefined}
        tabIndex={canLocate ? 0 : undefined}
      >
        <span className="chat-location-badge"><Icon name="pin" size={10} /> {t('combat.chat.locationBadge')}</span>
        <span className="chat-location-name">{displayName}</span>
      </span>
    </FloatingTooltip>
  )
})

/** 单条攻略超链接胶囊 (ChatGuideReference)：点击跳转「同道 → 攻略」并直达对应攻略详情 */
const ChatGuideReference = memo(function ChatGuideReference({
  guide,
  interactive = true,
}: {
  guide: Extract<ChatMarkupSegment, { type: 'guide' }>
  interactive?: boolean
}): React.JSX.Element {
  const t = useT()
  const displayTitle = guide.title || t('social.guide.untitledPreview')
  const isPaid = guide.unlockPrice > 0

  const handleClick = (e: React.MouseEvent | React.KeyboardEvent): void => {
    if (!interactive) return
    e.stopPropagation()
    useUiStore.getState().navigateToGuidePost(guide.postId)
  }

  const handleKeyDown = (e: React.KeyboardEvent): void => {
    if (!interactive) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleClick(e)
    }
  }

  const tooltipContent = (
    <div className="chat-link-popover">
      <div className="chat-link-popover-header">
        <strong className="text-gold"><Icon name="codex" size={12} /> {displayTitle}</strong>
      </div>
      <div className="chat-link-popover-body">
        <p className="chat-guide-popover-price">
          {isPaid ? (
            <>
              <ItemIcon itemId="currency.spirit-stone" />
              <span>{t('combat.chat.guidePriceLabel', { price: formatNumber(guide.unlockPrice) })}</span>
            </>
          ) : (
            <span className="text-jade">{t('combat.chat.guideFreeLabel')}</span>
          )}
        </p>
      </div>
      {interactive && (
        <div className="chat-link-popover-hint">
          <small className="text-jade">{t('combat.chat.guideClickActionHint')}</small>
        </div>
      )}
    </div>
  )

  return (
    <FloatingTooltip placement="top" title={tooltipContent} tone="gold">
      <span
        aria-label={t('combat.chat.guideAria', { title: displayTitle })}
        className={`chat-guide-link${isPaid ? ' is-paid' : ''}`}
        onClick={interactive ? handleClick : undefined}
        onKeyDown={interactive ? handleKeyDown : undefined}
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
      >
        <span className="chat-guide-badge"><Icon name="codex" size={10} /> {t('combat.chat.guideBadge')}</span>
        <span className="chat-guide-name">{displayTitle}</span>
        {isPaid ? (
          <span className="chat-guide-price">
            <ItemIcon itemId="currency.spirit-stone" />
            <span>{formatNumber(guide.unlockPrice)}</span>
          </span>
        ) : (
          <span className="chat-guide-free">{t('social.guide.badgeFree')}</span>
        )}
      </span>
    </FloatingTooltip>
  )
})

/**
 * 传音输入框原子微件预览渲染器 (ChatMarkupTokenPreview)
 *
 * 与最终消息正文共用同一套胶囊组件与视觉样式，保证输入框内所见即所得；
 * 预览态下禁用胶囊的页面跳转，图片/表情包渲染为紧凑行内缩略芯片（悬停看预览）。
 */
export const ChatMarkupTokenPreview = memo(function ChatMarkupTokenPreview({
  segment,
}: {
  segment: ChatTokenSegment
}): React.JSX.Element | null {
  if (segment.type === 'item') {
    return (
      <ItemReference
        disableActionMenu
        enhancementLevel={segment.enhancementLevel}
        itemId={segment.itemId}
      />
    )
  }
  if (segment.type === 'order') {
    return <ChatOrderReference interactive={false} order={segment} />
  }
  if (segment.type === 'party') {
    return <ChatPartyReference interactive={false} party={segment} />
  }
  if (segment.type === 'location') {
    return <ChatLocationReference interactive={false} location={segment} />
  }
  if (segment.type === 'guide') {
    return <ChatGuideReference guide={segment} interactive={false} />
  }
  if (segment.type === 'qqEmoji') {
    return <QqEmoji name={segment.name} />
  }
  if (segment.type === 'sticker') {
    return (
      <FloatingTooltip
        placement="top"
        title={<ChatSticker className="chat-input-sticker-popover-img" url={segment.url} />}
      >
        <span className="chat-input-sticker-chip">
          <ChatSticker className="chat-input-sticker-thumb" url={segment.url} />
        </span>
      </FloatingTooltip>
    )
  }
  return null
})

/**
 * 传音正文富文本渲染组件 (ChatMessageBody)
 *
 * 将传音文本中的 {{item:...}}、{{order:...}}、{{party:...}}、{{location:...}} 与 {{guide:...}} 标记解析并渲染为带交互的修仙风格超链接胶囊。
 */
export const ChatMessageBody = memo(function ChatMessageBody({
  body,
  compact = false,
}: {
  body: string
  compact?: boolean
}): React.JSX.Element {
  const segments = useMemo(() => parseChatMarkup(body), [body])
  const t = useT()

  if (segments.length === 0) return <>{body}</>
  if (segments.length === 1 && segments[0].type === 'text') {
    return <>{segments[0].text}</>
  }

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'text') {
          return <span key={idx}>{seg.text}</span>
        }
        if (seg.type === 'item') {
          return (
            <ItemReference
              enhancementLevel={seg.enhancementLevel}
              itemId={seg.itemId}
              key={idx}
            />
          )
        }
        if (seg.type === 'order') {
          return <ChatOrderReference key={idx} order={seg} />
        }
        if (seg.type === 'party') {
          return <ChatPartyReference key={idx} party={seg} />
        }
        if (seg.type === 'location') {
          return <ChatLocationReference key={idx} location={seg} />
        }
        if (seg.type === 'guide') {
          return <ChatGuideReference guide={seg} key={idx} />
        }
        if (seg.type === 'sticker') {
          return compact ? <span key={idx}>{t('combat.chat.quoteImage')}</span> : <ChatSticker key={idx} url={seg.url} zoomable />
        }
        if (seg.type === 'qqEmoji') {
          return <QqEmoji key={idx} name={seg.name} />
        }
        return null
      })}
    </>
  )
})
