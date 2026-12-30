import { getT, type TFunction } from '../i18n'
import { computeDisassemblyReturns, GANWU_ITEM_ID } from './actionCalculations'
import { resolveAssetName, resolveLocalizedEntityName } from './entityNames'
import { useGameStore } from './gameStore'
import { findEquipmentInCatalog, findItemInCatalog, resolveActionLevel, UNIVERSAL_FRAGMENT_ID } from './ids'
import type {
  ActionDefinition,
  BuildingDefinition,
  CombatEncounterDefinition,
  CombatEquipmentDefinition,
  ItemDefinition,
} from './types'

/**
 * 技艺制造配方用途条目（某物品被作为 inputs 原料消耗的配方）
 */
export interface ItemCraftingUsage {
  /** 行动/配方 ID */
  actionId: string
  /** 本地化配方名称 */
  actionName: string
  /** 归一化后的技艺门类键（alchemy / forging / talisman / formation / other） */
  techniqueKey: 'alchemy' | 'forging' | 'talisman' | 'formation' | 'other'
  /** 原始技艺标识 */
  technique?: string | null
  /** 配方需求等级 */
  requiredLevel: number
  /** 单次制造消耗该材料的数量 */
  inputAmount: number
  /** 按当前升级所需修为比例折算的感悟消耗比例（>0 时为动态感悟配方） */
  foundationCostRatio?: number
  /** 配方主要产出物品 ID（无产出物品时回落 null） */
  outputItemId: string | null
  /** 配方主要产出物品名称 */
  outputItemName: string
  /** 单次制造产出数量 */
  outputAmount: number
  /** 单次基础耗时（秒） */
  durationSeconds: number
}

/**
 * 建筑建造/升级材料用途条目
 */
export interface ItemBuildingUsage {
  buildingId: string
  buildingName: string
  /** 建筑分组（production / combat / other） */
  group: string
  /** 解锁所需境界等级 */
  requiredRealmLevel: number
  /** 建筑效果简述 */
  effect: string
  /** 一级基准材料消耗 */
  quantity: number
}

/**
 * 装备强化保护用途条目（该材料位于目标装备 enhanceProtectionItems 白名单中）
 */
export interface ItemEnhanceProtectionUsage {
  equipmentId: string
  equipmentName: string
  slot: string
  tier: number
  level: number
}

/**
 * 装备分解返材条目（当查看的标的是装备时，由其锻造配方 inputs 反推）
 */
export interface ItemDisassembleMaterial {
  itemId: string
  itemName: string
  /** 原锻造配方单次用量（分解按对应配方返还原生材料） */
  recipeAmount: number
}

/**
 * 特殊/通用用途概括条目（货币、觉醒石、储物袋、月令、功法秘籍/残卷等）
 */
export interface ItemGeneralUsage {
  tag: string
  title: string
  desc: string
}

/**
 * 物品用途动态反推聚合结果
 */
export interface ItemUsagesResult {
  itemId: string
  /** 技艺配方消耗用途列表 */
  crafting: ItemCraftingUsage[]
  /** 建筑建造/升级消耗用途列表 */
  buildings: ItemBuildingUsage[]
  /** 装备强化保护用途列表 */
  enhanceProtection: ItemEnhanceProtectionUsage[]
  /** 装备分解可返还材料列表（仅装备且存在锻造配方时非空） */
  disassembleMaterials: ItemDisassembleMaterial[]
  /** 通用/特殊机制用途概括 */
  generals: ItemGeneralUsage[]
  /** 合计有效用途条目总数（用于角标统计） */
  totalCount: number
}

const TECHNIQUE_GROUP_ORDER: Record<ItemCraftingUsage['techniqueKey'], number> = {
  alchemy: 0,
  forging: 1,
  talisman: 2,
  formation: 3,
  other: 4,
}

/**
 * 将行动定义归一化为四大制造技艺门类键
 */
