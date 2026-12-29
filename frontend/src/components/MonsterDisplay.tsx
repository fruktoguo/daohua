import { getDifficultyExperienceMultiplier, scaleMonsterAttributes, scaleMonsterDrops } from '../game/combatDifficulty'
import { localeColon, resolveLocalizedEntityName } from '../game/entityNames'
import { Fragment, memo, useMemo, type ReactNode } from 'react'
import { calculateRealmInfo } from '../game/combatConstants'
import { describeAbility, formatAbilityCategory, formatInteger } from '../game/format'
import { useGameStore, useGameStoreWhenVisible } from '../game/gameStore'
import { findAbilityInCatalog, findCombatantInCatalog } from '../game/ids'
import { resolveItemIconUrl } from '../game/itemIcons'
import type { CombatantDefinition, CombatEncounterDefinition, MonsterDropDefinition, NearbyMonsterDefinition, WorldMapDefinition } from '../game/types'
import { getT, useT, type TFunction } from '../i18n'
import { ConditionedTile } from './ConditionedTile'
import { resolveAbilityAsideCards } from './EffectTooltip'
import { TraitReference } from './EntityReference'
import { FloatingInfoCard, FloatingPopover, type FloatingPlacement, type FloatingTone } from './FloatingPopover'
import { ItemDropReference } from './ItemDisplay'
import { UnitNumber } from './UnitNumber'

export type MonsterRank = 'normal' | 'elite' | 'boss'

/**
 * 拼接敌怪类型标签：修仙伤害流派 + 可选五行属性（例如「体魄型 · 纯阳」）
 */
export function getEnemyTypeLabel(
  category?: string | null,
  element?: string | null,
  t?: TFunction,
): string {
  if (!t || !category) return ''
  const catKey = `combat.encounter.damageCategory.${category}`
  const elemKey = `combat.encounter.element.${element}`
  const cat = t(catKey) || category
  const elem = element && element !== 'none' ? ` · ${t(elemKey) || element}` : ''
  return `${cat}${elem}`
}

/**
 * 解析并归一化怪物的生命层次与徽记色彩
 */
export function resolveMonsterRank(
  rawRank?: string | null,
  isElite?: boolean,
  isBoss?: boolean,
): { rank: MonsterRank; badgeTone: FloatingTone } {
  if (isBoss || rawRank === 'boss') {
    return { rank: 'boss', badgeTone: 'danger' }
  }
  if (isElite || rawRank === 'elite') {
    return { rank: 'elite', badgeTone: 'purple' }
  }
  return { rank: 'normal', badgeTone: 'gold' }
}

export interface MonsterDisplayTargetProps {
  /** 怪物数据源：配表定义、附近快照定义或 enemyId 标识 */
  monster: CombatantDefinition | NearbyMonsterDefinition | string
  /** 刷出节奏提示（如「逢 20 场出没」） */
  intervalHint?: string
  /** 显式声明为精英 */
  isElite?: boolean
  /** 显式声明为领主/Boss */
  isBoss?: boolean
  /** 自定义卡片描述文本（缺省自动根据流派与属性生成） */
  description?: ReactNode
  /** 自定义卡片底部额外插槽（如万象图鉴的收录/击败状态胶囊） */
  footer?: ReactNode
  /** 讨伐历练难度等级（0~5）：用于动态联动预览向上取整后的怪物属性、经验与掉落加成 */
  difficulty?: number
  /** 若传入的 monster 已预先完成难度与动态等级缩放（如追忆副本），跳过野外难度二次缩放 */
  preScaled?: boolean
}

/**
 * 统一生灵悬浮详情卡 (MonsterInfoCard)
 *
 * 全局收拢大地图、附近生灵、讨伐生态、万象图鉴与事件日志中的妖兽预览；
 * 具备生命层次品质徽记、境界等阶副标、修仙流派属性标签、出没周期、击杀修为收益、
 * 施展功法名录、复合掉落物胶囊（ItemDropReference）以及标准战斗属性网格。
 */
