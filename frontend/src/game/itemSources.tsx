import React from 'react'
import { getT, type TFunction } from '../i18n'
import { GANWU_ITEM_ID, isActionAvailableAtNode } from './actionCalculations'
import { localeListSep, resolveAssetName, resolveLocalizedEntityName } from './entityNames'
import { useGameStore } from './gameStore'
import { isGanwuCostAction, resolveActionLevel, UNIVERSAL_FRAGMENT_ID } from './ids'
import type {
  ActionDefinition,
  CombatantDefinition,
  CombatEncounterDefinition,
  CombatEquipmentDefinition,
  DungeonDefinition,
  ItemDefinition,
  WorldMapDefinition,
} from './types'
import { DISASSEMBLE_ACTION_ID, disassembleDurationSeconds } from './combatConstants'
import { getDungeonDifficultyMeta } from './dungeonRules'
import { resolveEffectiveRootPoints } from './genjiCalculations'
import type { FloatingAsideCard } from '../components/FloatingPopover'
import { ItemIcon } from '../components/ItemIcon'

/**
 * 物品来源所在大世界地点摘要
 */
export interface ItemSourceLocation {
  nodeId: string
  nodeName: string
  mapId: string
  mapName: string
}

interface InternalSourceLocation extends ItemSourceLocation {
  hidden?: boolean
  requiredConsciousness?: number
}

const EMPTY_MAPS: readonly WorldMapDefinition[] = []
const EMPTY_DUNGEONS: readonly DungeonDefinition[] = []
const EMPTY_ITEMS: readonly ItemDefinition[] = []
const EMPTY_EQUIPMENT: readonly CombatEquipmentDefinition[] = []

/**
 * 物品来源大类
 */
export type ItemSourceKind = 'monster' | 'dungeon' | 'crafting' | 'gathering' | 'pack' | 'general'

/**
 * 追忆副本通关产出条目
 */
export interface ItemDungeonSource {
  dungeonId: string
  dungeonName: string
  kind: 'guaranteed' | 'rare'
  minQuantity: number
  maxQuantity: number
  dropChance: number
  minDifficulty: number
  /** 该追忆副本所在的地图节点列表（经当前神识感知过滤） */
  locations?: ItemSourceLocation[]
}

/**
 * 妖兽掉落条目
 */
export interface ItemMonsterSource {
  enemyId: string
  enemyName: string
  rank?: string
  tier?: number
  level?: number
  encounterName?: string
  dropChance: number
  minQuantity: number
  maxQuantity: number
  /** 该妖兽出没的地图节点列表（经当前神识感知过滤） */
  locations?: ItemSourceLocation[]
}

/**
 * 配方/行动产出条目
 */
export interface ItemActionSource {
  actionId: string
  actionName: string
  category: 'crafting' | 'gathering'
  technique?: string | null
  level?: number
  /** 是否仅按角色境界门槛解锁（如消耗感悟炼制的筑基丹、逆天改命丹，不受技艺等级门槛限制） */
  realmOnlyUnlock?: boolean
  amount: number
  /** 单次执行消耗原料清单（供独立图鉴展示制造配方明细与链式跳转） */
  inputs?: ReadonlyArray<{ itemId: string; amount: number; foundationCostRatio?: number }>
  /** 单次执行基础耗时（秒） */
  durationSeconds?: number
  /** 该行动可执行的地图节点列表（经当前神识感知过滤） */
  locations?: ItemSourceLocation[]
}

/**
 * 储物袋/福袋开启条目
 */
export interface ItemPackSource {
  packItemId: string
  packName: string
  chance: number
  chanceText: string
  quantityText: string
}

/**
 * 通用资源概括条目（灵石、功德等高频流通资产）
 */
export interface ItemGeneralSource {
  tag: string
  title: string
  desc: string
}

/**
 * 物品来源反查聚合结果
 */
export interface ItemSourcesResult {
  itemId: string
  monsters: ItemMonsterSource[]
  dungeons: ItemDungeonSource[]
  crafting: ItemActionSource[]
  gatherings: ItemActionSource[]
  packs: ItemPackSource[]
  generals: ItemGeneralSource[]
  /** 掉落该物品的怪物总数（用于超量折叠提示） */
  totalMonstersCount: number
}

/**
 * 储物袋/礼包静态开包产出规则（与服务端 StorageBagOpenRules 保持权威同构）
 */
interface StaticPackRule {
  packItemId: string
  targetItemId: string
  chance: number
  chanceText: string
  chanceTextKey?: string
  quantityText: string
}

const STATIC_PACK_RULES: readonly StaticPackRule[] = [
  // 破损的储物袋产物
  {
    packItemId: 'item.storage-bag.broken',
    targetItemId: 'currency.spirit-stone',
    chance: 1.0,
    chanceText: '100%',
    quantityText: '1 ~ 1,000',
  },
  {
    packItemId: 'item.storage-bag.broken',
    targetItemId: 'currency.spirit-stone',
    chance: 0.1,
    chanceText: '10% 额外',
    chanceTextKey: 'game.itemSources.chanceExtra10',
    quantityText: '1 ~ 10,000',
  },
  {
    packItemId: 'item.storage-bag.broken',
    targetItemId: 'item.gongde',
    chance: 0.2,
    chanceText: '20%',
    quantityText: '10 - 20',
  },
  {
    packItemId: 'item.storage-bag.broken',
    targetItemId: 'item.gongde',
    chance: 0.01,
    chanceText: '1% 暴击',
    chanceTextKey: 'game.itemSources.chanceCrit1',
    quantityText: '100 - 300',
  },
  {
    packItemId: 'item.storage-bag.broken',
    targetItemId: 'item.awakening-stone',
    chance: 0.001,
    chanceText: '0.1%',
    quantityText: '1',
  },
]

