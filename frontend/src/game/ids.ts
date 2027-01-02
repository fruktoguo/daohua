import { isFabao } from './fabaoAssets'
import { getT, hasTranslation, type TFunction } from '../i18n'
import { calculateAbilityLevelAndProgress, ENHANCE_ACTION_ID, ENHANCE_MAX_LEVEL } from './combatConstants'
import { isDefaultDongfuResidenceLabel, isDefaultZongmenResidenceLabel, isExternalLocaleActive, readableEntityName, resolveAssetName, resolveEntityName, resolveLocalizedEntityName } from './entityNames'
import type { ActionDefinition, ActionType, AutoUseBarType, CombatAbilitySlot, CombatantDefinition, CombatEncounterDefinition, CombatEquipmentDefinition, EquippedItem, InventoryItem, ItemDefinition, MarketItemStats, QueueEntry, WorldMapDefinition, WorldNodeDefinition, WorldState } from './types'

/**
 * 游戏四大核心行动类型数组（修炼、探索、炼丹、战斗）
 */
export const ACTION_TYPES: readonly ActionType[] = ['cultivation', 'exploration', 'alchemy', 'combat', 'enhancement']

// 行动定义只保留纯数据核心：显示文本统一走 i18n（game.action.<id>.*），
// 由 resolveActionDefinition 在渲染期按当前语言解析，避免数据表内重复存放文案。
/**
 * 行动定义纯数据核心（不包含多语言展示文案）
 */
export type ActionDefinitionCore = Omit<ActionDefinition, 'name' | 'description'>

/**
 * 静态兜底行动核心定义列表
 */