/** 妖兽施展功法瓦片：与玩家技能格子同构（元素/类别丝带 + Lv等级角标 + 图标/名称 + 参悟详情卡） */
const MonsterAbilityTile = memo(function MonsterAbilityTile({
  abilityId,
  level,
}: {
  abilityId: string
  level?: number
}): React.JSX.Element {
  const t = useT()
  const abilities = useGameStore(state => state.abilities)
  const ability = findAbilityInCatalog(abilities, abilityId)
  const abilityName = resolveLocalizedEntityName(t, 'ability', abilityId, ability?.name)
  const iconUrl = resolveItemIconUrl(abilityId)
  const lv = Math.max(1, Math.floor(level ?? 1))
  const ribbonLabel = ability?.element && ability.element !== 'none'
    ? t(`combat.encounter.element.${ability.element}`)
    : formatAbilityCategory(ability?.category)
  const asideCards = ability ? resolveAbilityAsideCards(ability, undefined, 'qi', lv) : []

  return (
    <ConditionedTile
      asideCards={asideCards.length > 0 ? asideCards : undefined}
      className="abilities-learned-cell"
      content={ability ? describeAbility(ability, lv) : null}
      triggerClassName="item-grid-picker-tooltip"
    >
      <span
        className="item-tile combat-ability-cell"
        data-rarity={ability?.discipline === 'internal' ? 'emperor' : 'mystic'}
      >
        <span aria-hidden="true" className="item-type-ribbon"><span>{ribbonLabel}</span></span>
        <span className="item-corner item-corner--top-right">Lv. {lv}</span>
        {iconUrl
          ? <img alt={abilityName} className="item-tile-icon" decoding="async" draggable={false} src={iconUrl} />
          : <strong className="item-tile-name">{abilityName}</strong>}
        <span aria-hidden="true" className="item-tile-glow" />
      </span>
    </ConditionedTile>
  )
})

export interface ResolvedMonsterDetails {
  enemyId: string
  name: string
  level: number
  tier: number
  rawRank?: string | null
  category?: string | null
  element?: string | null
  experience: number
  traits: readonly string[]
  skills: readonly { abilityId?: string | null; level?: number }[]
  drops: readonly MonsterDropDefinition[]
  attributes: {
    maxHitpoints: number
    maxManapoints: number
    physicalAttack: number
    spellAttack: number
    armor: number
    magicResistance: number
    attackIntervalMilliseconds?: number
  }
}

/**
 * 规整化数据源：支持直接传 CombatantDefinition、NearbyMonsterDefinition 或 enemyId 字符串
 */
export function resolveMonsterDetails(
  monster: CombatantDefinition | NearbyMonsterDefinition | string,
  encounters?: readonly CombatEncounterDefinition[],
  maps?: readonly WorldMapDefinition[],
): ResolvedMonsterDetails {
  let enemyId = ''
  let name = ''
  let level = 1
  let tier = 1
  let rawRank: string | null = null
  let category: string | null = null
  let element: string | null = null
  let experience = 0
  let skills: readonly { abilityId?: string | null; level?: number }[] = []
  let drops: readonly MonsterDropDefinition[] = []
  let staticDef: CombatantDefinition | undefined

  if (typeof monster === 'string') {
    enemyId = monster
    staticDef = encounters && maps ? findCombatantInCatalog(encounters, maps, enemyId) : undefined
  } else if ('enemyId' in monster) {
    enemyId = monster.enemyId
    staticDef = monster
  } else {
    enemyId = monster.monsterId
    name = monster.name
    level = monster.level
    tier = monster.tier
    rawRank = monster.rank
    drops = monster.drops ?? []
    staticDef = encounters && maps ? findCombatantInCatalog(encounters, maps, enemyId) : undefined
  }

  if (staticDef) {
    name = resolveLocalizedEntityName(getT(), 'enemy', enemyId, staticDef.name, name)
    level = staticDef.level ?? level
    tier = staticDef.tier ?? tier
    rawRank = staticDef.rank ?? rawRank
    category = staticDef.category
    element = staticDef.element
    experience = staticDef.experience ?? experience
    skills = staticDef.skills ?? skills
    drops = staticDef.drops && staticDef.drops.length > 0 ? staticDef.drops : drops
    const attrs = staticDef.attributes
    return {
      enemyId,
      name,
      level,
      tier,
      rawRank,
      category,
      element,
      experience,
      traits: attrs.traits ?? [],
      skills,
      drops,
      attributes: {
        maxHitpoints: attrs.maxHitpoints ?? 1,
        maxManapoints: attrs.maxManapoints ?? 0,
        physicalAttack: attrs.physicalAttack ?? 0,
        spellAttack: attrs.spellAttack ?? 0,
        armor: attrs.armor ?? 0,
        magicResistance: attrs.magicResistance ?? 0,
        attackIntervalMilliseconds: attrs.attackIntervalMilliseconds,
      },
    }
  }

  // 兜底退化：仅持有 NearbyMonsterDefinition 扁平数值时的保底
  const nearby = typeof monster === 'object' && !('enemyId' in monster) ? monster : null
  return {
    enemyId,
    name: resolveLocalizedEntityName(getT(), 'enemy', enemyId, name),
    level,
    tier,
    rawRank,
    category,
    element,
    experience,
    traits: [],
    skills,
    drops,
    attributes: {
      maxHitpoints: nearby?.maxHitpoints ?? 1,
      maxManapoints: 0,
      physicalAttack: nearby?.physicalAttack ?? 0,
      spellAttack: 0,
      armor: nearby?.armor ?? 0,
      magicResistance: 0,
    },
  }
}