/**
 * 缓存的倒排索引（当 encounters 或 actions 数组引用改变时惰性重建）
 */
let cachedEncountersRef: readonly CombatEncounterDefinition[] | null = null
let cachedActionsRef: readonly ActionDefinition[] | null = null
let cachedDungeonsRef: readonly DungeonDefinition[] | null = null
let cachedItemsRef: readonly ItemDefinition[] | null = null
let cachedEquipmentRef: readonly CombatEquipmentDefinition[] | null = null
let cachedMapsRef: readonly WorldMapDefinition[] | null = null
let cachedT: TFunction | null = null

let monsterDropsIndex: Map<string, ItemMonsterSource[]> = new Map()
let dungeonLootIndex: Map<string, ItemDungeonSource[]> = new Map()
let craftingYieldsIndex: Map<string, ItemActionSource[]> = new Map()
let gatheringYieldsIndex: Map<string, ItemActionSource[]> = new Map()
let actionLocationsIndex: Map<string, InternalSourceLocation[]> = new Map()
let monsterLocationsIndex: Map<string, InternalSourceLocation[]> = new Map()
let dungeonLocationsIndex: Map<string, InternalSourceLocation[]> = new Map()

/**
 * 从 encounters 和 maps 中抽取所有唯一怪兽定义，并顺带建立 encounterId -> enemyIds 索引
 */
function extractAllMonsters(
  encounters: readonly CombatEncounterDefinition[],
  maps: readonly WorldMapDefinition[] = EMPTY_MAPS,
): {
  monsters: Array<{ monster: CombatantDefinition; encounterName: string }>
  encounterEnemyIds: Map<string, string[]>
} {
  const result: Array<{ monster: CombatantDefinition; encounterName: string }> = []
  const seenIds = new Set<string>()
  const encounterEnemyIds = new Map<string, string[]>()

  const pushEnemyForEncounter = (encId: string, enemyId: string) => {
    const list = encounterEnemyIds.get(encId) ?? []
    if (!list.includes(enemyId)) {
      list.push(enemyId)
      encounterEnemyIds.set(encId, list)
    }
  }

  for (const encounter of encounters) {
    const encName = encounter.name || encounter.encounterId

    // 1. 主敌
    if (encounter.enemy) {
      pushEnemyForEncounter(encounter.encounterId, encounter.enemy.enemyId)
      if (!seenIds.has(encounter.enemy.enemyId)) {
        seenIds.add(encounter.enemy.enemyId)
        result.push({ monster: encounter.enemy, encounterName: encName })
      }
    }

    // 2. 随机刷怪候选池
    if (Array.isArray(encounter.randomSpawns)) {
      for (const spawn of encounter.randomSpawns) {
        if (spawn.enemy) {
          pushEnemyForEncounter(encounter.encounterId, spawn.enemy.enemyId)
          if (!seenIds.has(spawn.enemy.enemyId)) {
            seenIds.add(spawn.enemy.enemyId)
            result.push({ monster: spawn.enemy, encounterName: encName })
          }
        }
      }
    }

    // 3. 精英波次
    if (Array.isArray(encounter.eliteEnemies)) {
      for (const elite of encounter.eliteEnemies) {
        if (elite) {
          pushEnemyForEncounter(encounter.encounterId, elite.enemyId)
          if (!seenIds.has(elite.enemyId)) {
            seenIds.add(elite.enemyId)
            result.push({ monster: elite, encounterName: encName })
          }
        }
      }
    }

    // 4. Boss 波次
    if (Array.isArray(encounter.bossEnemies)) {
      for (const boss of encounter.bossEnemies) {
        if (boss) {
          pushEnemyForEncounter(encounter.encounterId, boss.enemyId)
          if (!seenIds.has(boss.enemyId)) {
            seenIds.add(boss.enemyId)
            result.push({ monster: boss, encounterName: encName })
          }
        }
      }
    }
  }

  // 兜底补充只配置在地图节点内、未在 encounters 顶层出现的妖兽
  for (const mapDef of maps) {
    for (const node of mapDef.nodes ?? []) {
      const nodeLabel = node.name || node.nodeId
      for (const list of [node.monsters, node.eliteEnemies, node.bossEnemies]) {
        for (const enemy of list ?? []) {
          if (enemy?.enemyId && !seenIds.has(enemy.enemyId)) {
            seenIds.add(enemy.enemyId)
            result.push({ monster: enemy, encounterName: nodeLabel })
          }
        }
      }
    }
  }

  return { monsters: result, encounterEnemyIds }
}

/**
 * 重建怪物掉落、行动配方与大世界地点倒排索引
 */
