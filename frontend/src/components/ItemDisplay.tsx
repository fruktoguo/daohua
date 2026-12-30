import { consumableCooldown, resolveQiwu, sustainedEffectScale } from '../game/qiwu'
import { isFabao } from '../game/fabaoAssets'
import { describeFabaoPills } from '../game/fabaoPreview'
import { memo, type ReactNode, useCallback } from 'react'
import { calculateRealmInfo, ENHANCE_MAX_LEVEL, getTraitLevelScale } from '../game/combatConstants'
import {
  meetsEquipmentRequirement,
  resolveEquipmentRequiredLevel,
  resolveEquipmentTechnique,
} from '../game/equipmentRequirement'
import { describeAbility, formatAbilityCategory, formatInteger, formatNumber } from '../game/format'
import { rankedStatAt, formatRankedBonus } from '../game/equipmentStatOrder'
import { EquipmentRank, rankTone } from './EquipmentRank'
import { useGameStore } from '../game/gameStore'
import { isExternalLocaleActive, localeParens, readableEntityName, resolveAssetName, resolveEnhancedAssetDisplayLabel, resolveEntityName, resolveLocalizedEntityName } from '../game/entityNames'
import { calculateEquipmentSellPrice, computeManualFallbackSellPrice, findAbilityInCatalog, findEquipmentInCatalog, findItemInCatalog, parseEnhancementVariant, resolveCatalogItemMetadata, resolveDefaultEquipmentDefinition, resolveDefaultItemDefinition, resolveEquipmentBaseSellPrice, resolveItemCategoryLabel, resolveItemGrade, resolveItemMetadata, resolveItemSubCategory, resolveProtectionUnitPrice, UNIVERSAL_FRAGMENT_ID, type ItemMetadata, type ItemRarity } from '../game/ids'
import { applyCdnImageFallback, isCdnAssetUrl } from '../game/cdnAssets'
import { resolveItemIconUrl } from '../game/itemIcons'
import { getT, useT } from '../i18n'
import { BUFF_CHANNELS, formatBuffChannelValue, isBuffEffectChannel, isHarmfulBuffEffect, specToBuffEffects, type BuffEffectEntry } from '../game/buffChannels'
export { specToBuffEffects }
import { marketStatsKey } from '../network/apiClient'
import type { Buff, CombatAbilityDefinition, CombatEquipmentDefinition, InventoryItem, ItemDefinition, MonsterDropDefinition } from '../game/types'
import { type FloatingAsideCard, FloatingInfoCard, FloatingPopover, type FloatingTone } from './FloatingPopover'
import { PillBonusLabel, type PillTone } from './PillLabel'
import { UnitNumber } from './UnitNumber'
import { ValueText } from './ValueText'

const TOOL_TECHNIQUE_LABEL_KEYS: Readonly<Record<string, string>> = {
  gathering: 'app.equipmentPanel.toolGathering',
  mining: 'app.equipmentPanel.toolMining',
  alchemy: 'app.equipmentPanel.toolAlchemy',
  forging: 'app.equipmentPanel.toolForging',
  talisman: 'app.equipmentPanel.toolTalisman',
  formation: 'app.equipmentPanel.toolFormation',
  enhancement: 'app.equipmentPanel.toolEnhancement',
}
import { RootAspectRadarChart } from './RootAspectRadarChart'
import { StatGlyph, resolveStatGlyph } from './StatGlyph'
import { createAbilityBuffAsideCards, createInternalAbilityBonusAsideCard, createInternalRootExpAsideCard } from './EffectTooltip'
import { resolveItemSourcesAsideCard } from '../game/itemSources'
import { formatStorageBagLootChance, formatStorageBagLootQuantity, getStorageBagLoot } from '../game/storageBagLoot'
import { ItemActionMenuPopover } from './ItemActionMenu'
import { ItemIcon } from './ItemIcon'

export { ItemIcon }

/** 物品悬浮提示气泡触发器 Props */
export interface ItemTooltipTargetProps {
  /** 物品唯一 ID */
  itemId: string
  /** 拥有/涉及数量 */
  amount?: number
  /** 被包裹触发子元素 */
  children: ReactNode
  /** 触发器样式类名 */
  className?: string
  /** 自定义覆盖元数据 */
  metadata?: ItemMetadata
  /** 服务端原始物品定义 */
  definition?: ItemDefinition
  /** 服务端装备定义 */
  equipmentDefinition?: CombatEquipmentDefinition
  /** 装备强化等级（如 +3） */
  enhancementLevel?: number
  /** 仅非战斗已装配槽传入，普通物品详情保留基础值。 */
  sustainedPoints?: number
  /** 键盘焦点 tab 索引 */
  tabIndex?: number
  /** 是否使用 CSS display: contents 消除外层包裹容器布局影响 */
  displayContents?: boolean
  /** 额外附属卡片群 */
  extraAsideCards?: readonly FloatingAsideCard[]
  /** 鼠标悬停展开延时 (ms)，默认 60ms */
  openDelay?: number
  /** 锚点另一侧有独立操作时，让悬浮卡优先缩进自身落位一侧 */
  fitAnchorSide?: boolean
  /** 禁用内置默认左键上下文菜单（当外层已有自定义菜单或左键强操作槽位时传 true） */
  disableActionMenu?: boolean
  /** 在默认上下文菜单中隐藏「去坊市交易」（例如已在坊市标的详情页中） */
  hideMarketAction?: boolean
}

/** 物品网格方块 Props */
export interface ItemTileProps {
  /** 显示数量（位于右下角） */
  amount?: number
  /** 右下角自定义标签（覆盖默认数量） */
  bottomRightLabel?: ReactNode
  /** 物品品类名称（展示在左上角丝带 Ribbon） */
  category: string
  /** 装备强化等级：>0 时左下角显示 "+N" 徽标，+0 不显示 */
  enhancementLevel?: number
  /** 外部样式类名 */
  className: string
  /** 物品唯一 ID：命中图标资源时整块瓦片改用图片渲染，未命中则回退为文本名称 */
  itemId?: string
  /** 物品等阶（展示在右上角） */
  level?: number
  /** 物品名称（无图标时的兜底文本，同时作为图片替代文本） */
  name: string
  /** 稀有度品质（决定边框与背景光效） */
  rarity: ItemRarity
}

function sustainedPercent(ratio: number, points?: number): string {
  const percent = (value: number) => `+${formatNumber(value * 100, { maxDecimals: 2, roundMode: 'round' })}%`
  const base = percent(ratio)
  return points ? `${base}→${percent(ratio * sustainedEffectScale(points))}` : base
}

/** 未在注册表登记的物品的最小兜底元数据（凡品/金字兜底，品类走默认标签） */
function fallbackMetadata(itemId: string): ItemMetadata {
  const t = getT()
  const def = useGameStore.getState().items.find(i => i.itemId === itemId)
  const isTome = itemId.startsWith('item.tome.')
  const isFragment = itemId.startsWith('item.fragment.')
  const tier = def?.tier ?? 1
  const grade = resolveItemGrade(tier)
  return {
    label: resolveAssetName(t, itemId, def?.name),
    glyph: isTome ? '谱' : isFragment ? '卷' : '·',
    tone: rarityToTone(grade.rarity),
    category: resolveItemCategoryLabel(resolveItemSubCategory(itemId, def), t),
    rarity: grade.rarity,
    rarityLabel: grade.label,
    tier,
    level: def?.level ?? 1,
    description: def?.description ?? '',
    source: '',
    usage: '',
  }
}

export function rarityToTone(rarity: ItemRarity): FloatingTone {
  switch (rarity) {
    case 'emperor':
      return 'gold'
    case 'saint':
      return 'crimson'
    case 'spirit':
      return 'qi'
    case 'heaven':
      return 'amber'
    case 'earth':
      return 'purple'
    case 'mystic':
      return 'cyan'
    case 'yellow':
      return 'jade'
    case 'mundane':
    default:
      return 'muted'
  }
}

/** 悬浮主卡片内容渲染组件的内部 Props（override 字段优先于全局配表查询结果） */
interface ItemTooltipCardContentProps {
  itemId: string
  amount?: number
  metadataOverride?: ItemMetadata
  itemDefOverride?: ItemDefinition
  eqDefOverride?: CombatEquipmentDefinition
  enhancementLevel?: number
  sustainedPoints?: number
}

/**
 * 悬浮主卡片内容组件：聚合物品/装备定义、品质徽章、主干效果行与品类/等阶/持存键值对。
 * Buff 与特殊机制不混入主卡，统一走 Aside 副卡片（见 resolveItemTooltipAsideCards）。
 */
function ItemTooltipCardContent({
  itemId,
  amount,
  metadataOverride,
  itemDefOverride,
  eqDefOverride,
  enhancementLevel = 0,
  sustainedPoints,
}: ItemTooltipCardContentProps): React.JSX.Element {
  const t = useT()
  const itemCatalog = useGameStore((state) => state.items)
  const equipmentCatalog = useGameStore((state) => state.equipment)
  const abilityCatalog = useGameStore((state) => state.abilities)

  const itemDef = itemDefOverride ?? findItemInCatalog(itemCatalog, itemId) ?? resolveDefaultItemDefinition(itemId)
  const eqDef = eqDefOverride ?? findEquipmentInCatalog(equipmentCatalog, itemId) ?? resolveDefaultEquipmentDefinition(itemId)

  const baseMetadata = metadataOverride ?? resolveItemMetadata(itemId, t) ?? fallbackMetadata(itemId)
  // 品类展示统一走细分解析：装备=槽位、功法书=秘籍/残卷、其余=配表细分 category
  const subCategoryLabel = resolveItemCategoryLabel(
    resolveItemSubCategory(itemId, itemDef, eqDef, baseMetadata.category), t)
  const rawMetadata = itemDef
    ? {
        ...baseMetadata,
        category: subCategoryLabel,
        tier: itemDef.tier ?? baseMetadata.tier,
        level: itemDef.level ?? baseMetadata.level ?? 1,
        description: isExternalLocaleActive()
          ? (baseMetadata.description || itemDef.description)
          : (itemDef.description || baseMetadata.description),
      }
    : eqDef
    ? {
        ...baseMetadata,
        category: subCategoryLabel,
        tier: eqDef.quality ?? eqDef.tier ?? baseMetadata.tier,
        level: eqDef.level ?? baseMetadata.level ?? 1,
      }
    : baseMetadata

  const tier = rawMetadata.tier ?? (eqDef?.quality || eqDef?.tier || itemDef?.tier || 1)
  const normalizedTier = tier > 8 ? 1 : Math.max(1, Math.floor(tier))
  const grade = resolveItemGrade(normalizedTier)
  const levelNumber = eqDef?.level ?? itemDef?.level ?? rawMetadata.level ?? 1
  const metadata: ItemMetadata = {
    ...rawMetadata,
    label: resolveAssetName(t, itemId, itemDef?.name, eqDef?.name, metadataOverride?.label),
    rarity: grade.rarity,
    rarityLabel: grade.label,
    tier: normalizedTier,
    level: levelNumber,
  }

  // 主卡片只展示直接基础效果与秘籍修习说明，装备攻防数值与加成全面解耦至独立 Aside 悬浮副窗
  const effectLines = [
    ...describeItemEffects(itemDef, { enhancementLevel, sustainedPoints }),
    ...describeManualEffects(itemId, abilityCatalog),
    ...describeStorageBagEffects(itemId),
  ]

  const isEquipment = eqDef !== undefined || itemId.startsWith('equipment.')
  const effectiveEnhanceLvl =
    (isEquipment || isFabao(itemId)) && Number.isFinite(enhancementLevel)
      ? Math.min(ENHANCE_MAX_LEVEL, Math.max(0, Math.floor(enhancementLevel)))
      : 0
  const playerRealmLevel = useGameStore((state) => state.stats?.realmLevel) ?? 1
  const toolTechnique = eqDef ? resolveEquipmentTechnique(eqDef) : undefined
  const toolTechniqueExp = useGameStore((state) =>
    toolTechnique ? (state.combat?.techniqueExperiences?.[toolTechnique] ?? 0) : 0
  )

  const stats: { label: string; value: ReactNode; tone?: FloatingTone }[] = [
    { label: t('market.tooltip.category'), value: resolveItemCategoryLabel(metadata.category, t), tone: 'muted' },
  ]
  if (isEquipment || isFabao(itemId)) {
    const requiredLevel = isFabao(itemId) ? 43 : eqDef
      ? resolveEquipmentRequiredLevel(eqDef)
      : (metadata.level && metadata.level > 0 ? metadata.level : 1)
    const realmInfo = calculateRealmInfo(0, requiredLevel)
    // 技艺工具：境界或对应技艺等级任一达标即视为满足穿戴要求
    const isMet = eqDef
      ? meetsEquipmentRequirement(
          eqDef,
          playerRealmLevel,
          toolTechnique ? { [toolTechnique]: toolTechniqueExp } : undefined,
        )
      : playerRealmLevel >= requiredLevel
    const toolTechniqueKey = toolTechnique ? TOOL_TECHNIQUE_LABEL_KEYS[toolTechnique] : undefined
    const toolTechniqueName = toolTechniqueKey
      ? t(toolTechniqueKey)
      : null
    stats.push({
      label: toolTechniqueName ? t('app.equipmentPanel.requiredTool') : t('app.equipmentPanel.requiredRealm'),
      value: toolTechniqueName
        ? t('app.equipmentPanel.requiredRealmOrTechnique', {
            realm: realmInfo.fullDisplayName,
            level: formatNumber(requiredLevel),
            technique: toolTechniqueName,
          })
        : `${realmInfo.fullDisplayName} (Lv. ${formatNumber(requiredLevel)})`,
      tone: isMet ? 'gold' : 'danger',
    })
  } else if (metadata.level !== undefined) {
    stats.push({ label: t('market.tooltip.level'), value: `Lv. ${formatNumber(metadata.level)}`, tone: 'gold' })
  }
  if (amount !== undefined) {
    stats.push({
      label: t('market.tooltip.held'),
      value: <UnitNumber disableTooltip value={amount} />,
      tone: 'gold',
    })
  }

  const tone = rarityToTone(metadata.rarity)

  return (
    <FloatingInfoCard
      badge={metadata.rarityLabel}
      badgeTone={tone}
      description={metadata.description}
      lines={effectLines}
      stats={stats}
      title={effectiveEnhanceLvl > 0 ? `${metadata.label} +${effectiveEnhanceLvl}` : metadata.label}
      titleIcon={resolveItemIconUrl(itemId)}
    />
  )
}

/**
 * 副卡片聚合解析（惰性求值）：经 FloatingPopover 的 asideCards 函数形式传入，仅在浮层实际展开时执行。
 * 合并丹药/增益 Buff 副卡、装备特殊机制副卡、功法秘籍/残卷参悟副卡与调用方附加卡片；
 * 若物品自身 Buff 链路已产出参悟副卡（aside-manual-*），不再重复追加秘籍解析结果。
 * 可交易标的额外追加「市场价格」行情副卡：按强化等级命中对应 "+N" 变体簿统计。
 */
