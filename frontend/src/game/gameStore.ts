import { useRef, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { gameClient } from '../network/gameClient'
import { getT, useI18nStore } from '../i18n'
import { AUTO_USE_BARS, AUTO_USE_BAR_SLOT_COUNT, findActionInCatalog, registerCatalogActions, resolveActionDefinition, resolveActionDefinitions } from './ids'
import { localizeAbilities, localizeActions, localizeBuildings, localizeDungeons, localizeEncounters, localizeEquipment, localizeItems, localizeMaps, localizeTriggerBuffs, localizeWorldState } from './catalogLocalization'
import { mergeBattleReportHistory } from './battleReportStore'
import { ingestStagedEnhancements } from './enhancementRecordStore'
import { withPrivateResidences } from './zongmenMap'
import { useUiStore } from '../uiStore'
import type { ActionDefinition, AutoUseBarType, AutoUseSlot, BuildingDefinition, CombatAbilityDefinition, CombatEncounterDefinition, CombatEquipmentDefinition, DungeonDefinition, ItemDefinition, MarketItemStats, PlayerPatch, PlayerSnapshot, QueueState, TriggerBuffOption, TriggerSpec, WorldMapDefinition, WorldState } from './types'
import { DEFAULT_TRIGGER_SPEC } from './types'
import { DEFAULT_EQUIPMENT_STAT_ORDER } from './equipmentStatOrder'

/** 服务端原始目录缓存：语言切换时基于权威原值即时重算本地化视图 */
const rawCatalogCache: {
  actions: readonly ActionDefinition[] | null
  items: readonly ItemDefinition[] | null
  abilities: readonly CombatAbilityDefinition[] | null
  encounters: readonly CombatEncounterDefinition[] | null
  dungeons: readonly DungeonDefinition[] | null
  equipment: readonly CombatEquipmentDefinition[] | null
  maps: readonly WorldMapDefinition[] | null
  zongmenOwn: { nodeId: string; anchorNodeId: string; name: string } | null
  zongmenSignature: string
  dongfuOwn: { nodeId: string; anchorNodeId: string; name: string } | null
  dongfuSignature: string
  buildings: readonly BuildingDefinition[] | null
  triggerBuffs: readonly TriggerBuffOption[] | null
  world: WorldState | null
} = {
  actions: null,
  items: null,
  abilities: null,
  encounters: null,
  dungeons: null,
  equipment: null,
  maps: null,
  zongmenOwn: null,
  zongmenSignature: '',
  dongfuOwn: null,
  dongfuSignature: '',
  buildings: null,
  triggerBuffs: null,
  world: null,
}

/**
 * 前端与服务端的网络连接生命周期状态：
 * - 'connecting': 正在建立初始连接
 * - 'online': 已连接且正常同步
 * - 'reconnecting': 连接意外断开，正在指数退避重连
 * - 'offline': 已离线（登出或因鉴权被拒停止自动重连）
 */
export type ConnectionState = 'connecting' | 'online' | 'reconnecting' | 'offline'

/**
 * 游戏全局状态接口（Zustand Store）
 * 集中管理玩家快照、世界状态、行动队列、战斗装配、静态目录与网络同步状态
 */
interface GameStore {
  /** 玩家唯一标识符 (UUID) */
  playerId: string
  /** 角色名 (展示用) */
  name: string
  /** 账号标识 */
  account: string
  /** 角色自增序列编号 */
  sequenceId: number
  /** 角色创建时间戳（Unix 秒） */
  createdAtUnixSeconds: number
  /** 改名冷却倒计时（秒） */
  renameCooldownSeconds: number
  /** 角色视觉形象配置 */
  visual: PlayerSnapshot['visual']
  /** 权威快照/增量版本号（单调递增，用于丢弃乱序旧包） */
  version: number
  /** 服务端权威时间（Unix 秒） */
  serverTimeUnixSeconds: number
  /** 服务端权威时间（Unix 毫秒） */
  serverTimeUnixMilliseconds: number
  /** 当前行动队列与战斗时钟采样对应的服务端模拟时刻（Unix 毫秒，供战斗行动条/复活倒计时锚定） */
  queueServerTimeUnixMilliseconds: number
  /** 上次收到服务端同步包时的客户端 performance.now() 时间戳（用于平滑进度插值） */
  lastSyncPerformanceTime: number
  /** 上次收到行动队列专属同步包时的客户端 performance.now() 时间戳（避免非队列 patch 干扰进度） */
  lastQueueSyncPerformanceTime: number
  /** 玩家在线/离线补算模式 */
  presenceMode: PlayerSnapshot['presenceMode']
  /** 是否处于突破待确认状态 */
  isPendingBreakthrough: boolean
  /** 是否已成功接收到服务端全量快照 */
  hasReceivedSnapshot: boolean
  /** 新手引导里程碑下标（settings 分段权威；0~6 进行中，7 完成/跳过终态） */
  tutorialStep: number
  /** 本人组队讨伐复活时机策略（settings 分段权威） */
  respawnPolicy: PlayerSnapshot['respawnPolicy']
  fabao: PlayerSnapshot['fabao']
  /** 「指定队友存活」的观察对象玩家 ID；未指定为 null */
  respawnTargetPlayerId: PlayerSnapshot['respawnTargetPlayerId']
  /** 是否对非队友公开角色配装明细（默认 true；对同队成员恒开放） */
  publicLoadoutVisible: boolean
  /** 非公开配装时的付费查阅价格（0 表示完全隐藏，正整数表示支付灵石查阅至当日零点） */
  loadoutInspectPrice: number
  /** 行动队列状态（当前执行、等待列表、自动消耗槽位） */
  queue: PlayerSnapshot['queue']
  /** 单人装配解锁只绑定本次行动，不随波次或斗法相位变化。 */
  unlockedSoloLoadoutId: string | null
  unlockSoloLoadout: (entryId: string) => void
  /** 背包物品列表 */
  inventory: PlayerSnapshot['inventory']
  /** 角色当前生效的 Buff 列表 */
  buffs: PlayerSnapshot['buffs']
  /** 角色统计数据（修为、击杀、战斗胜负等） */
  stats: PlayerSnapshot['stats']
  /** 战斗装配（流派、已学技能、技能槽配置、战斗消耗品槽） */
  combat: PlayerSnapshot['combat']
  equipmentStatOrder: string[]
  /** 实时战斗资源（生命值、灵力值、冷却时间） */
  combatResources: PlayerSnapshot['combatResources']
  /** 战斗属性面板（攻击力、护甲、抗性、命中/闪避等） */
  combatAttributes: PlayerSnapshot['combatAttributes']
  /** 当前所在大地图节点与环境信息 */
  world: NonNullable<PlayerSnapshot['world']>
  /** 斗法（PVP）与战斗收益战报状态 */
  duel: PlayerSnapshot['duel']
  /** 全量行动目录（服务端下发或离线兜底） */
  actions: readonly ActionDefinition[]
  /** 全量物品目录 */
  items: readonly ItemDefinition[]
  /** 全量功法技能目录 */
  abilities: readonly CombatAbilityDefinition[]
  /** 全量遭遇战/野怪目录 */
  encounters: readonly CombatEncounterDefinition[]
  /** 全量秘境副本目录 */
  dungeons: readonly DungeonDefinition[]
  /** 全量装备配置目录 */
  equipment: readonly CombatEquipmentDefinition[]
  /** 全量大地图世界配置目录 */
  maps: readonly WorldMapDefinition[]
  /** 全量玩家可建造建筑目录 */
  buildings: readonly BuildingDefinition[]
  /** 触发条件可引用的 Buff 词表（服务端配表派生；条件编辑器唯一数据源） */
  triggerBuffs: readonly TriggerBuffOption[]
  /** 触发条件判定规约常量（条数上限与等值容差，服务端单源） */
  triggerSpec: TriggerSpec
  /** 坊市全品种行情统计缓存（键 `itemId|强化等级`，由 gameClient 周期轮询维护；悬浮行情卡数据源） */
  marketStats: Readonly<Record<string, MarketItemStats>>
  /** 当前网络连接状态 */
  connection: ConnectionState
  /** 最近一次 Ping/Pong 测得的往返延迟（毫秒）；null 表示尚无测量结果 */
  latencyMs: number | null
  /** 最近获知的在线挂机人数（null 表示尚无统计数据） */
  onlineCount: number | null
  /** 最近获知的48小时离线挂机人数（null 表示尚无统计数据） */
  offlineIdleCount: number | null
  /** 最近获知的完全离线（非挂机）修士人数（null 表示尚无统计数据） */
  offlineCount: number | null
  /** 最近获知的当前节点开启斗法并且正在战斗的队伍总数（null 表示尚无统计数据） */
  nodeDuelCombatTeamCount: number | null
  /** 最近获知的当前节点各难度区间斗法队伍数列表 [默认, T1~T3, T4~T5] */
  nodeDuelCombatTeamsByBracket: readonly number[] | null
  /** 终态断连原因的 i18n 词条 key（顶号/会话失效等；null 表示无特定原因，恢复在线时自动清除） */
  disconnectReason: string | null
  /** 顶部全局提示消息（为 null 时隐藏） */
  notice: string | null
  /** 提示序号：每次下发非空提示递增，供气泡在同文案重复时重置计时并重播动画 */
  noticeSeq: number
  /** 设置网络连接状态 */
  setConnection: (connection: ConnectionState) => void
  /** 写回往返延迟测量值 */
  setLatencyMs: (latencyMs: number | null) => void
  /** 设置终态断连原因词条 key */
  setDisconnectReason: (key: string | null) => void
  /** 更新在线与离线挂机人数、离线总人数及当前节点斗法战斗队伍数统计 */
  setPresenceStats: (onlineCount: number, offlineIdleCount: number, nodeDuelCombatTeamCount?: number, offlineCount?: number, nodeDuelCombatTeamsByBracket?: readonly number[]) => void
  setNotice: (notice: string | null) => void
  /** 更新行动目录 */
  setActions: (actions: readonly ActionDefinition[]) => void
  /** 更新物品目录 */
  setItems: (items: readonly ItemDefinition[]) => void
  /** 更新功法技能目录 */
  setAbilities: (abilities: readonly CombatAbilityDefinition[]) => void
  /** 更新战斗遭遇目录 */
  setEncounters: (encounters: readonly CombatEncounterDefinition[]) => void
  /** 更新秘境副本目录 */
  setDungeons: (dungeons: readonly DungeonDefinition[]) => void
  /** 更新装备目录 */
  setEquipment: (equipment: readonly CombatEquipmentDefinition[]) => void
  /** 更新世界地图目录 */
  setMaps: (maps: readonly WorldMapDefinition[]) => void
  /** 按本宗驻地投影个人地图（签名未变时零克隆短路，不污染原始目录缓存） */
  syncZongmenResidence: (own: { nodeId: string; anchorNodeId: string; name: string } | null) => void
  /** 按个人洞府投影个人地图（与宗门联合避让排布，签名未变时零克隆短路） */
  syncDongfuResidence: (own: { nodeId: string; anchorNodeId: string; name: string } | null) => void
  /** 更新可建造建筑目录 */
  setBuildings: (buildings: readonly BuildingDefinition[]) => void
  /** 更新触发条件 Buff 词表（配表派生） */
  setTriggerBuffs: (buffs: readonly TriggerBuffOption[]) => void
  /** 更新触发条件判定规约常量 */
  setTriggerSpec: (spec: TriggerSpec) => void
  /** 更新坊市行情统计缓存（整表替换，键 `itemId|强化等级`） */
  setMarketStats: (stats: Readonly<Record<string, MarketItemStats>>) => void
  /** 应用服务端全量快照 (Snapshot) */
  applySnapshot: (snapshot: PlayerSnapshot) => void
  /** 应用服务端增量补丁 (Delta Patch)；allowSameVersion 仅供命令回执：钱包类命令不推版本但携带资产差额 */
  applyPatch: (patch: PlayerPatch, options?: { allowSameVersion?: boolean }) => void
  /** 导出当前 UI 投影，供 wire.v1 增量解码器合并变更 section。 */
  toSnapshotView: () => PlayerSnapshot
  /** 重置游戏状态至离线初始值（登出时调用） */
  resetGameStore: () => void
}

/** 单组自动消耗槽位数（技艺各栏与战斗栏的单组均为 3 槽）。 */
const AUTO_USE_SLOT_COUNT = 3
/** 战斗装配的功法槽位下限（1 内功心法位 + 4 术法位；服务端扩容时取 max 保留）。 */
export const COMBAT_ABILITY_SLOT_COUNT = 5

/** 槽位分组按下标位置判定：战斗栏域前 3 槽为药品栏，其余槽位（含非战斗栏域全部）为通用栏。 */
function autoUseSlotGroup(bar: AutoUseBarType, index: number): AutoUseSlot['group'] {
  return bar === 'combat' && index < AUTO_USE_SLOT_COUNT ? 'potion' : 'general'
}

/** 登录前/登出后的离线占位投影：为渲染层提供全部必需字段的安全默认值，首个权威快照到达后被整体覆盖。 */
function createInitialSnapshot(playerId = 'local-player'): PlayerSnapshot {
  const nowUnixSeconds = Math.floor(Date.now() / 1000)
  return {
    playerId,
    name: '修士',
    visual: { renderer: 'text', source: '修' },
    version: 0,
    serverTimeUnixSeconds: nowUnixSeconds,
    serverTimeUnixMilliseconds: nowUnixSeconds * 1000,
    presenceMode: 'online',
    queue: {
      loopEnabled: false,
      autoTravelEnabled: false,
      paused: false,
      autoUseSlots: {
        exploration: emptyAutoUseSlots('exploration'),
        alchemy: emptyAutoUseSlots('alchemy'),
        forging: emptyAutoUseSlots('forging'),
        talisman: emptyAutoUseSlots('talisman'),
        formation: emptyAutoUseSlots('formation'),
        enhancement: emptyAutoUseSlots('enhancement'),
        combat: emptyAutoUseSlots('combat'),
      },
      entries: [],
    },
    inventory: [],
    buffs: [],
    stats: {
      experience: 0,
      lifetimeExperience: 0,
      foundation: 0,
      combatExperience: 0,
      completedActions: 0,
    },
    duel: {
      encounterCharges: 0,
      cooldownUntilUnixSeconds: 0,
      activeDuelId: null,
      stagedItems: [],
      currentReport: null,
      offlineReport: null,
      dailyReport: null,
      reports: [],
    },
    world: {
      mapId: 'map.qingyun-mountains',
      nodeId: 'node.yunxi-village',
      edgeId: null,
      edgeProgress: 0,
      x: 20,
      y: 65,
      locationName: '云溪村',
      cultivationMultiplier: 1,
      availableActionIds: ['cultivation.draw-qi'],
      encounterIds: [],
      npcs: [],
      buildings: [],
      nodeBuildings: [],
      buildableBuildingIds: null,
    },
    tutorialStep: 0,
    respawnPolicy: 'immediate',
    respawnTargetPlayerId: null,
    publicLoadoutVisible: true,
    loadoutInspectPrice: 0,
    equipmentStatOrder: [...DEFAULT_EQUIPMENT_STAT_ORDER],
  }
}

const initial = createInitialSnapshot()

/** 生成指定物品栏域的空自动消耗槽位集（含分组标记）。 */
function emptyAutoUseSlots(bar: AutoUseBarType): AutoUseSlot[] {
  return Array.from({ length: AUTO_USE_BAR_SLOT_COUNT[bar] }, (_, index) => ({
    itemId: null,
    quantity: 1,
    enabled: false,
    remainingDurationSeconds: 0,
    group: autoUseSlotGroup(bar, index),
  }))
}

/**
 * 归一化单个自动消耗槽位数据，确保默认值完整
 */
function normalizeAutoUseSlot(slot: AutoUseSlot | null | undefined, group: AutoUseSlot['group']): AutoUseSlot {
  return {
    itemId: slot?.itemId ?? null,
    quantity: slot?.quantity ?? 1,
    enabled: slot?.enabled ?? false,
    remainingDurationSeconds: slot?.remainingDurationSeconds ?? 0,
    consumableEffectPoints: slot?.consumableEffectPoints ?? 0,
    group,
  }
}

/**
 * 归一化各物品栏域的自动消耗槽位集合：历练/战斗 6 槽（战斗前 3 药品栏、后 3 通用栏），技艺各栏 3 槽
 */
function shallowEqualAutoUseSlotList(left: readonly AutoUseSlot[] | undefined, right: readonly AutoUseSlot[]): boolean {
  if (!left || left.length !== right.length) return false
  for (let i = 0; i < right.length; i += 1) {
    const a = left[i]
    const b = right[i]
    if (
      a.itemId !== b.itemId
      || a.quantity !== b.quantity
      || a.enabled !== b.enabled
      || a.remainingDurationSeconds !== b.remainingDurationSeconds
      || a.consumableEffectPoints !== b.consumableEffectPoints
      || a.group !== b.group
    ) return false
  }
  return true
}

function normalizeAutoUseSlots(
  slots: Partial<Record<AutoUseBarType, AutoUseSlot[]>> | null | undefined,
  prevSlots?: QueueState['autoUseSlots'],
): QueueState['autoUseSlots'] {
  if (prevSlots && slots === prevSlots) return prevSlots
  const normalized = {} as QueueState['autoUseSlots']
  let allSame = Boolean(prevSlots)
  for (const bar of AUTO_USE_BARS) {
    const list = Array.isArray(slots?.[bar]) ? slots[bar] : []
    const nextBar = Array.from(
      { length: AUTO_USE_BAR_SLOT_COUNT[bar] },
      (_, index) => normalizeAutoUseSlot(list[index], autoUseSlotGroup(bar, index)),
    )
    const prevBar = prevSlots?.[bar]
    if (prevBar && shallowEqualAutoUseSlotList(prevBar, nextBar)) {
      normalized[bar] = prevBar
    } else {
      normalized[bar] = nextBar
      allSame = false
    }
  }
  return allSame && prevSlots ? prevSlots : normalized
}

/**
 * 归一化行动队列对象
 */
function normalizeQueue(
  queue: PlayerSnapshot['queue'],
  prevQueue?: PlayerSnapshot['queue'],
): PlayerSnapshot['queue'] {
  const autoUseSlots = normalizeAutoUseSlots(queue.autoUseSlots, prevQueue?.autoUseSlots)
  return autoUseSlots === queue.autoUseSlots ? queue : { ...queue, autoUseSlots }
}

function shallowEqualNumberRecord(
  left: Readonly<Record<string, number>> | null | undefined,
  right: Readonly<Record<string, number>> | null | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    if (left[key] !== right[key]) return false
  }
  return true
}