function normalizeCraftingTechniqueKey(action: ActionDefinition): ItemCraftingUsage['techniqueKey'] {
  const tech = action.technique
  if (tech === 'alchemy' || action.id.startsWith('alchemy.')) return 'alchemy'
  if (tech === 'forging' || tech === 'crafting' || action.id.startsWith('forge.') || action.id.startsWith('craft.')) return 'forging'
  if (tech === 'talisman' || tech === 'talismans' || action.id.startsWith('talisman.')) return 'talisman'
  if (tech === 'formation' || tech === 'formations' || action.id.startsWith('formation.')) return 'formation'
  return 'other'
}

/** 缓存的倒排索引（当目录数组引用或语言变更时惰性重建，查询 O(1)） */
let cachedActionsRef: readonly ActionDefinition[] | null = null
let cachedBuildingsRef: readonly BuildingDefinition[] | null = null
let cachedEquipmentRef: readonly CombatEquipmentDefinition[] | null = null
let cachedItemsRef: readonly ItemDefinition[] | null = null
let cachedEncountersRef: readonly CombatEncounterDefinition[] | null = null
let cachedT: TFunction | null = null

let craftingUsageIndex: Map<string, ItemCraftingUsage[]> = new Map()
let buildingUsageIndex: Map<string, ItemBuildingUsage[]> = new Map()
let enhanceProtectionIndex: Map<string, ItemEnhanceProtectionUsage[]> = new Map()
let equipmentRecipeInputsIndex: Map<string, ItemDisassembleMaterial[]> = new Map()

/**
 * 重建物品用途倒排索引
 */