export function resolveItemTooltipAsideCards(
  itemId: string,
  metadataOverride?: ItemMetadata,
  itemDefOverride?: ItemDefinition,
  eqDefOverride?: CombatEquipmentDefinition,
  enhancementLevel = 0,
  extraAsideCards?: readonly FloatingAsideCard[],
  sustainedPoints?: number,
): FloatingAsideCard[] {
  const store = useGameStore.getState()
  const itemCatalog = store.items
  const equipmentCatalog = store.equipment
  const abilitiesCatalog = store.abilities
  const t = getT()
  const itemDef = itemDefOverride ?? findItemInCatalog(itemCatalog, itemId) ?? resolveDefaultItemDefinition(itemId)
  const eqDef = eqDefOverride ?? findEquipmentInCatalog(equipmentCatalog, itemId) ?? resolveDefaultEquipmentDefinition(itemId)

  const baseMetadata = metadataOverride ?? resolveItemMetadata(itemId, t) ?? fallbackMetadata(itemId)
  const rawMetadata = itemDef
    ? {
        ...baseMetadata,
        category: itemDef.category ?? baseMetadata.category,
      }
    : eqDef
    ? {
        ...baseMetadata,
        category: eqDef.slot ?? baseMetadata.category,
      }
    : baseMetadata

  const label = resolveAssetName(t, itemId, itemDef?.name, eqDef?.name, metadataOverride?.label)
  const list: FloatingAsideCard[] = []

  // 1. 装备专属属性加成独立副气泡：将主卡片下方的攻防与百分比加成抽离为独立 Aside Card 并排呈现
  if (eqDef) {
    const eqAside = createEquipmentBonusAsideCard(eqDef, enhancementLevel, label)
    if (eqAside) {
      list.push(eqAside)
    }
    // 1b. 装备若携带被动 Buff 或战内状态效果，展开独立的 Buff 副气泡窗口
    const eqRecord = eqDef as unknown as Record<string, unknown>
    const eqBuffs = Array.isArray(eqRecord.buffEffects)
      ? (eqRecord.buffEffects as Buff[])
      : eqRecord.buff && typeof eqRecord.buff === 'object'
      ? [(eqRecord.buff as Buff)]
      : undefined
    if (eqBuffs && eqBuffs.length > 0) {
      for (const buff of eqBuffs) {
        // 装备配表 Buff 为平铺键规格：转换为通道载荷后走统一注册表解析。
        const items = extractBuffBonusItems({
          ...buff,
          effects: specToBuffEffects(buff as unknown as Record<string, number | undefined>, 1),
        })
        const buffDuration = (buff as unknown as { durationSeconds?: number }).durationSeconds
        list.push(
          createStandaloneBuffAsideCard({
            id: `aside-eq-buff-${buff.name || buff.buffId}`,
            name: resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name),
            kind: items.some(item => String(item.value).startsWith('-')) ? 'debuff' : 'buff',
            durationSeconds: buffDuration,
            tone: 'gold',
            items,
          })
        )
      }
    }
    list.push(...resolveEquipmentPassiveAsideCards(eqDef.equipmentId || itemId))
  }

  // 2. 丹药/持续消耗品效果独立副气泡
  const itemAsides = resolveItemAsideCards(itemDef, label, sustainedPoints)
  list.push(...itemAsides)

  // 3. 秘籍参悟与内功增益/倾向说明
  if (!itemAsides.some(c => c.id?.startsWith('aside-manual-'))) {
    const manualAside = resolveManualAsideCard(itemId, rawMetadata.category, abilitiesCatalog)
    if (manualAside) {
      list.push(manualAside)
    }
  }
  const manualCard = list.find(c => c.id?.startsWith('aside-manual-'))
  if (manualCard?.id) {
    const abilityId = manualCard.id.replace('aside-manual-', '')
    const matchedAbility = abilitiesCatalog.find(a => a.abilityId === abilityId)
    if (matchedAbility?.discipline === 'internal') {
      const internalBonus = createInternalAbilityBonusAsideCard(matchedAbility, 1)
      if (internalBonus) {
        list.push(internalBonus)
      }
      list.push(createInternalRootExpAsideCard())
    }
    if (matchedAbility) {
      const abilityBuffCards = createAbilityBuffAsideCards(matchedAbility, 1)
      list.push(...abilityBuffCards)
    }
  }

  // 4. 坊市行情副卡
  const marketAside = resolveMarketStatsAsideCard(itemId, enhancementLevel, itemDef, eqDef)
  if (marketAside) {
    list.push(marketAside)
  }

  // 5. 物品获取途径来源独立副卡
  const sourcesAside = resolveItemSourcesAsideCard(itemId, itemDef, eqDef)
  if (sourcesAside) {
    list.push(sourcesAside)
  }

  if (extraAsideCards && extraAsideCards.length > 0) {
    list.push(...extraAsideCards)
  }
  return list
}

/**
 * 物品悬浮气泡包裹组件 (ItemTooltipTarget)
 *
 * 鼠标悬停展示修仙风物品卡片气泡体系：
 * 1. 【主卡片 (300px)】：展示物品/装备品质徽章、名称、背景故事描述、即时回血回蓝、冷却、装备攻防基础数值与品类/等阶；
 * 2. 【专属 Buff 附属卡片窗口 (220px)】：若为丹药附带持续 Buff，或修炼/采集/炼丹持续加成，在右侧独立展开附属面板；
 * 3. 【特殊机制附属卡片窗口 (220px)】：若装备带有特殊机制/特技，在右侧独立展开特殊机制副面板；
 * 4. 【数量副气泡】：若传入 amount，自动在右侧并排展示独立的数量副气泡。
 */
export function ItemTooltipTarget({
  itemId,
  amount,
  children,
  className = '',
  metadata: metadataOverride,
  definition: itemDefOverride,
  equipmentDefinition: eqDefOverride,
  enhancementLevel = 0,
  tabIndex = 0,
  displayContents,
  extraAsideCards,
  sustainedPoints,
  openDelay = 60,
  fitAnchorSide,
  disableActionMenu = false,
  hideMarketAction = false,
}: ItemTooltipTargetProps): React.JSX.Element {
  const renderContent = useCallback(
    () => (
      <ItemTooltipCardContent
        sustainedPoints={sustainedPoints}
        amount={amount}
        enhancementLevel={enhancementLevel}
        eqDefOverride={eqDefOverride}
        itemDefOverride={itemDefOverride}
        itemId={itemId}
        metadataOverride={metadataOverride}
      />
    ),
    [amount, sustainedPoints, enhancementLevel, eqDefOverride, itemDefOverride, itemId, metadataOverride]
  )

  const renderAsideCards = useCallback(
    () =>
      resolveItemTooltipAsideCards(
        itemId,
        metadataOverride,
        itemDefOverride,
        eqDefOverride,
        enhancementLevel,
        extraAsideCards,
        sustainedPoints,
      ),
    [itemId, metadataOverride, itemDefOverride, eqDefOverride, enhancementLevel, extraAsideCards, sustainedPoints]
  )

  const tooltipNode = (
    <FloatingPopover
      asideCards={renderAsideCards}
      closeDelay={120}
      content={renderContent}
      displayContents={displayContents}
      fitAnchorSide={fitAnchorSide}
      gap={8}
      interactive={false}
      openDelay={openDelay}
      placement="bottom"
      quantity={amount}
      tabIndex={tabIndex}
      trigger="hover"
      triggerClassName={`item-tooltip-target ${className}`.trim()}
    >
      {children}
    </FloatingPopover>
  )

  if (disableActionMenu) {
    return tooltipNode
  }

  return (
    <ItemActionMenuPopover
      definition={itemDefOverride}
      displayContents
      enhancementLevel={enhancementLevel}
      equipmentDefinition={eqDefOverride}
      hideTrade={hideMarketAction}
      itemId={itemId}
    >
      {tooltipNode}
    </ItemActionMenuPopover>
  )
}

function signedPercent(value: number): string {
  const percent = Math.round(value * 100)
  return `${percent > 0 ? '+' : ''}${percent}%`
}

/**
 * 提取丹药/消耗品的直接主干效果（留在主卡片）
 * 包含即时回血、即时回蓝、冷却时长、使用条件等
 */
function resolveFormationDamageScale(overridePoints?: number): number {
  const bonusPts = typeof overridePoints === 'number' && Number.isFinite(overridePoints)
    ? overridePoints
    : (useGameStore.getState().combatAttributes?.formationDamageBonusPoints ?? 0)
  return Math.max(0, 1 + bonusPts / 100)
}

function formatFormationCoefficient(base: number, scale: number): string {
  const scaled = Math.round(base * scale * 10) / 10
  return formatNumber(scaled, { maxDecimals: 1, roundMode: 'round' })
}