function shallowEqualNumberArray(left: readonly number[] | null | undefined, right: readonly number[] | null | undefined): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false
  }
  return true
}

function shallowEqualStringArray(left: readonly string[] | undefined, right: readonly string[]): boolean {
  if (left === right) return true
  if (!left || left.length !== right.length) return false
  for (let i = 0; i < right.length; i += 1) {
    if (left[i] !== right[i]) return false
  }
  return true
}

type TriggerMapValue = NonNullable<NonNullable<PlayerSnapshot['combat']>['abilityTriggers']>

export function shallowEqualTriggerMap(left: TriggerMapValue | undefined, right: TriggerMapValue): boolean {
  if (left === right) return true
  if (!left) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    const a = left[key]
    const b = right[key]
    if (!b || a.length !== b.length) return false
    for (let i = 0; i < a.length; i += 1) {
      if (
        a[i].dependency !== b[i].dependency
        || a[i].condition !== b[i].condition
        || a[i].comparator !== b[i].comparator
        || a[i].value !== b[i].value
        || (a[i].buffId ?? null) !== (b[i].buffId ?? null)
        || (a[i].abilityId ?? null) !== (b[i].abilityId ?? null)
        || (i > 0 && a[i].logic === 'or' ? 'or' : 'and') !== (i > 0 && b[i].logic === 'or' ? 'or' : 'and')
      ) return false
    }
  }
  return true
}

