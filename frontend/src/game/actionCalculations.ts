import { isFabao } from './fabaoAssets'
/**
 * 行动产出、持续消耗品加成与动态加成解算器
 */

import type { ActionDefinition, AutoUseBarType, AutoUseSlot, CombatEquipmentDefinition, InventoryItem, ItemDefinition, NodeBuildingEffectSet, Stats } from './types'
import {
  calculateRealmProgress,
  calculateTechniqueProgress,
  isCraftingInsightSuppressedByTraits,
  isSlowCraftTraitEffective,
  resolveEquippedTraitLevels,
  resolveSlowCraftExtraOutputRatio,
  resolveTechniqueExpBonusRatioByTraits,
  resolveTechniqueTraitSpeedBonuses,
  serverExpToNextCap,
  TECHNIQUE_IDS,
  TECHNIQUE_SPEED_RATIO_PER_LEVEL,
} from './combatConstants'
import { resolveAssetName, resolveLocalizedEntityName } from './entityNames'
import { autoUseBarFor, findEquipmentInCatalog, findItemInCatalog, isGanwuCostAction, resolveWorldLocationName } from './ids'
import { getT } from '../i18n'
import { linggenTechniqueSpeedRatio } from './linggenCalculations'
import { resolveQiwu, sustainedEffectScale } from './qiwu.ts'
import { hasActiveSustainedEffect } from './sustainedConsumables'

/**
 * 解析修炼行动的灵石注灵消耗系数（总纲 §6.4.3）：
 * 与服务端 PlayerAggregate.ResolveCultivationSpiritStoneScale 完全同源，按等阶翻倍 2^(Tier-1)
 * （T1 凡俗 1×、T2 练气 2×、T3 筑基 4×、T4 金丹 8×……）。
 */
export function resolveCultivationSpiritStoneScale(level?: number | null): number {
  const lv = typeof level === 'number' && Number.isFinite(level) ? Math.floor(level) : 1
  if (lv < 18) return 1
  const tier = lv >= 127 ? 12 : Math.min(11, 2 + Math.floor((lv - 18) / 12))
  return 1 << (tier - 1)
}

/** 非物品、非增益的资源类收益类别（修为/灵力/气血） */
export type ResourceYieldKind = 'mana' | 'hitpoints' | 'experience'

/** 生活技艺伴生「感悟」物品标识（与服务端 TechniqueCatalog.GanwuItemId 同源） */
export const GANWU_ITEM_ID = 'item.ganwu'

/** 生活技艺经验伴生底蕴比例（60%） */
export const TECHNIQUE_FOUNDATION_RATIO = 0.6

/** 生活技艺经验伴生感悟物品比例（60%） */
export const TECHNIQUE_GANWU_RATIO = 0.6

/** 由单轮技艺经验计算伴生底蕴量：60% 四舍五入取整，正经验最低保底 1 点 */
export function computeTechniqueFoundationGain(techniqueExperience: number): number {
  return Number.isFinite(techniqueExperience) && techniqueExperience > 0
    ? Math.max(1, Math.round(techniqueExperience * TECHNIQUE_FOUNDATION_RATIO))
    : 0
}

/** 由单轮技艺经验计算伴生感悟物品产出量：60% 四舍五入取整，正经验最低保底 1 点 */
export function computeTechniqueGanwuGain(techniqueExperience: number): number {
  return Number.isFinite(techniqueExperience) && techniqueExperience > 0
    ? Math.max(1, Math.round(techniqueExperience * TECHNIQUE_GANWU_RATIO))
    : 0
}

/**
 * 行动感悟比例成本折算（与服务端 `HeavenGateRules.ResolveFoundationCost` 1:1 对齐）：
 * 按当前境界升级所需修为的比例四舍五入取整（AwayFromZero），至少 1 点；
 * 比例 <= 0 或当前境界已达满级无下一级修为表项（expToNext <= 0）时返回 0。
 */
export function resolveActionFoundationCost(expToNext: number, ratio: number): number {
  if (!Number.isFinite(expToNext) || expToNext <= 0 || !Number.isFinite(ratio) || ratio <= 0) return 0
  return Math.max(1, Math.floor(expToNext * ratio + 0.5))
}

/** 六维归属键 → 展示词条（复用 combat.attr.*，键为服务端 CoreAspectKind 小写名） */
export const ROOT_ASPECT_LABEL_KEYS: Readonly<Record<string, string>> = {
  stamina: 'combat.attr.stamina',
  meridians: 'combat.attr.meridian',
  attack: 'combat.attr.attack',
  bone: 'combat.attr.defense',
  agility: 'combat.attr.movement',
  consciousness: 'combat.attr.divineSense',
}

