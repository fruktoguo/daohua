import type { FabaoConfig, FabaoResources, FabaoState } from './fabaoTypes'
export type { FabaoConfig, FabaoResources, FabaoState } from './fabaoTypes'
import type { BuffEffectEntry } from './buffChannels'
import {
  CASTING_ABILITY_CONDITION,
  CASTING_REMAINING_SECONDS_CONDITION,
  HOLD_BASIC_COMPARATOR,
} from './triggerCasting'

/**
 * 玩家行动类型：修炼 (cultivation)、探索 (exploration)、炼丹技艺 (alchemy)、战斗 (combat)、装备强化 (enhancement)
 * 符箓/阵法制造行动复用 alchemy 大类（经 technique 字段区分所属技艺）。
 */
export type ActionType = 'cultivation' | 'exploration' | 'alchemy' | 'combat' | 'enhancement'

/**
 * 自动使用物品栏域（独立于行动大类的归属键，见总纲 §6.2.3）：
 * exploration 历练栏涵盖修炼/历练两大类行动；alchemy/forging/talisman/formation
 * 为制造技艺栏（制造大类行动按 technique 归属）；enhancement 强化栏；combat 战斗栏。
 */
export type AutoUseBarType = 'exploration' | 'alchemy' | 'forging' | 'talisman' | 'formation' | 'enhancement' | 'combat'

/**
 * 生活技艺标识（七技）：炼丹 alchemy、炼器 forging、符箓 talisman、强化 enhancement、
 * 阵法 formation、采集 gathering、挖掘 mining。配表行动经 technique 字段归属到对应技艺。
 */
export type TechniqueId = 'alchemy' | 'forging' | 'talisman' | 'enhancement' | 'formation' | 'gathering' | 'mining'

/**
 * 玩家在线与离线挂机状态模式：
 * - 'online': 在线连接中
 * - 'idle-offline': 离线怠速挂机
 * - 'fully-offline': 深度离线状态
 */
export type PresenceMode = 'online' | 'idle-offline' | 'fully-offline'

/**
 * 组队讨伐的复活时机策略（本人设置，settings 分段随快照下发；`respawn.policy` 命令载荷同值）：
 * - 'immediate': 直接复活——读条走完立即满血起身（缺省）
 * - 'all-allies-ready': 全员就绪——全部队友均存活或仍在复活读条中时才起身
 * - 'target-ally-alive': 指定队友存活——仅当指定队友存活时才起身
 * 读条走完但条件未成立时原地等待，硬上限为阵亡时刻 + 2 × 复活读条，到点强制起身。
 */
export type RespawnPolicy = 'immediate' | 'all-allies-ready' | 'target-ally-alive'

/**
 * 行动队列条目运行状态：排队中 (queued)、运行中 (running)、受阻中断 (blocked)
 */
export type QueueEntryStatus = 'queued' | 'running' | 'blocked'

/**
 * 行动执行推进模式分类：标准计时推进 (timed)、战斗遭遇推进 (combat-encounter)、大地图移动旅行 (travel)、秘境副本 (dungeon)
 */
export type ActionExecutionKind = 'timed' | 'combat-encounter' | 'travel' | 'dungeon' | 'tribulation'

/**
 * 远征探索与战斗历练阶段枚举：
 * - 'none': 无/未初始化
 * - 'travel': 节点间行进中
 * - 'initial-search': 初始搜寻敌人
 * - 'search': 战后搜寻下一波敌人
 * - 'combat': 战斗交锋中
 * - 'respawn': 重生/复活读条中
 * - 'duel-pending': 斗法撮合等待中
 * - 'duel': 斗法脚本回放中
 */
export type ExpeditionPhase = 'initial-search' | 'search' | 'combat' | 'respawn' | 'duel-pending' | 'duel'

/**
 * 实时战斗动作类型：攻击 (attack)、施法 (cast)、控制 (control)、等待/调息 (wait)、
 * 复活读条 (respawn)、复活等待条件 (respawn-wait)——后者读条已走完但复活策略条件未成立，
 * 不再推进进度条，只展示等待态文案。
 */
export type CombatActionKind = 'attack' | 'cast' | 'control' | 'wait' | 'respawn' | 'respawn-wait'

/**
 * 服务端出手时间线类别：attack 普攻读条、cast 技能吟唱、idle 收剑待机/复查边界。
 * 「藏锋」无可用技能时仍需要推进到下一复查点，但该时间点不是普攻。
 */
export type CombatPendingActionKind = 'attack' | 'cast' | 'idle'

/**
 * 战斗流派/武道门类：御剑 (sword)、重刃 (blade)、符箓 (talisman)、五行奇术 (five-elements)、横练肉身 (body)
 */
export type CombatStyle = 'sword' | 'blade' | 'talisman' | 'five-elements' | 'body'

/**
 * 伤害大类：物理 (physical)、术法 (spell)
 */
export type DamageCategory = 'physical' | 'spell'

/**
 * 五行属性类型：无属性 (none)、金 (metal)、木 (wood)、水 (water)、火 (fire)、土 (earth)
 */
export type Element = 'none' | 'metal' | 'wood' | 'water' | 'fire' | 'earth'

/**
 * 物品基础形态大类：材料 (material)、消耗品 (consumable)、货币 (currency)、资源 (resource)、装备 (equipment)
 */
export type ItemKind = 'material' | 'consumable' | 'currency' | 'resource' | 'equipment'

/**
 * 物品细分分类键：通用 (general)、材料 (material)、药材 (herb)、矿石 (mineral)、丹药 (pill)、
 * 灵食 (food)、灵饮 (drink)、符箓 (talisman)、功法秘籍 (manual)、装备 (equipment)、
 * 宝箱 (chest)、货币 (currency)、资源 (resource)
 */
export type ItemCategoryKey =
  | 'general'
  | 'special'
  | 'material'
  | 'spiritMaterial'
  | 'mineral'
  | 'exoticMaterial'
  | 'refinedMaterial'
  | 'herb'
  | 'pill'
  | 'food'
  | 'drink'
  | 'talisman'
  | 'formation'
  | 'manual'
  | 'equipment'
  | 'chest'
  | 'currency'
  | 'resource'
/**
 * 装备穿戴槽位：主手武器 (weapon)、双手武器 (two-hand)、副手 (off-hand，盾牌/暗器/法珠/丹瓶)、
 * 头部 (head)、护甲/上衣 (armor)、腿部/下装 (legs)、
 * 戒指 (ring)、项链 (neck)、饰品/法宝 (trinket)、符箓/灵宝 (talisman)、
 * 七技艺工具专属槽位 tool-<techniqueId>（采集/挖掘/炼丹/炼器/符箓/阵法/强化各一，
 * 服务端按 slot 字符串唯一互斥，仅容纳对应技艺的工具装备）。
 */
export type EquipmentSlot =
  | 'weapon'
  | 'two-hand'
  | 'off-hand'
  | 'head'
  | 'armor'
  | 'legs'
  | 'ring'
  | 'neck'
  | 'trinket'
  | 'qiwu'
  | 'talisman'
  | 'tool-alchemy'
  | 'tool-forging'
  | 'tool-talisman'
  | 'tool-enhancement'
  | 'tool-formation'
  | 'tool-gathering'
  | 'tool-mining'

/**
 * 参战单位/怪物生命层次：
 * 小怪 (minion)、普通 (normal)、精英 (elite)、领袖 (leader)、首领/Boss (boss)、
 * 召唤物 (summon)、宠物 (pet)、镜像玩家 (player-mirror)、NPC (npc)
 */
export type UnitRank =
  | 'minion'
  | 'normal'
  | 'elite'
  | 'leader'
  | 'boss'
  | 'summon'
  | 'pet'
  | 'player-mirror'
  | 'npc'

/**
 * 地图周边实体类型：NPC (npc)、建筑 (building)、传送阵 (portal)、资源点 (resource-node)
 */
export type NearbyEntityKind = 'npc' | 'building' | 'portal' | 'resource-node'

/**
 * 角色/立绘视觉渲染器形态：文字图标 (text)、符号字符 (glyph)、贴图图片 (image)、Live2D 动效 (live2d)、3D模型 (model3d)
 */
export type CharacterRendererKind = 'text' | 'glyph' | 'image' | 'live2d' | 'model3d'

/**
 * 交易委托买卖方向：买入 (buy)、卖出 (sell)
 */
export type MarketSide = 'buy' | 'sell'

/**
 * 市场订单生命周期状态：已挂单活跃 (active)、部分成交 (partially-filled)、全部成交 (filled)、已取消 (cancelled)、已过期 (expired)
 */
export type MarketOrderStatus = 'active' | 'partially-filled' | 'filled' | 'cancelled' | 'expired'

/**
 * 战斗自动触发条件依赖目标枚举清单（权威单源，与服务端 SkillTriggerEvaluator 严格对齐）
 */
export const COMBAT_TRIGGER_DEPENDENCIES = [
  'self',
  'target-enemy',
  'target',
  'ally-lowest-hp',
  'ally-highest-hp',
  'enemy-lowest-hp',
  'enemy-highest-hp',
  /** 集合对象：友方全体单位（allies 规范命名，兼容 ally） */
  'allies',
  'ally',
  /** 集合对象：敌方全体单位（enemies 规范命名，兼容 enemy） */
  'enemies',
  'enemy',
  /** 全局战场环境：时钟与全局状态 */
  'battle',
] as const

/**
 * 战斗自动触发条件依赖目标
 */
export type CombatTriggerDependency = (typeof COMBAT_TRIGGER_DEPENDENCIES)[number]
/**
 * 触发条件可引用的 Buff 词表项（服务端从当前配表派生；前端编辑器只从这里取项）
 */
export interface TriggerBuffOption {
  /** Buff 标识（如 buff.zhixue / ability-buff:<abilityId>） */
  buffId: string
  /** 显示名（配表 name，缺省回落 buffId） */
  name: string
}

/**
 * 触发条件判定规约常量（服务端领域层单调源）
 */
export interface TriggerSpec {
  /** 单条条件列表条数上限 */
  maxTriggersPerList: number
  /** 数值等值（equal）比较容差 */
  equalTolerance: number
}

/**
 * 触发条件规约兜底值：仅用于服务端 /api/v1/catalog/triggers 不可达时的启动期占位，
 * 真实值以服务端下发为准（领域层 SkillTriggerEvaluator 为单源）。
 */
export const DEFAULT_TRIGGER_SPEC: TriggerSpec = { maxTriggersPerList: 4, equalTolerance: 1e-6 }

/**
 * 战斗自动触发条件判定类型枚举清单（权威单源，与服务端 SkillTriggerEvaluator 严格对齐）
 */
export const COMBAT_TRIGGER_CONDITIONS = [
  'current-hp',
  'current-mana',
  'missing-hp',
  'missing-mana',
  'current-hp-percentage',
  'missing-hp-percentage',
  'current-mana-percentage',
  'missing-mana-percentage',
  'buff-stacks',
  'debuff-count',
  'debuff-stacks',
  CASTING_ABILITY_CONDITION,
  CASTING_REMAINING_SECONDS_CONDITION,
  'stun-status',
  'blind-status',
  'silence-status',
  /** 群体规模数量 */
  'alive-count',
  'dead-count',
  'total-count',
  /** 群体大盘百分比与极端成员 */
  'total-hp-percentage',
  'total-mana-percentage',
  'lowest-hp-percentage',
  'highest-hp-percentage',
  /** 单体实体身份识别 */
  'is-player',
  'is-elite',
  'is-boss',
  'is-summon',
  /** 群体成员存在性检索 */
  'has-player',
  'has-elite',
  'has-boss',
  'has-summon',
  /** 全局战场时钟（秒） */
  'elapsed-seconds',
] as const

/**
 * 战斗自动触发条件判定类型
 */
export type CombatTriggerCondition = (typeof COMBAT_TRIGGER_CONDITIONS)[number]

/**
 * 战斗自动触发条件比较操作符枚举清单（权威单源，与服务端 SkillTriggerEvaluator 严格对齐）
 */
export const COMBAT_TRIGGER_COMPARATORS = [
  'less-than-equal',
  'greater-than-equal',
  'is-active',
  'is-inactive',
  HOLD_BASIC_COMPARATOR,
  'less-than',
  'greater-than',
  /** 浮点相等：按服务端 EqualTolerance 容差判定，不与精确 == 等价 */
  'equal',
] as const

/**
 * 战斗自动触发条件比较操作符
 */
export type CombatTriggerComparator = (typeof COMBAT_TRIGGER_COMPARATORS)[number]

/**
 * 战斗触发条件逻辑连接符枚举清单（与前一条条件的逻辑关系：且 AND / 或 OR，AND 优先级高于 OR）
 */
export const COMBAT_TRIGGER_LOGICS = ['and', 'or'] as const

/**
 * 战斗触发条件逻辑连接符
 */
export type CombatTriggerLogic = (typeof COMBAT_TRIGGER_LOGICS)[number]
/**
 * 功法技能效果类型
 */
export type CombatAbilityEffectType = 'damage' | 'heal'

/**
 * 功法技能施法目标范围
 */
export type CombatAbilityTargetType =
  | 'enemy'
  | 'all-enemies'
  | 'self'
  | 'all-allies'
  | 'lowest-hp-ally'
  | 'random-all-units'

/**
 * 行动收益类别：灵力/战斗蓝 (mana)、气血 (hitpoints)、修为 (experience)、物品产出 (item)、增益状态 (buff)
 */
export type ActionYieldKind = 'mana' | 'hitpoints' | 'experience' | 'item' | 'buff' | 'rootexp'

/** 六维归属键（与服务端 CoreAspectKind 小写名一致） */
export type RootAspectKey = 'stamina' | 'meridians' | 'attack' | 'bone' | 'agility' | 'consciousness'

/**
 * 收益结算周期：持续速率 (second) / 单轮完成结算 (repeat)
 */
export type ActionYieldPeriod = 'second' | 'repeat'

/**
 * 行动单条收益定义（服务端目录 yields 协议字段）
 * id/name/durationSeconds/modifiers 仅 item/buff 类别有值，其余为 null
 */
export interface ActionYield {
  /** 收益类别 */
  kind: ActionYieldKind
  /** 结算周期：second 为每秒持续速率，repeat 为每轮完成结算 */
  per: ActionYieldPeriod
  /** 收益数量（item 为物品件数，buff 为叠加层数，其余为点数/速率） */
  amount: number
  /** 收益比率（1.0 代表 100%，0.5 代表 50%） */
  ratio?: number | null
  /** 收益百分比（100 代表 100%，50 代表 50%） */
  percentage?: number | null
  id?: string | null
  /** Buff 显示名称（仅 buff 有值） */
  name?: string | null
  /** Buff 持续秒数（仅 buff 有值） */
  durationSeconds?: number | null
  /** Buff 修饰器（仅 buff 有值；效果通道载荷 + statRatios 通用比率字典，总纲 §7.9.5.3） */
  modifiers?: { effects: BuffEffectEntry[] | null; statRatios?: Record<string, number> | null } | null
  /** 六维归属维度（仅 rootexp 有值；定额收益不吃产出倍率） */
  aspect?: RootAspectKey | null
}

