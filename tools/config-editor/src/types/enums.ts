// ==============================================================================
// 文件名称: enums.ts
// 主要职责: 游戏数值与规则全量枚举定义、中文语义选项与现代扁平化彩色 Badge
// ==============================================================================

/** 枚举选项统一结构：value 为写回配表的存储值，label 为中文展示文案，en 为徽章英文短标签，badgeColor 为 Tailwind 徽章配色类。 */
export interface EnumOption<T extends string | number = string> {
  value: T;
  label: string;
  en: string;
  badgeColor?: string;
}

// 1. 战斗流派 (CombatStyle)
/** 战斗流派展示标签词表：仅作前端徽章/过滤展示，引擎不校验该字段取值。 */
export const COMBAT_STYLES: EnumOption[] = [
  { value: 'body', label: '炼体 (体修)', en: 'Body', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'sword', label: '剑修 (纯阳剑罡)', en: 'Sword', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'blade', label: '刀修 (霸刀狂刃)', en: 'Blade', badgeColor: 'bg-orange-500/10 text-orange-300 border-orange-500/20' },
  { value: 'five-elements', label: '五行 (灵道玄法)', en: 'Five-Elements', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'fiveElements', label: '五行 (灵道玄法)', en: 'FiveElements', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'talisman', label: '符修 (万符归宗)', en: 'Talisman', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'zither', label: '琴修 (九霄天音)', en: 'Zither', badgeColor: 'bg-pink-500/10 text-pink-300 border-pink-500/20' },
  { value: 'mind', label: '神识 / 心法 (Mind)', en: 'Mind', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' }
];

// 2. 伤害大类 (DamageCategory) —— ValidateAbility 只接受 physical / spell
/** 伤害大类选项：与引擎 ValidateAbility 白名单一致，写回非法值会导致配表校验失败。 */
export const DAMAGE_CATEGORIES: EnumOption[] = [
  { value: 'physical', label: '物理伤害 (Physical)', en: 'Physical', badgeColor: 'bg-orange-500/10 text-orange-300 border-orange-500/20' },
  { value: 'spell', label: '术法伤害 (Spell)', en: 'Spell', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' }
];

// 3. 五行属性 (Element)
/** 五行元素词表：none 表示无元素，其余与引擎 CombatElement 词汇一致。 */
export const ELEMENTS: EnumOption[] = [
  { value: 'none', label: '无属性 (None)', en: 'None', badgeColor: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20' },
  { value: 'metal', label: '金系 (Metal)', en: 'Metal', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'wood', label: '木系 (Wood)', en: 'Wood', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'water', label: '水系 (Water)', en: 'Water', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'fire', label: '火系 (Fire)', en: 'Fire', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'earth', label: '土系 (Earth)', en: 'Earth', badgeColor: 'bg-amber-600/10 text-amber-300 border-amber-600/20' }
];

// 4. 道具大类 (ItemKind)
/** 道具大类词表：决定物品在坊市/背包中的归类与可用编辑面板。 */
export const ITEM_KINDS: EnumOption[] = [
  { value: 'material', label: '天材地宝 / 原料 (Material)', en: 'Material', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'consumable', label: '消耗品 (Consumable)', en: 'Consumable', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'pill', label: '灵丹妙药 (Pill)', en: 'Pill', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'equipment', label: '法宝神兵 / 装备 (Equipment)', en: 'Equipment', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'manual', label: '功法秘籍 / 典籍 (Manual)', en: 'Manual', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'currency', label: '灵石硬通货 (Currency)', en: 'Currency', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'storage-bag', label: '储物袋 / 福袋 (StorageBag)', en: 'StorageBag', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' },
  { value: 'special', label: '奇珍异宝 / 特殊 (Special)', en: 'Special', badgeColor: 'bg-pink-500/10 text-pink-300 border-pink-500/20' }
];

// 5. 道具分类与细分二级子类 (ItemCategory / ItemSubCategory)
/** 道具一级分类词表：与 items/*.json 的 category 字段对齐（已移除废弃的 herb）。 */
export const ITEM_CATEGORIES: EnumOption[] = [
  { value: 'material', label: '通用材料 (Material)', en: 'Material', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'consumable', label: '通用消耗品 (Consumable)', en: 'Consumable', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'manual', label: '功法秘籍 (Manual)', en: 'Manual', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'currency', label: '通宝货币 (Currency)', en: 'Currency', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'special', label: '特殊奇珍 (Special)', en: 'Special', badgeColor: 'bg-pink-500/10 text-pink-300 border-pink-500/20' },
  { value: 'storage-bag', label: '储物袋 (StorageBag)', en: 'StorageBag', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' },
  { value: 'ore', label: '灵矿晶石 (Ore)', en: 'Ore', badgeColor: 'bg-slate-500/10 text-slate-300 border-slate-500/20' },
  { value: 'mineral', label: '矿物原石 (Mineral)', en: 'Mineral', badgeColor: 'bg-slate-500/10 text-slate-300 border-slate-500/20' },
  { value: 'spiritMaterial', label: '灵材 (SpiritMaterial)', en: 'SpiritMaterial', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'refinedMaterial', label: '精炼材料 (RefinedMaterial)', en: 'RefinedMaterial', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'exoticMaterial', label: '奇珍异材 (ExoticMaterial)', en: 'ExoticMaterial', badgeColor: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/20' },
  { value: 'monsterDrop', label: '妖兽材料 (MonsterDrop)', en: 'MonsterDrop', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'pill', label: '丹药 (Pill)', en: 'Pill', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'talisman', label: '符箓 (Talisman)', en: 'Talisman', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'formation', label: '阵盘 (Formation)', en: 'Formation', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'explorationSupply', label: '历练补给 (ExplorationSupply)', en: 'ExplorationSupply', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' },
  { value: 'alchemySupply', label: '技艺辅材 (AlchemySupply)', en: 'AlchemySupply', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'enhancementSupply', label: '强化护材 (EnhancementSupply)', en: 'EnhancementSupply', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'manualTome', label: '功法全本 (ManualTome)', en: 'ManualTome', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'manualFragment', label: '功法残卷 (ManualFragment)', en: 'ManualFragment', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'weapon', label: '武器 (Weapon)', en: 'Weapon', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'armor', label: '防具 (Armor)', en: 'Armor', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'accessory', label: '饰品 (Accessory)', en: 'Accessory', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'quest', label: '任务特殊道具 (Quest)', en: 'Quest', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'other', label: '杂项 (Other)', en: 'Other', badgeColor: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20' }
];

/** 道具二级细分子类词表（ItemConfig.subCategory）：与线上配表和图鉴筛选器一一对齐。 */
export const ITEM_SUB_CATEGORIES: EnumOption[] = [
  { value: 'spiritMaterial', label: '灵材 (SpiritMaterial)', en: 'SpiritMaterial', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'mineral', label: '矿物原石 (Mineral)', en: 'Mineral', badgeColor: 'bg-slate-500/10 text-slate-300 border-slate-500/20' },
  { value: 'refinedMaterial', label: '精炼材料 (RefinedMaterial)', en: 'RefinedMaterial', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'exoticMaterial', label: '奇珍异材 (ExoticMaterial)', en: 'ExoticMaterial', badgeColor: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/20' },
  { value: 'monsterDrop', label: '妖兽材料 (MonsterDrop)', en: 'MonsterDrop', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'pill', label: '丹药 (Pill)', en: 'Pill', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'talisman', label: '符箓 (Talisman)', en: 'Talisman', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'formation', label: '阵盘 (Formation)', en: 'Formation', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'explorationSupply', label: '历练补给 (ExplorationSupply)', en: 'ExplorationSupply', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' },
  { value: 'alchemySupply', label: '技艺辅材 (AlchemySupply)', en: 'AlchemySupply', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'enhancementSupply', label: '强化护材 (EnhancementSupply)', en: 'EnhancementSupply', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'manualTome', label: '功法全本 (ManualTome)', en: 'ManualTome', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'manualFragment', label: '功法残卷 (ManualFragment)', en: 'ManualFragment', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'special', label: '特殊奇珍 (Special)', en: 'Special', badgeColor: 'bg-pink-500/10 text-pink-300 border-pink-500/20' },
  { value: 'other', label: '杂项 (Other)', en: 'Other', badgeColor: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20' }
];

/** 消耗品独特效果互斥组枚举（DataTool 校验整数 0..1；非零时 stackableSlotCount 不得 > 1）。 */
export const CONSUMABLE_UNIQUE_EFFECT_TYPES: EnumOption<number>[] = [
  { value: 0, label: '0 · 无独特互斥 (None)', en: 'None', badgeColor: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/20' },
  { value: 1, label: '1 · 强化辅助唯一组 (EnhancementBonus)', en: 'EnhancementBonus', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' }
];

// 6. 装备槽位 (EquipmentSlot)
/** 装备槽位词表：LoadoutCommand 强制读取 slot 字段，非法槽位会导致装配失败。 */
export const EQUIPMENT_SLOTS: EnumOption[] = [
  { value: 'weapon', label: '本命神兵 (Weapon)', en: 'Weapon', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'two-hand', label: '双手重器 (Two-Hand)', en: 'Two-Hand', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'off-hand', label: '副手法器 (Off-Hand)', en: 'Off-Hand', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'head', label: '道冠护额 (Head)', en: 'Head', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'armor', label: '护心道袍 (Armor)', en: 'Armor', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'legs', label: '玄法道履 (Legs)', en: 'Legs', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'ring', label: '储灵戒 (Ring)', en: 'Ring', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'neck', label: '太虚佩 (Neck)', en: 'Neck', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'trinket', label: '法宝饰品 (Trinket)', en: 'Trinket', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'qiwu', label: '奇物', en: 'Qiwu', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'talisman', label: '符箓灵宝 (Talisman)', en: 'Talisman', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'tool-gathering', label: '采药法器 (Tool·Gathering)', en: 'Tool·Gathering', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'tool-mining', label: '探矿法器 (Tool·Mining)', en: 'Tool·Mining', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'tool-alchemy', label: '炼丹法器 (Tool·Alchemy)', en: 'Tool·Alchemy', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'tool-forging', label: '炼器法器 (Tool·Forging)', en: 'Tool·Forging', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'tool-talisman', label: '符箓法器 (Tool·Talisman)', en: 'Tool·Talisman', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'tool-formation', label: '阵法法器 (Tool·Formation)', en: 'Tool·Formation', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'tool-enhancement', label: '强化法器 (Tool·Enhancement)', en: 'Tool·Enhancement', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' }
];

// 7. 怪物生命层次 (CombatMonsterRank) —— ParseMonsterDefinitions: elite/boss 之外一律 minion
/** 怪物生命层次选项：引擎 ParseMonsterDefinitions 中 elite/boss 之外一律按 minion 处理。 */
export const UNIT_RANKS: EnumOption[] = [
  { value: 'minion', label: '寻常小妖 (Minion)', en: 'Minion', badgeColor: 'bg-zinc-500/10 text-zinc-300 border-zinc-500/20' },
  { value: 'elite', label: '天地精英 (Elite)', en: 'Elite', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'boss', label: '秘境首领 (Boss)', en: 'Boss', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' }
];

// 8. 行动类型 (ActionKind) —— ParseKind 词汇表
/** 行动类型词表：与引擎 ParseKind 同口径，用于行动 type 字段的合法性校验。 */
export const ACTION_TYPES: EnumOption[] = [
  { value: 'cultivation', label: '打坐吐纳 / 修炼 (Cultivation)', en: 'Cultivation', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'exploration', label: '灵山采撷 / 探索 (Exploration)', en: 'Exploration', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'alchemy', label: '开炉炼丹 / 炼制 (Alchemy)', en: 'Alchemy', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'combat', label: '除魔历练 / 战斗 (Combat)', en: 'Combat', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'travel', label: '御剑腾云 / 赶路 (Travel)', en: 'Travel', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' },
  { value: 'enhancement', label: '铭纹强化 / 强化 (Enhancement)', en: 'Enhancement', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' }
];

// 8b. 自动使用物品栏域 (AutoUseBar) —— 消耗品 usableInActionTypes 词表（总纲 §6.2.3）
/** 物品栏域词表：消耗品 usableInActionTypes 声明可装配的物品栏域；历练栏涵盖修炼/历练两大类行动。 */
export const AUTO_USE_BARS: EnumOption[] = [
  { value: 'exploration', label: '历练物品栏 (Exploration)', en: 'Exploration', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'alchemy', label: '炼丹物品栏 (Alchemy)', en: 'Alchemy', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'forging', label: '炼器物品栏 (Forging)', en: 'Forging', badgeColor: 'bg-orange-500/10 text-orange-300 border-orange-500/20' },
  { value: 'talisman', label: '符箓物品栏 (Talisman)', en: 'Talisman', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'formation', label: '阵法物品栏 (Formation)', en: 'Formation', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'enhancement', label: '强化物品栏 (Enhancement)', en: 'Enhancement', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 'combat', label: '战斗物品栏 (Combat)', en: 'Combat', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' }
];

// 9. 行动执行模式 (ActionExecutionKind) —— ParseExecutionKind 词汇表；缺省按行动类型推导
/** 行动执行模式词表：与引擎 ParseExecutionKind 同口径；缺省时按行动类型推导（combat→combatEncounter、travel→travel、其余→timed）。 */
export const ACTION_EXECUTION_KINDS: EnumOption[] = [
  { value: 'timed', label: '周期性结算 (Timed)', en: 'Timed', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'combatEncounter', label: '遭遇战结算 (CombatEncounter)', en: 'CombatEncounter', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'dungeon', label: '秘境挑战 (Dungeon)', en: 'Dungeon', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 'tribulation', label: '金丹渡劫 (Tribulation)', en: 'Tribulation', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'travel', label: '赶路移动 (Travel)', en: 'Travel', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' }
];

// 10. 技能效果类型 —— ValidateAbility/CastSkill 只判定 heal 与 buff，缺省为伤害
/** 技能效果类型选项：引擎 ValidateAbility/CastSkill 只判定 heal 与 buff，其余（含缺省）一律按伤害结算。 */
export const COMBAT_ABILITY_EFFECT_TYPES: EnumOption[] = [
  { value: 'damage', label: '神通杀伐 (缺省 Damage)', en: 'Damage', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'heal', label: '回春回血 (Heal)', en: 'Heal', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'buff', label: '玄光护体 / 增益 (Buff)', en: 'Buff', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' }
];

// 11. 技能目标类型 —— ValidateAbility 合法集
/** 技能目标类型选项：与引擎 ValidateAbility 合法集一致，缺省按单体敌方结算。 */
export const COMBAT_ABILITY_TARGET_TYPES: EnumOption[] = [
  { value: 'targetEnemy', label: '单体敌方 (TargetEnemy)', en: 'TargetEnemy', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'randomEnemy', label: '随机敌方 (RandomEnemy)', en: 'RandomEnemy', badgeColor: 'bg-orange-500/10 text-orange-300 border-orange-500/20' },
  { value: 'allEnemies', label: '全体敌方 (AllEnemies)', en: 'AllEnemies', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'randomAllUnits', label: '全场随机单位 (RandomAllUnits)', en: 'RandomAllUnits', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'self', label: '自身 (Self)', en: 'Self', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'allAllies', label: '全体友方 (AllAllies)', en: 'AllAllies', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'lowestHitpointsAlly', label: '血量最低友方 (LowestHitpointsAlly)', en: 'LowestHitpointsAlly', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' }
];

// 12. 视觉渲染器类型 (VisualRendererKind)
/** 视觉渲染器类型词表：决定怪物立绘走字符画/矢量/位图哪条渲染通道。 */
export const VISUAL_RENDERER_KINDS: EnumOption[] = [
  { value: 'text', label: '道貌字符画 (Text)', en: 'Text' },
  { value: 'svg', label: '折面矢量图 (Svg)', en: 'Svg' },
  { value: 'image', label: '位图立绘 (Image)', en: 'Image' }
];

// 13. 技能触发条件五元组词汇表 —— CombatSkillEngine.ValidateTrigger / DuelTriggerEvaluator
/** 触发条件依赖对象词表：单体/集合/极值目标全量枚举，与引擎 ValidateTrigger/DuelTriggerEvaluator 消费集一致。 */
export const TRIGGER_DEPENDENCIES: EnumOption[] = [
  { value: 'self', label: '自身 (Self)', en: 'Self' },
  { value: 'target-enemy', label: '当前敌方目标 (TargetEnemy)', en: 'TargetEnemy' },
  { value: 'target', label: '当前目标 (Target)', en: 'Target' },
  { value: 'allies', label: '友方群体 (Allies)', en: 'Allies' },
  { value: 'ally', label: '友方集合 (Ally)', en: 'Ally' },
  { value: 'enemies', label: '敌方群体 (Enemies)', en: 'Enemies' },
  { value: 'enemy', label: '敌方集合 (Enemy)', en: 'Enemy' },
  { value: 'ally-lowest-hp', label: '血量最低友方 (AllyLowestHp)', en: 'AllyLowestHp' },
  { value: 'ally-highest-hp', label: '血量最高友方 (AllyHighestHp)', en: 'AllyHighestHp' },
  { value: 'enemy-lowest-hp', label: '血量最低敌方 (EnemyLowestHp)', en: 'EnemyLowestHp' },
  { value: 'enemy-highest-hp', label: '血量最高敌方 (EnemyHighestHp)', en: 'EnemyHighestHp' },
  { value: 'battle', label: '战场全局 (Battle)', en: 'Battle' }
];

/** 触发条件字段词表：覆盖单体、集合与战场三域全部数值与 Boolean 条件，与 SkillTriggerEvaluator.ValidateTrigger 完全同源。 */
export const TRIGGER_CONDITIONS: EnumOption[] = [
  // 单体数值条件
  { value: 'current-hp', label: '当前气血 (CurrentHp)', en: 'CurrentHp' },
  { value: 'missing-hp', label: '已损气血 (MissingHp)', en: 'MissingHp' },
  { value: 'current-hp-percentage', label: '当前气血百分比 (CurrentHp%)', en: 'CurrentHp%' },
  { value: 'missing-hp-percentage', label: '已损气血百分比 (MissingHp%)', en: 'MissingHp%' },
  { value: 'current-mana', label: '当前灵力 (CurrentMana)', en: 'CurrentMana' },
  { value: 'missing-mana', label: '已损灵力 (MissingMana)', en: 'MissingMana' },
  { value: 'current-mana-percentage', label: '当前灵力百分比 (CurrentMana%)', en: 'CurrentMana%' },
  { value: 'missing-mana-percentage', label: '已损灵力百分比 (MissingMana%)', en: 'MissingMana%' },
  { value: 'buff-stacks', label: 'Buff 层数 (BuffStacks)', en: 'BuffStacks' },
  { value: 'casting-remaining-seconds', label: '当前技能剩余读条时间 (CastingRemainingSec)', en: 'CastRemSec' },
  // 单体 Boolean 条件（身份、控制状态与读条观察）
  { value: 'casting-ability', label: '施放技能 (CastingAbility)', en: 'Casting' },
  { value: 'stun-status', label: '眩晕状态 (Stun)', en: 'Stun' },
  { value: 'blind-status', label: '致盲状态 (Blind)', en: 'Blind' },
  { value: 'silence-status', label: '沉默状态 (Silence)', en: 'Silence' },
  { value: 'is-player', label: '是玩家单位 (IsPlayer)', en: 'IsPlayer' },
  { value: 'is-elite', label: '是精英单位 (IsElite)', en: 'IsElite' },
  { value: 'is-boss', label: '是首领单位 (IsBoss)', en: 'IsBoss' },
  { value: 'is-summon', label: '是召唤单位 (IsSummon)', en: 'IsSummon' },
  // 集合数值聚合条件
  { value: 'alive-count', label: '剩余存活数量 (AliveCount)', en: 'AliveCount' },
  { value: 'dead-count', label: '已阵亡数量 (DeadCount)', en: 'DeadCount' },
  { value: 'total-count', label: '总单位数量 (TotalCount)', en: 'TotalCount' },
  { value: 'total-hp-percentage', label: '总气血百分比 (TotalHp%)', en: 'TotalHp%' },
  { value: 'total-mana-percentage', label: '总灵力百分比 (TotalMana%)', en: 'TotalMana%' },
  { value: 'lowest-hp-percentage', label: '最低气血百分比 (LowestHp%)', en: 'LowestHp%' },
  { value: 'highest-hp-percentage', label: '最高气血百分比 (HighestHp%)', en: 'HighestHp%' },
  // 集合 Boolean 存在性条件
  { value: 'has-player', label: '存在存活玩家 (HasPlayer)', en: 'HasPlayer' },
  { value: 'has-elite', label: '存在存活精英 (HasElite)', en: 'HasElite' },
  { value: 'has-boss', label: '存在存活首领 (HasBoss)', en: 'HasBoss' },
  { value: 'has-summon', label: '存在存活召唤物 (HasSummon)', en: 'HasSummon' },
  // 战场全局时钟条件
  { value: 'elapsed-seconds', label: '开战已耗时秒数 (ElapsedSeconds)', en: 'ElapsedSec' }
];

/** 触发比较方式词表：数值条件用大小/等于比对，Boolean 状态条件仅可用 is-active/is-inactive（及停普攻扩展）。 */
export const TRIGGER_COMPARATORS: EnumOption[] = [
  { value: 'greater-than-equal', label: '大于等于 (>=)', en: '>=' },
  { value: 'less-than-equal', label: '小于等于 (<=)', en: '<=' },
  { value: 'equal', label: '等于 (=)', en: '=' },
  { value: 'greater-than', label: '大于 (>)', en: '>' },
  { value: 'less-than', label: '小于 (<)', en: '<' },
  { value: 'is-active', label: '是 (IsActive)', en: 'IsActive' },
  { value: 'is-inactive', label: '否 (IsInactive)', en: 'IsInactive' },
  { value: 'is-inactive-hold-basic', label: '未施放（停普攻）', en: 'HoldBasic' }
];

/** 战场全局对象依赖：仅可用战场时钟条件（elapsed-seconds）。 */
export const TRIGGER_BATTLE_DEPENDENCIES = new Set(['battle']);
/** 集合对象依赖：仅可用群体聚合与存在性条件。 */
export const TRIGGER_SET_DEPENDENCIES = new Set(['ally', 'allies', 'enemy', 'enemies']);
/** 战场全局可选条件词表。 */
export const TRIGGER_BATTLE_CONDITIONS = new Set(['elapsed-seconds']);
/** 集合对象可选条件词表。 */
export const TRIGGER_SET_CONDITIONS = new Set([
  'alive-count',
  'dead-count',
  'total-count',
  'total-hp-percentage',
  'total-mana-percentage',
  'lowest-hp-percentage',
  'highest-hp-percentage',
  'has-player',
  'has-elite',
  'has-boss',
  'has-summon'
]);
/** 单体对象可选条件词表。 */
export const TRIGGER_UNIT_CONDITIONS = new Set([
  'current-hp',
  'missing-hp',
  'current-hp-percentage',
  'missing-hp-percentage',
  'current-mana',
  'missing-mana',
  'current-mana-percentage',
  'missing-mana-percentage',
  'buff-stacks',
  'casting-remaining-seconds',
  'casting-ability',
  'stun-status',
  'blind-status',
  'silence-status',
  'is-player',
  'is-elite',
  'is-boss',
  'is-summon'
]);
/** Boolean 条件词表：仅可配 is-active/is-inactive（及施放技能专属 is-inactive-hold-basic）比对。 */
export const TRIGGER_BOOL_CONDITIONS = new Set([
  'stun-status',
  'blind-status',
  'silence-status',
  'casting-ability',
  'is-player',
  'is-elite',
  'is-boss',
  'is-summon',
  'has-player',
  'has-elite',
  'has-boss',
  'has-summon'
]);

// 13b. 功法类别 (discipline)：internal=内功心法（0 号槽位），spell=神通术法（缺省）
/** 功法类别词表：internal 内功心法占 0 号内功槽位，spell 神通术法为缺省类别。 */
export const ABILITY_DISCIPLINES: EnumOption[] = [
  { value: 'internal', label: '内功心法 (Internal)', en: 'Internal', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'spell', label: '神通术法 (Spell)', en: 'Spell', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' }
];

// 13c. 六维根骨 (CoreAspectKind) —— rootAttribute 经验分配维度
/** 六维根骨词表：技能 rootAttribute 决定修炼经验分摊到哪个维度，缺省全修（六维均分）。 */
export const ROOT_ATTRIBUTES: EnumOption[] = [
  { value: 'stamina', label: '体魄 (Stamina)', en: 'Stamina', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'meridians', label: '经脉 (Meridians)', en: 'Meridians', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 'attack', label: '力道 (Attack)', en: 'Attack', badgeColor: 'bg-orange-500/10 text-orange-300 border-orange-500/20' },
  { value: 'bone', label: '根骨 (Bone)', en: 'Bone', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'agility', label: '身法 (Agility)', en: 'Agility', badgeColor: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20' },
  { value: 'consciousness', label: '神识 (Consciousness)', en: 'Consciousness', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' }
];

// 13d. 怪物倾向权重键 —— ParseMonsterDefinitions Weight(...) 实际消费键
/** 怪物倾向权重键清单：weights 字典的合法键及中文标签，引擎按这些键加权派生战斗属性。 */
export const MONSTER_WEIGHT_KEYS: { key: string; label: string }[] = [
  { key: 'hp', label: '气血 (Hp)' },
  { key: 'mp', label: '灵力 (Mp)' },
  { key: 'ad', label: '物理攻击 (Ad)' },
  { key: 'ap', label: '术法攻击 (Ap)' },
  { key: 'armor', label: '护甲 (Armor)' },
  { key: 'mres', label: '法抗 (Mres)' },
  { key: 'hit', label: '命中 (Hit)' },
  { key: 'eva', label: '闪避 (Eva)' },
  { key: 'crit', label: '暴击 (Crit)' },
  { key: 'cavoid', label: '免暴 (Cavoid)' },
  { key: 'break', label: '破招 (Break)' },
  { key: 'parry', label: '招架 (Parry)' }
];

// 13d-2. 怪物修饰键 —— ParseMonsterDefinitions modifiers 段消费键（战斗设计 §7.5 词汇表 + 固定伤减通道）
/** 怪物 modifiers 合法键清单（DataTool MonsterModifierKeys 词汇表强制校验）。 */
export const MONSTER_MODIFIER_KEYS: { key: string; label: string; unit?: string }[] = [
  { key: 'physicalDamageBonusPoints', label: '物理增伤点' },
  { key: 'spellDamageBonusPoints', label: '法术增伤点' },
  { key: 'metalDamageBonusPoints', label: '金系增伤点' },
  { key: 'woodDamageBonusPoints', label: '木系增伤点' },
  { key: 'waterDamageBonusPoints', label: '水系增伤点' },
  { key: 'fireDamageBonusPoints', label: '火系增伤点' },
  { key: 'earthDamageBonusPoints', label: '土系增伤点' },
  { key: 'totalDamageBonusPoints', label: '总增伤点' },
  { key: 'basicAttackBonusPoints', label: '普攻增幅点' },
  { key: 'skillBonusPoints', label: '技能增幅点' },
  { key: 'talismanDamageBonusPoints', label: '符箓增伤点' },
  { key: 'formationDamageBonusPoints', label: '阵法增伤点' },
  { key: 'physicalDamageReductionPoints', label: '物理减伤点' },
  { key: 'spellDamageReductionPoints', label: '法术减伤点' },
  { key: 'metalDamageReductionPoints', label: '金系减伤点' },
  { key: 'woodDamageReductionPoints', label: '木系减伤点' },
  { key: 'waterDamageReductionPoints', label: '水系减伤点' },
  { key: 'fireDamageReductionPoints', label: '火系减伤点' },
  { key: 'earthDamageReductionPoints', label: '土系减伤点' },
  { key: 'damageAbsorptionPoints', label: '总减伤/免伤点' },
  { key: 'attackSpeedPoints', label: '攻击速度点' },
  { key: 'actionSpeedPoints', label: '行动速度点' },
  { key: 'cooldownReductionPoints', label: '冷却缩减点' },
  { key: 'threatBonusPoints', label: '威胁增幅点' },
  { key: 'criticalDamageBonusPoints', label: '暴击伤害点' },
  { key: 'hpDrainPoints', label: '气血汲取点' },
  { key: 'mpDrainPoints', label: '灵力汲取点' },
  { key: 'damageReflectPoints', label: '伤害反弹点' },
  { key: 'healingBonusPoints', label: '治疗增幅点' },
  { key: 'threatOnTakenPoints', label: '受击涨威胁点' },
  { key: 'dropBonusPoints', label: '掉落加成点' },
  { key: 'cultivationExpBonusPoints', label: '修为加成点' },
  { key: 'combatExpBonusPoints', label: '历练加成点' },
  { key: 'fixedDamageBonus', label: '全固定伤害加成', unit: '值' },
  { key: 'fixedDamageReduction', label: '全固定伤害减免', unit: '值' },
  { key: 'fixedPhysicalDamageBonus', label: '物理固定伤害加成', unit: '值' },
  { key: 'fixedPhysicalDamageReduction', label: '物理固定伤害减免', unit: '值' },
  { key: 'fixedSpellDamageBonus', label: '法术固定伤害加成', unit: '值' },
  { key: 'fixedSpellDamageReduction', label: '法术固定伤害减免', unit: '值' }
];

// 13e. 行动收益类型与结算频率 —— ParseYields 词汇表
/** 行动收益类型词表：与引擎 ParseYields 消费集一致，决定单条收益结算的资源种类。 */
export const ACTION_YIELD_KINDS: EnumOption[] = [
  { value: 'mana', label: '灵力 (Mana)', en: 'Mana', badgeColor: 'bg-blue-500/10 text-blue-300 border-blue-500/20' },
  { value: 'hitpoints', label: '气血 (Hitpoints)', en: 'Hitpoints', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 'experience', label: '经验 (Experience)', en: 'Experience', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 'rootexp', label: '六维根基经验 (RootExp)', en: 'RootExp', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 'item', label: '道具物品 (Item)', en: 'Item', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'buff', label: '增益状态 (Buff)', en: 'Buff', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' }
];

/** 行动收益结算频率词表：second 按秒平滑发放，repeat 按行动每轮一次性发放。 */
export const ACTION_YIELD_PERS: EnumOption[] = [
  { value: 'second', label: '每秒结算 (PerSecond)', en: 'PerSecond' },
  { value: 'repeat', label: '每轮结算 (PerRepeat)', en: 'PerRepeat' }
];

/** 表单与磁盘写入共用选择器词表；与 GameDataCatalog.ParseYields 一样忽略大小写。 */
export function actionYieldError(entry: unknown): string | undefined {
  if (!entry || typeof entry !== 'object') return '收益必须是对象';
  const { kind, per, aspect, id } = entry as Record<string, unknown>;
  const matches = (options: EnumOption[], value: unknown) =>
    typeof value === 'string' && options.some(option => option.value === value.toLowerCase());
  if (!matches(ACTION_YIELD_KINDS, kind)) return '收益类型 (kind) 无效';
  if (!matches(ACTION_YIELD_PERS, per)) return '结算频率 (per) 无效';
  if (typeof kind === 'string' && kind.toLowerCase() === 'rootexp' && !matches(ROOT_ATTRIBUTES, aspect)) {
    return '六维根基经验必须选择归属维度 (aspect)';
  }
  if (typeof kind === 'string' && kind.toLowerCase() === 'item' && (typeof id !== 'string' || !id.trim())) {
    return '道具收益必须选择产出物品 (id)';
  }
}

// 13f. 节点可建模板 —— NodeBuildings.ResolveBuildableIds / DataTool 校验词汇表
/** 节点可建模板词表：buildableTemplate 的合法值，与 buildableList 自定义列表二选一。 */
export const BUILDABLE_TEMPLATES: EnumOption[] = [
  { value: 'all', label: '全部建筑 (All)', en: 'All' },
  { value: 'production', label: '生产建筑 (Production)', en: 'Production' },
  { value: 'combat', label: '战斗建筑 (Combat)', en: 'Combat' },
  { value: 'other', label: '其他建筑 (Other)', en: 'Other' }
];

// 13g. 团灭规则 (PartyWipeRule) —— CombatEncounterDefinition.OnPartyWipe / GameDataCatalog.ParseEncounterDefinitions
/** 团灭规则词表：respawn 原地复活继续挂机，defeat 团灭即终局失败；缺省 respawn。 */
export const PARTY_WIPE_RULES: EnumOption[] = [
  { value: 'respawn', label: '原地复活 (Respawn)', en: 'Respawn', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 'defeat', label: '团灭失败 (Defeat)', en: 'Defeat', badgeColor: 'bg-red-500/10 text-red-300 border-red-500/20' }
];

// 15. 等阶 (T1 ~ T12) —— 以各等阶属性锚点小境界命名（锚点 Lv：1/18/30/42/54/66/78/90/102/114/126/127，
// 与服务端 BaseAttributeCatalog.TierAt 及总纲 §10.2「代表大境界」列一致）
/** 等阶选项（T1~T12）：数值以各等阶属性锚点小境界命名，与服务端 BaseAttributeCatalog.TierAt 及总纲 §10.2 对齐。 */
export const TIER_OPTIONS: EnumOption<number>[] = [
  { value: 1, label: 'T1 · 凡俗 凡胎', en: 'Tier 1', badgeColor: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' },
  { value: 2, label: 'T2 · 凡俗 叩天门', en: 'Tier 2', badgeColor: 'bg-sky-500/10 text-sky-300 border-sky-500/20' },
  { value: 3, label: 'T3 · 练气 半步筑基', en: 'Tier 3', badgeColor: 'bg-indigo-500/10 text-indigo-300 border-indigo-500/20' },
  { value: 4, label: 'T4 · 筑基 半步金丹', en: 'Tier 4', badgeColor: 'bg-purple-500/10 text-purple-300 border-purple-500/20' },
  { value: 5, label: 'T5 · 金丹 半步元婴', en: 'Tier 5', badgeColor: 'bg-amber-500/10 text-amber-300 border-amber-500/20' },
  { value: 6, label: 'T6 · 元婴 半步化神', en: 'Tier 6', badgeColor: 'bg-rose-500/10 text-rose-300 border-rose-500/20' },
  { value: 7, label: 'T7 · 化神 半步炼虚', en: 'Tier 7', badgeColor: 'bg-pink-500/10 text-pink-300 border-pink-500/20' },
  { value: 8, label: 'T8 · 炼虚 半步合体', en: 'Tier 8', badgeColor: 'bg-red-500/10 text-red-300 border-red-500/20' },
  { value: 9, label: 'T9 · 合体 半步大乘', en: 'Tier 9', badgeColor: 'bg-orange-500/10 text-orange-300 border-orange-500/20' },
  { value: 10, label: 'T10 · 大乘 半步渡劫', en: 'Tier 10', badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/20' },
  { value: 11, label: 'T11 · 渡劫 半步飞升', en: 'Tier 11', badgeColor: 'bg-teal-500/10 text-teal-300 border-teal-500/20' },
  { value: 12, label: 'T12 · 飞升', en: 'Tier 12', badgeColor: 'bg-fuchsia-500/10 text-fuchsia-300 border-fuchsia-500/20' }
];

/** 生活技艺词表：与 DataTool TechniqueVocabulary 严格一致，供装备 techniqueBonus 选择。 */
export const TECHNIQUE_OPTIONS: EnumOption[] = [
  { value: 'gathering', label: '采药 (Gathering)', en: 'Gathering' },
  { value: 'mining', label: '采矿 (Mining)', en: 'Mining' },
  { value: 'alchemy', label: '炼丹 (Alchemy)', en: 'Alchemy' },
  { value: 'forging', label: '炼器 (Forging)', en: 'Forging' },
  { value: 'talisman', label: '制符 (Talisman)', en: 'Talisman' },
  { value: 'formation', label: '阵法 (Formation)', en: 'Formation' },
  { value: 'enhancement', label: '强化 (Enhancement)', en: 'Enhancement' }
];

/** 行动关联生活技艺词表：与 DataTool TechniqueVocabulary 严格同源，供 ActionConfig.technique 选择。 */
export const ACTION_TECHNIQUES: EnumOption[] = TECHNIQUE_OPTIONS;

// 16. 14维基础属性与特殊机制元数据
/** 属性元数据单条结构：key 为配表存储键，category 决定分组展示，unit 为量纲（点/百分比），description 为一句话业务含义。 */
export interface StatMetadata {
  key: string;
  label: string;
  category: 'core' | 'attack' | 'defense' | 'special';
  unit?: string;
  description: string;
}

/** 奇物点数单独授权，不向普通装备与怪物开放。 */
export const QIWU_STATS: StatMetadata[] = [
  { key: 'travelSpeedPoints', label: '大地图移速', category: 'special', unit: '点', description: '与境界移速加算' },
  { key: 'searchSpeedPoints', label: '寻怪速度', category: 'special', unit: '点', description: '只影响波间寻怪' },
  { key: 'consumableCooldownReductionPoints', label: '消耗品冷却缩减', category: 'special', unit: '点', description: '冷却时长除以（1 + 点数 / 100）' },
  { key: 'consumableEffectPoints', label: '消耗品增效', category: 'special', unit: '点', description: '激活时定格正向数值增幅' },
  { key: 'consumableSavePoints', label: '消耗品免耗', category: 'special', unit: '点', description: '每点增加 1% 免耗概率' },
];

/** 装备 baseStatRatios / 行动 statRatios 消费的 14 维基础属性清单（与 PlayerAttributeResolver 真实消费键一致）。 */
export const EQUIPMENT_BASE_STAT_METADATA_LIST: StatMetadata[] = [
  { key: 'maxHitpoints', label: '最大气血 (HP)', category: 'core', unit: '点', description: '角色的生命上限' },
  { key: 'maxManapoints', label: '最大真元 (MP)', category: 'core', unit: '点', description: '施展法术与神通的灵力上限' },
  { key: 'physicalAttack', label: '物理攻击力 (AD)', category: 'attack', unit: '点', description: '炼体与剑修物理系杀伤' },
  { key: 'spellAttack', label: '法术攻击力 (AP)', category: 'attack', unit: '点', description: '五行道法法术伤害' },
  { key: 'physicalArmor', label: '物理护甲 (PhysicalArmor)', category: 'defense', unit: '点', description: '减免受到的物理伤害' },
  { key: 'spellResistance', label: '法术抗性 (SpellResistance)', category: 'defense', unit: '点', description: '减免受到的术法伤害' },
  { key: 'accuracy', label: '命中点数 (Accuracy)', category: 'attack', unit: '点', description: '对抗目标闪避几率' },
  { key: 'evasion', label: '闪避点数 (Evasion)', category: 'defense', unit: '点', description: '规避攻击几率' },
  { key: 'criticalChance', label: '暴击点数 (CriticalChance)', category: 'attack', unit: '点', description: '触发暴击伤害几率' },
  { key: 'criticalAvoidance', label: '免暴点数 (CritAvoid)', category: 'defense', unit: '点', description: '降低被暴击几率' },
  { key: 'breakPower', label: '破招点数 (BreakPower)', category: 'attack', unit: '点', description: '无视防御与招架（与 break 同通道）' },
  { key: 'parry', label: '化解点数 (Parry)', category: 'defense', unit: '点', description: '化解部分伤害（与 parryResolve 同通道）' },
  { key: 'hitpointRegen', label: '气血回复 (HpRegen)', category: 'core', unit: '点', description: '每 5 秒基础气血回复' },
  { key: 'manapointRegen', label: '灵力回复 (MpRegen)', category: 'core', unit: '点', description: '每 5 秒基础灵力回复' }
];

/** DataTool PercentPointKeys 与固定伤减通道全集（供装备 flatStats 附加使用）。 */
export const EQUIPMENT_EXTRA_STAT_METADATA_LIST: StatMetadata[] = [
  { key: 'physicalDamageBonusPoints', label: '物理增伤点', category: 'attack', unit: '点', description: '物理伤害百分比点数加成' },
  { key: 'spellDamageBonusPoints', label: '法术增伤点', category: 'attack', unit: '点', description: '法术伤害百分比点数加成' },
  { key: 'metalDamageBonusPoints', label: '金系增伤点', category: 'attack', unit: '点', description: '金属性伤害百分比点数加成' },
  { key: 'woodDamageBonusPoints', label: '木系增伤点', category: 'attack', unit: '点', description: '木属性伤害百分比点数加成' },
  { key: 'waterDamageBonusPoints', label: '水系增伤点', category: 'attack', unit: '点', description: '水属性伤害百分比点数加成' },
  { key: 'fireDamageBonusPoints', label: '火系增伤点', category: 'attack', unit: '点', description: '火属性伤害百分比点数加成' },
  { key: 'earthDamageBonusPoints', label: '土系增伤点', category: 'attack', unit: '点', description: '土属性伤害百分比点数加成' },
  { key: 'totalDamageBonusPoints', label: '总增伤点', category: 'attack', unit: '点', description: '全伤害末位百分比点数加成' },
  { key: 'basicAttackBonusPoints', label: '普攻增幅点', category: 'attack', unit: '点', description: '普攻伤害百分比点数加成' },
  { key: 'skillBonusPoints', label: '技能增幅点', category: 'attack', unit: '点', description: '主动神通伤害百分比点数加成' },
  { key: 'talismanDamageBonusPoints', label: '符箓增伤点', category: 'attack', unit: '点', description: '符箓伤害百分比点数加成' },
  { key: 'formationDamageBonusPoints', label: '阵法增伤点', category: 'attack', unit: '点', description: '阵盘周期伤害百分比点数加成' },
  { key: 'criticalDamageBonusPoints', label: '暴击伤害点', category: 'attack', unit: '点', description: '额外暴击倍率点数' },
  { key: 'physicalDamageReductionPoints', label: '物理减伤点', category: 'defense', unit: '点', description: '物理受击减伤点数' },
  { key: 'spellDamageReductionPoints', label: '法术减伤点', category: 'defense', unit: '点', description: '法术受击减伤点数' },
  { key: 'metalDamageReductionPoints', label: '金系减伤点', category: 'defense', unit: '点', description: '金属性受击减伤点数' },
  { key: 'woodDamageReductionPoints', label: '木系减伤点', category: 'defense', unit: '点', description: '木属性受击减伤点数' },
  { key: 'waterDamageReductionPoints', label: '水系减伤点', category: 'defense', unit: '点', description: '水属性受击减伤点数' },
  { key: 'fireDamageReductionPoints', label: '火系减伤点', category: 'defense', unit: '点', description: '火属性受击减伤点数' },
  { key: 'earthDamageReductionPoints', label: '土系减伤点', category: 'defense', unit: '点', description: '土属性受击减伤点数' },
  { key: 'damageAbsorptionPoints', label: '总减伤/免伤', category: 'special', unit: '点', description: 'NonLinear 末位收口减伤' },
  { key: 'cooldownReductionPoints', label: '冷却缩减 (CDR)', category: 'special', unit: '点', description: 'NonLinear 缩减全部冷却' },
  { key: 'attackSpeedPoints', label: '攻击速度', category: 'special', unit: '点', description: 'NonLinear 缩短普攻读条' },
  { key: 'actionSpeedPoints', label: '行动速度', category: 'special', unit: '点', description: 'NonLinear 缩短全部读条' },
  { key: 'threatBonusPoints', label: '威胁增幅', category: 'special', unit: '点', description: 'Linear 放大有效威胁' },
  { key: 'hpDrainPoints', label: '气血汲取', category: 'special', unit: '点', description: '攻击命中按点数/100 回血' },
  { key: 'mpDrainPoints', label: '灵力汲取', category: 'special', unit: '点', description: '攻击命中按点数/100 偷取灵力' },
  { key: 'damageReflectPoints', label: '伤害反弹', category: 'special', unit: '点', description: '受击按自身双抗之和 × 点数/100 反弹物理伤害，受护甲和物理减伤影响' },
  { key: 'healingBonusPoints', label: '治疗增幅', category: 'special', unit: '点', description: 'Linear 放大主动治疗量' },
  { key: 'threatOnTakenPoints', label: '受击涨威胁', category: 'special', unit: '点', description: '受击按减免前原始伤害 ×点数/100 累积自身威胁' },
  { key: 'dropBonusPoints', label: '掉落加成点', category: 'special', unit: '点', description: '战利品掉落数量期望加成' },
  { key: 'cultivationExpBonusPoints', label: '修为加成点', category: 'special', unit: '点', description: '打坐吐纳修为加成点数' },
  { key: 'combatExpBonusPoints', label: '历练加成点', category: 'special', unit: '点', description: '战斗修为经验加成点数' },
  { key: 'fixedDamageBonus', label: '全固定伤害加成', category: 'attack', unit: '值', description: '物理与法术固定伤害加成' },
  { key: 'fixedDamageReduction', label: '全固定伤害减免', category: 'defense', unit: '值', description: '物理与法术固定伤害减免' },
  { key: 'fixedPhysicalDamageBonus', label: '物理固定伤害加成', category: 'attack', unit: '值', description: '物理固定伤害加成' },
  { key: 'fixedPhysicalDamageReduction', label: '物理固定伤害减免', category: 'defense', unit: '值', description: '物理固定伤害减免' },
  { key: 'fixedSpellDamageBonus', label: '法术固定伤害加成', category: 'attack', unit: '值', description: '法术固定伤害加成' },
  { key: 'fixedSpellDamageReduction', label: '法术固定伤害减免', category: 'defense', unit: '值', description: '法术固定伤害减免' }
];

/** 装备 flatStats 全量合法属性词表（14 维基础固定值 + DataTool PercentPointKeys + 固定伤减通道）。 */
export const EQUIPMENT_FLAT_STAT_METADATA_LIST: StatMetadata[] = [
  ...EQUIPMENT_BASE_STAT_METADATA_LIST,
  ...EQUIPMENT_EXTRA_STAT_METADATA_LIST
];

/** 默认属性元数据全集（兼容通用 StatDictEditor 调用）。 */
export const STAT_METADATA_LIST: StatMetadata[] = EQUIPMENT_FLAT_STAT_METADATA_LIST;

/** 属性键 → 元数据的 O(1) 查询映射，供表格/字典编辑器按 key 反查中文标签与量纲。 */
export const STAT_METADATA_MAP = new Map<string, StatMetadata>(
  STAT_METADATA_LIST.map(s => [s.key, s])
);

/** expected-attributes.json 底座锚点与逐级期望面板字段中文标签对照。 */
export const EXPECTED_PANEL_LABELS: Record<string, string> = {
  hp: '气血底座 (hp)',
  mp: '真元底座 (mp)',
  ad: '物攻底座 (ad)',
  ap: '法攻底座 (ap)',
  armor: '护甲底座 (armor)',
  mr: '法抗底座 (mr)',
  acc: '命中底座 (acc)',
  eva: '闪避底座 (eva)',
  crit: '暴击底座 (crit)',
  cavoid: '免暴底座 (cavoid)',
  breakPt: '破招底座 (breakPt)',
  parry: '化解底座 (parry)',
  hpRegen: '气血回复 (hpRegen)',
  mpRegen: '灵力回复 (mpRegen)',
  maxHitpoints: '最大气血 (maxHitpoints)',
  maxManapoints: '最大真元 (maxManapoints)',
  physicalAttack: '物理攻击 (physicalAttack)',
  magicAttack: '法术攻击 (magicAttack)',
  magicResistance: '法术抗性 (magicResistance)',
  accuracyRating: '命中等级 (accuracyRating)',
  evasionRating: '闪避等级 (evasionRating)',
  criticalRating: '暴击等级 (criticalRating)',
  criticalAvoidance: '免暴等级 (criticalAvoidance)',
  breakRating: '破招等级 (breakRating)',
  parryRating: '化解等级 (parryRating)'
};
