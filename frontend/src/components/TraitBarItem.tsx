import React, { memo, useCallback } from 'react'
import {
  formatTraitDescription,
  getExpForNextTraitLevel,
  getTraitLevelScale,
  TRAIT_DEFINITIONS,
  type TraitMeta,
} from '../game/combatConstants'
import { FloatingInfoCard, FloatingPopover, FloatingTooltip, type FloatingAsideCard, type FloatingTone } from './FloatingPopover'
import { createStandaloneBuffAsideCard, extractBuffBonusItems } from './ItemDisplay'
import { getT, useT } from '../i18n'
import { formatNumber } from '../game/format'
import { isBuffEffectChannel, type BuffEffectEntry } from '../game/buffChannels'
import { isExternalLocaleActive, resolveLocalizedEntityName } from '../game/entityNames'
import { traitMainTagLabel, traitSecondaryTagLabel } from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { ValueText } from './ValueText'
export interface TraitBarItemProps {
  /** 特质定义 */
  def: TraitMeta
  /** 特质当前等级 (>= 1) */
  level?: number
  /** 当前累积经验 (用于升级进度细条) */
  exp?: number
  /** 觉醒抽取获得数量 (awaken 模式使用) */
  quantity?: number
  /** 是否为本次新觉醒解锁 (展示 NEW 斜角标) */
  isNew?: boolean
  /** 展示模式：awaken(觉醒抽卡) | insight(内视配置) | codex(万象图鉴) */
  mode?: 'awaken' | 'insight' | 'codex'
  /** 是否已被装配 */
  isEquipped?: boolean
  /** 是否允许点击交互/装配 */
  disabled?: boolean
  /** 快捷操作标签，如 "卸下" 或 "装备" */
  actionLabel?: string
  /** 点击整条回调 */
  onClick?: () => void
  /** 点击右侧快捷操作按钮回调 */
  onAction?: () => void
  /** 稳定特质切换回调（透传 (traitId, cost)，避免列表内联闭包破坏 React.memo） */
  onToggleTrait?: (traitId: string, cost: number) => void
  /** 自定义类名 */
  className?: string
  /** 动画延迟样式（觉醒抽卡逐条弹入使用） */
  style?: React.CSSProperties
}

export const TRAIT_QUALITY_TONE_MAP: Record<number, FloatingTone> = {
  1: 'muted',
  2: 'jade',
  3: 'qi',
  4: 'purple',
  5: 'gold',
  6: 'crimson',
}

/**
 * 统一构造特质图鉴级主悬浮信息卡 (TraitInfoCard)
 * 供觉醒/内视/图鉴长条 TraitBarItem 与富文本引用 TraitReference 共用，保证口径零漂移。
 */
export const TraitInfoCard = memo(function TraitInfoCard({
  def,
  level = 1,
  actionLabel,
  isEquipped = false,
  disabled = false,
  onAction,
}: {
  def: TraitMeta
  level?: number
  actionLabel?: string
  isEquipped?: boolean
  disabled?: boolean
  onAction?: () => void
}): React.JSX.Element {
  const t = useT()
  const catalog = useTraitCatalogValue(true, def.id)
  const tagged = catalog?.byId.get(def.id)
  const quality = def.quality ?? 1
  const tone = TRAIT_QUALITY_TONE_MAP[quality] ?? 'muted'
  const qualityName = t(`insight.traits.qualityQ${quality}`)
  const desc = TRAIT_DEFINITIONS[def.id] ? formatTraitDescription(def.id, level) : def.description
  const showGrowth = level > 1 && def.id !== 'trait.qingtianzhinu'
  const displayName = resolveLocalizedEntityName(t, 'trait', def.id, def.name)
  const colon = isExternalLocaleActive() ? ': ' : '：'

  return (
    <FloatingInfoCard
      badge={qualityName}
      badgeTone={tone}
      description={<ValueText text={desc} />}
      lines={catalog && tagged ? [
        `${t('app.traitTags.mainLabel')}${colon}${tagged.mainTagIds.map(id => traitMainTagLabel(t, id)).join(' · ')}`,
        `${t('app.traitTags.secondaryLabel')}${colon}${tagged.secondaryTagIds.map(id =>
          traitSecondaryTagLabel(t, { id, name: catalog.secondaryTagNames.get(id)! })).join(' · ')}`,
      ] : undefined}
      footer={
        (showGrowth || actionLabel) ? (
          <div className="trait-popover-footer">
            {showGrowth && (
              <div className="trait-popover-scale-hint">
                {t('insight.traits.levelGrowHint', { scale: ((getTraitLevelScale(level) - 1) * 100).toFixed(0) })}
              </div>
            )}
            {actionLabel && (
              <button
                className={`trait-popover-action-btn ${isEquipped ? 'is-unequip' : 'is-equip'}`}
                disabled={disabled}
                onClick={e => {
                  e.stopPropagation()
                  onAction?.()
                }}
                type="button"
              >
                {actionLabel}
              </button>
            )}
          </div>
        ) : undefined
      }
      subtitle={`${t('insight.traits.capacityLabel')}${colon}${def.cost} ${t('insight.traits.pointUnit')}`}
      title={displayName}
    />
  )
})
/**
 * 构造特质关联的独立 Buff / 状态附属悬浮卡片 (Aside Card)
 * 只要特质带有 Buff（如看不到我关联隐身 Buff），Hover 时统一通过独立副窗口呈现，杜绝仅在自身描述中单薄交代的割裂表现。
 */