/** 单条生效加成的展示明细 */
export interface ActiveBonusDetail {
  /** 加成源名称（如 '引气丹' / '青岚山谷' / '吐纳增益'） */
  sourceName: string
  /** 加成标签（如 '+30%' / '+20%' / '3倍加速'） */
  tag: string
  /** 加成类别 */
  type: 'pill' | 'world' | 'building' | 'buff' | 'foundation' | 'speed' | 'spiritStone'
  /** 数值乘率（如 1.3） */
  multiplier?: number
  /** 说明描述 */
  description?: string
}

/** 修炼行动专属详情（境界圆满待突破判定与灵石注灵状态） */
export interface CultivationYieldDetail {
  /** 当前境界是否已圆满待突破（修为转为底蕴） */
  isPendingBreakthrough: boolean
  /** 对齐三档后的单轮灵石注灵消耗（0 表示未开启注灵） */
  spiritStoneInjectCost?: number
  /** 已开启注灵但当前灵石余额不足，已自动降级为 1.0× 标准结算 */
  spiritStoneDegraded?: boolean
}

/** 修炼灵石注灵实时状态（与服务端 ActionExecutionRules.Timed.cs / 总纲 §6.4.3 严格对齐） */
export interface CultivationSpiritStoneState {
  snappedCost: number
  tierMultiplier: number
  currentBalance: number
  isSufficient: boolean
  isDegraded: boolean
  effectiveMultiplier: number
}

const SPIRIT_STONE_ITEM_ID = 'currency.spirit-stone'

/** 计算修炼行动的灵石注灵挡位与余额降级状态：余额不足时不扣灵石、自动回退 1.0× 标准倍率。 */
export function resolveCultivationSpiritStoneState(
  action: Pick<ActionDefinition, 'id' | 'type' | 'level'>,
  parameters: Record<string, number> | null | undefined,
  inventory: readonly InventoryItem[] | InventoryItem[] | Record<string, number>,
): CultivationSpiritStoneState {
  const stoneScale = resolveCultivationSpiritStoneScale(action.level)
  const reqStone = ((action.id === 'cultivation.draw-qi' || action.type === 'cultivation') && parameters?.spiritStone)
    ? parameters.spiritStone
    : 0
  const highTierCost = 100 * stoneScale
  const midTierCost = 10 * stoneScale
  const lowTierCost = 1 * stoneScale
  const snappedCost = reqStone >= highTierCost
    ? highTierCost
    : (reqStone >= midTierCost ? midTierCost : (reqStone >= lowTierCost ? lowTierCost : 0))
  const tierMultiplier = snappedCost === highTierCost
    ? 4.0
    : (snappedCost === midTierCost ? 2.0 : (snappedCost === lowTierCost ? 1.2 : 1.0))
  const currentBalance = getItemAmount(inventory, SPIRIT_STONE_ITEM_ID)
  const isSufficient = snappedCost > 0 && currentBalance >= snappedCost
  const isDegraded = snappedCost > 0 && currentBalance < snappedCost
  return {
    snappedCost,
    tierMultiplier,
    currentBalance,
    isSufficient,
    isDegraded,
    effectiveMultiplier: isSufficient ? tierMultiplier : 1.0,
  }
}

/**
 * 行动收益预览解算结果：资源收益按综合倍率放大、物品收益聚合后向上取整（保底 1）、
 * Buff 收益原样透传；仅用于 UI 预估展示，权威结算仍在服务端。
 */
export interface ActionYieldPreview {
  /** 是否为修炼动作 */
  isCultivation: boolean
  /** 综合加成倍率 */
  totalMultiplier: number
  /** 修炼专属详情 */
  cultivation?: CultivationYieldDetail
  /** 物品产出预览（按 yields 中 kind === 'item' 聚合，包含加成） */
  itemOutputs: Array<{
    itemId: string
    baseAmount: number
    finalAmount: number
    multiplier: number
  }>
  /** 资源类收益预览（修为/灵力/气血）：同类收益按单轮口径合并，包含加成 */
  resourceYields: Array<{
    kind: ResourceYieldKind
    /** 单轮基础产出（按秒速率已按整轮耗时折算并入） */
    baseAmount: number
    finalAmount: number
    multiplier: number
  }>
  /** 增益状态收益预览（透传服务端配置，不参与加成倍率） */
  buffYields: Array<{
    buffId: string
    name: string
    durationSeconds: number
    stacks: number
  }>
  /** 六维经验收益预览（配表定额，不吃产出倍率；按秒速率折算为整轮量） */
  rootExpYields: Array<{
    aspect: string
    amount: number
  }>
  /** 生效加成明细列表 */
  bonuses: ActiveBonusDetail[]
  /** 基础耗时（秒） */
  baseDurationSeconds: number
  /** 实际耗时（秒，计入建筑、技艺、工具、灵根、消耗品与特质加速/慢工倍率） */
  actualDurationSeconds: number
  /** 是否触发流水线制造整栏感悟归零 */
  suppressInsights?: boolean
  /** 慢工出细活期望额外产出比率（未生效或底蕴配方为 0） */
  slowCraftExtraOutputRatio?: number
  /** 温故知新技艺经验与伴生底蕴加成比率（流水线归零时为 0） */
  techniqueExpBonusRatio?: number
}