function rebuildIndexIfNeeded(
  encounters: readonly CombatEncounterDefinition[],
  actions: readonly ActionDefinition[],
  dungeons: readonly DungeonDefinition[] = EMPTY_DUNGEONS,
  items: readonly ItemDefinition[] = EMPTY_ITEMS,
  equipment: readonly CombatEquipmentDefinition[] = EMPTY_EQUIPMENT,
  maps: readonly WorldMapDefinition[] = EMPTY_MAPS,
): void {
  const safeDungeons = Array.isArray(dungeons) ? dungeons : EMPTY_DUNGEONS
  const safeItems = Array.isArray(items) ? items : EMPTY_ITEMS
  const safeEquipment = Array.isArray(equipment) ? equipment : EMPTY_EQUIPMENT
  const safeMaps = Array.isArray(maps) ? maps : EMPTY_MAPS
  const currentT = getT()
  if (
    encounters === cachedEncountersRef
    && actions === cachedActionsRef
    && safeDungeons === cachedDungeonsRef
    && safeItems === cachedItemsRef
    && safeEquipment === cachedEquipmentRef
    && safeMaps === cachedMapsRef
    && currentT === cachedT
  ) {
    return
  }

  const nextMonsterMap = new Map<string, ItemMonsterSource[]>()
  const nextDungeonMap = new Map<string, ItemDungeonSource[]>()
  const nextCraftingMap = new Map<string, ItemActionSource[]>()
  const nextGatheringMap = new Map<string, ItemActionSource[]>()
  const nextActionLocations = new Map<string, InternalSourceLocation[]>()
  const nextMonsterLocations = new Map<string, InternalSourceLocation[]>()
  const nextDungeonLocations = new Map<string, InternalSourceLocation[]>()

  const appendUniqueLocation = (
    map: Map<string, InternalSourceLocation[]>,
    key: string,
    loc: InternalSourceLocation,
  ) => {
    if (!key) return
    const list = map.get(key) ?? []
    if (!list.some(item => item.nodeId === loc.nodeId)) {
      list.push(loc)
      map.set(key, list)
    }
  }

  // 1. 扫描怪物掉落与遇敌映射
  const { monsters: monsterList, encounterEnemyIds } = extractAllMonsters(encounters, safeMaps)
  for (const { monster, encounterName } of monsterList) {
    if (!Array.isArray(monster.drops)) continue

    for (const drop of monster.drops) {
      if (!drop.itemId) continue
      const existing = nextMonsterMap.get(drop.itemId) ?? []
      existing.push({
        enemyId: monster.enemyId,
        enemyName: resolveLocalizedEntityName(currentT, 'enemy', monster.enemyId, monster.name),
        rank: monster.rank,
        tier: monster.tier,
        level: monster.level,
        encounterName,
        dropChance: drop.dropChance,
        minQuantity: drop.minQuantity,
        maxQuantity: drop.maxQuantity,
      })
      nextMonsterMap.set(drop.itemId, existing)
    }
  }

  // 排序：等阶 T 级降序 -> 等级降序 -> 掉落概率降序
  for (const list of nextMonsterMap.values()) {
    list.sort((a, b) => {
      const tierDiff = (b.tier ?? 0) - (a.tier ?? 0)
      if (tierDiff !== 0) return tierDiff
      const levelDiff = (b.level ?? 0) - (a.level ?? 0)
      if (levelDiff !== 0) return levelDiff
      return b.dropChance - a.dropChance
    })
  }

  // 2. 扫描行动产出（yields）
  for (const action of actions) {
    if (action.hiddenFromCatalog) continue
    if (!Array.isArray(action.yields)) continue

    for (const y of action.yields) {
      if (y.kind !== 'item' || !y.id) continue

      const isCrafting =
        action.type === 'alchemy' ||
        action.technique === 'alchemy' ||
        action.technique === 'forging' ||
        action.technique === 'talismans' ||
        action.technique === 'formations' ||
        action.technique === 'crafting' ||
        action.id.startsWith('forge.') ||
        action.id.startsWith('craft.') ||
        action.id.startsWith('alchemy.') ||
        action.id.startsWith('talisman.') ||
        action.id.startsWith('formation.')

      const inputList: Array<{ itemId: string; amount: number; foundationCostRatio?: number }> = action.inputs
        ? Object.entries(action.inputs)
            .filter(([, amt]) => typeof amt === 'number' && amt > 0)
            .map(([id, amt]) => ({ itemId: id, amount: amt }))
        : []
      const foundationCostRatio = typeof action.foundationCostRatio === 'number' && action.foundationCostRatio > 0
        ? action.foundationCostRatio
        : 0
      if (foundationCostRatio > 0 && !inputList.some(inp => inp.itemId === GANWU_ITEM_ID)) {
        inputList.push({ itemId: GANWU_ITEM_ID, amount: 0, foundationCostRatio })
      }

      const entry: ItemActionSource = {
        actionId: action.id,
        actionName: resolveLocalizedEntityName(currentT, 'action', action.id, action.name),
        category: isCrafting ? 'crafting' : 'gathering',
        technique: action.technique,
        level: action.level ?? resolveActionLevel(action, safeItems, safeEquipment, encounters),
        realmOnlyUnlock: isGanwuCostAction(action),
        amount: y.amount,
        inputs: inputList.length > 0 ? inputList : undefined,
        durationSeconds: action.durationSeconds,
      }

      if (isCrafting) {
        const existing = nextCraftingMap.get(y.id) ?? []
        existing.push(entry)
        nextCraftingMap.set(y.id, existing)
      } else {
        const existing = nextGatheringMap.get(y.id) ?? []
        existing.push(entry)
        nextGatheringMap.set(y.id, existing)
      }
    }
  }

  // 2b. 扫描可分解材料产出（disassembleOutputs），使「蕴灵石」等分解产物自动呈现秘法分解来源
  const disassembleActionName = resolveLocalizedEntityName(
    currentT,
    'action',
    DISASSEMBLE_ACTION_ID,
    currentT('app.secretArt.disassemble'),
  )
  for (const srcItem of safeItems) {
    if (!srcItem.disassembleOutputs) continue
    const srcLevel = srcItem.level ?? 1
    for (const [outId, outAmt] of Object.entries(srcItem.disassembleOutputs)) {
      // 通用残卷按整本、专属残卷归纳来源，不展开上百条同规则的配方。
      if (outId === UNIVERSAL_FRAGMENT_ID) continue
      if (typeof outAmt !== 'number' || !Number.isFinite(outAmt) || outAmt <= 0) continue
      const existing = nextCraftingMap.get(outId) ?? []
      existing.push({
        actionId: DISASSEMBLE_ACTION_ID,
        actionName: disassembleActionName,
        category: 'crafting',
        technique: 'enhancement',
        level: srcLevel,
        amount: outAmt,
        inputs: [{ itemId: srcItem.itemId, amount: 1 }],
        durationSeconds: disassembleDurationSeconds(srcLevel),
      })
      nextCraftingMap.set(outId, existing)
    }
  }

  // 排序：等级升序，便于玩家由易到难了解
  for (const list of nextCraftingMap.values()) {
    list.sort((a, b) => (a.level ?? 0) - (b.level ?? 0))
  }
  for (const list of nextGatheringMap.values()) {
    list.sort((a, b) => (a.level ?? 0) - (b.level ?? 0))
  }

  // 3. 扫描秘境通关战利品
  for (const dungeon of safeDungeons) {
    if (!Array.isArray(dungeon.clearLootTable)) continue
    for (const loot of dungeon.clearLootTable) {
      if (!loot.itemId) continue
      const existing = nextDungeonMap.get(loot.itemId) ?? []
      existing.push({
        dungeonId: dungeon.dungeonId,
        dungeonName: resolveLocalizedEntityName(currentT, 'dungeon', dungeon.dungeonId, dungeon.name),
        kind: loot.kind,
        minQuantity: loot.minQuantity,
        maxQuantity: loot.maxQuantity,
        dropChance: loot.dropChance,
        minDifficulty: loot.minDifficulty,
      })
      nextDungeonMap.set(loot.itemId, existing)
    }
  }

  // 4. 扫描大世界地图节点，建立行动 / 妖兽 / 追忆副本 -> 节点地点索引
  for (const mapDef of safeMaps) {
    const mapName = resolveLocalizedEntityName(currentT, 'location', mapDef.mapId, mapDef.name)
    for (const node of mapDef.nodes ?? []) {
      const nodeName = resolveLocalizedEntityName(currentT, 'location', node.nodeId, node.name)
      const loc: InternalSourceLocation = {
        nodeId: node.nodeId,
        nodeName,
        mapId: mapDef.mapId,
        mapName,
        hidden: node.hidden,
        requiredConsciousness: node.requirements?.consciousness,
      }

      // 节点声明优先（服务端准入同源），再按行动地点白名单补漏：节点声明漏项也不漏来源；
      // 无白名单的全图常驻/制造行动不生成地点来源
      for (const actionId of node.availableActionIds ?? []) {
        appendUniqueLocation(nextActionLocations, actionId, loc)
      }
      for (const action of actions) {
        if (!action.availableNodeIds?.length) continue
        if (action.hiddenFromCatalog) continue
        if (!isActionAvailableAtNode(action, node.nodeId)) continue
        appendUniqueLocation(nextActionLocations, action.id, loc)
      }
      for (const dungeonId of node.dungeonIds ?? []) {
        appendUniqueLocation(nextDungeonLocations, dungeonId, loc)
      }
      for (const list of [node.monsters, node.eliteEnemies, node.bossEnemies]) {
        for (const m of list ?? []) {
          if (m?.enemyId) appendUniqueLocation(nextMonsterLocations, m.enemyId, loc)
        }
      }
      for (const encId of node.encounterIds ?? []) {
        for (const enemyId of encounterEnemyIds.get(encId) ?? []) {
          appendUniqueLocation(nextMonsterLocations, enemyId, loc)
        }
      }
    }
  }

  monsterDropsIndex = nextMonsterMap
  dungeonLootIndex = nextDungeonMap
  craftingYieldsIndex = nextCraftingMap
  gatheringYieldsIndex = nextGatheringMap
  actionLocationsIndex = nextActionLocations
  monsterLocationsIndex = nextMonsterLocations
  dungeonLocationsIndex = nextDungeonLocations
  cachedEncountersRef = encounters
  cachedActionsRef = actions
  cachedDungeonsRef = safeDungeons
  cachedItemsRef = safeItems
  cachedEquipmentRef = safeEquipment
  cachedMapsRef = safeMaps
  cachedT = currentT
}