export function describeItemEffects(
  definition?: ItemDefinition,
  options?: { formationDamageBonusPoints?: number; enhancementLevel?: number; sustainedPoints?: number },
): ReactNode[] {
  if (!definition) return []
  const t = getT()
  if (isFabao(definition.itemId) && definition.level) {
    return describeFabaoPills(t, definition.itemId, definition.level, options?.enhancementLevel ?? 0).map(pill => (
      <PillBonusLabel
        icon={<StatGlyph glyph={pill.glyph} size={14.5} />}
        key={pill.key}
        label={pill.label}
        tone={pill.tone}
        value={pill.value}
      />
    ))
  }
  const lines: ReactNode[] = []
  const state = useGameStore.getState()
  const qiwu = resolveQiwu(state.combat?.equipment, state.equipment, state.stats?.realmLevel ?? 1)
  if (definition.category === 'consumable') {
    if (qiwu.consumableSavePoints > 0) lines.push(
      <PillBonusLabel key="qiwu-save" label={t('market.stat.consumableSave')} tone="jade" value={`${qiwu.consumableSavePoints.toFixed(2)}%`} />,
    )
    if (qiwu.consumableEffectPoints > 0) lines.push(
      <PillBonusLabel key="qiwu-effect" label={t('market.stat.consumableEffect')} tone="gold" value={`+${qiwu.consumableEffectPoints.toFixed(2)}%`} />,
    )
  }
  const formationScale = resolveFormationDamageScale(options?.formationDamageBonusPoints)
  if (definition.hitpointRestore > 0) {
    lines.push(
      <PillBonusLabel
        key="item-hp"
        label={t('market.effect.restoreHp')}
        tone="emerald"
        value={`+${formatNumber(definition.hitpointRestore)}`}
      />
    )
  }
  if (definition.hitpointRestoreRegenRatio && definition.hitpointRestoreRegenRatio > 0) {
    lines.push(
      <PillBonusLabel
        key="item-hp-regen-ratio"
        label={t('market.effect.restoreHp')}
        tone="emerald"
        tooltip={t('market.effect.restoreHpRegenRatioHint')}
        value={t('market.effect.restoreHpRegenRatioValue', {
          percent: Math.round(definition.hitpointRestoreRegenRatio * 100),
        })}
      />
    )
  }
  if (definition.manapointRestore > 0) {
    lines.push(
      <PillBonusLabel
        key="item-mp"
        label={t('market.effect.restoreMp')}
        tone="cyan"
        value={`+${formatNumber(definition.manapointRestore)}`}
      />
    )
  }
  if (definition.shieldMaxHpRatio && definition.shieldMaxHpRatio > 0) {
    lines.push(
      <PillBonusLabel
        key="item-shield-max-hp"
        icon={<StatGlyph glyph="armor" size={14.5} />}
        label={t('market.effect.shieldMaxHp')}
        tone="gold"
        value={t('market.effect.shieldMaxHpValue', {
          percent: Math.round(definition.shieldMaxHpRatio * 100),
        })}
      />
    )
  }
  if (definition.cleanseAllDebuffs) {
    lines.push(
      <PillBonusLabel
        key="item-cleanse-all"
        icon={<StatGlyph glyph="hp-regen" size={14.5} />}
        label={t('market.effect.cleanseDebuff')}
        tone="cyan"
        value={t('market.effect.cleanseAllValue')}
      />
    )
  } else if (definition.cleanseDebuffCount && definition.cleanseDebuffCount > 0) {
    lines.push(
      <PillBonusLabel
        key="item-cleanse-count"
        icon={<StatGlyph glyph="hp-regen" size={14.5} />}
        label={t('market.effect.cleanseDebuff')}
        tone="cyan"
        value={t('market.effect.cleanseCountValue', { count: definition.cleanseDebuffCount })}
      />
    )
  }
  // 持续/技艺增益属性
  if (definition.techniqueSpeedRatio && definition.techniqueSpeedRatio > 0) {
    lines.push(
      <PillBonusLabel
        key="item-technique-speed"
        icon={<StatGlyph glyph="forging" size={14.5} />}
        label={t('market.aside.badgeTechniqueSpeed')}
        tone="gold"
        value={sustainedPercent(definition.techniqueSpeedRatio, options?.sustainedPoints)}
      />
    )
  }
  if (definition.enhancementSuccessBonus && definition.enhancementSuccessBonus > 0) {
    lines.push(
      <PillBonusLabel
        key="item-enhancement-success"
        icon={<StatGlyph glyph="threat-bonus" size={14.5} />}
        label={t('market.aside.badgeEnhancementSuccess')}
        tone="gold"
        value={sustainedPercent(definition.enhancementSuccessBonus, options?.sustainedPoints)}
      />
    )
  }
  if (definition.cultivationMultiplier && definition.cultivationMultiplier > 1) {
    lines.push(
      <PillBonusLabel
        key="item-cultivation"
        icon={<StatGlyph glyph="bio-cultivation" size={14.5} />}
        label={t('market.aside.badgeCultivation')}
        tone="qi"
        value={sustainedPercent(definition.cultivationMultiplier - 1, options?.sustainedPoints)}
      />
    )
  }
  if (definition.gatheringMultiplier && definition.gatheringMultiplier > 1) {
    lines.push(
      <PillBonusLabel
        key="item-gathering"
        icon={<StatGlyph glyph="alchemy" size={14.5} />}
        label={t('market.aside.badgeGathering')}
        tone="jade"
        value={sustainedPercent(definition.gatheringMultiplier - 1, options?.sustainedPoints)}
      />
    )
  }
  if (definition.alchemyMultiplier && definition.alchemyMultiplier > 1) {
    lines.push(
      <PillBonusLabel
        key="item-alchemy"
        icon={<StatGlyph glyph="alchemy" size={14.5} />}
        label={t('market.aside.badgeAlchemy')}
        tone="gold"
        value={sustainedPercent(definition.alchemyMultiplier - 1, options?.sustainedPoints)}
      />
    )
  }
  const combatAttributes = useGameStore.getState().combatAttributes
  const isTalisman = definition.subCategory === 'talisman'
  const talismanBonusPts = isTalisman ? (combatAttributes?.talismanDamageBonusPoints ?? 0) : 0
  const talismanScale = Math.max(0, 1 + talismanBonusPts / 100)
  const hasFufaji = isTalisman && Boolean(combatAttributes?.traits?.includes('trait.fufaji'))
  const fufajiLevel = hasFufaji ? Math.max(1, combatAttributes?.traitLevels?.['trait.fufaji'] ?? 1) : 1
  const fufajiManaMult = hasFufaji ? 4 : 1

  // 即时打击规格（符箓）：支持雷击符（灵力+术攻）、血剑符（物攻+固定+气血）、怒焰符（群体燃烧）、定神符（附带麻痹）
  if (definition.strike) {
    const strike = definition.strike
    const strikeHpDamageRatio = strike.hitpointDamageRatio ?? 0
    if ((strike.physicalAttackRatio ?? 0) > 0 || (strike.flatDamage ?? 0) > 0 || strikeHpDamageRatio > 0) {
      const hasFlat = (strike.flatDamage ?? 0) > 0
      const adStr = formatNumber((strike.physicalAttackRatio ?? 0) * 100 * talismanScale, { maxDecimals: 1 })
      const flatStr = formatNumber((strike.flatDamage ?? 0) * talismanScale, { maxDecimals: 1 })
      const hpStr = formatNumber(strikeHpDamageRatio * 100 * talismanScale, { maxDecimals: 1 })
      lines.push(
        <PillBonusLabel
          key="item-strike"
          label={t('market.effect.strikePhysDamage', { element: t(`combat.encounter.element.${strike.element}`) })}
          tone="crimson"
          value={strikeHpDamageRatio > 0
            ? (hasFlat
                ? t('market.effect.strikePhysDamageFormulaHp', { ad: adStr, flat: flatStr, hp: hpStr })
                : t('market.effect.strikePhysDamageFormulaHpNoFlat', { ad: adStr, hp: hpStr }))
            : (hasFlat
                ? t('market.effect.strikePhysDamageFormula', { ad: adStr, flat: flatStr })
                : t('market.effect.strikePhysDamageFormulaNoFlat', { ad: adStr }))}
        />,
      )
    } else if (strike.manaDamageRatio > 0 || strike.spellAttackRatio > 0) {
      lines.push(
        <PillBonusLabel
          key="item-strike"
          label={t('market.effect.strikeDamage', { element: t(`combat.encounter.element.${strike.element}`) })}
          tone="crimson"
          value={t('market.effect.strikeDamageFormula', {
            ap: formatNumber(strike.spellAttackRatio * 100 * talismanScale, { maxDecimals: 1 }),
            mana: formatNumber(strike.manaDamageRatio * 100 * talismanScale, { maxDecimals: 1 }),
          })}
        />,
      )
    }
    if ((strike.ranhunSpellAttackRatio ?? 0) > 0 || (strike.ranhunBaseStacks ?? 0) > 0) {
      const scaledApPct = formatNumber((strike.ranhunSpellAttackRatio ?? 0) * 100 * talismanScale, { maxDecimals: 1 })
      const scaledBase = formatNumber((strike.ranhunBaseStacks ?? 0) * talismanScale, { maxDecimals: 1 })
      const liveAp = combatAttributes?.spellAttack ?? 0
      const liveStacks = liveAp > 0
        ? Math.max(1, Math.floor(((strike.ranhunSpellAttackRatio ?? 0) * liveAp + (strike.ranhunBaseStacks ?? 0)) * talismanScale + 1e-9))
        : 0
      lines.push(
        <PillBonusLabel
          key="item-strike-ranhun"
          label={t('market.effect.strikeRanhunApply')}
          tone="crimson"
          value={liveStacks > 0
            ? t('market.effect.strikeRanhunFormulaLive', { ap: scaledApPct, base: scaledBase, cur: formatNumber(liveStacks) })
            : t('market.effect.strikeRanhunFormula', { ap: scaledApPct, base: scaledBase })}
        />,
      )
    }
    if (strike.onHitBuff) {
      const ohb = strike.onHitBuff
      const ohbName = ohb.buffId ? resolveLocalizedEntityName(t, 'buff', ohb.buffId, ohb.name) : (ohb.name ?? '')
      lines.push(
        <PillBonusLabel
          key="item-strike-debuff"
          label={t('market.effect.strikeDebuffApply')}
          tone="amber"
          value={t('market.effect.strikeDebuffValue', {
            name: ohbName,
            stacks: formatNumber(ohb.baseStacks ?? 1, { showDecimals: false }),
            seconds: formatNumber(ohb.durationSeconds ?? 5),
          })}
        />,
      )
    }
    if (strike.manaCostRatio > 0) {
      lines.push(
        <PillBonusLabel
          key="item-strike-cost"
          label={t('market.effect.strikeCost')}
          tone="cyan"
          value={`${formatNumber(strike.manaCostRatio * fufajiManaMult * 100, { maxDecimals: 1 })}%`}
        />,
      )
    }
    // 气血祭出代价按当前气血折算，「符法·疾」灵力消耗惩罚不波及本通道。
    if ((strike.hitpointCostRatio ?? 0) > 0) {
      lines.push(
        <PillBonusLabel
          key="item-strike-hp-cost"
          label={t('market.effect.strikeCostHp')}
          tone="cyan"
          value={`${formatNumber((strike.hitpointCostRatio ?? 0) * 100, { maxDecimals: 1 })}%`}
        />,
      )
    }
  } else if ((definition.manaCostRatio ?? 0) > 0) {
    lines.push(
      <PillBonusLabel
        key="item-mana-cost"
        label={t('market.effect.strikeCost')}
        tone="cyan"
        value={`${formatNumber((definition.manaCostRatio ?? 0) * fufajiManaMult * 100, { maxDecimals: 1 })}%`}
      />,
    )
  }
  if ((definition.currentManaCostRatio ?? 0) > 0) {
    lines.push(
      <PillBonusLabel
        key="item-current-mana-cost"
        label={t('market.effect.currentManaCost')}
        tone="cyan"
        value={`${formatNumber((definition.currentManaCostRatio ?? 0) * 100, { maxDecimals: 1 })}%`}
      />,
    )
  }
  // 战术阵盘核心机制行（主卡片自身内部展示）
  if (definition.itemId === 'item.tianlei-formation-disk') {
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopePersonal')}
      />,
      <PillBonusLabel
        key="item-tianlei-trigger"
        icon={<StatGlyph glyph="crit" size={14.5} />}
        label={t('market.effect.badgeTianleiTrigger')}
        tone="cyan"
        value={t('market.effect.tianleiTriggerValue')}
      />,
      <PillBonusLabel
        key="item-tianlei-damage"
        icon={<StatGlyph glyph="phys-damage" size={14.5} />}
        label={t('market.effect.badgeTianleiDamage')}
        tone="cyan"
        value={t('market.effect.tianleiDamageFormula', {
          ap: formatFormationCoefficient(50, formationScale),
          flat: formatFormationCoefficient(10, formationScale),
        })}
      />,
      <PillBonusLabel
        key="item-tianlei-trigger-cost"
        icon={<StatGlyph glyph="mp-regen" size={14.5} />}
        label={t('market.effect.badgeTianleiTriggerCost')}
        tone="crimson"
        value={t('market.effect.tianleiTriggerCostValue')}
      />,
      <PillBonusLabel
        key="item-tianlei-cost"
        icon={<StatGlyph glyph="mp-regen" size={14.5} />}
        label={t('market.effect.badgeTianleiCost')}
        tone="crimson"
        value={t('market.effect.tianleiCostValue')}
      />,
    )
  } else if (definition.itemId === 'item.xuesha-formation-disk') {
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopePersonal')}
      />,
      <PillBonusLabel
        key="item-xuesha-trigger"
        icon={<StatGlyph glyph="crit" size={14.5} />}
        label={t('market.effect.badgeXueshaTrigger')}
        tone="crimson"
        value={t('market.effect.xueshaTriggerValue')}
      />,
      <PillBonusLabel
        key="item-xuesha-damage"
        icon={<StatGlyph glyph="phys-damage" size={14.5} />}
        label={t('market.effect.badgeXueshaDamage')}
        tone="crimson"
        value={t('market.effect.xueshaDamageFormula', {
          hp: formatFormationCoefficient(10, formationScale),
        })}
      />,
      <PillBonusLabel
        key="item-xuesha-lifesteal"
        icon={<StatGlyph glyph="hp-regen" size={14.5} />}
        label={t('market.effect.badgeXueshaLifesteal')}
        tone="emerald"
        value={t('market.effect.xueshaLifestealValue')}
      />,
      <PillBonusLabel
        key="item-xuesha-cost"
        icon={<StatGlyph glyph="hp-regen" size={14.5} />}
        label={t('market.effect.badgeXueshaCost')}
        tone="crimson"
        value={t('market.effect.xueshaCostValue')}
      />,
    )
  } else if (definition.itemId === 'item.gengjin-formation-disk') {
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopePersonal')}
      />,
      <PillBonusLabel
        key="item-gengjin-trigger"
        icon={<StatGlyph glyph="crit" size={14.5} />}
        label={t('market.effect.badgeGengjinTrigger')}
        tone="gold"
        value={t('market.effect.gengjinTriggerValue')}
      />,
      <PillBonusLabel
        key="item-gengjin-damage"
        icon={<StatGlyph glyph="phys-damage" size={14.5} />}
        label={t('market.effect.badgeGengjinDamage')}
        tone="gold"
        value={t('market.effect.gengjinDamageFormula', {
          ad: formatFormationCoefficient(180, formationScale),
          flat: formatFormationCoefficient(25, formationScale),
        })}
      />,
      <PillBonusLabel
        key="item-gengjin-cost"
        icon={<StatGlyph glyph="mp-regen" size={14.5} />}
        label={t('market.effect.badgeGengjinCost')}
        tone="crimson"
        value={t('market.effect.gengjinCostValue')}
      />,
    )
  } else if (definition.itemId === 'item.fentian-formation-disk') {
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopePersonal')}
      />,
      <PillBonusLabel
        key="item-fentian-trigger"
        icon={<StatGlyph glyph="crit" size={14.5} />}
        label={t('market.effect.badgeFentianTrigger')}
        tone="crimson"
        value={t('market.effect.fentianTriggerValue')}
      />,
      <PillBonusLabel
        key="item-fentian-damage"
        icon={<StatGlyph glyph="spell-damage" size={14.5} />}
        label={t('market.effect.badgeFentianDamage')}
        tone="crimson"
        value={t('market.effect.fentianDamageFormula', {
          ap: formatFormationCoefficient(120, formationScale),
          mana: formatFormationCoefficient(10, formationScale),
        })}
      />,
      <PillBonusLabel
        key="item-fentian-cost"
        icon={<StatGlyph glyph="mp-regen" size={14.5} />}
        label={t('market.effect.badgeFentianCost')}
        tone="crimson"
        value={t('market.effect.fentianCostValue')}
      />,
    )
  } else if (definition.itemId === 'item.zhenyue-formation-disk') {
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopePersonal')}
      />,
      <PillBonusLabel
        key="item-zhenyue-shield"
        icon={<StatGlyph glyph="armor" size={14.5} />}
        label={t('market.effect.badgeZhenyueShield')}
        tone="gold"
        value={t('market.effect.zhenyueShieldValue')}
      />,
      <PillBonusLabel
        key="item-zhenyue-counter"
        icon={<StatGlyph glyph="phys-damage" size={14.5} />}
        label={t('market.effect.badgeZhenyueCounter')}
        tone="amber"
        value={t('market.effect.zhenyueCounterFormula', {
          armor: formatFormationCoefficient(60, formationScale),
          mres: formatFormationCoefficient(40, formationScale),
        })}
      />,
      <PillBonusLabel
        key="item-zhenyue-cost"
        icon={<StatGlyph glyph="mp-regen" size={14.5} />}
        label={t('market.effect.badgeZhenyueCost')}
        tone="crimson"
        value={t('market.effect.zhenyueCostValue')}
      />,
    )
  } else if (definition.itemId === 'item.xueji-formation-disk') {
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopePersonal')}
      />,
      <PillBonusLabel
        key="item-xueji-charge"
        icon={<StatGlyph glyph="hp" size={14.5} />}
        label={t('market.effect.badgeXuejiCharge')}
        tone="crimson"
        value={t('market.effect.xuejiChargeValue')}
      />,
      <PillBonusLabel
        key="item-xueji-burst"
        icon={<StatGlyph glyph="spell-damage" size={14.5} />}
        label={t('market.effect.badgeXuejiBurst')}
        tone="purple"
        value={t('market.effect.xuejiBurstFormula', {
          pct: formatFormationCoefficient(100, formationScale),
        })}
      />,
      <PillBonusLabel
        key="item-xueji-persist"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeXuejiPersist')}
        tone="gold"
        value={t('market.effect.xuejiPersistValue')}
      />,
    )
  } else if (
    definition.itemId === 'item.mizong-formation-disk' ||
    definition.itemId === 'item.juling-formation-disk' ||
    definition.itemId === 'item.jingang-formation-disk' ||
    definition.itemId === 'item.pojun-formation-disk'
  ) {
    // 团队光环阵盘的属性增益由侧边 Aside 卡片展示，主卡片仅标记布阵范围
    lines.push(
      <PillBonusLabel
        key="item-formation-scope"
        icon={<StatGlyph glyph="realm" size={14.5} />}
        label={t('market.effect.badgeFormationScope')}
        tone="gold"
        value={t('market.effect.formationScopeTeam')}
      />,
    )
  }
  // 耐久型持续消耗品（阵盘）：部署后槽位持有即生效，不消耗不耗竭
  if (definition.durable) {
    lines.push(
      <PillBonusLabel
        key="item-durable"
        label={t('market.effect.durableTag')}
        tone="gold"
        value="∞"
      />
    )
  }
  // 持续时长（如丹药、消耗品）：规范展示在物品自身主卡片中（支持 definition.durationSeconds 及战斗药品 Buff 内部 durationSeconds）
  const buffDuration = definition.buffEffects?.find(b => (b.durationSeconds ?? 0) > 0)?.durationSeconds ?? 0
  const effectiveDuration = (definition.durationSeconds && definition.durationSeconds > 0)
    ? definition.durationSeconds
    : buffDuration
  if (effectiveDuration > 0) {
    lines.push(
      <PillBonusLabel
        key="item-duration"
        icon={<StatGlyph glyph="cooldown-reduction" size={14.5} />}
        label={t('market.aside.badgeDuration')}
        tone="slate"
        value={`${formatNumber(effectiveDuration)}${t('market.aside.unitSeconds')}`}
      />
    )
  }
  if (definition.cooldownSeconds > 0) {
    const fufajiCdPts = hasFufaji ? 400 * getTraitLevelScale(fufajiLevel) : 0
    const effectiveCd = consumableCooldown(consumableCooldown(definition.cooldownSeconds, fufajiCdPts), qiwu.consumableCooldownReductionPoints)
    lines.push(
      <PillBonusLabel
        key="item-cd"
        label={t('market.effect.cooldown')}
        tone="slate"
        value={`${formatNumber(effectiveCd, { maxDecimals: 2, roundMode: 'round' })}s`}
      />
    )
  }
  return lines
}

/**
 * 功法秘籍/残卷的研读提示行：完本可修习对应功法，残卷须先习得后研读，两者均产出功法经验。
 * 功法名由物品 ID 后缀（item.tome|fragment.<slug> → ability.<slug>）在功法目录中解析。
 */
function describeManualEffects(
  itemId: string,
  abilities: readonly CombatAbilityDefinition[],
): ReactNode[] {
  const isTome = itemId.startsWith('item.tome.')
  const isFragment = itemId.startsWith('item.fragment.')
  const t = getT()
  if (itemId === UNIVERSAL_FRAGMENT_ID) {
    return [
      <PillBonusLabel
        key="manual-exp"
        label={t('game.itemUsages.universalTitle')}
        tone="emerald"
        value={t('market.effect.manualExpValue', { n: formatNumber(500) })}
      />,
    ]
  }
  if (!isTome && !isFragment) return []
  const slug = itemId.slice(isTome ? 'item.tome.'.length : 'item.fragment.'.length)
  const allAbilities = abilities.length > 0 ? abilities : useGameStore.getState().abilities
  const itemDef = useGameStore.getState().items.find(i => i.itemId === itemId)
  const fallbackName = itemDef?.name ? itemDef.name.replace(/^《|秘籍》|·残卷》|》$/g, '') : slug
  const abilityDef = findAbilityInCatalog(allAbilities, `ability.${slug}`)
  const abilityName = resolveLocalizedEntityName(t, 'ability', `ability.${slug}`, abilityDef?.name, fallbackName)
  const bookTitle = isExternalLocaleActive() ? `"${abilityName}"` : `《${abilityName}》`
  if (isTome) {
    return [
      <PillBonusLabel
        key="manual-learn"
        label={t('market.effect.manualLearn')}
        tone="gold"
        value={bookTitle}
      />,
      <PillBonusLabel
        key="manual-exp"
        label={t('market.effect.manualTomeExp')}
        tone="emerald"
        value={t('market.effect.manualExpValue', { n: formatNumber(10_000) })}
      />,
    ]
  }
  return [
    <PillBonusLabel
      key="manual-require"
      label={t('market.effect.manualRequire')}
      tone="crimson"
      value={t('market.effect.manualRequireValue', { name: bookTitle })}
    />,
    <PillBonusLabel
      key="manual-exp"
      label={t('market.effect.manualFragmentExp')}
      tone="emerald"
      value={t('market.effect.manualExpValue', { n: formatNumber(500) })}
    />,
  ]
}

/**
 * 储物袋开启产出效果行解析：在主卡片中直观列出可能开启获得的物品与对应概率
 */
export function describeStorageBagEffects(itemId: string): ReactNode[] {
  const loot = getStorageBagLoot(itemId)
  if (loot.length === 0) return []
  const t = getT()
  return loot.map((entry) => (
    <PillBonusLabel
      icon={<ItemIcon itemId={entry.itemId} />}
      key={`bag-loot-${entry.id}`}
      label={t(entry.nameKey)}
      suffix={<span className="world-monster-drop-chance" style={{ marginLeft: '0.35em' }}>{formatStorageBagLootChance(entry.chance)}</span>}
      tone={entry.tone ?? 'gold'}
      value={formatStorageBagLootQuantity(entry)}
    />
  ))
}

/** statRatios 通用属性比率字典 key -> i18n 词条键；未登记的新属性回退原始 wire key */
const STAT_RATIO_LABEL_KEYS: Record<string, string> = {
  maxHitpoints: 'market.stat.maxHitpoints',
  maxManapoints: 'market.stat.maxManapoints',
  physicalAttack: 'market.stat.physicalAttack',
  spellAttack: 'market.stat.spellAttack',
  physicalArmor: 'market.stat.physicalArmor',
  spellResistance: 'market.stat.spellResistance',
  accuracy: 'market.stat.accuracy',
  evasion: 'market.stat.evasion',
  criticalChance: 'market.stat.critChance',
  criticalAvoidance: 'market.stat.critAvoidance',
  criticalResistance: 'market.stat.critAvoidance',
  breakPower: 'market.stat.breakPower',
  break: 'market.stat.breakPower',
  parryResolve: 'market.stat.parryResolve',
  parry: 'market.stat.parryResolve',
  hitpointRegen: 'market.stat.hitpointRegen',
  manapointRegen: 'market.stat.manapointRegen',
}