/**
 * 行动定义配置接口（描述某个行动的耗时、产出与消耗规则）
 */
export interface ActionDefinition {
  /** 行动唯一 ID */
  id: string
  /** 行动显示名称 */
  name: string
  /** 行动描述文案 */
  description: string
  /** 行动大类 */
  type: ActionType
  /** 归属生活技艺（配表可省；技艺经验按完成轮次的基础耗时入账） */
  technique?: TechniqueId | string | null
  /** 单轮执行耗时（秒） */
  durationSeconds: number
  /** 境界等级需求 / 基准等级（T1为1，T2为18等） */
  level?: number
  /** 特殊执行类型（如 'combat-encounter'） */
  executionKind?: ActionExecutionKind
  /** 是否仅供服务端/队列内部使用，不在玩家行动目录中展示 */
  hiddenFromCatalog?: boolean
  /** 关联的战斗遭遇 ID */
  combatEncounterId?: string
  /** 消耗材料物品与数量映射 */
  inputs?: Record<string, number>
  /** 额外底蕴成本比例：按当前升级所需修为折算（逆命丹等特殊配方；缺省 0 表示无底蕴成本） */
  foundationCostRatio?: number
  /** 行动收益列表（修为/灵力/气血/物品/增益） */
  yields?: ActionYield[]
  /** 允许执行该行动的地图节点 ID 列表 */
  availableNodeIds?: string[]
  /** 禁止执行该行动的地图节点 ID 列表（与 availableNodeIds 互斥；常驻行动按地点裁剪） */
  excludedNodeIds?: string[]
}

/**
 * 处于玩家队列中的单个行动条目
 */
export interface QueueEntry {
  /** 开场快照仍在使用的法宝变体；阻止处置，不阻止重新装配。 */
  frozenFabaoKeys?: string[]
  /** 条目唯一实例 ID */
  entryId: string
  /** 关联的行动配置 ID */
  actionId: string
  /** 行动名称快照 */
  actionName: string
  /** 行动大类 */
  type: ActionType
  /** 当前状态 */
  status: QueueEntryStatus
  /** 当前轮次已执行秒数 */
  progressSeconds: number
  /** 单轮总耗时（秒） */
  durationSeconds: number
  /** 剩余循环次数（-1 表示无限循环，0 表示当前轮结束后出队） */
  remainingRepeats: number
  /** 已完成轮次数（服务端权威累计值，用于识别无限循环或单项循环跨轮重置） */
  completedRepeats?: number
  /** 执行类型 */
  executionKind?: ActionExecutionKind
  /** 关联的战斗遭遇 ID */
  combatEncounterId?: string | null
  /** 跨节点移动目标节点 ID */
  travelDestinationNodeId?: string | null
  /** 行动开始地点锚点节点 ID（ActionIntent.AnchorNodeId 投影；自动移动开轮时作为目标地点） */
  anchorNodeId?: string | null
  /** 移动全程总里程（服务端世界图边距权威值） */
  travelTotalDistance?: number | null
  /** 移动路段进度详情列表（每段携带边 ID 与里程） */
  travelSegments?: TravelSegment[] | null
  /** 远征/遭遇战执行进度 */
  expedition?: ExpeditionProgress | null
  /** 是否勾选斗法（PVP 匹配），仅战斗遭遇行动有效 */
  pvpEnabled: boolean
  /** 讨伐难度等级（0~5）：默认 0，T1~T5 为 1~5 */
  difficulty: number
  /** 强化等行动的目标物品 ID（ActionIntent.TargetItemId 投影） */
  targetItemId?: string | null
  /** 辅助物品 ID（如强化保护材料；ActionIntent.AuxItemId 投影） */
  auxItemId?: string | null
  /** 行动参数中的目标强化等级（ActionIntent.Parameters["targetLevel"] 投影） */
  targetLevel?: number | null
  /** 强化行动当前强化的物品变体等级（单品锁定追踪） */
  enhancementCurrentLevel?: number | null
  /** 本批已达标件数，区别于强化尝试次数 completedRepeats */
  enhancementCompletedItems?: number
  /** 行动意图的动态参数字典（如 targetLevel、protectLevel、initialLevel、batchCount） */
  parameters?: Record<string, number> | null
  /** 行动参与会话标记：组织适配器创建，行动执行与表现不识别组织类型。 */
  participation?: { sessionId: string; endsAtUnixSeconds?: number | null } | null
}

/** 判断队列行动是否属于行动参与会话。 */
export function hasActionParticipation(entry: Pick<QueueEntry, 'participation'>): boolean {
  return entry.participation != null
}
/**
 * 旅行移动路段数据（服务端世界图权威分段）
 */
export interface TravelSegment {
  /** 地图边 ID */
  edgeId: string
  /** 该路段在整条旅途上的起始归一化进度 */
  startProgress: number
  /** 该路段在整条旅途上的结束归一化进度 */
  endProgress: number
  /** 该路段耗时（秒） */
  durationSeconds: number
  /** 该路段里程（世界图边距） */
  distance: number
}


/**
 * 自动消耗品槽位配置
 */
export interface AutoUseSlot {
  /** 绑定的物品 ID（为 null 时为空槽） */
  itemId: string | null
  /** 单次使用数量 */
  quantity: number
  /** 是否启用 */
  enabled: boolean
  /** 已开启的持续消耗品剩余有效秒数（银河奶牛式） */
  remainingDurationSeconds?: number
  /** 仅记录使用时点数；持续增效取当前有效装备。 */
  consumableEffectPoints?: number
  /** 栏位分组：战斗域分 potion（药品栏）与 general（通用栏），其余行动域恒为 general */
  group?: 'potion' | 'general'
}

/**
 * 玩家行动队列完整状态
 */
export interface QueueState {
  /** 队列中的行动条目列表 */
  entries: QueueEntry[]
  /** 是否开启全局循环 */
  loopEnabled: boolean
  /** 开轮地点不符时是否自动移动回入队锚点 */
  autoTravelEnabled: boolean
  /** 队列是否处于手动暂停 */
  paused: boolean
  /** 各物品栏域对应的自动消耗品槽位映射（历练 6 槽、技艺 3 槽、战斗药品 3+通用 3） */
  autoUseSlots: Record<AutoUseBarType, AutoUseSlot[]>
}

/**
 * 同波单个敌方单位的战斗快照（服务端投影：名称/生命层次/立绘/实时战斗字段随快照下发）。
 * 属性面板为按需一次性交付——UnitInspect 登记后随下一帧快照携带一次即停止，
 * 前端按 enemyId 缓存复用；未点开详情的怪不占带宽；图鉴/生态等战前查看走 CombatantDefinition 本地目录。
 */
/**
 * 战内 Buff 快照（服务端投影）：战斗时钟到期时刻与效果通道载荷随单位快照下发，
 * 结算权威在服务端；expiresAtSeconds 与 battleElapsedSeconds 同一时钟域。
 */
export interface CombatBuffEntry {
  /** Buff 配置 ID */
  buffId: string
  /** Buff 显示名（授予时定格） */
  name: string
  /** 当前叠加层数 */
  stacks: number
  /** 到期时刻（战斗时钟秒，与 battleElapsedSeconds 同域；double.MaxValue 表示永驻） */
  expiresAtSeconds: number
  /** 数值效果通道载荷（每层基础值；resistancePoints 为实例总值），总纲 §7.9.5.3 */
  effects: BuffEffectEntry[]
  /** 属性百分比修饰（可选） */
  statRatios?: Record<string, number> | null
}

export interface ExpeditionSummon {
  id: string
  name: string
  sourceId: string
  sideIndex: number
  expiresAtSeconds: number
  hitpoints: number
  maxHitpoints: number
  manapoints: number
  maxManapoints: number
  shield: number
  buffs: CombatBuffEntry[] | null
}

export interface ExpeditionEnemy {
  summons?: ExpeditionSummon[]
  /** 配表怪物定义 ID */
  enemyId: string
  /** 显示名 */
  name: string
  /** 生命层次：normal / elite / boss */
  rank: string
  /** 立绘渲染配置 */
  visual?: CharacterVisual | null
  /** 当前气血 */
  hitpoints: number
  /** 当前灵力 */
  manapoints: number
  /** 当前护盾值 */
  shield?: number
  /** 气血上限（血蓝条分母，配表缺失时为 null） */
  maxHitpoints?: number | null
  /** 灵力上限 */
  maxManapoints?: number | null
  /** 下一次动作或待机复查的战斗时刻（秒）；吟唱中为吟唱完成时刻 */
  nextAttackAtSeconds: number
  /** 累计出手次数 */
  attackCount: number
  /** 有效威胁值：基础实际值×(1+威胁增幅点数/100)，与目标判定同口径 */
  threat: number
  /** 正在吟唱的技能 ID；idle 状态下也为 null */
  pendingAbilityId?: string | null
  /** 当前动作总时长秒数（吟唱时长或普攻间隔，服务端权威值） */
  pendingActionDurationSeconds: number
  /** 服务端权威出手时间线类别；idle 表示收剑待机/复查边界，不得合成普攻表现 */
  pendingActionKind?: CombatPendingActionKind | null
  /** 完整战斗属性面板（与玩家 combat.attributes 同一形状）；仅被观察目标命中时随快照携带 */
  attributes?: CombatAttributes | null
  /** 生效中的战内 Buff（战斗时钟到期时刻随快照下发） */
  buffs?: CombatBuffEntry[] | null
}

/**
 * 组队讨伐盟友单位快照（expedition.allies 数组元素，§21.13）。
 * 按会话规格成员序排列，包含全部在场成员（含本机成员位）。
 * 属性面板为按需一次性交付——UnitInspect 登记 side:ally + memberIndex 后随下一帧快照
 * 携带一次开打冻结面板即停止，前端按 ally:{playerId} 缓存复用。
 */
export interface ExpeditionAlly extends Partial<FabaoResources> {
  summons?: ExpeditionSummon[]
  /** 会话规格成员序下标（0 起，与 allies 数组序一致） */
  memberIndex: number
  /** 成员玩家 ID（与队伍名册 playerId 配对键） */
  playerId: string
  /** 成员道号 */
  displayName: string
  avatar?: string
  /** 当前气血 */
  hitpoints: number
  /** 当前灵力 */
  manapoints: number
  /** 当前护盾值 */
  shield?: number
  /** 气血上限（血蓝条分母，快照缺失时为 null） */
  maxHitpoints?: number | null
  /** 灵力上限 */
  maxManapoints?: number | null
  /** 下一次动作或待机复查的战斗时刻（秒，与 battleElapsedSeconds 同一时钟） */
  nextAttackAtSeconds: number
  /** 累计出手次数 */
  attackCount: number
  /** 有效威胁值：基础实际值×(1+威胁增幅点数/100)，与目标判定同口径 */
  threat: number
  /** 正在吟唱的技能 ID；idle 状态下也为 null */
  pendingAbilityId?: string | null
  /** 当前动作总时长秒数（吟唱时长或普攻间隔，服务端权威值） */
  pendingActionDurationSeconds: number
  /** 服务端权威出手时间线类别；idle 表示收剑待机/复查边界，不得合成普攻表现 */
  pendingActionKind?: CombatPendingActionKind | null
  /** 倒地复活截止点（战斗时钟秒）；存活或无复活窗口时为 null */
  respawnAtSeconds?: number | null
  /** 复活等待条件标记（战斗时钟秒）：读条已走完但复活策略条件尚未成立时的下次复查时刻；
   * 非 null 表示「正在等待复活条件」——此时 respawnAtSeconds 已被推到未来复查点，UI 不应再显示读条倒计时 */
  respawnWaitingUntilSeconds?: number | null
  /** 开打冻结战斗属性面板（与玩家 combat.attributes 同一形状）；仅被观察目标命中时随快照携带 */
  attributes?: CombatAttributes | null
  /** 开打冻结功法槽位（CombatAbilitySlot 形状）；与 attributes 同帧一次性交付，未观察时为 null */
  skills?: CombatAbilitySlot[] | null
  /** 开打定格已穿戴装备（仅装配展示用）；与 attributes 同帧一次性交付，未观察时为 null */
  equipment?: EquippedItem[] | null
  /** 生效中的战内 Buff（战斗时钟到期时刻随快照下发） */
  buffs?: CombatBuffEntry[] | null
}

/**
 * 遭遇战单次打击/受创事件（伤害/闪避/破招/拆招/暴击），用于战场浮字与动作反馈
 */
export interface CombatRecentEvent {
  /** 战斗时钟时刻（秒） */
  at: number
  /** 出手方 ID (player / enemy:0 / ally:1) */
  attackerId: string
  /** 受击方 ID */
  targetId: string
  /** 实收伤害 */
  damage: number
  /** 是否命中（false 为闪避） */
  hit: boolean
  /** 是否暴击 */
  critical?: boolean
  /** 是否破招 */
  broken?: boolean
  /** 是否拆招 */
  parried?: boolean
  /** 施放技能 ID（普攻为 null） */
  abilityId?: string | null
  /** 结算后的受击方剩余气血 */
  targetHp?: number
  /** 结算后的出手方剩余护盾 */
  attackerShield?: number
  /** 结算后的受击方剩余护盾 */
  targetShield?: number
}

/**
 * 远征探索与战斗实时进度结构
 */