/**
 * 物品来源反查选项
 */
export interface ResolveItemSourcesOptions {
  /** 是否关闭妖兽数量截断保护（独立图鉴弹窗展示全量来源时传 true；悬浮副卡默认 false） */
  unlimited?: boolean
}

/**
 * 动态反查指定物品的完整获取途径
 */
export function resolveItemSources(
  itemId: string,
  options?: ResolveItemSourcesOptions
): ItemSourcesResult {
  const store = useGameStore.getState()
  rebuildIndexIfNeeded(
    store.encounters,
    store.actions,
    store.dungeons ?? EMPTY_DUNGEONS,
    store.items ?? EMPTY_ITEMS,
    store.equipment ?? EMPTY_EQUIPMENT,
    store.maps ?? EMPTY_MAPS,
  )

  // 隐藏节点神识门槛按含根基加成的有效神识判定（与服务端 WithGenjiBonus 同口径）
  const consciousness = resolveEffectiveRootPoints(store.combat?.consciousnessLevel ?? 0, store.stats?.genjiPoints ?? 0)
  const currentWorldNodeId = store.world?.nodeId ?? null
  const filterVisibleLocations = (list?: readonly InternalSourceLocation[]): ItemSourceLocation[] | undefined => {
    if (!list || list.length === 0) return undefined
    const visible: ItemSourceLocation[] = []
    for (const loc of list) {
      if (loc.hidden && loc.requiredConsciousness !== undefined) {
        if (consciousness <= Number(loc.requiredConsciousness) && currentWorldNodeId !== loc.nodeId) {
          continue
        }
      }
      visible.push({
        nodeId: loc.nodeId,
        nodeName: loc.nodeName,
        mapId: loc.mapId,
        mapName: loc.mapName,
      })
    }
    return visible.length > 0 ? visible : undefined
  }

  const isSpiritStone =
    itemId === 'currency.spirit-stone' ||
    itemId === 'currency.spirit-stones' ||
    itemId === 'spirit-stone'

  const isGongde = itemId === 'item.gongde' || itemId === 'gongde'
  const isGongdeBound = itemId === 'item.gongde-bound'
  const isGanwu = itemId === 'item.ganwu'
  const isStorageBagItem = itemId.startsWith('item.storage-bag.')
  const isAwakeningStone = itemId === 'item.awakening-stone'
  const isSuilingPill = itemId === 'item.suiling-pill'
  const isMonthlyCard = itemId === 'item.monthly-card'

  const rawMonsters = monsterDropsIndex.get(itemId) ?? []
  const rawDungeons = dungeonLootIndex.get(itemId) ?? []
  const crafting = craftingYieldsIndex.get(itemId) ?? []
  const rawGatherings = gatheringYieldsIndex.get(itemId) ?? []

  const dungeons = rawDungeons.map(d => {
    const locations = filterVisibleLocations(dungeonLocationsIndex.get(d.dungeonId))
    return locations ? { ...d, locations } : d
  })
  const gatherings = rawGatherings.map(g => {
    const locations = filterVisibleLocations(actionLocationsIndex.get(g.actionId))
    return locations ? { ...g, locations } : g
  })

  // 礼包/储物袋开包反查
  const packs: ItemPackSource[] = []
  const t = getT()
  for (const rule of STATIC_PACK_RULES) {
    if (rule.targetItemId === itemId) {
      const packDef = store.items.find(i => i.itemId === rule.packItemId)
      const packName = resolveAssetName(t, rule.packItemId, packDef?.name)
      packs.push({
        packItemId: rule.packItemId,
        packName,
        chance: rule.chance,
        chanceText: rule.chanceTextKey ? t(rule.chanceTextKey) : rule.chanceText,
        quantityText: rule.quantityText,
      })
    }
  }

  const generals: ItemGeneralSource[] = []

  if (itemId === UNIVERSAL_FRAGMENT_ID) {
    generals.push({
      tag: t('game.itemUsages.tagSecretArt'),
      title: t('game.itemSources.manualSource'),
      desc: t('game.itemSources.manualSourceDesc'),
    })
  } else if (isSpiritStone) {
    generals.push(
      {
        tag: t('game.itemSources.tagMonster'),
        title: t('game.itemSources.spiritStoneMonsterTitle'),
        desc: t('game.itemSources.spiritStoneMonsterDesc'),
      },
      {
        tag: t('game.itemSources.tagPack'),
        title: t('game.itemSources.spiritStoneBagTitle'),
        desc: t('game.itemSources.spiritStoneBagDesc'),
      },
      {
        tag: t('game.itemSources.tagMarket'),
        title: t('game.itemSources.spiritStoneMarketTitle'),
        desc: t('game.itemSources.spiritStoneMarketDesc'),
      },
      {
        tag: t('game.itemSources.tagAction'),
        title: t('game.itemSources.spiritStoneActionTitle'),
        desc: t('game.itemSources.spiritStoneActionDesc'),
      }
    )
  } else if (isGongde) {
    generals.push(
      {
        tag: t('game.itemSources.tagPack'),
        title: t('game.itemSources.gongdeBagTitle'),
        desc: t('game.itemSources.gongdeBagDesc'),
      },
      {
        tag: t('game.itemSources.tagFate'),
        title: t('game.itemSources.gongdeFateTitle'),
        desc: t('game.itemSources.gongdeFateDesc'),
      }
    )
  } else if (isGongdeBound) {
    generals.push(
      {
        tag: t('game.itemSources.tagFate'),
        title: t('game.itemSources.gongdeBoundCheckinTitle'),
        desc: t('game.itemSources.gongdeBoundCheckinDesc'),
      },
      {
        tag: t('game.itemSources.tagParty'),
        title: t('game.itemSources.gongdeBoundTitle'),
        desc: t('game.itemSources.gongdeBoundDesc'),
      },
    )
  } else if (isGanwu) {
    generals.push({
      tag: t('game.itemSources.tagAction'),
      title: t('game.itemSources.ganwuTitle'),
      desc: t('game.itemSources.ganwuDesc'),
    })
  } else if (isStorageBagItem) {
    generals.push({
      tag: t('game.itemSources.tagMonster'),
      title: t('game.itemSources.storageBagMonsterTitle'),
      desc: t('game.itemSources.storageBagMonsterDesc'),
    })
  } else if (isAwakeningStone) {
    generals.push({
      tag: t('game.itemSources.tagShop'),
      title: t('game.itemSources.awakeningStoneShopTitle'),
      desc: t('game.itemSources.awakeningStoneShopDesc'),
    })
  } else if (isSuilingPill) {
    generals.push({
      tag: t('game.itemSources.tagShop'),
      title: t('game.itemSources.suilingPillShopTitle'),
      desc: t('game.itemSources.suilingPillShopDesc'),
    })
  } else if (isMonthlyCard) {
    generals.push({
      tag: t('game.itemSources.tagRedeem'),
      title: t('game.itemSources.monthlyCardRedeemTitle'),
      desc: t('game.itemSources.monthlyCardRedeemDesc'),
    })
  }

  // 常规物品怪物截断保护：悬浮副卡最多展示前 5 只核心怪，独立图鉴面板可传 unlimited 展示全量
  const totalMonstersCount = rawMonsters.length
  const slicedMonsters = isSpiritStone || isStorageBagItem
    ? []
    : options?.unlimited
      ? rawMonsters
      : rawMonsters.slice(0, 5)
  const monsters = slicedMonsters.map(m => {
    const locations = filterVisibleLocations(monsterLocationsIndex.get(m.enemyId))
    return locations ? { ...m, locations } : m
  })

  return {
    itemId,
    monsters,
    dungeons,
    crafting,
    gatherings,
    packs: isSpiritStone || isGongde ? [] : packs, // 灵石和功德已收录进 generals，避免重复展示
    generals,
    totalMonstersCount: isSpiritStone || isStorageBagItem ? 0 : totalMonstersCount,
  }
}