function normalizeWorld(world: WorldState, prev?: WorldState): WorldState {
  const unit = world.yuanshen
  if (!unit) return world
  return { ...world, yuanshen: { ...unit,
    combat: normalizeCombat(unit.combat, prev?.yuanshen?.combat)!,
  } }
}

/**
 * 归一化战斗装配对象（补齐至 5 个技能槽，并保证已学技能列表完整；
 * learnedAbilityIds 缺失时从已装配技能槽反推。消耗品槽位收敛于 queue.autoUseSlots，不在此归一化。）
 */
function normalizeCombat(
  combat: PlayerSnapshot['combat'],
  prevCombat?: PlayerSnapshot['combat'],
): PlayerSnapshot['combat'] {
  if (!combat) return combat
  const abilitySlots = Array.isArray(combat.abilitySlots) ? combat.abilitySlots : []
  const targetSlotCount = Math.max(COMBAT_ABILITY_SLOT_COUNT, abilitySlots.length)
  let normalizedAbilitySlots = Array.from({ length: targetSlotCount }, (_, index) => ({
    abilityId: abilitySlots[index]?.abilityId ?? null,
    level: Math.max(1, abilitySlots[index]?.level ?? 1),
  }))
  if (
    prevCombat?.abilitySlots
    && prevCombat.abilitySlots.length === normalizedAbilitySlots.length
    && prevCombat.abilitySlots.every((s, i) => s.abilityId === normalizedAbilitySlots[i].abilityId && s.level === normalizedAbilitySlots[i].level)
  ) {
    normalizedAbilitySlots = prevCombat.abilitySlots
  }
  let learnedAbilityIds = Array.isArray(combat.learnedAbilityIds)
    ? combat.learnedAbilityIds
    : normalizedAbilitySlots.map(slot => slot.abilityId).filter((abilityId): abilityId is string => Boolean(abilityId))
  if (prevCombat?.learnedAbilityIds && shallowEqualStringArray(prevCombat.learnedAbilityIds, learnedAbilityIds)) {
    learnedAbilityIds = prevCombat.learnedAbilityIds
  }
  const equipment = (
    combat.equipment
    && prevCombat?.equipment
    && prevCombat.equipment.length === combat.equipment.length
    && prevCombat.equipment.every((eq, i) => eq.itemId === combat.equipment![i].itemId && eq.enhancementLevel === combat.equipment![i].enhancementLevel)
  ) ? prevCombat.equipment : combat.equipment
  const rawAbilityTriggers = combat.abilityTriggers ?? {}
  const abilityTriggers = prevCombat?.abilityTriggers && shallowEqualTriggerMap(prevCombat.abilityTriggers, rawAbilityTriggers)
    ? prevCombat.abilityTriggers
    : rawAbilityTriggers
  const rawConsumableTriggers = combat.consumableTriggers ?? {}
  const consumableTriggers = prevCombat?.consumableTriggers && shallowEqualTriggerMap(prevCombat.consumableTriggers, rawConsumableTriggers)
    ? prevCombat.consumableTriggers
    : rawConsumableTriggers
  const abilityExperiences = prevCombat?.abilityExperiences && shallowEqualNumberRecord(prevCombat.abilityExperiences, combat.abilityExperiences)
    ? prevCombat.abilityExperiences
    : combat.abilityExperiences
  const techniqueExperiences = prevCombat?.techniqueExperiences && shallowEqualNumberRecord(prevCombat.techniqueExperiences, combat.techniqueExperiences)
    ? prevCombat.techniqueExperiences
    : combat.techniqueExperiences
  const presets = (
    prevCombat?.presets
    && combat.presets
    && prevCombat.presets.length === combat.presets.length
    && JSON.stringify(prevCombat.presets) === JSON.stringify(combat.presets)
  ) ? prevCombat.presets : combat.presets
  if (
    prevCombat
    && prevCombat.staminaLevel === combat.staminaLevel
    && prevCombat.meridiansLevel === combat.meridiansLevel
    && prevCombat.attackLevel === combat.attackLevel
    && prevCombat.boneLevel === combat.boneLevel
    && prevCombat.agilityLevel === combat.agilityLevel
    && prevCombat.consciousnessLevel === combat.consciousnessLevel
    && prevCombat.staminaExp === combat.staminaExp
    && prevCombat.meridiansExp === combat.meridiansExp
    && prevCombat.attackExp === combat.attackExp
    && prevCombat.boneExp === combat.boneExp
    && prevCombat.agilityExp === combat.agilityExp
    && prevCombat.consciousnessExp === combat.consciousnessExp
    && equipment === prevCombat.equipment
    && normalizedAbilitySlots === prevCombat.abilitySlots
    && learnedAbilityIds === prevCombat.learnedAbilityIds
    && abilityExperiences === prevCombat.abilityExperiences
    && techniqueExperiences === prevCombat.techniqueExperiences
    && abilityTriggers === prevCombat.abilityTriggers
    && consumableTriggers === prevCombat.consumableTriggers
    && presets === prevCombat.presets
  ) {
    return prevCombat
  }
  return {
    ...combat,
    equipment,
    abilitySlots: normalizedAbilitySlots,
    learnedAbilityIds,
    abilityExperiences,
    techniqueExperiences,
    // 功法触发条件按功法 ID 挂接；快照缺省时兜底为空表，读取方无需再判空。
    abilityTriggers,
    consumableTriggers,
    presets,
  }
}