export interface ExpeditionProgress {
  poJing?: {
    stage: 'suidan' | 'jieying' | 'xinmo'
    progress: number
    danMaxHp: number
    stageSeconds: number
    windowSeconds: number
    threshold: number
    enemyName: string
  }
  playerFabao?: FabaoState
  playerSummons?: ExpeditionSummon[]
  /** 阶段：行进(travel)、初次搜寻(initial-search)、搜寻(search)、战斗中(combat)等 */
  phase: ExpeditionPhase
  /** 当前阶段归一化进度 (0.0 ~ 1.0) */
  progress: number
  /** 阶段已消耗秒数 */
  elapsedSeconds: number
  /** 阶段总秒数 */
  durationSeconds: number
  /** 当前远征历练选定的难度等级（0: 默认, 1~5: T1~T5） */
  difficulty?: number
  /** 玩家当前生命值 */
  playerHitpoints?: number | null
  /** 玩家当前灵力值 */
  playerManapoints?: number | null
  /** 玩家当前护盾值 */
  playerShield?: number | null
  /** 本场战斗已流逝的战斗时钟秒数（出手/技能时刻表的参照系） */
  battleElapsedSeconds?: number
  /** 玩家下一次动作或待机复查的战斗时刻（秒），配合 battleElapsedSeconds 推导行动条 */
  playerNextAttackAtSeconds?: number
  /** 排定当前动作时的权威总时长（秒），不随其后的速度变化重算。 */
  playerPendingActionDurationSeconds?: number | null
  /** 服务端权威出手时间线类别；idle 表示藏锋收剑待机/复查边界，不得合成普攻表现 */
  playerPendingActionKind?: CombatPendingActionKind | null
  /** 敌方当前生命值（首个存活敌人） */
  enemyHitpoints?: number | null
  /** 敌方当前灵力值（首个存活敌人） */
  enemyManapoints?: number | null
  /** 敌人定义标识符（首个存活敌人） */
  enemyId?: string | null
  /** 同波全体敌人快照（战斗中非空，按下标稳定排序；原地复活倒地窗口内仍保留） */
  enemies?: ExpeditionEnemy[] | null
  /** 原地复活截止点（战斗时钟秒）：倒地窗口内非空，其余为 null */
  playerRespawnAtSeconds?: number | null
  /** 原地复活读条总时长（秒）：倒地窗口内非空 */
  playerRespawnDurationSeconds?: number | null
  /** 复活等待条件标记（战斗时钟秒）：读条已走完但本人复活策略条件尚未成立时的下次复查时刻；
   * 非 null 表示「正在等待复活条件」——此时 playerRespawnAtSeconds 已被推到未来复查点，UI 不应再显示读条倒计时 */
  playerRespawnWaitingUntilSeconds?: number | null
  /** 当前波次序号 */
  waveNumber?: number | null
  /** 玩家有效威胁值：基础实际值×(1+威胁增幅点数/100)，与目标判定同口径 */
  playerThreat?: number | null
  /** 本机生效中的战内 Buff（含开战注入的消耗品副本）；非战斗相位 PlayerState 为空为 null */
  playerBuffs?: CombatBuffEntry[] | null
  /** 遭遇战 ID */
  encounterId?: string | null
  /** 秘境副本 ID（仅秘境战斗非空） */
  dungeonId?: string | null
  /** 秘境总波数（标准为 10） */
  dungeonTotalWaves?: number | null
  /** 本把秘境是否已在第 1 波开局完成体力扣除 */
  dungeonEnergyCharged?: boolean | null
  /** 金丹渡劫道途 ID（仅金丹天劫行动非空） */
  tribulationPathId?: string | null
  /** 金丹渡劫起始重数（1..9） */
  tribulationStartWave?: number | null
  /** 金丹渡劫总重数（固定 9） */
  tribulationTotalWaves?: number | null
  /** 斗法回放显示信息（仅 phase 为 duel / duel-pending 时可能下发） */
  duel?: ExpeditionDuel | null
  /** 行动参与会话盟友阵列：按参与者固定顺序下发，含本机成员位。 */
  allies?: ExpeditionAlly[] | null
  /** 本机成员在 allies 中的下标 */
  selfIndex?: number | null
  /** 最近步进产生的基础战斗事件流（普攻/技能命中/闪避/破招/拆招/暴击） */
  recentEvents?: CombatRecentEvent[] | null
}

/**
 * 斗法（PVP）暂存区物品批次：
 * 勾选斗法的战斗行动期间，战斗掉落先入暂存区；
 * 服务端按 stagedBucketSeconds（300s）档位桶合并，acquiredAtUnixSeconds 为桶尾时刻，
 * + 1200s 到期自动结算入钱包，斗法败北则全部归胜方。
 */
export interface DuelStagedItem {
  /** 物品配置 ID */
  itemId: string
  /** 本批暂存数量 */
  quantity: number
  /** 批次桶尾 Unix 秒时间戳（结算时刻 = 该值 + 1200s） */
  acquiredAtUnixSeconds: number
}

/**
 * 单场战斗行动的六维经验入账集合
 */
export interface BattleReportRootExp {
  stamina: number
  meridians: number
  attack: number
  bone: number
  agility: number
  consciousness: number
}

/**
 * 战报物品收益条目（按 itemId 聚合）
 */
export interface BattleReportItem {
  itemId: string
  quantity: number
}

/**
 * 战报功法技能经验条目（按 abilityId 聚合）
 */
export interface BattleReportAbilityExp {
  abilityId: string
  experience: number
}

/**
 * 战报等级提升条目：kind 区分境界 / 六维 / 功法 / 技艺四类目标。
 * - realm：境界提升，targetId 为空串；
 * - root：六维提升，targetId 为六维键（stamina/meridians/attack/bone/agility/consciousness）；
 * - ability：功法提升，targetId 为功法 ID；
 * - technique：技艺提升，targetId 为技艺 ID。
 */
export interface BattleReportLevelUp {
  kind: 'realm' | 'root' | 'ability' | 'technique'
  targetId: string
  fromLevel: number
  toLevel: number
}

/** 战报技艺经验条目（按 techniqueId 聚合）。 */
export interface BattleReportTechniqueExp {
  techniqueId: TechniqueId | string
  experience: number
}

/**
 * 行动内战斗单位类别（wire 数值枚举）：本机玩家 / 参与会话盟友 / 怪物类型桶。
 * 斗法对方玩家队伍不入账；同类型怪物合并为一个 monster 单位。
 */
export type BattleReportCombatantKind = 'self' | 'ally' | 'monster'

/** 单个伤害来源累计：键为来源定义 ID（ability./item./equipment./trait.）或 `$` 固定键（$basic 普攻 / $reflect 反伤） */
export interface BattleReportDamageSource {
  /** 来源键 */
  sourceKey: string
  /** 物理伤害 */
  physical: number
  /** 术法伤害 */
  spell: number
  /** 真实伤害 */
  trueDamage: number
}

/** 单个治疗来源累计（键为来源定义 ID 或 `$drain` 气血汲取固定键） */
export interface BattleReportHealingSource {
  /** 来源键 */
  sourceKey: string
  /** 治疗量 */
  amount: number
}

/**
 * 行动内单个统计单位的战斗累计行：伤害输出/实收/减免按物理·术法分列，
 * 治疗分自动回复（healingRegen）与其他治疗输出（healingOther）。
 * 减免 = 命中时原始威力 − 实际落账伤害。
 */
export interface BattleReportCombatant {
  /** 单位键：player / ally:{成员下标} / monster:{怪物定义 ID} */
  unitKey: string
  /** 单位类别 */
  kind: BattleReportCombatantKind
  /** 展示名（道号/成员名/怪物名） */
  displayName: string
  /** 造成物理伤害 */
  damageDealtPhysical: number
  /** 造成真实伤害。 */
  damageDealtTrue: number
  /** 承受真实伤害。 */
  damageTakenTrue: number
  /** 造成术法伤害 */
  damageDealtSpell: number
  /** 实收物理伤害 */
  damageTakenPhysical: number
  /** 实收术法伤害 */
  damageTakenSpell: number
  /** 减免物理伤害 */
  damageMitigatedPhysical: number
  /** 减免术法伤害 */
  damageMitigatedSpell: number
  /** 自动回复量（战内 5 秒 tick 与行动期间战外自然回复） */
  healingRegen: number
  /** 其他治疗输出量（技能治疗、气血汲取、药品瞬回） */
  healingOther: number
  /** 输出侧伤害来源明细（additive 可缺省；无来源数据时缺省） */
  damageSources?: BattleReportDamageSource[]
  /** 治疗来源明细（additive 可缺省，仅非自动回复治疗） */
  healingSources?: BattleReportHealingSource[]
}

/**
 * 行动收益账本（当前行动实例 / 离线挂机 / 每日统计 / 归档历史共用结构）。
 * reportId 为行动实例 ID；离线账本固定 "offline"，每日账本固定 "daily"（两者 actionId/actionName 允许空串）。
 */
export interface BattleReport {
  /** 账本唯一 ID（行动实例 ID 或固定 offline/daily） */
  reportId: string
  /** 行动配置 ID */
  actionId: string
  /** 行动显示名快照 */
  actionName: string
  /** 行动开始 Unix 秒 */
  startedAtUnixSeconds: number
  /** 行动结束/归档 Unix 秒（进行中为 0） */
  endedAtUnixSeconds: number
  /** 修为入账量（当前层修为计量条瓶颈截断后的真实增量） */
  experience: number
  /** 底蕴净变动（修为满溢沉淀为正、修炼消耗兑换为负） */
  foundation: number
  /** 战斗经验入账量（按修为基础量等额入账，不受增幅影响） */
  combatExperience: number
  /** 六维经验入账量 */
  rootExp: BattleReportRootExp
  /** 功法技能经验入账列表 */
  abilityExp: BattleReportAbilityExp[]
  /** 生活技艺经验入账列表 */
  techniqueExp: BattleReportTechniqueExp[]
  /** 期间发生的等级提升（境界/六维/功法/技艺） */
  levelUps: BattleReportLevelUp[]
  /** 物品获得列表 */
  items: BattleReportItem[]
  /** 物品失去列表（行动输入、自动消耗品、斗法暂存被缴） */
  itemsLost: BattleReportItem[]
  /** 已完成轮次 */
  cycles: number
  /** 战斗遭遇场次 */
  encounters: number
  /** 普通敌怪击杀数 */
  normalKills: number
  /** 精英敌怪击杀数 */
  eliteKills: number
  /** 首领敌怪击杀数 */
  bossKills: number
  /** 死亡次数（讨伐失败与斗法败北） */
  deaths: number
  /** 每日账本所属自然日序号（UTC+8，仅每日账本使用） */
  dayIndex: number
  /** 本场行动内斗法胜场数 */
  duelWins: number
  /** 本场行动内斗法负场数 */
  duelLosses: number
  /** 行动内战斗单位统计（仅进行中行动账本下发；归档账本为空列表） */
  combatants: BattleReportCombatant[]
  /** 斗法缴获物品收益列表 */
  duelItemsGained: BattleReportItem[]
  /** 斗法损失物品明细列表 */
  duelItemsLost: BattleReportItem[]
  /** 行动内已记录的 PVP 斗法场次数量（明细由 /duel-records 按需拉取） */
  duelRecordCount: number
}

/** 斗法紧凑记录中的参战单位条目（服务端短键映射） */
export interface DuelRecordUnitDto {
  /** 单位展示名 */
  n: string
  /** 是否属于观看方阵营 */
  ally?: boolean
  /** 玩家 ID（可选） */
  pid?: string | null
}

/** 斗法紧凑记录中的单条效果明细（服务端短键映射） */
export interface DuelRecordEffectDto {
  /** 效果来源单位下标 */
  s: number
  /** 效果目标单位下标 */
  tg: number
  /** 效果类别：0=Damage,1=Heal,2=ManaRestore,3=BuffGrant,4=HpDrain,5=ManaDrain,6=Reflect,7=TraitBurst,8=FormationStrike,9=UpkeepCost,10=Downed */
  ek: number
  /** 伤害大类：0=物理,1=术法,2=真实 */
  dk?: number
  /** 五行属性：0=无,1=金,2=木,3=水,4=火,5=土 */
  el?: number
  /** 判定标志位：1=命中,2=闪避,4=暴击,8=破招,16=化解 */
  fl?: number
  /** 数值（伤害/治疗/回复/层数/消耗） */
  v?: number
  /** 关联实体 ID 在 defs 池中的下标 */
  df?: number | null
}

/** 斗法紧凑记录中的单次行动条目（服务端短键映射） */
export interface DuelRecordActionDto {
  /** 战斗相对时钟秒 */
  t: number
  /** 行动主体单位下标 */
  a: number
  /** 行动大类：0=普攻,1=功法,2=物品,3=阵法,4=特质,5=周期 */
  k: number
  /** 主实体 ID 在 defs 池中的下标 */
  d?: number | null
  /** 切态覆写名称在 defs 池中的下标 */
  o?: number | null
  /** 合并归属本次行动的全部效果明细 */
  fx: DuelRecordEffectDto[]
}

/** 单场 PVP 斗法紧凑记录 */
export interface DuelBattleRecordDto {
  /** 斗法场次 ID */
  id: string
  /** 发生/结算 Unix 秒 */
  at: number
  /** 战斗总时长秒 */
  dur: number
  /** 观看方结局：0=进行中,1=胜,2=负,3=平 */
  out: number
  /** 是否弃战 */
  ff?: boolean
  /** 是否触发单场 1000 次行动上限截断 */
  tr?: boolean
  /** 参战单位列表 */
  u: DuelRecordUnitDto[]
  /** 实体 ID 字典池 */
  defs: string[]
  /** 行动时间轴 */
  acts: DuelRecordActionDto[]
}

/** 按需拉取当前行动斗法记录的响应体 */
export interface PlayerDuelRecordsResponseDto {
  actionId: string
  records: DuelBattleRecordDto[]
}

/**
 * 斗法（PVP）分段状态（快照/增量 duel section 载荷）
 */
export interface DuelState {
  /** 斗法遭遇计数（>0 时下次战斗可触发玩家匹配） */
  encounterCharges: number
  /** 斗法冷却截止 Unix 秒（败北后 1 小时不再进入斗法） */
  cooldownUntilUnixSeconds: number
  /** 进行中的斗法 ID（无则 null） */
  activeDuelId: string | null
  /** 暂存区物品列表 */
  stagedItems: DuelStagedItem[]
  /** 当前队首行动账本 */
  currentReport: BattleReport | null
  /** 离线挂机账本（每次离线会话重置，reportId 固定 "offline"） */
  offlineReport: BattleReport | null
  /** 每日统计账本（自然日重置，reportId 固定 "daily"） */
  dailyReport: BattleReport | null
  /** 服务端保留的最近战报（最多 10 条） */
  reports: BattleReport[]
}

/**
 * 斗法剧本单条事件：出手时刻、双方身份与结算后的气血/灵力真值（服务端推演快照透传）
 */
export interface ExpeditionDuelEvent {
  jindanManaAfter?: number
  fabaoManaAfter?: number
  /** 事件发生的剧本时刻（秒，与 battleElapsedSeconds 同一时钟） */
  atSeconds: number
  /** 动作排定时的总时长（秒）；0 为衍生事件，不显示读条。 */
  actionDurationSeconds?: number | null
  /** 出手方是否为斗法发起方（结合 viewerIsInitiator 翻译为本方/对方） */
  attackerIsInitiator: boolean
  /** 受击方是否为斗法发起方 */
  targetIsInitiator: boolean
  /** 出手方在其阵营中的下标（0..4；1v1 为 0） */
  attackerUnitIndex?: number
  /** 受击方在其阵营中的下标（0..4；1v1 为 0） */
  targetUnitIndex?: number
  /** 出手功法/物品 ID（普攻为 null，用于行动条与 VFX 解析） */
  abilityId?: string | null
  /** 受击方结算后剩余气血 */
  targetHitpointsAfter?: number
  /** 出手方结算后剩余灵力 */
  attackerManapointsAfter: number
  /** 受击方结算后剩余灵力 */
  targetManapointsAfter: number
  /** 出手方结算后剩余护盾 */
  attackerShieldAfter?: number
  /** 受击方结算后剩余护盾 */
  targetShieldAfter?: number
  /** 本次攻击是否命中（false 为闪避） */
  hit?: boolean
  /** 结算伤害 */
  damage?: number
  /** 本次治疗量 */
  healing?: number
  /** 是否暴击 */
  critical?: boolean
  /** 是否破招 */
  broken?: boolean
  /** 是否拆招 */
  parried?: boolean
}

/**
 * 多方斗法回放中的单个参战玩家镜像（原生支持 1~5 vs 1~5）
 */
export interface ExpeditionDuelUnit {
  fabaoItemId?: string
  fabaoEnhancementLevel?: number
  playerId: string
  displayName: string
  avatar: string
  hitpoints: number
  manapoints: number
  shield?: number
  maxHitpoints: number
  maxManapoints: number
  attributes?: CombatAttributes | null
  skills?: CombatAbilitySlot[] | null
  equipment?: EquippedItem[] | null
}

/**
 * 远征斗法回放显示信息（expedition.duel 载荷）
 */