/**
 * 判断怪物是否具备二级 Hover 元素（包含有效技能瓦片或掉落物图元胶囊）
 */
export function hasMonsterSecondaryHover(details: ResolvedMonsterDetails): boolean {
  const hasTraits = details.traits.length > 0
  const hasSkills = details.skills.some(slot => Boolean(slot.abilityId))
  const hasDrops = details.drops.length > 0
  return hasTraits || hasSkills || hasDrops
}

export const MonsterInfoCard = memo(function MonsterInfoCard({
  monster,
  intervalHint,
  isElite,
  isBoss,
  description,
  footer,
  difficulty = 0,
  preScaled = false,
}: MonsterDisplayTargetProps): React.JSX.Element {
  const t = useT()
  const encounters = useGameStore(state => state.encounters)
  const maps = useGameStore(state => state.maps)

  const resolved = useMemo(
    () => resolveMonsterDetails(monster, encounters, maps),
    [monster, encounters, maps]
  )

  // 2. 生命层次徽记与色调
  const { rank, badgeTone } = resolveMonsterRank(resolved.rawRank, isElite, isBoss)
  const rankLabel = rank === 'boss'
    ? t('combat.nearby.rankBoss')
    : rank === 'elite'
      ? t('combat.nearby.rankElite')
      : t('combat.nearby.rankMonster')

  // 3. 境界等阶副标
  const realm = calculateRealmInfo(0, resolved.level)
  const subtitle = t('combat.map.monsterSubtitle', {
    realm: realm.minorName,
    level: resolved.level,
    tier: resolved.tier,
  })

  // 4. 描述文本：优先展示修仙流派与五行（如「体魄型 · 纯阳」）
  const descContent = description !== undefined
    ? description
    : (resolved.category ? getEnemyTypeLabel(resolved.category, resolved.element, t) : null)

  // 5. 明细行构建：出没节奏、击杀修为收益、施展功法名录、掉落物图元胶囊行
  const expMult = preScaled ? 1 : getDifficultyExperienceMultiplier(difficulty)
  const displayExp = Math.round(resolved.experience * expMult)
  const rewardParts = [
    displayExp > 0 ? `${t('combat.report.experience')} +${formatInteger(displayExp)}` : null,
  ].filter((part): part is string => part !== null)
  const activeSkills = resolved.skills
    .filter((slot): slot is { abilityId: string; level?: number } => Boolean(slot.abilityId))
  const displayDrops = preScaled ? resolved.drops : scaleMonsterDrops(resolved.drops, difficulty)

  const colon = localeColon()
  const lines = [
    ...(intervalHint ? [`${t('combat.nearby.statInterval')}${colon}${intervalHint}`] : []),
    ...(rewardParts.length > 0 ? [`${t('combat.map.monsterReward')}${colon}${rewardParts.join(' · ')}`] : []),
    ...(resolved.traits.length > 0
      ? [
          <span className="world-monster-traits-block" key="traits">
            {t('combat.simulator.traits')}{colon}
            <span className="world-monster-traits-row">
              {resolved.traits.map((traitId, index) => (
                <Fragment key={traitId}>
                  {index > 0 ? ' · ' : null}
                  <TraitReference traitId={traitId} />
                </Fragment>
              ))}
            </span>
          </span>,
        ]
      : []),
    ...(activeSkills.length > 0
      ? [
          <span className="world-monster-abilities-block" key="abilities">
            {t('combat.ecology.abilities')}{colon}
            <span className="world-monster-abilities-row">
              {activeSkills.map((slot, index) => (
                <MonsterAbilityTile
                  abilityId={slot.abilityId}
                  key={`${slot.abilityId}-${index}`}
                  level={slot.level}
                />
              ))}
            </span>
          </span>,
        ]
      : []),
    ...(displayDrops.length > 0
      ? [
          <span key="drops">
            {t('combat.map.monsterDrops')}{colon}
            <span className="world-monster-drops-row">
              {displayDrops.map(drop => (
                <ItemDropReference drop={drop} key={drop.itemId} />
              ))}
            </span>
          </span>,
        ]
      : []),
  ]

  // 6. 战斗属性网格：标准六维战斗属性（气血/灵力/物攻/术攻/护甲/抗性，按难度缩放并向上取整）
  const attrs = preScaled ? resolved.attributes : scaleMonsterAttributes(resolved.attributes, difficulty)
  const stats = [
    { label: t('insight.combat.hp'), value: <UnitNumber disableTooltip value={attrs.maxHitpoints} /> },
    { label: t('insight.combat.mp'), value: <UnitNumber disableTooltip value={attrs.maxManapoints} /> },
    { label: t('insight.combat.physAtk'), value: <UnitNumber disableTooltip value={attrs.physicalAttack} /> },
    { label: t('insight.combat.spellAtk'), value: <UnitNumber disableTooltip value={attrs.spellAttack} /> },
    { label: t('insight.combat.armor'), value: <UnitNumber disableTooltip value={attrs.armor} /> },
    { label: t('insight.combat.magicRes'), value: <UnitNumber disableTooltip value={attrs.magicResistance} /> },
  ]

  return (
    <FloatingInfoCard
      badge={rankLabel}
      badgeTone={badgeTone}
      description={descContent}
      footer={footer}
      lines={lines}
      stats={stats}
      subtitle={subtitle}
      title={resolved.name}
    />
  )
})

