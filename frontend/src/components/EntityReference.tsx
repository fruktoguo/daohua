import { memo, useCallback, useMemo, type KeyboardEvent, type ReactNode } from 'react'
import { getBuildingBonusFormulas } from '../game/buildingCalculations'
import { resolveBuildingIconUrl } from '../game/buildingIcons'
import { formatRealmUnlockCondition } from '../game/codexCalculations'
import { attackConversionPresentation } from '../game/combatAbilityRules'
import { TRAIT_DEFINITIONS } from '../game/combatConstants'
import { displayTraitDefinition } from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { describeAbility, formatNumber, resolveTriggerBuffName } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import {
  isDefaultZongmenResidenceLabel,
  isExternalLocaleActive,
  resolveEntityName,
  resolveLocalizedEntityName,
  resolveLocalizedLocationDescription,
  resolveMapOrNodeTarget,
  stripPerCasterBuffSuffix,
} from '../game/entityNames'
import { isWorldNodePerceived } from '../game/queueLocation'
import {
  findAbilityInCatalog,
  findActionInCatalog,
  findCombatantInCatalog,
  findEncounterInCatalog,
  resolveActionDefinition,
  resolveActionLevel,
  resolveAssetLabel,
} from '../game/ids'
import { resolveItemIconUrl } from '../game/itemIcons'
import type {
  ActionDefinition,
  ActionYield,
  BuildingDefinition,
  CombatAbilityDefinition,
  CombatEquipmentDefinition,
  ItemDefinition,
} from '../game/types'
import { useT, type TFunction } from '../i18n'
import { parseLogTemplate, type LogSegment } from '../logging/gameLogService'
import { useUiStore } from '../uiStore'
import { createAbilityBuffAsideCards, resolveAbilityAsideCards } from './EffectTooltip'
import {
  FloatingInfoCard,
  FloatingPopover,
  FloatingTooltip,
  type FloatingAsideCard,
  type FloatingTone,
} from './FloatingPopover'
import {
  BonusAsideList,
  ItemIcon,
  ItemReference,
  describeItemEffects,
  extractBuffBonusItems,
  resolveEquipmentPassiveAsideCards,
  resolveItemAsideCards,
} from './ItemDisplay'
import { MonsterTooltipTarget } from './MonsterDisplay'
import { PillBonusLabel, type PillTone } from './PillLabel'
import { RootAspectRadarChart } from './RootAspectRadarChart'
import { StatGlyph, resolveStatGlyph } from './StatGlyph'
import { TraitInfoCard, resolveTraitAsideCards } from './TraitBarItem'
import { ValueText } from './ValueText'

/** 导出统一的富文本片段类型，供日志、战斗记录与更新日志等富文本容器共享。 */
export type RichContentSegment = LogSegment

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(' ')
}

function resolveBuildingGroupLabel(group: string, t: TFunction): string {
  if (group === 'production') return t('combat.nearby.groupProduction')
  if (group === 'combat') return t('combat.nearby.groupCombat')
  return t('combat.nearby.groupOther')
}

function resolveActionTypeLabel(actionType: ActionDefinition['type'], t: TFunction): string {
  switch (actionType) {
    case 'cultivation': return t('app.changelog.ref.actionTypeCultivation')
    case 'exploration': return t('app.changelog.ref.actionTypeExploration')
    case 'alchemy': return t('app.changelog.ref.actionTypeAlchemy')
    case 'combat': return t('app.changelog.ref.actionTypeCombat')
    case 'enhancement': return t('app.changelog.ref.actionTypeEnhancement')
    default: return actionType
  }
}

function formatActionYieldSummary(
  yieldEntry: ActionYield,
  items: readonly ItemDefinition[],
  equipment: readonly CombatEquipmentDefinition[],
  t: TFunction,
): string | null {
  switch (yieldEntry.kind) {
    case 'experience': {
      const pct = yieldEntry.percentage ?? (yieldEntry.ratio ? Math.round(yieldEntry.ratio * 100) : null)
      const label = t('app.changelog.ref.yieldExperience')
      return pct ? `${label} (${t('app.changelog.ref.yieldRatioPercent', { percent: formatNumber(pct) })})` : label
    }
    case 'rootexp': {
      const aspect = yieldEntry.aspect === 'attack' ? 'strength' : (yieldEntry.aspect ?? 'stamina')
      const aspectName = t(`insight.root.${aspect}.name`)
      const pct = yieldEntry.percentage ?? (yieldEntry.ratio ? Math.round(yieldEntry.ratio * 100) : null)
      return pct ? `${aspectName} (${t('app.changelog.ref.yieldRatioPercent', { percent: formatNumber(pct) })})` : aspectName
    }
    case 'mana':
      return t('app.changelog.ref.yieldMana', { amount: formatNumber(yieldEntry.amount) })
    case 'hitpoints':
      return t('app.changelog.ref.yieldHp', { amount: formatNumber(yieldEntry.amount) })
    case 'item': {
      if (!yieldEntry.id) return null
      const itemName = resolveAssetLabel(yieldEntry.id, items, equipment)
      return yieldEntry.amount > 1 ? `${itemName} ×${formatNumber(yieldEntry.amount)}` : itemName
    }
    case 'buff':
      return yieldEntry.id
        ? resolveLocalizedEntityName(t, 'buff', yieldEntry.id, yieldEntry.name, resolveTriggerBuffName(yieldEntry.id))
        : (yieldEntry.name ?? null)
    default:
      return null
  }
}

export interface AbilityInfoCardProps {
  /** 功法技能静态配置定义 */
  ability: CombatAbilityDefinition
  /** 展示等级（默认 1 级基础口径，战报与更新日志与图鉴一致） */
  level?: number
  /** 覆写右上角徽记文案 */
  badge?: ReactNode
  /** 覆写徽记色调 */
  badgeTone?: FloatingTone
  /** 插入描述区下方的附加区块（如图鉴解锁条件胶囊） */
  extraDescription?: ReactNode
  /** 侧栏已挂载内功常驻增益副卡时隐藏主卡重复的 bonuses 行 */
  hideBonuses?: boolean
  /** 底部操作或状态插槽 */
  footer?: ReactNode
  className?: string
}

/**
 * 功法技能图鉴级主悬浮卡片：复用 describeAbility 与六维雷达图，
 * 供万象图鉴、实时日志与更新日志引用共享，避免卡片结构重复实现。
 */