export interface ExpeditionDuel {
  /** 对手队伍道号 */
  opponentName: string
  opponentAvatar?: string
  /** 本方是否为斗法发起方 */
  isInitiator: boolean
  /** 斗法结果枚举：0 未决 / 1 胜 / 2 负 / 3 平 */
  outcome: number
  /** 是否已结算 */
  resolved: boolean
  /** 是否因认输/逃逸判负 */
  forfeited: boolean
  /** 对手气血上限（镜像血蓝条分母，常驻标量） */
  opponentMaxHitpoints?: number | null
  /** 对手灵力上限 */
  opponentMaxManapoints?: number | null
  /** 对手镜像完整战斗属性（撮合时冻结；按需投影——仅观察目标命中镜像位时随快照携带） */
  opponentAttributes?: CombatAttributes | null
  /** 对手镜像功法槽位（撮合时冻结；与 opponentAttributes 同帧一次性交付） */
  opponentSkills?: CombatAbilitySlot[] | null
  /** 对手镜像已穿戴装备（撮合时冻结；与 opponentAttributes 同帧一次性交付） */
  opponentEquipment?: EquippedItem[] | null
  /** 对手当前生命值（随回放事件推进） */
  opponentHitpoints: number
  /** 对手当前灵力值（随回放事件推进） */
  opponentManapoints: number
  /** 对手当前护盾值（随回放事件推进） */
  opponentShield?: number
  /** 本机玩家在己方斗法阵容中的下标（0..4；1v1 为 0） */
  selfUnitIndex?: number
  /** 己方全体参战玩家镜像（1~5 人，旧 1v1 存档缺省为 null） */
  selfUnits?: ExpeditionDuelUnit[] | null
  /** 对方全体参战玩家镜像（1~5 人，旧 1v1 存档缺省为 null） */
  opponentUnits?: ExpeditionDuelUnit[] | null
  /** 剧本总时长（秒） */
  durationSeconds: number
  /** 剧本事件列表（用于推导双方下一次出手与资源条的行动条） */
  events: ExpeditionDuelEvent[]
}

/**
 * 实时战斗动作状态（攻击、施法、受控、读条）
 */
export interface CombatActionState {
  /** 动作显示名 */
  name: string
  /** 动作类别 */
  kind: CombatActionKind
  /** 已进行毫秒数 */
  elapsedMilliseconds: number
  /** 动作总耗时毫秒数 */
  durationMilliseconds: number
  /** 服务端给出的预计完成时刻（Unix 毫秒，用于校准读条） */
  completesAtUnixMilliseconds?: number | null
}

/**
 * 角色视觉渲染配置
 */
export interface CharacterVisual {
  /** 渲染器形态 */
  renderer: CharacterRendererKind
  /** 渲染源：图片 URL / 字符字形 / 模型资源标识，含义随 renderer 变化 */
  source: string
  /** 预览/封面图（live2d、model3d 等重型渲染的占位海报） */
  poster?: string | null
}

/**
 * 实时战斗血蓝资源与冷却状态
 */
export interface CombatResourceState {
  /** 当前气血 */
  hitpoints: number
  /** 气血上限 */
  maxHitpoints: number
  /** 当前灵力 */
  manapoints: number
  /** 灵力上限 */
  maxManapoints: number
  /** 功法冷却表：abilityId -> 剩余冷却毫秒 */
  abilityCooldownMilliseconds?: Record<string, number> | null
  /** 术法槽符箓冷却表（符法·天命）：itemId -> 剩余冷却毫秒 */
  talismanCooldownMilliseconds?: Record<string, number> | null
  /** 战斗消耗品冷却表：槽位下标 -> 剩余冷却毫秒 */
  consumableCooldownMilliseconds?: number[] | null
  /** 当前吟唱中的功法 ID（无则 null） */
  castingAbilityId?: string | null
  /** 吟唱剩余毫秒数 */
  castRemainingMilliseconds?: number
  /** 吟唱总毫秒数（配表吟唱 × 施法时间乘区；仅吟唱中下发，无吟唱为 null） */
  castTotalMilliseconds?: number | null
}

/**
 * 统一战斗属性面板（服务端权威终值；玩家/妖兽/斗法镜像同一形状同一语义）。
 * 全部百分比属性按点数下发（100 点 = 100%，总纲第七篇 §7.7.5），
 * 前端按对应曲线渲染：增伤类 Linear（+x → ×(1+x/100)），减伤/速率类 NonLinear（+x → ×100/(100+x)）。
 */
/** 通用基础属性独立乘区层（总纲 §3.2.5 / §7.1：如灵根 "linggen"、金丹 "jindan"） */
export interface IndependentStatMultiplierLayer {
  /** 层稳定源 ID */
  sourceId: string
  /** 展示名（如「灵根」「金丹」） */
  displayName: string
  /** 属性键 → 独立乘区增益比例（如 0.45 表示 ×1.45） */
  ratios: Record<string, number>
}

export interface CombatAttributes {
  maxHitpoints: number
  maxManapoints: number
  /** 物理攻击力（普攻结算基准） */
  physicalAttack: number
  /** 术法攻击力（术法技能结算基准） */
  spellAttack: number
  armor: number
  magicResistance: number
  accuracy: number
  evasion: number
  /** 暴击点数（与目标免暴对抗决定暴击率） */
  critical: number
  /** 免暴点数（降低被暴击概率） */
  criticalResistance: number
  /** 暴击伤害点数（Linear：暴击倍率 = 1+点数/100，基础 50 点即 150%） */
  criticalDamagePoints: number
  /** 破招点数（与化解对抗） */
  breakPower: number
  /** 化解点数（与破招对抗） */
  parryResolve: number
  hpRegenPerFiveSeconds: number
  mpRegenPerFiveSeconds: number
  attackIntervalMilliseconds: number
  /** 物理增伤点数（Linear） */
  physicalDamageBonusPoints: number
  /** 法术增伤点数（Linear） */
  spellDamageBonusPoints: number
  metalDamageBonusPoints: number
  woodDamageBonusPoints: number
  waterDamageBonusPoints: number
  fireDamageBonusPoints: number
  earthDamageBonusPoints: number
  /** 总增伤点数（Linear） */
  totalDamageBonusPoints: number
  /** 普攻增幅点数（Linear） */
  basicAttackBonusPoints: number
  /** 技能增幅点数（Linear） */
  skillBonusPoints: number
  /** 符箓伤害增幅点数（Linear：仅作用于造成伤害的符箓） */
  talismanDamageBonusPoints?: number
  /** 阵法伤害增幅点数（Linear：仅作用于造成伤害的阵盘） */
  formationDamageBonusPoints?: number
  /** 物理减伤点数（NonLinear） */
  physicalDamageReductionPoints: number
  /** 法术减伤点数（NonLinear） */
  spellDamageReductionPoints: number
  metalDamageReductionPoints: number
  woodDamageReductionPoints: number
  waterDamageReductionPoints: number
  fireDamageReductionPoints: number
  earthDamageReductionPoints: number
  /** 总减伤/免伤点数（NonLinear，末位收口） */
  damageAbsorptionPoints: number
  /** 固定伤害提升（不吃抗性与增幅） */
  fixedDamageBonus: number
  /** 固定伤害减免（最低截断为 0） */
  fixedDamageReduction: number
  /** 固定物理伤害提升 */
  fixedPhysicalDamageBonus: number
  /** 固定物理伤害减免 */
  fixedPhysicalDamageReduction: number
  /** 固定法术伤害提升 */
  fixedSpellDamageBonus: number
  /** 固定法术伤害减免 */
  fixedSpellDamageReduction: number
  /** 攻击速度点数（NonLinear：仅缩短普攻读条） */
  attackSpeedPoints: number
  /** 行动速度点数（NonLinear：缩短全部读条） */
  actionSpeedPoints: number
  /** 冷却缩减点数（NonLinear：缩短全部冷却） */
  cooldownReductionPoints: number
  /** 威胁增幅点数（Linear） */
  /** 修为获取增幅点数（Linear：全渠道生效） */
  cultivationExpBonusPoints?: number
  /** 战斗修为获取增幅点数（Linear：仅战斗击杀等渠道生效） */
  combatExpBonusPoints?: number
  threatBonusPoints: number
  /** 气血汲取点数（Linear 非负） */
  hpDrainPoints: number
  /** 灵力汲取点数（Linear 非负） */
  mpDrainPoints: number
  /** 伤害反弹点数 */
  damageReflectPoints: number
  /** 治疗增幅点数（Linear） */
  healingBonusPoints: number
  /** 已装配特质 ID 列表（trait.*，装配顺序；怪物等无特质单位缺省为 null） */
  traits?: string[] | null
  /** 特质等级表（traitId → 等级；仅已解锁特质，按 traits 过滤取装配等级） */
  traitLevels?: Record<string, number> | null
  /** 通用基础属性独立乘区层明细（如灵根、金丹等，按结算顺序累乘） */
  independentMultiplierLayers?: IndependentStatMultiplierLayer[] | null
}

/**
 * 玩家背包中的单个物品堆叠实例
 */
export interface InventoryItem {
  /** 物品配置 ID */
  itemId: string
  /** 资产变体（如强化等级）；null/缺省表示基础形态。同一 itemId 的不同变体是独立余额行 */
  variant?: string | null
  /** 物品名称 */
  name: string
  /** 子类型键（左上角品类丝带展示口径） */
  subCategory: string
  /** 拥有数量 */
  amount: number
  /** 色调主题 */
  tone: 'green' | 'violet' | 'gold' | 'cyan' | string
  /** 图标字符/符号 */
  glyph: string
  /** 等阶 */
  tier?: number
  /** 描述文本 */
  description?: string
  /** 是否允许在市场上自由交易 */
  isTradable?: boolean
}

/**
 * 物品静态全局配置定义
 */
export interface ItemDefinition {
  /** 物品唯一 ID */
  itemId: string
  /** 物品显示名 */
  name: string
  /** 物品描述文案 */
  description: string
  /** 基础形态大类 */
  kind: ItemKind
  /** 主类型键（材料/消耗品/功法/货币等大分类） */
  category: ItemCategoryKey | string
  /** 子类型键（药材/矿石/丹药/秘籍/残卷等细分，左上角丝带展示） */
  subCategory?: string | null
  /** 等阶（1~8，映射品质与等级） */
  tier: number
  /** 显式境界/需求等级（若未配置则由 tier 推导） */
  level?: number | null
  /** 系统出售价（灵石） */
  sellPrice: number
  /** 是否允许市场挂单交易 */
  isTradable: boolean
  /** 是否允许在储物袋丢弃（缺省 true） */
  isDiscardable?: boolean
  /** 可分解材料在「秘法 · 分解」中成功时的直接产出（itemId → 数量） */
  disassembleOutputs?: Record<string, number> | null
  /** 书卷的固定分解概率，其他物品按秘法等级与物品等级差计算。 */
  disassembleSuccessChance?: number | null
  /** 可挂载自动使用槽位的物品栏域集合（自动消耗品准入声明） */
  usableBars: AutoUseBarType[]
  /** 使用冷却秒数 */
  cooldownSeconds: number
  /** 使用后即时恢复气血 */
  hitpointRestore: number
  /** 使用后按当前战时有效每5秒生命自动回复倍率瞬间恢复气血（如 3 表示 300%，受治疗加成增幅） */
  hitpointRestoreRegenRatio?: number
  /** 使用后即时恢复灵力 */
  manapointRestore: number
  /** 使用后按自身最大生命值赋予永久战内护盾比率（如 0.2 表示 20% MaxHP） */
  shieldMaxHpRatio?: number
  /** 使用后定额解除自身可驱散负面状态数量（如净煞符为 1，优先层数最高） */
  cleanseDebuffCount?: number
  /** 使用后是否解除自身全部可驱散负面状态（如太清化劫丹） */
  cleanseAllDebuffs?: boolean
  /** 使用后附加的 Buff 效果列表 */
  buffEffects?: ItemBuffEffectDefinition[] | null
  /** 持续生效总秒数（持续型消耗品） */
  durationSeconds?: number
  /** 是否持续型消耗品（开启后按生效时长持续增益） */
  isContinuous?: boolean
  /** 修炼产出倍率 */
  cultivationMultiplier?: number
  /** 历练采集产出倍率 */
  gatheringMultiplier?: number
  /** 炼丹产出倍率 */
  alchemyMultiplier?: number
  /** 百艺技艺行动速度加成比率（如 0.3 即 +30% 速度） */
  techniqueSpeedRatio?: number
  /** 强化成功率加成（如 0.03 即 +3% 成功率） */
  enhancementSuccessBonus?: number
  /** 同一消耗品允许占用的自动使用槽位数；0 表示最多一个 */
  stackableSlotCount?: number
  /** 自动消耗品独特效果互斥类型（0=普通不互斥，1=强化成功率提升；非0同类型全栏位至多装载1件） */
  uniqueEffectType?: number
  /** 耐久型持续消耗品（true 时槽位持有即生效，不消耗不耗竭；如聚灵阵盘） */
  durable?: boolean
  /** 增益类符箓消耗最大灵力比例（如神行符 0.05、隐身符 0.1） */
  manaCostRatio?: number
  /** 即时消耗品消耗当前灵力比例（如太清化劫丹 0.4 表示消耗 40% 当前灵力，0 灵力时消耗 0 仍可用） */
  currentManaCostRatio?: number
  /** 即时打击规格（符箓类消耗品：祭出即耗灵力造成元素术法/物理伤害或附加减益） */
  strike?: ConsumableStrikeDefinition | null
  /** 出厂默认战斗触发条件（如气血低于 50% 自动吃药） */
  triggers?: CombatTrigger[] | null
}

/**
 * 自动消耗品独特效果互斥类型枚举（与服务端 ConsumableUniqueEffect 对齐）
 */
export const ConsumableUniqueEffect = {
  /** 普通消耗品（不跨物品互斥） */
  None: 0,
  /** 强化成功率提升（如淬灵粉、固灵砂） */
  EnhancementSuccess: 1,
} as const

/**
 * 消耗品即时打击定义（雷击符/血剑符/怒焰符/定神符等）
 */
export interface ConsumableStrikeDefinition {
  /** 祭出消耗灵力占比（×最大灵力值） */
  manaCostRatio: number
  /** 基础伤害占比（×最大灵力值） */
  manaDamageRatio: number
  /** 气血消耗占比（×当前气血值，如血剑符 0.05） */
  hitpointCostRatio?: number
  /** 伤害中按自身最大生命折算的部分（如血剑符 0.2，对标雷击符灵力折算） */
  hitpointDamageRatio?: number
  /** 术法攻击加成占比（×术法攻击） */
  spellAttackRatio: number
  /** 物理攻击加成占比（×物理攻击，如血剑符 3.2） */
  physicalAttackRatio?: number
  /** 固定附加伤害（如血剑符 30） */
  flatDamage?: number
  /** 伤害大类：'physical' | 'spell'（缺省 'spell'） */
  damageKind?: string
  /** 目标范围：'enemy' | 'allEnemies'（缺省 'enemy'） */
  targetType?: string
  /** 附加燃魂层数的术法攻击比例（如怒焰符 0.1） */
  ranhunSpellAttackRatio?: number
  /** 附加燃魂的基础层数（如怒焰符 10） */
  ranhunBaseStacks?: number
  /** 打击命中附加的战内减益规格（如定神符附带 5 层麻痹） */
  onHitBuff?: AbilityBuffSpec | null
  /** 五行元素类别（metal/wood/water/fire/earth/none） */
  element: string
}