/**
 * 格式化概率显示
 */
export function formatDropChance(chance: number): string {
  if (chance >= 1.0) return '100%'
  const percent = chance * 100
  if (percent >= 1.0) {
    return Number.isInteger(percent) ? `${percent}%` : `${percent.toFixed(1)}%`
  }
  if (percent >= 0.1) {
    return `${percent.toFixed(2)}%`
  }
  return `${percent.toFixed(3)}%`
}

/**
 * 格式化数量区间
 */
export function formatQuantityRange(min: number, max: number): string {
  if (min === max) {
    return `× ${min}`
  }
  return `× ${min}~${max}`
}

/**
 * 解析生活技艺显示名称，支持单复数键归一并保持强类型契约
 */
export function resolveTechniqueDisplayName(
  technique: string | null | undefined,
  t: TFunction
): string {
  if (!technique) return t('game.itemSources.craftingAction')
  switch (technique) {
    case 'alchemy':
      return t('insight.technique.alchemy')
    case 'forging':
    case 'crafting':
      return t('insight.technique.forging')
    case 'talisman':
    case 'talismans':
      return t('insight.technique.talisman')
    case 'formation':
    case 'formations':
      return t('insight.technique.formation')
    case 'enhancement':
      return t('insight.technique.enhancement')
    case 'gathering':
      return t('insight.technique.gathering')
    case 'mining':
      return t('insight.technique.mining')
    default:
      return t('game.itemSources.craftingAction')
  }
}