/**
 * 通用 Buff 数值效果行解析器（通道驱动，总纲 §7.9.5.3）：效果载荷 + statRatios
 * 解析为格式化词条；格式化与曲线换算经 buffChannels 注册表单点完成。
 */
export function describeBuffEffectLines(buff: {
  buffId?: string | null
  name?: string
  description?: string
  effects?: BuffEffectEntry[] | null
  statRatios?: Record<string, number> | null
  stacks?: number
}): string[] {
  const t = getT()
  const lines: string[] = []
  const stacks = buff.stacks && buff.stacks > 0 ? buff.stacks : 1

  // 效果通道载荷：既有文案词条逐通道保留（含「每5秒」等语义后缀），
  // 层数承载类通道（攻力/命中/暴击/每秒回血/双抗）走注册表通用口径。
  for (const effect of buff.effects ?? []) {
    if (effect.value === 0 || !isBuffEffectChannel(effect.channel)) continue
    const info = BUFF_CHANNELS[effect.channel]
    switch (effect.channel) {
      case 'hpRegen':
        lines.push(t('market.effect.hpRegenPerFiveSeconds', { n: formatNumber(info.perStack ? effect.value * stacks : effect.value) }))
        break
      case 'mpRegen':
        lines.push(t('market.effect.mpRegenPerFiveSeconds', { n: formatNumber(info.perStack ? effect.value * stacks : effect.value) }))
        break
      default:
        lines.push(`${t(info.labelKey)} ${formatBuffChannelValue(info, effect.value, stacks)}`)
        break
    }
  }

  // 通用属性比率字典（领域 BuffModifiers.statRatios 透传键）
  if (buff.statRatios) {
    for (const [modKey, modVal] of Object.entries(buff.statRatios)) {
      if (modVal !== 0) {
        const label = STAT_RATIO_LABEL_KEYS[modKey] ? t(STAT_RATIO_LABEL_KEYS[modKey]) : modKey
        lines.push(`${label} ${signedPercent(modVal)}`)
      }
    }
  }

  // 8. 若尚未解析出任何行，但有明确的 buffId，尝试从词典内建已知效果表中查询具体效果
  if (lines.length === 0 && buff.buffId) {
    const KNOWN_BUFF_EFFECT_KEYS: Record<string, string> = {
      'buff.zhixue': 'market.effect.knownZhixue',
      'buff.shunqi': 'market.effect.knownShunqi',
      'buff.qiGathering': 'market.effect.knownQiGathering',
      'buff.tongmai': 'market.effect.knownTongmai',
      'formation.tianlei': 'market.effect.knownTianlei',
      'formation.xuesha': 'market.effect.knownXuesha',
      'formation.mizong': 'market.effect.knownMizong',
      'formation.juling': 'market.effect.knownJuling',
      'formation.jingang': 'market.effect.knownJingang',
      'formation.gengjin': 'market.effect.knownGengjin',
      'formation.pojun': 'market.effect.knownPojun',
      'formation.fentian': 'market.effect.knownFentian',
      'formation.zhenyue': 'market.effect.knownZhenyue',
      'formation.xueji': 'market.effect.knownXueji',
      'buff.xueji': 'market.effect.knownXuejiStacks',
    }
    const knownKey = KNOWN_BUFF_EFFECT_KEYS[buff.buffId]
    if (knownKey) {
      lines.push(...t(knownKey).split('\n'))
    }
  }

  // 9. 若有描述文本
  if (lines.length === 0 && buff.description) {
    lines.push(buff.description)
  }

  return lines
}

/**
 * 通用属性数值加成条目模型（对齐装备属性展示：[小图标] + [属性名胶囊] + [下划线加成数值]）
 */
export interface BonusAsideItem {
  /** 属性小图标标识（如 'hp', 'phys-atk', 'crit', 'alchemy', 'bio-cultivation' 等），缺省时由 label 智能反查 */
  glyph?: string
  /** 自定义图标 ReactNode（优先于 glyph） */
  icon?: ReactNode
  /** 属性名称（如「物理攻击」、「气血回复」、「修炼效率」、「持续时间」等） */
  label: string
  /** 加成数值（如「+120」、「+20%」、「300秒」等，固定数值或百分比） */
  value: string | number
  /** 修仙色彩色调 */
  tone?: PillTone
}

/**
 * 通用属性数值加成独立悬浮窗参数
 */
export interface BonusAsideCardOptions {
  id?: string
  mark?: string
  title: string
  subtitle?: string
  tone?: FloatingTone
  items: readonly BonusAsideItem[]
}

/**
 * 通用属性数值加成列表渲染组件
 * 前面是图标（StatGlyph），后面是属性名（capsule-label），后面是加成值（underlined-value，固定数值或百分比）
 */
export const BonusAsideList = memo(function BonusAsideList({
  items,
  className = '',
}: {
  items: readonly BonusAsideItem[]
  className?: string
}): React.JSX.Element {
  return (
    <div className={`daohua-bonus-aside-list ${className}`.trim()}>
      {items.map((item, idx) => {
        const glyphName = item.glyph ?? resolveStatGlyph(item.label)
        const iconNode = item.icon ?? (glyphName ? <StatGlyph glyph={glyphName} size={14.5} /> : undefined)
        return (
          <PillBonusLabel
            key={idx}
            icon={iconNode}
            label={item.label}
            tone={item.tone ?? 'default'}
            value={item.value}
          />
        )
      })}
    </div>
  )
})

/**
 * 独立状态/Buff 悬浮副卡片构造参数
 * 全游戏（功法、特质、装备、消耗品）共用统一头部结构：纯状态名标题 + [增益]/[减益]/[状态] 角标 + 持续时间/机制副标。
 */
export interface StandaloneBuffAsideCardOptions {
  id: string
  name: string
  kind?: 'buff' | 'debuff' | 'state'
  durationSeconds?: number
  refreshOnStack?: boolean
  subtitle?: string
  tone?: FloatingTone
  items: BonusAsideItem[]
}

/**
 * 统一构造独立状态/Buff 悬浮副卡片
 */
export function createStandaloneBuffAsideCard(
  options: StandaloneBuffAsideCardOptions
): FloatingAsideCard {
  const t = getT()
  const kind = options.kind ?? 'buff'
  const mark = kind === 'debuff'
    ? t('market.aside.debuff')
    : kind === 'state'
      ? t('game.abilityAside.stateMark')
      : t('market.aside.buff')
  const tone: FloatingTone = options.tone ?? (
    kind === 'debuff' ? 'danger' : kind === 'state' ? 'purple' : 'jade'
  )
  const durationSeconds = options.durationSeconds ?? 0
  const subtitle = options.subtitle ?? (
    durationSeconds > 0
      ? (options.refreshOnStack
        ? t('game.abilityAside.durationRefresh', { seconds: formatNumber(durationSeconds) })
        : t('market.aside.duration', { seconds: formatNumber(durationSeconds) }))
      : undefined
  )
  return createBonusAsideCard({
    id: options.id,
    mark,
    title: options.name,
    subtitle,
    tone,
    items: options.items,
  })
}

/**
 * 构造标准统一的属性数值加成独立悬浮窗 (Bonus Aside Card)
 * 装备属性、药品效果、实时Buff 均共用此悬浮窗！
 */
export function createBonusAsideCard(options: BonusAsideCardOptions): FloatingAsideCard {
  return {
    id: options.id,
    mark: options.mark,
    title: options.title,
    subtitle: options.subtitle,
    tone: options.tone ?? 'gold',
    content: <BonusAsideList items={options.items} />,
    estimatedRowCount: options.items.length,
  }
}

/**
 * 将 Buff 实例或丹药 Buff 定义解析为标准属性数值加成条目列表 (BonusAsideItem[])：
 * 效果通道载荷经 buffChannels 注册表统一渲染（glyph/色调/曲线/层数折算单点声明）。
 */
export function extractBuffBonusItems(buff: {
  buffId?: string | null
  name?: string
  description?: string
  effects?: BuffEffectEntry[] | null
  statRatios?: Record<string, number> | null
  stacks?: number
  isPerStack?: boolean
  teamWide?: boolean
  formationDamageBonusPoints?: number
}) : BonusAsideItem[] {
  const t = getT()
  const items: BonusAsideItem[] = []
  const stacks = buff.stacks && buff.stacks > 0 ? buff.stacks : 1
  const formationPoints = buff.effects?.find(effect => effect.channel === 'formationEffectPoints')?.value ?? 0
  const formationScale = resolveFormationDamageScale(buff.formationDamageBonusPoints) * (1 + formationPoints / 100)

  // 0. 阵法类战术 Buff 结构化专属解析
  if (buff.buffId === 'formation.tianlei') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopePersonal'),
      },
      {
        glyph: 'crit',
        label: t('market.effect.badgeTianleiTrigger'),
        tone: 'cyan',
        value: t('market.effect.tianleiTriggerValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeTianleiDamage'),
        tone: 'cyan',
        value: t('market.effect.tianleiDamageFormula', {
          ap: formatFormationCoefficient(50, formationScale),
          flat: formatFormationCoefficient(10, formationScale),
        }),
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeTianleiTriggerCost'),
        tone: 'crimson',
        value: t('market.effect.tianleiTriggerCostValue'),
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeTianleiCost'),
        tone: 'crimson',
        value: t('market.effect.tianleiCostValue'),
      },
    ]
  }
  if (buff.buffId === 'formation.xuesha') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopePersonal'),
      },
      {
        glyph: 'crit',
        label: t('market.effect.badgeXueshaTrigger'),
        tone: 'crimson',
        value: t('market.effect.xueshaTriggerValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeXueshaDamage'),
        tone: 'crimson',
        value: t('market.effect.xueshaDamageFormula', {
          hp: formatFormationCoefficient(10, formationScale),
        }),
      },
      {
        glyph: 'hp-regen',
        label: t('market.effect.badgeXueshaLifesteal'),
        tone: 'emerald',
        value: t('market.effect.xueshaLifestealValue'),
      },
      {
        glyph: 'hp-regen',
        label: t('market.effect.badgeXueshaCost'),
        tone: 'crimson',
        value: t('market.effect.xueshaCostValue'),
      },
    ]
  }
  if (buff.buffId === 'formation.mizong') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopeTeam'),
      },
      {
        glyph: 'evasion',
        label: t('market.effect.badgeEvasion'),
        tone: 'cyan',
        value: '+10',
      },
      {
        glyph: 'evasion',
        label: t('market.effect.badgeEvasionPostRatio'),
        tone: 'cyan',
        value: '+30%',
      },
    ]
  }
  if (buff.buffId === 'formation.gengjin') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopePersonal'),
      },
      {
        glyph: 'crit',
        label: t('market.effect.badgeGengjinTrigger'),
        tone: 'gold',
        value: t('market.effect.gengjinTriggerValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeGengjinDamage'),
        tone: 'gold',
        value: t('market.effect.gengjinDamageFormula', {
          ad: formatFormationCoefficient(180, formationScale),
          flat: formatFormationCoefficient(25, formationScale),
        }),
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeGengjinCost'),
        tone: 'crimson',
        value: t('market.effect.gengjinCostValue'),
      },
    ]
  }
  if (buff.buffId === 'formation.fentian') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopePersonal'),
      },
      {
        glyph: 'crit',
        label: t('market.effect.badgeFentianTrigger'),
        tone: 'crimson',
        value: t('market.effect.fentianTriggerValue'),
      },
      {
        glyph: 'spell-damage',
        label: t('market.effect.badgeFentianDamage'),
        tone: 'crimson',
        value: t('market.effect.fentianDamageFormula', {
          ap: formatFormationCoefficient(120, formationScale),
          mana: formatFormationCoefficient(10, formationScale),
        }),
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeFentianCost'),
        tone: 'crimson',
        value: t('market.effect.fentianCostValue'),
      },
    ]
  }
  if (buff.buffId === 'formation.zhenyue') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopePersonal'),
      },
      {
        glyph: 'armor',
        label: t('market.effect.badgeZhenyueShield'),
        tone: 'gold',
        value: t('market.effect.zhenyueShieldValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeZhenyueCounter'),
        tone: 'amber',
        value: t('market.effect.zhenyueCounterFormula', {
          armor: formatFormationCoefficient(60, formationScale),
          mres: formatFormationCoefficient(40, formationScale),
        }),
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeZhenyueCost'),
        tone: 'crimson',
        value: t('market.effect.zhenyueCostValue'),
      },
    ]
  }
  if (buff.buffId === 'formation.xueji') {
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopePersonal'),
      },
      {
        glyph: 'hp',
        label: t('market.effect.badgeXuejiCharge'),
        tone: 'crimson',
        value: t('market.effect.xuejiChargeValue'),
      },
      {
        glyph: 'spell-damage',
        label: t('market.effect.badgeXuejiBurst'),
        tone: 'purple',
        value: t('market.effect.xuejiBurstFormula', {
          pct: formatFormationCoefficient(100, formationScale),
        }),
      },
      {
        glyph: 'realm',
        label: t('market.effect.badgeXuejiPersist'),
        tone: 'gold',
        value: t('market.effect.xuejiPersistValue'),
      },
    ]
  }
  if (buff.buffId === 'buff.xueji') {
    return [
      {
        glyph: 'spell-damage',
        label: t('market.effect.badgeXuejiBurst'),
        tone: 'crimson',
        value: t('market.effect.xuejiStacksDesc'),
      },
    ]
  }
  if (buff.buffId === 'formation.juling') {
    const mpRegenEffect = buff.effects?.find(effect => effect.channel === 'mpRegen')?.value
    const mpRegenPostRatioEffect = buff.effects?.find(effect => effect.channel === 'mpRegenPostRatio')?.value
    const mpRegenValue = mpRegenEffect != null && mpRegenEffect !== 0
      ? mpRegenEffect
      : 5 * formationScale
    const mpRegenPostRatioPct = mpRegenPostRatioEffect != null && mpRegenPostRatioEffect !== 0
      ? mpRegenPostRatioEffect * 100
      : 30 * formationScale
    return [
      {
        glyph: 'realm',
        label: t('market.effect.badgeFormationScope'),
        tone: 'gold',
        value: t('market.effect.formationScopeTeam'),
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeMpRegen'),
        tone: 'cyan',
        value: `+${formatFormationCoefficient(mpRegenValue, 1)}${t('market.effect.unitPerFiveSec')}`,
      },
      {
        glyph: 'mp-regen',
        label: t('market.effect.badgeMpPostRatio'),
        tone: 'cyan',
        value: `+${formatFormationCoefficient(mpRegenPostRatioPct, 1)}%`,
      },
    ]
  }
  if (buff.teamWide) {
    items.push({
      glyph: 'realm',
      label: t('market.effect.badgeFormationScope'),
      tone: 'gold',
      value: t('market.effect.formationScopeTeam'),
    })
  }
  // 1. 效果通道载荷：层数承载通道按层数折算当前总加成（与结算口径一致；移形闪避后段倍率按实例生效不随层数放大），
  // tone 按折算后正负取注册表声明的正/负色调。
  for (const effect of buff.effects ?? []) {
    if (effect.value === 0 || !isBuffEffectChannel(effect.channel)) continue
    const info = BUFF_CHANNELS[effect.channel]
    const isSingleYixingEvasion = buff.buffId === 'buff.yixing' && effect.channel === 'evasionPostRatio'
    const effectiveStacks = isSingleYixingEvasion ? 1 : stacks
    const displayValue = info.perStack && !isSingleYixingEvasion ? effect.value * effectiveStacks : effect.value
    items.push({
      glyph: info.glyph,
      label: t(info.labelKey),
      tone: (displayValue < 0 ? info.negativeTone : info.positiveTone) as PillTone,
      value: formatBuffChannelValue(info, effect.value, effectiveStacks, isSingleYixingEvasion ? false : buff.isPerStack),
    })
  }

  // 2. 通用属性比率字典
  if (buff.statRatios) {
    for (const [modKey, modVal] of Object.entries(buff.statRatios)) {
      if (modVal !== 0) {
        const statKey = modKey.replace(/Ratio$/, '')
        const labelKey = STAT_RATIO_LABEL_KEYS[statKey] ?? STAT_RATIO_LABEL_KEYS[modKey]
        const label = labelKey ? t(labelKey) : modKey
        const isNeg = modVal < 0
        const glyph = resolveStatGlyph(statKey) ?? resolveStatGlyph(modKey) ?? 'foundation'
        const defaultTone = (STAT_TONE_MAP[statKey] ?? STAT_TONE_MAP[modKey] ?? 'default') as PillTone
        items.push({
          glyph,
          label,
          tone: isNeg ? 'crimson' : defaultTone,
          value: signedPercent(modVal),
        })
      }
    }
  }

  // 2.5 「移形」与「蓄意」特殊机制条目（与特质、技能、战斗面板复用同一声明，避免多处文案漂移）
  if (buff.buffId === 'buff.yixing') {
    appendYixingMechanicItems(items, !items.some(item => item.glyph === 'evasion'))
  }
  if (buff.buffId === 'buff.xuyi') {
    items.push(
      {
        glyph: 'total-damage',
        label: t('market.effect.badgeXuyiStackSource'),
        tone: 'gold',
        value: t('market.effect.xuyiStackSourceValue'),
      },
      {
        glyph: 'parry-break',
        label: t('market.effect.badgeXuyiBurstTrigger'),
        tone: 'purple',
        value: t('market.effect.xuyiBurstTriggerValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeXuyiBurstDamage'),
        tone: 'crimson',
        value: t('market.effect.xuyiBurstDamageValue'),
      }
    )
  }

  if (buff.buffId === 'buff.shuangji-yin' || buff.buffId === 'buff.shuangji-yang') {
    const yin = buff.buffId === 'buff.shuangji-yin'
    const from = t(yin ? 'game.abilityDesc.attackStat.physical' : 'game.abilityDesc.attackStat.spell')
    const to = t(yin ? 'game.abilityDesc.attackStat.spell' : 'game.abilityDesc.attackStat.physical')
    items.push(
      { glyph: yin ? 'phys-atk' : 'spell-atk', label: from, tone: yin ? 'crimson' : 'indigo', value: '0' },
      { glyph: yin ? 'spell-atk' : 'phys-atk', label: to,
        tone: yin ? 'indigo' : 'crimson', value: `+${from} × ${stacks / 2}%` },
    )
  }

  if (buff.buffId === 'buff.shengjizhanfang') {
    items.push(
      {
        glyph: 'hp-regen',
        label: t('market.effect.badgeXuyiStackSource'),
        tone: 'emerald',
        value: t('market.effect.shengjizhanfangStackSourceValue'),
      },
      {
        glyph: 'action-speed',
        label: t('market.effect.badgeXuyiBurstTrigger'),
        tone: 'purple',
        value: t('market.effect.shengjizhanfangBurstTriggerValue'),
      },
      {
        glyph: 'spell-damage',
        label: t('market.effect.badgeXuyiBurstDamage'),
        tone: 'cyan',
        value: t('market.effect.shengjizhanfangBurstDamageValue'),
      }
    )
  }

  if (buff.buffId === 'buff.cantian-jueyi') {
    items.push(
      {
        glyph: 'action-speed',
        label: t('market.effect.badgeTriggerCondition'),
        tone: 'amber',
        value: t('market.effect.cantianTriggerValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeCantianDamage'),
        tone: 'bronze',
        value: t('market.effect.cantianDamageFormula'),
      }
    )
  }

  if (buff.buffId === 'buff.qingtian-zhinu') {
    items.push(
      {
        glyph: 'armor',
        label: t('market.effect.badgeXuyiStackSource'),
        tone: 'gold',
        value: t('market.effect.qingtianRageStackSourceValue'),
      },
      {
        glyph: 'phys-damage',
        label: t('market.effect.badgeQingtianRageDamage'),
        tone: 'crimson',
        value: buff.isPerStack
          ? t('market.effect.qingtianRageDamagePerStack')
          : t('market.effect.qingtianRageDamageFormula', {
              pct: formatNumber(10 * stacks, { showDecimals: false }),
            }),
      }
    )
  }

  // 3. 若无点数解析，回退到原有文本解析
  if (items.length === 0) {
    const rawLines = describeBuffEffectLines(buff)
    for (const line of rawLines) {
      items.push({
        glyph: 'foundation',
        label: t('market.effect.badgeGeneral'),
        tone: 'gold',
        value: line,
      })
    }
  }

  return items
}