/**
 * Buff 修饰器唯一形状：行动收益授权 / 物品消耗品增益 / 活跃 Buff 三处共用同一字段集。
 * statRatios 为通用属性比率字典（key 为属性名，值按层数叠加进属性乘区）。
 */
export interface BuffModifiers {
  /** 每 5 秒结算点气血回复量 */
  hpRegen?: number
  /** 每 5 秒结算点灵力回复量 */
  mpRegen?: number
  /** 攻击速度点数（NonLinear） */
  attackSpeedPoints?: number
  /** 行动速度点数（NonLinear，如神行符 +10） */
  actionSpeedPoints?: number
  /** 总增伤点数（Linear，如合气丹 +15、破军杀阵 +15） */
  damageBonusPoints?: number
  /** 免伤点数（NonLinear 总减伤乘区） */
  damageAbsorptionPoints?: number
  /** 暴击伤害点数（Linear，如破军杀阵 +25） */
  criticalDamagePoints?: number
  /** 普攻增幅点数（Linear） */
  basicAttackBonusPoints?: number
  /** 技能增幅点数（Linear） */
  skillBonusPoints?: number
  /** 物理护甲后段比率（如金刚阵 +0.25） */
  defensePostRatio?: number
  /** 法术抗性后段比率（如金刚阵 +0.25） */
  magicResistancePostRatio?: number
  /** 威胁增幅点数（Linear，如隐身符 -100） */
  threatPoints?: number
  /** 气血回复后段比率（生效值 = 基础回复 ×(1+Σ比率)，与 mpRegenPostRatio 同为回复乘区末段） */
  hpRegenPostRatio?: number
  /** 灵力回复后段比率 */
  mpRegenPostRatio?: number
  /** 固定闪避点数 */
  evasion?: number
  /** 闪避后段比率乘区 */
  evasionPostRatio?: number
  /** 下次直接打击抵挡伤害比例（如天罡护体符 0.8 表示抵挡 80%） */
  nextHitDamageBlockRatio?: number
  /** 下次直接打击抵挡伤害上限占自身最大气血比例（如天罡护体符 2 表示上限 200% MaxHP） */
  nextHitDamageBlockMaxHpRatio?: number
  /** 到期时直接返还的固定气血量（不吃治疗增幅与减疗，如长生返元） */
  delayedFlatHealOnExpire?: number
  /** 通用属性比率字典（可选） */
  statRatios?: Record<string, number> | null
}

/**
 * 物品附加 Buff 效果定义（消耗品 buffs[] 配置，与领域结算字段一一对应）
 */
export interface ItemBuffEffectDefinition extends BuffModifiers {
  /** Buff 配置 ID（用于叠加归并与到期移除） */
  buffId?: string
  /** Buff 显示名 */
  name: string
  /** 单次生效秒数 */
  durationSeconds: number
  /** 是否全队共享光环（阵法类消耗品，false 时为使用者个人独立生效） */
  teamWide?: boolean
  /** 持续效果时钟作用域（wall：寻怪期继续生效并消耗；combat：寻怪期冻结） */
  clockScope?: 'wall' | 'combat'
}

/**
 * 服务端下发的日志事件数据
 */
export interface LogEvent {
  /** 当前内存日志流代际；玩家卸载重建或同版本重启后更换 */
  streamId?: string | null
  /** 服务端日志单调序号（用于去重与排序） */
  sequence: number
  /** 发生时刻（Unix 毫秒） */
  timestampUnixMilliseconds: number
  /** 语义模板文本，内嵌 {{kind:id|label|extra}} 引用标记（见 gameLogService.parseLogTemplate） */
  template: string
  /** 服务端侧已折叠的重复次数，缺省为 1 */
  count?: number
  /** 日志分组频道：`system`（系统）或 `combat`（战斗）；缺省视为 `system` */
  channel?: 'system' | 'combat'
}

/**
 * 角色身上当前生效的增益/减益状态 (Buff)
 * 数值效果以通道载荷承载（总纲 §7.9.5.3），与服务端 ActiveBuff/CombatBuffState 共享形态。
 */
export interface Buff {
  /** Buff 配置 ID */
  buffId: string
  /** Buff 显示名 */
  name: string
  /** 当前叠加层数 */
  stacks: number
  /** 到期时刻（Unix 秒） */
  expiresAtUnixSeconds: number
  /** 波间或静态快照冻结的剩余秒数（存在时不随服务端实时时钟继续倒扣） */
  frozenRemainingSeconds?: number
  /** 来源物品 ID */
  sourceItemId?: string | null
  /** 数值效果通道载荷（每层基础值；resistancePoints 为实例总值） */
  effects: BuffEffectEntry[]
  /** 通用属性比率字典（可选） */
  statRatios?: Record<string, number> | null
}

/**
 * 五行灵根点数（服务端 progression.heavenGate* 透传）。
 * 每系点数 0~100：100 点提供 100% 对应五行增伤；减伤走收益递减曲线，100 点即伤害减半。
 */
export interface LinggenValues {
  metal: number
  wood: number
  water: number
  fire: number
  earth: number
}

/** 强化单等级胜负记录 */
export interface EnhancementLevelStat {
  /** 尝试总次数 */
  attempts: number
  /** 成功次数 */
  successes: number
}

/** 服务端下发的装备分级强化暂存记录 */
export interface StagedEnhancementRecord {
  actionId: string
  itemId: string
  levels: Record<number, EnhancementLevelStat>
  isCompleted: boolean
  updatedAtUnixSeconds: number
}

/**
 * 角色历史累计统计数据
 */
export interface Stats {
  /** 服务端权威境界等级（1~127），缺省时由 experience 当前层修为反推 */
  realmLevel?: number
  /** 当前层修为计量条（progression.experience 透传，突破时由服务端按规则清零） */
  experience: number
  /** 累计修为总量（progression.lifetimeExperience 透传：历史修为类收益单调累计，突破不归零、满层沉淀亦计入） */
  lifetimeExperience: number
  /** 底蕴池（progression.foundation 透传：修为圆满后沉淀，修炼时消耗兑换额外修为，突破不清空） */
  foundation: number
  /** 开天门抽取的原始灵根分布（progression.heavenGateRolled 透传；未开天门为 undefined） */
  heavenGateRolled?: LinggenValues
  /** 已确认生效的五行灵根（progression.heavenGateConfirmed 透传；未入天门为 undefined） */
  heavenGateConfirmed?: LinggenValues
  /** 是否已完成入天门（progression.heavenGateEntered 透传） */
  heavenGateEntered?: boolean
  /** 逆天改命累计次数（progression.heavenGateRerollCount 透传：永久保留） */
  heavenGateRerollCount?: number
  /** 灵根破镜乘区（progression.linggenMultiplier 透传：入天门后每多一条有效灵根 +50%，未入天门为 1） */
  linggenMultiplier?: number
  /** 乘区后权威修为瓶颈（progression.expToNextLinggen 透传：配表瓶颈 × 灵根乘区，未入天门等于配表值） */
  expToNextLinggen?: number
  /** 已凝练根基点数（progression.genjiPoints 透传：每点 +1% 全六维向上取整） */
  genjiPoints?: number
  /** 是否已解锁根基常驻凝练（progression.genjiUnlocked 透传） */
  genjiUnlocked?: boolean
  /** 当前境界可达根基点数上限（progression.genjiCap 透传） */
  genjiCap?: number
  /** 凝练下一点根基所需的权威修为消耗（progression.genjiNextCost 透传） */
  genjiNextCost?: number
  /** 当前激活生效的金丹道途 ID（未结丹为 null/undefined） */
  jindanActivePathId?: string | null
  /** 全部已证金丹道途的历史最高品阶（key = 道途 ID，value = 1..9） */
  jindanPathGrades?: Record<string, number> | null
  /** 首次正式凝丹前当前选定的备劫道途 ID（未选或已成丹收尾后为 null/undefined） */
  jindanSelectedPathId?: string | null
  /** 尚未正式凝丹的各金丹道途已渡重数（key = 道途 ID，value = 1..9；重选道途独立保留） */
  jindanPendingWaves?: Record<string, number> | null
  jindanHasStarted?: boolean
  jindanFailureStacks?: number
  /** 当前激活金丹品阶（0 表示未结丹） */
  jindanActiveGrade?: number
  /** 当前激活金丹标准称号（如「丹成九品·天诛」） */
  jindanTitle?: string
  /** 全部已证道途中的最高单丹品阶（0..9） */
  jindanMaxGrade?: number
  /** 当前是否满足引动金丹天劫前置条件 */
  jindanCanTribulate?: boolean
  /** 当前激活金丹提供的额外特质点数上限（鸿钧专属） */
  jindanExtraTraitCapacity?: number
  /** 服务端暂存的装备分级强化履历记录（供本地持久化与回执清理） */
  stagedEnhancements?: StagedEnhancementRecord[]
  /** 秘境体力持久化锚点值 */
  tiliValue?: number
  /** 秘境体力锚点更新时间戳（Unix 秒） */
  tiliUpdatedAtUnixSeconds?: number
  /** 服务端按 LastSimulatedAt 推算的当前有效体力 */
  tiliCurrent?: number
  /** 秘境体力上限（1680） */
  tiliMax?: number
  /** 距下一点体力恢复剩余秒数 */
  tiliNextRecoverySeconds?: number
  /** 距回满体力剩余秒数 */
  tiliFullRecoverySeconds?: number
  /** 战斗经验池（progression.combatExperience 透传：按修为基础量同步积累，不受增幅影响） */
  combatExperience: number
  /** 累计采集灵草次数 */
  herbsCollected?: number
  /** 累计炼成丹药次数 */
  pillsCrafted?: number
  /** 累计完成修炼周天轮数 */
  cultivationCycles?: number
  /** 累计完成的行动轮次 */
  completedActions: number
  /** 累计受阻中断的行动次数 */
  blockedActions?: number
  /** 斗法胜场数 */
  combatWins?: number
  /** 战斗败北次数 */
  combatLosses?: number
  /** 累计造成伤害 */
  combatDamageDealt?: number
  /** 累计承受伤害 */
  combatDamageTaken?: number
  /** 累计击杀敌方单位（普通+精英+首领合计） */
  combatEnemiesDefeated?: number
  /** 斗法中击败的玩家人数 */
  combatPlayersDefeated?: number
  /** 生涯累计斗法胜场（服务端权威累加，不随归档战报截断） */
  duelWins?: number
  /** 生涯累计斗法负场（含弃战判负） */
  duelLosses?: number
  /** 普通怪击杀数 */
  normalKills?: number
  /** 精英怪击杀数 */
  eliteKills?: number
  /** 首领怪击杀数 */
  bossKills?: number
  /** 累计修炼秒数 */
  cultivationSeconds?: number
  /** 角色存活秒数（游戏内年龄） */
  ageSeconds?: number
  /** 寿元上限（年） */
  lifespanYears?: number
  /** 已击败妖兽 ID 集合（万象图鉴妖兽志解锁） */
  defeatedMonsterIds?: string[]
  /** 当前装配生效的特质 ID 列表（受境界容量上限约束） */
  traitIds?: string[]
  /** 已觉醒解锁的特质养成记录（含等级与经验） */
  unlockedTraits?: TraitProgress[]
}

/**
 * 特质养成进度
 */
export interface TraitProgress {
  /** 特质唯一 ID (trait.*) */
  id: string
  /** 特质当前等级 (≥1) */
  level: number
  /** 特质当前累积经验 */
  exp: number
}

/**
 * 觉醒石抽卡单次结果
 */
export interface AwakenedTraitResult {
  /** 特质 ID */
  traitId: string
  /** 觉醒/提升后等级 */
  level: number
  /** 当前经验 */
  exp: number
  /** 本次是否突破升级 */
  leveledUp: boolean
  /** 是否为首次觉醒解锁 */
  isNew: boolean
}

/**
 * 战斗技能槽位配置
 */
export interface CombatAbilitySlot {
  /** 装配的功法 ID（null 为空槽） */
  abilityId: string | null
  /** 功法演练等级 */
  level: number
  /**
   * 槽位触发条件：服务端按「槽位 triggers → triggerHpRatio 折叠 → 功法 defaultTriggers」解析后的最终条件。
   * 怪物技能槽由服务端一并下发——离线推演必须复用同一份条件，否则会退化为功法默认条件而永不施放。
   * 缺省（null/undefined）表示未下发，回退到功法 defaultTriggers。
   */
  triggers?: CombatTrigger[] | null
}

/**
 * 战斗自动触发条件规则配置
 */
export interface CombatTrigger {
  /** 判定目标（自身/目标敌/气血最低或最高的敌我单位） */
  dependency: CombatTriggerDependency
  /** 参与判定的量（当前/缺失气血、灵力及其百分比、Buff 层数、控制状态） */
  condition: CombatTriggerCondition
  /** 比较方式（数值比较或 is-active/is-inactive 状态存在性判定） */
  comparator: CombatTriggerComparator
  /** 判定阈值（百分比条件为点数，状态条件忽略） */
  value: number
  /** 关联 Buff ID（condition 为 buff-stacks 或状态判定时使用） */
  buffId?: string | null
  /** 读条条件观察的具体技能 ID。 */
  abilityId?: string | null
  /** 与前一条条件的逻辑连接符（缺省与首条为 'and'，'or' 表示开启新析取组；AND 优先级高于 OR）。 */
  logic?: CombatTriggerLogic
}

/**
 * 技能授予的战内 Buff 规格：修饰字段为点数口径，层数由施法者属性或目标状态派生，
 * 结算时统一按「每层基础量 × 层数」放大。
 */