function reconcileCombatResources(
  next: PlayerSnapshot['combatResources'],
  prev: PlayerSnapshot['combatResources'],
): PlayerSnapshot['combatResources'] {
  if (!next || !prev) return next
  const abilityCooldownMilliseconds = shallowEqualNumberRecord(prev.abilityCooldownMilliseconds, next.abilityCooldownMilliseconds)
    ? prev.abilityCooldownMilliseconds
    : next.abilityCooldownMilliseconds
  const talismanCooldownMilliseconds = shallowEqualNumberRecord(prev.talismanCooldownMilliseconds, next.talismanCooldownMilliseconds)
    ? prev.talismanCooldownMilliseconds
    : next.talismanCooldownMilliseconds
  const consumableCooldownMilliseconds = shallowEqualNumberArray(prev.consumableCooldownMilliseconds, next.consumableCooldownMilliseconds)
    ? prev.consumableCooldownMilliseconds
    : next.consumableCooldownMilliseconds
  if (
    prev.hitpoints === next.hitpoints
    && prev.manapoints === next.manapoints
    && prev.maxHitpoints === next.maxHitpoints
    && prev.maxManapoints === next.maxManapoints
    && prev.castingAbilityId === next.castingAbilityId
    && prev.castRemainingMilliseconds === next.castRemainingMilliseconds
    && prev.castTotalMilliseconds === next.castTotalMilliseconds
    && abilityCooldownMilliseconds === prev.abilityCooldownMilliseconds
    && talismanCooldownMilliseconds === prev.talismanCooldownMilliseconds
    && consumableCooldownMilliseconds === prev.consumableCooldownMilliseconds
  ) {
    return prev
  }
  return {
    ...next,
    abilityCooldownMilliseconds,
    talismanCooldownMilliseconds,
    consumableCooldownMilliseconds,
  }
}

const EMPTY_STAGED_ITEMS: NonNullable<PlayerSnapshot['duel']>['stagedItems'] = []

function shallowEqualOptionalStringArray(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return shallowEqualStringArray(left, right)
}

function shallowEqualLinggenValues(
  left: PlayerSnapshot['stats']['heavenGateRolled'],
  right: PlayerSnapshot['stats']['heavenGateRolled'],
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  return left.metal === right.metal
    && left.wood === right.wood
    && left.water === right.water
    && left.fire === right.fire
    && left.earth === right.earth
}

function shallowEqualTraitProgressList(
  left: PlayerSnapshot['stats']['unlockedTraits'],
  right: PlayerSnapshot['stats']['unlockedTraits'],
): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i += 1) {
    if (left[i].id !== right[i].id || left[i].level !== right[i].level || left[i].exp !== right[i].exp) {
      return false
    }
  }
  return true
}

function reconcileStats(
  next: PlayerSnapshot['stats'],
  prev: PlayerSnapshot['stats'] | undefined,
): PlayerSnapshot['stats'] {
  if (!prev) return next
  const defeatedMonsterIds = shallowEqualOptionalStringArray(prev.defeatedMonsterIds, next.defeatedMonsterIds)
    ? prev.defeatedMonsterIds
    : next.defeatedMonsterIds
  const traitIds = shallowEqualOptionalStringArray(prev.traitIds, next.traitIds)
    ? prev.traitIds
    : next.traitIds
  const unlockedTraits = shallowEqualTraitProgressList(prev.unlockedTraits, next.unlockedTraits)
    ? prev.unlockedTraits
    : next.unlockedTraits
  const heavenGateRolled = shallowEqualLinggenValues(prev.heavenGateRolled, next.heavenGateRolled)
    ? prev.heavenGateRolled
    : next.heavenGateRolled
  const heavenGateConfirmed = shallowEqualLinggenValues(prev.heavenGateConfirmed, next.heavenGateConfirmed)
    ? prev.heavenGateConfirmed
    : next.heavenGateConfirmed
  const stagedEnhancements =
    prev.stagedEnhancements
    && next.stagedEnhancements
    && prev.stagedEnhancements.length === 0
    && next.stagedEnhancements.length === 0
      ? prev.stagedEnhancements
      : next.stagedEnhancements
  if (
    defeatedMonsterIds === next.defeatedMonsterIds
    && traitIds === next.traitIds
    && unlockedTraits === next.unlockedTraits
    && heavenGateRolled === next.heavenGateRolled
    && heavenGateConfirmed === next.heavenGateConfirmed
    && stagedEnhancements === next.stagedEnhancements
  ) {
    return next
  }
  return {
    ...next,
    defeatedMonsterIds,
    traitIds,
    unlockedTraits,
    heavenGateRolled,
    heavenGateConfirmed,
    stagedEnhancements,
  }
}