/**
 * 解析追忆副本专属核心装备的机制被动副卡与关联状态副卡。
 * 特效比率、冷却与叠层上限均为固定值，不随装备强化等级二次乘算。
 */
export function resolveEquipmentPassiveAsideCards(equipmentId: string): FloatingAsideCard[] {
  const t = getT()
  function passive(id: string, title: string, trigger: string, grant: string, glyph: string, subtitle?: string) {
    return [createBonusAsideCard({
      id: `aside-eq-passive-${id}`,
      mark: t('market.aside.equipmentPassive'),
      title, subtitle, tone: id === 'mingmie' ? 'purple' : 'cyan',
      items: [
        { glyph, label: t('market.effect.badgeTriggerCondition'), tone: 'indigo', value: trigger },
        { glyph, label: t('market.effect.badgeGeneral'), tone: 'gold', value: grant },
      ],
    })]
  }
  switch (equipmentId) {
    case 'equipment.jindan-39':
      return passive('zhenhai', t('market.effect.passiveZhenhaiTitle'), t('market.effect.passiveZhenhaiTrigger'),
        t('market.effect.passiveZhenhaiGrant'), 'armor')
    case 'equipment.jindan-40':
      return passive('tongxin', t('market.effect.passiveTongxinTitle'), t('market.effect.passiveTongxinTrigger'),
        t('market.effect.passiveTongxinGrant'), 'hp')
    case 'equipment.jindan-41':
      return passive('qieying', t('market.effect.passiveQieyingTitle'), t('market.effect.passiveQieyingTrigger'),
        t('market.effect.passiveQieyingGrant'), 'evasion')
    case 'equipment.jindan-42':
      return passive('fuyinzhuzhen', t('market.effect.passiveFuyinZhuzhenTitle'), t('market.effect.passiveFuyinZhuzhenTrigger'),
        t('market.effect.passiveFuyinZhuzhenGrant'), 'spell-atk')
    case 'equipment.jindan-43':
      return passive('guichao', t('market.effect.passiveGuichaoTitle'), t('market.effect.passiveGuichaoTrigger'),
        t('market.effect.passiveGuichaoGrant'), 'mp-regen', t('market.effect.passiveGuichaoCooldown'))
    case 'equipment.jindan-44':
      return passive('mingmie', t('market.effect.passiveMingmieTitle'), t('market.effect.passiveMingmieTrigger'),
        t('market.effect.passiveMingmieGrant'), 'phys-damage', t('market.effect.passiveMingmieDuration'))
    case 'equipment.changhu-pendant':
      return [
        createBonusAsideCard({
          id: 'aside-eq-passive-elei',
          mark: t('market.aside.equipmentPassive'),
          title: t('market.effect.passiveEleiTitle'),
          subtitle: t('market.effect.passiveEleiCooldown'),
          tone: 'cyan',
          items: [
            {
              glyph: 'crit',
              label: t('market.effect.badgeTriggerCondition'),
              tone: 'gold',
              value: t('market.effect.passiveEleiTrigger'),
            },
            {
              glyph: 'spell-atk',
              label: t('market.effect.badgeEleiDamage'),
              tone: 'emerald',
              value: t('market.effect.passiveEleiDamage'),
            },
          ],
        }),
      ]
    case 'equipment.golden-ape-cloak': {
      const jianjueName = t('combat.trigger.buff.jianjue')
      const cantianName = t('combat.trigger.buff.cantianJueyi')
      const jianjueItems = extractBuffBonusItems({
        buffId: 'buff.jianjue',
        name: jianjueName,
        effects: [
          { channel: 'defensePostRatio', value: 0.01 },
          { channel: 'magicResistancePostRatio', value: 0.01 },
        ],
        stacks: 1,
        isPerStack: true,
      })
      const cantianItems = extractBuffBonusItems({
        buffId: 'buff.cantian-jueyi',
        name: cantianName,
        stacks: 1,
      })
      return [
        createBonusAsideCard({
          id: 'aside-eq-passive-jianjue',
          mark: t('market.aside.equipmentPassive'),
          title: t('market.effect.passiveJianjueTitle'),
          subtitle: t('market.aside.maxStacks', { stacks: 30 }),
          tone: 'cyan',
          items: [
            {
              glyph: 'armor',
              label: t('market.effect.badgeTriggerCondition'),
              tone: 'bronze',
              value: t('market.effect.passiveJianjueTrigger'),
            },
            {
              glyph: 'phys-damage',
              label: t('market.effect.badgeFullStackAwaken'),
              tone: 'gold',
              value: t('market.effect.passiveJianjueAwaken'),
            },
          ],
        }),
        createStandaloneBuffAsideCard({
          id: 'aside-eq-buff-jianjue',
          name: jianjueName,
          kind: 'buff',
          subtitle: t('game.abilityAside.permanentInCombat'),
          items: jianjueItems,
        }),
        createStandaloneBuffAsideCard({
          id: 'aside-eq-buff-cantian-jueyi',
          name: cantianName,
          kind: 'state',
          subtitle: t('game.abilityAside.permanentInCombat'),
          items: cantianItems,
        }),
      ]
    }
    case 'equipment.starfall-crown': {
      const ranhunName = t('combat.trigger.buff.ranhun')
      const ranhunItems = extractBuffBonusItems({
        buffId: 'buff.ranhun',
        name: ranhunName,
        effects: [{ channel: 'fireSpellDamagePerSecond', value: 1 }],
        stacks: 1,
        isPerStack: true,
      })
      return [
        createBonusAsideCard({
          id: 'aside-eq-passive-xingyun',
          mark: t('market.aside.equipmentPassive'),
          title: t('market.effect.passiveXingyunTitle'),
          subtitle: t('market.effect.passiveOncePerBattle'),
          tone: 'purple',
          items: [
            {
              glyph: 'action-speed',
              label: t('market.effect.badgeTriggerCondition'),
              tone: 'amber',
              value: t('market.effect.passiveXingyunTrigger'),
            },
            {
              glyph: 'phys-damage',
              label: t('market.effect.badgeXingyunDamage'),
              tone: 'crimson',
              value: t('market.effect.passiveXingyunDamage'),
            },
            {
              glyph: 'element-fire',
              label: t('market.effect.badgeXingyunBurn'),
              tone: 'amber',
              value: t('market.effect.passiveXingyunBurn'),
            },
          ],
        }),
        createStandaloneBuffAsideCard({
          id: 'aside-eq-buff-xingyun-ranhun',
          name: ranhunName,
          kind: 'debuff',
          durationSeconds: 5,
          refreshOnStack: true,
          items: ranhunItems,
        }),
      ]
    }
    case 'equipment.wuyin-spirit-sword': {
      const jianyiName = t('combat.trigger.buff.jianyi')
      const jianyiItems = extractBuffBonusItems({
        buffId: 'buff.jianyi',
        name: jianyiName,
        effects: [
          { channel: 'attackPowerPostRatio', value: 0.3 },
          { channel: 'criticalPostRatio', value: 0.3 },
          { channel: 'criticalDamagePoints', value: 30 },
        ],
        stacks: 1,
        isPerStack: true,
      })
      return [
        createBonusAsideCard({
          id: 'aside-eq-passive-qingming',
          mark: t('market.aside.equipmentPassive'),
          title: t('market.effect.passiveQingmingTitle'),
          subtitle: t('market.effect.passiveBattleStart'),
          tone: 'purple',
          items: [
            {
              glyph: 'action-speed',
              label: t('market.effect.badgeTriggerCondition'),
              tone: 'gold',
              value: t('market.effect.passiveQingmingTrigger'),
            },
            {
              glyph: 'phys-atk',
              label: t('market.effect.badgeQingmingGrant'),
              tone: 'gold',
              value: t('market.effect.passiveQingmingGrant'),
            },
          ],
        }),
        createStandaloneBuffAsideCard({
          id: 'aside-eq-buff-qingming-jianyi',
          name: jianyiName,
          kind: 'buff',
          durationSeconds: 10,
          refreshOnStack: true,
          items: jianyiItems,
        }),
      ]
    }
    case 'equipment.cangwu-tianshu-staff': {
      const tianshuName = t('combat.trigger.buff.tianshu')
      const tianshuItems = extractBuffBonusItems({
        buffId: 'buff.tianshu',
        name: tianshuName,
        effects: [{ channel: 'skillBonusPoints', value: 5 }],
        stacks: 1,
        isPerStack: true,
      })
      return [
        createBonusAsideCard({
          id: 'aside-eq-passive-xuanshu',
          mark: t('market.aside.equipmentPassive'),
          title: t('market.effect.passiveXuanshuTitle'),
          subtitle: t('market.aside.maxStacks', { stacks: 10 }),
          tone: 'purple',
          items: [
            {
              glyph: 'spell-atk',
              label: t('market.effect.badgeTriggerCondition'),
              tone: 'indigo',
              value: t('market.effect.passiveXuanshuTrigger'),
            },
            {
              glyph: 'skill-bonus',
              label: t('market.effect.badgeXuanshuGrant'),
              tone: 'gold',
              value: t('market.effect.passiveXuanshuGrant'),
            },
          ],
        }),
        createStandaloneBuffAsideCard({
          id: 'aside-eq-buff-tianshu',
          name: tianshuName,
          kind: 'buff',
          subtitle: t('game.abilityAside.permanentInCombat'),
          items: tianshuItems,
        }),
      ]
    }
    default:
      return []
  }
}

/**
 * 追加「移形」状态的共性规则条目（可按需补全闪避 +100% 条目），
 * 供战内 Buff 悬停、技能独立 Buff 副卡与特质「剑与心」副卡统一复用。
 */
export function appendYixingMechanicItems(
  items: BonusAsideItem[],
  includeEvasion = false
): void {
  const t = getT()
  if (includeEvasion) {
    items.push({
      glyph: 'evasion',
      label: t('market.effect.badgeEvasionPostRatio'),
      tone: 'cyan',
      value: '+100%',
    })
  }
  items.push(
    {
      glyph: 'accuracy',
      label: t('market.effect.badgeAccuracy'),
      tone: 'jade',
      value: '+100%',
    },
    {
      glyph: 'action-speed',
      label: t('market.effect.badgeYixingConsume'),
      tone: 'amber',
      value: t('market.effect.yixingConsumeValue'),
    }
  )
}

/** 向下兼容别名与转发 */
export type StructuredEffectItem = BonusAsideItem
export const resolveStructuredBuffEffects = extractBuffBonusItems
export const EffectAsideBody = BonusAsideList

/**
 * 坊市「市场价格」副卡（惰性求值）：按 (itemId, 强化等级) 命中 gameStore.marketStats
 * 中服务端持续维护的品种行情，展示卖一价/在售量、买一价/收购量与当日/当周成交量；
 * 仅可交易标的产出卡片（item.isTradable 或装备变体簿），无盘口一侧价格显示 "-"。
 */