export interface AbilityBuffSpec {
  /** Buff 唯一 ID（buffId），用于战内层数与快照回查 */
  buffId?: string
  name?: string
  durationSeconds?: number
  damageAbsorptionPoints?: number
  hpRegen?: number
  mpRegen?: number
  hpRegenPostRatio?: number
  mpRegenPostRatio?: number
  attackSpeedPoints?: number
  actionSpeedPoints?: number
  threatPoints?: number
  damageBonusPoints?: number
  basicAttackBonusPoints?: number
  skillBonusPoints?: number
  /** 每层术法攻击固定值（狱火每层 +1） */
  spellAttackPower?: number
  convertedAttackPower?: number
  spellAttackPostRatio?: number
  /** 业火每秒灼伤系数（每层每秒按受击者实时有效 (AD+AP+双抗)×值 结算火伤） */
  yehuoBurnPerSecond?: number
  /** 受治疗削减点数（NonLinear：100/(100+点数)） */
  healingReceivedReductionPoints?: number
  /** 受击易伤点数（Linear：1+点数/100） */
  damageTakenBonusPoints?: number
  /** 通用单位级时间冻结开关（非零冻结读条、冷却、回复与其余状态） */
  freezeUnitClock?: number
  /** 每秒纯天象气血流失比例（最大生命×值） */
  maxHpDecayPerSecondRatio?: number
  /** 每秒灵力流失比例（最大灵力×值） */
  maxMpDrainPerSecondRatio?: number
  /** 承受普攻易伤点数（Linear：1+点数/100） */
  basicAttackDamageTakenBonusPoints?: number
  threatPerSecondMaxHpPoints?: number
  /** 每层物理攻击力加成 */
  attackPower?: number
  /** 每层物理攻击后段乘区比率（剑意为 0.30，走 SoftRatio） */
  attackPowerPostRatio?: number
  /** 每层命中点数加成 */
  accuracy?: number
  /** 每层暴击点数加成 */
  critical?: number
  /** 每层暴击点数后段乘区比率（剑意为 0.30，走 SoftRatio） */
  criticalPostRatio?: number
  /** 双抗点数：负值即破防，Linear 曲线（-400 点 ≡ 双抗 ×0.2 即降低 80%） */
  resistancePoints?: number
  /** 每层每秒气血回复量（独立于面板 5 秒自动回复通道） */
  hpRegenPerSecond?: number
  /** 每损失 N 点气血获得 1 层（罡锋为 5） */
  missingHitpointsPerStack?: number
  /** 施法者每 N 点双抗折算 1 层（碎罡为 1） */
  resistancePerStack?: number
  /** 施法者双抗总和参与层数折算的比例（碎罡为 0.3） */
  resistanceStackRatio?: number
  /** 叠层策略：capped 封顶累加 / perCaster 按施法者隔离 / maxKeep 取最高层数 */
  stackPolicy?: 'capped' | 'perCaster' | 'maxKeep' | 'replace'
  /** 施法者术法攻击参与层数折算的百分比（甘露为 0.08 即 8%，随等级与技能增幅提升） */
  spellAttackStackPercent?: number
  /** 终乘闪避比率（+1.0 即面板闪避 ×2，实例覆盖不叠加） */
  evasionPostRatio?: number
  /** 化解后段乘区比率（-0.2 即最终化解 ×0.8，实例型不吃等级成长） */
  parryPostRatio?: number
  /** 每秒自动递减层数（如势不可挡每秒减 1 层，至 ≤0 时移除） */
  decayStacksPerSecond?: number
  /** 派生/初始基础层数（山鬼谣甘露为 5，势不可挡初始固定 5 层，缺省 1） */
  baseStacks?: number
  /** 换波/新波次时是否清零（移形/燃魂等战内瞬时状态为 true） */
  resetOnWave?: boolean
  /** 是否豁免技能等级与增幅成长放大 */
  noLevelGrowth?: boolean
  /** 起手已持有「移形」时跳过授予本自我增益 */
  skipIfHasYixing?: boolean
  /** 层数上限（缺省 1） */
  maxStacks?: number
}

/**
 * 功法技能配置定义
 */
export interface CombatAbilityDefinition {
  /** 功法唯一 ID */
  abilityId: string
  /** 功法显示名 */
  name: string
  /** 功法招式描述（悬浮详情自然语言开头，如「从掌心发出一道雷光」） */
  description?: string
  /** 功法门类：internal 内功心法（仅可装配 0 号内功位）/ spell 神通术法；缺省视为 spell */
  discipline?: 'internal' | 'spell'
  /** 武道流派 */
  style: CombatStyle
  /** 伤害大类 */
  category: DamageCategory
  /** 五行属性 */
  element: Element
  /** 冷却毫秒数（缺省按 0，即无冷却） */
  cooldownMilliseconds?: number
  /** 吟唱/引导毫秒数（缺省按 0） */
  castMilliseconds?: number
  /** 灵力消耗（缺省按 0） */
  manaCost?: number
  /** 气血消耗占自身最大生命值比例（迸裂为 0.05，需当前气血严格大于消耗） */
  hpCostMaxHpRatio?: number
  /** 伤害倍率（相对攻击属性的比例点数，缺省按 0） */
  damageRatio?: number
  /** 附加伤害占自身最大生命值比例（迸裂为 0.1） */
  maxHpDamageRatio?: number
  /** 附加伤害占消耗护盾值比例（迸裂为 1.0） */
  shieldDamageRatio?: number
  /** 施放时是否消耗自身全部当前护盾（迸裂为 true） */
  consumeAllShield?: boolean
  /** 固定附加伤害（缺省按 0） */
  flatDamage?: number
  /** 支援类：获得护盾占自身最大生命值比例（罡气护体为 0.2） */
  shieldMaxHpRatio?: number
  /** 效果大类（伤害/治疗），缺省视为伤害 */
  effectType?: CombatAbilityEffectType
  /** 治疗倍率 */
  healingRatio?: number
  /** 固定治疗量 */
  flatHealing?: number
  /** 出厂默认触发条件 */
  defaultTriggers?: CombatTrigger[] | null
  /** 施法目标范围，缺省为单体敌人 */
  targetType?: CombatAbilityTargetType
  /** 支援类：固定威胁值提升（嘲讽等） */
  threatGain?: number
  /** 支援类：威胁增幅点数（Linear，施放时并入施放方威胁增幅） */
  threatPoints?: number
  /** 等阶（配表声明，缺省视为 1） */
  tier?: number
  /** 根骨加成属性键（配表声明） */
  rootAttribute?: string
  /** 支援类：施放后施加的战内 Buff（破阵子等）；修饰字段为点数口径 */
  buff?: AbilityBuffSpec | null
  /** 支援类：一次施放授予的多个战内 Buff（碎罡同时授予碎罡与罡锋）；存在时优先于 buff */
  buffs?: AbilityBuffSpec[] | null
  /** 群体技能至多抽取的敌方目标数（如天雷破至多 2 名，缺省全员） */
  maxTargets?: number
  /** 先导移形击杀重置：起手已持有移形且本次进攻击杀至少一名目标时清零冷却 */
  resetCooldownOnYixingKill?: boolean
  /** 命中敌方时额外施加的战内减益 Buff（天雷破施加麻痹） */
  onHitBuff?: AbilityBuffSpec | null
  /** 命中敌方时额外施加的战内减益 Buff 列表 */
  onHitBuffs?: AbilityBuffSpec[] | null
  /** 进攻类技能结算后附加给施法者自身的战内增益（瞬闪/破军） */
  selfBuff?: AbilityBuffSpec | null
  /** 进攻类技能结算后附加给施法者自身的战内增益列表 */
  selfBuffs?: AbilityBuffSpec[] | null
  /** 吟唱引导期间每次被独立攻击行为选中时获得的战内 Buff（天罡断岳授予天罡） */
  channelingAttackedBuff?: AbilityBuffSpec | null
  /** 吟唱引导期间每次被独立攻击行为选中时获得的战内 Buff 列表 */
  channelingAttackedBuffs?: AbilityBuffSpec[] | null
  /** 引导技能规格：总跳数与承载剩余跳数的引导状态；castMilliseconds 为单跳间隔（雷劫 10 跳 × 0.5s） */
  channel?: { ticks: number; buffId: string; name?: string } | null
  /** 双极转换方向（主动自身支援）。 */
  attackConversion?: 'yin' | 'yang' | null
  /** 全场随机技能落在友方（含自身）时的终伤倍率（雷劫为 0.5） */
  friendlyDamageRatio?: number
  /** 吞噬状态技能：引导完成时清除全场该状态并按比例折算为自身 Buff 层数（狱火之王吞噬 buff.ranhun） */
  devourBuffId?: string | null
  /** 吞噬折算比例（随技能等级成长与技能增幅放大，向下取整） */
  devourStackRatio?: number
  /** 施放结算完成后消耗的目标 Buff ID（天罡断岳消耗 buff.tiangang） */
  consumeBuffId?: string | null
  /** 消耗目标 Buff 每层提供的独立终伤加成比例（天罡断岳为 0.2） */
  consumeBuffExtraDamagePerStack?: number
  /** 击杀连锁次数：单体技能击杀目标后对另一存活敌方追加一次完整结算（贯星等），缺省 0 */
  chainOnKillCount?: number
  /** 多段打击次数：对同一目标逐段独立结算完整技能伤害（连环等），缺省 1 */
  hitCount?: number
  /** 拥有「移形」时的变招显示名（如斩玉切换为踏云） */
  yixingMorphName?: string
  /** 拥有「移形」时的变招目标范围（如 allEnemies） */
  yixingMorphTargetType?: CombatAbilityTargetType
  /** 技能命中时附加燃魂的基础层数（火焰风暴为 5） */
  ranhunBaseStacks?: number
  /** 技能命中时附加燃魂的术法攻击折算比例（火焰风暴为 0.20） */
  ranhunSpellAttackRatio?: number
  /** 六维经验分配乘率（仅内功心法有效） */
  rootExpMultipliers?: Partial<Record<string, number>>
  /** 参悟等级每级提升六维经验总效率（缺省 0.02） */
  rootExpEfficiencyPerLevel?: number
  /** 修为类收益增减点数（百分比点数，如 +20 或 -10） */
  cultivationExpBonusPoints?: number
  /** 常驻被动面板效果（复用装备 flatStats 同族点数字段） */
  passive?: Record<string, number>
  /** 参悟等级每级提升常驻被动面板效率（缺省 0.05） */
  passiveEfficiencyPerLevel?: number
}

/**
 * 怪物掉落条目定义
 * 结算语义为「先判定后数量」：先按 dropChance 判定是否掉落，
 * 命中后再在 [minQuantity, maxQuantity] 整数区间内均匀抽取掉落数量。
 */
export interface MonsterDropDefinition {
  /** 掉落物品 ID */
  itemId: string
  /** 掉落概率（0~1 小数比率，先判定是否掉落） */
  dropChance: number
  /** 数量区间下限（含） */
  minQuantity: number
  /** 数量区间上限（含） */
  maxQuantity: number
}

/**
 * 参战单位/敌人基础定义
 */
export interface CombatantDefinition {
  /** 怪物/单位配置 ID */
  enemyId: string
  /** 显示名 */
  name: string
  /** 立绘渲染配置 */
  visual: CharacterVisual
  style: CombatStyle
  category: DamageCategory
  element: Element
  rank?: UnitRank
  /** 完整战斗属性（与玩家 combat.attributes 同一形状同一语义） */
  attributes: CombatAttributes
  /** 击杀入账经验：同额喂修为（经瓶颈/底蕴结算）、六维均分与战斗经验 */
  experience: number
  /** 境界等级（怪物同构建模的等级锚点） */
  level?: number
  /** 等阶（由等级映射的 T 级） */
  tier?: number
  /** 占用刷怪强度预算的点数 */
  budgetCost?: number
  /** 掉落条目列表（先按 dropChance 判定，再在数量区间均匀抽取） */
  drops?: MonsterDropDefinition[]
  /** 该单位可使用的功法槽位（abilityId + 配表施放等级；怪物无装备概念，详情「装配」Tab 只展示功法） */
  skills: CombatAbilitySlot[]
}

/**
 * 遭遇战随机刷怪权重定义
 */
export interface CombatSpawnDefinition {
  /** 候选怪物定义 */
  enemy: CombatantDefinition
  /** 抽取权重 */
  weight: number
  /** 占用刷怪强度预算的点数 */
  strength: number
}

/**
 * 遭遇战副本配置定义
 */
export interface CombatEncounterDefinition {
  /** 遭遇战唯一 ID */
  encounterId: string
  /** 遭遇战显示名 */
  name: string
  /** 主敌（保底出场的核心敌人） */
  enemy: CombatantDefinition
  /** 随机刷怪候选池 */
  randomSpawns: CombatSpawnDefinition[]
  /** 单场最大刷怪数量 */
  maxSpawnCount: number
  /** 单场刷怪强度预算上限 */
  maxTotalStrength: number
  /** 精英波次敌人列表 */
  eliteEnemies?: CombatantDefinition[]
  /** 每多少波普通战斗后进入一次精英波 */
  battlesPerElite?: number
  /** Boss 波次敌人列表 */
  bossEnemies: CombatantDefinition[]
  /** 每多少波普通战斗后进入一次 Boss 波 */
  battlesPerBoss: number
  /** 搜寻下一波敌人的耗时毫秒数 */
  searchMilliseconds: number
  /** 敌人重生耗时毫秒数 */
  respawnMilliseconds: number
  /** 玩家败北后复活耗时毫秒数 */
  playerRespawnMilliseconds: number
}

/**
 * 装备属性增益汇总
 */
/**
 * 装备配置定义（协议只透传配表原始数值块，结算由服务端属性解析器完成；
 * 前端不得再消费派生 stats 幻影块或本地重建战斗终值）
 */
export interface CombatEquipmentDefinition {
  /** 装备唯一 ID */
  equipmentId: string
  /** 装备显示名 */
  name: string
  /** 装备描述文案 */
  description?: string
  /** 穿戴槽位 */
  slot: EquipmentSlot
  /** 等阶 */
  tier: number
  /** 装备品质档（1=凡品 ~ 8=帝品；缺省与 tier 同值） */
  quality?: number
  /** 需求境界等级（穿戴门槛） */
  level?: number
  /** 白板商店回收售价（灵石，V0） */
  sellPrice?: number
  /** 每级强化附加的属性增益（配表原始字典） */
  enhancementBonus?: Record<string, number>
  /** 配表原始比例段（服务端透传，供详情面板展示） */
  baseStatRatios?: Record<string, number>
  /** 从第一顺位起的固定值（按属性权重换算）与百分比，炼化为护甲或生命时两列翻倍。 */
  rankedFlatStats?: number[]
  rankedBaseStatRatios?: number[]
  /** 本件没有任何专属值的每个顺位均获得此固定点数和小数比例。 */
  universalFlatStat?: number
  universalBaseStatRatio?: number
  /** 配表原始固定值段（*Points 键为百分比点数，与固定值同受强化缩放） */
  flatStats?: Record<string, number>
  /** 强化保护材料白名单：配置后可用列表内任一材料代护；缺省时以同装备无强化基础件代护 */
  enhanceProtectionItems?: string[]
  /**
   * 技艺工具加成块（仅 tool-* 槽位工具携带；普通装备为 null/缺省）：
   * technique 命中行动所属技艺时，speedRatio 与技艺等级加成并入同一除数
   * （duration /= 1 + 0.05×技艺等级 + Σ工具speedRatio）。
   */
  techniqueBonus?: { technique: string; speedRatio: number; enhancementSuccessBonus?: number } | null
}

/**
 * 已装备的物品实例（含强化等级）
 */
export interface EquippedItem {
  /** 装备配置 ID */
  itemId: string
  /** 强化等级 */
  enhancementLevel: number
}

/**
 * 战斗消耗品槽位配置（服务端 AutoUseSlotState 投影；消耗品与功法共用
 * 「对象-类型-比对」触发条件词表，触发判定在领域层统一求值）
 */
export interface ConsumableSlot {
  /** 绑定的物品 ID（null 为空槽） */
  itemId: string | null
  /** 单次使用数量 */
  quantity: number
  /** 是否启用自动使用 */
  enabled: boolean
}

/**
 * 玩家战斗装配方案
 */
export interface LoadoutPresetEquipment extends EquippedItem {
  slot: string
}