export const AbilityInfoCard = memo(function AbilityInfoCard({
  ability,
  level = 1,
  badge,
  badgeTone = 'qi',
  extraDescription,
  hideBonuses = false,
  footer,
  className,
}: AbilityInfoCardProps): React.JSX.Element {
  const t = useT()
  const tooltip = useMemo(() => describeAbility(ability, level), [ability, level, t])

  return (
    <FloatingInfoCard
      badge={badge ?? tooltip.badge}
      badgeTone={badgeTone}
      className={className}
      titleIcon={resolveItemIconUrl(ability.abilityId)}
      description={
        <div>
          {tooltip.description && (
            <div className="codex-effect-text" style={{ marginBottom: 6 }}>
              <ValueText className="effect-value-capsule" text={tooltip.description} />
            </div>
          )}
          {tooltip.radarMultipliers && (
            <RootAspectRadarChart
              efficiency={tooltip.radarEfficiency}
              multipliers={tooltip.radarMultipliers}
            />
          )}
          {extraDescription}
        </div>
      }
      footer={footer}
      lines={[
        ...(tooltip.lines?.map(line => (
          <ValueText className="effect-value-capsule" key={line} text={line} />
        )) ?? []),
        ...(!hideBonuses
          ? (tooltip.bonuses?.map(bonus => {
              const glyph = resolveStatGlyph(bonus.key) || resolveStatGlyph(bonus.label)
              return (
                <PillBonusLabel
                  icon={glyph ? <StatGlyph glyph={glyph} size={14.5} /> : undefined}
                  key={bonus.key}
                  label={bonus.label}
                  tone={bonus.tone as PillTone}
                  value={bonus.value}
                />
              )
            }) ?? [])
          : []),
      ]}
      title={tooltip.title}
    />
  )
})

export interface BuildingInfoCardProps {
  /** 公共建筑静态配表定义 */
  building: BuildingDefinition
  /** 物品目录（用于解析一级建造材料图标与名称） */
  items?: readonly ItemDefinition[]
  /** 覆写徽记文案（默认使用所需境界门槛） */
  badge?: ReactNode
  /** 覆写徽记色调 */
  badgeTone?: FloatingTone
  /** 附加解锁状态节点（供万象图鉴注入） */
  unlockCondition?: ReactNode
  className?: string
}

/**
 * 公共建筑图鉴级主悬浮卡片：复用 getBuildingBonusFormulas（1 级基准 + 每级增幅）与建造材料清单，
 * 供万象图鉴与富文本建筑引用共用。
 */