function resolveMarketStatsAsideCard(
  itemId: string,
  enhancementLevel: number,
  itemDef: ItemDefinition | undefined,
  eqDef: CombatEquipmentDefinition | undefined,
): FloatingAsideCard | null {
  // 可交易口径与坊市浏览网格一致：配表 isTradable 物品或装备类标的（全部装备可挂单）。
  const tradable = itemDef?.isTradable === true
    || eqDef !== undefined
    || itemId.startsWith('equipment.')
  if (!tradable) return null
  const t = getT()
  const gameState = useGameStore.getState()
  const stats = gameState.marketStats[marketStatsKey(itemId, enhancementLevel)]
  const eqBasePrice = (eqDef !== undefined || itemId.startsWith('equipment.'))
    ? resolveEquipmentBaseSellPrice(itemId, eqDef)
    : 0
  const protectionPrice = eqBasePrice > 0
    ? resolveProtectionUnitPrice(eqBasePrice, eqDef, gameState.items, gameState.equipment)
    : 0
  const vendorPrice = itemDef?.sellPrice && itemDef.sellPrice > 0
    ? (isFabao(itemId) ? calculateEquipmentSellPrice(itemDef.sellPrice, itemDef.sellPrice, enhancementLevel) : itemDef.sellPrice)
    : eqBasePrice > 0
      ? calculateEquipmentSellPrice(eqBasePrice, protectionPrice, enhancementLevel)
      : (computeManualFallbackSellPrice(itemId) || null)
  const spiritUnit = t('market.spiritUnit')

  const askPrice = stats?.bestAskPrice ?? null
  const bidPrice = stats?.bestBidPrice ?? null
  const askQty = stats?.askQuantity ?? 0
  const bidQty = stats?.bidQuantity ?? 0
  const dayVol = stats?.dayVolume ?? 0
  const weekVol = stats?.weekVolume ?? 0
  const referencePrice = stats?.referencePrice != null && stats.referencePrice > 0 ? stats.referencePrice : null

  let subtitleNode: ReactNode
  if (referencePrice !== null) {
    subtitleNode = (
      <span className="daohua-market-aside-head-ref">
        <span className="daohua-market-aside-head-ref-label">{t('market.price.referencePriceLabel')}</span>
        <span className="daohua-market-aside-head-ref-val">{formatNumber(referencePrice, { showDecimals: false })}</span>
        <span className="daohua-market-aside-head-ref-unit">{spiritUnit}</span>
      </span>
    )
  } else if (vendorPrice !== null) {
    subtitleNode = (
      <span className="daohua-market-aside-head-ref daohua-market-aside-head-ref--fallback">
        <span className="daohua-market-aside-head-ref-label">{t('market.price.guaranteedPriceLabel')}</span>
        <span className="daohua-market-aside-head-ref-val">{formatNumber(vendorPrice, { showDecimals: false })}</span>
        <span className="daohua-market-aside-head-ref-unit">{spiritUnit}</span>
      </span>
    )
  } else {
    subtitleNode = (
      <span className="daohua-market-aside-head-ref daohua-market-aside-head-ref--none">
        <span className="daohua-market-aside-head-ref-label">{t('market.price.referencePriceLabel')}</span>
        <span className="daohua-market-aside-head-ref-val">{t('market.price.none')}</span>
      </span>
    )
  }

  return {
    id: `aside-market-${itemId}-${enhancementLevel}`,
    mark: t('market.price.mark'),
    title: t('market.price.title'),
    subtitle: subtitleNode,
    tone: 'gold',
    content: (
      <div className="daohua-market-aside-body">
        {/* 最低在售 */}
        <div className="daohua-market-aside-row">
          <span className="daohua-market-aside-badge daohua-market-aside-badge--ask">
            {t('market.price.askBadge')}
          </span>
          {askPrice !== null ? (
            <span className="daohua-market-aside-price-wrap">
              <span className="daohua-market-aside-price daohua-market-aside-price--ask">
                {formatNumber(askPrice)}
              </span>
              <span className="daohua-market-aside-unit">{spiritUnit}</span>
            </span>
          ) : (
            <span className="daohua-market-aside-empty">{t('market.price.none')}</span>
          )}
          <span className="daohua-market-aside-stock">
            <span className="daohua-market-aside-stock-label">{t('market.price.askStockLabel')}</span>
            <span className={`daohua-market-aside-stock-val daohua-market-aside-stock-val--ask ${askQty > 0 ? 'is-active' : 'is-zero'}`}>
              {formatNumber(askQty)}
            </span>
          </span>
        </div>

        {/* 最高求购 */}
        <div className="daohua-market-aside-row">
          <span className="daohua-market-aside-badge daohua-market-aside-badge--bid">
            {t('market.price.bidBadge')}
          </span>
          {bidPrice !== null ? (
            <span className="daohua-market-aside-price-wrap">
              <span className="daohua-market-aside-price daohua-market-aside-price--bid">
                {formatNumber(bidPrice)}
              </span>
              <span className="daohua-market-aside-unit">{spiritUnit}</span>
            </span>
          ) : (
            <span className="daohua-market-aside-empty">{t('market.price.none')}</span>
          )}
          <span className="daohua-market-aside-stock">
            <span className="daohua-market-aside-stock-label">{t('market.price.bidDemandLabel')}</span>
            <span className={`daohua-market-aside-stock-val daohua-market-aside-stock-val--bid ${bidQty > 0 ? 'is-active' : 'is-zero'}`}>
              {formatNumber(bidQty)}
            </span>
          </span>
        </div>

        {/* 系统回收价格 */}
        <div className="daohua-market-aside-row">
          <span className="daohua-market-aside-badge daohua-market-aside-badge--recycle">
            {t('market.price.recycleBadge')}
          </span>
          {vendorPrice !== null ? (
            <span className="daohua-market-aside-price-wrap">
              <span className="daohua-market-aside-price daohua-market-aside-price--recycle">
                {formatNumber(vendorPrice)}
              </span>
              <span className="daohua-market-aside-unit">{spiritUnit}</span>
            </span>
          ) : (
            <span className="daohua-market-aside-empty daohua-market-aside-empty--muted">
              {t('market.price.notRecyclable')}
            </span>
          )}
        </div>

        {/* 分隔线与成交统计 */}
        <div className="daohua-market-aside-divider" />
        <div className="daohua-market-aside-row daohua-market-aside-row--volume">
          <span className="daohua-market-aside-badge daohua-market-aside-badge--volume">
            {t('market.price.volumeBadge')}
          </span>
          <div className="daohua-market-aside-volume-items">
            <span className="daohua-market-aside-volume-chip">
              <span className="daohua-market-aside-volume-label">{t('market.price.dayVolume')}</span>
              <span className="daohua-market-aside-volume-val">{formatNumber(dayVol)}</span>
            </span>
            <span className="daohua-market-aside-volume-chip">
              <span className="daohua-market-aside-volume-label">{t('market.price.weekVolume')}</span>
              <span className="daohua-market-aside-volume-val">{formatNumber(weekVol)}</span>
            </span>
          </div>
        </div>
      </div>
    ),
  }
}

/**
 * 提取丹药与消耗品的持续增益 Buff 效果，构造为独立的附属气泡卡片 (Aside Cards)
 */
export function resolveItemAsideCards(
  definition?: ItemDefinition,
  fallbackName?: string,
  sustainedPoints?: number,
): FloatingAsideCard[] {
  if (!definition) return []
  const t = getT()
  const cards: FloatingAsideCard[] = []
  const durationSubtitle = definition.durationSeconds && definition.durationSeconds > 0
    ? t('market.aside.duration', { seconds: formatNumber(definition.durationSeconds) })
    : undefined

  // 1. 修炼丹药/持续消耗品效果 (如引气丹、通脉丹)
  if (definition.cultivationMultiplier && definition.cultivationMultiplier > 1) {
    const items: BonusAsideItem[] = [
      {
        glyph: 'bio-cultivation',
        label: t('market.aside.badgeCultivation'),
        tone: 'qi',
        value: sustainedPercent(definition.cultivationMultiplier - 1, sustainedPoints),
      },
    ]
    cards.push(
      createBonusAsideCard({
        id: `aside-cultivation-${definition.itemId}`,
        mark: t('market.aside.buff'),
        title: fallbackName || definition.name || t('market.aside.buff'),
        subtitle: durationSubtitle,
        tone: 'qi',
        items,
      })
    )
  }

  // 2. 采集产出加成 (如寻灵香)
  if (definition.gatheringMultiplier && definition.gatheringMultiplier > 1) {
    const items: BonusAsideItem[] = [
      {
        glyph: 'alchemy',
        label: t('market.aside.badgeGathering'),
        tone: 'jade',
        value: sustainedPercent(definition.gatheringMultiplier - 1, sustainedPoints),
      },
    ]
    cards.push(
      createBonusAsideCard({
        id: `aside-gathering-${definition.itemId}`,
        mark: t('market.aside.buff'),
        title: fallbackName || definition.name || t('market.aside.buff'),
        subtitle: durationSubtitle,
        tone: 'jade',
        items,
      })
    )
  }

  // 3. 炼丹产出加成 (如地火引)
  if (definition.alchemyMultiplier && definition.alchemyMultiplier > 1) {
    const items: BonusAsideItem[] = [
      {
        glyph: 'alchemy',
        label: t('market.aside.badgeAlchemy'),
        tone: 'gold',
        value: sustainedPercent(definition.alchemyMultiplier - 1, sustainedPoints),
      },
    ]
    cards.push(
      createBonusAsideCard({
        id: `aside-alchemy-${definition.itemId}`,
        mark: t('market.aside.buff'),
        title: fallbackName || definition.name || t('market.aside.buff'),
        subtitle: durationSubtitle,
        tone: 'gold',
        items,
      })
    )
  }

  // 4. 百艺技艺速度加成 (如定神香、青灵香)
  if (definition.techniqueSpeedRatio && definition.techniqueSpeedRatio > 0) {
    const items: BonusAsideItem[] = [
      {
        glyph: 'forging',
        label: t('market.aside.badgeTechniqueSpeed'),
        tone: 'gold',
        value: sustainedPercent(definition.techniqueSpeedRatio, sustainedPoints),
      },
    ]
    cards.push(
      createBonusAsideCard({
        id: `aside-technique-${definition.itemId}`,
        mark: t('market.aside.buff'),
        title: fallbackName || definition.name || t('market.aside.buff'),
        subtitle: durationSubtitle,
        tone: 'gold',
        items,
      })
    )
  }

  // 5. 强化成功率加成 (如淬灵粉、固灵砂)
  if (definition.enhancementSuccessBonus && definition.enhancementSuccessBonus > 0) {
    const items: BonusAsideItem[] = [
      {
        glyph: 'threat-bonus',
        label: t('market.aside.badgeEnhancementSuccess'),
        tone: 'gold',
        value: sustainedPercent(definition.enhancementSuccessBonus, sustainedPoints),
      },
    ]
    cards.push(
      createBonusAsideCard({
        id: `aside-enhancement-${definition.itemId}`,
        mark: t('market.aside.buff'),
        title: fallbackName || definition.name || t('market.aside.buff'),
        subtitle: durationSubtitle,
        tone: 'gold',
        items,
      })
    )
  }

  // 4. 战斗丹药与阵法附带的 Buff 效果 (如止血散、顺气丸、迷踪阵、神行符、隐身符)
  for (const buff of definition.buffEffects ?? []) {
    // 杀伐奇阵盘机制已在主卡片自身内部完整展示，不在此生成右侧增益副气泡
    if (
      buff.buffId === 'formation.tianlei' ||
      buff.buffId === 'formation.xuesha' ||
      buff.buffId === 'formation.gengjin' ||
      buff.buffId === 'formation.fentian' ||
      buff.buffId === 'formation.zhenyue' ||
      buff.buffId === 'formation.xueji'
    ) {
      continue
    }
    // 配表 Buff 定义为平铺键规格：转换为通道载荷后走统一注册表解析。
    const buffEffects = specToBuffEffects(buff as unknown as Record<string, number | undefined>, 1)
    const items = extractBuffBonusItems({ ...buff, effects: buffEffects })
    const isDebuff = buffEffects.some(effect => (effect.value < 0 && effect.channel !== 'threatPoints') || isHarmfulBuffEffect(effect))
    cards.push(
      createStandaloneBuffAsideCard({
        id: `aside-buff-${buff.name}`,
        name: buff.buffId ? resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name) : buff.name,
        kind: isDebuff ? 'debuff' : 'buff',
        durationSeconds: buff.durationSeconds && buff.durationSeconds > 0 ? buff.durationSeconds : definition.durationSeconds,
        tone: 'gold',
        items,
      })
    )
  }

  // 4b. 即时打击符箓附加的战内减益副卡（如定神符附带麻痹、怒焰符附带燃烧）
  if (definition.strike?.onHitBuff) {
    const ohb = definition.strike.onHitBuff
    const ohbEffects = specToBuffEffects(ohb as unknown as Record<string, number | undefined>, 1)
    const ohbItems = extractBuffBonusItems({
      buffId: ohb.buffId,
      name: ohb.name,
      effects: ohbEffects,
      stacks: 1,
      isPerStack: (ohb.baseStacks ?? 1) > 1,
    })
    cards.push(
      createStandaloneBuffAsideCard({
        id: `aside-strike-debuff-${definition.itemId}-${ohb.buffId || 'debuff'}`,
        name: ohb.buffId ? resolveLocalizedEntityName(t, 'buff', ohb.buffId, ohb.name) : (ohb.name || t('market.aside.debuff')),
        kind: 'debuff',
        durationSeconds: ohb.durationSeconds ?? 5,
        refreshOnStack: true,
        items: ohbItems,
      }),
    )
  }
  if ((definition.strike?.ranhunBaseStacks ?? 0) > 0 || (definition.strike?.ranhunSpellAttackRatio ?? 0) > 0) {
    const ranhunName = t('combat.trigger.buff.ranhun')
    const ranhunItems = extractBuffBonusItems({
      buffId: 'buff.ranhun',
      name: ranhunName,
      effects: [{ channel: 'fireSpellDamagePerSecond', value: 1 }],
      stacks: 1,
      isPerStack: true,
    })
    cards.push(
      createStandaloneBuffAsideCard({
        id: `aside-strike-ranhun-${definition.itemId}`,
        name: ranhunName,
        kind: 'debuff',
        durationSeconds: 5,
        refreshOnStack: true,
        items: ranhunItems,
      }),
    )
  }

  // 5. 功法秘籍/残卷战技参悟
  const manualAside = resolveManualAsideCard(definition.itemId, definition.category)
  if (manualAside) {
    cards.push(manualAside)
  }

  return cards
}

/**
 * 功法秘籍/残卷副卡片解析：将秘籍全本或残卷关联的战技技能数据提取为联动展示的副卡片
 */
export function resolveManualAsideCard(
  itemId: string,
  category?: string,
  abilities?: readonly CombatAbilityDefinition[]
): FloatingAsideCard | null {
  const isTome = itemId.startsWith('item.tome.')
  const isFragment = itemId.startsWith('item.fragment.')
  const isManual = isTome || isFragment || category === 'manual' || category === 'manualFragment'
  if (!isManual || itemId === UNIVERSAL_FRAGMENT_ID) return null

  let abilityId: string
  if (isTome) {
    abilityId = `ability.${itemId.slice('item.tome.'.length)}`
  } else if (isFragment) {
    abilityId = `ability.${itemId.slice('item.fragment.'.length)}`
  } else if (itemId.startsWith('item.')) {
    abilityId = `ability.${itemId.slice('item.'.length)}`
  } else {
    abilityId = `ability.${itemId}`
  }

  const abilityList = abilities ?? useGameStore.getState().abilities
  const ability = abilityList.find((a) => a.abilityId === abilityId)
  if (!ability) return null

  const t = getT()
  const abilityInfo = describeAbility(ability, 1)
  const isFrag = isFragment || category === 'manualFragment'
  const mark = isFrag
    ? t('market.aside.fragmentComprehension')
    : t('market.aside.tomeComprehension')

  // 流派词条未登记时（配表新增 style）直接省略前缀，避免把词条键裸显成标识。
  const rawStyleLabel = ability.style ? t(`game.abilityStyle.${ability.style}`) : ''
  const styleLabel = rawStyleLabel.startsWith('game.') ? '' : rawStyleLabel
  const categoryLabel = formatAbilityCategory(ability.category, ability.element)
  const subtitle = styleLabel ? `${styleLabel} · ${categoryLabel}` : categoryLabel

  const bonusElements = abilityInfo.bonuses?.map((bonus) => {
    const glyph = resolveStatGlyph(bonus.key) ?? resolveStatGlyph(bonus.label)
    return (
      <PillBonusLabel
        key={bonus.key}
        icon={glyph ? <StatGlyph glyph={glyph} size={14.5} /> : undefined}
        label={bonus.label}
        tone={bonus.tone as PillTone}
        value={bonus.value}
      />
    )
  }) ?? []

  const lines = [
    ...abilityInfo.lines,
    ...bonusElements,
  ]

  return {
    id: `aside-manual-${ability.abilityId}`,
    mark,
    title: resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name),
    subtitle,
    tone: 'qi',
    lines,
    content: (
      <div>
        {abilityInfo.description && (
          <ValueText className="effect-value-capsule" text={abilityInfo.description} />
        )}
        {abilityInfo.radarMultipliers && (
          <RootAspectRadarChart
            efficiency={abilityInfo.radarEfficiency}
            multipliers={abilityInfo.radarMultipliers}
          />
        )}
      </div>
    ),
  }
}