export interface LoadoutPresetAutoUse {
  actionType: AutoUseBarType
  slotIndex: number
  group: 'general' | 'potion'
  itemId: string
  quantity: number
  enabled: boolean
}

export interface LoadoutPresetConfig extends FabaoConfig {
  equipment: LoadoutPresetEquipment[]
  abilitySlots: (string | null)[]
  traitIds: string[]
  autoUseSlots: LoadoutPresetAutoUse[]
  abilityTriggers?: Record<string, CombatTrigger[]>
  consumableTriggers?: Record<string, CombatTrigger[]>
  /** 可选金丹道途覆盖（null/undefined 表示跟随当前激活不变；非空字符串表示切至指定已证道途） */
  jindanPathId?: string | null
  /** 可选炼化顺位覆盖；null 或缺省表示跟随当前。 */
  equipmentStatOrder?: string[] | null
}

export interface LoadoutPreset {
  id: string
  name: string
  config: LoadoutPresetConfig
}

export interface CombatLoadout {
  /** 六维根基等级：体魄 */
  staminaLevel: number
  /** 六维根基等级：经脉 */
  meridiansLevel: number
  /** 六维根基等级：力道 */
  attackLevel: number
  /** 六维根基等级：根骨 */
  boneLevel: number
  /** 六维根基等级：身法 */
  agilityLevel: number
  /** 六维根基等级：神识 */
  consciousnessLevel: number
  /** 六维累计经验（等级由服务端派生，缺省视为 0） */
  staminaExp?: number
  meridiansExp?: number
  attackExp?: number
  boneExp?: number
  agilityExp?: number
  consciousnessExp?: number
  /** 功法技能槽位（第 0 槽为内功位，其余为术法位） */
  abilitySlots: CombatAbilitySlot[]
  /** 已穿戴装备列表 */
  equipment?: EquippedItem[]
  /** 已学会的功法 ID 列表 */
  learnedAbilityIds?: string[]
  /** 功法经验表：abilityId -> 累计经验 */
  abilityExperiences?: Record<string, number>
  /** 技艺经验表：TechniqueId -> 累计经验（等级按修为曲线前 30 级线性削减后的技艺曲线导出，默认 0 级） */
  techniqueExperiences?: Record<string, number>
  /** 功法自动释放触发条件：abilityId -> 条件列表（跟随功法而非槽位，卸下再装不丢） */
  abilityTriggers?: Record<string, CombatTrigger[]>
  /** 消耗品自动使用触发条件：itemId -> 条件列表（键存在即覆盖配表默认；空数组 = 无条件恒可用） */
  consumableTriggers?: Record<string, CombatTrigger[]>
  /** 角色本人保存的命名装配，不属于当前穿戴。 */
  presets?: LoadoutPreset[]
}

/**
 * 地图节点附近 NPC 或建筑物实体
 */
export interface NearbyEntity {
  /** 实体唯一 ID */
  entityId: string
  /** 显示名 */
  name: string
  /** 实体类别 */
  kind: NearbyEntityKind
  /** 描述文案 */
  description: string
  /** 效果说明文案（如修炼加成、交易功能） */
  effect: string
}

/**
 * 地点栖息的怪物实体定义
 */
export interface NearbyMonsterDefinition {
  /** 怪物配置 ID */
  monsterId: string
  /** 显示名 */
  name: string
  /** 等级 */
  level: number
  /** 等阶 */
  tier: number
  /** 生命层次（normal/elite/boss 等） */
  rank: string
  /** 占用刷怪预算的点数 */
  budgetCost: number
  /** 气血上限 */
  maxHitpoints: number
  /** 物理攻击力 */
  physicalAttack: number
  /** 护甲 */
  armor: number
  /** 掉落条目列表（先按 dropChance 判定，再在数量区间均匀抽取） */
  drops: MonsterDropDefinition[]
  /** 立绘资源地址 */
  visualSource?: string | null
  /** 立绘渲染器形态 */
  visualRenderer?: string | null
}

/**
 * 建筑每级基准效果（产出/收益为比率，回血为每 5 秒固定值）
 */
export interface BuildingModifiers {
  /** 历练采集行动加速比率 */
  explorationSpeedRatio?: number
  /** 历练采集行动收益比率 */
  explorationOutputRatio?: number
  /** 炼丹行动加速比率 */
  alchemySpeedRatio?: number
  /** 炼丹行动收益比率 */
  alchemyOutputRatio?: number
  /** 吐纳修炼收益比率 */
  cultivationOutputRatio?: number
  /** 战斗气血自然回复（每 5 秒固定值） */
  combatHitpointRegen?: number
  /** 战斗灵力自然回复（每 5 秒固定值） */
  combatManapointRegen?: number
  /** 战斗额外减伤比率 */
  combatDamageReductionRatio?: number
  /** 怪物削弱比率：双曲阻尼折减此地怪物气血上限与双攻双防（折减系数 = 1 / (1 + ratio)，无上限） */
  monsterWeakenRatio?: number
  /** 采集采伐行动加速比率 */
  gatheringSpeedRatio?: number
  /** 采矿挖掘行动加速比率 */
  miningSpeedRatio?: number
  /** 炼器精炼行动加速比率 */
  forgingSpeedRatio?: number
  /** 符箓绘制行动加速比率 */
  talismanSpeedRatio?: number
  /** 阵盘研制行动加速比率 */
  formationSpeedRatio?: number
  /** 装备强化行动加速比率 */
  enhancementSpeedRatio?: number
}

/**
 * 建筑一级基础材料需求项（第 N 级需求 = 基础 × 1.1^(N-1)）
 */
export interface BuildingMaterial {
  /** 材料物品 ID */
  itemId: string
  /** 一级基础数量 */
  quantity: number
}

/**
 * 玩家可建造建筑的静态配表定义（/api/v1/catalog/buildings 下发）
 */
export interface BuildingDefinition {
  /** 建筑配置 ID */
  buildingId: string
  /** 建筑显示名 */
  name: string
  /** 建筑描述文案 */
  description: string
  /** 效果说明文案 */
  effect: string
  /** 建造解锁所需境界等级 */
  requiredRealmLevel: number
  /** 限定可建造节点 ID 列表（缺省/为空表示任意节点可建） */
  availableNodeIds?: string[] | null
  /** 建筑分组（production/combat/other） */
  group: string
  /** 1 级初始基准效果 */
  baseModifiers?: BuildingModifiers
  /** 每升 1 级的线性增幅效果 */
  growthModifiers?: BuildingModifiers
  /** 基准效果（兼容旧字段） */
  modifiers?: BuildingModifiers
  /** 一级基础材料清单 */
  materials?: BuildingMaterial[]
  /** 材料需求按 1.1 倍递增的起始目标等级（缺省为 1，宗门大殿为 2） */
  materialGrowthStartLevel?: number
}

/**
 * 节点公共建筑材料明细（本级需求与已交数量）
 */
export interface NodeBuildingMaterial {
  /** 材料物品 ID */
  itemId: string
  /** 本级需求数量 */
  required: number
  /** 已提交数量 */
  contributed: number
}

/**
 * 节点公共建筑实例（快照 world.nodeBuildings 下发；系统建筑为配表实体，玩家建筑为公共工程）
 */
export interface NodeBuilding {
  /** 建筑配置 ID */
  entityId: string
  /** 建筑显示名 */
  name: string
  /** 实体类型（building） */
  kind?: string
  /** 建筑描述文案 */
  description: string
  /** 效果说明文案 */
  effect: string
  /** 建筑分组 */
  group: string
  /** 已建成有效等级（0 = 尚未建成） */
  level: number
  /** 进行中工程目标等级（0 = 空闲） */
  targetLevel: number
  /** 建造总进度 = min(材料进度, 时间进度) */
  buildProgress: number
  /** 材料填充进度 (0~1) */
  materialProgress: number
  /** 时间推进进度 (0~1) */
  timeProgress: number
  /** 本级工程所需总秒数 */
  requiredSeconds: number
  /** 本级工程已耗时秒数 */
  elapsedSeconds: number
  /** 本级材料需求与已交明细 */
  materials: NodeBuildingMaterial[]
  /** 正在使用人数（服务行动类别下 Running 行动的玩家数） */
  activeUsers: number
  /** 当前等级拥挤承载上限 */
  capacity: number
  /** 拥挤衰减后效率系数（1 = 满效，超载时 < 1，下限 0.5） */
  efficiency: number
}

/**
 * 全图节点公共建筑索引条目（`GET /api/v1/world/node-buildings` 下发的摘要形态；
 * 名称/描述/效果文案不在载荷内，由建筑目录 `state.buildings` 按 buildingId 解析）
 */
export interface MapNodeBuilding {
  /** 建筑配置 ID */
  buildingId: string
  /** 已建成有效等级（0 = 尚未建成） */
  level: number
  /** 进行中工程目标等级（0 = 空闲） */
  targetLevel: number
}

/**
 * 大地图节点定义
 */
export interface WorldNodeDefinition {
  /** 节点唯一 ID */
  nodeId: string
  /** 地点显示名 */
  name: string
  /** 地点描述 */
  description: string
  /** 地图画布 X 坐标 */
  x: number
  /** 地图画布 Y 坐标 */
  y: number
  /** 该节点的修炼收益倍率（灵脉加成） */
  cultivationMultiplier: number
  /** 是否为隐藏节点（未达到检定条件时不显示） */
  hidden?: boolean
  /** 检定条件（如神识点数等） */
  requirements?: {
    consciousness?: number
    [key: string]: unknown
  } | null
  availableActionIds: string[]
  /** 该节点可进入的遭遇战 ID 列表 */
  encounterIds: string[]
  /** 该节点关联的秘境副本 ID 列表 */
  dungeonIds?: string[]
  /** 驻留 NPC 列表 */
  npcs: NearbyEntity[]
  /** 建筑/功能实体列表 */
  buildings: NearbyEntity[]
  /** 刷怪预算下限 */
  minBudget?: number
  /** 刷怪预算上限 */
  maxBudget?: number
  /** 精英怪刷新间隔（秒） */
  eliteInterval?: number
  /** 首领怪刷新间隔（秒） */
  bossInterval?: number
  /** 常驻普通怪列表（静态目录投影，CombatantDefinition 形态） */
  monsters?: CombatantDefinition[]
  /** 精英怪列表 */
  eliteEnemies?: CombatantDefinition[]
  /** 首领怪列表 */
  bossEnemies?: CombatantDefinition[]
}

/**
 * 大地图连接边（道路）定义
 */
export interface WorldEdgeDefinition {
  /** 边唯一 ID */
  edgeId: string
  /** 起点节点 ID */
  fromNodeId: string
  /** 终点节点 ID */
  toNodeId: string
  /** 通过该边的行进耗时（秒） */
  durationSeconds: number
}

/**
 * 大地图世界区域定义
 */
/** 追忆副本波次类别 */
export type DungeonWaveKind = 'normal' | 'elite' | 'boss'

/** 追忆副本现世动态等级计算用的逐级期望锚点（由 /api/v1/catalog/dungeons 首项附带下发） */
export interface DungeonLevelAnchor {
  level: number
  tier: number
  hp: number
  mp: number
  ad: number
  ap: number
  armor: number
  mr: number
  acc: number
  eva: number
  crit: number
  cavoid: number
  breakPt: number
  parry: number
  killExpNormal: number
  killExpElite: number
  killExpBoss: number
}

/** 追忆副本波次内怪物扩展定义（附带同构权重与修饰项以支持前端现世动态等级重算） */
export interface DungeonMonsterDefinition extends CombatantDefinition {
  explicitExperience?: boolean
  weights?: Record<string, number> | null
  modifiers?: Record<string, number> | null
}

/** 追忆副本单波次固定敌阵静态定义 */
export interface DungeonWaveDefinition {
  waveNumber: number
  kind: DungeonWaveKind
  enemyIds: string[]
  enemies: DungeonMonsterDefinition[]
}

/** 追忆副本第 10 波通关独占战利品条目 */
export interface DungeonLootEntry {
  itemId: string
  kind: 'guaranteed' | 'rare'
  minQuantity: number
  maxQuantity: number
  dropChance: number
  minDifficulty: number
}

/** 追忆副本静态目录定义（/api/v1/catalog/dungeons） */
export interface DungeonDefinition {
  dungeonId: string
  name: string
  description: string
  nodeId: string
  tier: number
  baseLevel: number
  minMonsterLevel?: number
  recommendedValuation: number[]
  waveRestSeconds: number
  totalWaves: number
  waves: DungeonWaveDefinition[]
  baseRewards: {
    experience: number
    spiritStones: number
  }
  clearLootTable: DungeonLootEntry[]
  affixes?: string[]
  levelAnchors?: DungeonLevelAnchor[] | null
}

export interface WorldMapDefinition {
  /** 地图唯一 ID */
  mapId: string
  /** 地图显示名 */
  name: string
  /** 地图描述 */
  description: string
  /** 程序化背景生成随机种子 */
  backgroundSeed: number
  /** 节点列表 */
  nodes: WorldNodeDefinition[]
  /** 连接边列表 */
  edges: WorldEdgeDefinition[]
}

/**
 * 当前节点公共建筑生效效果汇总（服务端 EffectiveNodeBuildingEffects 权威投影）：
 * 产出类为收益增幅比率，速度类为耗时加速比率（实际耗时 = 基准 / (1 + ratio)）。
 */
export interface NodeBuildingEffectSet {
  /** 历练采集耗时加速比率 */
  explorationSpeedRatio: number
  /** 历练采集产出增幅比率 */
  explorationOutputRatio: number
  /** 炼丹/炼器耗时加速比率 */
  alchemySpeedRatio: number
  /** 炼丹/炼器产出增幅比率 */
  alchemyOutputRatio: number
  /** 吐纳修炼产出增幅比率 */
  cultivationOutputRatio: number
  /** 采集采伐耗时加速比率 */
  gatheringSpeedRatio?: number
  /** 采矿挖掘耗时加速比率 */
  miningSpeedRatio?: number
  /** 炼器精炼耗时加速比率 */
  forgingSpeedRatio?: number
  /** 符箓绘制耗时加速比率 */
  talismanSpeedRatio?: number
  /** 阵盘研制耗时加速比率 */
  formationSpeedRatio?: number
  /** 装备强化耗时加速比率 */
  enhancementSpeedRatio?: number
  /** 战斗气血回复 */
  combatHitpointRegen?: number
  /** 战斗灵力回复 */
  combatManapointRegen?: number
  /** 战斗伤害减免 */
  combatDamageReductionRatio?: number
  /** 怪物削弱比率 */
  monsterWeakenRatio?: number
}

/**
 * 命石刻印的单个传送点槽位（面向多槽位扩展：按 slotIndex 定位，兼容未来自定义备注名）
 */
export interface TeleportAnchor {
  /** 传送点槽位索引（0 起） */
  slotIndex: number
  /** 刻印的大地图静态节点 ID */
  nodeId: string
  /** 节点展示名（已按当前语言本地化） */
  nodeName: string
  /** 刻印时刻（Unix 秒） */
  inscribedAtUnixSeconds: number
  /** 可选自定义槽位备注名（预留） */
  label?: string | null
}

/** 当前所在私有驻地类别（大地图公共节点或赶路中为 null）。 */
export type ResidenceKind = 'zongmen' | 'dongfu'