/** calculateActionYieldPreview 的入参集合：行动定义 + 评估现场（背包/世界节点/玩家属性/装配快照） */
interface CalculateActionParams {
  action: ActionDefinition
  inventory: readonly InventoryItem[] | InventoryItem[] | Record<string, number>
  items: readonly ItemDefinition[] | ItemDefinition[]
  autoUseSlots?: Partial<Record<AutoUseBarType, AutoUseSlot[]>>
  world?: {
    nodeId?: string | null
    locationName?: string
    cultivationMultiplier?: number
    buildingEffects?: NodeBuildingEffectSet
  }
  stats?: Partial<Stats>
  /** 动态行动参数（如灵石注灵档位 spiritStone: 1/10/100 等） */
  parameters?: Record<string, number> | null
  /** 装配快照：技艺经验表与已装备列表（技艺等级/技艺工具耗时加成来源） */
  combat?: {
    equipment?: readonly { itemId: string; enhancementLevel?: number }[]
    techniqueExperiences?: Record<string, number>
  } | null
  /** 装备目录（techniqueBonus 加成块的查询来源；缺省按无工具加成计） */
  equipmentCatalog?: readonly {
    equipmentId: string
    flatStats?: Record<string, number>
    level?: number
    name?: string
    slot?: string
    techniqueBonus?: { technique: string; speedRatio: number; enhancementSuccessBonus?: number } | null
  }[]
}

/** 全局共享的空背包数量表（冻结对象） */
const EMPTY_WATCHED_INVENTORY_MAP: Readonly<Record<string, number>> = Object.freeze({})

/**
 * 为行动弹窗按需提取关注物品（配方输入、灵石注灵、感悟成本、当前生效持续消耗品）的基础变体持有量签名，
 * 使无关背包物品增减或高频状态刷新不会触发 ActionModal 重渲染。
 */
export function buildActionModalInventorySignature(
  inventory: readonly InventoryItem[],
  watchedItemIds: readonly string[],
): string {
  if (watchedItemIds.length === 0) return ''
  const amounts = new Map<string, number>()
  for (const id of watchedItemIds) {
    amounts.set(id, 0)
  }
  const matched = new Set<string>()
  for (const item of inventory) {
    if (!item.variant && amounts.has(item.itemId) && !matched.has(item.itemId)) {
      amounts.set(item.itemId, item.amount)
      matched.add(item.itemId)
      if (matched.size === amounts.size) break
    }
  }
  let sig = ''
  for (let i = 0; i < watchedItemIds.length; i++) {
    const id = watchedItemIds[i]
    if (i > 0) sig += '|'
    sig += `${id}:${amounts.get(id) ?? 0}`
  }
  return sig
}

/** 将 buildActionModalInventorySignature 产出的标量签名还原为 {itemId: amount} 只读映射 */
export function parseActionModalInventorySignature(signature: string): Readonly<Record<string, number>> {
  if (!signature) return EMPTY_WATCHED_INVENTORY_MAP
  const map: Record<string, number> = {}
  for (const part of signature.split('|')) {
    const sep = part.lastIndexOf(':')
    if (sep <= 0) continue
    const itemId = part.slice(0, sep)
    const amount = Number(part.slice(sep + 1))
    map[itemId] = Number.isFinite(amount) ? amount : 0
  }
  return map
}

/** 兼容背包数组与 {itemId: amount} 映射两种入参形态的持有量查询；数组形态只计基础变体行 */
export function getItemAmount(inventory: readonly InventoryItem[] | InventoryItem[] | Record<string, number>, itemId: string): number {
  if (Array.isArray(inventory)) {
    return inventory.find(i => i.itemId === itemId && !i.variant)?.amount ?? 0
  }
  return (inventory as Record<string, number>)[itemId] ?? 0
}

/**
 * 行动在当前地点的可执行性（与服务端开轮门禁同口径）：
 * 白名单 availableNodeIds 非空 → 须在列；黑名单 excludedNodeIds → 驻足该节点时禁用
 * （移动途中 nodeId 为空不算驻足，不触发排除）。
 */
export function isActionAvailableAtNode(
  action: { availableNodeIds?: string[]; excludedNodeIds?: string[] },
  nodeId: string | null,
): boolean {
  if (action.availableNodeIds?.length)
    return nodeId !== null && action.availableNodeIds.includes(nodeId)
  return !(nodeId !== null && (action.excludedNodeIds?.includes(nodeId) ?? false))
}

/**
 * 按行动类别与技艺获取对应建筑加速比率（与服务端 NodeBuildings.SpeedRatioFor 同口径）
 */