function reconcileDuel(
  next: PlayerSnapshot['duel'],
  prev: PlayerSnapshot['duel'],
): PlayerSnapshot['duel'] {
  if (!next) return next
  const normalizedStaged = next.stagedItems.length === 0 ? EMPTY_STAGED_ITEMS : next.stagedItems
  const stagedItems = prev
    && prev.stagedItems.length === normalizedStaged.length
    && prev.stagedItems.every((left, i) => {
      const right = normalizedStaged[i]
      return left.itemId === right.itemId
        && left.quantity === right.quantity
        && left.acquiredAtUnixSeconds === right.acquiredAtUnixSeconds
    })
    ? prev.stagedItems
    : normalizedStaged
  return stagedItems === next.stagedItems ? next : { ...next, stagedItems }
}

/**
 * 游戏核心全局 Zustand 状态机
 */
export const useGameStore = create<GameStore>((set, get) => ({
  playerId: initial.playerId,
  name: initial.name,
  account: initial.name,
  sequenceId: 0,
  createdAtUnixSeconds: initial.serverTimeUnixSeconds,
  renameCooldownSeconds: 0,
  visual: initial.visual,
  version: initial.version,
  serverTimeUnixSeconds: initial.serverTimeUnixSeconds,
  serverTimeUnixMilliseconds: initial.serverTimeUnixMilliseconds ?? initial.serverTimeUnixSeconds * 1000,
  queueServerTimeUnixMilliseconds: initial.queueServerTimeUnixMilliseconds ?? initial.serverTimeUnixMilliseconds ?? initial.serverTimeUnixSeconds * 1000,
  lastSyncPerformanceTime: performance.now(),
  lastQueueSyncPerformanceTime: performance.now(),
  presenceMode: initial.presenceMode,
  isPendingBreakthrough: false,
  hasReceivedSnapshot: false,
  tutorialStep: 0,
  respawnPolicy: initial.respawnPolicy,
  fabao: initial.fabao,
  respawnTargetPlayerId: initial.respawnTargetPlayerId,
  publicLoadoutVisible: initial.publicLoadoutVisible,
  loadoutInspectPrice: initial.loadoutInspectPrice,
  queue: initial.queue,
  unlockedSoloLoadoutId: null,
  unlockSoloLoadout: entryId => {
    if (selectSoloCombatId(get()) === entryId) set({ unlockedSoloLoadoutId: entryId })
  },
  inventory: initial.inventory,
  buffs: initial.buffs,
  stats: initial.stats,
  combat: initial.combat,
  equipmentStatOrder: initial.equipmentStatOrder,
  combatResources: initial.combatResources,
  combatAttributes: initial.combatAttributes,
  world: initial.world!,
  duel: initial.duel,
  actions: resolveActionDefinitions(),
  items: [],
  abilities: [],
  encounters: [],
  dungeons: [],
  equipment: [],
  maps: [],
  buildings: [],
  triggerBuffs: [],
  triggerSpec: DEFAULT_TRIGGER_SPEC,
  marketStats: {},
  connection: 'connecting',
  latencyMs: null,
  disconnectReason: null,
  notice: null,
  noticeSeq: 0,
  setConnection: (connection) => set(state => ({ connection, disconnectReason: connection === 'online' ? null : state.disconnectReason })),
  onlineCount: null,
  offlineIdleCount: null,
  offlineCount: null,
  nodeDuelCombatTeamCount: null,
  nodeDuelCombatTeamsByBracket: null,
  setPresenceStats: (onlineCount, offlineIdleCount, nodeDuelCombatTeamCount, offlineCount, nodeDuelCombatTeamsByBracket) => set(state => ({
    onlineCount,
    offlineIdleCount,
    offlineCount: offlineCount !== undefined ? offlineCount : state.offlineCount,
    nodeDuelCombatTeamCount: nodeDuelCombatTeamCount !== undefined ? nodeDuelCombatTeamCount : state.nodeDuelCombatTeamCount,
    nodeDuelCombatTeamsByBracket: nodeDuelCombatTeamsByBracket !== undefined ? nodeDuelCombatTeamsByBracket : state.nodeDuelCombatTeamsByBracket,
  })),
  setLatencyMs: (latencyMs) => set({ latencyMs }),
  setDisconnectReason: (key) => set({ disconnectReason: key }),
  setNotice: (notice) => set(state => ({ notice, noticeSeq: notice === null ? state.noticeSeq : state.noticeSeq + 1 })),
  setActions: (actions) => {
    rawCatalogCache.actions = actions
    const localized = localizeActions(actions, getT())
    registerCatalogActions(localized)
    set((state) => {
      // 快照可能先于目录到达：此时队列条目的 actionName 只回填了 actionId。
      // 目录就绪后按 actionId 反查定义，补齐显示名与类型；未命中条目原样保留。
      let entriesChanged = false
      const updatedEntries = state.queue.entries.map(entry => {
        const def = findActionInCatalog(localized, entry.actionId) ?? resolveActionDefinition(entry.actionId)
        if (def && (!entry.actionName || entry.actionName === entry.actionId || def.name !== entry.actionName || def.type !== entry.type)) {
          entriesChanged = true
          return {
            ...entry,
            actionName: def.name || entry.actionName,
            type: def.type || entry.type,
          }
        }
        return entry
      })

      return {
        actions: localized,
        queue: entriesChanged ? { ...state.queue, entries: updatedEntries } : state.queue,
      }
    })
  },
  setItems: (items) => {
    rawCatalogCache.items = items
    set({ items: localizeItems(items, getT()) })
  },
  setAbilities: (abilities) => {
    rawCatalogCache.abilities = abilities
    set({ abilities: localizeAbilities(abilities, getT()) })
  },
  setEncounters: (encounters) => {
    rawCatalogCache.encounters = encounters
    set({ encounters: localizeEncounters(encounters, getT()) })
  },
  setDungeons: (dungeons) => {
    rawCatalogCache.dungeons = dungeons
    set({ dungeons: localizeDungeons(dungeons, getT()) })
  },
  setEquipment: (equipment) => {
    rawCatalogCache.equipment = equipment
    set({ equipment: localizeEquipment(equipment, getT()) })
  },
  setMaps: (maps) => {
    rawCatalogCache.maps = maps
    const projected = rawCatalogCache.zongmenOwn || rawCatalogCache.dongfuOwn
      ? withPrivateResidences(maps, rawCatalogCache.zongmenOwn, rawCatalogCache.dongfuOwn)
      : maps
    set({ maps: localizeMaps(projected, getT()) })
  },
  syncZongmenResidence: (own) => {
    const normalized = own ? { nodeId: own.nodeId, anchorNodeId: own.anchorNodeId, name: own.name } : null
    const nextSig = normalized ? `${normalized.nodeId}|${normalized.anchorNodeId}|${normalized.name}` : ''
    if (nextSig === rawCatalogCache.zongmenSignature) return
    rawCatalogCache.zongmenOwn = normalized
    rawCatalogCache.zongmenSignature = nextSig
    if (!rawCatalogCache.maps) return
    const projected = normalized || rawCatalogCache.dongfuOwn
      ? withPrivateResidences(rawCatalogCache.maps, normalized, rawCatalogCache.dongfuOwn)
      : rawCatalogCache.maps
    set({ maps: localizeMaps(projected, getT()) })
  },
  syncDongfuResidence: (own) => {
    const normalized = own ? { nodeId: own.nodeId, anchorNodeId: own.anchorNodeId, name: own.name } : null
    const nextSig = normalized ? `${normalized.nodeId}|${normalized.anchorNodeId}|${normalized.name}` : ''
    if (nextSig === rawCatalogCache.dongfuSignature) return
    rawCatalogCache.dongfuOwn = normalized
    rawCatalogCache.dongfuSignature = nextSig
    if (!rawCatalogCache.maps) return
    const projected = rawCatalogCache.zongmenOwn || normalized
      ? withPrivateResidences(rawCatalogCache.maps, rawCatalogCache.zongmenOwn, normalized)
      : rawCatalogCache.maps
    set({ maps: localizeMaps(projected, getT()) })
  },
  setBuildings: (buildings) => {
    rawCatalogCache.buildings = buildings
    set({ buildings: localizeBuildings(buildings, getT()) })
  },
  setTriggerBuffs: (triggerBuffs) => {
    rawCatalogCache.triggerBuffs = triggerBuffs
    set({ triggerBuffs: localizeTriggerBuffs(triggerBuffs, getT()) })
  },
  setTriggerSpec: (triggerSpec) => set({ triggerSpec }),
  setMarketStats: (marketStats) => set({ marketStats }),
  applySnapshot: (snapshot) => {
    const state = get()
    const isSamePlayer = !state.hasReceivedSnapshot || snapshot.playerId === state.playerId
    // 全量快照也可能因命令回执/重连竞态晚到；禁止旧版本回写覆盖当前权威状态。
    if (state.hasReceivedSnapshot && isSamePlayer && snapshot.version < state.version) return
    // 记录「页面加载后首个权威快照」标记：仅本次用于刷新自动进详情，重连与后续 patch 不触发。
    const isFirstSnapshot = !state.hasReceivedSnapshot
    // 每次应用含 duel 分段的快照后，将战报合并写入本地历史缓存（reportId 去重、倒序截断 50 条）。
    mergeBattleReportHistory(snapshot.playerId, snapshot.duel)
    if (snapshot.stats?.stagedEnhancements) {
      const completed = ingestStagedEnhancements(snapshot.playerId, snapshot.stats.stagedEnhancements)
      if (completed.length > 0) {
        gameClient.sendCommand('enhancement.ack_records', { actionIds: completed })
      }
    }
    const now = performance.now()
    const nextServerTimeMs = snapshot.serverTimeUnixMilliseconds ?? snapshot.serverTimeUnixSeconds * 1000
    const nextQueueServerTimeMs = snapshot.queueServerTimeUnixMilliseconds ?? nextServerTimeMs
    const queueLagMs = Math.max(0, nextServerTimeMs - nextQueueServerTimeMs)
    const rawWorld = normalizeWorld(snapshot.world ?? initial.world!)
    rawCatalogCache.world = rawWorld
    set({
      playerId: snapshot.playerId,
      name: snapshot.name,
      account: snapshot.account ?? snapshot.name,
      sequenceId: snapshot.sequenceId ?? 0,
      createdAtUnixSeconds: snapshot.createdAtUnixSeconds ?? snapshot.serverTimeUnixSeconds,
      renameCooldownSeconds: snapshot.renameCooldownSeconds ?? 0,
      hasReceivedSnapshot: true,
      visual: snapshot.visual ?? stateVisualFallback(snapshot.name),
      version: snapshot.version,
      serverTimeUnixSeconds: snapshot.serverTimeUnixSeconds,
      serverTimeUnixMilliseconds: nextServerTimeMs,
      queueServerTimeUnixMilliseconds: nextQueueServerTimeMs,
      lastSyncPerformanceTime: now,
      lastQueueSyncPerformanceTime: now - queueLagMs,
      presenceMode: snapshot.presenceMode,
      isPendingBreakthrough: snapshot.isPendingBreakthrough ?? false,
      queue: normalizeQueue(snapshot.queue),
      unlockedSoloLoadoutId: isSamePlayer && state.unlockedSoloLoadoutId === selectSoloCombatId(snapshot)
        ? state.unlockedSoloLoadoutId : null,
      inventory: snapshot.inventory,
      buffs: snapshot.buffs,
      stats: reconcileStats(snapshot.stats, isSamePlayer ? state.stats : initial.stats),
      combat: normalizeCombat(snapshot.combat),
      equipmentStatOrder: snapshot.equipmentStatOrder,
      combatResources: snapshot.combatResources,
      combatAttributes: snapshot.combatAttributes,
      world: localizeWorldState(rawWorld, getT()),
      duel: reconcileDuel(snapshot.duel, isSamePlayer ? state.duel : initial.duel),
      tutorialStep: snapshot.tutorialStep,
      respawnPolicy: snapshot.respawnPolicy,
      fabao: snapshot.fabao,
      respawnTargetPlayerId: snapshot.respawnTargetPlayerId,
      publicLoadoutVisible: snapshot.publicLoadoutVisible,
      loadoutInspectPrice: snapshot.loadoutInspectPrice,
    })
    // 刷新自动进详情：首个权威快照且行动队列非空时，直接切到「详情」页查看当前行动统计与战况。
    if (isFirstSnapshot && snapshot.queue.entries.length > 0) {
      useUiStore.getState().setActiveTab('combat')
    }
  },
  applyPatch: (patch, options) => {
    const state = get()
    // 1. 若尚未接收到服务端全量快照，则拒绝应用增量包
    if (!state.hasReceivedSnapshot) {
      return
    }
    if (patch.playerId && state.playerId && patch.playerId !== state.playerId) {
      return
    }
    // 2. 丢弃版本过旧或重复的乱序补丁。
    // 注意：stateVersion 在一次推进内可能多次 +1（transitions/changed/Touch 各路径），
    // 相邻推送间正常跳 +N；增量 section 携带的是全量当前值而非差分，跳过中间版本无损。
    // 真实的帧级连续性由 WS 通道与信封 sequence 保证，不得对领域版本做 +1 连续校验——
    // 否则每个 delta 都会误判为断层，陷入「断开重连 → 全量快照 → 再断层」的死循环。
    // 例外：命令回执可能与推送错序到达且钱包类命令不推状态版本——同版本回执仍要合入
    // 资产差额（同版本分段内容按服务端不变量逐位相同，重写无害），仅严格更旧的回执才丢弃。
    if (patch.version < state.version || (patch.version === state.version && options?.allowSameVersion !== true)) return
    // 每次应用含 duel 分段的增量后，将战报合并写入本地历史缓存（reportId 去重、倒序截断 50 条）。
    if (patch.duel) mergeBattleReportHistory(patch.playerId, patch.duel)
    if (patch.stats?.stagedEnhancements) {
      const completed = ingestStagedEnhancements(patch.playerId, patch.stats.stagedEnhancements)
      if (completed.length > 0) {
        gameClient.sendCommand('enhancement.ack_records', { actionIds: completed })
      }
    }
    // action_queue 分段为唯一行动队列通道（全量分段替换），仅当队列分段或暂停状态实际变更时刷新队列同步时间锚点。
    const hasQueueUpdate = patch.queueEntriesUpdated ?? Boolean(patch.queue)
    const now = performance.now()
    const queue = patch.queue ? normalizeQueue(patch.queue, state.queue) : state.queue
    // 服务端时钟锚点仅在时刻严格前进时重置：同模拟时刻（如 UnitInspect 触发的按需属性交付）
    // 或滞后于重连全量快照墙钟的增量不得倒拨估算墙钟，也不得把队列同步锚点覆写为当前 performance.now()，
    // 否则倒地复活读条与行动进度会在等待期间反复回弹重置。
    const patchServerTimeMs = patch.serverTimeUnixMilliseconds ?? patch.serverTimeUnixSeconds * 1000
    const serverClockAdvanced = patchServerTimeMs > state.serverTimeUnixMilliseconds
    const nextServerTimeMs = serverClockAdvanced ? patchServerTimeMs : state.serverTimeUnixMilliseconds
    const nextServerTimeSec = serverClockAdvanced ? patch.serverTimeUnixSeconds : state.serverTimeUnixSeconds
    const nextLastSyncPerf = serverClockAdvanced ? now : state.lastSyncPerformanceTime
    const patchQueueServerTimeMs = patch.queueServerTimeUnixMilliseconds ?? patchServerTimeMs
    const queueClockAdvanced = hasQueueUpdate && patchQueueServerTimeMs > state.queueServerTimeUnixMilliseconds
    const nextQueueServerTimeMs = hasQueueUpdate && queueClockAdvanced
      ? patchQueueServerTimeMs
      : state.queueServerTimeUnixMilliseconds
    const nextLastQueueSyncPerf = hasQueueUpdate && queueClockAdvanced
      ? nextLastSyncPerf - Math.max(0, nextServerTimeMs - nextQueueServerTimeMs)
      : state.lastQueueSyncPerformanceTime
    let nextWorld = state.world
    if (patch.world && patch.world !== state.world) {
      rawCatalogCache.world = normalizeWorld(patch.world, state.world)
      nextWorld = localizeWorldState(rawCatalogCache.world, getT())
    }
    set({
      playerId: patch.playerId || state.playerId,
      name: patch.name ?? state.name,
      account: patch.account ?? state.account,
      sequenceId: patch.sequenceId ?? state.sequenceId,
      createdAtUnixSeconds: patch.createdAtUnixSeconds ?? state.createdAtUnixSeconds,
      renameCooldownSeconds: patch.renameCooldownSeconds ?? state.renameCooldownSeconds,
      visual: patch.visual ?? state.visual,
      version: patch.version,
      serverTimeUnixSeconds: nextServerTimeSec,
      serverTimeUnixMilliseconds: nextServerTimeMs,
      queueServerTimeUnixMilliseconds: nextQueueServerTimeMs,
      lastSyncPerformanceTime: nextLastSyncPerf,
      lastQueueSyncPerformanceTime: nextLastQueueSyncPerf,
      presenceMode: patch.presenceMode ?? state.presenceMode,
      isPendingBreakthrough: patch.isPendingBreakthrough ?? state.isPendingBreakthrough,
      queue,
      unlockedSoloLoadoutId: state.unlockedSoloLoadoutId === selectSoloCombatId({ queue })
        ? state.unlockedSoloLoadoutId : null,
      inventory: patch.inventory ?? state.inventory,
      buffs: patch.buffs ?? state.buffs,
      stats: patch.stats ? reconcileStats(patch.stats, state.stats) : state.stats,
      combat: patch.combat ? normalizeCombat(patch.combat, state.combat) : state.combat,
      equipmentStatOrder: patch.equipmentStatOrder ?? state.equipmentStatOrder,
      combatResources: patch.combatResources ? reconcileCombatResources(patch.combatResources, state.combatResources) : state.combatResources,
      combatAttributes: patch.combatAttributes ?? state.combatAttributes,
      world: nextWorld,
      duel: patch.duel ? reconcileDuel(patch.duel, state.duel) : state.duel,
      tutorialStep: patch.tutorialStep ?? state.tutorialStep,
      respawnPolicy: patch.respawnPolicy ?? state.respawnPolicy,
      fabao: patch.fabao ?? state.fabao,
      respawnTargetPlayerId: patch.respawnTargetPlayerId === undefined
        ? state.respawnTargetPlayerId
        : patch.respawnTargetPlayerId,
      publicLoadoutVisible: patch.publicLoadoutVisible ?? state.publicLoadoutVisible,
      loadoutInspectPrice: patch.loadoutInspectPrice ?? state.loadoutInspectPrice,
    })
  },
  toSnapshotView: () => {
    const state = get()
    return {
      playerId: state.playerId,
      name: state.name,
      account: state.account,
      sequenceId: state.sequenceId,
      createdAtUnixSeconds: state.createdAtUnixSeconds,
      renameCooldownSeconds: state.renameCooldownSeconds,
      visual: state.visual,
      version: state.version,
      serverTimeUnixSeconds: state.serverTimeUnixSeconds,
      serverTimeUnixMilliseconds: state.serverTimeUnixMilliseconds,
      queueServerTimeUnixMilliseconds: state.queueServerTimeUnixMilliseconds,
      presenceMode: state.presenceMode,
      isPendingBreakthrough: state.isPendingBreakthrough,
      queue: state.queue,
      inventory: state.inventory,
      buffs: state.buffs,
      stats: state.stats,
      combat: state.combat,
      equipmentStatOrder: state.equipmentStatOrder,
      combatResources: state.combatResources,
      combatAttributes: state.combatAttributes,
      world: state.world,
      duel: state.duel,
      tutorialStep: state.tutorialStep,
      respawnPolicy: state.respawnPolicy,
      fabao: state.fabao,
      respawnTargetPlayerId: state.respawnTargetPlayerId,
      publicLoadoutVisible: state.publicLoadoutVisible,
      loadoutInspectPrice: state.loadoutInspectPrice,
    }
  },
  resetGameStore: () => {
    rawCatalogCache.world = null
    rawCatalogCache.zongmenOwn = null
    rawCatalogCache.zongmenSignature = ''
    rawCatalogCache.dongfuOwn = null
    rawCatalogCache.dongfuSignature = ''
    const restoredMaps = rawCatalogCache.maps ? localizeMaps(rawCatalogCache.maps, getT()) : get().maps
    set({
    playerId: initial.playerId,
    name: initial.name,
    account: initial.name,
    sequenceId: 0,
    createdAtUnixSeconds: initial.serverTimeUnixSeconds,
    renameCooldownSeconds: 0,
    visual: initial.visual,
    version: 0,
    serverTimeUnixSeconds: initial.serverTimeUnixSeconds,
    serverTimeUnixMilliseconds: initial.serverTimeUnixMilliseconds ?? initial.serverTimeUnixSeconds * 1000,
    queueServerTimeUnixMilliseconds: initial.queueServerTimeUnixMilliseconds ?? initial.serverTimeUnixMilliseconds ?? initial.serverTimeUnixSeconds * 1000,
    lastSyncPerformanceTime: performance.now(),
    lastQueueSyncPerformanceTime: performance.now(),
    presenceMode: initial.presenceMode,
    isPendingBreakthrough: false,
    hasReceivedSnapshot: false,
    connection: 'offline',
    latencyMs: null,
    disconnectReason: null,
    notice: null,
    onlineCount: null,
    offlineIdleCount: null,
    offlineCount: null,
    nodeDuelCombatTeamCount: null,
    nodeDuelCombatTeamsByBracket: null,
    inventory: initial.inventory,
    queue: initial.queue,
    unlockedSoloLoadoutId: null,
    buffs: initial.buffs,
    stats: initial.stats,
    combat: initial.combat,
    equipmentStatOrder: initial.equipmentStatOrder,
    combatResources: initial.combatResources,
    combatAttributes: initial.combatAttributes,
    world: initial.world!,
    duel: initial.duel,
    tutorialStep: initial.tutorialStep,
    respawnPolicy: initial.respawnPolicy,
    fabao: initial.fabao,
    respawnTargetPlayerId: initial.respawnTargetPlayerId,
    publicLoadoutVisible: initial.publicLoadoutVisible,
    loadoutInspectPrice: initial.loadoutInspectPrice,
    maps: restoredMaps,
    marketStats: {},
    })
  },
}))