export function resolveTraitAsideCards(def: TraitMeta, level = 1): FloatingAsideCard[] {
  const t = getT()
  const cards: FloatingAsideCard[] = []
  if (def.id === 'trait.qingtianzhinu') {
    const guardName = t('combat.trigger.buff.buff.qingtian')
    return [
      createStandaloneBuffAsideCard({
        id: 'aside-trait-buff-qingtian', kind: 'buff', name: guardName,
        subtitle: t('game.traitMechanics.qingtianGuard'),
        items: extractBuffBonusItems({
          buffId: 'buff.qingtian', name: guardName, stacks: 1, isPerStack: true,
          effects: [{ channel: 'defensePostRatio', value: 0.01 }, { channel: 'magicResistancePostRatio', value: 0.01 }],
        }),
      }),
      createStandaloneBuffAsideCard({
        id: 'aside-trait-buff-qingtian-zhinu', kind: 'state',
        name: t('combat.trigger.buff.buff.qingtian-zhinu'),
        subtitle: t('game.traitMechanics.qingtianRage'),
        items: extractBuffBonusItems({
          buffId: 'buff.qingtian-zhinu',
          name: t('combat.trigger.buff.buff.qingtian-zhinu'),
          stacks: 1,
          isPerStack: true,
        }),
      }),
    ]
  }
  if (def.buff) {
    const buff = def.buff
    const displayName = resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name || t('combat.trait.stateMark'))
    const effects: BuffEffectEntry[] = []
    for (const [key, value] of Object.entries(buff)) {
      if (!isBuffEffectChannel(key) || typeof value !== 'number') continue
      // 特质只成长正向授予值，燃烧的每层威力与移形的固定 2× 闪避均不随等级再次放大。
      const scaled = value > 0 && key !== 'fireSpellDamagePerSecond' && !(buff.buffId === 'buff.yixing' && key === 'evasionPostRatio')
        ? value * getTraitLevelScale(level)
        : value
      effects.push({ channel: key, value: scaled })
    }
    const isPerStack = def.id === 'trait.woyaodashige' || def.id === 'trait.ranhun' || def.id === 'trait.yangjianshu'
    const items = extractBuffBonusItems({
      buffId: buff.buffId,
      name: displayName,
      effects,
      stacks: 1,
      isPerStack,
    })
    if (items.length > 0) {
      const kind = buff.buffId === 'buff.ranhun'
        ? 'debuff'
        : (buff.buffId === 'buff.yixing' || buff.buffId === 'buff.yinshen' || buff.buffId === 'buff.jianyi')
          ? 'buff'
          : 'state'
      const durationSeconds = def.id === 'trait.bukandaowo' && buff.durationSeconds
        ? +(buff.durationSeconds * getTraitLevelScale(level)).toFixed(1)
        : buff.durationSeconds
      let subtitle: string | undefined
      if (def.id === 'trait.yusuzebuda') subtitle = t('game.abilityAside.permanentInCombat')
      else if (def.id === 'trait.woyaodashige') subtitle = t('game.abilityAside.perExtraEnemyStack')
      else if (def.id === 'trait.dantiaowang') subtitle = t('game.abilityAside.duelCondition')
      else if (def.id === 'trait.xuyi') subtitle = t('game.abilityAside.xuyiSubtitle')
      else if (def.id === 'trait.shengjizhanfang') subtitle = t('game.abilityAside.shengjizhanfangSubtitle')

      cards.push(
        createStandaloneBuffAsideCard({
          id: `aside-trait-buff-${def.id}`,
          name: displayName,
          kind,
          durationSeconds,
          refreshOnStack: buff.buffId === 'buff.yixing' || buff.buffId === 'buff.ranhun' || buff.buffId === 'buff.jianyi',
          subtitle,
          items,
        })
      )
    }
  }

  return cards
}

/**
 * 特质长条展示单元 (TraitBarItem)
 * 统一用于：觉醒石抽取展示、内视特质面板配置、万象图鉴特质浏览
 */