export function resolveBuildingSpeedRatio(
  effects: NodeBuildingEffectSet | undefined | null,
  actionType: string,
  technique?: string | null,
): number {
  if (!effects) return 0
  if (technique) {
    // 明确指定技艺时按专项速度直出，防止专项为 0 穿透回退到异种技艺（如 mining 回退 exploration）
    switch (technique) {
      case 'gathering':
        return (effects.gatheringSpeedRatio ?? 0) > 0
          ? (effects.gatheringSpeedRatio ?? 0)
          : (effects.explorationSpeedRatio ?? 0)
      case 'mining':
        return effects.miningSpeedRatio ?? 0
      case 'alchemy':
        return effects.alchemySpeedRatio ?? 0
      case 'forging':
        return effects.forgingSpeedRatio ?? 0
      case 'talisman':
        return effects.talismanSpeedRatio ?? 0
      case 'formation':
        return effects.formationSpeedRatio ?? 0
      case 'enhancement':
        return effects.enhancementSpeedRatio ?? 0
      default:
        break
    }
  }
  switch (actionType) {
    case 'exploration':
      return (effects.gatheringSpeedRatio ?? 0) > 0 ? (effects.gatheringSpeedRatio ?? 0) : (effects.explorationSpeedRatio ?? 0)
    case 'alchemy':
      return effects.alchemySpeedRatio ?? 0
    case 'enhancement':
      return effects.enhancementSpeedRatio ?? 0
    default:
      return 0
  }
}

/**
 * 实时解算指定行动在当前状态下的实际产出与全部生效加成
 */