// 语言包切换就绪后自动重算全部已缓存目录与当前队列/地点名，无需刷新页面即可整站切换语言。
let lastLocalizedLocale = useI18nStore?.getState?.()?.loadedLocale ?? 'zh-CN'
if (typeof useI18nStore?.subscribe === 'function') {
  useI18nStore.subscribe(i18nState => {
    if (i18nState.loadedLocale === lastLocalizedLocale) return
    lastLocalizedLocale = i18nState.loadedLocale
    const t = getT()
    const storeState = useGameStore.getState()
    const nextActions = rawCatalogCache.actions ? localizeActions(rawCatalogCache.actions, t) : resolveActionDefinitions()
    if (rawCatalogCache.actions) registerCatalogActions(nextActions)

    const patch: Partial<GameStore> = {
      actions: nextActions,
    }
    if (rawCatalogCache.items) patch.items = localizeItems(rawCatalogCache.items, t)
    if (rawCatalogCache.abilities) patch.abilities = localizeAbilities(rawCatalogCache.abilities, t)
    if (rawCatalogCache.encounters) patch.encounters = localizeEncounters(rawCatalogCache.encounters, t)
    if (rawCatalogCache.dungeons) patch.dungeons = localizeDungeons(rawCatalogCache.dungeons, t)
    if (rawCatalogCache.equipment) patch.equipment = localizeEquipment(rawCatalogCache.equipment, t)
    if (rawCatalogCache.maps) {
      const projected = rawCatalogCache.zongmenOwn || rawCatalogCache.dongfuOwn
        ? withPrivateResidences(rawCatalogCache.maps, rawCatalogCache.zongmenOwn, rawCatalogCache.dongfuOwn)
        : rawCatalogCache.maps
      patch.maps = localizeMaps(projected, t)
    }
    if (rawCatalogCache.buildings) patch.buildings = localizeBuildings(rawCatalogCache.buildings, t)
    if (rawCatalogCache.triggerBuffs) patch.triggerBuffs = localizeTriggerBuffs(rawCatalogCache.triggerBuffs, t)

    if (storeState.queue.entries.length > 0) {
      patch.queue = {
        ...storeState.queue,
        entries: storeState.queue.entries.map(entry => {
          const def = findActionInCatalog(nextActions, entry.actionId) ?? resolveActionDefinition(entry.actionId)
          return def && def.name ? { ...entry, actionName: def.name } : entry
        }),
      }
    }
    const rawWorld = rawCatalogCache.world ?? storeState.world
    patch.world = localizeWorldState(rawWorld, t)
    useGameStore.setState(patch)
  })
}