const ACTION_DEFINITION_CORES: readonly ActionDefinitionCore[] = [
  // 修炼
  {
    id: 'cultivation.draw-qi', type: 'cultivation', durationSeconds: 10, yields: [
      { kind: 'experience', per: 'repeat', amount: 10 },
      { kind: 'mana', per: 'repeat', amount: 10 },
      { kind: 'rootexp', per: 'repeat', amount: 5, aspect: 'meridians' },
      { kind: 'rootexp', per: 'repeat', amount: 5, aspect: 'bone' },
    ],
  },
  {
    id: 'cultivation.ningqi-guiyuan', type: 'cultivation', level: 9, durationSeconds: 10, yields: [
      { kind: 'experience', per: 'repeat', amount: 30 },
      { kind: 'mana', per: 'repeat', amount: 40 },
      { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'meridians' },
      { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'bone' },
    ],
  },
  {
    id: 'cultivation.lianjing-huaqi', type: 'cultivation', level: 18, durationSeconds: 10, yields: [
      { kind: 'experience', per: 'repeat', amount: 130 },
      { kind: 'mana', per: 'repeat', amount: 100 },
      { kind: 'rootexp', per: 'repeat', amount: 65, aspect: 'meridians' },
      { kind: 'rootexp', per: 'repeat', amount: 65, aspect: 'bone' },
    ],
  },
  {
    id: 'cultivation.zhenyuan-huaye', type: 'cultivation', level: 30, durationSeconds: 10, yields: [
      { kind: 'experience', per: 'repeat', amount: 600 },
      { kind: 'mana', per: 'repeat', amount: 500 },
      { kind: 'rootexp', per: 'repeat', amount: 300, aspect: 'meridians' },
      { kind: 'rootexp', per: 'repeat', amount: 300, aspect: 'bone' },
    ],
  },
  {
    id: 'cultivation.jiuzhuan-ningdan', type: 'cultivation', level: 42, durationSeconds: 10, yields: [
      { kind: 'experience', per: 'repeat', amount: 2000 },
      { kind: 'mana', per: 'repeat', amount: 1500 },
      { kind: 'rootexp', per: 'repeat', amount: 1000, aspect: 'meridians' },
      { kind: 'rootexp', per: 'repeat', amount: 1000, aspect: 'bone' },
    ],
  },

  // 采集
  { id: 'explore.gather-ningxue-grass', type: 'exploration', durationSeconds: 8, yields: [{ kind: 'item', per: 'repeat', id: 'item.ningxue-grass', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 8, aspect: 'agility' }] },
  { id: 'explore.chop-peach-wood', type: 'exploration', durationSeconds: 6, yields: [{ kind: 'item', per: 'repeat', id: 'item.peach-wood', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 6, aspect: 'agility' }] },
  { id: 'explore.mine-dark-iron', type: 'exploration', durationSeconds: 6, yields: [{ kind: 'item', per: 'repeat', id: 'item.dark-iron', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 3, percentage: 50, aspect: 'attack' }, { kind: 'rootexp', per: 'repeat', amount: 3, percentage: 50, aspect: 'stamina' }] },
  { id: 'explore.collect-morning-dew', type: 'exploration', level: 1, durationSeconds: 6, yields: [{ kind: 'item', per: 'repeat', id: 'item.morning-dew', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 6, aspect: 'agility' }] },
  { id: 'explore.gather-banling-flower', type: 'exploration', level: 18, durationSeconds: 8, yields: [{ kind: 'item', per: 'repeat', id: 'item.banling-flower', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 107, aspect: 'agility' }] },
  { id: 'explore.chop-yinlingsong', type: 'exploration', level: 18, durationSeconds: 8, yields: [{ kind: 'item', per: 'repeat', id: 'item.yinlingsong-wood', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 107, aspect: 'agility' }] },
  { id: 'explore.mine-crimson-copper', type: 'exploration', level: 18, durationSeconds: 8, yields: [{ kind: 'item', per: 'repeat', id: 'item.crimson-copper', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 54, percentage: 50, aspect: 'attack' }, { kind: 'rootexp', per: 'repeat', amount: 53, percentage: 50, aspect: 'stamina' }] },

  // 赶路
  { id: 'world.travel', type: 'exploration', durationSeconds: 1, executionKind: 'travel', hiddenFromCatalog: true, yields: [{ kind: 'rootexp', per: 'second', amount: 1, aspect: 'agility' }] },

  // 炼丹
  { id: 'alchemy.refine-qi-pill', type: 'alchemy', durationSeconds: 12, inputs: { 'item.ningxue-grass': 3, 'item.morning-dew': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.qi-gathering-pill', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 12, aspect: 'consciousness' }] },
  { id: 'alchemy.refine-zhixue-powder', type: 'alchemy', durationSeconds: 10, inputs: { 'item.ningxue-grass': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.zhixue-powder', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'alchemy.refine-shunqi-pill', type: 'alchemy', durationSeconds: 10, inputs: { 'item.herb-essence': 1, 'item.morning-dew': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.shunqi-pill', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'alchemy.refine-tongmai-pill', type: 'alchemy', durationSeconds: 20, inputs: { 'item.banling-essence': 1, 'item.banling-flower': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.tongmai-pill', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },

  // 精炼加工
  { id: 'craft.refine-iron', type: 'alchemy', level: 1, durationSeconds: 10, inputs: { 'item.dark-iron': 3 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.refined-iron', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'craft.refine-peach-wood-crystal', type: 'alchemy', level: 1, durationSeconds: 10, inputs: { 'item.peach-wood': 3 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.peach-wood-crystal', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'craft.extract-herb-essence', type: 'alchemy', level: 1, durationSeconds: 10, inputs: { 'item.ningxue-grass': 2, 'item.morning-dew': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.herb-essence', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'craft.refine-copper', type: 'alchemy', level: 18, durationSeconds: 15, inputs: { 'item.crimson-copper': 3 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.refined-copper', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 200, aspect: 'consciousness' }] },
  { id: 'craft.refine-spirit-pine-crystal', type: 'alchemy', level: 18, durationSeconds: 15, inputs: { 'item.yinlingsong-wood': 3 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.spirit-pine-crystal', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 200, aspect: 'consciousness' }] },
  { id: 'craft.extract-banling-essence', type: 'alchemy', level: 18, durationSeconds: 15, inputs: { 'item.banling-flower': 2, 'item.morning-dew': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.banling-essence', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 200, aspect: 'consciousness' }] },

  // 讨伐战斗
  { id: 'combat.hunt-qi-beast', type: 'combat', level: 1, durationSeconds: 0, executionKind: 'combat-encounter', combatEncounterId: 'encounter.twilight-pass' },
  { id: 'combat.hunt-trail-beast', type: 'combat', level: 9, durationSeconds: 0, executionKind: 'combat-encounter', combatEncounterId: 'encounter.boundary-pass' },
  { id: 'combat.sweep-twilight-valley', type: 'combat', level: 18, durationSeconds: 0, executionKind: 'combat-encounter', combatEncounterId: 'encounter.twilight-valley' },
  { id: 'combat.sweep-wumeng-marsh', type: 'combat', level: 24, durationSeconds: 0, executionKind: 'combat-encounter', combatEncounterId: 'encounter.sword-abyss' },
  { id: 'combat.sweep-cangwu-ruins', type: 'combat', level: 34, durationSeconds: 0, executionKind: 'combat-encounter', combatEncounterId: 'encounter.tianshu-terrace' },

  // 锻造装备 (等阶1)
  { id: 'forge.qingfeng-sword', type: 'alchemy', durationSeconds: 15, inputs: { 'item.refined-iron': 7, 'item.beast-bone': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.qingfeng-sword', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.pishan-blade', type: 'alchemy', durationSeconds: 15, inputs: { 'item.refined-iron': 7, 'item.beast-bone': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.pishan-blade', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.shufa-scarf', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.shufa-scarf', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.baina-armor', type: 'alchemy', durationSeconds: 15, inputs: { 'item.refined-iron': 7, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.baina-armor', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.zhakou-pants', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.zhakou-pants', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.jinfeng-scarf', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.jinfeng-scarf', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.qingpi-armor', type: 'alchemy', durationSeconds: 15, inputs: { 'item.refined-iron': 7, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.qingpi-armor', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.jixing-pants', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.jixing-pants', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.fan-tie-dart', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-bone': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.fan-tie-dart', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.tiepi-guard', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tiepi-guard', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.shouya-pendant', type: 'alchemy', durationSeconds: 10, inputs: { 'item.refined-iron': 5, 'item.beast-bone': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.shouya-pendant', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.jiujie-staff', type: 'alchemy', durationSeconds: 15, inputs: { 'item.peach-wood-crystal': 7, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.jiujie-staff', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.suxin-zither', type: 'alchemy', durationSeconds: 15, inputs: { 'item.peach-wood-crystal': 7, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.suxin-zither', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.hunyuan-scarf', type: 'alchemy', durationSeconds: 10, inputs: { 'item.peach-wood-crystal': 5, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.hunyuan-scarf', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.suma-robe', type: 'alchemy', durationSeconds: 15, inputs: { 'item.peach-wood-crystal': 7, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.suma-robe', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.xingqi-pants', type: 'alchemy', durationSeconds: 10, inputs: { 'item.peach-wood-crystal': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.xingqi-pants', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.qingmu-bead', type: 'alchemy', durationSeconds: 10, inputs: { 'item.peach-wood-crystal': 5, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.qingmu-bead', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.ganlu-flask', type: 'alchemy', durationSeconds: 10, inputs: { 'item.peach-wood-crystal': 5, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.ganlu-flask', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.taomu-talisman', type: 'alchemy', durationSeconds: 10, inputs: { 'item.peach-wood-crystal': 5, 'item.beast-bone': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.taomu-talisman', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },

  // 锻造装备 (等阶2)
  { id: 'forge.pogang-sword', type: 'alchemy', durationSeconds: 25, inputs: { 'item.refined-copper': 7, 'item.beast-fang': 1, 'equipment.qingfeng-sword': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.pogang-sword', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.zhansha-blade', type: 'alchemy', durationSeconds: 25, inputs: { 'item.refined-copper': 7, 'item.beast-fang': 1, 'equipment.pishan-blade': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.zhansha-blade', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.chijin-helmet', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.shufa-scarf': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.chijin-helmet', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.yulin-armor', type: 'alchemy', durationSeconds: 25, inputs: { 'item.refined-copper': 7, 'item.beast-fang': 1, 'equipment.baina-armor': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.yulin-armor', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.tazhen-greaves', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.zhakou-pants': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tazhen-greaves', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.zhanfeng-scarf', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.jinfeng-scarf': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.zhanfeng-scarf', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.liegang-armor', type: 'alchemy', durationSeconds: 25, inputs: { 'item.refined-copper': 7, 'item.beast-fang': 1, 'equipment.qingpi-armor': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.liegang-armor', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.tafeng-pants', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.jixing-pants': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tafeng-pants', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.xuantie-dart', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.fan-tie-dart': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.xuantie-dart', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.xuanjia-guard', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.tiepi-guard': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.xuanjia-guard', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.chiwen-ring', type: 'alchemy', durationSeconds: 20, inputs: { 'item.refined-copper': 5, 'item.beast-fang': 1, 'equipment.shouya-pendant': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.chiwen-ring', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.chaoyuan-staff', type: 'alchemy', durationSeconds: 25, inputs: { 'item.spirit-pine-crystal': 7, 'item.soul-talisman': 1, 'equipment.jiujie-staff': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.chaoyuan-staff', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.songfeng-zither', type: 'alchemy', durationSeconds: 25, inputs: { 'item.spirit-pine-crystal': 7, 'item.soul-talisman': 1, 'equipment.suxin-zither': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.songfeng-zither', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.ziwu-crown', type: 'alchemy', durationSeconds: 20, inputs: { 'item.spirit-pine-crystal': 5, 'item.soul-talisman': 1, 'equipment.hunyuan-scarf': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.ziwu-crown', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.pichen-shirt', type: 'alchemy', durationSeconds: 25, inputs: { 'item.spirit-pine-crystal': 7, 'item.fire-feather': 1, 'equipment.suma-robe': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.pichen-shirt', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 334, aspect: 'consciousness' }] },
  { id: 'forge.liuyun-skirt', type: 'alchemy', durationSeconds: 20, inputs: { 'item.spirit-pine-crystal': 5, 'item.fire-feather': 1, 'equipment.xingqi-pants': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.liuyun-skirt', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.yaoling-bead', type: 'alchemy', durationSeconds: 20, inputs: { 'item.spirit-pine-crystal': 5, 'item.soul-talisman': 1, 'equipment.qingmu-bead': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.yaoling-bead', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.huichun-bell', type: 'alchemy', durationSeconds: 20, inputs: { 'item.spirit-pine-crystal': 5, 'item.fire-feather': 1, 'equipment.ganlu-flask': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.huichun-bell', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.juling-pendant', type: 'alchemy', durationSeconds: 20, inputs: { 'item.spirit-pine-crystal': 5, 'item.soul-talisman': 1, 'equipment.taomu-talisman': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.juling-pendant', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },

  // 技艺工具锻造（炼器技艺，产出 tool-* 专属槽位装备）
  { id: 'forge.tool-herb-hoe', type: 'alchemy', technique: 'forging', durationSeconds: 10, inputs: { 'item.refined-iron': 1, 'item.peach-wood': 4 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-herb-hoe', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.tool-prospect-compass', type: 'alchemy', technique: 'forging', durationSeconds: 15, inputs: { 'item.refined-iron': 2, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-prospect-compass', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.tool-flame-ding', type: 'alchemy', technique: 'forging', durationSeconds: 15, inputs: { 'item.refined-iron': 2, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-flame-ding', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.tool-forge-hammer', type: 'alchemy', technique: 'forging', durationSeconds: 15, inputs: { 'item.refined-iron': 2, 'item.beast-bone': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-forge-hammer', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.tool-talisman-brush', type: 'alchemy', technique: 'forging', durationSeconds: 10, inputs: { 'item.peach-wood': 5, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-talisman-brush', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 10, aspect: 'consciousness' }] },
  { id: 'forge.tool-formation-flag', type: 'alchemy', technique: 'forging', durationSeconds: 15, inputs: { 'item.peach-wood': 4, 'item.peach-wood-crystal': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-formation-flag', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 15, aspect: 'consciousness' }] },
  { id: 'forge.tool-quench-anvil', type: 'alchemy', technique: 'forging', durationSeconds: 20, inputs: { 'item.refined-iron': 2, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-quench-anvil', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 20, aspect: 'consciousness' }] },
  { id: 'forge.tool-pine-hoe', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 13, inputs: { 'equipment.tool-herb-hoe': 2, 'item.refined-copper': 2, 'item.spirit-pine-crystal': 2, 'item.banling-flower': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-pine-hoe', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 173, aspect: 'consciousness' }] },
  { id: 'forge.tool-copper-pick', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 20, inputs: { 'equipment.tool-prospect-compass': 2, 'item.refined-copper': 4, 'item.beast-fang': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-copper-pick', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.tool-copper-ding', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 20, inputs: { 'equipment.tool-flame-ding': 2, 'item.refined-copper': 4, 'item.fire-feather': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-copper-ding', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.tool-copper-tongs', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 20, inputs: { 'equipment.tool-forge-hammer': 2, 'item.refined-copper': 4, 'item.beast-fang': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-copper-tongs', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.tool-pine-brush', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 13, inputs: { 'equipment.tool-talisman-brush': 2, 'item.spirit-pine-crystal': 4, 'item.soul-talisman': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-pine-brush', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 173, aspect: 'consciousness' }] },
  { id: 'forge.tool-pine-flag', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 20, inputs: { 'equipment.tool-formation-flag': 2, 'item.spirit-pine-crystal': 4, 'item.fire-feather': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-pine-flag', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 267, aspect: 'consciousness' }] },
  { id: 'forge.tool-copper-hammer', type: 'alchemy', technique: 'forging', level: 18, durationSeconds: 26, inputs: { 'equipment.tool-quench-anvil': 2, 'item.refined-copper': 4, 'item.soul-talisman': 2 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-copper-hammer', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 347, aspect: 'consciousness' }] },
  { id: 'forge.tool-jade-spade', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 16, inputs: { 'equipment.tool-pine-hoe': 2, 'item.spirit-pine-crystal': 8, 'item.banling-essence': 4, 'item.refined-copper': 4 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-jade-spade', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 952, aspect: 'consciousness' }] },
  { id: 'forge.tool-xuanjing-pick', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 24, inputs: { 'equipment.tool-copper-pick': 2, 'item.refined-copper': 10, 'item.spirit-pine-crystal': 4, 'item.beast-fang': 8 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-xuanjing-pick', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 1428, aspect: 'consciousness' }] },
  { id: 'forge.tool-xuanyan-furnace', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 24, inputs: { 'equipment.tool-copper-ding': 2, 'item.refined-copper': 10, 'item.banling-essence': 4, 'item.fire-feather': 8 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-xuanyan-furnace', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 1428, aspect: 'consciousness' }] },
  { id: 'forge.tool-zhenyue-tongs', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 24, inputs: { 'equipment.tool-copper-tongs': 2, 'item.refined-copper': 10, 'item.refined-iron': 10, 'item.beast-fang': 8 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-zhenyue-tongs', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 1428, aspect: 'consciousness' }] },
  { id: 'forge.tool-zihao-brush', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 16, inputs: { 'equipment.tool-pine-brush': 2, 'item.spirit-pine-crystal': 10, 'item.fire-feather': 6, 'item.soul-talisman': 8 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-zihao-brush', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 952, aspect: 'consciousness' }] },
  { id: 'forge.tool-jiugong-flag', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 24, inputs: { 'equipment.tool-pine-flag': 2, 'item.spirit-pine-crystal': 10, 'item.refined-copper': 4, 'item.soul-talisman': 8 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-jiugong-flag', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 1428, aspect: 'consciousness' }] },
  { id: 'forge.tool-zhenling-hammer', type: 'alchemy', technique: 'forging', level: 30, durationSeconds: 32, inputs: { 'equipment.tool-copper-hammer': 2, 'item.refined-copper': 10, 'item.spirit-pine-crystal': 6, 'item.soul-talisman': 8 }, yields: [{ kind: 'item', per: 'repeat', id: 'equipment.tool-zhenling-hammer', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 1904, aspect: 'consciousness' }] },

  // 符箓绘制（符箓技艺）
  { id: 'talisman.shenxing-talisman', type: 'alchemy', technique: 'talisman', level: 6, durationSeconds: 20, inputs: { 'item.peach-wood-crystal': 2, 'item.morning-dew': 1, 'item.beast-hide': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.shenxing-talisman', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 46, aspect: 'consciousness' }] },
  { id: 'talisman.dingshen-talisman', type: 'alchemy', technique: 'talisman', level: 10, durationSeconds: 20, inputs: { 'item.peach-wood-crystal': 2, 'item.broken-spirit-core': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.dingshen-talisman', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 80, aspect: 'consciousness' }] },
  { id: 'talisman.jian-talisman', type: 'alchemy', technique: 'talisman', level: 1, durationSeconds: 20, inputs: { 'item.refined-iron': 3 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.jian-talisman', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 20, aspect: 'consciousness' }] },
  { id: 'talisman.nuyan-talisman', type: 'alchemy', technique: 'talisman', level: 18, durationSeconds: 26, inputs: { 'item.spirit-pine-crystal': 2, 'item.banling-essence': 1, 'item.fire-feather': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.nuyan-talisman', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 347, aspect: 'consciousness' }] },
  { id: 'talisman.yinshen-talisman', type: 'alchemy', technique: 'talisman', level: 20, durationSeconds: 26, inputs: { 'item.spirit-pine-crystal': 2, 'item.banling-essence': 1, 'item.soul-talisman': 1 }, yields: [{ kind: 'item', per: 'repeat', id: 'item.yinshen-talisman', amount: 1 }, { kind: 'rootexp', per: 'repeat', amount: 486, aspect: 'consciousness' }] },
]

/** 静态兜底行动的 ID 索引（服务端目录未到达前供 resolveActionDefinition 查询） */
const ACTION_CORE_MAP = new Map<string, ActionDefinitionCore>(ACTION_DEFINITION_CORES.map(c => [c.id, c]))

/** 动态配表行动字典缓存（在服务端目录拉取后注册） */
const dynamicActionsMap = new Map<string, ActionDefinition>()

/**
 * 注册从服务端 Catalog 拉取的动态行动定义
 */
export function registerCatalogActions(actions: readonly ActionDefinition[]): void {
  // 服务端下发完整行动集合。热更删除的行动不能继续命中上次登记的定义。
  dynamicActionsMap.clear()
  for (const action of actions) {
    dynamicActionsMap.set(action.id, action)
  }
}

let cachedActionsRef: ReadonlyArray<ActionDefinition> | null = null
let cachedActionMap: Map<string, ActionDefinition> = new Map()

/**
 * 获取行动目录的 O(1) 字典映射（基于数组引用的快照级缓存）
 */
export function getActionMap<T extends ActionDefinition>(actions: readonly T[]): Map<string, T> {
  if (actions === cachedActionsRef) return cachedActionMap as Map<string, T>
  cachedActionsRef = actions
  const map = new Map<string, T>()
  for (const action of actions) {
    map.set(action.id, action)
  }
  cachedActionMap = map as Map<string, ActionDefinition>
  return map
}

/**
 * 在行动目录中 O(1) 高效查找行动定义
 */
export function findActionInCatalog(actions: readonly ActionDefinition[], actionId: string): ActionDefinition | undefined {
  return getActionMap(actions).get(actionId)
}

/**
 * 解析单个行动的完整定义（注入当前语言的名称和描述）
 * 优先级：
 * 1. 动态 catalog actions (结合当前 i18n 覆盖或配表名)
 * 2. 静态 ACTION_CORE_MAP 兜底 (结合当前 i18n)
 * 3. 仅通过 i18n 键兜底构建
 * @param id 行动唯一标识符
 */
export function resolveActionDefinition(id: string): ActionDefinition | undefined {
  const t = getT()
  const nameKey = `game.action.${id}.name`
  const descKey = `game.action.${id}.description`
  const translatedName = t(nameKey)
  const translatedDesc = t(descKey)
  const localizedName = readableEntityName(id, translatedName)
  const hasI18nDesc = translatedDesc !== descKey

  const dynamic = dynamicActionsMap.get(id)
  if (dynamic) {
    return {
      ...dynamic,
      name: resolveEntityName(t, 'action', id, localizedName, dynamic.name),
      description: hasI18nDesc ? translatedDesc : (dynamic.description || ''),
    }
  }

  const core = ACTION_CORE_MAP.get(id)
  if (core) {
    return {
      ...core,
      name: resolveEntityName(t, 'action', id, localizedName),
      description: hasI18nDesc ? translatedDesc : '',
    }
  }

  if (localizedName) {
    return {
      id,
      name: localizedName,
      description: hasI18nDesc ? translatedDesc : '',
      type: 'cultivation',
      durationSeconds: 0,
    }
  }

  return undefined
}

// 离线兜底目录：仅在服务端目录尚未到达时展示；语言取模块加载时的当前语言，
// 服务端目录到达后即被整体替换。
/**
 * 解析全部离线兜底行动定义
 */
export function resolveActionDefinitions(): ActionDefinition[] {
  return ACTION_DEFINITION_CORES.map(core => resolveActionDefinition(core.id)!)
}

/**
 * 将修士/物品等级 (Level) 逆向反推为等阶 (Tier, 1~8)
 * 1 级 -> 等阶 1, 18 级 -> 等阶 2, 30 级 -> 等阶 3, 每 12 级升一阶
 */
export function convertLevelToTier(level = 1): number {
  if (level <= 1) return 1
  return Math.max(1, Math.min(8, Math.floor((level - 18) / 12) + 2))
}

/**
 * 解析目录物品/装备的自身显式等级（与服务端 CraftingRecipeRules.ResolveItemLevel 同口径）：
 * 装备显式 level 优先于物品显式 level，均缺省时回退 1 级。
 */
export function resolveCatalogItemLevel(
  equipmentDefinition?: { level?: number | null } | null,
  itemDefinition?: { level?: number | null } | null,
): number {
  const eqLevel = equipmentDefinition?.level
  if (typeof eqLevel === 'number' && eqLevel > 0) return eqLevel
  const itemLevel = itemDefinition?.level
  if (typeof itemLevel === 'number' && itemLevel > 0) return itemLevel
  return 1
}

let cachedItemsRef: ReadonlyArray<{ itemId: string }> | null = null
let cachedItemMap: Map<string, { itemId: string }> = new Map()

/**
 * 获取物品目录的 O(1) 字典映射（基于数组引用的快照级缓存）
 */
export function getItemMap<T extends { itemId: string }>(items: readonly T[]): Map<string, T> {
  if (items === cachedItemsRef) return cachedItemMap as Map<string, T>
  cachedItemsRef = items
  const map = new Map<string, T>()
  for (const item of items) {
    map.set(item.itemId, item)
  }
  cachedItemMap = map as Map<string, { itemId: string }>
  return map
}

let cachedEquipmentRef: ReadonlyArray<{ equipmentId: string }> | null = null
let cachedEquipmentMap: Map<string, { equipmentId: string }> = new Map()

/**
 * 获取装备目录的 O(1) 字典映射（基于数组引用的快照级缓存）
 */
export function getEquipmentMap<T extends { equipmentId: string }>(equipment: readonly T[]): Map<string, T> {
  if (equipment === cachedEquipmentRef) return cachedEquipmentMap as Map<string, T>
  cachedEquipmentRef = equipment
  const map = new Map<string, T>()
  for (const eq of equipment) {
    map.set(eq.equipmentId, eq)
  }
  cachedEquipmentMap = map as Map<string, { equipmentId: string }>
  return map
}

let cachedAbilitiesRef: ReadonlyArray<{ abilityId: string }> | null = null
let cachedAbilityMap: Map<string, { abilityId: string }> = new Map()

/**
 * 获取功法技能目录的 O(1) 字典映射（基于数组引用的快照级缓存）
 */
export function getAbilityMap<T extends { abilityId: string }>(abilities: readonly T[]): Map<string, T> {
  if (abilities === cachedAbilitiesRef) return cachedAbilityMap as Map<string, T>
  cachedAbilitiesRef = abilities
  const map = new Map<string, T>()
  for (const ab of abilities) {
    map.set(ab.abilityId, ab)
  }
  cachedAbilityMap = map as Map<string, { abilityId: string }>
  return map
}

let cachedEncountersRef: ReadonlyArray<{ encounterId: string; enemy?: { enemyId: string } }> | null = null
let cachedEncounterMap: Map<string, { encounterId: string; enemy?: { enemyId: string } }> = new Map()

/**
 * 获取战斗遭遇目录的 O(1) 字典映射（支持 encounterId 与 enemy.enemyId 双向索引）
 */
export function getEncounterMap<T extends { encounterId: string; enemy?: { enemyId: string } }>(encounters: readonly T[]): Map<string, T> {
  if (encounters === cachedEncountersRef) return cachedEncounterMap as Map<string, T>
  cachedEncountersRef = encounters
  const map = new Map<string, T>()
  for (const enc of encounters) {
    map.set(enc.encounterId, enc)
    if (enc.enemy?.enemyId) {
      map.set(enc.enemy.enemyId, enc)
    }
  }
  cachedEncounterMap = map as Map<string, { encounterId: string; enemy?: { enemyId: string } }>
  return map
}

/**
 * 在物品目录中 O(1) 高效查找物品定义
 */
export function findItemInCatalog<T extends { itemId: string }>(items: readonly T[], itemId: string): T | undefined {
  return getItemMap(items).get(itemId)
}

/**
 * 在装备目录中 O(1) 高效查找装备定义
 */
export function findEquipmentInCatalog<T extends { equipmentId: string }>(equipment: readonly T[], equipmentId: string): T | undefined {
  return getEquipmentMap(equipment).get(equipmentId)
}

/**
 * 在功法目录中 O(1) 高效查找技能定义
 */
export function findAbilityInCatalog<T extends { abilityId: string }>(abilities: readonly T[], abilityId: string): T | undefined {
  return getAbilityMap(abilities).get(abilityId)
}

/**
 * 资源标识 → 展示名字统一口径（物品 / 装备 / 静态词条三级回退）。
 *
 * 行动消耗与产出、图鉴配方、掉落明细等场合的标识既可能是 `item.*` 也可能是
 * `equipment.*`（如锻造升级链把成品装备作为输入）。只查物品目录会让装备条目
 * 直接落到原始标识上，界面因此显示 `equipment.xxx`。统一走本函数后：
 * 物品目录命中 → 装备目录命中 → 内置词条 → 分类兜底。
 */
export function resolveAssetLabel(
  id: string,
  items: readonly { itemId: string; name?: string | null }[] = [],
  equipment: readonly { equipmentId: string; name?: string | null }[] = [],
): string {
  return resolveAssetName(getT(), id, findItemInCatalog(items, id)?.name, findEquipmentInCatalog(equipment, id)?.name)
}

/**
 * 储物袋展示分组键：重要（货币与特殊物品）、消耗品、装备法宝、功法、材料
 */
export type InventoryGroupKey = 'important' | 'consumable' | 'equipment' | 'manual' | 'material'

/** 储物袋分组固定展示顺序（空组不渲染） */
export const INVENTORY_GROUP_ORDER: readonly InventoryGroupKey[] = ['important', 'consumable', 'equipment', 'manual', 'material']

export const UNIVERSAL_FRAGMENT_ID = 'item.universal-fragment'

/**
 * 判定背包物品所属的展示分组。
 * 依据物品目录 kind/category 键与装备目录命中（InventoryItem.subCategory 是二级细分键，不作一级分组依据）；
 * 目录未覆盖时按 itemId 前缀兜底，仍无法识别归入材料组。
 */
export function resolveInventoryGroup(
  itemId: string,
  items: readonly { itemId: string; kind?: string; category?: string }[],
  equipment: readonly { equipmentId: string }[],
): InventoryGroupKey {
  if (isFabao(itemId) || itemId.startsWith('equipment.') || findEquipmentInCatalog(equipment, itemId) !== undefined) return 'equipment'
  if (itemId === UNIVERSAL_FRAGMENT_ID || itemId.startsWith('item.tome.') || itemId.startsWith('item.fragment.')) return 'manual'
  if (itemId.startsWith('currency.') || itemId === 'item.awakening-stone' || itemId === 'item.awakening-stone-choice' || itemId === 'item.monthly-card' || itemId === 'item.mingshi' || itemId.startsWith('item.storage-bag')) return 'important'
  const definition = findItemInCatalog(items, itemId)
  if (!definition) return 'material'
  if (definition.category === 'manual') return 'manual'
  if (definition.kind === 'equipment' || definition.category === 'equipment') return 'equipment'
  if (definition.kind === 'currency' || definition.kind === 'resource'
    || definition.category === 'currency' || definition.category === 'chest'
    || definition.category === 'special' || definition.kind === 'special') return 'important'
  if (definition.kind === 'consumable') return 'consumable'
  return 'material'
}

/**
 * 功法已参悟等级：由功法经验表按逐段取整后的累计门槛反推，与服务端 AbilityExpCurve 同式；
 * 未习得或无经验记录按 1 级计。
 */
export function learnedAbilityLevel(
  abilityExperiences: Readonly<Record<string, number>> | undefined,
  abilityId: string,
): number {
  return calculateAbilityLevelAndProgress(abilityExperiences?.[abilityId] ?? 0).level
}

/** 0 号是内功位；只对新放入前两个术法位的无冷却功法提示。 */
export function earlyNoCooldownAbility(
  abilities: readonly import('./types').CombatAbilityDefinition[],
  index: number | undefined,
  previous: string | null,
  selected: string | null,
) {
  if ((index !== 1 && index !== 2) || !selected || selected === previous) return
  const ability = findAbilityInCatalog(abilities, selected)
  if (ability && (ability.cooldownMilliseconds ?? 0) === 0) return ability
}

/**
 * 将功法装配到指定槽位：同一功法若已装配在其它槽位，视为「移动」——
 * 从原槽位移除，而非让服务端以重复装配拒绝。
 * 触发条件按功法 ID 独立挂接（combat.abilityTriggers），装配移动时无需随迁。
 */
export function assignAbilityToSlot(
  slots: readonly CombatAbilitySlot[],
  index: number,
  abilityId: string | null,
): CombatAbilitySlot[] {
  return slots.map((slot, slotIndex) => {
    if (slotIndex === index) return { ...slot, abilityId }
    return slot.abilityId === abilityId ? { ...slot, abilityId: null } : slot
  })
}

/**
 * 功法槽位发送前归一化：
 * 1. 类别互斥——内功位（index 0）只允许 discipline=internal 的心法内功，其余术法位
 *    只允许神通术法；类别不匹配的槽位 abilityId 置空，清理历史遗留的跨类装配；
 * 2. 装配等级对齐已参悟等级——技能等级只放大输出数值（灵力消耗不随等级变化），
 *    调低无收益，统一回填为参悟等级，避免遗留 1 级槽位以低等级结算。
 * 与服务端 loadout.replace 的槽位校验一致，避免整条命令因旧数据被拒。
 */
export function normalizeAbilitySlots(
  slots: readonly CombatAbilitySlot[],
  abilities: readonly { abilityId: string; discipline?: 'internal' | 'spell' }[],
  abilityExperiences: Readonly<Record<string, number>> | undefined,
  allowTalismans = false,
): CombatAbilitySlot[] {
  return slots.map((slot, index) => {
    if (slot.abilityId === null || slot.abilityId === undefined) return slot
    if (slot.abilityId.startsWith('item.')) {
      if (!allowTalismans || index === 0) return { ...slot, abilityId: null }
      return slot.level === 1 ? slot : { ...slot, level: 1 }
    }
    const definition = findAbilityInCatalog(abilities, slot.abilityId)
    const isInternal = (definition?.discipline ?? 'spell') === 'internal'
    if ((index === 0) !== isInternal) return { ...slot, abilityId: null }
    const learnedLevel = learnedAbilityLevel(abilityExperiences, slot.abilityId)
    return slot.level === learnedLevel ? slot : { ...slot, level: learnedLevel }
  })
}

/**
 * 在遭遇目录中 O(1) 高效查找遭遇/敌怪定义
 */
export function findEncounterInCatalog<T extends { encounterId: string; enemy?: { enemyId: string } }>(encounters: readonly T[], encounterOrEnemyId: string): T | undefined {
  return getEncounterMap(encounters).get(encounterOrEnemyId)
}

/**
 * 在遭遇目录与地图节点生态中按 enemyId 查找敌怪静态定义 (findCombatantInCatalog)
 *
 * 仅用于掉落预览等静态配表查询；实战数值（气血/属性/出手时序）一律走 wire 快照，
 * 禁止经此路径补齐。匹配顺序：遭遇主敌 → 刷怪池候选 → Boss 列表 → 各节点
 * 普通/精英/首领生态，首个命中即返回（enemyId 全仓唯一，顺序仅决定查找成本）。
 */
export function findCombatantInCatalog(
  encounters: readonly CombatEncounterDefinition[],
  maps: readonly WorldMapDefinition[],
  enemyId: string,
): CombatantDefinition | undefined {
  for (const enc of encounters) {
    if (enc.enemy.enemyId === enemyId) return enc.enemy
    for (const spawn of enc.randomSpawns) {
      if (spawn.enemy.enemyId === enemyId) return spawn.enemy
    }
    for (const elite of enc.eliteEnemies ?? []) {
      if (elite.enemyId === enemyId) return elite
    }
    for (const boss of enc.bossEnemies) {
      if (boss.enemyId === enemyId) return boss
    }
  }
  for (const map of maps) {
    for (const node of map.nodes) {
      for (const pool of [node.monsters, node.eliteEnemies, node.bossEnemies]) {
        const hit = pool?.find(enemy => enemy.enemyId === enemyId)
        if (hit) return hit
      }
    }
  }
  return undefined
}

/** 服务端世界快照在赶路无驻留节点时的默认中文占位文案 */
export const DEFAULT_TRAVEL_LOCATION_ZH = '旅途中'

/** 驻留地点按实体 ID 取当前语言名称；旅途中保留服务端状态文案。 */
export function resolveWorldLocationName(world: Pick<WorldState, 'nodeId' | 'locationName'>): string {
  const t = getT()
  if (world.nodeId === null) {
    if (!world.locationName || world.locationName === DEFAULT_TRAVEL_LOCATION_ZH) {
      return isExternalLocaleActive() ? t('combat.travel.badgeMoving') : (world.locationName || t('combat.travel.badgeMoving'))
    }
    return world.locationName
  }
  if (world.nodeId.startsWith('node.zongmen.')) {
    if (isExternalLocaleActive() || !world.locationName || world.locationName === world.nodeId || isDefaultZongmenResidenceLabel(world.locationName)) {
      return t('social.zongmen.residenceLabel')
    }
  }
  if (world.nodeId.startsWith('node.dongfu.')) {
    if (isExternalLocaleActive() || !world.locationName || world.locationName === world.nodeId || isDefaultDongfuResidenceLabel(world.locationName)) {
      return t('social.dongfu.residenceLabel')
    }
  }
  return resolveLocalizedEntityName(t, 'location', world.nodeId, world.locationName)
}

/**
 * 把世界锚点投影到指定节点：异地历练预览时按「所查看节点」本地化行动名称与描述。
 * 目标节点缺省、与当前驻地相同或目录里查不到该节点时原样返回。
 */
export function projectWorldAnchorToNode(
  world: Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'>,
  nodeId?: string | null,
  maps?: readonly (Pick<WorldMapDefinition, 'mapId' | 'name'> & {
    nodes?: readonly Pick<WorldNodeDefinition, 'nodeId' | 'name'>[]
  })[],
): Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'> {
  // 赶路途中 world.nodeId 为 null，此时异地预览仍须正常投影到目标节点以本地化行动名称。
  if (!nodeId || !maps || nodeId === world.nodeId) return world
  for (const map of maps) {
    const node = map.nodes?.find(item => item.nodeId === nodeId)
    if (node) return { mapId: map.mapId, nodeId, locationName: node.name }
  }
  return world
}

/**
 * 解析队列条目的地点显示锚点：非旅行条目若显式绑定了 `anchorNodeId`，优先从 `maps` 反查该预约节点所属
 * `{ mapId, nodeId, locationName }`，使排队行动标题与右侧预约地点选择器严格一致；缺省回退玩家当前 `world`。
 */
export function resolveQueueEntryWorldAnchor(
  entry: Pick<QueueEntry, 'actionId'> & Partial<Pick<QueueEntry, 'executionKind' | 'anchorNodeId'>>,
  world?: Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'>,
  maps?: readonly (Pick<WorldMapDefinition, 'mapId' | 'name'> & {
    nodes?: readonly Pick<WorldNodeDefinition, 'nodeId' | 'name'>[]
  })[],
): Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'> | undefined {
  const isTravel = entry.actionId === 'world.travel' || entry.executionKind === 'travel'
  const anchorNodeId = !isTravel ? entry.anchorNodeId?.trim() : undefined
  if (anchorNodeId && maps) {
    for (const map of maps) {
      const node = map.nodes?.find(n => n.nodeId === anchorNodeId)
      if (node) {
        return { mapId: map.mapId, nodeId: node.nodeId, locationName: node.name }
      }
    }
    if ((anchorNodeId.startsWith('node.zongmen.') || anchorNodeId.startsWith('node.dongfu.')) && world?.mapId) {
      return { mapId: world.mapId, nodeId: anchorNodeId, locationName: '' }
    }
  }
  return world
}

/** 件数只看达标进度，不能用尝试次数或背包中的同级存量推算。 */
export function enhancementBatchProgress(
  entry?: Pick<QueueEntry, 'actionId' | 'parameters' | 'enhancementCompletedItems'> | null,
): string {
  const total = entry?.parameters?.batchCount ?? 1
  return entry?.actionId === ENHANCE_ACTION_ID && total > 1
    ? `${entry.enhancementCompletedItems ?? 0}/${total}`
    : ''
}

/** 队列名称在渲染期复用实体译名，避免后续快照把已翻译的目录名称覆盖为服务端原文。 */
export function resolveQueueActionName(
  entry: Pick<QueueEntry, 'actionId' | 'actionName'> &
    Partial<Pick<QueueEntry, 'executionKind' | 'anchorNodeId' | 'parameters' | 'enhancementCompletedItems'>>,
  actions?: readonly ActionDefinition[],
  world?: Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'>,
  maps?: readonly (Pick<WorldMapDefinition, 'mapId' | 'name'> & {
    nodes?: readonly Pick<WorldNodeDefinition, 'nodeId' | 'name'>[]
  })[],
): string {
  const definition = (actions ? findActionInCatalog(actions, entry.actionId) : undefined)
    ?? resolveActionDefinition(entry.actionId)
  const name = resolveLocalizedEntityName(getT(), 'action', entry.actionId, entry.actionName, definition?.name)
  const batch = enhancementBatchProgress(entry)
  if (batch) return `${name} ${batch}`
  const effectiveWorld = resolveQueueEntryWorldAnchor(entry, world, maps)
  return effectiveWorld && maps ? localizeActionDisplayText(name, effectiveWorld, maps) : name
}

/** 行动名中的地图名称按当前语言的驻留节点名替换；旅行状态保留服务端原意。 */
export function localizeActionDisplayText(
  text: string,
  world: Pick<WorldState, 'mapId' | 'nodeId' | 'locationName'>,
  maps: readonly Pick<WorldMapDefinition, 'mapId' | 'name'>[],
): string {
  if (world.nodeId === null) return text
  const rawMapName = maps.find(map => map.mapId === world.mapId)?.name
  const localizedMapName = world.mapId
    ? resolveLocalizedEntityName(getT(), 'location', world.mapId, rawMapName)
    : rawMapName
  const locationName = resolveWorldLocationName(world)
  if (!locationName) return text
  for (const candidateMapName of [localizedMapName, rawMapName]) {
    if (candidateMapName && candidateMapName !== locationName && text.includes(candidateMapName)) {
      return text.split(candidateMapName).join(locationName)
    }
  }
  return text
}

/**
 * 根据行动配置与其关联的产出/消耗/遭遇，解析行动的真实等级 (Level)
 * 优先级：
 * 1. 行动配置显式指定的等级 (action.level)
 * 2. 产出物品/装备的显式等级
 * 3. 战斗遭遇 (combatEncounterId) 对应的等级
 * 4. 输入消耗材料的最大显式等级
 * 5. 默认 1 级
 */
export function resolveActionLevel(
  action: ActionDefinition,
  items?: ReadonlyArray<{ itemId: string; tier?: number | null; level?: number | null }>,
  equipment?: ReadonlyArray<{ equipmentId: string; tier?: number | null; level?: number | null }>,
  encounters?: ReadonlyArray<{ encounterId: string; tier?: number | null; level?: number | null }>
): number {
  if (typeof action.level === 'number' && action.level > 0) return action.level
  const eqMap = equipment ? getEquipmentMap(equipment) : null
  const itMap = items ? getItemMap(items) : null
  const encMap = encounters ? getEncounterMap(encounters) : null

  if (action.yields) {
    for (const yieldEntry of action.yields) {
      if (yieldEntry.kind !== 'item' || !yieldEntry.id) continue
      const outId = yieldEntry.id
      const eq = eqMap?.get(outId)
      if (eq) return resolveCatalogItemLevel(eq, undefined)
      const it = itMap?.get(outId)
      if (it) return resolveCatalogItemLevel(undefined, it)
      const meta = ITEM_META_CORES[outId]
      if (typeof meta?.level === 'number' && meta.level > 0) return meta.level
    }
  }

  if (action.combatEncounterId) {
    const enc = encMap?.get(action.combatEncounterId)
    if (enc && typeof enc.level === 'number' && enc.level > 0) return enc.level
    return 1
  }

  if (action.inputs) {
    let maxLevel = 1
    for (const inId of Object.keys(action.inputs)) {
      const eq = eqMap?.get(inId)
      if (eq && typeof eq.level === 'number' && eq.level > maxLevel) maxLevel = eq.level
      const it = itMap?.get(inId)
      if (it && typeof it.level === 'number' && it.level > maxLevel) maxLevel = it.level
      const meta = ITEM_META_CORES[inId]
      if (typeof meta?.level === 'number' && meta.level > maxLevel) maxLevel = meta.level
    }
    if (maxLevel > 1) return maxLevel
  }

  return 1
}

/**
 * 感悟物品 ID。
 */
export const GANWU_ITEM_ID = 'item.ganwu'

/**
 * 判断行动是否为感悟成本配方（含按比例扣除的 foundationCostRatio 或固定投入 item.ganwu）。
 * 该类配方须强制境界门槛（不可借生活技艺跳过）且排除「慢工出细活」增产。
 */
export function isGanwuCostAction(action: Pick<ActionDefinition, 'foundationCostRatio' | 'inputs'>): boolean {
  return (action.foundationCostRatio ?? 0) > 0 || (action.inputs?.[GANWU_ITEM_ID] ?? 0) > 0
}

/**
 * 判断行动或配方是否已解锁。
 * 讨伐行动（combat / combat-encounter）的等级仅作推荐强度与品质参考，不设境界解锁门禁；
 * 其余行动需满足行动等级 <= 1、角色境界达标，或（无感悟成本时）对应技艺等级达标。
 */
export function isActionUnlocked(
  action: ActionDefinition,
  actionLevel: number,
  realmLevel: number,
  techniqueLevel = 0,
): boolean {
  if (action.type === 'combat' || action.executionKind === 'combat-encounter' || action.executionKind === 'dungeon' || action.executionKind === 'tribulation') return true
  if (actionLevel <= 1 || realmLevel >= actionLevel) return true
  if (isGanwuCostAction(action)) return false
  return Boolean(action.technique && techniqueLevel >= actionLevel)
}

/**
 * 物品品质枚举：凡、黄、玄、地、天、灵、圣、帝
 */
export type ItemRarity = 'mundane' | 'yellow' | 'mystic' | 'earth' | 'heaven' | 'spirit' | 'saint' | 'emperor'

/**
 * 物品品质信息（包含品质枚举与本地化文案）
 */
export interface ItemGrade {
  rarity: ItemRarity
  label: string
}

/** 品质档 1~8 与品质枚举的升序对照表（下标 = tier - 1） */
const ITEM_GRADE_ORDER: readonly ItemRarity[] = [
  'mundane', 'yellow', 'mystic', 'earth', 'heaven', 'spirit', 'saint', 'emperor',
]

/**
 * 根据品质档数值 (tier, 1~8) 计算对应的物品品质与多语言文本
 * @param tier 品质档数值
 */
export function resolveItemGrade(tier = 1): ItemGrade {
  const index = Math.max(0, Math.min(ITEM_GRADE_ORDER.length - 1, Math.floor(tier) - 1))
  const rarity = ITEM_GRADE_ORDER[index]
  return { rarity, label: getT()(`game.grade.${rarity}`) }
}


const raiseActionTierById = (
  id: string,
  currentMax: number,
  eqMap: ReadonlyMap<string, { tier?: number | null }> | null,
  itMap: ReadonlyMap<string, { tier?: number | null }> | null
): number => {
  let maxTier = currentMax
  const eq = eqMap?.get(id)
  if (eq && typeof eq.tier === 'number' && eq.tier > maxTier) maxTier = eq.tier
  const it = itMap?.get(id)
  if (it && typeof it.tier === 'number' && it.tier > maxTier) maxTier = it.tier
  const meta = ITEM_META_CORES[id]
  if (meta?.rarity) {
    const idx = ITEM_GRADE_ORDER.indexOf(meta.rarity)
    if (idx >= 0 && idx + 1 > maxTier) maxTier = idx + 1
  }
  return maxTier
}

/**
 * 解析行动的综合等阶（1~8）。
 * 综合考虑行动等级换算阶、产出物与输入物显式品阶及遭遇品阶，取其中最高者；
 * 用于制造图鉴按品阶筛选，避免显式较低等级的特殊配方（如 Lv.12 黄品/Lv.20 玄品装备）被错误降阶。
 */
export function resolveActionTier(
  action: ActionDefinition,
  items?: ReadonlyArray<{ itemId: string; tier?: number | null; level?: number | null }>,
  equipment?: ReadonlyArray<{ equipmentId: string; tier?: number | null; level?: number | null }>,
  encounters?: ReadonlyArray<{ encounterId: string; tier?: number | null; level?: number | null }>
): number {
  const eqMap = equipment ? getEquipmentMap(equipment) : null
  const itMap = items ? getItemMap(items) : null
  const encMap = encounters ? getEncounterMap(encounters) : null

  // 1. 先由行动等级（无论自身配置还是推导出的）计算出基础等阶（18级 -> Tier 2 黄阶）
  const actionLevel = resolveActionLevel(action, items, equipment, encounters)
  let maxTier = convertLevelToTier(actionLevel)

  // 2. 检查产出物品/装备是否有显式更高的品阶
  if (action.yields) {
    for (const yieldEntry of action.yields) {
      if (yieldEntry.kind !== 'item' || !yieldEntry.id) continue
      maxTier = raiseActionTierById(yieldEntry.id, maxTier, eqMap, itMap)
    }
  }

  // 3. 遭遇战按遭遇配置的显式 tier 是否更高
  if (action.combatEncounterId) {
    const enc = encMap?.get(action.combatEncounterId)
    if (enc && typeof enc.tier === 'number' && enc.tier > maxTier) maxTier = enc.tier
  }

  // 4. 输入消耗材料如果具有更高的显式品阶也可作为参考
  if (action.inputs) {
    for (const inId of Object.keys(action.inputs)) {
      maxTier = raiseActionTierById(inId, maxTier, eqMap, itMap)
    }
  }

  return maxTier
}

/**
 * 根据行动配置与其关联的产出/消耗/遭遇及行动等级，解析行动的品质 (Rarity)
 * 规则（总纲与用户规范）：
 * 1. 所有的技艺（炼丹、炼器、符箓、阵法、强化）、历练行动（采集、修炼、讨伐等），
 *    都必须具备与品阶等级严格对应的边框颜色。
 * 2. 行动等级（如 18 级）直接映射到品阶（18 级对应黄阶 T2，30 级对应玄阶 T3，每 12 级一阶）。
 * 3. 若产出物/遭遇战存在更高的显式品阶（Tier > maxTier），则以其中的最高品阶为准。
 * 4. 没有显式高阶品阶时，严格按行动等级对应的品阶（18 级 -> 黄阶 yellow）。
 */
export function resolveActionRarity(
  action: ActionDefinition,
  items?: ReadonlyArray<{ itemId: string; tier?: number | null; level?: number | null }>,
  equipment?: ReadonlyArray<{ equipmentId: string; tier?: number | null; level?: number | null }>,
  encounters?: ReadonlyArray<{ encounterId: string; tier?: number | null; level?: number | null }>
): ItemRarity {
  return resolveItemGrade(resolveActionTier(action, items, equipment, encounters)).rarity
}
// 页签仅保留非文本元数据；label 统一经 actionTabLabel() 走 i18n。
/**
 * 各行动类型对应的 UI 图标符号与主题色
 */
export const ACTION_TAB_META: Record<ActionType, { glyph: string; accent: string }> = {
  cultivation: { glyph: '道', accent: 'cyan' },
  exploration: { glyph: '踪', accent: 'green' },
  alchemy: { glyph: '丹', accent: 'violet' },
  combat: { glyph: '武', accent: 'orange' },
  enhancement: { glyph: '炼', accent: 'gold' },
}

/**
 * 获取行动类型的多语言显示标签
 */
export function actionTabLabel(type: ActionType): string {
  return getT()(`game.tab.${type}`)
}

/** 自动使用物品栏域全集（独立于行动大类的归属键，见总纲 §6.2.3）。 */
export const AUTO_USE_BARS: readonly AutoUseBarType[] = ['exploration', 'alchemy', 'forging', 'talisman', 'formation', 'enhancement', 'combat']

/** 制造技艺栏域词表：制造大类行动按 technique 归属这些栏域之一。 */
const MANUFACTURING_BARS: readonly AutoUseBarType[] = ['alchemy', 'forging', 'talisman', 'formation']

/** 各物品栏域槽位数（战斗栏 = 药品栏 3 + 通用栏 3 的合并数组长度）。 */
export const AUTO_USE_BAR_SLOT_COUNT: Record<AutoUseBarType, number> = {
  exploration: 6,
  alchemy: 3,
  forging: 3,
  talisman: 3,
  formation: 3,
  enhancement: 3,
  combat: 6,
}

/**
 * 行动定义 → 归属物品栏域：修炼/历练 → exploration；制造大类 → technique 同名栏域；
 * 强化 → enhancement；战斗 → combat；无对应栏域（如赶路）返回 null。
 */
export function autoUseBarFor(action: { type: ActionType; technique?: string | null }): AutoUseBarType | null {
  switch (action.type) {
    case 'cultivation':
    case 'exploration':
      return 'exploration'
    case 'alchemy':
      return (MANUFACTURING_BARS as readonly string[]).includes(action.technique ?? '')
        ? action.technique as AutoUseBarType
        : null
    case 'enhancement':
      return 'enhancement'
    case 'combat':
      return 'combat'
    default:
      return null
  }
}

/** 获取物品栏域的多语言显示标签。 */
export function autoUseBarLabel(bar: AutoUseBarType): string {
  return getT()(`game.bar.${bar}`)
}

/**
 * 将指定品质档应用到物品元数据上
 */
export function withItemGrade(metadata: ItemMetadata, tier?: number): ItemMetadata {
  const rawTier = tier ?? metadata.tier ?? 1
  const normalizedTier = rawTier > 8 ? convertLevelToTier(rawTier) : Math.max(1, Math.floor(rawTier))
  const grade = resolveItemGrade(normalizedTier)
  return {
    ...metadata,
    rarity: grade.rarity,
    rarityLabel: grade.label,
    tier: normalizedTier,
    level: metadata.level ?? 1,
  }
}

/** 统一解析目录物品/装备展示元数据的选项 */
export interface ResolveCatalogItemMetadataOptions {
  /** 服务端物品目录定义 */
  itemDefinition?: ItemDefinition | null
  /** 服务端装备目录定义 */
  equipmentDefinition?: CombatEquipmentDefinition | null
  /** 显式覆盖等阶（如背包快照自带的 tier） */
  tier?: number | null
  /** 兜底展示名 */
  name?: string | null
  /** 兜底品类键 */
  category?: string | null
  /** 兜底描述文案 */
  description?: string | null
  /** 兜底字符图标 */
  glyph?: string
  /** 兜底色调 */
  tone?: string
  /** 翻译函数（缺省时使用全局 getT()） */
  t?: TFunction
}

/**
 * 解析目录物品/装备用于瓦片与悬浮卡展示的完整元数据（ItemMetadata）。
 *
 * 统一收拢：
 * 1. 等阶与品质：equipmentDefinition.tier -> 显式 tier -> itemDefinition.tier -> 静态注册表 tier（1~8 归一化）
 * 2. 展示等级：与服务端 ResolveItemLevel 同口径（equipmentDefinition.level -> itemDefinition.level -> 静态注册表 level -> 1）
 * 3. 品类与文案：优先服务端目录，缺省回退静态注册表与中性兜底
 */
export function resolveCatalogItemMetadata(
  itemId: string,
  options: ResolveCatalogItemMetadataOptions = {},
): ItemMetadata {
  const t = options.t ?? getT()
  const { itemDefinition, equipmentDefinition } = options
  const registered = resolveItemMetadata(itemId, t)

  const explicitTier = options.tier != null && options.tier > 0 ? options.tier : undefined
  const rawTier = equipmentDefinition?.quality
    ?? equipmentDefinition?.tier
    ?? explicitTier
    ?? itemDefinition?.tier
    ?? registered?.tier
    ?? 1
  const normalizedTier = rawTier > 8 ? convertLevelToTier(rawTier) : Math.max(1, Math.floor(rawTier))
  const grade = resolveItemGrade(normalizedTier)

  const resolvedSubCategory = resolveItemSubCategory(
    itemId,
    itemDefinition ?? undefined,
    equipmentDefinition ?? undefined,
    options.category ?? registered?.category,
  )
  const categoryLabel = resolveItemCategoryLabel(resolvedSubCategory, t)

  const explicitLevel = equipmentDefinition?.level ?? itemDefinition?.level
  const effectiveLevel = (typeof explicitLevel === 'number' && explicitLevel > 0)
    ? explicitLevel
    : (typeof registered?.level === 'number' && registered.level > 0 ? registered.level : 1)

  return {
    label: resolveAssetName(t, itemId, equipmentDefinition?.name, itemDefinition?.name, options.name),
    glyph: options.glyph ?? registered?.glyph ?? (equipmentDefinition || itemId.startsWith('equipment.') ? '武' : '·'),
    tone: options.tone ?? registered?.tone ?? 'gold',
    category: categoryLabel,
    rarity: grade.rarity,
    rarityLabel: registered?.rarityLabel && registered.tier === normalizedTier
      ? registered.rarityLabel
      : grade.label,
    tier: normalizedTier,
    level: effectiveLevel,
    description: isExternalLocaleActive()
      ? (registered?.description || options.description || equipmentDefinition?.description || itemDefinition?.description || '')
      : (options.description ?? equipmentDefinition?.description ?? itemDefinition?.description ?? registered?.description ?? ''),
    source: registered?.source ?? '',
    usage: registered?.usage ?? '',
  }
}

/**
 * 物品完整元数据结构体
 */
export interface ItemMetadata {
  /** 物品名称 */
  label: string
  /** 物品图标符号 */
  glyph: string
  /** 色调主题 */
  tone: string
  /** 分类名称（如 "材料", "丹药"） */
  category: string
  /** 品质等级 */
  rarity: ItemRarity
  /** 品质中文/多语言标签（如 "黄品", "通宝"） */
  rarityLabel: string
  /** 物品等阶 (1~8) */
  tier?: number
  /** 物品境界等级 (1, 18, 30...) */
  level?: number
  /** 详细描述 */
  description: string
  /** 产出来源（可选） */
  source?: string
  /** 用途说明（可选） */
  usage?: string
}

/**
 * 物品分类多语言键枚举
 */
export type ItemCategoryKey =
  | 'general' | 'special' | 'material' | 'spiritMaterial' | 'mineral' | 'exoticMaterial' | 'refinedMaterial'
  | 'herb' | 'pill' | 'food' | 'drink'
  | 'talisman' | 'formation' | 'manual' | 'manualTome' | 'fabao' | 'equipment' | 'chest' | 'currency' | 'resource'
  | 'spiritFood' | 'spiritDrink' | 'loot' | 'rareLoot' | 'manualFragment' | 'tool'
  | 'explorationSupply' | 'alchemySupply' | 'enhancementSupply' | 'weapon' | 'two-hand' | 'off-hand' | 'head' | 'armor'
  | 'legs' | 'qiwu' | 'trinket' | 'ring' | 'neck' | 'mainHandImplement' | 'twoHandImplement'
/**
 * 解析物品分类的多语言显示文本
 * @param category 分类键名或原始文本
 * @param t 可选的本地化函数（默认取全局 getT）
 */
export function resolveItemCategoryLabel(category?: string | null, t?: TFunction): string {
  if (!category) return (t ?? getT())('game.category.general')
  const fn = t ?? getT()
  // 技艺工具槽位键（tool-<techniqueId>）归一为统一「工具」品类词条（双字规范），避免逐槽位立词条
  const normalized = category.startsWith('tool-') ? 'tool' : category
  const key = `game.category.${normalized}`
  const translated = fn(key)
  if (translated !== key) {
    return translated
  }
  const lower = normalized.toLowerCase()
  const lowerKey = `game.category.${lower}`
  const lowerTranslated = fn(lowerKey)
  if (lowerTranslated !== lowerKey) {
    return lowerTranslated
  }
  return category
}

/**
 * 解析物品细分品类键（左上角品类丝带的统一口径）：
 * 装备细分即穿戴槽位；其余优先取服务端配表显式 subCategory（herb/mineral/pill/
 * manualTome/manualFragment 等）；功法书配表缺失时按 itemId 前缀区分秘籍全本/
 * 招式残卷；均未命中回退传入的兜底键（可为已本地化文本）。
 * 返回值经 resolveItemCategoryLabel 渲染为展示文案。
 */
export function resolveItemSubCategory(
  itemId: string,
  definition?: { category?: string | null; subCategory?: string | null } | null,
  equipmentDef?: { slot?: string | null } | null,
  fallbackSubCategory?: string | null,
): string | undefined {
  if (isFabao(itemId)) return 'fabao'
  if (equipmentDef?.slot) return equipmentDef.slot
  if (definition?.subCategory) return definition.subCategory
  if (itemId.startsWith('item.tome.')) return 'manualTome'
  if (itemId === UNIVERSAL_FRAGMENT_ID || itemId.startsWith('item.fragment.')) return 'manualFragment'
  return fallbackSubCategory ?? undefined
}

/**
 * 装备强化资产变体解析：钱包行 variant 为 "+"+level（如 "+3"），基础行缺省/空串。
 * 返回非负整数强化等级；非法或缺省一律按 0 计。
 */
export function parseEnhancementVariant(variant?: string | null): number {
  if (!variant) return 0
  const normalized = variant.startsWith('+') ? variant.slice(1) : variant
  const parsed = Number(normalized)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

/** 实装只从钱包选取可用变体；现穿戴和战斗冻结可复用，只有强化锁需要扣除。 */
export function availableFabaoEntries(catalog: readonly ItemDefinition[], inventory: readonly InventoryItem[], locked: ReadonlyMap<string, number>) {
  return inventory.flatMap(({ itemId, amount, variant }) => {
    if (!isFabao(itemId)) return []
    const enhancementLevel = parseEnhancementVariant(variant)
    const available = amount - (locked.get(`${itemId}#${enhancementLevel}`) ?? 0)
    if (available < 1) return []
    const definition = findItemInCatalog(catalog, itemId)
    if (!definition) return []
    const name = enhancementLevel > 0 ? `${definition.name} +${enhancementLevel}` : definition.name
    return [{ ...definition, definition, name, amount: available, variant, enhancementLevel }]
  })
}

/**
 * 装备强化各等级受保折旧常数表（总纲 §4.6.2，alpha = 0.50）：
 * beta: 累计期望保护消耗件数加成系数（无量纲，须乘单件保护单价 P 折算灵石）；
 * fee: 累计期望手续费残值返还（灵石）。
 */
const ENHANCEMENT_DEPRECIATION_TABLE: readonly { beta: number; fee: number }[] = [
  { beta: 0.000, fee: 0 },     // +0
  { beta: 0.500, fee: 10 },    // +1
  { beta: 1.111, fee: 32 },    // +2
  { beta: 1.722, fee: 66 },    // +3
  { beta: 2.472, fee: 116 },   // +4
  { beta: 3.222, fee: 178 },   // +5
  { beta: 3.972, fee: 253 },   // +6
  { beta: 4.901, fee: 353 },   // +7
  { beta: 5.829, fee: 467 },   // +8
  { beta: 6.758, fee: 596 },   // +9
  { beta: 7.687, fee: 739 },   // +10
  { beta: 8.853, fee: 922 },   // +11
  { beta: 10.020, fee: 1122 }, // +12
  { beta: 11.187, fee: 1339 }, // +13
  { beta: 12.353, fee: 1572 }, // +14
  { beta: 13.520, fee: 1822 }, // +15
  { beta: 14.687, fee: 2089 }, // +16
  { beta: 15.853, fee: 2372 }, // +17
  { beta: 17.020, fee: 2672 }, // +18
  { beta: 18.187, fee: 2989 }, // +19
  { beta: 19.353, fee: 3322 }, // +20
]

/**
 * 计算指定强化等级的装备商店回收单价（总纲 §4.6.2 50% 额外期望造价折旧闭式查表）：
 * SellPrice(+N) = round(V0 + beta_N * P + F_N)；
 * P 为单件保护材料回收单价（见 resolveProtectionUnitPrice），非法入参按 V0 兜底；
 * N=0 时恒等于 V0；N 越界按 [0, 20] 截断。
 */
export function calculateEquipmentSellPrice(baseSellPrice: number, protectionUnitPrice: number, enhancementLevel: number): number {
  if (baseSellPrice <= 0 || !Number.isFinite(baseSellPrice)) return 0
  const level = Math.max(0, Math.min(20, Math.floor(enhancementLevel)))
  const entry = ENHANCEMENT_DEPRECIATION_TABLE[level]
  if (!entry) return Math.round(baseSellPrice)
  const unitProtection = protectionUnitPrice > 0 && Number.isFinite(protectionUnitPrice)
    ? protectionUnitPrice
    : baseSellPrice
  return Math.round(baseSellPrice + entry.beta * unitProtection + entry.fee)
}

/**
 * 单件强化保护材料的系统回收单价 P（总纲 §4.6.2）：
 * 装备配表 enhanceProtectionItems 非空时取列表内可回收材料的最低回收单价
 *（item.* 按配表 sellPrice、equipment.* 按其白板回收价解算，理性玩家恒选最廉代护）；
 * 未配置或全部不可定价时按白板价 V0 兜底（同装备无强化基础件代护）。
 */
export function resolveProtectionUnitPrice(
  baseSellPrice: number,
  eqDef?: CombatEquipmentDefinition | null,
  itemMap?: Map<string, ItemDefinition> | readonly ItemDefinition[] | null,
  eqMap?: Map<string, CombatEquipmentDefinition> | readonly CombatEquipmentDefinition[] | null,
): number {
  if (baseSellPrice <= 0 || !Number.isFinite(baseSellPrice)) return 0
  const configured = eqDef?.enhanceProtectionItems?.filter(id => typeof id === 'string' && id.length > 0)
  if (!configured || configured.length === 0) return baseSellPrice
  let min = Infinity
  for (const id of configured) {
    let price = 0
    if (id.startsWith('equipment.')) {
      const nestedEq = eqMap
        ? (eqMap instanceof Map ? eqMap.get(id) : findEquipmentInCatalog(eqMap, id))
        : undefined
      price = resolveEquipmentBaseSellPrice(id, nestedEq)
    } else {
      const itemDef = itemMap
        ? (itemMap instanceof Map ? itemMap.get(id) : findItemInCatalog(itemMap, id))
        : undefined
      price = itemDef?.sellPrice ?? resolveDefaultItemDefinition(id)?.sellPrice ?? 0
    }
    if (price > 0 && price < min) min = price
  }
  return Number.isFinite(min) ? min : baseSellPrice
}

/** 装备白板商店基础回收售价字典（V0 = 锻造原材料成本 * 2.0，总纲 §4.6.1 双倍增值铁律） */
export const EQUIPMENT_BASE_SELL_PRICES: Readonly<Record<string, number>> = {
  'equipment.shouya-pendant': 312,
  'equipment.taomu-talisman': 324,
  'equipment.canglang-ring': 316,
  'equipment.bibo-pendant': 330,
  'equipment.chiwen-ring': 1560,
  'equipment.juling-pendant': 1588,
  'equipment.rongling-pendant': 24880,
  'equipment.shufa-scarf': 312,
  'equipment.baina-armor': 432,
  'equipment.zhakou-pants': 312,
  'equipment.jinfeng-scarf': 312,
  'equipment.qingpi-armor': 432,
  'equipment.jixing-pants': 312,
  'equipment.hunyuan-scarf': 324,
  'equipment.suma-robe': 432,
  'equipment.xingqi-pants': 312,
  'equipment.xuantie-headband': 360,
  'equipment.suozi-armor': 480,
  'equipment.diejia-leggings': 360,
  'equipment.canglang-cap': 316,
  'equipment.canglang-vest': 436,
  'equipment.canglang-pants': 316,
  'equipment.liuyun-ribbon': 330,
  'equipment.bishui-robe': 450,
  'equipment.zhishui-pants': 330,
  'equipment.chijin-helmet': 1560,
  'equipment.yulin-armor': 2160,
  'equipment.tazhen-greaves': 1560,
  'equipment.zhanfeng-scarf': 1560,
  'equipment.liegang-armor': 2160,
  'equipment.tafeng-pants': 1560,
  'equipment.ziwu-crown': 1588,
  'equipment.pichen-shirt': 2160,
  'equipment.liuyun-skirt': 1560,
  'equipment.handi-armor': 20200,
  'equipment.mingsha-crown': 93600,
  'equipment.fentian-greaves': 107480,
  'equipment.fan-tie-dart': 312,
  'equipment.qingmu-bead': 324,
  'equipment.tiepi-guard': 312,
  'equipment.ganlu-flask': 324,
  'equipment.tiemu-shield': 360,
  'equipment.ningshui-charm': 330,
  'equipment.xuantie-dart': 1560,
  'equipment.yaoling-bead': 1588,
  'equipment.xuanjia-guard': 1560,
  'equipment.huichun-bell': 1584,
  'equipment.baihu-dagger': 13240,
  'equipment.tool-herb-hoe': 100,
  'equipment.tool-prospect-compass': 144,
  'equipment.tool-flame-ding': 144,
  'equipment.tool-forge-hammer': 132,
  'equipment.tool-talisman-brush': 62,
  'equipment.tool-formation-flag': 100,
  'equipment.tool-quench-anvil': 144,
  'equipment.tool-pine-hoe': 980,
  'equipment.tool-copper-pick': 1080,
  'equipment.tool-copper-ding': 1080,
  'equipment.tool-copper-tongs': 1056,
  'equipment.tool-pine-brush': 924,
  'equipment.tool-pine-flag': 992,
  'equipment.tool-copper-hammer': 1088,
  'equipment.tool-jade-spade': 4728,
  'equipment.tool-xuanjing-pick': 4968,
  'equipment.tool-xuanyan-furnace': 4856,
  'equipment.tool-zhenyue-tongs': 4800,
  'equipment.tool-zihao-brush': 4184,
  'equipment.tool-jiugong-flag': 4824,
  'equipment.tool-zhenling-hammer': 5376,
  'equipment.qingfeng-sword': 432,
  'equipment.pishan-blade': 432,
  'equipment.jiujie-staff': 444,
  'equipment.suxin-zither': 444,
  'equipment.xuantie-sword': 480,
  'equipment.piyan-blade': 480,
  'equipment.kuteng-staff': 450,
  'equipment.mingquan-zither': 450,
  'equipment.pogang-sword': 2160,
  'equipment.zhansha-blade': 2160,
  'equipment.chaoyuan-staff': 2188,
  'equipment.songfeng-zither': 2188,
  'equipment.duanchen-blade': 122080,
  'equipment.demon-core-staff': 159480,
  'equipment.qiwu-chengfengzhuye': 1224,
  'equipment.qiwu-chiyufeisuo': 1224,
  'equipment.qiwu-dishuitonglou': 1144,
  'equipment.qiwu-wenyuyaochu': 1184,
  'equipment.qiwu-cangxiangnang': 1168,
  'equipment.qiwu-tingfengzhiyuan': 4696,
  'equipment.qiwu-lueyingqingzhou': 4680,
  'equipment.qiwu-liushakelou': 4488,
  'equipment.qiwu-ningluyuzhan': 4608,
  'equipment.qiwu-suoxianghulu': 4536,
  'equipment.qiwu-xunshanyunhe': 15272,
  'equipment.qiwu-poyunjianzhou': 15240,
  'equipment.qiwu-xingyilouhu': 14856,
  'equipment.qiwu-yusuidanding': 15168,
  'equipment.qiwu-yunwenbainaxia': 14952,
  'equipment.qiwu-zhaohaikunyi': 40064,
  'equipment.qiwu-zhurijinlun': 40000,
  'equipment.qiwu-zhouyeshuanggui': 39232,
  'equipment.qiwu-fusanglianluping': 39856,
  'equipment.qiwu-shenyingcangzhenxia': 39424,
  'equipment.changhu-pendant': 4560,
  'equipment.golden-ape-cloak': 16540,
  'equipment.starfall-crown': 61820,
  'equipment.wuyin-spirit-sword': 123840,
  'equipment.cangwu-tianshu-staff': 171380,
  'equipment.hupo-ring': 5940,
  'equipment.taiqing-pendant': 5996,
  'equipment.jinglian-pendant': 5996,
  'equipment.qimen-pendant': 5996,
  'equipment.dragon-pearl-pendant': 145440,
  'equipment.jiying-dagger': 5928,
  'equipment.xuantie-buckler': 5928,
  'equipment.xuanji-shield': 5928,
  'equipment.xuanling-bead': 5996,
  'equipment.lingxiao-bead': 5984,
  'equipment.biyu-censer': 5976,
  'equipment.xuanzhuan-pouch': 5996,
  'equipment.black-croc-shield': 77480,
  'equipment.guiche-crimson-fan': 78600,
  'equipment.jindan-01': 20696,
  'equipment.jindan-02': 20696,
  'equipment.jindan-03': 15680,
  'equipment.jindan-04': 15656,
  'equipment.jindan-05': 20696,
  'equipment.jindan-06': 20696,
  'equipment.jindan-07': 15680,
  'equipment.jindan-08': 15680,
  'equipment.jindan-09': 15680,
  'equipment.jindan-10': 20696,
  'equipment.jindan-11': 20696,
  'equipment.jindan-12': 15680,
  'equipment.jindan-13': 15356,
  'equipment.jindan-16': 15680,
  'equipment.jindan-21': 15792,
  'equipment.jindan-22': 20808,
  'equipment.jindan-23': 20696,
  'equipment.jindan-24': 15680,
  'equipment.jindan-25': 15768,
  'equipment.jindan-27': 20832,
  'equipment.jindan-28': 20720,
  'equipment.jindan-29': 15792,
  'equipment.jindan-32': 15752,
  'equipment.jindan-33': 20832,
  'equipment.jindan-34': 20720,
  'equipment.jindan-38': 15792,
  'equipment.jindan-39': 95612,
  'equipment.jindan-40': 97384,
  'equipment.jindan-41': 97160,
  'equipment.jindan-42': 97384,
  'equipment.jindan-43': 134884,
  'equipment.jindan-44': 134660,
  'equipment.jiying-sword': 8208,
  'equipment.qingming-greatsword': 8208,
  'equipment.zhenyue-blade': 8208,
  'equipment.xuanji-blade': 8208,
  'equipment.taiqing-staff': 8276,
  'equipment.lingxiao-staff': 8264,
  'equipment.jinglian-zither': 8276,
  'equipment.liuguang-zither': 8264,
  'equipment.xuanzhuan-brush': 8276,
  'equipment.bagua-disk': 8276,
  'equipment.jiying-armor': 8208,
  'equipment.qingming-robe': 8208,
  'equipment.zhenyue-armor': 8208,
  'equipment.xuanji-armor': 8208,
  'equipment.taiqing-robe': 8208,
  'equipment.lingxiao-robe': 8208,
  'equipment.jinglian-robe': 8220,
  'equipment.liuguang-robe': 8208,
  'equipment.xuanzhuan-robe': 8220,
  'equipment.qimen-robe': 8220,
  'equipment.jiying-scarf': 5940,
  'equipment.qingming-crown': 5940,
  'equipment.zhenyue-helmet': 5940,
  'equipment.taiqing-crown': 5996,
  'equipment.qingming-pants': 5940,
  'equipment.xuanji-greaves': 5940,
  'equipment.lingxiao-skirt': 5940,
}

/**
 * 获取指定装备的基础回收售价（V0）：
 * 优先取配表定义下发的 sellPrice，若未下发则回落静态字典。
 */
export function resolveEquipmentBaseSellPrice(equipmentId: string, eqDef?: CombatEquipmentDefinition): number {
  if (eqDef?.sellPrice && eqDef.sellPrice > 0) return eqDef.sellPrice
  return EQUIPMENT_BASE_SELL_PRICES[equipmentId] ?? 0
}

/**
 * 获取物品的市场参考价格：
 * 优先取坊市最近 10 次成交的滑动平均参考价（referencePrice，一次购买多个算一次）；
 * 若无成交价记录，则按照系统回收价格（sellPrice）兜底；
 * 若均无则返回 0。
 */
export function getItemReferencePrice(
  itemId: string,
  enhancementLevel: number = 0,
  itemsCatalog?: readonly ItemDefinition[] | null,
  marketStats?: Record<string, MarketItemStats> | null,
  equipmentCatalog?: readonly CombatEquipmentDefinition[] | null,
): number {
  if (marketStats) {
    const key = `${itemId}|${enhancementLevel}`
    const stats = marketStats[key]
    if (stats?.referencePrice && stats.referencePrice > 0) {
      return stats.referencePrice
    }
    if (enhancementLevel > 0) {
      const baseStats = marketStats[`${itemId}|0`]
      if (baseStats?.referencePrice && baseStats.referencePrice > 0) {
        return baseStats.referencePrice
      }
    }
  }

  if (itemsCatalog) {
    const def = itemsCatalog.find(i => i.itemId === itemId)
    if (def?.sellPrice && def.sellPrice > 0) {
      if (isFabao(itemId)) return calculateEquipmentSellPrice(def.sellPrice, def.sellPrice, enhancementLevel)
      return def.sellPrice
    }
  }

  const eqDef = equipmentCatalog ? findEquipmentInCatalog(equipmentCatalog, itemId) : undefined
  const eqBase = resolveEquipmentBaseSellPrice(itemId, eqDef)
  if (eqBase > 0) {
    const protectionPrice = eqDef
      ? resolveProtectionUnitPrice(eqBase, eqDef, itemsCatalog ?? undefined, equipmentCatalog ?? undefined)
      : eqBase
    return calculateEquipmentSellPrice(eqBase, protectionPrice, enhancementLevel)
  }

  const defaultDef = resolveDefaultItemDefinition(itemId)
  if (defaultDef?.sellPrice && defaultDef.sellPrice > 0) {
    return defaultDef.sellPrice
  }

  const manualFallback = computeManualFallbackSellPrice(itemId)
  if (manualFallback > 0) {
    return manualFallback
  }

  return 0
}

/**
 * 获取背包物品单件系统出售/回收价值（灵石计）：
 * 1. 装备类（itemId 以 equipment. 开头或命中装备配表）：按基础回收售价与当前强化等级变体计算折算后售价；
 * 2. 普通物品：按配表定义 sellPrice 下发值，未下发则尝试静态字典 resolveDefaultItemDefinition 兜底；
 * 3. 灵石本身 sellPrice 为 1（返回 1），不可出售通宝/物品返回 0。
 */
export function resolveInventoryItemUnitPrice(
  itemId: string,
  variant?: string | null,
  itemMap?: Map<string, ItemDefinition> | readonly ItemDefinition[] | null,
  eqMap?: Map<string, CombatEquipmentDefinition> | readonly CombatEquipmentDefinition[] | null,
): number {
  const eqDef = eqMap
    ? (eqMap instanceof Map ? eqMap.get(itemId) : findEquipmentInCatalog(eqMap, itemId))
    : undefined
  const isEquipment = itemId.startsWith('equipment.') || eqDef !== undefined
  if (isEquipment) {
    const eqBase = resolveEquipmentBaseSellPrice(itemId, eqDef)
    if (eqBase > 0) {
      const enhancementLevel = parseEnhancementVariant(variant)
      const protectionPrice = resolveProtectionUnitPrice(eqBase, eqDef, itemMap, eqMap)
      return calculateEquipmentSellPrice(eqBase, protectionPrice, enhancementLevel)
    }
  }

  const itemDef = itemMap
    ? (itemMap instanceof Map ? itemMap.get(itemId) : findItemInCatalog(itemMap, itemId))
    : undefined
  if (itemDef?.sellPrice && itemDef.sellPrice > 0) {
    if (isFabao(itemId)) return calculateEquipmentSellPrice(itemDef.sellPrice, itemDef.sellPrice, parseEnhancementVariant(variant))
    return itemDef.sellPrice
  }

  const defaultDef = resolveDefaultItemDefinition(itemId)
  if (defaultDef?.sellPrice && defaultDef.sellPrice > 0) {
    return defaultDef.sellPrice
  }

  const manualFallback = computeManualFallbackSellPrice(itemId)
  if (manualFallback > 0) {
    return manualFallback
  }

  return 0
}

interface InventoryDisplayEntry {
  item: InventoryItem
  definition?: ItemDefinition
  equipmentDef?: CombatEquipmentDefinition
  locateKey: string
  unitPrice: number
  occupiedCount: number
}

interface InventoryDisplayGroup {
  key: InventoryGroupKey
  entries: InventoryDisplayEntry[]
  totalValue: number
}

/** 只在背包、目录或语言变化时准备陈列。名称、等级和单价只解析一次，不进入排序比较器。 */
export function prepareInventoryGroups(
  inventory: readonly InventoryItem[],
  items: readonly ItemDefinition[],
  equipment: readonly CombatEquipmentDefinition[],
  t: TFunction,
) {
  const itemMap = getItemMap(items)
  const eqMap = getEquipmentMap(equipment)
  const compareName = new Intl.Collator(isExternalLocaleActive() ? 'en' : 'zh-CN').compare
  type SortRow = InventoryDisplayEntry & { tier: number; level: number; label: string }
  const buckets = new Map<InventoryGroupKey, SortRow[]>()
  for (const item of inventory) {
    if (item.amount <= 0) continue
    const key = resolveInventoryGroup(item.itemId, items, equipment)
    const definition = itemMap.get(item.itemId)
    const equipmentDef = eqMap.get(item.itemId)
    const level = parseEnhancementVariant(item.variant)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = []
      buckets.set(key, bucket)
    }
    bucket.push({
      item, definition, equipmentDef, level,
      tier: equipmentDef?.tier ?? definition?.tier ?? item.tier ?? 1,
      label: resolveAssetName(t, item.itemId, item.name),
      locateKey: `${item.itemId}#${level}`,
      unitPrice: resolveInventoryItemUnitPrice(item.itemId, item.variant, itemMap, eqMap),
      occupiedCount: 0,
    })
  }
  return INVENTORY_GROUP_ORDER.map(key => {
    const entries = buckets.get(key) ?? []
    entries.sort((a, b) =>
      b.tier - a.tier || b.level - a.level || compareName(a.label, b.label) || a.item.itemId.localeCompare(b.item.itemId))
    return { key, entries }
  })
}

/** 穿戴或强化锁变化时仅重算可用量和总价。格子与小计复用同一份单价及强化等级。 */
export function availableInventoryGroups(
  sorted: readonly Pick<InventoryDisplayGroup, 'key' | 'entries'>[],
  occupiedCounts: ReadonlyMap<string, number>,
): InventoryDisplayGroup[] {
  const groups: InventoryDisplayGroup[] = []
  for (const group of sorted) {
    const entries: InventoryDisplayEntry[] = []
    let totalValue = 0
    for (const entry of group.entries) {
      const occupiedCount = occupiedCounts.get(entry.locateKey) ?? 0
      const available = entry.item.amount - occupiedCount
      if (available <= 0) continue
      entries.push(occupiedCount ? { ...entry, occupiedCount } : entry)
      if (entry.unitPrice > 0) totalValue += available * entry.unitPrice
    }
    if (entries.length) groups.push({ key: group.key, entries, totalValue })
  }
  return groups
}

/**
 * 解析队列条目当前关联的目标强化等级（与服务端 `EnhancementRules.ResolveEnhancementLevel` 同口径）：
 * 优先取服务端已追踪的 `enhancementCurrentLevel`，尚未开轮或秘法队列回退意图参数 `parameters.initialLevel`，缺省 0。
 */
export function resolveQueueEntryEnhancementLevel(
  entry?: Pick<QueueEntry, 'enhancementCurrentLevel' | 'parameters'> | null,
): number {
  const raw = typeof entry?.enhancementCurrentLevel === 'number' && Number.isFinite(entry.enhancementCurrentLevel)
    ? entry.enhancementCurrentLevel
    : (typeof entry?.parameters?.initialLevel === 'number' && Number.isFinite(entry.parameters.initialLevel)
        ? entry.parameters.initialLevel
        : 0)
  return Math.max(0, Math.min(ENHANCE_MAX_LEVEL, Math.floor(raw)))
}

/**
 * 汇总当前所有被占用的装备实例数量（已穿戴 + 正在进行装备强化锁定的装备）：
 * 复合键为 `${itemId}#${enhancementLevel}`。
 * 严格与服务端 `EnhancementRules.CountOccupied` 同口径：仅 `enhance.equipment` 锁定目标件，
 * 同属 `enhancement` 大类的秘法行动（化灵/分解/转化）不锁定物品。
 * 背包陈列、挑选器与槽位装配中，可支配数量 = 钱包持存 - 该占用计数。
 */
export function collectOccupiedEquipmentCounts(
  combatEquipment?: readonly EquippedItem[],
  queueEntries?: readonly QueueEntry[],
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const eq of combatEquipment ?? []) {
    const key = `${eq.itemId}#${Math.max(0, Math.floor(eq.enhancementLevel))}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const qEntry of queueEntries ?? []) {
    if (qEntry.actionId === ENHANCE_ACTION_ID && qEntry.targetItemId) {
      const level = resolveQueueEntryEnhancementLevel(qEntry)
      const key = `${qEntry.targetItemId}#${level}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
  }
  return counts
}

interface OccupiedCountsCacheSlot {
  equipmentRef: readonly EquippedItem[] | undefined
  queueRef: readonly QueueEntry[] | undefined
  counts: Map<string, number>
}

interface OccupiedEquipmentWeakSlot {
  queueRef: readonly QueueEntry[] | undefined
  counts: Map<string, number>
}

const occupiedWithEquipmentCache = new WeakMap<readonly EquippedItem[], OccupiedEquipmentWeakSlot>()

const occupiedQueueOnlySlot: OccupiedCountsCacheSlot = {
  equipmentRef: undefined,
  queueRef: undefined,
  counts: new Map(),
}

/**
 * 已穿戴/强化锁定占用计数的按引用缓存版本。
 *
 * 背包网格中每个格子都会读取本物品的占用件数，selector 在**每次状态通知**（每条服务端补丁）都会重跑：
 * 若各自重建整表，成本随「背包格数 × 装备与队列长度」放大。这里按两个入参的引用身份缓存，
 * 同一份状态只构建一次表，其余读取退化为 O(1) 查表。返回值只读，调用方不得修改。
 */
function occupiedMapsEqual(left: ReadonlyMap<string, number>, right: ReadonlyMap<string, number>): boolean {
  if (left.size !== right.size) return false
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false
  }
  return true
}

const fabaoOccupied = new WeakMap<Map<string, number>, Map<string, Map<string, number>>>()

/** 省略法宝键时只查装备与强化锁（装配允许复用冻结件）；处置须传键，空槽传空串。 */

export function getOccupiedEquipmentCounts(
  combatEquipment?: readonly EquippedItem[],
  queueEntries?: readonly QueueEntry[],
  fabaoKey?: string,
): Map<string, number> {
  if (fabaoKey !== undefined) {
    const base = getOccupiedEquipmentCounts(combatEquipment, queueEntries)
    // 多场战斗与现穿戴可共用一件；强化锁仍需独占额外件数。
    const keys = new Set<string>()
    if (fabaoKey) keys.add(fabaoKey)
    for (const entry of queueEntries ?? []) {
      for (const key of entry.frozenFabaoKeys ?? []) keys.add(key)
    }
    if (!keys.size) return base
    // 现穿戴、开场预设可能同时订阅同一基表，分别保持选择器结果引用稳定。
    const signature = [...keys].sort().join('|')
    let cache = fabaoOccupied.get(base)
    if (!cache) fabaoOccupied.set(base, cache = new Map())
    const cached = cache.get(signature)
    if (cached) return cached
    const counts = new Map(base)
    for (const key of keys) counts.set(key, (base.get(key) ?? 0) + 1)
    cache.set(signature, counts)
    return counts
  }
  if (combatEquipment === undefined) {
    if (queueEntries === occupiedQueueOnlySlot.queueRef && occupiedQueueOnlySlot.equipmentRef === undefined) {
      return occupiedQueueOnlySlot.counts
    }
    const nextCounts = collectOccupiedEquipmentCounts(undefined, queueEntries)
    if (!occupiedMapsEqual(occupiedQueueOnlySlot.counts, nextCounts)) {
      occupiedQueueOnlySlot.counts = nextCounts
    }
    occupiedQueueOnlySlot.equipmentRef = undefined
    occupiedQueueOnlySlot.queueRef = queueEntries
    return occupiedQueueOnlySlot.counts
  }

  const cached = occupiedWithEquipmentCache.get(combatEquipment)
  if (cached && cached.queueRef === queueEntries) {
    return cached.counts
  }
  const nextCounts = collectOccupiedEquipmentCounts(combatEquipment, queueEntries)
  if (cached) {
    if (!occupiedMapsEqual(cached.counts, nextCounts)) {
      cached.counts = nextCounts
    }
    cached.queueRef = queueEntries
    return cached.counts
  }
  occupiedWithEquipmentCache.set(combatEquipment, { queueRef: queueEntries, counts: nextCounts })
  return nextCounts
}

/**
 * 物品元数据纯数据核心
 */
interface ItemMetaCore {
  glyph: string
  tone: string
  rarity: ItemRarity
  level?: number
  /** 子类型键（左上角品类丝带展示口径；装备类条目即槽位键） */
  subCategory: ItemCategoryKey
  /** 特例覆盖：灵石品质标签「通宝」不随 rarity 推导。 */
  rarityLabelOverride?: 'currency'
}

/**
 * 基础物品静态元数据字典
 */
const ITEM_META_CORES: Record<string, ItemMetaCore> = {
  'item.zongmen-lingpai': { glyph: '令', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'exoticMaterial' },
  // 材料品阶口径（TASK-20261025-08 & 09）：凡品/稀有度按掉落概率决定（普通凡品 tier1，稀有黄/玄品 tier>=2）；
  // 等级（level）按产出源（怪物等级、采集地生态、加工梯队）细化，打破全员 Lv.1 机械感。
  'item.ningxue-grass': { glyph: '草', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'spiritMaterial' },
  'item.peach-wood': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'spiritMaterial' },
  'item.dark-iron': { glyph: '矿', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'mineral' },
  'item.beast-hide': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'exoticMaterial' },
  'item.beast-bone': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'exoticMaterial' },
  'item.morning-dew': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'spiritMaterial' },
  'item.broken-spirit-core': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 4, subCategory: 'exoticMaterial' },
  'item.demon-dan': { glyph: '材', tone: 'green', rarity: 'yellow', level: 12, subCategory: 'exoticMaterial' },
  'item.sha-fang': { glyph: '材', tone: 'green', rarity: 'yellow', level: 12, subCategory: 'exoticMaterial' },
  'item.banling-flower': { glyph: '草', tone: 'gray', rarity: 'mundane', level: 12, subCategory: 'spiritMaterial' },
  'item.yinlingsong-wood': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 14, subCategory: 'spiritMaterial' },
  'item.crimson-copper': { glyph: '矿', tone: 'gray', rarity: 'mundane', level: 15, subCategory: 'mineral' },
  'item.beast-fang': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 14, subCategory: 'exoticMaterial' },
  'item.fire-feather': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 16, subCategory: 'exoticMaterial' },
  'item.soul-talisman': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 18, subCategory: 'exoticMaterial' },
  'item.leiji-talisman': { glyph: '雷', tone: 'cyan', rarity: 'mundane', level: 1, subCategory: 'talisman' },
  'item.shenxing-talisman': { glyph: '风', tone: 'emerald', rarity: 'mundane', level: 6, subCategory: 'talisman' },
  'item.dingshen-talisman': { glyph: '定', tone: 'amber', rarity: 'mundane', level: 10, subCategory: 'talisman' },
  'item.jian-talisman': { glyph: '剑', tone: 'gold', rarity: 'mundane', level: 1, subCategory: 'talisman' },
  'item.nuyan-talisman': { glyph: '焰', tone: 'crimson', rarity: 'yellow', level: 18, subCategory: 'talisman' },
  'item.yinshen-talisman': { glyph: '隐', tone: 'purple', rarity: 'yellow', level: 20, subCategory: 'talisman' },
  'item.jingtao-talisman': { glyph: '涛', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'talisman' },
  'item.xuandun-talisman': { glyph: '盾', tone: 'amber', rarity: 'mystic', level: 30, subCategory: 'talisman' },
  'item.pogang-talisman': { glyph: '破', tone: 'crimson', rarity: 'mystic', level: 30, subCategory: 'talisman' },
  'item.jingsha-talisman': { glyph: '净', tone: 'cyan', rarity: 'mystic', level: 36, subCategory: 'talisman' },
  'item.tiangang-huti-talisman': { glyph: '罡', tone: 'gold', rarity: 'mystic', level: 38, subCategory: 'talisman' },
  'item.juling-formation-disk': { glyph: '阵', tone: 'violet', rarity: 'mundane', level: 1, subCategory: 'formation' },
  'item.tianlei-formation-disk': { glyph: '阵', tone: 'cyan', rarity: 'mundane', level: 9, subCategory: 'formation' },
  'item.mizong-formation-disk': { glyph: '阵', tone: 'emerald', rarity: 'mundane', level: 9, subCategory: 'formation' },
  'item.xuesha-formation-disk': { glyph: '阵', tone: 'crimson', rarity: 'mundane', level: 9, subCategory: 'formation' },
  'item.jingang-formation-disk': { glyph: '阵', tone: 'amber', rarity: 'yellow', level: 18, subCategory: 'formation' },
  'item.gengjin-formation-disk': { glyph: '阵', tone: 'gold', rarity: 'yellow', level: 18, subCategory: 'formation' },
  'item.pojun-formation-disk': { glyph: '阵', tone: 'crimson', rarity: 'mystic', level: 30, subCategory: 'formation' },
  'item.fentian-formation-disk': { glyph: '阵', tone: 'crimson', rarity: 'mystic', level: 30, subCategory: 'formation' },
  'item.zhenyue-formation-disk': { glyph: '阵', tone: 'amber', rarity: 'mystic', level: 30, subCategory: 'formation' },
  'item.xueji-formation-disk': { glyph: '祭', tone: 'crimson', rarity: 'earth', level: 40, subCategory: 'formation' },
  'item.broken-blade': { glyph: '材', tone: 'cyan', rarity: 'mystic', level: 20, subCategory: 'exoticMaterial' },
  'item.sha-bone': { glyph: '材', tone: 'cyan', rarity: 'mystic', level: 22, subCategory: 'exoticMaterial' },
  'item.demon-core': { glyph: '材', tone: 'cyan', rarity: 'mystic', level: 24, subCategory: 'exoticMaterial' },
  'item.meteor-fragment': { glyph: '材', tone: 'cyan', rarity: 'mystic', level: 24, subCategory: 'exoticMaterial' },
  'item.black-croc-scale': { glyph: '材', tone: 'cyan', rarity: 'mystic', level: 27, subCategory: 'exoticMaterial' },
  'item.guiche-crimson-plume': { glyph: '材', tone: 'cyan', rarity: 'mystic', level: 28, subCategory: 'exoticMaterial' },
  'item.dragon-pearl': { glyph: '材', tone: 'violet', rarity: 'earth', level: 30, subCategory: 'exoticMaterial' },
  'item.refined-iron': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'refinedMaterial' },
  'item.peach-wood-crystal': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'refinedMaterial' },
  'item.herb-essence': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'refinedMaterial' },
  'item.refined-copper': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 16, subCategory: 'refinedMaterial' },
  'item.spirit-pine-crystal': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 15, subCategory: 'refinedMaterial' },
  'item.banling-essence': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 14, subCategory: 'refinedMaterial' },
  'item.qi-gathering-pill': { glyph: '丹', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'pill' },
  'item.zhixue-powder': { glyph: '丹', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'pill' },
  'item.shunqi-pill': { glyph: '丹', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'pill' },
  'item.tongmai-pill': { glyph: '丹', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'pill' },
  'item.shengji-balm': { glyph: '丹', tone: 'emerald', rarity: 'mundane', level: 9, subCategory: 'pill' },
  'item.ningqi-powder': { glyph: '丹', tone: 'cyan', rarity: 'mundane', level: 9, subCategory: 'pill' },
  'item.huangya-pill': { glyph: '丹', tone: 'gold', rarity: 'yellow', level: 18, subCategory: 'pill' },
  'item.heqi-pill': { glyph: '丹', tone: 'purple', rarity: 'yellow', level: 18, subCategory: 'pill' },
  'item.huiyuan-powder': { glyph: '丹', tone: 'emerald', rarity: 'mundane', level: 1, subCategory: 'pill' },
  'item.xumai-balm': { glyph: '丹', tone: 'emerald', rarity: 'mundane', level: 9, subCategory: 'pill' },
  'item.dahuan-pill': { glyph: '丹', tone: 'gold', rarity: 'yellow', level: 18, subCategory: 'pill' },
  'item.wuling-grass': { glyph: '草', tone: 'emerald', rarity: 'mundane', level: 30, subCategory: 'spiritMaterial' },
  'item.wuling-essence': { glyph: '材', tone: 'emerald', rarity: 'mundane', level: 30, subCategory: 'refinedMaterial' },
  'item.tianshu-qipei': { glyph: '胚', tone: 'violet', rarity: 'heaven', level: 42, subCategory: 'exoticMaterial' },
  'item.fabao-zijinhulu': { glyph: '芦', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.bihuo-yu': { glyph: '玉', tone: 'violet', rarity: 'mystic', level: 12, subCategory: 'exoticMaterial' },
  'item.fabao-bihuozhao': { glyph: '罩', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.cangming-yinsui': { glyph: '髓', tone: 'violet', rarity: 'spirit', level: 54, subCategory: 'exoticMaterial' },
  'item.zhaoying-sha': { glyph: '砂', tone: 'violet', rarity: 'earth', level: 24, subCategory: 'exoticMaterial' },
  'item.fabao-sanshengjing': { glyph: '镜', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.ningshuang-po': { glyph: '魄', tone: 'violet', rarity: 'earth', level: 30, subCategory: 'exoticMaterial' },
  'item.fabao-xuanbingzhu': { glyph: '珠', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.fabao-fantianyin': { glyph: '印', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.changming-yaosui': { glyph: '髓', tone: 'violet', rarity: 'spirit', level: 54, subCategory: 'exoticMaterial' },
  'item.fabao-wanjianxia': { glyph: '匣', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.duanjie-tong': { glyph: '铜', tone: 'violet', rarity: 'mystic', level: 16, subCategory: 'exoticMaterial' },
  'item.fabao-dangmoling': { glyph: '铃', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.fabao-shixuefan': { glyph: '幡', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'refinedMaterial' },
  'item.chaosheng-zao': { glyph: '藻', tone: 'violet', rarity: 'mundane', level: 43, subCategory: 'spiritMaterial' },
  'item.huohuan-sha': { glyph: '纱', tone: 'violet', rarity: 'mundane', level: 44, subCategory: 'spiritMaterial' },
  'item.chenxing-jingsha': { glyph: '砂', tone: 'violet', rarity: 'mundane', level: 44, subCategory: 'mineral' },
  'item.jingxu-cao': { glyph: '草', tone: 'violet', rarity: 'mundane', level: 47, subCategory: 'spiritMaterial' },
  'item.zhenhai-xuantie': { glyph: '铁', tone: 'violet', rarity: 'mundane', level: 50, subCategory: 'mineral' },
  'item.rirong-cao': { glyph: '草', tone: 'violet', rarity: 'mundane', level: 49, subCategory: 'spiritMaterial' },
  'item.dengxin-teng': { glyph: '藤', tone: 'violet', rarity: 'mundane', level: 50, subCategory: 'spiritMaterial' },
  'item.ye-qingtong': { glyph: '铜', tone: 'violet', rarity: 'mundane', level: 51, subCategory: 'mineral' },
  'item.wuying-tai': { glyph: '苔', tone: 'violet', rarity: 'mundane', level: 52, subCategory: 'spiritMaterial' },
  'item.rijing-sha': { glyph: '砂', tone: 'violet', rarity: 'mundane', level: 53, subCategory: 'mineral' },
  'item.fusang-zhi': { glyph: '枝', tone: 'violet', rarity: 'mundane', level: 54, subCategory: 'spiritMaterial' },
  'item.tome.fenchaoshi': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'manualTome' },
  'item.fragment.fenchaoshi': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'manualFragment' },
  'item.tome.huanchaojia': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'manualTome' },
  'item.fragment.huanchaojia': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 43, subCategory: 'manualFragment' },
  'item.tome.weihaijue': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 44, subCategory: 'manualTome' },
  'item.fragment.weihaijue': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 44, subCategory: 'manualFragment' },
  'item.tome.zhaohaijue': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 44, subCategory: 'manualTome' },
  'item.fragment.zhaohaijue': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 44, subCategory: 'manualFragment' },
  'item.tome.duanlangzhan': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 44, subCategory: 'manualTome' },
  'item.fragment.duanlangzhan': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 44, subCategory: 'manualFragment' },
  'item.tome.zhuifengwulianzhan': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'manualTome' },
  'item.fragment.zhuifengwulianzhan': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'manualFragment' },
  'item.tome.lipihuashan': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 48, subCategory: 'manualTome' },
  'item.fragment.lipihuashan': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 48, subCategory: 'manualFragment' },
  'item.tome.wanjianguizong': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'manualTome' },
  'item.fragment.wanjianguizong': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'manualFragment' },
  'item.tome.jieliuzhan': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'manualTome' },
  'item.fragment.jieliuzhan': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'manualFragment' },
  'item.tome.guilanyin': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'manualTome' },
  'item.fragment.guilanyin': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'manualFragment' },
  'item.tome.chenbeizhang': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 47, subCategory: 'manualTome' },
  'item.fragment.chenbeizhang': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 47, subCategory: 'manualFragment' },
  'item.tome.fuhai': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'manualTome' },
  'item.fragment.fuhai': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'manualFragment' },
  'item.tome.zhuyingjue': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 49, subCategory: 'manualTome' },
  'item.fragment.zhuyingjue': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 49, subCategory: 'manualFragment' },
  'item.tome.mingmuzhou': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 49, subCategory: 'manualTome' },
  'item.fragment.mingmuzhou': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 49, subCategory: 'manualFragment' },
  'item.tome.sanhua': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 50, subCategory: 'manualTome' },
  'item.fragment.sanhua': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 50, subCategory: 'manualFragment' },
  'item.tome.liejiahou': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 51, subCategory: 'manualTome' },
  'item.fragment.liejiahou': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 51, subCategory: 'manualFragment' },
  'item.tome.xuandengyin': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 51, subCategory: 'manualTome' },
  'item.fragment.xuandengyin': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 51, subCategory: 'manualFragment' },
  'item.tome.zhaoyingya': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 52, subCategory: 'manualTome' },
  'item.fragment.zhaoyingya': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 52, subCategory: 'manualFragment' },
  'item.tome.fenshenjue': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 53, subCategory: 'manualTome' },
  'item.fragment.fenshenjue': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 53, subCategory: 'manualFragment' },
  'item.tome.tunri': { glyph: '谱', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'manualTome' },
  'item.fragment.tunri': { glyph: '卷', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'manualFragment' },
  'item.tome.jingxijing': { glyph: '谱', tone: 'violet', rarity: 'earth', level: 49, subCategory: 'manualTome' },
  'item.fragment.jingxijing': { glyph: '卷', tone: 'violet', rarity: 'earth', level: 49, subCategory: 'manualFragment' },
  'item.tome.zhenhaijing': { glyph: '谱', tone: 'violet', rarity: 'earth', level: 50, subCategory: 'manualTome' },
  'item.fragment.zhenhaijing': { glyph: '卷', tone: 'violet', rarity: 'earth', level: 50, subCategory: 'manualFragment' },
  'item.tome.zhaoyejing': { glyph: '谱', tone: 'violet', rarity: 'earth', level: 52, subCategory: 'manualTome' },
  'item.fragment.zhaoyejing': { glyph: '卷', tone: 'violet', rarity: 'earth', level: 52, subCategory: 'manualFragment' },
  'item.chaowen-jia': { glyph: '甲', tone: 'violet', rarity: 'mundane', level: 43, subCategory: 'exoticMaterial' },
  'item.chitan-yu': { glyph: '羽', tone: 'violet', rarity: 'mundane', level: 44, subCategory: 'exoticMaterial' },
  'item.jinge-fen': { glyph: '粉', tone: 'violet', rarity: 'mundane', level: 44, subCategory: 'exoticMaterial' },
  'item.chenbei-shi': { glyph: '石', tone: 'violet', rarity: 'mundane', level: 47, subCategory: 'exoticMaterial' },
  'item.duanlian-jin': { glyph: '金', tone: 'violet', rarity: 'mundane', level: 50, subCategory: 'exoticMaterial' },
  'item.chihuo-sui': { glyph: '髓', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'exoticMaterial' },
  'item.jiaolei-zhu': { glyph: '珠', tone: 'violet', rarity: 'heaven', level: 46, subCategory: 'exoticMaterial' },
  'item.sisuo-tongfu': { glyph: '符', tone: 'violet', rarity: 'heaven', level: 52, subCategory: 'exoticMaterial' },
  'item.jinggu-yu': { glyph: '玉', tone: 'violet', rarity: 'heaven', level: 49, subCategory: 'exoticMaterial' },
  'item.canque-haiyin': { glyph: '印', tone: 'violet', rarity: 'spirit', level: 54, subCategory: 'exoticMaterial' },
  'item.suijin-chi': { glyph: '齿', tone: 'violet', rarity: 'mundane', level: 49, subCategory: 'exoticMaterial' },
  'item.huhuo-xin': { glyph: '芯', tone: 'violet', rarity: 'mundane', level: 50, subCategory: 'exoticMaterial' },
  'item.qingtong-liaoya': { glyph: '牙', tone: 'violet', rarity: 'mundane', level: 51, subCategory: 'exoticMaterial' },
  'item.mo-ling': { glyph: '翎', tone: 'violet', rarity: 'mundane', level: 52, subCategory: 'exoticMaterial' },
  'item.yexun-ling': { glyph: '令', tone: 'violet', rarity: 'heaven', level: 51, subCategory: 'exoticMaterial' },
  'item.jiri-zhusha': { glyph: '砂', tone: 'violet', rarity: 'heaven', level: 53, subCategory: 'exoticMaterial' },
  'item.wuying-wei': { glyph: '尾', tone: 'violet', rarity: 'heaven', level: 52, subCategory: 'exoticMaterial' },
  'item.xianri-hui': { glyph: '喙', tone: 'violet', rarity: 'spirit', level: 54, subCategory: 'exoticMaterial' },
  'item.xuanhai-yu': { glyph: '玉', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'exoticMaterial' },
  'item.buye-jinzhi': { glyph: '脂', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'exoticMaterial' },
  'item.yunling-stone': { glyph: '石', tone: 'cyan', rarity: 'mystic', level: 12, subCategory: 'refinedMaterial' },
  'item.xuanyuan-pill': { glyph: '丹', tone: 'emerald', rarity: 'mystic', level: 30, subCategory: 'pill' },
  'item.peiyuan-pill': { glyph: '丹', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'pill' },
  'item.jiuzhuan-pill': { glyph: '丹', tone: 'gold', rarity: 'mystic', level: 30, subCategory: 'pill' },
  'item.taiqing-huajie-pill': { glyph: '丹', tone: 'cyan', rarity: 'earth', level: 42, subCategory: 'pill' },
  'item.yunling-pill': { glyph: '丹', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'pill' },
  'item.xuanming-incense': { glyph: '香', tone: 'purple', rarity: 'mystic', level: 30, subCategory: 'explorationSupply' },
  'item.zhenling-sand': { glyph: '砂', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'enhancementSupply' },
  'currency.spirit-stone': { glyph: '◈', tone: 'gold', rarity: 'heaven', level: 1, subCategory: 'currency', rarityLabelOverride: 'currency' },
  'item.gongde': { glyph: '功', tone: 'gold', rarity: 'heaven', level: 1, subCategory: 'currency', rarityLabelOverride: 'currency' },
  'item.gongde-bound': { glyph: '德', tone: 'gold', rarity: 'heaven', level: 1, subCategory: 'currency', rarityLabelOverride: 'currency' },
  'item.ganwu': { glyph: '悟', tone: 'cyan', rarity: 'heaven', level: 1, subCategory: 'currency', rarityLabelOverride: 'currency' },
  'item.awakening-stone': { glyph: '醒', tone: 'gold', rarity: 'heaven', level: 54, subCategory: 'special' },
  'item.awakening-stone-choice': { glyph: '择', tone: 'gold', rarity: 'heaven', level: 54, subCategory: 'special' },
  'item.storage-bag.broken': { glyph: '囊', tone: 'gold', rarity: 'mundane', level: 1, subCategory: 'special' },
  'item.monthly-card': { glyph: '令', tone: 'gold', rarity: 'heaven', level: 1, subCategory: 'special' },
  'item.mingshi': { glyph: '命', tone: 'jade', rarity: 'yellow', level: 1, subCategory: 'special' },
  'item.tome.heavy-slash': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualTome' },
  'item.universal-fragment': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'manualFragment' },
  'item.fragment.heavy-slash': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualFragment' },
  'item.tome.chain-strike': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 8, subCategory: 'manualTome' },
  'item.fragment.chain-strike': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 8, subCategory: 'manualFragment' },
  'item.tome.palm-lightning': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualTome' },
  'item.fragment.palm-lightning': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualFragment' },
  'item.tome.ganlu': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualTome' },
  'item.fragment.ganlu': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualFragment' },
  'item.tome.blazing-blast': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'manualTome' },
  'item.fragment.blazing-blast': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'manualFragment' },
  'item.tome.taunt': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 5, subCategory: 'manualTome' },
  'item.fragment.taunt': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 5, subCategory: 'manualFragment' },
  'item.tome.heavy-clouds': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 20, subCategory: 'manualTome' },
  'item.fragment.heavy-clouds': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 20, subCategory: 'manualFragment' },
  'item.tome.qingping-melody': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualTome' },
  'item.fragment.qingping-melody': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualFragment' },
  'item.tome.lightning-attraction': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 16, subCategory: 'manualTome' },
  'item.fragment.lightning-attraction': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 16, subCategory: 'manualFragment' },
  'item.tome.pozhen-melody': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualTome' },
  'item.fragment.pozhen-melody': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualFragment' },
  'item.tome.star-piercer': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 24, subCategory: 'manualTome' },
  'item.fragment.star-piercer': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 24, subCategory: 'manualFragment' },
  'item.tome.tuna-gong': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualTome' },
  'item.fragment.tuna-gong': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualFragment' },
  'item.tome.manniu-jin': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 8, subCategory: 'manualTome' },
  'item.fragment.manniu-jin': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 8, subCategory: 'manualFragment' },
  'item.tome.tiebu-shan': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 5, subCategory: 'manualTome' },
  'item.fragment.tiebu-shan': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 5, subCategory: 'manualFragment' },
  'item.tome.feiyan-gong': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualTome' },
  'item.fragment.feiyan-gong': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 2, subCategory: 'manualFragment' },
  'item.tome.qingxin-jue': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'manualTome' },
  'item.fragment.qingxin-jue': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 3, subCategory: 'manualFragment' },
  'item.tome.fenxue-gong': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 14, subCategory: 'manualTome' },
  'item.fragment.fenxue-gong': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 14, subCategory: 'manualFragment' },
  'item.tome.xiaozhoutian-gong': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 20, subCategory: 'manualTome' },
  'item.fragment.xiaozhoutian-gong': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 20, subCategory: 'manualFragment' },
  'item.tome.cunshen-jue': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 16, subCategory: 'manualTome' },
  'item.fragment.cunshen-jue': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 16, subCategory: 'manualFragment' },
  'item.tome.lianjing-huaqi-jue': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualTome' },
  'item.fragment.lianjing-huaqi-jue': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualFragment' },
  'item.tome.xuanyuan-yiqi-gong': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualTome' },
  'item.fragment.xuanyuan-yiqi-gong': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualFragment' },
  'item.gathering-incense': { glyph: '草', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'spiritMaterial' },
  'item.alchemy-flame': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'refinedMaterial' },
  'item.reverse-fate-pill': { glyph: '丹', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'pill' },
  'item.suiling-pill': { glyph: '丹', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'pill' },
  'item.zhuji-pill': { glyph: '丹', tone: 'gold', rarity: 'mystic', level: 31, subCategory: 'pill' },
  'item.dingshen-incense': { glyph: '香', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'explorationSupply' },
  'item.qingling-incense': { glyph: '香', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'explorationSupply' },
  'item.cuiling-powder': { glyph: '粉', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'enhancementSupply' },
  'item.guling-sand': { glyph: '砂', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'enhancementSupply' },
  'equipment.qingfeng-sword': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'weapon' },
  'equipment.pishan-blade': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'weapon' },
  'equipment.shufa-scarf': { glyph: '冠', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'head' },
  'equipment.baina-armor': { glyph: '甲', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'armor' },
  'equipment.zhakou-pants': { glyph: '裤', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'legs' },
  'equipment.fan-tie-dart': { glyph: '匕', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'off-hand' },
  'equipment.tiepi-guard': { glyph: '盾', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'off-hand' },
  'equipment.qingmu-bead': { glyph: '珠', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'off-hand' },
  'equipment.ganlu-flask': { glyph: '壶', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'off-hand' },
  'equipment.shouya-pendant': { glyph: '佩', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'trinket' },
  'equipment.jiujie-staff': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'weapon' },
  'equipment.suxin-zither': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'weapon' },
  'equipment.hunyuan-scarf': { glyph: '冠', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'head' },
  'equipment.suma-robe': { glyph: '甲', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'armor' },
  'equipment.xingqi-pants': { glyph: '裤', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'legs' },
  'equipment.taomu-talisman': { glyph: '佩', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'trinket' },
  'equipment.pogang-sword': { glyph: '武', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'weapon' },
  'equipment.zhansha-blade': { glyph: '武', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'weapon' },
  'equipment.chijin-helmet': { glyph: '冠', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'head' },
  'equipment.yulin-armor': { glyph: '甲', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'armor' },
  'equipment.tazhen-greaves': { glyph: '裤', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'legs' },
  'equipment.jinfeng-scarf': { glyph: '冠', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'head' },
  'equipment.qingpi-armor': { glyph: '甲', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'armor' },
  'equipment.jixing-pants': { glyph: '裤', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'legs' },
  'equipment.zhanfeng-scarf': { glyph: '冠', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'head' },
  'equipment.liegang-armor': { glyph: '甲', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'armor' },
  'equipment.tafeng-pants': { glyph: '裤', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'legs' },
  'equipment.xuantie-dart': { glyph: '匕', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'off-hand' },
  'equipment.xuanjia-guard': { glyph: '盾', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'off-hand' },
  'equipment.yaoling-bead': { glyph: '珠', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'off-hand' },
  'equipment.huichun-bell': { glyph: '铃', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'off-hand' },
  'equipment.chiwen-ring': { glyph: '佩', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'trinket' },
  'equipment.chaoyuan-staff': { glyph: '武', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'weapon' },
  'equipment.songfeng-zither': { glyph: '武', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'weapon' },
  'equipment.ziwu-crown': { glyph: '冠', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'head' },
  'equipment.pichen-shirt': { glyph: '甲', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'armor' },
  'equipment.liuyun-skirt': { glyph: '裤', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'legs' },
  'equipment.juling-pendant': { glyph: '佩', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'trinket' },
  // 稀有材料专属特殊装备
  'equipment.baihu-dagger': { glyph: '匕', tone: 'green', rarity: 'yellow', level: 12, subCategory: 'off-hand' },
  'equipment.rongling-pendant': { glyph: '佩', tone: 'green', rarity: 'yellow', level: 12, subCategory: 'trinket' },
  'equipment.handi-armor': { glyph: '甲', tone: 'green', rarity: 'yellow', level: 16, subCategory: 'armor' },
  'equipment.duanchen-blade': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 20, subCategory: 'weapon' },
  'equipment.mingsha-crown': { glyph: '冠', tone: 'cyan', rarity: 'mystic', level: 22, subCategory: 'head' },
  'equipment.fentian-greaves': { glyph: '裤', tone: 'cyan', rarity: 'mystic', level: 24, subCategory: 'legs' },
  'equipment.demon-core-staff': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 24, subCategory: 'weapon' },
  // 秘境副本专属通关特殊材料与核心装备（品阶高于同级野外特殊装备一阶：12/16 玄品，24/30 地品）
  'item.qingyun-secret-crystal': { glyph: '晶', tone: 'cyan', rarity: 'mystic', level: 12, subCategory: 'exoticMaterial' },
  'item.boundary-spirit-shard': { glyph: '晶', tone: 'cyan', rarity: 'mystic', level: 16, subCategory: 'exoticMaterial' },
  'item.starfall-astral-core': { glyph: '核', tone: 'violet', rarity: 'earth', level: 24, subCategory: 'exoticMaterial' },
  'item.wumeng-sword-soul': { glyph: '石', tone: 'gold', rarity: 'heaven', level: 30, subCategory: 'exoticMaterial' },
  'item.cangwu-tianshu-crystal': { glyph: '晶', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'exoticMaterial' },
  'equipment.qiwu-chengfengzhuye': { glyph: '奇', tone: 'green', rarity: 'yellow', level: 19, subCategory: 'qiwu' },
  'equipment.qiwu-chiyufeisuo': { glyph: '奇', tone: 'green', rarity: 'yellow', level: 19, subCategory: 'qiwu' },
  'equipment.qiwu-dishuitonglou': { glyph: '奇', tone: 'green', rarity: 'yellow', level: 19, subCategory: 'qiwu' },
  'equipment.qiwu-wenyuyaochu': { glyph: '奇', tone: 'green', rarity: 'yellow', level: 19, subCategory: 'qiwu' },
  'equipment.qiwu-cangxiangnang': { glyph: '奇', tone: 'green', rarity: 'yellow', level: 19, subCategory: 'qiwu' },
  'equipment.qiwu-tingfengzhiyuan': { glyph: '奇', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'qiwu' },
  'equipment.qiwu-lueyingqingzhou': { glyph: '奇', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'qiwu' },
  'equipment.qiwu-liushakelou': { glyph: '奇', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'qiwu' },
  'equipment.qiwu-ningluyuzhan': { glyph: '奇', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'qiwu' },
  'equipment.qiwu-suoxianghulu': { glyph: '奇', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'qiwu' },
  'equipment.qiwu-xunshanyunhe': { glyph: '奇', tone: 'violet', rarity: 'earth', level: 42, subCategory: 'qiwu' },
  'equipment.qiwu-poyunjianzhou': { glyph: '奇', tone: 'violet', rarity: 'earth', level: 42, subCategory: 'qiwu' },
  'equipment.qiwu-xingyilouhu': { glyph: '奇', tone: 'violet', rarity: 'earth', level: 42, subCategory: 'qiwu' },
  'equipment.qiwu-yusuidanding': { glyph: '奇', tone: 'violet', rarity: 'earth', level: 42, subCategory: 'qiwu' },
  'equipment.qiwu-yunwenbainaxia': { glyph: '奇', tone: 'violet', rarity: 'earth', level: 42, subCategory: 'qiwu' },
  'equipment.qiwu-zhaohaikunyi': { glyph: '奇', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'qiwu' },
  'equipment.qiwu-zhurijinlun': { glyph: '奇', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'qiwu' },
  'equipment.qiwu-zhouyeshuanggui': { glyph: '奇', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'qiwu' },
  'equipment.qiwu-fusanglianluping': { glyph: '奇', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'qiwu' },
  'equipment.qiwu-shenyingcangzhenxia': { glyph: '奇', tone: 'violet', rarity: 'heaven', level: 54, subCategory: 'qiwu' },
  'equipment.changhu-pendant': { glyph: '佩', tone: 'cyan', rarity: 'mystic', level: 12, subCategory: 'trinket' },
  'equipment.golden-ape-cloak': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 16, subCategory: 'armor' },
  'equipment.starfall-crown': { glyph: '冠', tone: 'violet', rarity: 'earth', level: 24, subCategory: 'head' },
  'equipment.wuyin-spirit-sword': { glyph: '武', tone: 'gold', rarity: 'heaven', level: 30, subCategory: 'weapon' },
  'equipment.cangwu-tianshu-staff': { glyph: '武', tone: 'gold', rarity: 'heaven', level: 30, subCategory: 'weapon' },
  // 一阶野外材料与秘籍（配表 items/manuals 全量对齐，防止未登记条目丢失图标与品类）
  'item.rock-fang': { glyph: '牙', tone: 'gray', rarity: 'mundane', level: 14, subCategory: 'exoticMaterial' },
  'item.water-spirit-core': { glyph: '水', tone: 'gray', rarity: 'mundane', level: 11, subCategory: 'exoticMaterial' },
  'item.thick-beast-hide': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 14, subCategory: 'exoticMaterial' },
  'item.rough-wolf-hide': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 10, subCategory: 'exoticMaterial' },
  'item.golden-ape-bone': { glyph: '骨', tone: 'gray', rarity: 'mundane', level: 16, subCategory: 'exoticMaterial' },
  'item.ape-heart': { glyph: '材', tone: 'green', rarity: 'yellow', level: 16, subCategory: 'exoticMaterial' },
  'item.tome.tide': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 11, subCategory: 'manualTome' },
  'item.fragment.tide': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 11, subCategory: 'manualFragment' },
  'item.tome.sui-gang': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 16, subCategory: 'manualTome' },
  'item.fragment.sui-gang': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 16, subCategory: 'manualFragment' },
  'item.tome.zhanyu': { glyph: '谱', tone: 'gold', rarity: 'mystic', level: 30, subCategory: 'manualTome' },
  'item.fragment.zhanyu': { glyph: '卷', tone: 'gold', rarity: 'mystic', level: 30, subCategory: 'manualFragment' },
  'item.tome.yueqian': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualTome' },
  'item.fragment.yueqian': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualFragment' },
  'item.tome.huoyan-fengbao': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 27, subCategory: 'manualTome' },
  'item.fragment.huoyan-fengbao': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 27, subCategory: 'manualFragment' },
  'item.tome.tianlei-po': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualTome' },
  'item.fragment.tianlei-po': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualFragment' },
  'item.tome.zhuoxin': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 25, subCategory: 'manualTome' },
  'item.fragment.zhuoxin': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 25, subCategory: 'manualFragment' },
  'item.tome.shunshan': { glyph: '谱', tone: 'gold', rarity: 'mystic', level: 30, subCategory: 'manualTome' },
  'item.fragment.shunshan': { glyph: '卷', tone: 'gold', rarity: 'mystic', level: 30, subCategory: 'manualFragment' },
  'item.tome.shangui-yao': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualTome' },
  'item.fragment.shangui-yao': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualFragment' },
  'item.tome.pojun': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 27, subCategory: 'manualTome' },
  'item.fragment.pojun': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 27, subCategory: 'manualFragment' },
  'item.tome.gangqi-huti': { glyph: '谱', tone: 'gray', rarity: 'mundane', level: 10, subCategory: 'manualTome' },
  'item.fragment.gangqi-huti': { glyph: '卷', tone: 'gray', rarity: 'mundane', level: 10, subCategory: 'manualFragment' },
  'item.tome.benglie': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualTome' },
  'item.fragment.benglie': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'manualFragment' },
  'item.tome.tiangang-duanyue': { glyph: '谱', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualTome' },
  'item.fragment.tiangang-duanyue': { glyph: '卷', tone: 'green', rarity: 'yellow', level: 28, subCategory: 'manualFragment' },
  // 三阶筑基装备、前后段材料与五图新功法秘籍（TASK-20261202-03）
  'equipment.hupo-ring': { glyph: '佩', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'trinket' },
  'equipment.taiqing-pendant': { glyph: '佩', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'trinket' },
  'equipment.jinglian-pendant': { glyph: '佩', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'trinket' },
  'equipment.qimen-pendant': { glyph: '佩', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'trinket' },
  'equipment.dragon-pearl-pendant': { glyph: '佩', tone: 'violet', rarity: 'earth', level: 30, subCategory: 'trinket' },
  'equipment.jiying-armor': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.qingming-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.zhenyue-armor': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.xuanji-armor': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.taiqing-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.lingxiao-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.jinglian-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.liuguang-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.xuanzhuan-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.qimen-robe': { glyph: '甲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'armor' },
  'equipment.jiying-scarf': { glyph: '冠', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'head' },
  'equipment.qingming-crown': { glyph: '冠', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'head' },
  'equipment.zhenyue-helmet': { glyph: '冠', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'head' },
  'equipment.taiqing-crown': { glyph: '冠', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'head' },
  'equipment.qingming-pants': { glyph: '胫', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'legs' },
  'equipment.xuanji-greaves': { glyph: '胫', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'legs' },
  'equipment.lingxiao-skirt': { glyph: '胫', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'legs' },
  'equipment.jiying-dagger': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.xuantie-buckler': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.xuanji-shield': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.xuanling-bead': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.lingxiao-bead': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.biyu-censer': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.xuanzhuan-pouch': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'off-hand' },
  'equipment.black-croc-shield': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 27, subCategory: 'off-hand' },
  'equipment.guiche-crimson-fan': { glyph: '器', tone: 'cyan', rarity: 'mystic', level: 28, subCategory: 'off-hand' },
  'equipment.jindan-01': { glyph: '武', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'weapon' },
  'equipment.jindan-02': { glyph: '甲', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'armor' },
  'equipment.jindan-03': { glyph: '冠', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'head' },
  'equipment.jindan-04': { glyph: '器', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-05': { glyph: '武', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'weapon' },
  'equipment.jindan-06': { glyph: '甲', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'armor' },
  'equipment.jindan-07': { glyph: '冠', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'head' },
  'equipment.jindan-08': { glyph: '胫', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'legs' },
  'equipment.jindan-09': { glyph: '佩', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'trinket' },
  'equipment.jindan-10': { glyph: '武', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'weapon' },
  'equipment.jindan-11': { glyph: '甲', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'armor' },
  'equipment.jindan-12': { glyph: '冠', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'head' },
  'equipment.jindan-13': { glyph: '器', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-16': { glyph: '胫', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'legs' },
  'equipment.jindan-21': { glyph: '器', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-22': { glyph: '武', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'weapon' },
  'equipment.jindan-23': { glyph: '甲', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'armor' },
  'equipment.jindan-24': { glyph: '胫', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'legs' },
  'equipment.jindan-25': { glyph: '器', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-27': { glyph: '武', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'weapon' },
  'equipment.jindan-28': { glyph: '甲', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'armor' },
  'equipment.jindan-29': { glyph: '佩', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'trinket' },
  'equipment.jindan-32': { glyph: '器', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-33': { glyph: '武', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'weapon' },
  'equipment.jindan-34': { glyph: '甲', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'armor' },
  'equipment.jindan-38': { glyph: '佩', tone: 'violet', rarity: 'earth', level: 43, subCategory: 'trinket' },
  'equipment.jindan-39': { glyph: '器', tone: 'gold', rarity: 'heaven', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-40': { glyph: '佩', tone: 'gold', rarity: 'heaven', level: 43, subCategory: 'trinket' },
  'equipment.jindan-41': { glyph: '冠', tone: 'gold', rarity: 'heaven', level: 43, subCategory: 'head' },
  'equipment.jindan-42': { glyph: '器', tone: 'gold', rarity: 'heaven', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-43': { glyph: '器', tone: 'violet', rarity: 'spirit', level: 43, subCategory: 'off-hand' },
  'equipment.jindan-44': { glyph: '佩', tone: 'violet', rarity: 'spirit', level: 43, subCategory: 'trinket' },
  'item.daohaizhutai': { glyph: '胎', tone: 'violet', rarity: 'spirit', level: 54, subCategory: 'exoticMaterial' },
  'item.buxidengxin': { glyph: '心', tone: 'violet', rarity: 'spirit', level: 54, subCategory: 'exoticMaterial' },
  'equipment.jiying-sword': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.qingming-greatsword': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.zhenyue-blade': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.xuanji-blade': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.taiqing-staff': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.lingxiao-staff': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.jinglian-zither': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.liuguang-zither': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.xuanzhuan-brush': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'equipment.bagua-disk': { glyph: '武', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'weapon' },
  'item.tome.jinghong': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 35, subCategory: 'manualTome' },
  'item.fragment.jinghong': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 35, subCategory: 'manualFragment' },
  'item.tome.fuyue': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 38, subCategory: 'manualTome' },
  'item.fragment.fuyue': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 38, subCategory: 'manualFragment' },
  'item.tome.zhuiyue': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 34, subCategory: 'manualTome' },
  'item.fragment.zhuiyue': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 34, subCategory: 'manualFragment' },
  'item.tome.huanxisha': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 36, subCategory: 'manualTome' },
  'item.fragment.huanxisha': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 36, subCategory: 'manualFragment' },
  'item.tome.guixu': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 39, subCategory: 'manualTome' },
  'item.fragment.guixu': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 39, subCategory: 'manualFragment' },
  'item.tome.jingzhe': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 39, subCategory: 'manualTome' },
  'item.fragment.jingzhe': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 39, subCategory: 'manualFragment' },
  'item.tome.leijie': { glyph: '谱', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualTome' },
  'item.fragment.leijie': { glyph: '卷', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualFragment' },
  'item.tome.yuhuo-zhiwang': { glyph: '谱', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualTome' },
  'item.fragment.yuhuo-zhiwang': { glyph: '卷', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualFragment' },
  'item.tome.shuangji-yin': { glyph: '谱', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualTome' },
  'item.fragment.shuangji-yin': { glyph: '卷', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualFragment' },
  'item.tome.shuangji-yang': { glyph: '谱', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualTome' },
  'item.fragment.shuangji-yang': { glyph: '卷', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'manualFragment' },
  'item.tome.taibai-jianjing': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 42, subCategory: 'manualTome' },
  'item.fragment.taibai-jianjing': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 42, subCategory: 'manualFragment' },
  'item.tome.ziwei-dongxuan': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 36, subCategory: 'manualTome' },
  'item.fragment.ziwei-dongxuan': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 36, subCategory: 'manualFragment' },
  'item.tome.xuanyue-zhenyuan': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 34, subCategory: 'manualTome' },
  'item.fragment.xuanyue-zhenyuan': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 34, subCategory: 'manualFragment' },
  'item.tome.huangting-jing': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 38, subCategory: 'manualTome' },
  'item.fragment.huangting-jing': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 38, subCategory: 'manualFragment' },
  'item.tome.yinfu-jing': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 39, subCategory: 'manualTome' },
  'item.fragment.yinfu-jing': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 39, subCategory: 'manualFragment' },
  'item.tome.chengfeng-yuxu': { glyph: '谱', tone: 'cyan', rarity: 'mystic', level: 35, subCategory: 'manualTome' },
  'item.fragment.chengfeng-yuxu': { glyph: '卷', tone: 'cyan', rarity: 'mystic', level: 35, subCategory: 'manualFragment' },
  'item.hanxuan-iron': { glyph: '矿', tone: 'gray', rarity: 'mundane', level: 30, subCategory: 'mineral' },
  'item.qingming-wood': { glyph: '木', tone: 'gray', rarity: 'mundane', level: 30, subCategory: 'spiritMaterial' },
  'item.xuanyu-ore': { glyph: '矿', tone: 'gray', rarity: 'mundane', level: 34, subCategory: 'mineral' },
  'item.cangwu-vine': { glyph: '木', tone: 'gray', rarity: 'mundane', level: 34, subCategory: 'spiritMaterial' },
  'item.refined-hanxuan-iron': { glyph: '精', tone: 'gray', rarity: 'mundane', level: 30, subCategory: 'refinedMaterial' },
  'item.qingming-wood-crystal': { glyph: '精', tone: 'gray', rarity: 'mundane', level: 30, subCategory: 'refinedMaterial' },
  'item.xuanyu-essence': { glyph: '精', tone: 'gray', rarity: 'mundane', level: 34, subCategory: 'refinedMaterial' },
  'item.cangwu-brocade': { glyph: '精', tone: 'gray', rarity: 'mundane', level: 34, subCategory: 'refinedMaterial' },
  'item.xuanjia-shell': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 34, subCategory: 'exoticMaterial' },
  'item.chixiao-feather': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 35, subCategory: 'exoticMaterial' },
  'item.ruin-seal': { glyph: '材', tone: 'gray', rarity: 'mundane', level: 36, subCategory: 'exoticMaterial' },
  'item.xuanyu-beast-core': { glyph: '材', tone: 'violet', rarity: 'earth', level: 38, subCategory: 'exoticMaterial' },
  'item.zixiao-thunder-crystal': { glyph: '材', tone: 'violet', rarity: 'earth', level: 39, subCategory: 'exoticMaterial' },
  'item.taigu-xuan-heart': { glyph: '材', tone: 'gold', rarity: 'heaven', level: 42, subCategory: 'exoticMaterial' },
  // 一阶武器 / 护具 / 法宝（配表 equipment 全量对齐，9 级一阶装备）
  'equipment.xuantie-sword': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'weapon' },
  'equipment.piyan-blade': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'weapon' },
  'equipment.kuteng-staff': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'weapon' },
  'equipment.mingquan-zither': { glyph: '武', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'weapon' },
  'equipment.xuantie-headband': { glyph: '冠', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'head' },
  'equipment.suozi-armor': { glyph: '甲', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'armor' },
  'equipment.diejia-leggings': { glyph: '裤', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'legs' },
  'equipment.canglang-cap': { glyph: '冠', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'head' },
  'equipment.canglang-vest': { glyph: '甲', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'armor' },
  'equipment.canglang-pants': { glyph: '裤', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'legs' },
  'equipment.liuyun-ribbon': { glyph: '冠', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'head' },
  'equipment.bishui-robe': { glyph: '甲', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'armor' },
  'equipment.zhishui-pants': { glyph: '裤', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'legs' },
  'equipment.tiemu-shield': { glyph: '盾', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'off-hand' },
  'equipment.ningshui-charm': { glyph: '符', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'off-hand' },
  'equipment.canglang-ring': { glyph: '佩', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'trinket' },
  'equipment.bibo-pendant': { glyph: '佩', tone: 'gray', rarity: 'mundane', level: 9, subCategory: 'trinket' },
  // 七技艺工具（tool-<techniqueId> 专属槽位；品类经 tool- 归一双字显示「工具」）
  'equipment.tool-herb-hoe': { glyph: '草', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-prospect-compass': { glyph: '矿', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-flame-ding': { glyph: '鼎', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-forge-hammer': { glyph: '锤', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-talisman-brush': { glyph: '笔', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-formation-flag': { glyph: '旗', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-quench-anvil': { glyph: '砧', tone: 'gray', rarity: 'mundane', level: 1, subCategory: 'tool' },
  'equipment.tool-pine-hoe': { glyph: '锄', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-copper-pick': { glyph: '镐', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-copper-ding': { glyph: '鼎', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-copper-tongs': { glyph: '钳', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-pine-brush': { glyph: '笔', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-pine-flag': { glyph: '旗', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-copper-hammer': { glyph: '锤', tone: 'green', rarity: 'yellow', level: 18, subCategory: 'tool' },
  'equipment.tool-jade-spade': { glyph: '铲', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
  'equipment.tool-xuanjing-pick': { glyph: '镐', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
  'equipment.tool-xuanyan-furnace': { glyph: '炉', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
  'equipment.tool-zhenyue-tongs': { glyph: '钳', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
  'equipment.tool-zihao-brush': { glyph: '笔', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
  'equipment.tool-jiugong-flag': { glyph: '旗', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
  'equipment.tool-zhenling-hammer': { glyph: '锤', tone: 'cyan', rarity: 'mystic', level: 30, subCategory: 'tool' },
}

/**
 * 根据物品 ID 解析带多语言文案的完整物品元数据
 * @param itemId 物品唯一标识
 */
export function resolveItemMetadata(itemId: string, t = getT()): ItemMetadata | undefined {
  const core = ITEM_META_CORES[itemId]
  // 名称与描述的唯一真源是 i18n 词典；静态元数据表只承载图标/品质/品类等非文本信息。
  // 新配表条目即使尚未登记静态元数据，也必须拿到可读文本，禁止回退原始 ID。
  const label = readableEntityName(itemId, t(`game.item.${itemId}.label`))
  const description = hasTranslation(`game.item.${itemId}.description`)
    ? t(`game.item.${itemId}.description`)
    : undefined

  if (core) {
    const rawTier = core.rarity
      ? ITEM_GRADE_ORDER.indexOf(core.rarity) + 1
      : 1
    const tier = Math.max(1, Math.min(8, rawTier))
    const grade = resolveItemGrade(tier)
    const level = core.level ?? 1

    return {
      label: label ?? t('common.unknownName.item'),
      glyph: core.glyph,
      tone: core.tone,
      category: resolveItemCategoryLabel(core.subCategory, t),
      rarity: core.rarity ?? grade.rarity,
      rarityLabel: t(`game.rarityLabel.${core.rarityLabelOverride ?? core.rarity ?? grade.rarity}`),
      tier,
      level,
      description: description ?? '',
    }
  }

  if (itemId.startsWith('equipment.')) {
    // 静态元数据未登记的装备：名称走词典，品质/等阶按静态兜底定义推导。
    const fallback = EQUIPMENT_MAP[itemId]
    const tier = Math.max(1, fallback?.tier ?? 1)
    const grade = resolveItemGrade(tier)
    return {
      label: resolveAssetName(t, itemId, label, fallback?.name),
      glyph: '武',
      tone: 'gray',
      category: resolveItemCategoryLabel(fallback?.slot ?? 'equipment', t),
      rarity: grade.rarity,
      rarityLabel: grade.label,
      tier,
      level: fallback?.level ?? 1,
      description: description ?? fallback?.description ?? '',
    }
  }

  if (itemId.startsWith('item.tome.') || itemId.startsWith('item.fragment.')) {
    const isTome = itemId.startsWith('item.tome.')
    return {
      label: label ?? t('common.unknownName.item'),
      glyph: isTome ? '谱' : '卷',
      tone: 'gray',
      category: resolveItemCategoryLabel(isTome ? 'manualTome' : 'manualFragment', t),
      rarity: 'mundane',
      rarityLabel: t('game.rarityLabel.mundane'),
      tier: 1,
      level: 1,
      description: description ?? '',
    }
  }

  // 普通物品（材料/丹药/消耗品）：词典有词条即可展示，图标与品类取中性兜底。
  if (label !== undefined || description !== undefined) {
    return {
      label: label ?? t('common.unknownName.item'),
      glyph: '·',
      tone: 'gold',
      category: resolveItemCategoryLabel(undefined, t),
      rarity: 'mundane',
      rarityLabel: t('game.rarityLabel.mundane'),
      tier: 1,
      level: 1,
      description: description ?? '',
    }
  }

  return undefined
}

/** 静态兜底物品定义：服务端 catalog 未下发对应条目时，保证常用消耗品仍可展示与解算 */
const DEFAULT_ITEM_DEFINITIONS: Record<string, Partial<ItemDefinition>> = {
  'item.qi-gathering-pill': {
    itemId: 'item.qi-gathering-pill',
    name: '引气丹',
    description: '丹光淡青，引气归真。\n修炼收益提高 30%，持续 300 秒。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 1,
    level: 1,
    sellPrice: 30,
    isTradable: true,
    usableBars: ['exploration'],
    durationSeconds: 300,
    isContinuous: true,
    cultivationMultiplier: 1.3,
  },
  'item.zhixue-powder': {
    itemId: 'item.zhixue-powder',
    name: '止血散',
    description: '草木凝朱粉，敷之血自宁。\n获得持续 30 秒的「止血散·回春」：每 5 秒恢复 36 点气血，伤害减免提高 4.8%。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 1,
    level: 1,
    sellPrice: 82,
    isTradable: true,
    usableBars: ['combat'],
    cooldownSeconds: 60,
    hitpointRestore: 0,
    buffEffects: [
      {
        buffId: 'buff.zhixue',
        name: '止血散·回春',
        durationSeconds: 30,
        hpRegen: 36,
        damageAbsorptionPoints: 5,
      },
    ],
  },
  'item.shunqi-pill': {
    itemId: 'item.shunqi-pill',
    name: '顺气丸',
    description: '丸转清凉顺气脉。\n获得持续 30 秒的「顺气丸·凝神」：每 5 秒恢复 24 点灵力，攻击速度提高 5%。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 1,
    level: 1,
    sellPrice: 88,
    isTradable: true,
    usableBars: ['combat'],
    cooldownSeconds: 60,
    buffEffects: [
      {
        buffId: 'buff.shunqi',
        name: '顺气丸·凝神',
        durationSeconds: 30,
        mpRegen: 24,
        attackSpeedPoints: 5,
      },
    ],
  },
  'item.huiyuan-powder': {
    itemId: 'item.huiyuan-powder',
    name: '回元散',
    description: '活血回元，立济危急。\n气血不高于 70% 时自动使用，立即按当前每 5 秒气血回复量的 300% 恢复气血。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 1,
    level: 1,
    sellPrice: 85,
    isTradable: true,
    usableBars: ['combat'],
    cooldownSeconds: 60,
    hitpointRestore: 0,
    hitpointRestoreRegenRatio: 3,
    triggers: [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 70 }],
  },
  'item.xumai-balm': {
    itemId: 'item.xumai-balm',
    name: '续脉膏',
    description: '续筋接脉，生机勃发。\n气血不高于 70% 时自动使用，立即按当前每 5 秒气血回复量的 400% 恢复气血。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 1,
    level: 9,
    sellPrice: 185,
    isTradable: true,
    usableBars: ['combat'],
    cooldownSeconds: 60,
    hitpointRestore: 0,
    hitpointRestoreRegenRatio: 4,
    triggers: [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 70 }],
  },
  'item.dahuan-pill': {
    itemId: 'item.dahuan-pill',
    name: '大还丹',
    description: '丹火归真，起死回生。\n气血不高于 70% 时自动使用，立即按当前每 5 秒气血回复量的 500% 恢复气血。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 2,
    level: 18,
    sellPrice: 490,
    isTradable: true,
    usableBars: ['combat'],
    cooldownSeconds: 60,
    hitpointRestore: 0,
    hitpointRestoreRegenRatio: 5,
    triggers: [{ dependency: 'self', condition: 'current-hp-percentage', comparator: 'less-than-equal', value: 70 }],
  },
  'item.tongmai-pill': {
    itemId: 'item.tongmai-pill',
    name: '通脉丹',
    description: '紫纹锁丹，药透经络。\n修炼收益提高 50%，持续 300 秒。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 2,
    level: 18,
    sellPrice: 182,
    isTradable: true,
    usableBars: ['exploration'],
    durationSeconds: 300,
    isContinuous: true,
    cultivationMultiplier: 1.5,
  },
  'item.gathering-incense': {
    itemId: 'item.gathering-incense',
    name: '寻灵香',
    description: '青烟袅袅起，引路觅灵踪。\n采集产出提高 50%，持续 300 秒。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'explorationSupply',
    tier: 1,
    level: 1,
    sellPrice: 20,
    isTradable: true,
    usableBars: ['exploration'],
    durationSeconds: 300,
    isContinuous: true,
    gatheringMultiplier: 1.5,
  },
  'item.alchemy-flame': {
    itemId: 'item.alchemy-flame',
    name: '地火引',
    description: '地火苗藏玉管中。\n炼丹产出提高 25%，持续 300 秒。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'alchemySupply',
    tier: 1,
    level: 1,
    sellPrice: 22,
    isTradable: true,
    usableBars: ['alchemy'],
    durationSeconds: 300,
    isContinuous: true,
    alchemyMultiplier: 1.25,
  },
  'item.reverse-fate-pill': {
    itemId: 'item.reverse-fate-pill',
    name: '逆命丹',
    description: '丹成可暂借一线天命。\n逆天改命时消耗 1 枚，底蕴消耗由 25% 降至 5%。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 2,
    level: 18,
    sellPrice: 0,
    isTradable: true,
  },
  'item.suiling-pill': {
    itemId: 'item.suiling-pill',
    name: '碎灵丹',
    description: '丹火裂灵，归元重开。\n已开过天门者服用后清空当前灵根、将逆天改命次数归零，并回到未开天门状态获得一次免费重抽机会（不改动境界与修为）。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 2,
    level: 18,
    sellPrice: 0,
    isTradable: true,
  },
  'item.zhuji-pill': {
    itemId: 'item.zhuji-pill',
    name: '筑基丹',
    description: '丹蕴厚土，道基自坚。\n直接使用每枚获得 500 万底蕴；凝练根基时最多抵扣 80% 修为消耗（每枚抵扣 1000 万，向上取整）。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'pill',
    tier: 3,
    level: 31,
    sellPrice: 0,
    isTradable: true,
  },
  'item.dingshen-incense': {
    itemId: 'item.dingshen-incense',
    name: '定神香',
    description: '幽香定神，百艺自通。\n技艺行动速度提高 30%，持续 300 秒，最多可同时使用 3 份。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'explorationSupply',
    tier: 1,
    level: 1,
    sellPrice: 120,
    isTradable: true,
    usableBars: ['exploration', 'alchemy', 'forging', 'talisman', 'formation', 'enhancement'],
    durationSeconds: 300,
    isContinuous: true,
    stackableSlotCount: 3,
    techniqueSpeedRatio: 0.3,
  },
  'item.qingling-incense': {
    itemId: 'item.qingling-incense',
    name: '青灵香',
    description: '青木凝芯，神通灵犀。\n技艺行动速度提高 50%，持续 300 秒，最多可同时使用 3 份。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'explorationSupply',
    tier: 2,
    level: 18,
    sellPrice: 380,
    isTradable: true,
    usableBars: ['exploration', 'alchemy', 'forging', 'talisman', 'formation', 'enhancement'],
    durationSeconds: 300,
    isContinuous: true,
    stackableSlotCount: 3,
    techniqueSpeedRatio: 0.5,
  },
  'item.cuiling-powder': {
    itemId: 'item.cuiling-powder',
    name: '淬灵粉',
    description: '淬灵生辉，抚平微瑕。\n强化成功率提高 3%，持续 300 秒；同类辅料效果不可叠加。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'enhancementSupply',
    tier: 1,
    level: 1,
    sellPrice: 44,
    isTradable: true,
    usableBars: ['enhancement'],
    durationSeconds: 300,
    isContinuous: true,
    enhancementSuccessBonus: 0.03,
    uniqueEffectType: 1,
  },
  'item.guling-sand': {
    itemId: 'item.guling-sand',
    name: '固灵砂',
    description: '金砂固胎，脉络贯通。\n强化成功率提高 5%，持续 300 秒；同类辅料效果不可叠加。',
    kind: 'consumable',
    category: 'consumable',
    subCategory: 'enhancementSupply',
    tier: 2,
    level: 18,
    sellPrice: 450,
    isTradable: true,
    usableBars: ['enhancement'],
    durationSeconds: 300,
    isContinuous: true,
    enhancementSuccessBonus: 0.05,
    uniqueEffectType: 1,
  },
  'item.awakening-stone': {
    itemId: 'item.awakening-stone',
    name: '觉醒石',
    description: '天地通玄，宿慧初开。\n蕴含先天气运的玄奥灵石。使用后可随机觉醒一项先天特质；若已拥有，则为该特质注入领悟经验，促其突破升阶。',
    kind: 'material',
    category: 'special',
    subCategory: 'special',
    tier: 5,
    level: 54,
    sellPrice: 100,
    isTradable: true,
  },
  'item.awakening-stone-choice': {
    itemId: 'item.awakening-stone-choice',
    name: '自选觉醒石',
    description: '通玄定慧，宿命可择。\n蕴含定向觉醒之力的天品奇石。使用后可指定一项先天特质，并将本次消耗的每颗觉醒石逐颗注入该特质。',
    kind: 'material',
    category: 'special',
    subCategory: 'special',
    tier: 5,
    level: 54,
    sellPrice: 500,
    isTradable: true,
  },
  'item.storage-bag.broken': {
    itemId: 'item.storage-bag.broken',
    name: '破损的储物袋',
    description: '岁月磨蚀的低阶储物袋，袋口符印残缺，内有乾坤封存。\n使用后可尝试破除残余封禁，获取封存于其中的灵石、功德与珍稀机缘。',
    kind: 'material',
    category: 'special',
    subCategory: 'special',
    tier: 1,
    level: 1,
    sellPrice: 50,
    isTradable: true,
  },
  'item.ganwu': {
    itemId: 'item.ganwu',
    name: '感悟',
    description: '百艺精进间凝就的道途灵光，系于己身，不可易手亦不可弃置。\n炼制逆命丹、筑基丹须消耗对应数值的感悟；亦可直接使用，按 1:1 转化为底蕴。',
    kind: 'material',
    category: 'currency',
    subCategory: 'currency',
    tier: 5,
    level: 1,
    sellPrice: 0,
    isTradable: false,
  },
}

/** 静态兜底装备定义：服务端 catalog 未下发对应条目时，保证等阶1/2 装备仍可展示属性 */
const DEFAULT_EQUIPMENT_DEFINITIONS: Record<string, Partial<CombatEquipmentDefinition>> = {
  'equipment.qingfeng-sword': {
    equipmentId: 'equipment.qingfeng-sword',
    name: '青锋剑',
    slot: 'weapon',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalAttack: 0.2 },
    flatStats: { physicalAttack: 10, accuracy: 10, physicalDamageBonusPoints: 5 },
  },
  'equipment.pishan-blade': {
    equipmentId: 'equipment.pishan-blade',
    name: '劈山刀',
    slot: 'weapon',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalAttack: 0.1, physicalArmor: 0.14 },
    flatStats: { physicalAttack: 8, physicalArmor: 8, threatBonusPoints: 200 },
  },
  'equipment.jiujie-staff': {
    equipmentId: 'equipment.jiujie-staff',
    name: '九节杖',
    slot: 'weapon',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.2 },
    flatStats: { spellAttack: 10, accuracy: 10, spellDamageBonusPoints: 5, skillBonusPoints: 5 },
  },
  'equipment.suxin-zither': {
    equipmentId: 'equipment.suxin-zither',
    name: '素心琴',
    slot: 'weapon',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.14 },
    flatStats: { spellAttack: 8, manapointRegen: 2, healingBonusPoints: 50, spellDamageBonusPoints: 5, skillBonusPoints: 5 },
  },
  'equipment.shufa-scarf': {
    equipmentId: 'equipment.shufa-scarf',
    name: '束发巾',
    slot: 'head',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalArmor: 0.08, spellResistance: 0.02 },
    flatStats: { maxHitpoints: 6, physicalArmor: 4, spellResistance: 2, damageAbsorptionPoints: 2, threatBonusPoints: 100 },
  },
  'equipment.baina-armor': {
    equipmentId: 'equipment.baina-armor',
    name: '百衲甲',
    slot: 'armor',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalArmor: 0.16, spellResistance: 0.04 },
    flatStats: { maxHitpoints: 10, physicalArmor: 8, spellResistance: 2, damageAbsorptionPoints: 2, threatBonusPoints: 150 },
  },
  'equipment.zhakou-pants': {
    equipmentId: 'equipment.zhakou-pants',
    name: '扎口裤',
    slot: 'legs',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalArmor: 0.08, spellResistance: 0.02 },
    flatStats: { physicalArmor: 5, spellResistance: 1, maxHitpoints: 6, damageAbsorptionPoints: 2, threatBonusPoints: 100 },
  },
  'equipment.jinfeng-scarf': {
    equipmentId: 'equipment.jinfeng-scarf',
    name: '劲风巾',
    slot: 'head',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalAttack: 0.08 },
    flatStats: { physicalAttack: 5, accuracy: 3, criticalChance: 2, maxHitpoints: 2, physicalArmor: 2, physicalDamageBonusPoints: 2 },
  },
  'equipment.qingpi-armor': {
    equipmentId: 'equipment.qingpi-armor',
    name: '轻皮甲',
    slot: 'armor',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalAttack: 0.16 },
    flatStats: { physicalAttack: 9, accuracy: 5, criticalChance: 3, maxHitpoints: 3, physicalArmor: 4, physicalDamageBonusPoints: 2 },
  },
  'equipment.jixing-pants': {
    equipmentId: 'equipment.jixing-pants',
    name: '疾行裤',
    slot: 'legs',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalAttack: 0.08 },
    flatStats: { physicalAttack: 5, accuracy: 3, criticalChance: 2, maxHitpoints: 2, physicalArmor: 2, physicalDamageBonusPoints: 2 },
  },
  'equipment.hunyuan-scarf': {
    equipmentId: 'equipment.hunyuan-scarf',
    name: '混元巾',
    slot: 'head',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.08 },
    flatStats: { spellAttack: 5, accuracy: 3, criticalChance: 2, maxHitpoints: 2, spellResistance: 2, spellDamageBonusPoints: 2, skillBonusPoints: 2 },
  },
  'equipment.suma-robe': {
    equipmentId: 'equipment.suma-robe',
    name: '素麻袍',
    slot: 'armor',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.16 },
    flatStats: { spellAttack: 9, accuracy: 5, criticalChance: 3, maxHitpoints: 3, spellResistance: 4, spellDamageBonusPoints: 2, skillBonusPoints: 2 },
  },
  'equipment.xingqi-pants': {
    equipmentId: 'equipment.xingqi-pants',
    name: '行气裤',
    slot: 'legs',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.08 },
    flatStats: { spellAttack: 5, accuracy: 3, criticalChance: 2, maxHitpoints: 2, spellResistance: 2, spellDamageBonusPoints: 2, skillBonusPoints: 2 },
  },
  'equipment.taomu-talisman': {
    equipmentId: 'equipment.taomu-talisman',
    name: '桃木符',
    slot: 'trinket',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.1 },
    flatStats: { criticalChance: 4, manapointRegen: 2 },
  },
  'equipment.fan-tie-dart': {
    equipmentId: 'equipment.fan-tie-dart',
    name: '兽骨匕',
    slot: 'off-hand',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalAttack: 0.1 },
    flatStats: { physicalAttack: 6, accuracy: 6, physicalDamageBonusPoints: 4 },
  },
  'equipment.qingmu-bead': {
    equipmentId: 'equipment.qingmu-bead',
    name: '桃灵珠',
    slot: 'off-hand',
    tier: 1,
    level: 1,
    baseStatRatios: { spellAttack: 0.1 },
    flatStats: { spellAttack: 6, accuracy: 6, spellDamageBonusPoints: 4, skillBonusPoints: 4 },
  },
  'equipment.tiepi-guard': {
    equipmentId: 'equipment.tiepi-guard',
    name: '精铁盾',
    slot: 'off-hand',
    tier: 1,
    level: 1,
    baseStatRatios: { physicalArmor: 0.06, spellResistance: 0.06 },
    flatStats: { maxHitpoints: 10, damageAbsorptionPoints: 4 },
  },
  'equipment.ganlu-flask': {
    equipmentId: 'equipment.ganlu-flask',
    name: '甘露瓶',
    slot: 'off-hand',
    tier: 1,
    level: 1,
    flatStats: { hitpointRegen: 2, manapointRegen: 1, maxManapoints: 10, cooldownReductionPoints: 3, healingBonusPoints: 5 },
  },
  'equipment.pogang-sword': {
    equipmentId: 'equipment.pogang-sword',
    name: '破罡剑',
    slot: 'weapon',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalAttack: 0.32 },
    flatStats: { physicalAttack: 16, accuracy: 16, physicalDamageBonusPoints: 15 },
  },
  'equipment.zhansha-blade': {
    equipmentId: 'equipment.zhansha-blade',
    name: '斩煞刀',
    slot: 'weapon',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalAttack: 0.16, physicalArmor: 0.22 },
    flatStats: { physicalAttack: 13, physicalArmor: 13, threatBonusPoints: 300 },
  },
  'equipment.chaoyuan-staff': {
    equipmentId: 'equipment.chaoyuan-staff',
    name: '朝元杖',
    slot: 'weapon',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.32 },
    flatStats: { spellAttack: 16, accuracy: 16, spellDamageBonusPoints: 15, skillBonusPoints: 15 },
  },
  'equipment.songfeng-zither': {
    equipmentId: 'equipment.songfeng-zither',
    name: '松风琴',
    slot: 'weapon',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.22 },
    flatStats: { spellAttack: 14, manapointRegen: 3, healingBonusPoints: 75, spellDamageBonusPoints: 15, skillBonusPoints: 15 },
  },
  'equipment.xuantie-dart': {
    equipmentId: 'equipment.xuantie-dart',
    name: '赤牙匕',
    slot: 'off-hand',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalAttack: 0.16 },
    flatStats: { physicalAttack: 11, accuracy: 10, physicalDamageBonusPoints: 6 },
  },
  'equipment.yaoling-bead': {
    equipmentId: 'equipment.yaoling-bead',
    name: '曜灵珠',
    slot: 'off-hand',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.16 },
    flatStats: { spellAttack: 11, accuracy: 10, spellDamageBonusPoints: 6, skillBonusPoints: 6 },
  },
  'equipment.xuanjia-guard': {
    equipmentId: 'equipment.xuanjia-guard',
    name: '赤铜盾',
    slot: 'off-hand',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalArmor: 0.1, spellResistance: 0.1 },
    flatStats: { maxHitpoints: 17, damageAbsorptionPoints: 6 },
  },
  'equipment.huichun-bell': {
    equipmentId: 'equipment.huichun-bell',
    name: '回春铃',
    slot: 'off-hand',
    tier: 2,
    level: 18,
    flatStats: { hitpointRegen: 3.5, manapointRegen: 1.5, maxManapoints: 17, cooldownReductionPoints: 5, healingBonusPoints: 6 },
  },
  'equipment.chijin-helmet': {
    equipmentId: 'equipment.chijin-helmet',
    name: '赤金盔',
    slot: 'head',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalArmor: 0.14, spellResistance: 0.04 },
    flatStats: { maxHitpoints: 9, physicalArmor: 6, spellResistance: 4, damageAbsorptionPoints: 2, threatBonusPoints: 150 },
  },
  'equipment.yulin-armor': {
    equipmentId: 'equipment.yulin-armor',
    name: '鱼鳞甲',
    slot: 'armor',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalArmor: 0.26, spellResistance: 0.06 },
    flatStats: { maxHitpoints: 16, physicalArmor: 12, spellResistance: 4, damageAbsorptionPoints: 2, threatBonusPoints: 200 },
  },
  'equipment.tazhen-greaves': {
    equipmentId: 'equipment.tazhen-greaves',
    name: '踏阵胫',
    slot: 'legs',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalArmor: 0.14, spellResistance: 0.04 },
    flatStats: { physicalArmor: 7, spellResistance: 3, maxHitpoints: 9, damageAbsorptionPoints: 2, threatBonusPoints: 150 },
  },
  'equipment.zhanfeng-scarf': {
    equipmentId: 'equipment.zhanfeng-scarf',
    name: '斩风巾',
    slot: 'head',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalAttack: 0.14 },
    flatStats: { physicalAttack: 8, accuracy: 5, criticalChance: 4, maxHitpoints: 3, physicalArmor: 3, physicalDamageBonusPoints: 2 },
  },
  'equipment.liegang-armor': {
    equipmentId: 'equipment.liegang-armor',
    name: '裂罡甲',
    slot: 'armor',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalAttack: 0.26 },
    flatStats: { physicalAttack: 14, accuracy: 8, criticalChance: 5, maxHitpoints: 5, physicalArmor: 6, physicalDamageBonusPoints: 2 },
  },
  'equipment.tafeng-pants': {
    equipmentId: 'equipment.tafeng-pants',
    name: '踏风裤',
    slot: 'legs',
    tier: 2,
    level: 18,
    baseStatRatios: { physicalAttack: 0.14 },
    flatStats: { physicalAttack: 8, accuracy: 5, criticalChance: 4, maxHitpoints: 3, physicalArmor: 3, physicalDamageBonusPoints: 2 },
  },
  'equipment.ziwu-crown': {
    equipmentId: 'equipment.ziwu-crown',
    name: '子午冠',
    slot: 'head',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.14 },
    flatStats: { spellAttack: 8, accuracy: 5, criticalChance: 4, maxHitpoints: 3, spellResistance: 3, spellDamageBonusPoints: 2, skillBonusPoints: 2 },
  },
  'equipment.pichen-shirt': {
    equipmentId: 'equipment.pichen-shirt',
    name: '辟尘衫',
    slot: 'armor',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.26 },
    flatStats: { spellAttack: 14, accuracy: 8, criticalChance: 5, maxHitpoints: 5, spellResistance: 6, spellDamageBonusPoints: 2, skillBonusPoints: 2 },
  },
  'equipment.liuyun-skirt': {
    equipmentId: 'equipment.liuyun-skirt',
    name: '流云裳',
    slot: 'legs',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.14 },
    flatStats: { spellAttack: 8, accuracy: 5, criticalChance: 4, maxHitpoints: 3, spellResistance: 3, spellDamageBonusPoints: 2, skillBonusPoints: 2 },
  },
  'equipment.juling-pendant': {
    equipmentId: 'equipment.juling-pendant',
    name: '聚灵佩',
    slot: 'trinket',
    tier: 2,
    level: 18,
    baseStatRatios: { spellAttack: 0.16 },
    flatStats: { criticalChance: 7, manapointRegen: 3.5 },
  },
}