export function calculateActionYieldPreview({
  action,
  inventory,
  items,
  autoUseSlots,
  world,
  stats,
  parameters,
  combat,
  equipmentCatalog,
}: CalculateActionParams): ActionYieldPreview {
  const t = getT()
  const isCultivation = action.type === 'cultivation'
  const actionType = action.type
  const baseDurationSeconds = action.durationSeconds || 10

  const bonuses: ActiveBonusDetail[] = []

  // 1. 持续消耗品 / 丹药加成（与服务端 TryGetSustainedConsumable 同口径：
  //    槽位启用、物品存在、持续型且时长为正、行动归属栏域匹配且物品声明该栏域；
  //    对空余时长槽按 itemId 统一预约扣减库存，防止背包仅 1 份消耗品被多槽重复计入）
  let autoUseMultiplier = 1.0
  const actionBar = autoUseBarFor(action)
  const slotsForType = actionBar ? (autoUseSlots?.[actionBar] ?? []) : []
  const reservedStock = new Map<string, number>()
  const { consumableEffectPoints } = resolveQiwu(combat?.equipment, equipmentCatalog, stats?.realmLevel ?? 1)
  const activeSustainedSlots: Array<{ slot: AutoUseSlot; itemDef: ItemDefinition }> = []
  for (const slot of slotsForType) {
    if (!slot || !slot.enabled || !slot.itemId) continue
    const itemDef = items.find(item => item.itemId === slot.itemId)
    if (!itemDef) continue
    const isApplicable = actionBar !== null && hasActiveSustainedEffect(itemDef, action, actionBar)
    if (!isApplicable) continue

    // 检查是否有持续时间或背包有货可自动补充
    const hasRemaining = (slot.remainingDurationSeconds ?? 0) > 0
    if (!hasRemaining) {
      const used = reservedStock.get(slot.itemId) ?? 0
      if (getItemAmount(inventory, slot.itemId) - used + 1e-12 < 1) continue
      reservedStock.set(slot.itemId, used + 1)
    }
    activeSustainedSlots.push({ slot, itemDef })
  }

  for (const { slot, itemDef } of activeSustainedSlots) {
    let itemMult = 1.0
    if (actionType === 'cultivation' && itemDef.cultivationMultiplier && itemDef.cultivationMultiplier > 0) {
      itemMult = itemDef.cultivationMultiplier
    } else if (actionType === 'exploration' && itemDef.gatheringMultiplier && itemDef.gatheringMultiplier > 0) {
      itemMult = itemDef.gatheringMultiplier
    } else if (actionType === 'alchemy' && itemDef.alchemyMultiplier && itemDef.alchemyMultiplier > 0) {
      itemMult = itemDef.alchemyMultiplier
    }
    if (itemMult !== 1.0) {
      if (itemMult > 1) itemMult = 1 + (itemMult - 1) * sustainedEffectScale(slot, consumableEffectPoints)
      autoUseMultiplier *= itemMult
      const percent = +((itemMult - 1) * 100).toFixed(2)
      const localizedItemName = resolveAssetName(t, itemDef.itemId, itemDef.name)
      bonuses.push({
        sourceName: localizedItemName,
        tag: `${percent >= 0 ? '+' : ''}${percent}%`,
        type: 'pill',
        multiplier: itemMult,
        description: t('app.action.bonusPillDesc', {
          name: localizedItemName,
          percent: `${percent >= 0 ? '+' : ''}${percent}`,
        }),
      })
    }
  }

  // 2. 世界/地图灵脉倍率（修炼专属）
  let worldMultiplier = 1.0
  if (isCultivation && world && typeof world.cultivationMultiplier === 'number') {
    worldMultiplier = world.cultivationMultiplier
    if (Math.abs(worldMultiplier - 1.0) > 0.001) {
      const diffPercent = Math.round((worldMultiplier - 1.0) * 100)
      const sign = diffPercent > 0 ? '+' : ''
      bonuses.push({
        sourceName: (world.nodeId
          ? resolveWorldLocationName({ nodeId: world.nodeId, locationName: world.locationName ?? '' })
          : world.locationName) || t('app.action.bonusWorldSourceFallback'),
        tag: `${sign}${diffPercent}%`,
        type: 'world',
        multiplier: worldMultiplier,
        description: t('app.action.bonusWorldDesc', { percent: `${sign}${diffPercent}%` }),
      })
    }
  }

  // 3. 当前节点公共建筑加成（与服务端 OutputRatioFor/SpeedRatioFor 同口径）：
  //    产出类乘进总倍率；耗时加速只缩短每轮时长、不乘产出，且按轮扣除持续用品时长。
  const effects = world?.buildingEffects
  const buildingOutputRatio =
    actionType === 'cultivation' ? (effects?.cultivationOutputRatio ?? 0)
    : actionType === 'exploration' ? (effects?.explorationOutputRatio ?? 0)
    : actionType === 'alchemy' ? (effects?.alchemyOutputRatio ?? 0)
    : 0
  const buildingSpeedRatio = resolveBuildingSpeedRatio(effects, actionType, typeof action.technique === 'string' ? action.technique : null)

  // 技艺耗时加成（与服务端 TimedActionDuration / TechniqueCatalog 同口径）：
  // 行动 technique 命中七种已知技艺时，技艺等级加成（每级 +5%）、已装备工具、灵根、持续消耗品与技艺特质速度并入同一除数；
  // 建筑速度乘区保持独立除法；慢工出细活在常规速度结算后独立 ×3 耗时（底蕴配方整体不生效）。
  let techniqueSpeedRatio = 0
  const techniqueId = typeof action.technique === 'string' ? action.technique : null
  const foundationCostRatio = typeof action.foundationCostRatio === 'number' && Number.isFinite(action.foundationCostRatio)
    ? action.foundationCostRatio
    : 0
  const isGanwuCost = isGanwuCostAction(action)
  const equippedTraitLevels = resolveEquippedTraitLevels(stats?.traitIds, stats?.unlockedTraits)
  const suppressInsights = isCraftingInsightSuppressedByTraits(equippedTraitLevels, techniqueId)
  const slowCraftActive = isSlowCraftTraitEffective(equippedTraitLevels, techniqueId, foundationCostRatio, isGanwuCost)
  const slowCraftExtraOutputRatio = resolveSlowCraftExtraOutputRatio(equippedTraitLevels, techniqueId, foundationCostRatio, isGanwuCost)
  const techniqueExpBonusRatio = suppressInsights ? 0 : resolveTechniqueExpBonusRatioByTraits(equippedTraitLevels, techniqueId)
  if (techniqueId && (TECHNIQUE_IDS as readonly string[]).includes(techniqueId)) {
    const techniqueLevel = calculateTechniqueProgress(combat?.techniqueExperiences?.[techniqueId] ?? 0).level
    const levelRatio = TECHNIQUE_SPEED_RATIO_PER_LEVEL * techniqueLevel
    techniqueSpeedRatio += levelRatio
    if (techniqueLevel > 0) {
      // 行动速度提升比率
      const speedPercent = Math.round(levelRatio * 100)
      const techniqueName = t(`insight.technique.${techniqueId}`)
      bonuses.push({
        sourceName: techniqueName,
        tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
        type: 'speed',
        description: t('app.action.bonusTechniqueSpeedDesc', {
          name: techniqueName,
          level: techniqueLevel,
          percent: speedPercent,
        }),
      })
    }
    // 已装备技艺工具：techniqueBonus.technique 命中本行动技艺时累加 speedRatio（含强化缩放）
    for (const equipped of combat?.equipment ?? []) {
      const eqDef = findEquipmentInCatalog(equipmentCatalog ?? [], equipped.itemId)
      const bonus = eqDef?.techniqueBonus
      if (!bonus || bonus.technique !== techniqueId) continue
      if (!Number.isFinite(bonus.speedRatio) || bonus.speedRatio <= 0) continue
      const enhanceLevel = equipped.enhancementLevel ?? 0
      const scale = Math.pow(1.05, enhanceLevel)
      const effectiveRatio = bonus.speedRatio * scale
      techniqueSpeedRatio += effectiveRatio
      const baseName = resolveAssetName(t, equipped.itemId, eqDef.name)
      const toolName = enhanceLevel > 0 ? `${baseName} +${enhanceLevel}` : baseName
      const speedPercent = +(effectiveRatio * 100).toFixed(1)
      bonuses.push({
        sourceName: toolName,
        tag: t('app.action.bonusBuildingSpeedTag', { percent: Math.round(speedPercent) }),
        type: 'speed',
        description: t('app.action.bonusToolSpeedDesc', {
          name: toolName,
          percent: speedPercent,
        }),
      })
    }
    // 灵根百艺速度加成：入天门后生效，100 点对应 25% 技艺速度加成
    if (stats?.heavenGateEntered && stats.heavenGateConfirmed) {
      const linggenRatio = linggenTechniqueSpeedRatio(stats.heavenGateConfirmed, techniqueId)
      if (linggenRatio > 0) {
        techniqueSpeedRatio += linggenRatio
        const speedPercent = Math.round(linggenRatio * 100)
        bonuses.push({
          sourceName: t('insight.subTab.linggen'),
          tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
          type: 'speed',
          description: t('app.action.bonusLinggenSpeedDesc', {
            percent: speedPercent,
          }),
        })
      }
    }
    // 持续消耗品通用百艺速度加成（与服务端 TimedActionDurationRules.EffectiveConsumableSpeedRatio 同口径）
    for (const { slot, itemDef } of activeSustainedSlots) {
      if (itemDef.techniqueSpeedRatio && itemDef.techniqueSpeedRatio > 0) {
        const speed = itemDef.techniqueSpeedRatio * sustainedEffectScale(slot, consumableEffectPoints)
        techniqueSpeedRatio += speed
        const speedPercent = +(speed * 100).toFixed(2)
        const localizedItemName = resolveAssetName(t, itemDef.itemId, itemDef.name)
        bonuses.push({
          sourceName: localizedItemName,
          tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
          type: 'speed',
          description: t('app.action.bonusToolSpeedDesc', {
            name: localizedItemName,
            percent: speedPercent,
          }),
        })
      }
    }
    // 技艺速度特质（纯数值 + 流水线）：并入同一技艺速度除数加算
    const traitSpeed = resolveTechniqueTraitSpeedBonuses(equippedTraitLevels, techniqueId)
    if (traitSpeed.totalRatio > 0) {
      techniqueSpeedRatio += traitSpeed.totalRatio
      for (const entry of traitSpeed.entries) {
        const speedPercent = +(entry.ratio * 100).toFixed(1)
        const localizedTraitName = resolveLocalizedEntityName(t, 'trait', entry.traitId, entry.name)
        bonuses.push({
          sourceName: localizedTraitName,
          tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
          type: 'speed',
          description: t('app.action.bonusTraitSpeedDesc', {
            name: localizedTraitName,
            percent: speedPercent,
          }),
        })
      }
    }
    if (slowCraftActive) {
      bonuses.push({
        sourceName: t('app.action.bonusSlowCraftSource'),
        tag: t('app.action.bonusSlowCraftDurationTag'),
        type: 'speed',
        description: t('app.action.bonusSlowCraftDurationDesc'),
      })
    }
  }

  const actualDurationSeconds = ((buildingSpeedRatio > 0
    ? baseDurationSeconds / (1 + buildingSpeedRatio)
    : baseDurationSeconds) / (1 + techniqueSpeedRatio)) * (slowCraftActive ? 3 : 1)

  if (buildingOutputRatio !== 0) {
    const percent = Math.round(buildingOutputRatio * 100)
    bonuses.push({
      sourceName: t('app.action.bonusBuildingSource'),
      tag: `${percent >= 0 ? '+' : ''}${percent}%`,
      type: 'building',
      multiplier: 1 + buildingOutputRatio,
      description: t('app.action.bonusBuildingDesc', { percent: `${percent >= 0 ? '+' : ''}${percent}%` }),
    })
  }
  if (buildingSpeedRatio > 0) {
    const speedPercent = Math.round(buildingSpeedRatio * 100)
    bonuses.push({
      sourceName: t('app.action.bonusBuildingSource'),
      tag: t('app.action.bonusBuildingSpeedTag', { percent: speedPercent }),
      type: 'speed',
      description: t('app.action.bonusBuildingSpeedDesc', { percent: speedPercent }),
    })
  }

  // 活跃 Buff 只携带战斗属性修饰器（hpRegen/mpRegen/attackSpeedPoints/damageAbsorptionPoints/statRatios），
  // 不再承载行动收益倍率——收益加成唯一通道为持续消耗品（autoUseSlots）与灵脉/建筑倍率。
  const totalMultiplier = autoUseMultiplier * worldMultiplier * (1 + buildingOutputRatio)

  // 4. 修炼专属境界判定（产出数值统一由 yields 驱动）
  let cultivationDetail: CultivationYieldDetail | undefined
  if (isCultivation) {
    const experience = stats?.experience ?? 0
    // 圆满判定必须用服务端权威瓶颈（含灵根乘区），否则入天门玩家在裸瓶颈处就被告知「修为圆满待突破」。
    const realmProgress = calculateRealmProgress(experience, stats?.realmLevel,
      serverExpToNextCap(stats?.expToNextLinggen, stats?.realmLevel))
    const expToCap = realmProgress.expToNext - realmProgress.currentLayerExp
    const isPendingBreakthrough = realmProgress.expToNext > 0 && expToCap <= 0.0001 && experience > 0

    if (isPendingBreakthrough) {
      // 境界圆满待突破
      bonuses.push({
        sourceName: t('app.action.bonusFoundationSource'),
        tag: t('app.action.bonusFoundationTag'),
        type: 'foundation',
        description: t('app.action.bonusFoundationDesc'),
      })
    }

    cultivationDetail = { isPendingBreakthrough }
  }
  // 修炼灵石注灵加速（总纲 §6.4.3）：仅放大修为与灵力基础值，重算后续乘区；六维经验定额不受影响
  // 余额充足享受注灵倍率，余额不足自动降级为 1.0× 标准结算且不中断队列。
  const spiritStoneState = resolveCultivationSpiritStoneState(action, parameters, inventory)
  const spiritStoneMultiplier = spiritStoneState.effectiveMultiplier
  if (spiritStoneState.snappedCost > 0) {
    cultivationDetail = {
      isPendingBreakthrough: cultivationDetail?.isPendingBreakthrough ?? false,
      spiritStoneInjectCost: spiritStoneState.snappedCost,
      spiritStoneDegraded: spiritStoneState.isDegraded,
    }
    if (spiritStoneState.isSufficient && spiritStoneMultiplier > 1.0) {
      const stonePercent = Math.round((spiritStoneMultiplier - 1.0) * 100)
      bonuses.push({
        sourceName: t('app.action.bonusSpiritStoneSource'),
        tag: `+${stonePercent}%`,
        type: 'spiritStone',
        multiplier: spiritStoneMultiplier,
        description: t('app.action.bonusSpiritStoneDesc', { cost: spiritStoneState.snappedCost, percent: `+${stonePercent}%` }),
      })
    } else if (spiritStoneState.isDegraded) {
      bonuses.push({
        sourceName: t('app.action.bonusSpiritStoneSource'),
        tag: t('app.action.bonusSpiritStoneInsufficientTag'),
        type: 'spiritStone',
        multiplier: 1.0,
        description: t('app.action.bonusSpiritStoneInsufficientDesc', { cost: spiritStoneState.snappedCost }),
      })
    }
  }


  // 5. 收益解算：物品按 id 聚合，资源类收益按 kind 折算合并为单轮总量（产出只展示每轮口径），增益收益原样透传。
  //    按秒收益整轮总量 = 速率 × 实际耗时整秒数（服务端进度按整秒量化推进，时长浮点贴整取上界）。
  const effectiveRoundSeconds = Math.max(0, Math.ceil(actualDurationSeconds - 1e-9))
  const itemAmountMap = new Map<string, number>()
  const resourceBaseMap = new Map<ResourceYieldKind, number>()
  const rootExpMap = new Map<string, number>()
  const buffYields: ActionYieldPreview['buffYields'] = []
  for (const yieldEntry of action.yields ?? []) {
    switch (yieldEntry.kind) {
      case 'item': {
        if (!yieldEntry.id) break
        itemAmountMap.set(yieldEntry.id, (itemAmountMap.get(yieldEntry.id) ?? 0) + yieldEntry.amount)
        break
      }
      case 'mana':
      case 'experience': {
        const rawPerRound = yieldEntry.per === 'second' ? yieldEntry.amount * effectiveRoundSeconds : yieldEntry.amount
        const basePerRound = rawPerRound * spiritStoneMultiplier
        resourceBaseMap.set(yieldEntry.kind, (resourceBaseMap.get(yieldEntry.kind) ?? 0) + basePerRound)
        break
      }
      case 'hitpoints': {
        const perRound = yieldEntry.per === 'second' ? yieldEntry.amount * effectiveRoundSeconds : yieldEntry.amount
        resourceBaseMap.set(yieldEntry.kind, (resourceBaseMap.get(yieldEntry.kind) ?? 0) + perRound)
        break
      }
      case 'buff': {
        if (!yieldEntry.id) break
        buffYields.push({
          buffId: yieldEntry.id,
          name: yieldEntry.name ?? yieldEntry.id,
          durationSeconds: yieldEntry.durationSeconds ?? 0,
          stacks: yieldEntry.amount,
        })
        break
      }
      case 'rootexp': {
        // 六维经验定额展示：不吃 totalMultiplier（总纲 §20.1.4），按秒速率按整轮耗时折算并入。
        if (!yieldEntry.aspect) break
        const perRound = yieldEntry.per === 'second' ? yieldEntry.amount * effectiveRoundSeconds : yieldEntry.amount
        rootExpMap.set(yieldEntry.aspect, (rootExpMap.get(yieldEntry.aspect) ?? 0) + perRound)
        break
      }
    }
  }

  const resourceYields: ActionYieldPreview['resourceYields'] = Array.from(resourceBaseMap.entries())
    .filter(([kind]) => !(suppressInsights && kind === 'experience'))
    .map(([kind, baseAmount]) => ({
      kind,
      baseAmount,
      finalAmount: baseAmount * totalMultiplier,
      multiplier: totalMultiplier,
    }))

  const itemOutputs = Array.from(itemAmountMap.entries()).map(([itemId, baseAmount]) => {
    const multiplier = totalMultiplier
    // 物品件数必须向上取整且保底 1：收益展示不允许出现 0.x 件或被倍率抹零。
    const finalAmount = multiplier === 1.0
      ? baseAmount
      : Math.max(1, Math.ceil(baseAmount * multiplier))
    return {
      itemId,
      baseAmount,
      finalAmount,
      multiplier,
    }
  })

  return {
    isCultivation,
    totalMultiplier,
    cultivation: cultivationDetail,
    itemOutputs,
    resourceYields,
    buffYields,
    rootExpYields: suppressInsights
      ? []
      : Array.from(rootExpMap.entries()).map(([aspect, amount]) => ({ aspect, amount })),
    bonuses,
    baseDurationSeconds,
    actualDurationSeconds,
    suppressInsights,
    slowCraftExtraOutputRatio,
    techniqueExpBonusRatio,
  }
}