export const TraitBarItem = memo(function TraitBarItem({
  def,
  level = 1,
  exp = 0,
  quantity,
  isNew = false,
  mode = 'insight',
  isEquipped = false,
  disabled = false,
  actionLabel,
  onClick,
  onAction,
  onToggleTrait,
  className = '',
  style,
}: TraitBarItemProps): React.JSX.Element {
  const t = useT()
  const quality = def.quality ?? 1
  const qualityName = t(`insight.traits.qualityQ${quality}`)
  const displayName = resolveLocalizedEntityName(t, 'trait', def.id, def.name)
  const reqExp = getExpForNextTraitLevel(level)
  const expProgress = Math.min(100, Math.max(0, (exp / reqExp) * 100))
  const renderAsideCards = useCallback(() => resolveTraitAsideCards(def, level), [def, level, t])

  const resolvedOnAction = useCallback(() => {
    if (disabled) return
    if (onAction) onAction()
    else onToggleTrait?.(def.id, def.cost)
  }, [disabled, onAction, onToggleTrait, def.id, def.cost])

  const isRowClickable = Boolean(onClick || (!actionLabel && onToggleTrait))

  const handleRowActivate = useCallback(() => {
    if (disabled) return
    if (onClick) onClick()
    else if (!actionLabel && onToggleTrait) onToggleTrait(def.id, def.cost)
  }, [disabled, onClick, actionLabel, onToggleTrait, def.id, def.cost])

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.target !== e.currentTarget) return
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      handleRowActivate()
    }
  }

  // 浮层内容构建
  const popoverContent = (
    <TraitInfoCard
      actionLabel={actionLabel}
      def={def}
      disabled={disabled}
      isEquipped={isEquipped}
      level={level}
      onAction={onAction || onToggleTrait ? resolvedOnAction : undefined}
    />
  )

  const handleActionClick = (e: React.MouseEvent) => {
    e.stopPropagation()
    resolvedOnAction()
  }

  return (
    <FloatingPopover asideCards={renderAsideCards} content={popoverContent} disabled={false} displayContents interactive size="small">
      <div
        aria-disabled={isRowClickable && disabled ? true : undefined}
        aria-pressed={isRowClickable && mode === 'insight' ? isEquipped : undefined}
        className={`trait-bar-item trait-quality--q${quality} ${mode === 'awaken' ? 'is-awaken-mode' : ''} ${
          isEquipped ? 'is-equipped' : ''
        } ${isNew ? 'has-new-ribbon' : ''} ${disabled ? 'is-disabled' : ''} ${
          mode === 'codex' && level === 0 ? 'is-uncollected' : ''
        } ${isRowClickable ? 'is-clickable' : ''} ${className}`.trim()}
        onClick={isRowClickable && !disabled ? handleRowActivate : undefined}
        onKeyDown={isRowClickable ? handleRowKeyDown : undefined}
        role={isRowClickable ? 'button' : undefined}
        style={style}
        tabIndex={isRowClickable ? (disabled ? -1 : 0) : undefined}
      >
        {/* NEW 斜角标 */}
        {isNew && (
          <div className="trait-bar-ribbon-wrap" aria-hidden="true">
            <span className="trait-bar-ribbon-badge">NEW</span>
          </div>
        )}

        {/* 品阶标签 */}
        <span className="trait-bar-quality-tag">{qualityName}</span>

        {/* 特质名称 */}
        <strong className="trait-bar-name">{displayName}</strong>

        {/* 消耗点数（内视和图鉴中展示） */}
        {mode !== 'awaken' && <span className="trait-bar-cost">{t('insight.traits.costValue', { cost: def.cost })}</span>}

        {/* 抽取模式展示数量 */}
        {mode === 'awaken' && quantity !== undefined && (
          <span className="trait-bar-quantity tone-gold">×{formatNumber(quantity, { showDecimals: false })}</span>
        )}

        {/* 内视模式展示 Lv 与操作状态 */}
        {mode === 'insight' && (
          <div className="trait-bar-insight-right">
            <span className="trait-bar-level">Lv.{level}</span>
            {actionLabel && (
              <button
                className={`trait-bar-action-btn ${isEquipped ? 'is-unequip' : 'is-equip'}`}
                disabled={disabled}
                onClick={handleActionClick}
                type="button"
              >
                {actionLabel}
              </button>
            )}
          </div>
        )}

        {/* 图鉴模式 */}
        {mode === 'codex' && (
          <div className="trait-bar-codex-right">
            {level > 0 ? (
              <span className="trait-bar-level">Lv.{level}</span>
            ) : (
              <span className="trait-bar-unlocked-state text-dim">{t('app.codex.uncollected')}</span>
            )}
          </div>
        )}

        {/* 底部细横条：升级进度（仅内视模式且非禁用时渲染） */}
        {mode === 'insight' && (
          <FloatingTooltip
            displayContents
            title={`${t('insight.traits.expLabel')}${isExternalLocaleActive() ? ': ' : '：'}${formatNumber(exp, { showDecimals: false })} / ${formatNumber(reqExp, { showDecimals: false })} (${expProgress.toFixed(0)}%)`}
          >
            <div className="trait-bar-exp-track" aria-hidden="true">
              <div
                className="trait-bar-exp-fill"
                style={{ width: `${expProgress}%` }}
              />
            </div>
          </FloatingTooltip>
        )}
      </div>
    </FloatingPopover>
  )
})