export interface MonsterTooltipTargetProps extends MonsterDisplayTargetProps {
  /** 触发子元素 */
  children: ReactNode
  /** 浮层弹出方向，默认 top */
  placement?: FloatingPlacement
  /** 是否允许鼠标移入浮层（缺省按卡片是否具备技能/掉落物二级悬停项自动决定：有则可移入，无则移开即消） */
  interactive?: boolean
  /** 浮层卡片额外 CSS 类名 */
  className?: string
  /** 触发器包裹层额外 CSS 类名 */
  triggerClassName?: string
  /** 是否使用 CSS display: contents 消除额外外层容器布局影响 */
  displayContents?: boolean
}

/**
 * 通用生灵悬浮提示触发器组件 (MonsterTooltipTarget)
 *
 * 将子元素包裹在 Hover 触发器中，鼠标悬停即弹出全规格统一的生灵详情信息卡。
 */
export const MonsterTooltipTarget = memo(function MonsterTooltipTarget({
  children,
  placement = 'top',
  interactive,
  className,
  triggerClassName,
  displayContents = false,
  ...cardProps
}: MonsterTooltipTargetProps): React.JSX.Element {
  // 地图和图鉴常直接传入完整妖兽定义，每个瓦片都监听两份目录会放大每帧推送成本。
  const needsCatalog = interactive === undefined &&
    (typeof cardProps.monster === 'string' || !('enemyId' in cardProps.monster))
  const encounters = useGameStoreWhenVisible(!needsCatalog, state => state.encounters, null)
  const maps = useGameStoreWhenVisible(!needsCatalog, state => state.maps, null)

  const hasSecondary = useMemo(() => {
    if (interactive !== undefined) return interactive
    const details = resolveMonsterDetails(cardProps.monster, encounters ?? undefined, maps ?? undefined)
    return hasMonsterSecondaryHover(details)
  }, [interactive, cardProps.monster, encounters, maps])

  return (
    <FloatingPopover
      className={className}
      closeDelay={hasSecondary ? 180 : 80}
      content={<MonsterInfoCard {...cardProps} />}
      displayContents={displayContents}
      interactive={hasSecondary}
      placement={placement}
      trigger="hover"
      triggerClassName={triggerClassName}
    >
      {children}
    </FloatingPopover>
  )
})