/**
 * 装备与战斗属性到修仙色彩主题（PillTone）的标准对应字典
 * 严格与内视属性面板（InsightPage）保持完全一致：
 * - 物理攻击/威能/吸血/威胁 -> crimson（赤红）
 * - 术法攻击 -> indigo（靛紫）
 * - 生命上限/生命回复/伤害减免 -> emerald（翡翠绿）
 * - 灵力上限/灵力回复/冷却缩减 -> cyan（灵气青）
 * - 物理护甲/护甲穿透 -> bronze（青铜）
 * - 术法抗性/法术穿透 -> violet（紫罗兰）
 * - 命中 -> sky（天蓝）
 * - 闪避/行动速度 -> teal（水绿）
 * - 暴击率/暴击伤害 -> gold（道金）
 * - 免暴/韧性 -> slate（玄岩灰）
 * - 破招 -> amber（琥珀橙）
 * - 化解 -> silver（银白）
 * - 五行克制 -> 金 gold / 木 emerald / 水 cyan / 火 amber / 土 bronze
 */
export const STAT_TONE_MAP: Record<string, PillTone> = {
  // 物理攻击类 (赤红)
  physicalAttack: 'crimson',
  physAtk: 'crimson',
  damage: 'crimson',
  damageRatio: 'crimson',
  lifeStealRatio: 'crimson',
  hpDrainRatio: 'crimson',
  threatRatio: 'crimson',
  threatBonus: 'crimson',
  threatBonusPoints: 'crimson',
  basicAttackBonus: 'crimson',
  basicAttackBonusPoints: 'crimson',

  // 术法攻击类 (靛紫)
  spellAttack: 'indigo',
  spellAtk: 'indigo',

  skillBonus: 'indigo',
  skillBonusPoints: 'indigo',
  talismanDamageBonus: 'amber',
  talismanDamageBonusPoints: 'amber',
  formationDamageBonus: 'purple',
  formationDamageBonusPoints: 'purple',
  // 生命类 (翡翠绿)
  maxHitpoints: 'emerald',
  hp: 'emerald',
  hitpointRegen: 'emerald',
  hpRegen: 'emerald',
  healingBonusRatio: 'emerald',
  damageAbsorption: 'emerald',
  damageAbsorptionRatio: 'emerald',
  damageReduction: 'emerald',
  fixedDamageBonus: 'emerald',
  fixedDamageReduction: 'emerald',
  fixedPhysicalDamageBonus: 'crimson',
  fixedPhysicalDamageReduction: 'crimson',
  fixedSpellDamageBonus: 'indigo',
  fixedSpellDamageReduction: 'indigo',

  // 灵力类 (灵气青)
  maxManapoints: 'cyan',
  mp: 'cyan',
  manapointRegen: 'cyan',
  mpRegen: 'cyan',
  travelSpeedPoints: 'jade',
  searchSpeedPoints: 'jade',
  consumableCooldownReductionPoints: 'cyan',
  consumableEffectPoints: 'gold',
  consumableSavePoints: 'emerald',
  cooldownReduction: 'cyan',
  cooldownSpeed: 'cyan',
  manaCostReduction: 'cyan',
  talismanFormationDamageReduction: 'cyan',
  talismanFormationDamageReductionPoints: 'cyan',

  // 物理护甲与穿透 (青铜)
  physicalArmor: 'bronze',
  armor: 'bronze',
  penetrationRatio: 'bronze',
  armorDamageRatio: 'bronze',
  armorPen: 'bronze',

  // 术法抗性与法穿 (紫罗兰)
  spellResistance: 'violet',
  mr: 'violet',
  magicResistance: 'violet',
  magicRes: 'violet',
  magicPen: 'violet',

  healingBonus: 'violet',
  healingBonusPoints: 'violet',
  // 命中 (天蓝)
  accuracy: 'sky',
  hit: 'sky',
  accuracyRatio: 'sky',

  // 闪避与攻速 (水绿)
  evasion: 'teal',
  eva: 'teal',
  evasionRatio: 'teal',
  actionSpeed: 'teal',
  attackSpeedRatio: 'teal',

  // 暴击体系 (道金)
  criticalChance: 'gold',
  crit: 'gold',
  criticalDamage: 'gold',
  criticalDamageRatio: 'gold',

  // 免暴与韧性 (玄岩灰)
  criticalAvoidance: 'slate',
  critAvoid: 'slate',
  tenacity: 'slate',

  // 破招 (琥珀橙)
  parryBreak: 'amber',
  breakPower: 'amber',

  // 化解 (银白)
  parryResolve: 'silver',

  // 掉落加成 (道金)
  dropBonus: 'gold',
  dropBonusPoints: 'gold',
}
/** 点数键 → 词条标签与曲线口径（战斗设计 §7.5：增伤类 Linear / 减伤速率类 NonLinear / 速率类 rate） */
const POINT_STAT_LABELS: Record<string, { label: string; curve: 'linear' | 'nonlinear' | 'rate' }> = {
  physicalDamageBonusPoints: { label: 'market.stat.physicalDamageBonus', curve: 'linear' },
  spellDamageBonusPoints: { label: 'market.stat.spellDamageBonus', curve: 'linear' },
  metalDamageBonusPoints: { label: 'market.stat.metalDamageBonus', curve: 'linear' },
  woodDamageBonusPoints: { label: 'market.stat.woodDamageBonus', curve: 'linear' },
  waterDamageBonusPoints: { label: 'market.stat.waterDamageBonus', curve: 'linear' },
  fireDamageBonusPoints: { label: 'market.stat.fireDamageBonus', curve: 'linear' },
  earthDamageBonusPoints: { label: 'market.stat.earthDamageBonus', curve: 'linear' },
  totalDamageBonusPoints: { label: 'market.stat.totalDamageBonus', curve: 'linear' },
  basicAttackBonusPoints: { label: 'market.stat.basicAttackBonus', curve: 'linear' },
  skillBonusPoints: { label: 'market.stat.skillBonus', curve: 'linear' },
  talismanDamageBonusPoints: { label: 'market.stat.talismanDamageBonus', curve: 'linear' },
  formationDamageBonusPoints: { label: 'market.stat.formationDamageBonus', curve: 'linear' },
  physicalDamageReductionPoints: { label: 'market.stat.physicalDamageReduction', curve: 'nonlinear' },
  spellDamageReductionPoints: { label: 'market.stat.spellDamageReduction', curve: 'nonlinear' },
  metalDamageReductionPoints: { label: 'market.stat.metalDamageReduction', curve: 'nonlinear' },
  woodDamageReductionPoints: { label: 'market.stat.woodDamageReduction', curve: 'nonlinear' },
  waterDamageReductionPoints: { label: 'market.stat.waterDamageReduction', curve: 'nonlinear' },
  fireDamageReductionPoints: { label: 'market.stat.fireDamageReduction', curve: 'nonlinear' },
  earthDamageReductionPoints: { label: 'market.stat.earthDamageReduction', curve: 'nonlinear' },
  talismanFormationDamageReductionPoints: { label: 'market.stat.talismanFormationDamageReduction', curve: 'nonlinear' },
  damageAbsorptionPoints: { label: 'market.stat.damageReduction', curve: 'nonlinear' },
  attackSpeedPoints: { label: 'market.stat.attackSpeed', curve: 'rate' },
  actionSpeedPoints: { label: 'market.stat.actionSpeed', curve: 'rate' },
  travelSpeedPoints: { label: 'market.stat.travelSpeed', curve: 'rate' },
  searchSpeedPoints: { label: 'market.stat.searchSpeed', curve: 'rate' },
  consumableCooldownReductionPoints: { label: 'market.stat.consumableCooldownReduction', curve: 'rate' },
  consumableEffectPoints: { label: 'market.stat.consumableEffect', curve: 'linear' },
  consumableSavePoints: { label: 'market.stat.consumableSave', curve: 'linear' },
  cooldownReductionPoints: { label: 'market.stat.cooldownReduction', curve: 'rate' },
  criticalDamageBonusPoints: { label: 'market.stat.criticalDamage', curve: 'linear' },
  threatBonusPoints: { label: 'market.stat.threatBonus', curve: 'linear' },
  threatOnTakenPoints: { label: 'market.stat.threatOnTaken', curve: 'linear' },
  hpDrainPoints: { label: 'market.stat.hpDrain', curve: 'linear' },
  mpDrainPoints: { label: 'market.stat.mpDrain', curve: 'linear' },
  damageReflectPoints: { label: 'market.stat.damageReflect', curve: 'linear' },
  healingBonusPoints: { label: 'market.stat.healingBonus', curve: 'linear' },
  dropBonusPoints: { label: 'market.stat.dropBonus', curve: 'linear' },
}
/** 技艺工具技艺标识 → 速度加成词条键 */
const TOOL_SPEED_LABEL_KEYS: Record<string, string> = {
  gathering: 'combat.nearby.attrGatheringSpeed',
  mining: 'combat.nearby.attrMiningSpeed',
  alchemy: 'combat.nearby.attrAlchemySpeed',
  forging: 'combat.nearby.attrForgingSpeed',
  talisman: 'combat.nearby.attrTalismanSpeed',
  formation: 'combat.nearby.attrFormationSpeed',
  enhancement: 'combat.nearby.attrEnhancementSpeed',
}

/** 装备固定值与百分比比率共用的基础属性 key -> i18n 词条键映射 */
const EQUIPMENT_COMMON_STAT_LABEL_KEYS: Record<string, string> = {
  physicalAttack: 'market.stat.physicalAttack',
  spellAttack: 'market.stat.spellAttack',
  physicalArmor: 'market.stat.physicalArmor',
  armor: 'market.stat.physicalArmor',
  spellResistance: 'market.stat.spellResistance',
  mr: 'market.stat.spellResistance',
  accuracy: 'market.stat.accuracy',
  hit: 'market.stat.accuracy',
  evasion: 'market.stat.evasion',
  eva: 'market.stat.evasion',
  maxHitpoints: 'market.stat.maxHitpoints',
  hp: 'market.stat.maxHitpoints',
  maxManapoints: 'market.stat.maxManapoints',
  mp: 'market.stat.maxManapoints',
  hitpointRegen: 'market.stat.hitpointRegen',
  hpRegen: 'market.stat.hitpointRegen',
  manapointRegen: 'market.stat.manapointRegen',
  mpRegen: 'market.stat.manapointRegen',
  criticalChance: 'market.stat.critChance',
  criticalAvoidance: 'market.stat.critAvoidance',
  criticalResistance: 'market.stat.critAvoidance',
  breakPower: 'market.stat.breakPower',
  break: 'market.stat.breakPower',
  parryResolve: 'market.stat.parryResolve',
  parry: 'market.stat.parryResolve',
  tenacity: 'market.stat.resilience',
}

/** 装备属性比率 key -> i18n 词条键映射 */
const EQUIPMENT_RATIO_LABEL_KEYS: Record<string, string> = {
  ...EQUIPMENT_COMMON_STAT_LABEL_KEYS,
  damage: 'market.stat.attackPower',
  damageAbsorption: 'market.stat.damageReduction',
  actionSpeed: 'market.stat.actionSpeed',
  cooldownReduction: 'market.stat.cooldownReduction',
}

/** 装备固定数值属性 key -> i18n 词条键映射 */
const EQUIPMENT_FLAT_LABEL_KEYS: Record<string, string> = {
  ...EQUIPMENT_COMMON_STAT_LABEL_KEYS,
  fixedDamageBonus: 'market.stat.fixedDamageBonus',
  fixedDamageReduction: 'market.stat.fixedDamageReduction',
  fixedPhysicalDamageBonus: 'market.stat.fixedPhysicalDamageBonus',
  fixedPhysicalDamageReduction: 'market.stat.fixedPhysicalDamageReduction',
  fixedSpellDamageBonus: 'market.stat.fixedSpellDamageBonus',
  fixedSpellDamageReduction: 'market.stat.fixedSpellDamageReduction',
}

/**
 * 提取装备的主干攻防数值、百分比点数与强化加成（供主卡片内联渲染与独立悬浮副窗共用）
 */
export function extractEquipmentBonusItems(
  equipment?: CombatEquipmentDefinition,
  enhancementLevel = 0
): BonusAsideItem[] {
  if (!equipment) return []
  const t = getT()
  const items: BonusAsideItem[] = []
  const clampedLvl = Number.isFinite(enhancementLevel)
    ? Math.min(ENHANCE_MAX_LEVEL, Math.max(0, Math.floor(enhancementLevel)))
    : 0
  const enhanceScale = Math.pow(1.05, clampedLvl)

  const { baseStatRatios, flatStats, rankedFlatStats, rankedBaseStatRatios, universalFlatStat = 0, universalBaseStatRatio = 0 } = equipment
  const count = Math.max(rankedFlatStats?.length ?? 0, rankedBaseStatRatios?.length ?? 0)
  for (let i = 0; i < count; i++) {
    const { flat, ratio, universal } = rankedStatAt(equipment, i)
    if (!universal) items.push({ label: '', icon: <EquipmentRank rank={i} />, tone: rankTone(i),
      value: formatRankedBonus(flat * enhanceScale, ratio * enhanceScale) })
  }
  if (universalFlatStat || universalBaseStatRatio) {
    items.push({ label: '', icon: <EquipmentRank rank="universal" />, tone: rankTone('universal'),
      value: formatRankedBonus(universalFlatStat * enhanceScale, universalBaseStatRatio * enhanceScale) })
  }
  if (baseStatRatios) {
    for (const [key, val] of Object.entries(baseStatRatios)) {
      if (val !== 0) {
        const label = EQUIPMENT_RATIO_LABEL_KEYS[key] ? t(EQUIPMENT_RATIO_LABEL_KEYS[key]) : key
        const tone = (STAT_TONE_MAP[key] ?? 'default') as PillTone
        const glyph = resolveStatGlyph(key) ?? undefined
        items.push({
          glyph,
          label,
          tone,
          value: signedPercent(val * enhanceScale),
        })
      }
    }
  }

  if (flatStats) {
    for (const [key, val] of Object.entries(flatStats)) {
      if (val === 0) continue
      const point = POINT_STAT_LABELS[key]
      if (point) {
        // 点数键（*Points）为百分比点数通道，与固定值同乘强化倍率（口径同服务端 PlayerAttributeResolver）。
        const scaled = val * enhanceScale
        const rawEffective = point.curve === 'nonlinear'
          ? (scaled >= 0 ? (scaled / (100 + scaled)) * 100 : scaled)
          : point.curve === 'linear'
            ? (scaled >= 0 ? scaled : -(Math.abs(scaled) / (100 + Math.abs(scaled))) * 100)
            : scaled
        const effective = +rawEffective.toFixed(1)
        const isTemplate = point.label.startsWith('market.effect.')
        const glyph = resolveStatGlyph(key) ?? undefined
        const tone = (STAT_TONE_MAP[key] ?? STAT_TONE_MAP[key.replace(/Points$/, '')] ?? 'default') as PillTone
        items.push({
          glyph,
          label: isTemplate ? t(point.label, { n: effective }) : t(point.label),
          tone,
          value: key === 'consumableCooldownReductionPoints'
            ? t('market.stat.cooldownPoints', { points: scaled.toFixed(2) })
            : equipment.slot === 'qiwu' ? `+${scaled.toFixed(2)}%`
              : isTemplate ? '' : `${effective >= 0 ? '+' : ''}${effective}%`,
        })
        continue
      }
      const label = EQUIPMENT_FLAT_LABEL_KEYS[key] ? t(EQUIPMENT_FLAT_LABEL_KEYS[key]) : key
      const tone = (STAT_TONE_MAP[key] ?? 'default') as PillTone
      const glyph = resolveStatGlyph(key) ?? undefined
      const isRegenFlat = key === 'hitpointRegen' || key === 'hpRegen' || key === 'manapointRegen' || key === 'mpRegen'
      const formattedFlat = isRegenFlat
        ? formatNumber(val * enhanceScale, { maxDecimals: 1 })
        : formatInteger(val * enhanceScale)
      items.push({
        glyph,
        label,
        tone,
        value: `+${formattedFlat}`,
      })
    }
  }

  if (equipment.techniqueBonus) {
    const { technique, speedRatio, enhancementSuccessBonus } = equipment.techniqueBonus
    if (speedRatio > 0) {
      const scaled = speedRatio * enhanceScale
      const percent = +(scaled * 100).toFixed(1)
      const labelKey = TOOL_SPEED_LABEL_KEYS[technique]
      const label = labelKey ? t(labelKey) : t('insight.combat.actionSpeed')
      const glyph = resolveStatGlyph(technique) ?? resolveStatGlyph('actionSpeed') ?? undefined
      items.push({
        glyph,
        label,
        tone: 'emerald',
        value: `+${percent}%`,
      })
    }
    // 强化技艺工具附加的固定强化成功率加成（不随工具自身强化等级缩放，总纲 §20.7.2）
    if (enhancementSuccessBonus && enhancementSuccessBonus > 0) {
      items.push({
        glyph: 'threat-bonus',
        label: t('market.aside.badgeEnhancementSuccess'),
        tone: 'gold',
        value: `+${formatNumber(enhancementSuccessBonus * 100, { maxDecimals: 1 })}%`,
      })
    }
  }

  return items
}