export const BuildingInfoCard = memo(function BuildingInfoCard({
  building,
  items = [],
  badge,
  badgeTone = 'jade',
  unlockCondition,
  className,
}: BuildingInfoCardProps): React.JSX.Element {
  const t = useT()
  const groupLabel = resolveBuildingGroupLabel(building.group, t)
  const bonusFormulas = useMemo(
    () => getBuildingBonusFormulas(building, (key, def) => t(key) || def),
    [building, t],
  )
  const defaultBadge = formatRealmUnlockCondition(building.requiredRealmLevel)

  return (
    <FloatingInfoCard
      badge={badge ?? defaultBadge}
      badgeTone={badgeTone}
      className={className}
      description={
        <div>
          {building.description && (
            <div style={{ marginBottom: 6, color: 'var(--text-dim)', fontSize: 'var(--text-sm)', lineHeight: 1.5 }}>
              {building.description}
            </div>
          )}

          {bonusFormulas.length > 0 ? (
            <div className="codex-hover-section" style={{ marginTop: 0, paddingTop: 4, borderTop: 'none', marginBottom: 6 }}>
              <span className="codex-hover-title">{t('app.codex.buildingEffect')}</span>
              <div className="codex-building-bonus-list">
                {bonusFormulas.map(formula => (
                  <span className="codex-building-bonus-row" key={formula.key}>
                    <PillBonusLabel
                      icon={<StatGlyph glyph={formula.glyph} size={14} />}
                      label={formula.label}
                      tone={formula.tone}
                      value={formula.baseText}
                    />
                    {formula.growthText && (
                      <span className="codex-building-bonus-growth">
                        {t('app.codex.buildingBonusGrowth', { value: formula.growthText })}
                      </span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          ) : building.effect ? (
            <div className="codex-hover-section" style={{ marginTop: 0, paddingTop: 4, borderTop: 'none', marginBottom: 6 }}>
              <span className="codex-hover-title">{t('app.codex.buildingEffect')}</span>
              <div className="codex-effect-text">{building.effect}</div>
            </div>
          ) : null}

          {building.materials && building.materials.length > 0 && (
            <div className="codex-hover-section" style={{ marginTop: 0, paddingTop: 4, borderTop: 'none', marginBottom: 6 }}>
              <span className="codex-hover-title">{t('app.codex.buildingMaterials')}: </span>
              <div className="codex-chips-wrap">
                {building.materials.map(mat => {
                  const matName = resolveAssetLabel(mat.itemId, items)
                  return (
                    <span className="codex-chip" key={mat.itemId}>
                      <ItemIcon itemId={mat.itemId} />
                      {matName} ×{formatNumber(mat.quantity)}
                    </span>
                  )
                })}
              </div>
            </div>
          )}

          {unlockCondition}
        </div>
      }
      stats={[
        { label: t('app.codex.buildingType'), value: groupLabel, tone: 'muted' },
        { label: t('app.codex.buildingTier'), value: `Lv. ${building.requiredRealmLevel}`, tone: 'gold' },
      ]}
      subtitle={t('app.codex.buildingSubtitle', { group: groupLabel })}
      title={building.name}
      titleIcon={resolveBuildingIconUrl(building.buildingId)}
    />
  )
})

/** 行内功法/神通引用组件：悬浮展示完整图鉴级主卡与战内 Buff/变招副卡片。 */
export const AbilityReference = memo(function AbilityReference({
  abilityId,
  label,
  level = 1,
  className,
}: {
  abilityId: string
  label?: string
  level?: number
  className?: string
}): React.JSX.Element {
  const t = useT()
  const ability = useGameStore(state => findAbilityInCatalog(state.abilities, abilityId))
  const displayLabel = resolveLocalizedEntityName(t, 'ability', abilityId, label, ability?.name)

  const renderAsideCards = useCallback(
    () => (ability ? resolveAbilityAsideCards(ability, undefined, 'qi', level) : []),
    [ability, level, t],
  )

  if (!ability) {
    return (
      <FloatingTooltip placement="top" title={t('combat.log.abilityTooltip', { label: displayLabel })} tone="qi">
        <span className={joinClasses('log-reference log-reference--ability', className)}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  return (
    <FloatingPopover
      asideCards={renderAsideCards}
      closeDelay={120}
      content={<AbilityInfoCard ability={ability} hideBonuses level={level} />}
      gap={8}
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
      trigger="hover"
      triggerClassName={joinClasses('log-reference log-reference--ability', className)}
    >
      <ItemIcon itemId={abilityId} />
      {displayLabel}
    </FloatingPopover>
  )
})

/** 行内妖兽/遭遇战引用组件：直接复用 MonsterTooltipTarget，完整展示属性、技能与掉落详情。 */
export const DungeonReference = memo(function DungeonReference({
  dungeonId,
  label,
  className,
}: {
  dungeonId: string
  label?: string
  className?: string
}): React.JSX.Element {
  const t = useT()
  const dungeons = useGameStore(state => state.dungeons)
  const maps = useGameStore(state => state.maps)
  const dungeon = useMemo(
    () => dungeons?.find(entry => entry.dungeonId === dungeonId),
    [dungeonId, dungeons],
  )
  const displayLabel = resolveLocalizedEntityName(t, 'dungeon', dungeonId, label, dungeon?.name)
  const classes = joinClasses('log-reference log-reference--dungeon', className)

  if (!dungeon) {
    return (
      <FloatingTooltip placement="top" title={t('combat.dungeon.modalTitle', { name: displayLabel })} tone="gold">
        <span className={classes}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  const nodeDef = maps
    ?.find(m => m.nodes.some(n => n.nodeId === dungeon.nodeId))
    ?.nodes.find(n => n.nodeId === dungeon.nodeId)
  const nodeName = dungeon.nodeId
    ? resolveLocalizedEntityName(t, 'location', dungeon.nodeId, nodeDef?.name)
    : undefined
  const descKey = `game.dungeon.${dungeonId}.description`
  const localizedDesc = isExternalLocaleActive() && t(descKey) !== descKey
    ? t(descKey)
    : dungeon.description
  const localizedTitle = resolveLocalizedEntityName(t, 'dungeon', dungeonId, dungeon.name)

  return (
    <FloatingPopover
      closeDelay={120}
      content={
        <FloatingInfoCard
          badge={`Lv.${dungeon.baseLevel}`}
          badgeTone="gold"
          description={
            localizedDesc ? (
              <div className="codex-effect-text">{localizedDesc}</div>
            ) : undefined
          }
          stats={[
            { label: t('combat.dungeon.waveSelectLabel'), value: formatNumber(dungeon.totalWaves), tone: 'qi' },
            { label: t('combat.dungeon.clearExpLabel'), value: formatNumber(dungeon.baseRewards.experience), tone: 'jade' },
            { label: t('combat.dungeon.clearStoneLabel'), value: formatNumber(dungeon.baseRewards.spiritStones), tone: 'gold' },
          ]}
          subtitle={nodeName ? t('combat.dungeon.nodeLabel', { name: nodeName }) : undefined}
          title={localizedTitle}
        />
      }
      gap={8}
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
      tabIndex={0}
      trigger="hover"
      triggerClassName={classes}
    >
      {displayLabel}
    </FloatingPopover>
  )
})

export const EnemyReference = memo(function EnemyReference({
  enemyId,
  kind = 'enemy',
  label,
  className,
}: {
  enemyId: string
  kind?: 'enemy' | 'encounter'
  label?: string
  className?: string
}): React.JSX.Element {
  const t = useT()
  const encounters = useGameStore(state => state.encounters)
  const maps = useGameStore(state => state.maps)
  if (enemyId.startsWith('dungeon.')) {
    return <DungeonReference className={className} dungeonId={enemyId} label={label} />
  }
  const encounter = kind === 'encounter' ? findEncounterInCatalog(encounters, enemyId) : undefined
  const combatant = findCombatantInCatalog(encounters, maps, enemyId)
  const monster = encounter?.enemy ?? combatant
  const displayLabel = kind === 'encounter'
    ? resolveLocalizedEntityName(t, kind, enemyId, label, encounter?.name, monster?.name)
    : resolveLocalizedEntityName(t, kind, enemyId, label, monster?.name, encounter?.name)
  const classes = joinClasses(`log-reference log-reference--${kind}`, className)

  if (monster) {
    return (
      <MonsterTooltipTarget
        monster={monster}
        placement="bottom"
        triggerClassName={classes}
      >
        {displayLabel}
      </MonsterTooltipTarget>
    )
  }

  return (
    <FloatingTooltip placement="top" title={t('combat.log.enemyTooltip', { label: displayLabel })} tone="gold">
      <span className={classes}>{displayLabel}</span>
    </FloatingTooltip>
  )
})

/** 行内特质引用组件：悬浮复用 TraitInfoCard 与关联战内 Buff 副卡，保留品质高亮色调。 */
export const TraitReference = memo(function TraitReference({
  traitId,
  label,
  level = 1,
  className,
}: {
  traitId: string
  label?: string
  level?: number
  className?: string
}): React.JSX.Element {
  const t = useT()
  const catalog = useTraitCatalogValue(!TRAIT_DEFINITIONS[traitId], traitId)
  const def = displayTraitDefinition(catalog, traitId)
  const displayLabel = resolveLocalizedEntityName(t, 'trait', traitId, label, def?.name)

  const renderAsideCards = useCallback(
    () => (def ? resolveTraitAsideCards(def, level) : []),
    [def, level, t],
  )

  if (!def) {
    return (
      <FloatingTooltip placement="top" title={t('app.changelog.ref.traitTooltip', { label: displayLabel })} tone="gold">
        <span className={joinClasses('log-reference log-reference--trait', className)}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  return (
    <FloatingPopover
      asideCards={renderAsideCards}
      closeDelay={120}
      content={<TraitInfoCard def={def} level={level} />}
      gap={8}
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
      tabIndex={0}
      trigger="hover"
      triggerClassName={joinClasses('log-reference log-reference--trait', `log-reference--trait-q${def.quality}`, className)}
    >
      {displayLabel}
    </FloatingPopover>
  )
})

/** 行内公共建筑引用组件：悬浮复用 BuildingInfoCard，展示全阶成长曲线与材料清单。 */
export const BuildingReference = memo(function BuildingReference({
  buildingId,
  label,
  className,
}: {
  buildingId: string
  label?: string
  className?: string
}): React.JSX.Element {
  const t = useT()
  const buildings = useGameStore(state => state.buildings)
  const maps = useGameStore(state => state.maps)
  const items = useGameStore(state => state.items)
  const building = useMemo(
    () => buildings.find(entry => entry.buildingId === buildingId),
    [buildings, buildingId],
  )
  const mapNodeBuilding = useMemo(() => {
    if (building) return null
    for (const map of maps) {
      for (const node of map.nodes) {
        const found = node.buildings?.find(entry => entry.entityId === buildingId)
        if (found) return { entity: found, node }
      }
    }
    return null
  }, [building, buildingId, maps])
  const displayLabel = resolveLocalizedEntityName(
    t,
    'building',
    buildingId,
    label,
    building?.name ?? mapNodeBuilding?.entity.name,
  )

  if (!building) {
    if (mapNodeBuilding) {
      const descKey = `game.building.${buildingId}.description`
      const effectKey = `game.building.${buildingId}.effect`
      const rawDesc = t(descKey)
      const rawEffect = t(effectKey)
      const localizedDesc = rawDesc !== descKey ? rawDesc : mapNodeBuilding.entity.description
      const localizedEffect = rawEffect !== effectKey ? rawEffect : mapNodeBuilding.entity.effect
      const localizedNodeName = resolveLocalizedEntityName(
        t,
        'location',
        mapNodeBuilding.node.nodeId,
        undefined,
        mapNodeBuilding.node.name,
      )
      return (
        <FloatingPopover
          closeDelay={120}
          content={(
            <FloatingInfoCard
              badgeTone="jade"
              description={(
                <div>
                  {localizedDesc && (
                    <div style={{ marginBottom: 6, color: 'var(--text-dim)', fontSize: 'var(--text-sm)', lineHeight: 1.5 }}>
                      {localizedDesc}
                    </div>
                  )}
                  {localizedEffect && (
                    <div className="codex-hover-section" style={{ marginTop: 0, paddingTop: 4, borderTop: 'none', marginBottom: 0 }}>
                      <span className="codex-hover-title">{t('app.codex.buildingEffect')}</span>
                      <div className="codex-effect-text">{localizedEffect}</div>
                    </div>
                  )}
                </div>
              )}
              subtitle={localizedNodeName}
              title={displayLabel}
              titleIcon={resolveBuildingIconUrl(buildingId)}
            />
          )}
          gap={8}
          interactive={false}
          openDelay={60}
          placement="bottom"
          size="medium"
          tabIndex={0}
          trigger="hover"
          triggerClassName={joinClasses('log-reference log-reference--building', className)}
        >
          {displayLabel}
        </FloatingPopover>
      )
    }
    return (
      <FloatingTooltip placement="top" title={t('app.changelog.ref.buildingTooltip', { label: displayLabel })} tone="jade">
        <span className={joinClasses('log-reference log-reference--building', className)}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  return (
    <FloatingPopover
      closeDelay={120}
      content={<BuildingInfoCard building={building} items={items} />}
      gap={8}
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
      tabIndex={0}
      trigger="hover"
      triggerClassName={joinClasses('log-reference log-reference--building', className)}
    >
      {displayLabel}
    </FloatingPopover>
  )
})

interface ResolvedBuffCard {
  title: string
  badge: string
  tone: FloatingTone
  subtitle: string
  content?: ReactNode
  cardLines?: readonly (string | ReactNode)[]
  description?: string
  durationSeconds?: number
}

const SHARED_MECHANIC_BUFFS = new Set(['buff.yixing', 'buff.ranhun'])

export function resolveBuffCard(
  rawBuffId: string,
  abilities: readonly CombatAbilityDefinition[],
  items: readonly ItemDefinition[],
  actions: readonly ActionDefinition[],
  t: TFunction,
  equipment: readonly CombatEquipmentDefinition[] = [],
): ResolvedBuffCard | null {
  const buffId = stripPerCasterBuffSuffix(rawBuffId)

  if (buffId === 'status.shield') {
    const title = resolveLocalizedEntityName(t, 'buff', buffId, resolveTriggerBuffName(buffId))
    return {
      title,
      badge: t('market.aside.buff'),
      tone: 'qi',
      subtitle: t('app.changelog.ref.buffBadge'),
      description: t('app.changelog.ref.shieldDesc'),
    }
  }

  // 0. 多源共用的通用机制状态（移形 / 燃烧）：由功法、符箓、装备与特质共同授予，不绑定单一特质来源或混入特定特质被动文案
  if (SHARED_MECHANIC_BUFFS.has(buffId)) {
    const isRanhun = buffId === 'buff.ranhun'
    const title = resolveLocalizedEntityName(t, 'buff', buffId, resolveTriggerBuffName(buffId))
    const bonusItems = extractBuffBonusItems({
      buffId,
      name: title,
      effects: isRanhun
        ? [{ channel: 'fireSpellDamagePerSecond', value: 1 }]
        : [{ channel: 'evasionPostRatio', value: 1 }],
      stacks: 1,
      isPerStack: isRanhun,
    })
    return {
      title,
      badge: isRanhun ? t('market.aside.debuff') : t('market.aside.buff'),
      tone: isRanhun ? 'danger' : 'jade',
      subtitle: t('game.abilityAside.durationRefresh', { seconds: 5 }),
      content: <BonusAsideList items={bonusItems} />,
    }
  }

  // 1. 专属特质状态（初见、欲速则不达、我要打十个、单挑王、蓄意、隐身、剑意）：仅渲染纯状态通道条目，不拼入特质本体静态中文描述
  const canonicalTraitBuffId = buffId.startsWith('buff.') ? buffId : `buff.${buffId}`
  if (canonicalTraitBuffId === 'buff.qingtian' || canonicalTraitBuffId === 'buff.qingtian-zhinu') {
    const qingtianTrait = TRAIT_DEFINITIONS['trait.qingtianzhinu']
    if (qingtianTrait) {
      const targetCardId = canonicalTraitBuffId === 'buff.qingtian'
        ? 'aside-trait-buff-qingtian'
        : 'aside-trait-buff-qingtian-zhinu'
      const card = resolveTraitAsideCards(qingtianTrait, 1).find(entry => entry.id === targetCardId)
      if (card) {
        const traitName = resolveLocalizedEntityName(t, 'trait', qingtianTrait.id, qingtianTrait.name)
        return {
          title: resolveLocalizedEntityName(t, 'buff', canonicalTraitBuffId, card.title, resolveTriggerBuffName(canonicalTraitBuffId)),
          badge: card.mark ?? t('app.changelog.ref.buffBadge'),
          tone: card.tone ?? 'purple',
          subtitle: t('app.changelog.ref.buffSourceTrait', { name: traitName }),
          content: card.content,
          cardLines: card.lines,
        }
      }
    }
  }
  for (const trait of Object.values(TRAIT_DEFINITIONS)) {
    if (trait.buff?.buffId !== buffId && trait.buff?.buffId !== canonicalTraitBuffId) continue
    const card = resolveTraitAsideCards(trait, 1)[0]
    if (!card) continue
    const traitName = resolveLocalizedEntityName(t, 'trait', trait.id, trait.name)
    return {
      title: resolveLocalizedEntityName(t, 'buff', buffId, trait.buff.name, traitName),
      badge: card.mark ?? t('app.changelog.ref.buffBadge'),
      tone: card.tone ?? 'purple',
      subtitle: t('app.changelog.ref.buffSourceTrait', { name: traitName }),
      content: card.content,
      cardLines: card.lines,
      durationSeconds: trait.buff.durationSeconds,
    }
  }

  // 2. 检索功法所挂接的战内 Buff（含常规 buff/buffs、命中附加 onHitBuff/onHitBuffs、自身附加 selfBuff/selfBuffs），复用 createAbilityBuffAsideCards
  for (const ability of abilities) {
    if (ability.channel?.buffId === buffId) {
      const abilityName = resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)
      const desc = describeAbility(ability, 1)
      const castSec = (ability.castMilliseconds ?? 0) / 1000
      const totalChannelSec = castSec > 0 && ability.channel.ticks > 0
        ? +(castSec * ability.channel.ticks).toFixed(2)
        : undefined
      return {
        title: resolveLocalizedEntityName(t, 'buff', buffId, ability.channel.name, abilityName, resolveTriggerBuffName(buffId)),
        badge: t('app.changelog.ref.buffBadge'),
        tone: 'qi',
        subtitle: t('app.changelog.ref.buffSourceAbility', { name: abilityName }),
        description: desc.description,
        cardLines: desc.lines,
        durationSeconds: totalChannelSec,
      }
    }
    const primarySpecs = ability.buffs && ability.buffs.length > 0
      ? ability.buffs
      : ability.buff ? [ability.buff] : []
    const onHitSpecs = ability.onHitBuffs && ability.onHitBuffs.length > 0
      ? ability.onHitBuffs
      : ability.onHitBuff ? [ability.onHitBuff] : []
    const selfSpecs = ability.selfBuffs && ability.selfBuffs.length > 0
      ? ability.selfBuffs
      : ability.selfBuff ? [ability.selfBuff] : []
    const channelingSpecs = ability.channelingAttackedBuffs && ability.channelingAttackedBuffs.length > 0
      ? ability.channelingAttackedBuffs
      : ability.channelingAttackedBuff ? [ability.channelingAttackedBuff] : []
    const seenBuffIds = new Set<string>()
    const conversion = attackConversionPresentation(ability.attackConversion)
    const specs = [...primarySpecs, ...onHitSpecs, ...selfSpecs, ...channelingSpecs, ...(conversion ? [conversion.buff] : [])].filter((spec, index) => {
      const key = spec.buffId || `__idx_${index}`
      if (seenBuffIds.has(key)) return false
      seenBuffIds.add(key)
      return true
    })
    const isImplicitAbilityBuff = buffId === `ability-buff:${ability.abilityId}`
    const matchedIndex = specs.findIndex(
      spec => spec.buffId === buffId || (isImplicitAbilityBuff && !spec.buffId),
    )
    if (matchedIndex < 0) {
      if (!isImplicitAbilityBuff) continue
      const abilityName = resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)
      const desc = describeAbility(ability, 1)
      return {
        title: resolveLocalizedEntityName(t, 'buff', buffId, abilityName, resolveTriggerBuffName(buffId)),
        badge: t('app.changelog.ref.buffBadge'),
        tone: 'qi',
        subtitle: t('app.changelog.ref.buffSourceAbility', { name: abilityName }),
        description: desc.description,
        cardLines: desc.lines,
      }
    }
    const spec = specs[matchedIndex]
    const abilityCards = createAbilityBuffAsideCards(ability, 1)
    const card: FloatingAsideCard | undefined = abilityCards[matchedIndex] ?? (isImplicitAbilityBuff ? abilityCards[0] : undefined)
    if (!card) continue
    return {
      title: resolveLocalizedEntityName(t, 'buff', buffId, spec.name, resolveTriggerBuffName(buffId)),
      badge: card.mark ?? t('app.changelog.ref.buffBadge'),
      tone: card.tone ?? 'qi',
      subtitle: t('app.changelog.ref.buffSourceAbility', {
        name: resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name),
      }),
      content: card.content,
      cardLines: card.lines,
      durationSeconds: spec.durationSeconds,
    }
  }

  // 3. 检索丹药与阵法物品所挂接的持续/战内 Buff，直接查纯状态副卡避免被坊市行情/掉落来源副卡劫持
  for (const item of items) {
    const isImplicitItemBuff = buffId === `ability-buff:${item.itemId}`
    const buffDef =
      item.buffEffects?.find(entry => entry.buffId === buffId || (isImplicitItemBuff && !entry.buffId))
      ?? (
        item.strike?.onHitBuff?.buffId === buffId
        || (isImplicitItemBuff && item.strike?.onHitBuff && !item.strike.onHitBuff.buffId)
          ? item.strike.onHitBuff
          : undefined
      )
    if (!buffDef && !isImplicitItemBuff) continue
    const localizedItemName = resolveLocalizedEntityName(t, 'item', item.itemId, item.name)
    if (!buffDef) {
      const effectLines = describeItemEffects(item)
      return {
        title: resolveLocalizedEntityName(t, 'buff', buffId, localizedItemName),
        badge: t('app.changelog.ref.buffBadge'),
        tone: 'gold',
        subtitle: t('app.changelog.ref.buffSourceItem', { name: localizedItemName }),
        description: effectLines.length === 0 ? item.description : undefined,
        cardLines: effectLines.length > 0 ? effectLines : undefined,
        durationSeconds: item.durationSeconds,
      }
    }
    const cards = resolveItemAsideCards(item, localizedItemName)
    const localizedBuffTitle = resolveLocalizedEntityName(
      t,
      'buff',
      buffDef.buffId || buffId,
      buffDef.name,
    )
    const matched =
      cards.find(card =>
        card.id === `aside-buff-${buffDef.name}`
        || card.id === `aside-strike-debuff-${item.itemId}-${buffDef.buffId || 'debuff'}`
        || card.id === `aside-strike-debuff-${item.itemId}-${buffId}`
        || (Boolean(buffDef.name) && card.title === buffDef.name)
        || (Boolean(localizedBuffTitle) && card.title === localizedBuffTitle),
      )
    if (!matched) {
      const effectLines = describeItemEffects(item)
      if (effectLines.length === 0) continue
      return {
        title: resolveLocalizedEntityName(t, 'buff', buffId, buffDef.name, localizedItemName),
        badge: t('app.changelog.ref.buffBadge'),
        tone: 'gold',
        subtitle: t('app.changelog.ref.buffSourceItem', { name: localizedItemName }),
        cardLines: effectLines,
      }
    }
    return {
      title: resolveLocalizedEntityName(t, 'buff', buffId, buffDef.name, localizedItemName),
      badge: matched.mark ?? t('app.changelog.ref.buffBadge'),
      tone: matched.tone ?? 'emerald',
      subtitle: t('app.changelog.ref.buffSourceItem', { name: localizedItemName }),
      content: matched.content,
      cardLines: matched.lines,
      durationSeconds: buffDef.durationSeconds && buffDef.durationSeconds > 0 ? buffDef.durationSeconds : item.durationSeconds,
    }
  }

  // 4. 检索行动收益付与的 Buff
  for (const action of actions) {
    const buffYield = action.yields?.find(y => y.kind === 'buff' && y.id === buffId)
    if (!buffYield) continue
    const bonusItems = extractBuffBonusItems({
      buffId,
      name: buffYield.name ?? buffId,
      effects: buffYield.modifiers?.effects,
      statRatios: buffYield.modifiers?.statRatios,
    })
    return {
      title: resolveLocalizedEntityName(t, 'buff', buffId, buffYield.name, resolveTriggerBuffName(buffId)),
      badge: t('app.changelog.ref.buffBadge'),
      tone: 'jade',
      subtitle: t('app.changelog.ref.buffSourceAction', {
        name: resolveLocalizedEntityName(t, 'action', action.id, action.name),
      }),
      content: bonusItems.length > 0 ? <BonusAsideList items={bonusItems} /> : null,
      durationSeconds: buffYield.durationSeconds ?? undefined,
    }
  }

  // 5. 检索追忆天品装备被动付与的专属战内状态（坚决 / 参天决意 / 天枢）
  const equipmentPassiveSources: Record<string, { equipmentId: string; cardId: string }> = {
    'buff.jianjue': {
      equipmentId: 'equipment.golden-ape-cloak',
      cardId: 'aside-eq-buff-jianjue',
    },
    'buff.cantian-jueyi': {
      equipmentId: 'equipment.golden-ape-cloak',
      cardId: 'aside-eq-buff-cantian-jueyi',
    },
    'buff.tianshu': {
      equipmentId: 'equipment.cangwu-tianshu-staff',
      cardId: 'aside-eq-buff-tianshu',
    },
  }
  const eqSource = equipmentPassiveSources[buffId]
  if (eqSource) {
    const cards = resolveEquipmentPassiveAsideCards(eqSource.equipmentId)
    const matched = cards.find(card => card.id === eqSource.cardId)
    if (matched) {
      const localizedEqName = resolveLocalizedEntityName(t, 'item', eqSource.equipmentId)
      return {
        title: resolveLocalizedEntityName(t, 'buff', buffId, matched.title, resolveTriggerBuffName(buffId)),
        badge: matched.mark ?? t('app.changelog.ref.buffBadge'),
        tone: matched.tone ?? 'purple',
        subtitle: t('app.changelog.ref.buffSourceEquipment', { name: localizedEqName }),
        content: matched.content,
        cardLines: matched.lines,
      }
    }
  }

  // 6. 检索装备隐式合成状态（ability-buff:equipment.<id>[:<casterId>]）
  if (buffId.startsWith('ability-buff:equipment.')) {
    const rawEqId = buffId.slice('ability-buff:'.length)
    const colonIdx = rawEqId.indexOf(':')
    const eqId = colonIdx > 0 ? rawEqId.slice(0, colonIdx) : rawEqId
    const eqDef = equipment.find(entry => entry.equipmentId === eqId)
    const passiveCard = resolveEquipmentPassiveAsideCards(eqId)[0]
    const eqDescKey = `game.item.${eqId}.description`
    const rawEqDesc = t(eqDescKey)
    const hasDictDesc = rawEqDesc !== eqDescKey
    if (passiveCard || eqDef || hasDictDesc) {
      const localizedEqName = resolveLocalizedEntityName(t, 'equipment', eqId, eqDef?.name)
      const localizedEqDesc = isExternalLocaleActive() && hasDictDesc
        ? rawEqDesc
        : (eqDef?.description ?? (hasDictDesc ? rawEqDesc : undefined))
      return {
        title: resolveLocalizedEntityName(t, 'buff', buffId, localizedEqName, passiveCard?.title),
        badge: passiveCard?.mark ?? t('app.changelog.ref.buffBadge'),
        tone: passiveCard?.tone ?? 'purple',
        subtitle: t('app.changelog.ref.buffSourceEquipment', { name: localizedEqName }),
        content: passiveCard?.content,
        cardLines: passiveCard?.lines,
        description: !passiveCard ? localizedEqDesc : undefined,
      }
    }
  }

  return null
}

/** 行内引用与观战状态栏按同一目录解析状态说明。 */
export function useResolvedBuffCard(buffId: string) {
  const t = useT()
  const abilities = useGameStore(state => state.abilities)
  const items = useGameStore(state => state.items)
  const actions = useGameStore(state => state.actions)
  const equipment = useGameStore(state => state.equipment)

  return useMemo(
    () => resolveBuffCard(buffId, abilities, items, actions, t, equipment),
    [abilities, actions, buffId, equipment, items, t],
  )
}

export function BuffCardDescription({ card }: { card: ResolvedBuffCard }) {
  return <div>
    {card.content}
    {card.description && <div className="codex-effect-text" style={{ marginTop: card.content ? 6 : 0 }}>
      <ValueText className="effect-value-capsule" text={card.description} />
    </div>}
  </div>
}

export const BuffReference = memo(function BuffReference({
  buffId,
  label,
  className,
}: {
  buffId: string
  label?: string
  className?: string
}): React.JSX.Element {
  const t = useT()
  const resolved = useResolvedBuffCard(buffId)
  const fallbackName = resolveTriggerBuffName(buffId)
  const displayLabel = resolveLocalizedEntityName(t, 'buff', buffId, label, resolved?.title, fallbackName)

  if (!resolved) {
    return (
      <FloatingTooltip placement="top" title={t('app.changelog.ref.buffTooltip', { label: displayLabel })} tone="purple">
        <span className={joinClasses('log-reference log-reference--buff', className)}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  return (
    <FloatingPopover
      closeDelay={120}
      content={
        <FloatingInfoCard
          badge={resolved.badge}
          badgeTone={resolved.tone}
          description={<BuffCardDescription card={resolved} />}
          lines={[
            ...(resolved.cardLines ?? []),
            ...(resolved.durationSeconds && resolved.durationSeconds > 0
              ? [t('app.changelog.ref.buffDuration', { seconds: formatNumber(resolved.durationSeconds) })]
              : []),
          ]}
          subtitle={resolved.subtitle}
          title={resolved.title}
        />
      }
      gap={8}
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
      tabIndex={0}
      trigger="hover"
      triggerClassName={joinClasses('log-reference log-reference--buff', className)}
    >
      {displayLabel}
    </FloatingPopover>
  )
})

/** 行内行动引用组件：悬浮展示行动所需等级、单轮耗时、消耗与期望产出。 */
export const ActionReference = memo(function ActionReference({
  actionId,
  label,
  className,
}: {
  actionId: string
  label?: string
  className?: string
}): React.JSX.Element {
  const t = useT()
  const actions = useGameStore(state => state.actions)
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const encounters = useGameStore(state => state.encounters)

  const action = useMemo(
    () => findActionInCatalog(actions, actionId) ?? resolveActionDefinition(actionId),
    [actions, actionId],
  )
  if (actionId.startsWith('dungeon.')) {
    return <DungeonReference className={className} dungeonId={actionId} label={label} />
  }
  const displayLabel = resolveLocalizedEntityName(t, 'action', actionId, label, action?.name, t(`game.action.${actionId}.name`))

  if (!action) {
    return (
      <FloatingTooltip placement="top" title={t('app.changelog.ref.actionTooltip', { label: displayLabel })} tone="gold">
        <span className={joinClasses('log-reference log-reference--action', className)}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  const level = resolveActionLevel(action, items, equipment, encounters)
  const typeLabel = resolveActionTypeLabel(action.type, t)
  const inputEntries = action.inputs ? Object.entries(action.inputs) : []
  const listSep = t('combat.stats.duelRecordListSep')
  const yieldSummaries = (action.yields ?? [])
    .map(y => formatActionYieldSummary(y, items, equipment, t))
    .filter((entry): entry is string => Boolean(entry))

  const localizedActionTitle = resolveLocalizedEntityName(t, 'action', actionId, action.name)
  const actionDescKey = `game.action.${actionId}.description`
  const localizedActionDesc = isExternalLocaleActive() && t(actionDescKey) !== actionDescKey
    ? t(actionDescKey)
    : action.description

  return (
    <FloatingPopover
      closeDelay={120}
      content={
        <FloatingInfoCard
          badge={`Lv.${level}`}
          badgeTone="gold"
          description={
            <div>
              {localizedActionDesc && (
                <div className="codex-effect-text" style={{ marginBottom: 6 }}>
                  {localizedActionDesc}
                </div>
              )}
              {action.foundationCostRatio && action.foundationCostRatio > 0 ? (
                <div className="codex-effect-text" style={{ marginBottom: 6 }}>
                  {t('app.changelog.ref.actionFoundationCost', { percent: formatNumber(action.foundationCostRatio * 100) })}
                </div>
              ) : null}
              {inputEntries.length > 0 && (
                <div className="codex-hover-section" style={{ marginTop: 4, paddingTop: 6 }}>
                  <span className="codex-hover-title">{t('app.changelog.ref.actionCostLabel')}</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
                    {inputEntries.map(([inId, count]) => (
                      <span className="codex-stat-line" key={inId} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <ItemIcon itemId={inId} />
                        <span>{resolveAssetLabel(inId, items, equipment)} ×{formatNumber(count)}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {yieldSummaries.length > 0 && (
                <div className="codex-hover-section" style={{ marginTop: 6, paddingTop: 6 }}>
                  <span className="codex-hover-title">{t('app.changelog.ref.actionYieldLabel')}</span>
                  <div className="codex-effect-text" style={{ marginTop: 2 }}>
                    <ValueText className="effect-value-capsule" text={yieldSummaries.join(listSep)} />
                  </div>
                </div>
              )}
            </div>
          }
          stats={
            action.durationSeconds > 0
              ? [{ label: t('app.changelog.ref.actionDurationLabel'), value: t('app.changelog.ref.actionDuration', { seconds: formatNumber(action.durationSeconds) }), tone: 'qi' }]
              : undefined
          }
          subtitle={t('app.changelog.ref.actionSubtitle', { type: typeLabel })}
          title={localizedActionTitle}
        />
      }
      gap={8}
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
      tabIndex={0}
      trigger="hover"
      triggerClassName={joinClasses('log-reference log-reference--action', className)}
    >
      {displayLabel}
    </FloatingPopover>
  )
})

/** 行内地点/节点引用组件：悬浮展示灵脉倍率、栖息生灵与设施摘要，点击可直达大地图对应节点。 */
export const LocationReference = memo(function LocationReference({
  locationId,
  label,
  className,
  onNavigate,
}: {
  locationId: string
  label?: string
  className?: string
  onNavigate?: () => void
}): React.JSX.Element {
  const t = useT()
  const maps = useGameStore(state => state.maps)
  const consciousnessLevel = useGameStore(state =>
    resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0),
  )
  const currentWorldNodeId = useGameStore(state => state.world?.nodeId ?? null)
  const target = useMemo(
    () =>
      resolveMapOrNodeTarget(maps, locationId, n =>
        isWorldNodePerceived(n, consciousnessLevel, currentWorldNodeId),
      ),
    [consciousnessLevel, currentWorldNodeId, locationId, maps],
  )
  const isPerceived = target ? target.isPerceived : true
  const candidateLabel = isDefaultZongmenResidenceLabel(label)
    ? t('social.zongmen.residenceLabel')
    : label
  const displayLabel = resolveLocalizedEntityName(
    t,
    'location',
    locationId,
    candidateLabel,
    target?.node?.name ?? target?.map.name,
  )
  const canLocate = Boolean(target?.targetNodeId)

  const handleLocate = useCallback(() => {
    if (!canLocate || !target?.targetNodeId) return
    const targetNode =
      target.node ?? target.map.nodes.find(entry => entry.nodeId === target.targetNodeId) ?? null
    if (targetNode && !isWorldNodePerceived(targetNode, consciousnessLevel, currentWorldNodeId)) {
      useGameStore.getState().setNotice(t('common.net.cmdError.consciousnessTooLow'))
      return
    }
    useUiStore.getState().navigateToMapNode(target.targetNodeId)
    onNavigate?.()
  }, [canLocate, consciousnessLevel, currentWorldNodeId, onNavigate, t, target])

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLSpanElement>) => {
    if (!canLocate) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      handleLocate()
    }
  }, [canLocate, handleLocate])

  if (!target) {
    return (
      <FloatingTooltip placement="top" title={t('app.changelog.ref.locationTooltip', { label: displayLabel })} tone="jade">
        <span className={joinClasses('log-reference log-reference--location', className)}>{displayLabel}</span>
      </FloatingTooltip>
    )
  }

  const { map, node } = target
  const localizedMapTitle = resolveLocalizedEntityName(t, 'location', map.mapId, map.name)
  const localizedDesc = resolveLocalizedLocationDescription(t, map, node)
  const stats = node
    ? [
        ...(node.cultivationMultiplier > 0 && Math.abs(node.cultivationMultiplier - 1) > 0.001
          ? [{ label: t('app.changelog.ref.locationSpiritVein'), value: `×${formatNumber(node.cultivationMultiplier)}`, tone: 'qi' as const }]
          : []),
        ...(node.encounterIds.length > 0
          ? [{ label: t('app.changelog.ref.locationEncounters'), value: t('app.changelog.ref.locationEncounterCount', { count: node.encounterIds.length }), tone: 'amber' as const }]
          : []),
      ]
    : []

  return (
    <FloatingPopover
      closeDelay={120}
      content={
        <FloatingInfoCard
          badge={node && isPerceived ? localizedMapTitle : undefined}
          badgeTone="jade"
          description={
            isPerceived ? (
              localizedDesc || (node && node.buildings.length > 0) ? (
                <div>
                  {localizedDesc && (
                    <div className="codex-effect-text" style={{ marginBottom: node && node.buildings.length > 0 ? 6 : 0 }}>
                      {localizedDesc}
                    </div>
                  )}
                  {node && node.buildings.length > 0 && (
                    <div className="codex-hover-section" style={{ marginTop: 4, paddingTop: 6 }}>
                      <span className="codex-hover-title">{t('app.changelog.ref.locationBuildings')}</span>
                      <div className="codex-effect-text" style={{ marginTop: 2 }}>
                        {node.buildings
                          .map(b => resolveLocalizedEntityName(t, 'building', b.entityId, undefined, b.name))
                          .join(t('combat.stats.duelRecordListSep'))}
                      </div>
                    </div>
                  )}
                </div>
              ) : undefined
            ) : (
              <div className="codex-effect-text">{t('common.net.cmdError.consciousnessTooLow')}</div>
            )
          }
          footer={canLocate && isPerceived ? <span className="codex-stat-line">{t('app.changelog.ref.locationClickHint')}</span> : undefined}
          stats={isPerceived && stats.length > 0 ? stats : undefined}
          title={displayLabel}
        />
      }
      displayContents
      interactive={false}
      openDelay={60}
      placement="bottom"
      size="medium"
    >
      <span
        className={joinClasses('log-reference log-reference--location', canLocate && 'log-reference--interactive', className)}
        onClick={canLocate ? handleLocate : undefined}
        onKeyDown={canLocate ? handleKeyDown : undefined}
        role={canLocate ? 'button' : undefined}
        tabIndex={canLocate ? 0 : undefined}
      >
        {displayLabel}
      </span>
    </FloatingPopover>
  )
})

/** 渲染单个富文本解析片段（供实时日志分段渲染与通用 RichTemplateText 共用）。 */
export const RichContentSegmentView = memo(function RichContentSegmentView({
  segment,
  onNavigate,
}: {
  segment: RichContentSegment
  onNavigate?: () => void
}): React.JSX.Element {
  const t = useT()
  if (segment.type === 'text') {
    return <ValueText className="log-value-capsule" text={segment.value} />
  }
  switch (segment.kind) {
    case 'item':
      return (
        <ItemReference
          amount={segment.amount}
          className="log-reference log-reference--item"
          enhancementLevel={segment.enhancementLevel}
          itemId={segment.id}
          label={segment.label}
        />
      )
    case 'ability':
      return <AbilityReference abilityId={segment.id} label={segment.label} />
    case 'dungeon':
      return <DungeonReference dungeonId={segment.id} label={segment.label} />
    case 'enemy':
    case 'encounter':
      return <EnemyReference enemyId={segment.id} kind={segment.kind} label={segment.label} />
    case 'trait':
      return <TraitReference label={segment.label} traitId={segment.id} />
    case 'building':
      return <BuildingReference buildingId={segment.id} label={segment.label} />
    case 'buff':
      return <BuffReference buffId={segment.id} label={segment.label} />
    case 'action':
      return <ActionReference actionId={segment.id} label={segment.label} />
    case 'location':
      return <LocationReference label={segment.label} locationId={segment.id} onNavigate={onNavigate} />
    case 'mechanic':
      return (
        <span
          className={`log-reference log-reference--mechanic log-reference--mechanic-${segment.id}`}
          data-mechanic={segment.id}
        >
          {resolveLocalizedEntityName(t, 'mechanic', segment.id, segment.label)}
        </span>
      )
    case 'character':
      return (
        <span className="log-reference log-reference--character">
          {resolveEntityName(t, 'character', segment.id, segment.label)}
        </span>
      )
  }
})

/**
 * 通用模板富文本渲染组件：解析 `{{kind:id|label}}` 词条为可悬浮高亮引用，
 * 供实时日志、战报详情、更新日志页与首次更新公告弹窗共同调用。
 */
export function RichTemplateText({
  template,
  onNavigate,
}: {
  template: string
  onNavigate?: () => void
}): React.JSX.Element {
  const segments = useMemo(() => parseLogTemplate(template), [template])
  return (
    <>
      {segments.map((segment, index) => (
        <RichContentSegmentView key={index} onNavigate={onNavigate} segment={segment} />
      ))}
    </>
  )
}