const RARITY_TO_MANUAL_TIER: Readonly<Record<ItemRarity, number>> = {
  mundane: 1,
  yellow: 2,
  mystic: 3,
  earth: 4,
  heaven: 5,
  spirit: 6,
  saint: 7,
  emperor: 8,
}

/**
 * 按通用功法回收价公式（Domain.Market.ManualPricingRules）推导静态兜底售价：
 * 仅当服务端完整物品目录尚未就绪时作为零硬编码公式回退，与 C# 十进制远离零取整逐位一致。
 */
export function computeManualFallbackSellPrice(itemId: string): number {
  const isTome = itemId.startsWith('item.tome.')
  const isFragment = !isTome && itemId.startsWith('item.fragment.')
  if (!isTome && !isFragment) return 0
  const meta = ITEM_META_CORES[itemId]
  const clampedLevel = Math.min(1000, Math.max(1, Math.floor(meta?.level ?? 1)))
  const clampedTier = Math.min(30, Math.max(1, meta ? (RARITY_TO_MANUAL_TIER[meta.rarity] ?? 1) : 1))
  const raw = (100 + 5 * (clampedLevel - 1)) * (1.5 ** (clampedTier - 1))
  const step = raw < 100 ? 5 : raw < 1000 ? 10 : raw < 10000 ? 50 : 100
  const fragPrice = Math.floor(raw / step + 0.5) * step
  return isTome ? fragPrice * 20 : fragPrice
}