/** 同锚点有效灵田合并采集池（优先消耗洞府，再消耗宗门；由 world.lingtianPools 权威投影）。 */
export interface LingtianPoolView {
  actionId: string
  itemId: string
  dongfuStock: number
  dongfuCapacity: number
  dongfuHourlyRecovery: number
  zongmenStock: number
  zongmenCapacity: number
  zongmenHourlyRecovery: number
  totalStock: number
  totalCapacity: number
  totalHourlyRecovery: number
}

/**
 * 玩家当前所在的世界位置与周边环境状态
 */
export interface WorldState {
  yuanshen?: {
    world: WorldState
    combatResources: CombatResourceState
    combatAttributes: CombatAttributes
    combat: CombatLoadout
    queue: QueueState
    buffs: Buff[]
  }
  /** 当前所在地图 ID */
  mapId: string
  /** 当前所在节点 ID（行进在边上时为 null，与 edgeId 互斥） */
  nodeId: string | null
  /** 私有驻地当前挂靠的大地图公共节点 ID（位于公共节点或赶路中为 null） */
  anchorNodeId?: string | null
  /** 当前所处私有驻地类别（zongmen / dongfu；公共节点或赶路中为 null） */
  residenceKind?: ResidenceKind | null
  /** 当前行进中的边 ID（驻留节点时为 null） */
  edgeId: string | null
  /** 当前边上的归一化行进进度 (0~1) */
  edgeProgress: number
  /** 当前地图 X 坐标 */
  x: number
  /** 当前地图 Y 坐标 */
  y: number
  /** 当前地点显示名（旅途中为兜底文案） */
  locationName: string
  /** 当前地点修炼收益倍率 */
  cultivationMultiplier: number
  /** 当前节点公共建筑生效效果汇总（缺失/他节点投影视为全零） */
  buildingEffects?: NodeBuildingEffectSet
  /** 当前地点可执行的行动 ID 列表 */
  availableActionIds: string[]
  /** 当前地点可进入的遭遇战 ID 列表 */
  encounterIds: string[]
  /** 当前地点关联的秘境副本 ID 列表 */
  dungeonIds?: string[]
  /** 周边 NPC 列表 */
  npcs: NearbyEntity[]
  /** 周边建筑/功能实体列表（系统建筑） */
  buildings: NearbyEntity[]
  /** 当前节点公共建筑列表（玩家建筑为共享工程，含等级与双进度） */
  nodeBuildings?: NodeBuilding[]
  /** 当前节点可建造建筑 ID 列表（null = 该节点不可建造，隐藏加号卡） */
  buildableBuildingIds?: string[] | null
  /** 当前锚点生效的洞府+宗门合并灵田采集池列表 */
  lingtianPools?: LingtianPoolView[]
  /** 刷怪预算下限 */
  minBudget?: number
  /** 刷怪预算上限 */
  maxBudget?: number
  /** 精英怪刷新间隔（秒） */
  eliteInterval?: number
  /** 首领怪刷新间隔（秒） */
  bossInterval?: number
  /** 周边普通怪列表 */
  monsters?: NearbyMonsterDefinition[]
  /** 周边精英怪列表 */
  eliteEnemies?: NearbyMonsterDefinition[]
  /** 周边首领怪列表 */
  bossEnemies?: NearbyMonsterDefinition[]
  /** 命石当前已开放的传送点槽位数量（默认 1，兼容多槽位扩展） */
  teleportAnchorSlots?: number
  /** 命石已刻印的传送点列表（按 slotIndex 升序） */
  teleportAnchors?: TeleportAnchor[]
  /** 命石瞬息传送独立冷却截止时刻（Unix 秒，0 表示未冷却） */
  mingshiCooldownUntilUnixSeconds?: number
}

/**
 * 玩家 UI 投影（由 wire.v1 PlayerSnapshotDto 的 section 载荷解码得到）。
 * 该类型只服务于 React 渲染，不作为网络或持久化契约。
 */
export interface PlayerSnapshot {
  /** 全身共用的属性顺位，独立于配装预设。 */
  equipmentStatOrder: string[]
  fabao?: FabaoState
  /** 玩家唯一 ID */
  playerId: string
  /** 角色名称 */
  name: string
  /** 快照版本号（单调递增） */
  version: number
  /** 服务端权威时间（Unix 秒） */
  serverTimeUnixSeconds: number
  /** 服务端权威时间（Unix 毫秒） */
  serverTimeUnixMilliseconds?: number | null
  /** 行动队列/战斗时钟采样对应的服务端模拟时刻（Unix 毫秒）；未提供时回退 serverTimeUnixMilliseconds */
  queueServerTimeUnixMilliseconds?: number | null
  /** 在线/离线挂机模式 */
  presenceMode: PresenceMode
  /** 行动队列状态 */
  queue: QueueState
  /** 背包物品列表 */
  inventory: InventoryItem[]
  /** 生效 Buff 列表 */
  buffs: Buff[]
  /** 历史统计数据 */
  stats: Stats
  /** 战斗装配数据 */
  combat?: CombatLoadout
  /** 实时战斗资源 */
  combatResources?: CombatResourceState
  /** 战斗属性面板 */
  combatAttributes?: CombatAttributes
  /** 角色视觉外观 */
  visual?: CharacterVisual
  /** 当前所在大地图世界状态 */
  world?: WorldState
  /** 斗法（PVP）与战斗收益战报状态 */
  duel: DuelState
  /** 是否处于突破待决状态 */
  isPendingBreakthrough?: boolean
  /** 绑定的登录账号 */
  account?: string | null
  /** 账号下角色序号 */
  sequenceId?: number
  /** 角色创建时间（Unix 秒） */
  createdAtUnixSeconds?: number
  /** 改名冷却倒计时（秒） */
  renameCooldownSeconds?: number
  /** 新手引导里程碑下标（settings 分段权威；0~6 进行中，7 完成/跳过终态） */
  tutorialStep: number
  /** 本人组队讨伐复活时机策略（settings 分段权威；单人战斗恒按直接复活处理） */
  respawnPolicy: RespawnPolicy
  /** 「指定队友存活」策略的观察对象玩家 ID；未指定为 null（该策略退化为直接复活） */
  respawnTargetPlayerId: string | null
  /** 是否对非队友公开角色配装明细（settings 分段权威，默认 true；对队友恒开放） */
  publicLoadoutVisible: boolean
  /** 非公开配装时的付费查阅价格（0 表示完全隐藏，正整数表示支付灵石查阅至当日零点） */
  loadoutInspectPrice: number
}

/**
 * 玩家 UI 增量投影（由 wire.v1 PlayerSnapshotDeltaDto 解码得到）。
 * 仅携带本次发生变更的分段；action_queue 分段为唯一行动队列通道（全量分段替换）。
 */
export interface PlayerPatch {
  equipmentStatOrder?: string[]
  fabao?: FabaoState
  playerId: string
  version: number
  serverTimeUnixSeconds: number
  serverTimeUnixMilliseconds?: number | null
  queueServerTimeUnixMilliseconds?: number | null
  presenceMode?: PresenceMode
  queue?: QueueState
  queueEntriesUpdated?: boolean
  inventory?: InventoryItem[]
  buffs?: Buff[]
  stats?: Stats
  combat?: CombatLoadout
  combatResources?: CombatResourceState
  combatAttributes?: CombatAttributes
  visual?: CharacterVisual
  world?: WorldState
  duel?: DuelState
  isPendingBreakthrough?: boolean
  name?: string
  account?: string | null
  sequenceId?: number
  createdAtUnixSeconds?: number
  renameCooldownSeconds?: number
  tutorialStep?: number
  /** 本人复活时机策略（settings 分段变更时下发） */
  respawnPolicy?: RespawnPolicy
  /** 「指定队友存活」的观察对象玩家 ID；未指定为 null */
  respawnTargetPlayerId?: string | null
  /** 是否对非队友公开角色配装明细（settings 分段变更时下发） */
  publicLoadoutVisible?: boolean
  /** 非公开配装时的付费查阅价格（settings 分段变更时下发） */
  loadoutInspectPrice?: number
}

/**
 * 市场挂单深度档位
 */
export interface MarketLevel {
  /** 挂单单价 */
  price: number
  /** 该价格下的总数量 */
  quantity: number
  /** 该价格下的订单数 */
  orderCount: number
}

/**
 * 物品市场买卖盘订单薄 (OrderBook)
 */
export interface MarketBook {
  /** 物品配置 ID */
  itemId: string
  /** 强化等级 */
  enhancementLevel: number
  /** 卖盘深度档位列表（按价格升序） */
  asks: MarketLevel[]
  /** 买盘深度档位列表（按价格降序） */
  bids: MarketLevel[]
  /** 当前活跃挂单总量 */
  activeOrderCount: number
  /** 账本版本序列号 */
  sequence: number
}

/**
 * 市场资产变体行情摘要（强化等级盘口一览）
 *
 * 对应 GET /api/v1/market/variants 单条记录：服务端只下发存在活动挂单
 * （买或卖任一侧）的变体簿；variant="+N"/null 已归一为强化等级数字。
 */
export interface MarketVariantSummary {
  /** 强化等级（0 = 基础无强化变体簿） */
  enhancementLevel: number
  /** 当前最低卖价（卖一）；该侧无挂单时为 null */
  bestAsk: number | null
  /** 当前最高买价（买一）；该侧无挂单时为 null */
  bestBid: number | null
}

/**
 * 玩家个人市场挂单信息
 */
/** 云游散修传音议价状态：待玩家回应 (pending) | 5 秒交割倒计时中 (accepting) */
export type MarketNpcOfferStatus = 'pending' | 'accepting'

/** 云游散修附着于新手挂单的传音议价载荷 */
export interface MarketNpcOffer {
  /** 关联挂单 ID */
  orderId: string
  /** 议价状态 */
  status: MarketNpcOfferStatus
  /** 统一署名（云游散修） */
  npcName: string
  /** 原订单方向 */
  side: MarketSide
  /** 云游散修给出的真实成交单价（灵石） */
  quotedPrice: number
  /** 云游散修本次最多可交易数量 */
  maxQuantity: number
  /** 修仙传音议价文案 */
  message: string
  /** 议价创建时间 ISO */
  createdAt: string
  /** 议价过期时间 ISO */
  expiresAt: string
  /** 玩家同意议价并进入 5 秒交割的时刻 ISO；pending 时为 null */
  acceptedAt: string | null
  /** 预计完成交割的时刻 ISO；pending 时为 null */
  settleAt: string | null
  /** 服务端权威时间 ISO（与本地接收时间戳配对消除时钟偏差） */
  serverNow: string
  /** 本地收到该 DTO 时的 Date.now() 毫秒时间戳，用于精确驱动 5 秒平滑进度条 */
  receivedAtMs: number
}

/** 玩家待处理云游散修议价红点摘要 */
export interface MarketNpcOfferSummary {
  /** 待玩家回应的议价数 */
  pendingCount: number
  /** 正在 5 秒交割中的议价数 */
  acceptingCount: number
}

/** 接受云游散修议价到点交割返回结果 */
export interface MarketNpcOfferSettleResult {
  /** 是否已完成交割 */
  settled: boolean
  /** 实际成交数量 */
  filledQuantity: number
  /** 实际成交单价 */
  executionPrice: number
  /** 结算反馈文案 */
  message: string
  /** 若尚未到点则返回当前交割进度快照 */
  offer: MarketNpcOffer | null
}

/** 玩家在坊市的一笔活跃挂单 */
export interface MarketOrder {
  /** 订单唯一 ID */
  orderId: string
  /** 物品配置 ID */
  itemId: string
  /** 强化等级 */
  enhancementLevel: number
  /** 交易方向：买入 (buy) 或 卖出 (sell) */
  side: MarketSide
  /** 挂单单价 */
  price: number
  /** 原始挂单总数量 */
  originalQuantity: number
  /** 剩余未成交数量 */
  remainingQuantity: number
  /** 已成交数量 */
  filledQuantity: number
  /** 订单状态：活跃中、部分成交、全部成交、已取消、已过期 */
  status: MarketOrderStatus
  /** 订单序列号 */
  sequence: number
  /** 创建时间 ISO 字符串 */
  createdAt: string
  /** 过期时间 ISO 字符串；无期限订单为 null */
  expiresAt: string | null
  /** 附着在该挂单上的云游散修传音议价；无议价时为 null */
  npcOffer?: MarketNpcOffer | null
}

/** 整包拍品，买卖关系仅相对于当前登录角色。 */
export interface AuctionLot {
  lotId: string
  assetId: string
  variant: string
  quantity: number
  startingPrice: number
  /** 尚无出价时不传，首口可以按非整档起拍价竞拍。 */
  currentPrice?: number
  isSeller?: boolean
  isLeading?: boolean
  status: 'active' | 'sold' | 'failed' | 'cancelled' | string
  endsAt: string
}

/**
 * 坊市单品种行情统计（物品悬浮「市场价格」副卡数据源）
 *
 * 对应 GET /api/v1/market/stats 单条记录：服务端 `market.item_stats` 表
 * 随挂单/撤单/到期/成交事务同事务维护；wire variant="+N"/null 已归一为强化等级数字。
 */
export interface MarketItemStats {
  /** 物品配置 ID */
  itemId: string
  /** 强化等级（0 = 基础无强化变体簿） */
  enhancementLevel: number
  /** 市场参考价格（最近 10 次成交单价滑动平均；无成交记录为 null） */
  referencePrice?: number | null
  /** 当前最低挂售价；无活动卖单为 null */
  bestAskPrice: number | null
  /** 当前活动卖单剩余总量 */
  askQuantity: number
  /** 当前最高收购价；无活动买单为 null */
  bestBidPrice: number | null
  /** 当前活动买单剩余总量 */
  bidQuantity: number
  /** 当日（UTC 自然日）成交数量 */
  dayVolume: number
  /** 当周（UTC 周一为界）成交数量 */
  weekVolume: number
}

/** 系统商店货架条目（服务端 GET /api/v1/players/{playerId}/shop 下发） */
export interface ShopOffer {
  /** 商品标识（shop.* 前缀） */
  offerId: string
  /** 发放的物品配置 ID */
  itemId: string
  /** 单价（灵石） */
  unitPrice: number
  /** 每日限购件数；null 表示不限购 */
  dailyLimit: number | null
  /** 当日已购件数（不限购商品为参考值） */
  purchasedToday: number
  /** 基础每日限购件数（未含月卡加成） */
  baseDailyLimit?: number | null
  /** 每周限购件数；null 表示不按周限购 */
  weeklyLimit?: number | null
  /** 本周已购件数（不限购商品为参考值） */
  purchasedThisWeek?: number
  /** 基础每周限购件数 */
  baseWeeklyLimit?: number | null
}

/** 系统商店货架状态：当日 UTC+8 自然日序号与全部商品的限购进度 */
export interface ShopState {
  /** UTC+8 自然日序号 */
  dayIndex: number
  /** UTC+8 自然周序号 */
  weekIndex?: number
  /** 商品列表（服务端已按排序权重升序） */
  offers: ShopOffer[]
  /** 当前玩家是否处于月卡生效期 */
  monthlyCardActive?: boolean
}