/**
 * 角色形象缺省回退（使用角色首字作为文本头像）
 */
function stateVisualFallback(name: string): NonNullable<PlayerSnapshot['visual']> {
  return { renderer: 'text', source: name.slice(0, 1) || '修' }
}

const FROZEN_STORE_SENTINEL = Symbol('frozen-store-sentinel')
const returnFrozenSentinel = (): typeof FROZEN_STORE_SENTINEL => FROZEN_STORE_SENTINEL
const noopSubscribe = (): (() => void) => () => {}

/**
 * 可见态冻结版 `useGameStore`：当面板处于 `hidden` 时停止订阅 store 变动，
 * 保留最近一次可见态快照并在切回可见时同步最新状态，防止隐藏大页签每拍空转重渲。
 * 传入 hiddenValue 时隐藏即释放原值，供战斗等需要清空时钟和动态快照的组件使用。
 */
export function useGameStoreWhenVisible<T>(
  hidden: boolean,
  selector: (state: GameStore) => T,
  hiddenValue?: T,
): T {
  // 仅把 selector 换成常量仍会在每次推送时唤醒所有旧页签的监听器。
  const live = useSyncExternalStore<T | typeof FROZEN_STORE_SENTINEL>(
    hidden ? noopSubscribe : useGameStore.subscribe,
    hidden ? returnFrozenSentinel : () => selector(useGameStore.getState()),
    hidden ? returnFrozenSentinel : () => selector(useGameStore.getInitialState()),
  )
  const snapshot = useRef<T | typeof FROZEN_STORE_SENTINEL>(FROZEN_STORE_SENTINEL)
  if (live !== FROZEN_STORE_SENTINEL) snapshot.current = live
  else if (hiddenValue !== undefined) snapshot.current = hiddenValue
  else if (snapshot.current === FROZEN_STORE_SENTINEL) snapshot.current = selector(useGameStore.getState())
  return snapshot.current
}