function rebuildUsageIndexIfNeeded(
  actions: readonly ActionDefinition[],
  buildings: readonly BuildingDefinition[],
  equipment: readonly CombatEquipmentDefinition[],
  items: readonly ItemDefinition[],
  encounters: readonly CombatEncounterDefinition[]
): void {
  const safeActions: readonly ActionDefinition[] = Array.isArray(actions) ? actions : []
  const safeBuildings: readonly BuildingDefinition[] = Array.isArray(buildings) ? buildings : []
  const safeEquipment: readonly CombatEquipmentDefinition[] = Array.isArray(equipment) ? equipment : []
  const safeItems: readonly ItemDefinition[] = Array.isArray(items) ? items : []
  const safeEncounters: readonly CombatEncounterDefinition[] = Array.isArray(encounters) ? encounters : []
  const currentT = getT()

  if (
    safeActions === cachedActionsRef
    && safeBuildings === cachedBuildingsRef
    && safeEquipment === cachedEquipmentRef
    && safeItems === cachedItemsRef
    && safeEncounters === cachedEncountersRef
    && currentT === cachedT
  ) {
    return
  }

  const nextCraftingMap = new Map<string, ItemCraftingUsage[]>()
  const nextBuildingMap = new Map<string, ItemBuildingUsage[]>()
  const nextEnhanceMap = new Map<string, ItemEnhanceProtectionUsage[]>()
  const nextDisassembleMap = new Map<string, ItemDisassembleMaterial[]>()

  // 1. 扫描所有非隐藏行动的 inputs（反推材料可用于哪些技艺制造配方）
  for (const action of safeActions) {
    if (action.hiddenFromCatalog) continue
    const inputs = action.inputs
    const entries = inputs
      ? Object.entries(inputs).filter(
          (entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0
        )
      : []
    const foundationCostRatio = typeof action.foundationCostRatio === 'number' && action.foundationCostRatio > 0
      ? action.foundationCostRatio
      : 0
    if (entries.length === 0 && foundationCostRatio <= 0) continue

    const techniqueKey = normalizeCraftingTechniqueKey(action)
    const requiredLevel = resolveActionLevel(action, safeItems, safeEquipment, safeEncounters)
    const actionName = resolveLocalizedEntityName(currentT, 'action', action.id, action.name)
    const outputYield = action.yields?.find((y): boolean => y.kind === 'item' && Boolean(y.id))
    const outputItemId = outputYield?.id ?? null
    const outputItemDef = outputItemId ? findItemInCatalog(safeItems, outputItemId) : undefined
    const outputEqDef = outputItemId ? findEquipmentInCatalog(safeEquipment, outputItemId) : undefined
    const outputItemName = outputItemId
      ? resolveAssetName(currentT, outputItemId, outputItemDef?.name, outputEqDef?.name, actionName)
      : actionName
    const outputAmount = outputYield?.amount ?? 1

    for (const [inputId, inputAmount] of entries) {
      const list = nextCraftingMap.get(inputId) ?? []
      list.push({
        actionId: action.id,
        actionName,
        techniqueKey,
        technique: action.technique,
        requiredLevel,
        inputAmount,
        outputItemId,
        outputItemName,
        outputAmount,
        durationSeconds: action.durationSeconds,
      })
      nextCraftingMap.set(inputId, list)
    }

    if (foundationCostRatio > 0 && !entries.some(([id]) => id === GANWU_ITEM_ID)) {
      const list = nextCraftingMap.get(GANWU_ITEM_ID) ?? []
      list.push({
        actionId: action.id,
        actionName,
        techniqueKey,
        technique: action.technique,
        requiredLevel,
        inputAmount: 0,
        foundationCostRatio,
        outputItemId,
        outputItemName,
        outputAmount,
        durationSeconds: action.durationSeconds,
      })
      nextCraftingMap.set(GANWU_ITEM_ID, list)
    }

    // 同步记录装备锻造配方原料（用于装备「分解返材」用途反查）
    if (outputItemId && outputEqDef && !nextDisassembleMap.has(outputItemId)) {
      const returns = computeDisassemblyReturns(outputItemId, safeActions, safeItems, safeEquipment)
      const mats: ItemDisassembleMaterial[] = returns
        .filter(entry => entry.amount > 0 && !entry.itemId.startsWith('currency.'))
        .map(entry => {
          const matDef = findItemInCatalog(safeItems, entry.itemId)
          const matEqDef = findEquipmentInCatalog(safeEquipment, entry.itemId)
          return {
            itemId: entry.itemId,
            itemName: resolveAssetName(currentT, entry.itemId, matDef?.name, matEqDef?.name),
            recipeAmount: entry.amount,
          }
        })
      if (mats.length > 0) {
        nextDisassembleMap.set(outputItemId, mats)
      }
    }
  }

  for (const list of nextCraftingMap.values()) {
    list.sort((a, b) => {
      const groupDiff = TECHNIQUE_GROUP_ORDER[a.techniqueKey] - TECHNIQUE_GROUP_ORDER[b.techniqueKey]
      if (groupDiff !== 0) return groupDiff
      if (a.requiredLevel !== b.requiredLevel) return a.requiredLevel - b.requiredLevel
      return a.actionId.localeCompare(b.actionId)
    })
  }

  // 2. 扫描建筑建造/升级消耗（含节点公共建筑与宗门建筑）
  for (const building of safeBuildings) {
    if (!Array.isArray(building.materials) || building.materials.length === 0) continue
    const buildingName = resolveLocalizedEntityName(currentT, 'building', building.buildingId, building.name)
    const effectKey = `game.building.${building.buildingId}.effect`
    const translatedEffect = currentT(effectKey)
    const localizedEffect = translatedEffect !== effectKey ? translatedEffect : (building.effect ?? '')
    for (const mat of building.materials) {
      if (!mat.itemId || mat.quantity <= 0) continue
      const list = nextBuildingMap.get(mat.itemId) ?? []
      list.push({
        buildingId: building.buildingId,
        buildingName,
        group: building.group,
        requiredRealmLevel: building.requiredRealmLevel ?? 1,
        effect: localizedEffect,
        quantity: mat.quantity,
      })
      nextBuildingMap.set(mat.itemId, list)
    }
  }

  for (const list of nextBuildingMap.values()) {
    list.sort((a, b) => {
      if (a.requiredRealmLevel !== b.requiredRealmLevel) return a.requiredRealmLevel - b.requiredRealmLevel
      return a.buildingId.localeCompare(b.buildingId)
    })
  }

  // 3. 扫描装备强化保护白名单（enhanceProtectionItems）
  for (const eq of safeEquipment) {
    const protList = eq.enhanceProtectionItems
    if (!Array.isArray(protList) || protList.length === 0) continue
    const eqName = resolveAssetName(currentT, eq.equipmentId, eq.name)
    const tier = eq.quality ?? eq.tier ?? 1
    const level = eq.level ?? 1
    for (const matId of protList) {
      if (!matId) continue
      const list = nextEnhanceMap.get(matId) ?? []
      list.push({
        equipmentId: eq.equipmentId,
        equipmentName: eqName,
        slot: eq.slot,
        tier,
        level,
      })
      nextEnhanceMap.set(matId, list)
    }
  }

  for (const list of nextEnhanceMap.values()) {
    list.sort((a, b) => {
      if (a.level !== b.level) return a.level - b.level
      if (a.tier !== b.tier) return a.tier - b.tier
      return a.equipmentId.localeCompare(b.equipmentId)
    })
  }

  // 3b. 扫描可分解材料（disassembleOutputs）写入分解产出索引
  for (const item of safeItems) {
    if (!item.disassembleOutputs || nextDisassembleMap.has(item.itemId)) continue
    const mats: ItemDisassembleMaterial[] = Object.entries(item.disassembleOutputs)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0)
      .map(([outId, amt]) => {
        const matDef = findItemInCatalog(safeItems, outId)
        const matEqDef = findEquipmentInCatalog(safeEquipment, outId)
        return {
          itemId: outId,
          itemName: resolveAssetName(currentT, outId, matDef?.name, matEqDef?.name),
          recipeAmount: amt,
        }
      })
    if (mats.length > 0) {
      nextDisassembleMap.set(item.itemId, mats)
    }
  }

  craftingUsageIndex = nextCraftingMap
  buildingUsageIndex = nextBuildingMap
  enhanceProtectionIndex = nextEnhanceMap
  equipmentRecipeInputsIndex = nextDisassembleMap
  cachedActionsRef = safeActions
  cachedBuildingsRef = safeBuildings
  cachedEquipmentRef = safeEquipment
  cachedItemsRef = safeItems
  cachedEncountersRef = safeEncounters
  cachedT = currentT
}