/**
 * 提取装备的主干攻防数值、百分比点数与强化加成（同属主卡片，统一按强化倍率结算）
 */
export function describeEquipmentEffects(
  equipment?: CombatEquipmentDefinition,
  enhancementLevel = 0
): ReactNode[] {
  const items = extractEquipmentBonusItems(equipment, enhancementLevel)
  return items.map((item, idx) => {
    const glyphName = item.glyph ?? resolveStatGlyph(item.label)
    const iconNode = item.icon ?? (glyphName ? <StatGlyph glyph={glyphName} size={14.5} /> : undefined)
    return (
      <PillBonusLabel
        key={idx}
        icon={iconNode}
        label={item.label}
        tone={item.tone}
        value={item.value}
      />
    )
  })
}

/**
 * 构造装备属性数值加成独立悬浮窗 (Equipment Bonus Aside Card)
 */
export function createEquipmentBonusAsideCard(
  equipment: CombatEquipmentDefinition,
  enhancementLevel = 0,
  title?: string
): FloatingAsideCard | null {
  const clampedLvl = Number.isFinite(enhancementLevel)
    ? Math.min(ENHANCE_MAX_LEVEL, Math.max(0, Math.floor(enhancementLevel)))
    : 0
  const items = extractEquipmentBonusItems(equipment, clampedLvl)
  if (items.length === 0) return null
  const t = getT()
  const formattedTitle = title
    ? `${title}${clampedLvl > 0 ? ` +${clampedLvl}` : ''}`
    : t('market.aside.equipmentStats')
  return createBonusAsideCard({
    id: `aside-eq-bonus-${equipment.slot || 'equip'}`,
    subtitle: equipment.slot !== 'qiwu' ? undefined
      : equipment.flatStats?.consumableCooldownReductionPoints ? t('market.stat.qiwuCooldown')
      : equipment.flatStats?.consumableEffectPoints ? t('market.stat.qiwuEffect')
      : equipment.flatStats?.consumableSavePoints ? t('market.stat.qiwuSave')
      : t('market.stat.qiwuSpeed'),
    mark: t('market.aside.equipmentBonus'),
    title: formattedTitle,
    tone: 'gold',
    items,
  })
}

/**
 * 通用 Buff / Debuff 附属卡片构造工具
 * 将任意实时 Buff 实例转化为统一标准的属性数值加成独立悬浮窗 (createBonusAsideCard)
 */
export function createBuffAsideCard(
  buff: Buff,
  mark?: string
): FloatingAsideCard {
  const t = getT()
  const items = extractBuffBonusItems(buff)

  const isDebuff =
    buff.effects.some(effect => (effect.value < 0 && effect.channel !== 'threatPoints') || isHarmfulBuffEffect(effect)) ||
    Object.values(buff.statRatios ?? {}).some(value => value < 0)

  if (buff.stacks > 1) {
    items.unshift({
      glyph: 'realm',
      label: t('market.aside.badgeStacks'),
      tone: 'gold',
      value: `×${formatNumber(buff.stacks, { showDecimals: false })}`,
    })
  }

  const tone: FloatingTone = isDebuff ? 'danger' : 'gold'
  const resolvedMark = mark ?? (isDebuff ? t('market.aside.debuff') : t('market.aside.buff'))

  return createBonusAsideCard({
    id: `aside-active-buff-${buff.buffId}`,
    mark: resolvedMark,
    title: resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name),
    tone,
    items,
  })
}

/**
 * 物品标准卡片瓦片组件 (ItemTile)
 *
 * 紧凑的修仙网格方块：左上角品类丝带、右上角等阶 Lv、左下角强化 +N（仅强化装备）、中间名称与右下角拥有数量。
 * 强化满级时为整个格子加一层彩色流光，战斗装备与生活工具共用。
 * 若该物品 ID 已配备图标资源，中间的文本名称会被图标整块替换；未配备时保持文本渲染。
 */
export function ItemTile({
  amount,
  bottomRightLabel,
  category,
  className,
  enhancementLevel = 0,
  itemId,
  level,
  name,
  rarity,
}: ItemTileProps): React.JSX.Element {
  const t = useT()
  const categoryLabel = resolveItemCategoryLabel(category, t)
  const displayName = itemId
    ? resolveAssetName(t, itemId, name)
    : (readableEntityName('', name) ?? resolveEntityName(t, 'item', ''))
  const iconUrl = resolveItemIconUrl(itemId)
  const isHdCdn = isCdnAssetUrl(iconUrl)
  const bottomRight =
    bottomRightLabel ??
    (amount === undefined ? null : <UnitNumber disableTooltip prefix="×" value={amount} />)
  const isMaxEnhanced = enhancementLevel >= ENHANCE_MAX_LEVEL
  return (
    <span className={`item-tile ${isMaxEnhanced ? 'is-max-enhanced' : ''} ${className}`.trim()} data-rarity={rarity}>
      {isMaxEnhanced && <span className="item-tile-max-light" aria-hidden="true" />}
      <span className="item-type-ribbon" aria-hidden="true"><span>{categoryLabel}</span></span>
      {level !== undefined && (
        <span className="item-corner item-corner--top-right">
          Lv. <UnitNumber disableTooltip value={level} />
        </span>
      )}
      {iconUrl
        ? (
            <img
              alt={displayName}
              className="item-tile-icon"
              data-hd-cdn={isHdCdn ? 'true' : undefined}
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={isHdCdn ? (e => applyCdnImageFallback(e.currentTarget)) : undefined}
              src={iconUrl}
            />
          )
        : <strong className="item-tile-name">{displayName}</strong>}
      {enhancementLevel > 0 && (
        <span className="item-corner item-corner--bottom-left">+{Math.floor(enhancementLevel)}</span>
      )}
      {bottomRight !== null && <span className="item-corner item-corner--bottom-right">{bottomRight}</span>}
      {/* hover 辉光叠加层：常驻 opacity:0，hover 时只动画 opacity（合成器线程），
          替代原先逐帧重绘瓦片的 box-shadow 过渡（见 selection-grid.css） */}
      <span className="item-tile-glow" aria-hidden="true" />
    </span>
  )
}

/**
 * 背包物品卡片完整组件 (ItemCard)
 *
 * 结合了 ItemTooltipTarget 与 ItemTile，用于背包格子的标准渲染。
 */
export function ItemCard({
  item,
  definition,
  equipmentDefinition,
  located = false,
  locateKey,
}: {
  item: InventoryItem
  definition?: ItemDefinition
  equipmentDefinition?: CombatEquipmentDefinition
  /** 是否处于储物袋精确定位高亮态（展示四角修仙准星定位指示框） */
  located?: boolean
  /** 储物袋滚动定位锚点键（`itemId#enhancementLevel`） */
  locateKey?: string
}): React.JSX.Element {
  // 订阅语言状态：resolveCatalogItemMetadata 返回的文案随语言切换刷新。
  const t = useT()
  const metadata = resolveCatalogItemMetadata(item.itemId, {
    itemDefinition: definition,
    equipmentDefinition,
    tier: item.tier,
    name: item.name,
    category: item.subCategory,
    t,
  })
  // 强化变体行（AssetKey "+N"）：名称附强化等级、悬浮卡片按该等级缩放属性预览。
  const enhancementLevel = parseEnhancementVariant(item.variant)
  const displayName = enhancementLevel > 0 ? `${metadata.label} +${enhancementLevel}` : metadata.label
  return (
    <ItemTooltipTarget
      amount={item.amount}
      className={`inventory-item-anchor${located ? ' is-inventory-located' : ''}`}
      definition={definition}
      disableActionMenu
      enhancementLevel={enhancementLevel}
      equipmentDefinition={equipmentDefinition}
      itemId={item.itemId}
      metadata={metadata}
    >
      {locateKey && <span aria-hidden="true" className="inventory-locate-marker" data-inventory-locate-key={locateKey} />}
      <ItemTile
        amount={item.amount}
        category={metadata.category}
        className="inventory-cell"
        enhancementLevel={enhancementLevel}
        itemId={item.itemId}
        level={metadata.level}
        name={displayName}
        rarity={metadata.rarity}
      />
      {located && (
        <span aria-hidden="true" className="inventory-locate-reticle">
          <span className="inventory-locate-corner inventory-locate-corner--tl" />
          <span className="inventory-locate-corner inventory-locate-corner--tr" />
          <span className="inventory-locate-corner inventory-locate-corner--bl" />
          <span className="inventory-locate-corner inventory-locate-corner--br" />
          <span className="inventory-locate-pointer" />
        </span>
      )}
    </ItemTooltipTarget>
  )
}

/**
 * 怪物掉落条目胶囊 (ItemDropReference)
 *
 * 与暂存区/账本同款的复合物品胶囊：行内小图标 + 名称 + `×数量区间` 下划线值
 * （min=max 显示单值，否则 `min-max`）+ 胶囊尾部括号内掉落概率小字。
 * 对应服务端「先判定后数量」结算语义：先按 dropChance 判定是否掉落，
 * 命中后再在 [minQuantity, maxQuantity] 整数区间内均匀抽取数量。
 */
export function ItemDropReference({
  drop,
  className = '',
}: {
  /** 怪物掉落条目（物品 ID + 掉落概率 + 数量区间） */
  drop: MonsterDropDefinition
  /** 外部样式类名 */
  className?: string
}): React.JSX.Element {
  const quantityText = drop.minQuantity === drop.maxQuantity
    ? formatInteger(drop.minQuantity)
    : `${formatInteger(drop.minQuantity)}-${formatInteger(drop.maxQuantity)}`
  // 概率小数比率转百分数并去尾零：1 -> 100%、0.02 -> 2%、0.001 -> 0.1%、0.0003 -> 0.03%
  const pct = drop.dropChance * 100
  const chanceLabel = `${+(pct >= 0.1 ? pct.toFixed(2) : pct.toFixed(4))}%`
  return (
    <ItemReference
      className={className}
      itemId={drop.itemId}
      valueContent={
        <>
          <span className="underlined-value">× {quantityText}</span>
          <span className="world-monster-drop-chance">{localeParens(chanceLabel)}</span>
        </>
      }
    />
  )
}

/**
 * 物品小图标 (ItemIcon)
 *
 * 文本行内物品引用胶囊组件 (ItemReference)
 *
 * 用于日志、任务描述、制造需求等行内文本中引用特定物品，
 * 点击/悬停弹出完整物品气泡，并显示品质对应的主题色下划线与数量。
 * 物品配有图标时在名称前额外渲染一枚行内小图标。
 */
export function ItemReference({
  itemId,
  amount,
  enhancementLevel,
  label,
  valueContent,
  className = '',
  disableActionMenu = false,
}: {
  /** 物品唯一 ID */
  itemId: string
  /** 涉及数量（提供时显示复合胶囊） */
  amount?: number
  /** 强化等级（提供且 > 0 时追加 +N 并在悬浮卡片中应用数值强化） */
  enhancementLevel?: number
  /** 覆写显示文本（默认取物品名称） */
  label?: string
  /** 覆写胶囊值区内容（默认 `×数量` 下划线值；提供时即便无 amount 也渲染复合胶囊） */
  valueContent?: ReactNode
  /** 额外样式类名 */
  className?: string
  /** 禁用点击弹出上下文交互菜单（用于聊天输入框预览微件等场景） */
  disableActionMenu?: boolean
}): React.JSX.Element {
  const t = useT()
  const definition = useGameStore((state) => findItemInCatalog(state.items, itemId))
  const equipmentDef = useGameStore((state) => findEquipmentInCatalog(state.equipment, itemId))
  const metadata = resolveCatalogItemMetadata(itemId, {
    itemDefinition: definition,
    equipmentDefinition: equipmentDef,
    t,
  })
  const isEquipment = Boolean(equipmentDef || isFabao(itemId) || itemId.startsWith('equipment.'))
  const rawLvl = typeof enhancementLevel === 'number' && Number.isFinite(enhancementLevel)
    ? Math.floor(enhancementLevel)
    : 0
  const lvl = isEquipment ? Math.min(ENHANCE_MAX_LEVEL, Math.max(0, rawLvl)) : 0
  const isMaxEnhanced = isEquipment && lvl >= ENHANCE_MAX_LEVEL
  const displayLabel = resolveEnhancedAssetDisplayLabel(
    t,
    itemId,
    lvl,
    label,
    definition?.name,
    equipmentDef?.name,
  )
  const tone = rarityToTone(metadata.rarity)

  if (amount !== undefined || valueContent !== undefined) {
    return (
      <ItemTooltipTarget
        amount={amount}
        className={`item-reference-compound pill-tone--${tone}${isMaxEnhanced ? ' is-max-enhanced' : ''} ${className}`.trim()}
        definition={definition}
        disableActionMenu={disableActionMenu}
        enhancementLevel={lvl}
        equipmentDefinition={equipmentDef}
        itemId={itemId}
        metadata={metadata}
      >
        {isMaxEnhanced && <span aria-hidden="true" className="item-ref-max-sheen" />}
        <ItemIcon itemId={itemId} />
        <span className="capsule-label">{displayLabel}</span>
        {valueContent ?? (amount !== undefined && (
          <span className="underlined-value">
            × <UnitNumber disableTooltip value={amount} />
          </span>
        ))}
      </ItemTooltipTarget>
    )
  }

  return (
    <ItemTooltipTarget
      amount={amount}
      className={`item-reference pill-tone--${tone}${isMaxEnhanced ? ' is-max-enhanced' : ''} ${className}`.trim()}
      definition={definition}
      disableActionMenu={disableActionMenu}
      enhancementLevel={lvl}
      equipmentDefinition={equipmentDef}
      itemId={itemId}
      metadata={metadata}
    >
      {isMaxEnhanced && <span aria-hidden="true" className="item-ref-max-sheen" />}
      <ItemIcon itemId={itemId} />
      {isMaxEnhanced ? <span className="item-ref-max-label">{displayLabel}</span> : displayLabel}
    </ItemTooltipTarget>
  )
}

/**
 * 消耗/产出条目胶囊组件 (ActionDetailItem)
 *
 * 行动详情与强化预览共用的「物品 ×需求 / 持有·需求」行内条目：
 * current 提供时显示 `持有 / 需求` 并在不足时以 `is-insufficient` 警示色标记，
 * 缺省时仅显示 `×需求`。
 */
export const ActionDetailItem = memo(function ActionDetailItem({
  itemId,
  amount,
  current,
}: {
  /** 物品唯一 ID */
  itemId: string
  /** 需求数量 */
  amount: number
  /** 当前持有数量（提供时显示 持有/需求 并做不足标红） */
  current?: number
}): React.JSX.Element {
  const insufficient = current !== undefined && current < amount
  return (
    <span className="action-detail-item">
      <ItemReference amount={current} itemId={itemId} />
      <strong className={insufficient ? 'is-insufficient' : ''}>
        {current === undefined ? <UnitNumber prefix="×" value={amount} /> : <><UnitNumber value={current} /> / <UnitNumber value={amount} /></>}
      </strong>
    </span>
  )
})