/**
 * 按物品 ID 查询静态兜底物品定义，缺省字段补齐为安全默认值；
 * 未登记的 ID 返回 undefined（交由服务端目录或元数据表兜底）。
 */
export function resolveDefaultItemDefinition(itemId: string): ItemDefinition | undefined {
  const def = DEFAULT_ITEM_DEFINITIONS[itemId]
  if (!def) return undefined
  return {
    itemId,
    name: def.name ?? itemId,
    description: def.description ?? '',
    kind: def.kind ?? 'consumable',
    category: def.category ?? 'consumable',
    subCategory: def.subCategory ?? null,
    tier: def.tier ?? 1,
    level: def.level ?? null,
    sellPrice: def.sellPrice ?? 0,
    isTradable: def.isTradable ?? true,
    usableBars: def.usableBars ?? [],
    cooldownSeconds: def.cooldownSeconds ?? 0,
    hitpointRestore: def.hitpointRestore ?? 0,
    hitpointRestoreRegenRatio: def.hitpointRestoreRegenRatio ?? 0,
    manapointRestore: def.manapointRestore ?? 0,
    shieldMaxHpRatio: def.shieldMaxHpRatio ?? 0,
    cleanseDebuffCount: def.cleanseDebuffCount ?? 0,
    cleanseAllDebuffs: def.cleanseAllDebuffs ?? false,
    buffEffects: def.buffEffects ?? null,
    durationSeconds: def.durationSeconds ?? 0,
    isContinuous: def.isContinuous ?? false,
    cultivationMultiplier: def.cultivationMultiplier ?? 1,
    gatheringMultiplier: def.gatheringMultiplier ?? 1,
    alchemyMultiplier: def.alchemyMultiplier ?? 1,
    techniqueSpeedRatio: def.techniqueSpeedRatio ?? 0,
    enhancementSuccessBonus: def.enhancementSuccessBonus ?? 0,
    stackableSlotCount: def.stackableSlotCount ?? 0,
    uniqueEffectType: def.uniqueEffectType ?? 0,
  }
}