/**
 * 生成紧凑地点摘要文本（用于悬浮副卡只读提示，最多列举前 2 处）
 */
function formatLocationsSummary(locations: readonly ItemSourceLocation[], t: TFunction): string {
  const shown = locations.slice(0, 2).map(loc => loc.nodeName).join(localeListSep())
  if (locations.length <= 2) return shown
  return `${shown} ${t('game.itemSources.moreLocations', { count: locations.length })}`
}

/**
 * 渲染独立来源副气泡内容 (Aside Card Content)
 */
function ItemSourcesAsideContent({
  sources,
}: {
  sources: ItemSourcesResult
}): React.JSX.Element {
  const t = getT()

  return (
    <div className="daohua-source-aside-container">
      {/* 1. 特殊概括渠道（灵石、功德等通用资源） */}
      {sources.generals.length > 0 && (
        <div className="daohua-source-aside-group">
          <div className="daohua-source-aside-group-title">
            <span className="daohua-source-aside-badge daohua-source-aside-badge--gold">
              {t('game.itemSources.categoryGeneral')}
            </span>
          </div>
          <div className="daohua-source-aside-general-list">
            {sources.generals.map((gen, idx) => (
              <div className="daohua-source-aside-general-row" key={idx}>
                <div className="daohua-source-aside-general-head">
                  <span className="daohua-source-aside-tag">{gen.tag}</span>
                  <span className="daohua-source-aside-title-text">{gen.title}</span>
                </div>
                <div className="daohua-source-aside-desc-text">{gen.desc}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. 妖兽掉落渠道 */}
      {sources.monsters.length > 0 && (
        <div className="daohua-source-aside-group">
          <div className="daohua-source-aside-group-title">
            <span className="daohua-source-aside-badge daohua-source-aside-badge--crimson">
              {t('game.itemSources.categoryMonsters')}
            </span>
            <span className="daohua-source-aside-sub-count">
              {sources.totalMonstersCount} {t('game.itemSources.unitMonster')}
            </span>
          </div>
          <div className="daohua-source-aside-item-list">
            {sources.monsters.map((m, idx) => {
              const rankClass =
                m.rank === 'boss'
                  ? 'is-boss'
                  : m.rank === 'elite'
                  ? 'is-elite'
                  : 'is-normal'
              const hasLocations = Boolean(m.locations && m.locations.length > 0)
              return (
                <div
                  className={`daohua-source-aside-row${hasLocations ? ' daohua-source-aside-row--with-loc' : ''}`}
                  key={`${m.enemyId}-${idx}`}
                >
                  <div className="daohua-source-aside-row-main">
                    <div className="daohua-source-aside-row-left">
                      <span className={`daohua-source-aside-name ${rankClass}`}>
                        {m.enemyName}
                      </span>
                      {m.level !== undefined && (
                        <span className="daohua-source-aside-level">Lv.{m.level}</span>
                      )}
                    </div>
                    <div className="daohua-source-aside-row-right">
                      <span className="daohua-source-aside-rate">
                        {formatDropChance(m.dropChance)}
                      </span>
                      <span className="daohua-source-aside-amount">
                        {formatQuantityRange(m.minQuantity, m.maxQuantity)}
                      </span>
                    </div>
                  </div>
                  {hasLocations && m.locations && (
                    <div className="daohua-source-aside-loc-row">
                      {formatLocationsSummary(m.locations, t)}
                    </div>
                  )}
                </div>
              )
            })}
            {sources.totalMonstersCount > sources.monsters.length && (
              <div className="daohua-source-aside-more">
                {t('game.itemSources.moreMonsters', {
                  count: sources.totalMonstersCount - sources.monsters.length,
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 2b. 追忆副本通关独占产出 */}
      {sources.dungeons.length > 0 && (
        <div className="daohua-source-aside-group">
          <div className="daohua-source-aside-group-title">
            <span className="daohua-source-aside-badge daohua-source-aside-badge--gold">
              {t('game.itemSources.categoryDungeon')}
            </span>
          </div>
          <div className="daohua-source-aside-item-list">
            {sources.dungeons.map((d, idx) => {
              const diffMeta = getDungeonDifficultyMeta(d.minDifficulty)
              const modeLabel = t(`combat.dungeon.mode.${diffMeta.mode}`)
              const tierLabel = t(`combat.dungeon.difficulty.${diffMeta.key}`)
              const diffLabel = `${modeLabel} · ${tierLabel}`
              const rateText = d.kind === 'guaranteed'
                ? t('game.itemSources.dungeonGuaranteed')
                : t('game.itemSources.dungeonRareFrom', {
                    difficulty: diffLabel,
                    rate: formatDropChance(d.dropChance),
                  })
              return (
                <div className="daohua-source-aside-row" key={`${d.dungeonId}-${idx}`}>
                  <div className="daohua-source-aside-row-left">
                    <span className="daohua-source-aside-name is-boss">{d.dungeonName}</span>
                  </div>
                  <div className="daohua-source-aside-row-right">
                    <span className="daohua-source-aside-rate">{rateText}</span>
                    <span className="daohua-source-aside-amount">
                      {formatQuantityRange(d.minQuantity, d.maxQuantity)}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 3. 技艺配方制造 */}
      {sources.crafting.length > 0 && (
        <div className="daohua-source-aside-group">
          <div className="daohua-source-aside-group-title">
            <span className="daohua-source-aside-badge daohua-source-aside-badge--qi">
              {t('game.itemSources.categoryCrafting')}
            </span>
          </div>
          <div className="daohua-source-aside-item-list">
            {sources.crafting.map((c, idx) => {
              const techLabel = resolveTechniqueDisplayName(c.technique, t)
              const isDisassemble = c.actionId === DISASSEMBLE_ACTION_ID && Boolean(c.inputs?.length)
              const srcInputId = isDisassemble ? c.inputs![0].itemId : null
              const srcItemDef = srcInputId ? (cachedItemsRef ?? EMPTY_ITEMS).find(it => it.itemId === srcInputId) : undefined
              const srcEqDef = srcInputId ? (cachedEquipmentRef ?? EMPTY_EQUIPMENT).find(eq => eq.equipmentId === srcInputId) : undefined
              const srcItemName = srcInputId
                ? resolveAssetName(t, srcInputId, srcItemDef?.name, srcEqDef?.name)
                : null
              return (
                <div className="daohua-source-aside-row" key={`${c.actionId}-${srcInputId ?? idx}`}>
                  <div className="daohua-source-aside-row-left">
                    {srcInputId && srcItemName ? (
                      <>
                        <ItemIcon itemId={srcInputId} name={srcItemName} size={18} />
                        <span className="daohua-source-aside-name">{srcItemName}</span>
                      </>
                    ) : (
                      <span className="daohua-source-aside-name">{c.actionName}</span>
                    )}
                    <span className="daohua-source-aside-meta">
                      {srcInputId ? c.actionName : techLabel}
                      {c.level
                        ? c.realmOnlyUnlock
                          ? ` · ${t('common.itemCodex.realmLevelReq', { level: c.level })}`
                          : ` Lv.${c.level}`
                        : ''}
                    </span>
                  </div>
                  <div className="daohua-source-aside-row-right">
                    <span className="daohua-source-aside-amount">
                      × {c.amount || 1}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 4. 天地采伐探索 */}
      {sources.gatherings.length > 0 && (
        <div className="daohua-source-aside-group">
          <div className="daohua-source-aside-group-title">
            <span className="daohua-source-aside-badge daohua-source-aside-badge--emerald">
              {t('game.itemSources.categoryGathering')}
            </span>
          </div>
          <div className="daohua-source-aside-item-list">
            {sources.gatherings.map((g, idx) => {
              const hasLocations = Boolean(g.locations && g.locations.length > 0)
              return (
                <div
                  className={`daohua-source-aside-row${hasLocations ? ' daohua-source-aside-row--with-loc' : ''}`}
                  key={`${g.actionId}-${idx}`}
                >
                  <div className="daohua-source-aside-row-main">
                    <div className="daohua-source-aside-row-left">
                      <span className="daohua-source-aside-name">{g.actionName}</span>
                    </div>
                    <div className="daohua-source-aside-row-right">
                      <span className="daohua-source-aside-amount">
                        × {g.amount || 1}
                      </span>
                    </div>
                  </div>
                  {hasLocations && g.locations && (
                    <div className="daohua-source-aside-loc-row">
                      {formatLocationsSummary(g.locations, t)}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* 5. 储物袋/福袋开启 */}
      {sources.packs.length > 0 && (
        <div className="daohua-source-aside-group">
          <div className="daohua-source-aside-group-title">
            <span className="daohua-source-aside-badge daohua-source-aside-badge--amber">
              {t('game.itemSources.categoryPacks')}
            </span>
          </div>
          <div className="daohua-source-aside-item-list">
            {sources.packs.map((p, idx) => (
              <div className="daohua-source-aside-row" key={`${p.packItemId}-${idx}`}>
                <div className="daohua-source-aside-row-left">
                  <ItemIcon itemId={p.packItemId} name={p.packName} size={18} />
                  <span className="daohua-source-aside-name">{p.packName}</span>
                </div>
                <div className="daohua-source-aside-row-right">
                  <span className="daohua-source-aside-rate">{p.chanceText}</span>
                  <span className="daohua-source-aside-amount">
                    {p.quantityText.startsWith('×') ? p.quantityText : `× ${p.quantityText}`}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/**
 * 生成「获取途径」独立副卡片 (Aside Card)
 *
 * 若该物品没有任何探明的产出来源，返回 null（不渲染空卡片）；
 * 若有产出来源，构造带修仙微光胶囊与结构化排版的 Aside Card。
 */
export function resolveItemSourcesAsideCard(
  itemId: string,
  _itemDef?: ItemDefinition,
  _eqDef?: CombatEquipmentDefinition
): FloatingAsideCard | null {
  const sources = resolveItemSources(itemId)

  const hasAnySources =
    sources.generals.length > 0 ||
    sources.monsters.length > 0 ||
    sources.dungeons.length > 0 ||
    sources.crafting.length > 0 ||
    sources.gatherings.length > 0 ||
    sources.packs.length > 0

  if (!hasAnySources) {
    return null
  }

  const t = getT()

  // 计算渠道总数
  let routeCount = 0
  if (sources.generals.length > 0) routeCount += sources.generals.length
  if (sources.monsters.length > 0) routeCount += 1
  if (sources.dungeons.length > 0) routeCount += sources.dungeons.length
  if (sources.crafting.length > 0) routeCount += sources.crafting.length
  if (sources.gatherings.length > 0) routeCount += sources.gatherings.length
  if (sources.packs.length > 0) routeCount += sources.packs.length

  return {
    id: `aside-item-sources-${itemId}`,
    mark: t('game.itemSources.mark'),
    title: t('game.itemSources.title'),
    subtitle: t('game.itemSources.routesCount', { count: routeCount }),
    tone: 'jade',
    content: <ItemSourcesAsideContent sources={sources} />,
  }
}