/**
 * 动态反查指定物品的全部用途
 */
export function resolveItemUsages(itemId: string): ItemUsagesResult {
  const store = useGameStore.getState()
  rebuildUsageIndexIfNeeded(
    store.actions,
    store.buildings ?? [],
    store.equipment,
    store.items,
    store.encounters
  )

  const t = getT()
  const crafting = craftingUsageIndex.get(itemId) ?? []
  const buildings = buildingUsageIndex.get(itemId) ?? []
  const enhanceProtection = enhanceProtectionIndex.get(itemId) ?? []
  const disassembleMaterials = equipmentRecipeInputsIndex.get(itemId) ?? []
  const generals: ItemGeneralUsage[] = []

  // 通用货币与特殊机制道具用途说明
  const isSpiritStone =
    itemId === 'currency.spirit-stone'
    || itemId === 'currency.spirit-stones'
    || itemId === 'spirit-stone'
  const isGongde = itemId === 'item.gongde' || itemId === 'item.gongde-bound' || itemId === 'gongde'
  const isGanwu = itemId === 'item.ganwu'
  const isAwakeningStone = itemId === 'item.awakening-stone'
  const isChoiceAwakeningStone = itemId === 'item.awakening-stone-choice'
  const isStorageBag = itemId.startsWith('item.storage-bag.')
  const isMonthlyCard = itemId === 'item.monthly-card'
  const isMingshi = itemId === 'item.mingshi'
  const isZhujiPill = itemId === 'item.zhuji-pill'
  const isReverseFatePill = itemId === 'item.reverse-fate-pill'
  const isSuilingPill = itemId === 'item.suiling-pill'
  const isZongmenLingpai = itemId === 'item.zongmen-lingpai'
  const isTome = itemId.startsWith('item.tome.')
  const isFragment = itemId.startsWith('item.fragment.')

  if (isSpiritStone) {
    generals.push(
      {
        tag: t('game.itemUsages.tagMarket'),
        title: t('game.itemUsages.spiritStoneMarketTitle'),
        desc: t('game.itemUsages.spiritStoneMarketDesc'),
      },
      {
        tag: t('game.itemUsages.tagEnhance'),
        title: t('game.itemUsages.spiritStoneEnhanceTitle'),
        desc: t('game.itemUsages.spiritStoneEnhanceDesc'),
      },
      {
        tag: t('game.itemUsages.tagSocial'),
        title: t('game.itemUsages.spiritStoneSocialTitle'),
        desc: t('game.itemUsages.spiritStoneSocialDesc'),
      }
    )
  } else if (isGongde) {
    generals.push({
      tag: t('game.itemUsages.tagShop'),
      title: t('game.itemUsages.gongdeShopTitle'),
      desc: t('game.itemUsages.gongdeShopDesc'),
    })
  } else if (isGanwu) {
    generals.push(
      {
        tag: t('game.itemUsages.tagCraft'),
        title: t('game.itemUsages.ganwuCraftTitle'),
        desc: t('game.itemUsages.ganwuCraftDesc'),
      },
      {
        tag: t('game.itemUsages.tagUse'),
        title: t('game.itemUsages.ganwuUseTitle'),
        desc: t('game.itemUsages.ganwuUseDesc'),
      },
    )
  } else if (isAwakeningStone || isChoiceAwakeningStone) {
    generals.push({
      tag: t('game.itemUsages.tagTrait'),
      title: t(isChoiceAwakeningStone ? 'game.itemUsages.choiceAwakeningStoneTitle' : 'game.itemUsages.awakeningStoneTitle'),
      desc: t(isChoiceAwakeningStone ? 'game.itemUsages.choiceAwakeningStoneDesc' : 'game.itemUsages.awakeningStoneDesc'),
    })
  } else if (isStorageBag) {
    generals.push({
      tag: t('game.itemUsages.tagPack'),
      title: t('game.itemUsages.storageBagTitle'),
      desc: t('game.itemUsages.storageBagDesc'),
    })
  } else if (isMonthlyCard) {
    generals.push({
      tag: t('game.itemUsages.tagPrivilege'),
      title: t('game.itemUsages.monthlyCardTitle'),
      desc: t('game.itemUsages.monthlyCardDesc'),
    })
  } else if (isMingshi) {
    generals.push(
      {
        tag: t('game.itemUsages.tagTeleport'),
        title: t('game.itemUsages.mingshiInscribeTitle'),
        desc: t('game.itemUsages.mingshiInscribeDesc'),
      },
      {
        tag: t('game.itemUsages.tagTeleport'),
        title: t('game.itemUsages.mingshiTeleportTitle'),
        desc: t('game.itemUsages.mingshiTeleportDesc'),
      }
    )
  } else if (isZhujiPill) {
    generals.push(
      {
        tag: t('game.itemUsages.tagPill'),
        title: t('game.itemUsages.zhujiPillUseTitle'),
        desc: t('game.itemUsages.zhujiPillUseDesc'),
      },
      {
        tag: t('game.itemUsages.tagGenji'),
        title: t('game.itemUsages.zhujiPillGenjiTitle'),
        desc: t('game.itemUsages.zhujiPillGenjiDesc'),
      }
    )
  } else if (isReverseFatePill) {
    generals.push({
      tag: t('game.itemUsages.tagPill'),
      title: t('game.itemUsages.reverseFatePillTitle'),
      desc: t('game.itemUsages.reverseFatePillDesc'),
    })
  } else if (isSuilingPill) {
    generals.push({
      tag: t('game.itemUsages.tagPill'),
      title: t('game.itemUsages.suilingPillTitle'),
      desc: t('game.itemUsages.suilingPillDesc'),
    })
  } else if (isZongmenLingpai) {
    generals.push({
      tag: t('game.itemUsages.tagSocial'),
      title: t('game.itemUsages.zongmenLingpaiTitle'),
      desc: t('game.itemUsages.zongmenLingpaiDesc'),
    })
  } else if (itemId === UNIVERSAL_FRAGMENT_ID) {
    generals.push({
      tag: t('game.itemUsages.tagManual'),
      title: t('game.itemUsages.universalTitle'),
      desc: t('game.itemUsages.universalDesc'),
    })
  } else if (isTome) {
    generals.push({
      tag: t('game.itemUsages.tagManual'),
      title: t('game.itemUsages.tomeTitle'),
      desc: t('game.itemUsages.tomeDesc'),
    })
  } else if (isFragment) {
    generals.push(
      {
        tag: t('game.itemUsages.tagManual'),
        title: t('game.itemUsages.fragmentLearnTitle'),
        desc: t('game.itemUsages.fragmentLearnDesc'),
      },
      {
        tag: t('game.itemUsages.tagSecretArt'),
        title: t('game.itemUsages.fragmentConvertTitle'),
        desc: t('game.itemUsages.fragmentConvertDesc'),
      }
    )
  }

  const itemDef = findItemInCatalog(store.items, itemId)
  const eqDef = findEquipmentInCatalog(store.equipment, itemId)

  // 消耗品通用用途补充（战斗/技艺/修炼消耗品）
  if (itemDef && itemDef.kind === 'consumable' && !isTome && !isFragment) {
    if (
      itemDef.subCategory === 'talisman'
      || itemDef.subCategory === 'formation'
      || itemDef.hitpointRestore > 0
      || (itemDef.hitpointRestoreRegenRatio ?? 0) > 0
      || itemDef.manapointRestore > 0
      || (itemDef.shieldMaxHpRatio ?? 0) > 0
      || (itemDef.cleanseDebuffCount ?? 0) > 0
      || Boolean(itemDef.cleanseAllDebuffs)
      || itemDef.buffEffects
    ) {
      generals.push({
        tag: t('game.itemUsages.tagConsumable'),
        title: t('game.itemUsages.combatConsumableTitle'),
        desc: t('game.itemUsages.combatConsumableDesc'),
      })
    } else if (
      (itemDef.cultivationMultiplier ?? 1) > 1
      || (itemDef.gatheringMultiplier ?? 1) > 1
      || (itemDef.alchemyMultiplier ?? 1) > 1
      || (itemDef.techniqueSpeedRatio ?? 0) > 0
      || (itemDef.enhancementSuccessBonus ?? 0) > 0
      || (itemDef.usableBars?.length ?? 0) > 0
    ) {
      generals.push({
        tag: t('game.itemUsages.tagConsumable'),
        title: t('game.itemUsages.lifeConsumableTitle'),
        desc: t('game.itemUsages.lifeConsumableDesc'),
      })
    }
  }

  // 装备本体可作为同类装备强化保护材料（未配专用保护白名单时，同件白板可护）
  if (eqDef && (!eqDef.enhanceProtectionItems || eqDef.enhanceProtectionItems.length === 0)) {
    generals.push({
      tag: t('game.itemUsages.tagEnhance'),
      title: t('game.itemUsages.selfProtectionTitle'),
      desc: t('game.itemUsages.selfProtectionDesc'),
    })
  }

  const totalCount =
    crafting.length
    + buildings.length
    + enhanceProtection.length
    + (disassembleMaterials.length > 0 ? 1 : 0)
    + generals.length

  return {
    itemId,
    crafting,
    buildings,
    enhanceProtection,
    disassembleMaterials,
    generals,
    totalCount,
  }
}