/**
 * 按装备 ID 查询静态兜底装备定义，缺省字段补齐为安全默认值；
 * 未登记的 ID 返回 undefined（交由服务端目录兜底）。
 */
export function resolveDefaultEquipmentDefinition(equipmentId: string): CombatEquipmentDefinition | undefined {
  const def = DEFAULT_EQUIPMENT_DEFINITIONS[equipmentId]
  if (!def) return undefined
  return {
    equipmentId,
    name: def.name ?? equipmentId,
    slot: def.slot ?? 'weapon',
    tier: def.tier ?? 1,
    level: def.level,
    sellPrice: def.sellPrice ?? EQUIPMENT_BASE_SELL_PRICES[equipmentId] ?? 0,
    enhancementBonus: def.enhancementBonus,
    baseStatRatios: def.baseStatRatios,
    flatStats: def.flatStats,
  }
}

/** 静态基础物品定义字典 */
export const ITEM_MAP: Readonly<Record<string, Partial<ItemDefinition>>> = DEFAULT_ITEM_DEFINITIONS

/** 静态基础装备定义字典 */
export const EQUIPMENT_MAP: Readonly<Record<string, Partial<CombatEquipmentDefinition>>> = DEFAULT_EQUIPMENT_DEFINITIONS

/** 静态基础物品元数据字典 */
export const ITEM_META_MAP: Readonly<Record<string, ItemMetaCore>> = ITEM_META_CORES