/** 只认当前队首，挂起在后面的战斗和组队会话不占用单人装配锁。 */
export function selectSoloCombatId(state: Pick<GameStore, 'queue'>): string | null {
  const head = state.queue.entries[0]
  if (!head || head.participation || (head.status !== 'running' && !head.expedition)) return null
  return head.expedition || head.type === 'combat' || head.executionKind === 'combat-encounter'
    || head.executionKind === 'dungeon' || head.executionKind === 'tribulation' ? head.entryId : null
}

export function selectSoloLoadoutLocked(state: Pick<GameStore, 'queue' | 'unlockedSoloLoadoutId'>): boolean {
  const id = selectSoloCombatId(state)
  return id !== null && id !== state.unlockedSoloLoadoutId
}

/**
 * 判定角色当前是否处于战斗中（与服务端 IsPlayerInCombat 严格同源，返回布尔标量，
 * 避免订阅组件随队列读条进度或斗法详情帧高频重绘）。
 */
export function selectIsPlayerInCombat(state: Pick<GameStore, 'duel' | 'queue'>): boolean {
  if (state.duel.activeDuelId) return true
  const entries = state.queue.entries
  if (entries.length === 0) return false
  const head = entries[0]
  if (
    head.expedition != null
    || head.type === 'combat'
    || head.executionKind === 'combat-encounter'
    || head.executionKind === 'dungeon'
    || head.executionKind === 'tribulation'
  ) {
    return true
  }
  for (let i = 1; i < entries.length; i++) {
    if (entries[i].expedition != null) {
      return true
    }
  }
  return false
}