/**
 * 计算目标装备或可分解材料的单次分解产出（同构于服务端 SecretArtRules.ComputeDisassemblyReturns）：
 * 1) 存在锻造配方的装备：递归展开为基础原材料后按每种 70% 向下取整；
 * 2) 声明 disassembleOutputs 的材料：按配表声明直接返回对应产物数量。
 */
export function computeDisassemblyReturns(
  targetItemId: string,
  actions: readonly ActionDefinition[],
  items?: readonly ItemDefinition[],
  equipment?: readonly CombatEquipmentDefinition[],
): Array<{ itemId: string; amount: number }> {
  const maxDepth = 4
  const knownItemIds = items && items.length > 0 ? new Set(items.map(it => it.itemId)) : null
  function collect(id: string, depth: number): Map<string, number> | null {
    if (depth > maxDepth) return null
    const recipe = actions.find(a =>
      a.technique === 'forging' &&
      a.yields?.some(y => y.kind === 'item' && y.id === id)
    )
    if (!recipe || !recipe.inputs) return null
    let outputAmount = 0
    for (const y of recipe.yields ?? []) {
      if (y.kind === 'item' && y.id === id) {
        outputAmount += y.amount ?? 1
      }
    }
    if (outputAmount <= 0) return null

    const map = new Map<string, number>()
    for (const [inputId, inputAmount] of Object.entries(recipe.inputs)) {
      const perOutput = inputAmount / outputAmount
      if (inputId.startsWith('equipment.')) {
        const nested = collect(inputId, depth + 1)
        if (!nested) return null
        for (const [matId, matAmt] of nested) {
          map.set(matId, (map.get(matId) ?? 0) + matAmt * perOutput)
        }
      } else {
        if (knownItemIds && !knownItemIds.has(inputId)) return null
        map.set(inputId, (map.get(inputId) ?? 0) + perOutput)
      }
    }
    return map
  }

  const isEquipmentTarget =
    (isFabao(targetItemId) || targetItemId.startsWith('equipment.')) ||
    (equipment ? Boolean(findEquipmentInCatalog(equipment, targetItemId)) : false)
  const baseMats = collect(targetItemId, 0)
  if (isEquipmentTarget) {
    if (!baseMats) return []
    const result: Array<{ itemId: string; amount: number }> = []
    for (const [matId, amt] of baseMats) {
      const floored = Math.floor(amt * 0.70)
      if (floored > 0) {
        result.push({ itemId: matId, amount: floored })
      }
    }
    return result
  }
  if (baseMats) {
    const result: Array<{ itemId: string; amount: number }> = []
    for (const [matId, amt] of baseMats) {
      const floored = Math.floor(amt * 0.70)
      if (floored > 0) {
        result.push({ itemId: matId, amount: floored })
      }
    }
    return result
  }

  const itemDef = items ? findItemInCatalog(items, targetItemId) : undefined
  if (itemDef?.disassembleOutputs) {
    const result: Array<{ itemId: string; amount: number }> = []
    for (const [outId, amt] of Object.entries(itemDef.disassembleOutputs)) {
      if (knownItemIds && !knownItemIds.has(outId)) continue
      if (typeof amt === 'number' && Number.isFinite(amt) && amt > 0) {
        result.push({ itemId: outId, amount: amt })
      }
    }
    return result
  }

  return []
}
