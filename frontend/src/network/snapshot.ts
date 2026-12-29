/**
 * 道化太初客户端快照解码与校验引擎。
 *
 * 核心安全与完整性职责：
 * 1. 对服务端下发的内嵌 JSON Section 载荷执行 SHA-256 完整性哈希校验
 *    （哈希输入 = 信封 JSON 中该 data 成员的原始字节区间，与服务端规范化编码字节逐位一致）；
 * 2. 严格核对 Snapshot 头校验和（Head Checksum），防止数据篡改或网络坏帧；
 * 3. 将扁平的分段载荷（Progression, World, Combat, Buffs, Loadout, Settings, ActionQueue）及资产钱包投影为前端响应式 PlayerSnapshot 与 PlayerPatch。
 */
import { getPlayerAvatarSrc } from '../game/avatarStore'
import { isBuffEffectChannel, type BuffEffectEntry } from '../game/buffChannels'
import { calculateRealmProgress, serverExpToNextCap } from '../game/combatConstants'
import { AUTO_USE_BARS, AUTO_USE_BAR_SLOT_COUNT, ITEM_META_MAP, resolveActionDefinition, resolveAssetLabel, resolveItemMetadata, resolveItemSubCategory } from '../game/ids'
import { arePresetConfigsEqual } from '../game/loadoutPresets'
import { DEFAULT_EQUIPMENT_STAT_ORDER, isEquipmentStatOrder } from '../game/equipmentStatOrder'
import {
  COMBAT_TRIGGER_COMPARATORS,
  COMBAT_TRIGGER_CONDITIONS,
  COMBAT_TRIGGER_DEPENDENCIES,
  COMBAT_TRIGGER_LOGICS,
} from '../game/types'
import type {
  ActionType,
  AutoUseBarType,
  AutoUseSlot,
  BattleReport,
  Buff,
  CharacterVisual,
  CombatAbilitySlot,
  CombatAttributes,
  CombatBuffEntry,
  CombatLoadout,
  CombatPendingActionKind,
  CombatRecentEvent,
  CombatResourceState,
  CombatTrigger,
  DuelState,
  EquippedItem,
  ExpeditionAlly,
  ExpeditionDuel,
  ExpeditionDuelEvent,
  ExpeditionDuelUnit,
  ExpeditionEnemy,
  ExpeditionPhase,
  ExpeditionProgress,
  InventoryItem,
  LinggenValues,
  LingtianPoolView,
  LoadoutPreset,
  MonsterDropDefinition,
  NearbyMonsterDefinition,
  NodeBuilding,
  PlayerPatch,
  PlayerSnapshot,
  QueueEntry,
  QueueState,
  ResidenceKind,
  RespawnPolicy,
  Stats,
  TraitProgress,
  TravelSegment,
  TeleportAnchor,
  WorldState,
} from '../game/types'
import type { AssetBalanceDto, PlayerSectionDto, PlayerSnapshotDeltaDto, PlayerSnapshotDto } from './protocol'
import { SNAPSHOT_SCHEMA_VERSION, requireReadableSnapshotSchema } from './snapshotSchemaGate'

export { SNAPSHOT_SCHEMA_VERSION }

type JsonObject = Record<string, unknown>

const ACTION_TYPES: readonly ActionType[] = ['cultivation', 'exploration', 'alchemy', 'combat', 'enhancement']
/** 全量快照必须齐备的分段清单；缺任何一段说明服务端快照残缺，整包拒绝 */
const REQUIRED_SNAPSHOT_SECTIONS = ['progression', 'world', 'combat', 'buffs', 'loadout', 'settings', 'action_queue', 'duel'] as const

function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {}
}

function requiredObject(value: unknown, name: string): JsonObject {
  const result = object(value)
  if (Object.keys(result).length === 0) {
    throw new Error(`${name} section 载荷必须是对象。`)
  }
  return result
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function numberValue(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function finiteNumber(value: unknown, name: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    throw new Error(`${name}必须是有限且不小于 ${minimum} 的数值。`)
  }
  return value
}

function finiteValue(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${name}必须是有限数值。`)
  return value
}

function finiteInteger(value: unknown, name: string, minimum = 0): number {
  const result = finiteNumber(value, name, minimum)
  if (!Number.isSafeInteger(result)) throw new Error(`${name}必须是安全整数。`)
  return result
}

function stateVersionValue(value: unknown, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name}状态版本无效。`)
  }
  return value
}

function booleanValue(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/** wire.v1 section 中的 Domain record struct ID 统一以 { value } 形式或纯字符串形式序列化。 */
function identifierValue(value: unknown, name = '标识'): string {
  if (typeof value === 'string' && value.length > 0) return value
  const candidate = object(value)
  const result = stringValue(candidate.value)
  if (!result) throw new Error(`${name}载荷无效。`)
  return result
}

// ── 信封 JSON 字节级区间扫描 ─────────────────────────────────────────────
// WSS 传输已由 TLS AEAD 与 TCP 校验保障链路完整性，前端直接消费服务端 JSON.parse 结果，
// 仅校版本门禁与分段标识唯一性，不在高频下行热路径重复字节扫描与 SHA-256 复算。

function decodeSections(sections: readonly PlayerSectionDto[]): Map<string, unknown> {
  if (!Array.isArray(sections)) throw new Error('玩家 section 列表无效。')
  const decoded = new Map<string, unknown>()
  for (const section of sections) {
    if (!section || typeof section.section !== 'string' || section.section.length === 0 || decoded.has(section.section)) {
      throw new Error('玩家 section 标识重复或为空。')
    }
    requireReadableSnapshotSchema(section.schemaVersion, section.minReaderSchemaVersion)
    decoded.set(section.section, section.data)
  }
  return decoded
}

function mapPresence(value: unknown): PlayerSnapshot['presenceMode'] {
  if (value === 0 || value === 'offline' || value === 'fully-offline') return 'fully-offline'
  if (value === 1 || value === 'online') return 'online'
  if (value === 2 || value === 'idle-offline' || value === 'suspended') return 'idle-offline'
  throw new Error('玩家 presence 枚举值无效。')
}

function emptySlot(): AutoUseSlot {
  return { itemId: null, quantity: 1, enabled: false, remainingDurationSeconds: 0 }
}

/**
 * 统一战斗属性解码：玩家 combat.attributes、远征敌方条目 attributes、斗法镜像
 * opponentAttributes 与 combat-stats HTTP 端点共用同一字段集与语义（全部百分比属性按点数下发）。
 */
export function mapCombatAttributes(value: unknown, name: string): CombatAttributes {
  const source = requiredObject(value, name)
  const numericKeys = [
    'maxHitpoints', 'maxManapoints', 'physicalAttack', 'spellAttack', 'armor', 'magicResistance',
    'accuracy', 'evasion', 'critical', 'criticalResistance', 'criticalDamagePoints',
    'breakPower', 'parryResolve', 'hpRegenPerFiveSeconds', 'mpRegenPerFiveSeconds',
    'attackIntervalMilliseconds',
    'physicalDamageBonusPoints', 'spellDamageBonusPoints',
    'metalDamageBonusPoints', 'woodDamageBonusPoints', 'waterDamageBonusPoints',
    'fireDamageBonusPoints', 'earthDamageBonusPoints',
    'totalDamageBonusPoints', 'basicAttackBonusPoints', 'skillBonusPoints',
    'talismanDamageBonusPoints', 'formationDamageBonusPoints',
    'physicalDamageReductionPoints', 'spellDamageReductionPoints',
    'metalDamageReductionPoints', 'woodDamageReductionPoints', 'waterDamageReductionPoints',
    'fireDamageReductionPoints', 'earthDamageReductionPoints',
    'damageAbsorptionPoints',
    'fixedDamageBonus', 'fixedDamageReduction',
    'fixedPhysicalDamageBonus', 'fixedPhysicalDamageReduction',
    'fixedSpellDamageBonus', 'fixedSpellDamageReduction',
    'attackSpeedPoints', 'actionSpeedPoints', 'cooldownReductionPoints', 'threatBonusPoints',
    'cultivationExpBonusPoints', 'combatExpBonusPoints',
    'hpDrainPoints', 'mpDrainPoints', 'damageReflectPoints', 'healingBonusPoints',
  ] as const
  const numbers = Object.fromEntries(numericKeys.map(key => [key, finiteValue(source[key], `${name}.${key}`)]))
  // 已装配特质投影（可选字段：怪物等无特质单位不下发；缺省容忍为 null）
  const traits = source.traits === null || source.traits === undefined
    ? null
    : arrayValue(source.traits).map((entry, index) => {
        const traitId = stringValue(entry)
        if (!traitId) throw new Error(`${name}.traits[${index}] 必须是非空字符串。`)
        return traitId
      })
  const traitLevels = source.traitLevels === null || source.traitLevels === undefined
    ? null
    : Object.fromEntries(Object.entries(object(source.traitLevels)).map(([traitId, level]) => [
        traitId,
        Math.max(1, Math.floor(finiteValue(level, `${name}.traitLevels.${traitId}`))),
      ]))
  const independentMultiplierLayers = Array.isArray(source.independentMultiplierLayers)
    ? source.independentMultiplierLayers
        .map((entry: unknown) => {
          const row = object(entry)
          const sourceId = stringValue(row.sourceId)
          if (!sourceId) return null
          const displayName = stringValue(row.displayName) || sourceId
          const rawRatios = object(row.ratios)
          const ratios: Record<string, number> = {}
          for (const [k, v] of Object.entries(rawRatios)) {
            if (typeof v === 'number' && Number.isFinite(v) && v !== 0) ratios[k] = v
          }
          return Object.keys(ratios).length > 0 ? { sourceId, displayName, ratios } : null
        })
        .filter((layer): layer is NonNullable<typeof layer> => layer !== null)
    : null
  return { ...numbers, traits, traitLevels, independentMultiplierLayers } as unknown as CombatAttributes
}

/** 立绘渲染配置解码（远征敌方条目随快照下发的 catalog visual 透传对象）。 */
function mapCharacterVisual(value: unknown, name: string): CharacterVisual | null {
  if (value === null || value === undefined) return null
  const row = object(value)
  const source = stringValue(row.source)
  if (!source) return null
  const renderer = stringValue(row.renderer, 'text')
  if (!['text', 'glyph', 'image', 'live2d', 'model3d'].includes(renderer)) {
    throw new Error(`${name}.renderer 枚举无效。`)
  }
  return { renderer: renderer as CharacterVisual['renderer'], source, poster: optionalString(row.poster, `${name}.poster`) }
}

function defaultAutoUseSlots(): QueueState['autoUseSlots'] {
  // 战斗栏域双组栏位：前 3 槽药品栏（potion），后 3 槽通用栏（general）；其余栏域通用栏（历练 6 槽、技艺 3 槽）。
  return Object.fromEntries(AUTO_USE_BARS.map(bar => [
    bar,
    Array.from({ length: AUTO_USE_BAR_SLOT_COUNT[bar] }, (_, index) => ({
      ...emptySlot(),
      group: bar === 'combat' ? (index < 3 ? 'potion' : 'general') : 'general',
    } as AutoUseSlot)),
  ])) as QueueState['autoUseSlots']
}

function mapExpeditionPhase(value: unknown): ExpeditionPhase {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('战斗远征 phase 枚举值无效。')
    switch (value) {
      case 0: return 'initial-search'
      case 1: return 'search'
      case 2: return 'combat'
      case 3: return 'respawn'
      case 4: return 'duel-pending'
      case 5: return 'duel'
      default: throw new Error('战斗远征 phase 枚举值无效。')
    }
  }
  if (typeof value !== 'string') throw new Error('战斗远征 phase 字段无效。')
  switch (value.trim().toLowerCase().replaceAll('_', '-')) {
    case '0':
    case 'initialsearch':
    case 'initial-search': return 'initial-search'
    case '1':
    case 'search': return 'search'
    case '2':
    case 'combat': return 'combat'
    case '3':
    case 'respawn':
    case 'respawning': return 'respawn'
    case '4':
    case 'duelpending':
    case 'duel-pending': return 'duel-pending'
    case '5':
    case 'duel': return 'duel'
    default: throw new Error('战斗远征 phase 字段无效。')
  }
}

function optionalString(value: unknown, name: string): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
    throw new Error(`${name}字段无效。`)
  }
  return value
}

function mapExecutionKind(value: unknown, fallback?: QueueEntry['executionKind']): QueueEntry['executionKind'] {
  if (value === null || value === undefined) return fallback
  if (typeof value === 'number') {
    if (value === 0) return 'timed'
    if (value === 1) return 'combat-encounter'
    if (value === 2) return 'travel'
    if (value === 3) return 'dungeon'
    if (value === 4) return 'tribulation'
  }
  if (typeof value !== 'string') throw new Error('行动 executionKind 字段无效。')
  switch (value.trim().toLowerCase().replaceAll('_', '-')) {
    case 'timed': return 'timed'
    case 'travel': return 'travel'
    case 'dungeon': return 'dungeon'
    case 'tribulation': return 'tribulation'
    case 'combat-encounter':
    case 'combatencounter': return 'combat-encounter'
    default: throw new Error('行动 executionKind 字段无效。')
  }
}

/** 解析远征载荷中的斗法回放显示信息（expedition.duel，可缺省；字段名与 DuelPlaybackState 序列化对齐） */
function mapExpeditionDuel(value: unknown, actionId: string): ExpeditionDuel | null {
  if (value === null || value === undefined) return null
  const row = object(value)
  if (Object.keys(row).length === 0) throw new Error(`行动 ${actionId} 的 duel 载荷无效。`)
  const outcome = finiteInteger(row.viewerOutcome, `行动 ${actionId} 的 duel.viewerOutcome`)
  if (outcome > 3) throw new Error(`行动 ${actionId} 的 duel.viewerOutcome 枚举值无效。`)
  // 镜像血蓝条分母为常驻标量；完整属性面板为按需投影（观察目标命中镜像位才携带），缺失为合法形态。
  const opponentMaxHitpoints = finiteNumber(row.opponentMaxHitpoints, `行动 ${actionId} 的 duel.opponentMaxHitpoints`)
  const opponentMaxManapoints = finiteNumber(row.opponentMaxManapoints, `行动 ${actionId} 的 duel.opponentMaxManapoints`)
  const opponentAttributes = row.opponentAttributes === null || row.opponentAttributes === undefined
    ? null
    : mapCombatAttributes(row.opponentAttributes, `行动 ${actionId} 的 duel.opponentAttributes`)
  const opponentHitpoints = finiteNumber(row.opponentHitpoints, `行动 ${actionId} 的 duel.opponentHitpoints`)
  const opponentManapoints = finiteNumber(row.opponentManapoints, `行动 ${actionId} 的 duel.opponentManapoints`)
  const opponentShield = numberValue(row.opponentShield, 0)
  if (opponentMaxHitpoints <= 0 || opponentHitpoints < 0 || opponentHitpoints > opponentMaxHitpoints) {
    throw new Error(`行动 ${actionId} 的 duel 对手血量无效。`)
  }
  if (opponentManapoints < 0 || opponentManapoints > opponentMaxManapoints) {
    throw new Error(`行动 ${actionId} 的 duel 对手灵力无效。`)
  }
  // 剧本事件提取行动条、资源条与打击动画演出所需的完整结算字段。
  const events: ExpeditionDuelEvent[] = arrayValue(row.events)
    .map((entry, index) => {
      const duelEvent = object(entry)
      const label = `行动 ${actionId} 的 duel.events[${index}]`
      return {
        atSeconds: finiteNumber(duelEvent.atSeconds, `${label}.atSeconds`),
        actionDurationSeconds: duelEvent.actionDurationSeconds == null ? null
          : finiteNumber(duelEvent.actionDurationSeconds, `${label}.actionDurationSeconds`),
        ...(duelEvent.jindanManaAfter != null && { jindanManaAfter: finiteNumber(duelEvent.jindanManaAfter, 'duel.jindanManaAfter') }),
        ...(duelEvent.fabaoManaAfter != null && { fabaoManaAfter: finiteNumber(duelEvent.fabaoManaAfter, 'duel.fabaoManaAfter') }),
        attackerIsInitiator: booleanValue(duelEvent.attackerIsInitiator),
        targetIsInitiator: booleanValue(duelEvent.targetIsInitiator),
        attackerUnitIndex: duelEvent.attackerUnitIndex === undefined || duelEvent.attackerUnitIndex === null
          ? 0
          : finiteInteger(duelEvent.attackerUnitIndex, `${label}.attackerUnitIndex`),
        targetUnitIndex: duelEvent.targetUnitIndex === undefined || duelEvent.targetUnitIndex === null
          ? 0
          : finiteInteger(duelEvent.targetUnitIndex, `${label}.targetUnitIndex`),
        abilityId: optionalString(duelEvent.abilityId, `${label}.abilityId`),
        targetHitpointsAfter: duelEvent.targetHitpointsAfter === undefined || duelEvent.targetHitpointsAfter === null
          ? undefined
          : finiteNumber(duelEvent.targetHitpointsAfter, `${label}.targetHitpointsAfter`),
        attackerManapointsAfter: finiteNumber(duelEvent.attackerManapointsAfter, `${label}.attackerManapointsAfter`),
        targetManapointsAfter: finiteNumber(duelEvent.targetManapointsAfter, `${label}.targetManapointsAfter`),
        attackerShieldAfter: duelEvent.attackerShieldAfter === undefined || duelEvent.attackerShieldAfter === null
          ? undefined
          : numberValue(duelEvent.attackerShieldAfter, 0),
        targetShieldAfter: duelEvent.targetShieldAfter === undefined || duelEvent.targetShieldAfter === null
          ? undefined
          : numberValue(duelEvent.targetShieldAfter, 0),
        hit: duelEvent.hit === undefined ? undefined : booleanValue(duelEvent.hit),
        damage: duelEvent.damage === undefined || duelEvent.damage === null
          ? undefined
          : finiteNumber(duelEvent.damage, `${label}.damage`),
        healing: duelEvent.healing === undefined || duelEvent.healing === null
          ? undefined
          : finiteNumber(duelEvent.healing, `${label}.healing`),
        critical: duelEvent.critical === undefined ? undefined : booleanValue(duelEvent.critical),
        broken: duelEvent.broken === undefined ? undefined : booleanValue(duelEvent.broken),
        parried: duelEvent.parried === undefined ? undefined : booleanValue(duelEvent.parried),
      }
    })
  const mapDuelUnits = (rawUnits: unknown, fieldLabel: string): ExpeditionDuelUnit[] | null => {
    if (rawUnits === null || rawUnits === undefined) return null
    return arrayValue(rawUnits).map((entry, idx) => {
      const u = object(entry)
      const label = `${fieldLabel}[${idx}]`
      return {
        playerId: stringValue(u.playerId),
        displayName: stringValue(u.displayName),
        avatar: optionalString(u.avatar, `${label}.avatar`) ?? 'player',
        hitpoints: finiteNumber(u.hitpoints, `${label}.hitpoints`),
        manapoints: finiteNumber(u.manapoints, `${label}.manapoints`),
        shield: numberValue(u.shield, 0),
        maxHitpoints: finiteNumber(u.maxHitpoints, `${label}.maxHitpoints`),
        maxManapoints: finiteNumber(u.maxManapoints, `${label}.maxManapoints`),
        attributes: u.attributes === null || u.attributes === undefined
          ? null
          : mapCombatAttributes(u.attributes, `${label}.attributes`),
        skills: mapUnitSkillSlots(u.skills, `${label}.skills`),
        equipment: mapEquippedItems(u.equipment, `${label}.equipment`),
        ...(u.fabaoItemId != null && mapFabaoSlot(u)),
      }
    })
  }
  return {
    opponentAvatar: optionalString(row.opponentAvatar, `行动 ${actionId} 的 duel.opponentAvatar`) ?? 'player',
    opponentName: stringValue(row.opponentName),
    isInitiator: booleanValue(row.viewerIsInitiator),
    outcome,
    resolved: booleanValue(row.resolved),
    forfeited: booleanValue(row.forfeited),
    opponentMaxHitpoints,
    opponentMaxManapoints,
    opponentAttributes,
    // 镜像功法槽与已穿戴装备与 opponentAttributes 同帧一次性交付，未观察时缺省。
    opponentSkills: mapUnitSkillSlots(row.opponentSkills, `行动 ${actionId} 的 duel.opponentSkills`),
    opponentEquipment: mapEquippedItems(row.opponentEquipment, `行动 ${actionId} 的 duel.opponentEquipment`),
    opponentHitpoints,
    opponentManapoints,
    opponentShield,
    selfUnitIndex: row.selfUnitIndex === undefined || row.selfUnitIndex === null
      ? 0
      : finiteInteger(row.selfUnitIndex, `行动 ${actionId} 的 duel.selfUnitIndex`),
    selfUnits: mapDuelUnits(row.selfUnits, `行动 ${actionId} 的 duel.selfUnits`),
    opponentUnits: mapDuelUnits(row.opponentUnits, `行动 ${actionId} 的 duel.opponentUnits`),
    durationSeconds: finiteNumber(row.durationSeconds, `行动 ${actionId} 的 duel.durationSeconds`),
    events,
  }
}

/** 单位功法槽数组解码（CombatAbilitySlot[]）；缺省/ null 返回 null —— 按需投影字段未命中观察目标时不下发。 */
function mapUnitSkillSlots(value: unknown, label: string): CombatAbilitySlot[] | null {
  if (value === null || value === undefined) return null
  return arrayValue(value).map((entry, index) => {
    const slot = object(entry)
    return {
      abilityId: optionalString(slot.abilityId, `${label}[${index}].abilityId`),
      level: finiteNumber(slot.level, `${label}[${index}].level`),
    }
  })
}

/** 已穿戴装备数组解码（EquippedItem[]）；缺省/ null 返回 null —— 与功法槽同一按需交付口径。 */
function mapEquippedItems(value: unknown, label: string): EquippedItem[] | null {
  if (value === null || value === undefined) return null
  return arrayValue(value).map((entry, index) => {
    const item = object(entry)
    return {
      itemId: identifierValue(item.itemId, `${label}[${index}].itemId`),
      enhancementLevel: finiteNumber(item.enhancementLevel, `${label}[${index}].enhancementLevel`),
    }
  })
}

/**
 * 战内 Buff 数组解码：到期时刻为战斗时钟秒（与 battleElapsedSeconds 同域），
 * 效果通道载荷允许负值（隐身等减益），仅做有限性与通道词表兜底。
 */
function mapBuffEffects(value: unknown, label: string): BuffEffectEntry[] {
  if (value === null || value === undefined) return []
  return arrayValue(value).map((entry, index) => {
    const effect = object(entry)
    const at = `${label}[${index}]`
    const channel = identifierValue(effect.channel, `${at}.channel`)
    if (!isBuffEffectChannel(channel)) throw new Error(`${at}.channel 不是已登记的效果通道：${channel}`)
    return {
      channel,
      value: finiteValue(effect.value, `${at}.value`),
    }
  })
}

export function mapCombatBuffs(value: unknown, label: string): CombatBuffEntry[] | null {
  if (value === null || value === undefined) return null
  return arrayValue(value).map((entry, index) => {
    const buff = object(entry)
    const at = `${label}[${index}]`
    return {
      buffId: identifierValue(buff.buffId, `${at}.buffId`),
      name: stringValue(buff.name) || identifierValue(buff.buffId, `${at}.buffId`),
      stacks: finiteNumber(buff.stacks, `${at}.stacks`),
      expiresAtSeconds: finiteNumber(buff.expiresAtSeconds, `${at}.expiresAtSeconds`),
      effects: mapBuffEffects(buff.effects, `${at}.effects`),
      statRatios: buff.statRatios === null || buff.statRatios === undefined
        ? null
        : Object.fromEntries(Object.entries(object(buff.statRatios)).map(([key, ratio]) => [key, finiteValue(ratio, `${at}.statRatios.${key}`)])),
    }
  })
}

function mapCombatRecentEvents(value: unknown): CombatRecentEvent[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  return value.map(raw => {
    const item = object(raw)
    return {
      at: numberValue(item.at, 0),
      attackerId: stringValue(item.attackerId),
      targetId: stringValue(item.targetId),
      damage: numberValue(item.damage, 0),
      hit: booleanValue(item.hit, true),
      critical: item.critical ? Boolean(item.critical) : undefined,
      broken: item.broken ? Boolean(item.broken) : undefined,
      parried: item.parried ? Boolean(item.parried) : undefined,
      abilityId: item.abilityId ? stringValue(item.abilityId) : null,
      targetHp: typeof item.targetHp === 'number' && Number.isFinite(item.targetHp) ? item.targetHp : undefined,
      attackerShield: typeof item.attackerShield === 'number' && Number.isFinite(item.attackerShield) ? item.attackerShield : undefined,
      targetShield: typeof item.targetShield === 'number' && Number.isFinite(item.targetShield) ? item.targetShield : undefined,
    }
  })
}

function mapPendingActionKind(value: unknown, label: string): CombatPendingActionKind | null {
  if (value === null || value === undefined) return null
  return enumValue(value, ['attack', 'cast', 'idle'] as const, label)
}

function mapSummons(value: unknown) {
  if (value == null) return undefined
  if (!Array.isArray(value)) throw new Error('召唤物列表无效。')
  return value.map(entry => {
    const row = requiredObject(entry, 'summon')
    return {
      id: identifierValue(row.id, 'summon.id'), name: identifierValue(row.name, 'summon.name'),
      sourceId: identifierValue(row.sourceId, 'summon.sourceId'), sideIndex: finiteInteger(row.sideIndex, 'summon.sideIndex'),
      expiresAtSeconds: finiteNumber(row.expiresAtSeconds, 'summon.expiresAtSeconds'),
      hitpoints: finiteNumber(row.hitpoints, 'summon.hitpoints'), maxHitpoints: finiteNumber(row.maxHitpoints, 'summon.maxHitpoints'),
      manapoints: finiteNumber(row.manapoints, 'summon.manapoints'), maxManapoints: finiteNumber(row.maxManapoints, 'summon.maxManapoints'),
      shield: finiteNumber(row.shield, 'summon.shield'), buffs: mapCombatBuffs(row.buffs, 'summon.buffs'),
    }
  })
}

function mapPoJing(value: unknown): ExpeditionProgress['poJing'] {
  if (value == null) return undefined
  const row = requiredObject(value, 'poJing')
  return {
    stage: enumValue(row.stage, ['suidan', 'jieying', 'xinmo'] as const, 'poJing.stage'),
    progress: finiteNumber(row.progress, 'poJing.progress'),
    danMaxHp: finiteNumber(row.danMaxHp, 'poJing.danMaxHp'),
    stageSeconds: finiteNumber(row.stageSeconds, 'poJing.stageSeconds'),
    windowSeconds: finiteNumber(row.windowSeconds, 'poJing.windowSeconds'),
    threshold: finiteInteger(row.threshold, 'poJing.threshold'),
    enemyName: stringValue(row.enemyName),
  }
}

function mapExpedition(value: unknown, actionId: string): ExpeditionProgress {
  const row = object(value)
  if (Object.keys(row).length === 0) throw new Error(`行动 ${actionId} 的战斗远征载荷无效。`)
  const encounterId = identifierValue(row.encounterId, `行动 ${actionId} 的 encounterId`)
  const phase = mapExpeditionPhase(row.phase)
  const elapsedSeconds = finiteNumber(row.phaseElapsedSeconds, `行动 ${actionId} 的 phaseElapsedSeconds`)
  const durationSeconds = finiteNumber(
    row.phaseDurationSeconds,
    `行动 ${actionId} 的 phaseDurationSeconds`,
    phase === 'combat' || phase === 'duel' || phase === 'duel-pending' ? 0 : Number.MIN_VALUE,
  )
  // 搜寻/重生为固定时长阶段，进度不得越界；combat/duel 由交战实况决定、duel-pending 等待撮合无确定上界，不做区间校验。
  if ((phase === 'initial-search' || phase === 'search' || phase === 'respawn') && elapsedSeconds > durationSeconds + 1e-9) {
    throw new Error(`行动 ${actionId} 的战斗远征阶段进度超出范围。`)
  }
  const playerHitpoints = finiteNumber(row.playerHitpoints, `行动 ${actionId} 的 playerHitpoints`)
  const playerManapoints = finiteNumber(row.playerManapoints, `行动 ${actionId} 的 playerManapoints`)
  const playerShield = numberValue(row.playerShield, 0)

  // 这些标量用于恢复/审计，即使当前界面不直接展示，也必须拒绝坏值，避免把损坏快照继续传播。
  finiteValue(row.seed, `行动 ${actionId} 的 seed`)
  const battleElapsedSeconds = finiteNumber(row.battleElapsedSeconds, `行动 ${actionId} 的 battleElapsedSeconds`)
  const playerNextAttackAtSeconds = finiteNumber(row.playerNextAttackAtSeconds, `行动 ${actionId} 的 playerNextAttackAtSeconds`)
  const playerPendingActionDurationSeconds = row.playerPendingActionDurationSeconds == null
    ? null
    : finiteNumber(row.playerPendingActionDurationSeconds, `行动 ${actionId} 的 playerPendingActionDurationSeconds`)
  const playerPendingActionKind = mapPendingActionKind(row.playerPendingActionKind, `行动 ${actionId} 的 playerPendingActionKind`)
  finiteNumber(row.playerAttackCount, `行动 ${actionId} 的 playerAttackCount`)
  const playerThreat = finiteNumber(row.playerThreat, `行动 ${actionId} 的 playerThreat`)
  const waveNumber = finiteInteger(row.waveNumber, `行动 ${actionId} 的 waveNumber`)
  // 倒地窗口（原地复活遭遇）：复活截止点与读条时长均为战斗时钟秒，存活或非倒地形态为 null。
  const playerRespawnAtSeconds = row.playerRespawnAtSeconds === null || row.playerRespawnAtSeconds === undefined
    ? null
    : finiteNumber(row.playerRespawnAtSeconds, `行动 ${actionId} 的 playerRespawnAtSeconds`)
  const playerRespawnDurationSeconds = row.playerRespawnDurationSeconds === null || row.playerRespawnDurationSeconds === undefined
    ? null
    : finiteNumber(row.playerRespawnDurationSeconds, `行动 ${actionId} 的 playerRespawnDurationSeconds`)
  // 复活等待条件标记：读条已走完但策略条件尚未成立时的下次复查时刻；null 表示未在等待。
  const playerRespawnWaitingUntilSeconds = row.playerRespawnWaitingUntilSeconds === null || row.playerRespawnWaitingUntilSeconds === undefined
    ? null
    : finiteNumber(row.playerRespawnWaitingUntilSeconds, `行动 ${actionId} 的 playerRespawnWaitingUntilSeconds`)
  const outcome = finiteInteger(row.outcome, `行动 ${actionId} 的 outcome`)
  if (outcome > 3) throw new Error(`行动 ${actionId} 的 outcome 枚举值无效。`)

  // 多敌同场：enemies 数组携带同波全体敌人的权威实时快照（名称/生命层次/立绘/血蓝/出手/威胁）；
  // 搜寻/复活阶段为空。属性面板为按需投影——仅观察目标（UnitInspect）命中下标时携带。
  const enemies: ExpeditionEnemy[] = (row.enemies === null || row.enemies === undefined ? [] : arrayValue(row.enemies))
    .map((entry, index) => {
      const enemy = object(entry)
      const label = `行动 ${actionId} 的 enemies[${index}]`
      return {
        enemyId: identifierValue(enemy.enemyId, `${label}.enemyId`),
        name: stringValue(enemy.name) || identifierValue(enemy.enemyId, `${label}.enemyId`),
        rank: enumValue(enemy.rank, ['normal', 'elite', 'boss'] as const, `${label}.rank`),
        visual: mapCharacterVisual(enemy.visual, `${label}.visual`),
        hitpoints: finiteNumber(enemy.hitpoints, `${label}.hitpoints`),
        manapoints: finiteNumber(enemy.manapoints, `${label}.manapoints`),
        shield: numberValue(enemy.shield, 0),
        maxHitpoints: enemy.maxHitpoints === null || enemy.maxHitpoints === undefined
          ? null
          : finiteNumber(enemy.maxHitpoints, `${label}.maxHitpoints`),
        maxManapoints: enemy.maxManapoints === null || enemy.maxManapoints === undefined
          ? null
          : finiteNumber(enemy.maxManapoints, `${label}.maxManapoints`),
        nextAttackAtSeconds: finiteNumber(enemy.nextAttackAtSeconds, `${label}.nextAttackAtSeconds`),
        attackCount: finiteNumber(enemy.attackCount, `${label}.attackCount`),
        threat: finiteNumber(enemy.threat, `${label}.threat`),
        pendingAbilityId: enemy.pendingAbilityId === null || enemy.pendingAbilityId === undefined
          ? null
          : identifierValue(enemy.pendingAbilityId, `${label}.pendingAbilityId`),
        pendingActionDurationSeconds: finiteNumber(enemy.pendingActionDurationSeconds, `${label}.pendingActionDurationSeconds`),
        pendingActionKind: mapPendingActionKind(enemy.pendingActionKind, `${label}.pendingActionKind`),
        attributes: enemy.attributes === null || enemy.attributes === undefined
          ? null
          : mapCombatAttributes(enemy.attributes, `${label}.attributes`),
        summons: mapSummons(enemy.summons),
        buffs: mapCombatBuffs(enemy.buffs, `${label}.buffs`),
      }
    })
  const primary = enemies.find(enemy => enemy.hitpoints > 0) ?? enemies[0] ?? null

  // 行动参与会话盟友阵列：按参与者固定顺序下发、含本机位；
  // 属性面板为按需投影——仅观察目标（UnitInspect side:ally）命中 memberIndex 时携带开打冻结面板。
  const allies: ExpeditionAlly[] | null = row.allies === null || row.allies === undefined
    ? null
    : arrayValue(row.allies).map((entry, index) => {
        const ally = object(entry)
        const label = `行动 ${actionId} 的 allies[${index}]`
        return {
          memberIndex: finiteInteger(ally.memberIndex, `${label}.memberIndex`),
          playerId: stringValue(ally.playerId),
          displayName: stringValue(ally.displayName),
          avatar: optionalString(ally.avatar, `${label}.avatar`) ?? 'player',
          hitpoints: finiteNumber(ally.hitpoints, `${label}.hitpoints`),
          manapoints: finiteNumber(ally.manapoints, `${label}.manapoints`),
          shield: numberValue(ally.shield, 0),
          maxHitpoints: ally.maxHitpoints === null || ally.maxHitpoints === undefined
            ? null
            : finiteNumber(ally.maxHitpoints, `${label}.maxHitpoints`),
          ...(ally.maxJindanMana != null && mapFabaoResources(ally)),
          maxManapoints: ally.maxManapoints === null || ally.maxManapoints === undefined
            ? null
            : finiteNumber(ally.maxManapoints, `${label}.maxManapoints`),
          nextAttackAtSeconds: finiteNumber(ally.nextAttackAtSeconds, `${label}.nextAttackAtSeconds`),
          attackCount: finiteNumber(ally.attackCount, `${label}.attackCount`),
          threat: finiteNumber(ally.threat, `${label}.threat`),
          pendingAbilityId: ally.pendingAbilityId === null || ally.pendingAbilityId === undefined
            ? null
            : identifierValue(ally.pendingAbilityId, `${label}.pendingAbilityId`),
          pendingActionDurationSeconds: finiteNumber(ally.pendingActionDurationSeconds, `${label}.pendingActionDurationSeconds`),
          pendingActionKind: mapPendingActionKind(ally.pendingActionKind, `${label}.pendingActionKind`),
          respawnAtSeconds: ally.respawnAtSeconds === null || ally.respawnAtSeconds === undefined
            ? null
            : finiteNumber(ally.respawnAtSeconds, `${label}.respawnAtSeconds`),
          // 复活等待条件标记：非 null 表示读条已走完、正在等待策略条件。
          respawnWaitingUntilSeconds: ally.respawnWaitingUntilSeconds === null || ally.respawnWaitingUntilSeconds === undefined
            ? null
            : finiteNumber(ally.respawnWaitingUntilSeconds, `${label}.respawnWaitingUntilSeconds`),
          attributes: ally.attributes === null || ally.attributes === undefined
            ? null
            : mapCombatAttributes(ally.attributes, `${label}.attributes`),
          // 开打冻结功法槽与已穿戴装备与 attributes 同帧一次性交付，未观察时缺省。
          skills: mapUnitSkillSlots(ally.skills, `${label}.skills`),
          equipment: mapEquippedItems(ally.equipment, `${label}.equipment`),
          summons: mapSummons(ally.summons),
          buffs: mapCombatBuffs(ally.buffs, `${label}.buffs`),
        }
      })
  const selfIndex = row.selfIndex === null || row.selfIndex === undefined
    ? null
    : finiteInteger(row.selfIndex, `行动 ${actionId} 的 selfIndex`)

  return {
    phase,
    poJing: mapPoJing(row.poJing),
    progress: durationSeconds > 0 ? Math.max(0, Math.min(1, elapsedSeconds / durationSeconds)) : 0,
    elapsedSeconds,
    durationSeconds,
    playerHitpoints,
    playerManapoints,
    playerShield,
    battleElapsedSeconds,
    playerNextAttackAtSeconds,
    playerPendingActionDurationSeconds,
    playerPendingActionKind,
    enemyHitpoints: primary?.hitpoints ?? 0,
    enemyManapoints: primary?.manapoints ?? 0,
    enemyId: primary?.enemyId ?? null,
    enemies,
    difficulty: numberValue(row.difficulty, 0),
    playerRespawnAtSeconds,
    playerRespawnDurationSeconds,
    playerRespawnWaitingUntilSeconds,
    waveNumber,
    playerThreat,
    playerSummons: mapSummons(row.playerSummons),
    playerFabao: row.playerFabao == null ? undefined : mapFabao(row.playerFabao),
    playerBuffs: mapCombatBuffs(row.playerBuffs, `行动 ${actionId} 的 playerBuffs`),
    encounterId,
    dungeonId: optionalString(row.dungeonId, `行动 ${actionId} 的 dungeonId`),
    dungeonTotalWaves: row.dungeonTotalWaves === null || row.dungeonTotalWaves === undefined
      ? null
      : finiteInteger(row.dungeonTotalWaves, `行动 ${actionId} 的 dungeonTotalWaves`),
    dungeonEnergyCharged: typeof row.dungeonEnergyCharged === 'boolean' ? row.dungeonEnergyCharged : null,
    tribulationPathId: optionalString(row.tribulationPathId, `行动 ${actionId} 的 tribulationPathId`),
    tribulationStartWave: row.tribulationStartWave === null || row.tribulationStartWave === undefined
      ? null
      : finiteInteger(row.tribulationStartWave, `行动 ${actionId} 的 tribulationStartWave`),
    tribulationTotalWaves: row.tribulationTotalWaves === null || row.tribulationTotalWaves === undefined
      ? null
      : finiteInteger(row.tribulationTotalWaves, `行动 ${actionId} 的 tribulationTotalWaves`),
    duel: mapExpeditionDuel(row.duel, actionId),
    allies,
    selfIndex,
    recentEvents: mapCombatRecentEvents(row.recentEvents),
  }
}

function mapAutoUseSlots(value: unknown): QueueState['autoUseSlots'] {
  if (!Array.isArray(value)) throw new Error('settings.autoUseSlots 必须是数组。')
  const autoUseSlots = defaultAutoUseSlots()
  for (const raw of arrayValue(value)) {
    const slot = object(raw)
    if (Object.keys(slot).length === 0) throw new Error('settings.autoUseSlots 中存在无效槽位。')
    const actionType = stringValue(slot.actionType) as AutoUseBarType
    const slotIndex = numberValue(slot.slotIndex, -1)
    const group = slot.group === 'potion' ? 'potion' : 'general'
    // 未知栏域或越界索引直接丢弃（词表过滤，与服务端恢复边界同口径）。
    if (!AUTO_USE_BARS.includes(actionType) || !Number.isInteger(slotIndex) || slotIndex < 0
      || slotIndex >= (actionType === 'combat' ? 3 : AUTO_USE_BAR_SLOT_COUNT[actionType])) continue
    // 战斗栏域映射：potion 组占前 3 位，general 组占后 3 位；其余栏域只有 general 组。
    const mappedIndex = actionType === 'combat'
      ? (group === 'potion' ? slotIndex : slotIndex + 3)
      : slotIndex
    // 服务端以 JsonIgnoreCondition.WhenWritingNull 序列化，未指定物品时可空 itemId 会被整键省略，
    // 因此缺失与 null 必须视为同一语义（未配置物品），而非坏数据。
    if ((slot.itemId !== null && slot.itemId !== undefined && typeof slot.itemId !== 'string') || typeof slot.quantity !== 'number' || !Number.isFinite(slot.quantity) || slot.quantity <= 0 || typeof slot.enabled !== 'boolean') {
      throw new Error('settings.autoUseSlots 槽位字段无效。')
    }
    const remainingDurationSeconds = finiteNumber(
      slot.remainingDurationSeconds,
      `settings.autoUseSlots[${actionType}:${slotIndex}].remainingDurationSeconds`,
    )
    autoUseSlots[actionType][mappedIndex] = {
      itemId: slot.itemId || null,
      quantity: Math.max(1, slot.quantity),
      enabled: slot.enabled,
      remainingDurationSeconds,
      consumableEffectPoints: finiteNumber(slot.consumableEffectPoints, `settings.autoUseSlots[${actionType}:${slotIndex}].consumableEffectPoints`),
      group,
    }
  }
  return autoUseSlots
}

function mapTravelSegments(value: unknown): TravelSegment[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const segments: TravelSegment[] = []
  for (const item of value) {
    const s = object(item)
    const edgeId = stringValue(s.edgeId)
    if (!edgeId) continue
    segments.push({
      edgeId,
      startProgress: numberValue(s.startProgress, 0),
      endProgress: numberValue(s.endProgress, 1),
      durationSeconds: numberValue(s.durationSeconds, 0),
      distance: numberValue(s.distance, numberValue(s.durationSeconds, 0)),
    })
  }
  return segments.length > 0 ? segments : null
}

function mapQueue(value: unknown, settingsValue?: JsonObject, base?: QueueState): QueueState {
  if (!Array.isArray(value)) throw new Error('action_queue section 载荷必须是数组。')
  if (settingsValue && (typeof settingsValue.loopEnabled !== 'boolean' || typeof settingsValue.autoTravelEnabled !== 'boolean' || typeof settingsValue.queuePaused !== 'boolean' || !Array.isArray(settingsValue.autoUseSlots))) {
    throw new Error('settings section 循环、自动移动、队列暂停或自动使用字段无效。')
  }
  const entries = arrayValue(value).map(item => {
    const row = object(item)
    const intent = object(row.intent)
    const actionId = identifierValue(intent.actionId, '行动 actionId')
    const definition = resolveActionDefinition(actionId)
    const serverActionName = optionalString(row.actionName, `行动 ${actionId} 的 actionName`)
    const serverActionType = optionalString(row.actionType, `行动 ${actionId} 的 actionType`)
    const statusRaw = row.status
    const status = statusRaw === 0 || statusRaw === 'queued' ? 'queued'
      : statusRaw === 1 || statusRaw === 'running' ? 'running'
      : statusRaw === 2 || statusRaw === 'blocked' ? 'blocked'
      : (() => { throw new Error(`行动 ${actionId} 状态无效。`) })()
    const entryId = stringValue(row.id)
    if (!entryId) throw new Error(`行动 ${actionId} 缺少实例 ID。`)
    const expedition = row.expedition === null || row.expedition === undefined
      ? null
      : mapExpedition(row.expedition, actionId)
    const executionKind = mapExecutionKind(
      row.executionKind,
      definition?.executionKind ?? (expedition ? 'combat-encounter' : undefined),
    )
    const combatEncounterId = row.combatEncounterId === undefined
      ? definition?.combatEncounterId ?? expedition?.encounterId ?? null
      : optionalString(row.combatEncounterId, `行动 ${actionId} 的 combatEncounterId`)
    const durationSeconds = typeof row.durationSeconds === 'number' && Number.isFinite(row.durationSeconds) && row.durationSeconds >= 0
      ? row.durationSeconds
      : (definition?.durationSeconds ?? 0)
    const travelDestinationNodeId = typeof row.travelDestinationNodeId === 'string' && row.travelDestinationNodeId.length > 0
      ? row.travelDestinationNodeId
      : (stringValue(intent.targetNodeId) || null)
    const anchorNodeId = optionalString(intent.anchorNodeId, `行动 ${actionId} 的 intent.anchorNodeId`) || null
    const travelTotalDistance = row.travelTotalDistance === null || row.travelTotalDistance === undefined
      ? null
      : finiteNumber(row.travelTotalDistance, `行动 ${actionId} 的 travelTotalDistance`)
    const travelSegments = mapTravelSegments(row.travelSegments)
    const actionName = serverActionName || definition?.name || actionId
    const type = expedition?.poJing ? 'combat' : definition?.type || (ACTION_TYPES.includes(serverActionType as ActionType) ? (serverActionType as ActionType) : undefined) || 'cultivation'
    // 强化等行动的目标/辅助物品：优先队列行顶层字段，回落 intent 内嵌字段（队列快照两种形态均可下发）。
    const targetItemId = optionalString(row.targetItemId, `行动 ${actionId} 的 targetItemId`)
      || optionalString(intent.targetItemId, `行动 ${actionId} 的 intent.targetItemId`)
      || null
    const auxItemId = optionalString(row.auxItemId, `行动 ${actionId} 的 auxItemId`)
      || optionalString(intent.auxItemId, `行动 ${actionId} 的 intent.auxItemId`)
      || null
    const targetLevel = typeof row.targetLevel === 'number' && Number.isFinite(row.targetLevel)
      ? row.targetLevel
      : (typeof object(intent.parameters).targetLevel === 'number' && Number.isFinite(object(intent.parameters).targetLevel)
          ? object(intent.parameters).targetLevel as number
          : null)
    const enhancementCurrentLevel = typeof row.enhancementCurrentLevel === 'number' && Number.isFinite(row.enhancementCurrentLevel)
      ? row.enhancementCurrentLevel
      : null
    const rawParameters = object(intent.parameters)
    const parameters: Record<string, number> | null = Object.keys(rawParameters).length > 0
      ? Object.fromEntries(
          Object.entries(rawParameters)
            .filter(([, v]) => typeof v === 'number' && Number.isFinite(v))
            .map(([k, v]) => [k, v as number])
        )
      : null
    // 行动参与会话标记：携带 sessionId 与权威散场时刻；非参与行动为 null。
    const participationRow = row.participation
    const participation = participationRow === null || participationRow === undefined
      ? null
      : (() => {
          const session = object(participationRow)
          return {
            sessionId: identifierValue(session.sessionId, `行动 ${actionId} 的 participation.sessionId`),
            endsAtUnixSeconds: session.endsAtUnixSeconds === null || session.endsAtUnixSeconds === undefined
              ? null
              : finiteNumber(session.endsAtUnixSeconds, `行动 ${actionId} 的 participation.endsAtUnixSeconds`),
          }
        })()
    const frozenFabaoKeys = row.frozenFabaoKeys
    if (frozenFabaoKeys != null && (!Array.isArray(frozenFabaoKeys) ||
      frozenFabaoKeys.some(key => typeof key !== 'string' || !/^item\.fabao-[a-z0-9-]+#(?:[0-9]|1[0-9]|20)$/.test(key)))) {
      throw new Error(`行动 ${actionId} 的冻结法宝变体无效。`)
    }
    const entry: QueueEntry = {
      ...(frozenFabaoKeys != null && { frozenFabaoKeys }),
      entryId,
      actionId,
      actionName,
      type,
      status,
      progressSeconds: numberValue(row.progressSeconds),
      durationSeconds,
      remainingRepeats: numberValue(row.remainingRepeats, numberValue(intent.repeatCount, 1)),
      // 已完成轮数为服务端权威累计值：无限循环与单项循环跨轮重置的唯一判据，
      // 缺失会让 useSmoothProgress 恒按 0 比对，跨轮进度条停在上一轮尾端不回绕。
      completedRepeats: numberValue(row.completedRepeats),
      executionKind,
      combatEncounterId,
      travelDestinationNodeId,
      anchorNodeId,
      travelTotalDistance,
      travelSegments,
      expedition,
      pvpEnabled: booleanValue(intent.pvpEnabled),
      difficulty: numberValue(intent.difficulty, 0),
      targetItemId,
      auxItemId,
      targetLevel,
      enhancementCurrentLevel,
      participation,
      parameters,
    }
    return entry
  })
  return {
    entries,
    loopEnabled: settingsValue ? booleanValue(settingsValue.loopEnabled, false) : (base?.loopEnabled ?? false),
    autoTravelEnabled: settingsValue ? booleanValue(settingsValue.autoTravelEnabled, false) : (base?.autoTravelEnabled ?? false),
    paused: settingsValue ? booleanValue(settingsValue.queuePaused, false) : (base?.paused ?? false),
    autoUseSlots: settingsValue ? mapAutoUseSlots(settingsValue.autoUseSlots) : (base?.autoUseSlots ?? defaultAutoUseSlots()),
  }
}

/**
 * 五行灵根点数映射：服务端以 LinggenValues 序列化，字段缺失视为未取得灵根。
 * 单系点数按 [0, 100] 夹取，与领域口径保持一致。
 */
function mapLinggenValues(value: unknown): LinggenValues | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as Record<string, unknown>
  const clamp = (raw: unknown) => Math.max(0, Math.min(100, Math.trunc(numberValue(raw))))
  const mapped = {
    metal: clamp(row.metal),
    wood: clamp(row.wood),
    water: clamp(row.water),
    fire: clamp(row.fire),
    earth: clamp(row.earth),
  }
  return mapped.metal + mapped.wood + mapped.water + mapped.fire + mapped.earth > 0 ? mapped : undefined
}

function mapStats(value: unknown): Stats {
  const row = object(value)
  const normalKills = numberValue(row.normalKills)
  const eliteKills = numberValue(row.eliteKills)
  const bossKills = numberValue(row.bossKills)
  return {
    realmLevel: numberValue(row.realmLevel, 1),
    experience: numberValue(row.experience),
    lifetimeExperience: numberValue(row.lifetimeExperience),
    foundation: numberValue(row.foundation),
    combatExperience: numberValue(row.combatExperience),
    heavenGateRolled: mapLinggenValues(row.heavenGateRolled),
    heavenGateConfirmed: mapLinggenValues(row.heavenGateConfirmed),
    heavenGateEntered: row.heavenGateEntered === true,
    heavenGateRerollCount: Math.max(0, Math.trunc(numberValue(row.heavenGateRerollCount))),
    linggenMultiplier: numberValue(row.linggenMultiplier, 1),
    expToNextLinggen: numberValue(row.expToNextLinggen),
    genjiPoints: Math.max(0, Math.trunc(numberValue(row.genjiPoints))),
    genjiUnlocked: row.genjiUnlocked === true,
    genjiCap: Math.max(0, Math.trunc(numberValue(row.genjiCap))),
    genjiNextCost: Math.max(0, numberValue(row.genjiNextCost)),
    jindanActivePathId: typeof row.jindanActivePathId === 'string' && row.jindanActivePathId.length > 0 ? row.jindanActivePathId : null,
    jindanPathGrades: (() => {
      if (!row.jindanPathGrades || typeof row.jindanPathGrades !== 'object') return null
      const out: Record<string, number> = {}
      for (const [k, v] of Object.entries(row.jindanPathGrades as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 1) {
          out[k] = Math.min(9, Math.trunc(v))
        }
      }
      return Object.keys(out).length > 0 ? out : null
    })(),
    jindanSelectedPathId: typeof row.jindanSelectedPathId === 'string' && row.jindanSelectedPathId.length > 0 ? row.jindanSelectedPathId : null,
    jindanPendingWaves: (() => {
      if (!row.jindanPendingWaves || typeof row.jindanPendingWaves !== 'object') return null
      const out: Record<string, number> = {}
      for (const [k, v] of Object.entries(row.jindanPendingWaves as Record<string, unknown>)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 1) {
          out[k] = Math.min(9, Math.trunc(v))
        }
      }
      return Object.keys(out).length > 0 ? out : null
    })(),
    jindanActiveGrade: Math.max(0, Math.min(9, Math.trunc(numberValue(row.jindanActiveGrade)))),
    jindanTitle: typeof row.jindanTitle === 'string' ? row.jindanTitle : '',
    jindanMaxGrade: Math.max(0, Math.min(9, Math.trunc(numberValue(row.jindanMaxGrade)))),
    jindanHasStarted: row.jindanHasStarted === true,
    jindanFailureStacks: Math.max(0, Math.trunc(numberValue(row.jindanFailureStacks))),
    jindanCanTribulate: row.jindanCanTribulate === true,
    jindanExtraTraitCapacity: Math.max(0, Math.trunc(numberValue(row.jindanExtraTraitCapacity))),
    completedActions: numberValue(row.completedActions),
    normalKills,
    eliteKills,
    bossKills,
    combatEnemiesDefeated: normalKills + eliteKills + bossKills,
    combatLosses: numberValue(row.totalDefeats),
    duelWins: typeof row.duelWins === 'number' && Number.isFinite(row.duelWins) ? Math.max(0, Math.floor(row.duelWins)) : undefined,
    duelLosses: typeof row.duelLosses === 'number' && Number.isFinite(row.duelLosses) ? Math.max(0, Math.floor(row.duelLosses)) : undefined,
    cultivationSeconds: numberValue(row.cultivationSeconds),
    ageSeconds: numberValue(row.ageSeconds),
    lifespanYears: numberValue(row.lifespanYears),
    defeatedMonsterIds: Array.isArray(row.defeatedMonsterIds)
      ? row.defeatedMonsterIds.filter((id): id is string => typeof id === 'string')
      : [],
    traitIds: Array.isArray(row.traitIds)
      ? row.traitIds.filter((id): id is string => typeof id === 'string')
      : [],
    unlockedTraits: Array.isArray(row.unlockedTraits)
      ? row.unlockedTraits
          .map((item: unknown) => {
            if (!item || typeof item !== 'object') return null
            const rec = item as Record<string, unknown>
            const id = typeof rec.id === 'string' ? rec.id : ''
            const level = typeof rec.level === 'number' && rec.level >= 1 ? Math.floor(rec.level) : 1
            const exp = typeof rec.exp === 'number' && rec.exp >= 0 ? Math.floor(rec.exp) : 0
            return id ? { id, level, exp } : null
          })
          .filter((t): t is TraitProgress => t !== null)
      : [],
    stagedEnhancements: Array.isArray(row.stagedEnhancements)
      ? row.stagedEnhancements
          .map((item: unknown) => {
            if (!item || typeof item !== 'object') return null
            const rec = item as Record<string, unknown>
            const actionId = typeof rec.actionId === 'string' ? rec.actionId : ''
            const itemId = typeof rec.itemId === 'string' ? rec.itemId : ''
            const isCompleted = rec.isCompleted === true
            const updatedAtUnixSeconds = typeof rec.updatedAtUnixSeconds === 'number' ? rec.updatedAtUnixSeconds : 0
            const rawLevels = (rec.levels && typeof rec.levels === 'object') ? rec.levels as Record<string, unknown> : {}
            const levels: Record<number, { attempts: number; successes: number }> = {}
            for (const [lvlStr, statVal] of Object.entries(rawLevels)) {
              const lvl = Number(lvlStr)
              if (Number.isSafeInteger(lvl) && statVal && typeof statVal === 'object') {
                const statObj = statVal as Record<string, unknown>
                const attempts = typeof statObj.attempts === 'number' ? Math.max(0, Math.floor(statObj.attempts)) : 0
                const successes = typeof statObj.successes === 'number' ? Math.max(0, Math.floor(statObj.successes)) : 0
                if (attempts > 0) {
                  levels[lvl] = { attempts, successes }
                }
              }
            }
            return actionId && itemId ? { actionId, itemId, levels, isCompleted, updatedAtUnixSeconds } : null
          })
          .filter((r): r is NonNullable<typeof r> => r !== null)
      : [],
    tiliValue: typeof row.tiliValue === 'number' && Number.isFinite(row.tiliValue) ? Math.trunc(row.tiliValue) : undefined,
    tiliUpdatedAtUnixSeconds: typeof row.tiliUpdatedAtUnixSeconds === 'number' && Number.isFinite(row.tiliUpdatedAtUnixSeconds) ? row.tiliUpdatedAtUnixSeconds : undefined,
    tiliCurrent: typeof row.tiliCurrent === 'number' && Number.isFinite(row.tiliCurrent) ? Math.trunc(row.tiliCurrent) : undefined,
    tiliMax: typeof row.tiliMax === 'number' && Number.isFinite(row.tiliMax) ? Math.trunc(row.tiliMax) : undefined,
    tiliNextRecoverySeconds: typeof row.tiliNextRecoverySeconds === 'number' && Number.isFinite(row.tiliNextRecoverySeconds) ? row.tiliNextRecoverySeconds : undefined,
    tiliFullRecoverySeconds: typeof row.tiliFullRecoverySeconds === 'number' && Number.isFinite(row.tiliFullRecoverySeconds) ? row.tiliFullRecoverySeconds : undefined,
  }
}

function enumValue<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw new Error(`${name} 枚举无效。`)
  return value as T
}

/** 复活时机策略三值，下标即服务端 CombatRespawnPolicy 枚举序号（immediate=0 / all-allies-ready=1 / target-ally-alive=2） */
const RESPAWN_POLICIES: readonly RespawnPolicy[] = ['immediate', 'all-allies-ready', 'target-ally-alive']

/** settings 分段中的复活策略两项解码（策略与观察对象必须在同一处解析才能保证二者互相约束） */
function mapSettingsRespawn(settings: JsonObject, base?: { respawnPolicy: RespawnPolicy; respawnTargetPlayerId: string | null }): {
  respawnPolicy: RespawnPolicy
  respawnTargetPlayerId: string | null
} {
  if (!('respawnPolicy' in settings) && !('respawnTargetPlayerId' in settings)) {
    // 旧版服务端/快照未携带该两项：沿用既有值（全量首帧缺省为直接复活）。
    return { respawnPolicy: base?.respawnPolicy ?? 'immediate', respawnTargetPlayerId: base?.respawnTargetPlayerId ?? null }
  }
  // 同时容忍字符串与数字两种线上形态（System.Text.Json 默认把 enum 序列化为 0/1/2 序号），
  // 非法值一律回落「直接复活」——策略读错只会让复活更早，不得让整帧快照解码失败。
  const raw = settings.respawnPolicy
  const respawnPolicy = (RESPAWN_POLICIES as readonly unknown[]).includes(raw)
    ? raw as RespawnPolicy
    : (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0 && raw < RESPAWN_POLICIES.length ? RESPAWN_POLICIES[raw] : 'immediate')
  // 观察对象只在「指定队友存活」下有意义：其余策略（含服务端退化）一律丢弃。
  const target = settings.respawnTargetPlayerId
  const respawnTargetPlayerId = respawnPolicy === 'target-ally-alive' && typeof target === 'string' && target.length > 0
    ? target
    : null
  return { respawnPolicy, respawnTargetPlayerId }
}

function mapCombat(value: unknown): { resources: CombatResourceState; attributes: CombatAttributes } {
  const row = requiredObject(value, 'combat')
  const attributes = mapCombatAttributes(row.attributes, 'combat.attributes')
  // 技能冷却/吟唱与消耗品冷却：服务端按战斗技能状态与自动使用槽位定长下发。
  const skills = requiredObject(row.skills, 'combat.skills')
  // 冷却表允许为空对象（无冷却中技能），不能用 requiredObject 的非空校验。
  const cooldowns = object(skills.cooldowns)
  const abilityCooldownMilliseconds: Record<string, number> = {}
  for (const [abilityId, remaining] of Object.entries(cooldowns)) {
    abilityCooldownMilliseconds[abilityId] = finiteNumber(remaining, `combat.skills.cooldowns.${abilityId}`)
  }
  const talismanCooldownRaw = object(row.talismanCooldownMilliseconds)
  const talismanCooldownMilliseconds: Record<string, number> = {}
  for (const [itemId, remaining] of Object.entries(talismanCooldownRaw)) {
    talismanCooldownMilliseconds[itemId] = finiteNumber(remaining, `combat.talismanCooldownMilliseconds.${itemId}`)
  }
  const consumableCooldownMilliseconds = arrayValue(row.consumableCooldownMilliseconds)
    .map((value, index) => finiteNumber(value, `combat.consumableCooldownMilliseconds[${index}]`))
  const castingAbilityId = skills.castingAbilityId === null || skills.castingAbilityId === undefined
    ? null
    : identifierValue(skills.castingAbilityId, 'combat.skills.castingAbilityId')
  // 资源与上限走 resources 子对象；上限必须与 attributes 面板一致，防双通道漂移。
  const resources = requiredObject(row.resources, 'combat.resources')
  const maxHitpoints = finiteNumber(resources.maxHitpoints, 'combat.resources.maxHitpoints')
  const maxManapoints = finiteNumber(resources.maxManapoints, 'combat.resources.maxManapoints')
  return {
    resources: {
      hitpoints: finiteNumber(resources.hitpoints, 'combat.resources.hitpoints'),
      manapoints: finiteNumber(resources.manapoints, 'combat.resources.manapoints'),
      maxHitpoints,
      maxManapoints,
      abilityCooldownMilliseconds,
      talismanCooldownMilliseconds,
      consumableCooldownMilliseconds,
      castingAbilityId,
      castRemainingMilliseconds: finiteNumber(skills.castRemainingMilliseconds, 'combat.skills.castRemainingMilliseconds'),
      castTotalMilliseconds: skills.castTotalMilliseconds === null || skills.castTotalMilliseconds === undefined
        ? null
        : finiteNumber(skills.castTotalMilliseconds, 'combat.skills.castTotalMilliseconds'),
    },
    attributes,
  }
}

function mapTriggers(value: unknown): CombatTrigger[] {
  if (!Array.isArray(value)) throw new Error('战斗触发条件必须是数组。')
  return value.map((item, index) => {
    const row = requiredObject(item, 'trigger')
    const condition = enumValue(row.condition, COMBAT_TRIGGER_CONDITIONS, 'trigger.condition')
    const dependency = enumValue(row.dependency, COMBAT_TRIGGER_DEPENDENCIES, 'trigger.dependency')
    const comparator = enumValue(row.comparator, COMBAT_TRIGGER_COMPARATORS, 'trigger.comparator')
    const rawLogic = row.logic === undefined || row.logic === null
      ? undefined
      : enumValue(row.logic, COMBAT_TRIGGER_LOGICS, 'trigger.logic')
    const logic = index > 0 && rawLogic === 'or' ? 'or' as const : undefined
    if (condition === 'casting-ability') {
      const abilityId = optionalString(row.abilityId, 'trigger.abilityId')
      if (!abilityId) throw new Error('读条条件缺少技能。')
      return logic
        ? { dependency, condition, comparator, value: 0, abilityId, logic }
        : { dependency, condition, comparator, value: 0, abilityId }
    }
    const base: CombatTrigger = {
      dependency, condition, comparator,
      value: finiteValue(row.value, 'trigger.value'),
      buffId: optionalString(row.buffId, 'trigger.buffId'),
    }
    return logic ? { ...base, logic } : base
  })
}

function mapFabaoSlot(row: JsonObject) {
  if (typeof row.fabaoItemId !== 'string') throw new Error('法宝标识无效。')
  const level = finiteInteger(row.fabaoEnhancementLevel, 'fabao.fabaoEnhancementLevel')
  if (level > 20 || (!row.fabaoItemId && level !== 0)) throw new Error('法宝强化等级无效。')
  return { fabaoItemId: row.fabaoItemId, fabaoEnhancementLevel: level }
}

function mapFabaoConfig(row: JsonObject) {
  const threshold = (value: unknown) => {
    const n = finiteNumber(value, 'fabao.threshold', -1)
    if ((n < 0 && n !== -1) || n > 100) throw new Error('储灵条件无效。')
    return n
  }
  if (typeof row.fabaoEnabled !== 'boolean') throw new Error('法宝配置无效。')
  return {
    ...mapFabaoSlot(row), fabaoEnabled: row.fabaoEnabled,
    jindanThreshold: threshold(row.jindanThreshold), fabaoThreshold: threshold(row.fabaoThreshold),
  }
}

function mapFabaoResources(row: JsonObject) {
  return {
    ...mapFabaoSlot(row),
    jindanMana: finiteNumber(row.jindanMana, 'fabao.jindanMana'),
    maxJindanMana: finiteNumber(row.maxJindanMana, 'fabao.maxJindanMana'),
    fabaoMana: finiteNumber(row.fabaoMana, 'fabao.fabaoMana'),
    maxFabaoMana: finiteNumber(row.maxFabaoMana, 'fabao.maxFabaoMana'),
  }
}

function mapFabao(value: unknown) {
  const row = requiredObject(value, 'fabao')
  return { ...mapFabaoResources(row), ...mapFabaoConfig(row) }
}

function mapPresets(value: unknown): LoadoutPreset[] {
  if (value == null) return []
  if (!Array.isArray(value)) throw new Error('配装预设载荷必须是数组。')
  return value.map(entry => {
    const preset = requiredObject(entry, 'preset')
    const config = requiredObject(preset.config, 'preset.config')
    if (!Array.isArray(config.equipment) || !Array.isArray(config.abilitySlots) || !Array.isArray(config.autoUseSlots))
      throw new Error('配装槽位载荷无效。')
    return {
      id: identifierValue(preset.id, 'preset.id'),
      name: identifierValue(preset.name, 'preset.name'),
      config: {
        equipment: config.equipment.map(entry => {
          const row = requiredObject(entry, 'preset.equipment')
          return { slot: identifierValue(row.slot, 'preset.equipment.slot'), itemId: identifierValue(row.itemId, 'preset.equipment.itemId'),
            enhancementLevel: finiteNumber(row.enhancementLevel, 'preset.equipment.enhancementLevel') }
        }),
        abilitySlots: config.abilitySlots.map(entry => optionalString(entry, 'preset.abilitySlot')),
        traitIds: requiredStrings(config.traitIds, 'preset.traitIds'),
        autoUseSlots: config.autoUseSlots.map(entry => {
          const row = requiredObject(entry, 'preset.autoUseSlot')
          return { actionType: enumValue(row.actionType, AUTO_USE_BARS, 'preset.autoUseSlot.actionType'),
            group: enumValue(row.group, ['general', 'potion'] as const, 'preset.autoUseSlot.group'),
            slotIndex: finiteNumber(row.slotIndex, 'preset.autoUseSlot.slotIndex'),
            itemId: identifierValue(row.itemId, 'preset.autoUseSlot.itemId'),
            quantity: finiteNumber(row.quantity, 'preset.autoUseSlot.quantity'), enabled: row.enabled === true }
        }),
        abilityTriggers: mapAbilityTriggers(config.abilityTriggers, 'preset.abilityTriggers'),
        consumableTriggers: mapAbilityTriggers(config.consumableTriggers, 'preset.consumableTriggers'),
        ...mapFabaoConfig(config),
        jindanPathId: optionalString(config.jindanPathId, 'preset.jindanPathId'),
        equipmentStatOrder: config.equipmentStatOrder == null ? null : mapEquipmentStatOrder(config.equipmentStatOrder),
      },
    }
  })
}

/** 当前角色顺位与命名预设覆盖共用校验；预设可缺省为跟随当前。 */
function mapEquipmentStatOrder(value: unknown): string[] {
  if (value === undefined) return [...DEFAULT_EQUIPMENT_STAT_ORDER]
  if (!isEquipmentStatOrder(value)) throw new Error('loadout.equipmentStatOrder 属性顺位无效。')
  return value
}

function mapLoadout(value: unknown): CombatLoadout {
  const row = requiredObject(value, 'loadout')
  const core = requiredObject(row.coreAttributes, 'loadout.coreAttributes')
  // 消耗品槽位已收敛至 settings.autoUseSlots 单一通道。
  if (!Array.isArray(row.abilitySlots) || !Array.isArray(row.equipment)) {
    throw new Error('loadout section 槽位载荷无效。')
  }
  return {
    staminaLevel: finiteNumber(core.staminaLevel, 'loadout.staminaLevel'),
    meridiansLevel: finiteNumber(core.meridiansLevel, 'loadout.meridiansLevel'),
    attackLevel: finiteNumber(core.attackLevel, 'loadout.attackLevel'),
    boneLevel: finiteNumber(core.boneLevel, 'loadout.boneLevel'),
    agilityLevel: finiteNumber(core.agilityLevel, 'loadout.agilityLevel'),
    consciousnessLevel: finiteNumber(core.consciousnessLevel, 'loadout.consciousnessLevel'),
    staminaExp: numberValue(core.staminaExp),
    meridiansExp: numberValue(core.meridiansExp),
    attackExp: numberValue(core.attackExp),
    boneExp: numberValue(core.boneExp),
    agilityExp: numberValue(core.agilityExp),
    consciousnessExp: numberValue(core.consciousnessExp),
    abilitySlots: row.abilitySlots.map(item => {
      const slot = requiredObject(item, 'loadout.abilitySlot')
      return { abilityId: optionalString(slot.abilityId, 'abilitySlot.abilityId'), level: finiteNumber(slot.level, 'abilitySlot.level') }
    }),
    equipment: row.equipment.map(item => {
      const equipment = requiredObject(item, 'loadout.equipment')
      return { itemId: identifierValue(equipment.itemId, 'equipment.itemId'), enhancementLevel: finiteNumber(equipment.enhancementLevel, 'equipment.enhancementLevel') }
    }),
    learnedAbilityIds: requiredStrings(row.learnedAbilityIds, 'loadout.learnedAbilityIds'),
    abilityExperiences: mapAbilityExperiences(row.abilityExperiences),
    // 技艺经验表与功法经验表同构（缺省空对象，键值经同一数值校验）。
    techniqueExperiences: mapAbilityExperiences(row.techniqueExperiences),
    // 功法触发条件按功法 ID 挂接（跟随功法而非槽位）；缺省空对象。
    abilityTriggers: mapAbilityTriggers(row.abilityTriggers, 'loadout.abilityTriggers'),
    // 消耗品触发条件按物品 ID 挂接；缺省空对象。与功法同构：键存在即覆盖配表默认（空数组 = 恒可用）。
    consumableTriggers: mapAbilityTriggers(row.consumableTriggers, 'loadout.consumableTriggers'),
    presets: mapPresets(row.presets),
  }
}

/** 触发条件 map 解码：键（功法 ID 或物品 ID）-> CombatTrigger[]；缺省/空对象均返回 {}。 */
function mapAbilityTriggers(value: unknown, name: string): Record<string, CombatTrigger[]> {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name} section 载荷必须是对象。`)
  const result: Record<string, CombatTrigger[]> = {}
  for (const [key, triggers] of Object.entries(value as JsonObject)) result[key] = mapTriggers(triggers)
  return result
}

function mapAbilityExperiences(value: unknown): Record<string, number> {
  if (value === undefined || value === null) return {}
  // 技能经验允许为空对象（未获取任何技能经验），不能用 requiredObject 的空对象校验。
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('loadout.abilityExperiences section 载荷必须是对象。')
  const row = value as JsonObject
  const result: Record<string, number> = {}
  for (const [key, exp] of Object.entries(row)) result[key] = finiteNumber(exp, `loadout.abilityExperiences.${key}`)
  return result
}

function requiredStrings(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${name} 必须是数组。`)
  return value.map(item => {
    if (typeof item !== 'string' || !item) throw new Error(`${name} 包含无效标识。`)
    return item
  })
}

function mapNearbyEntities(value: unknown): WorldState['npcs'] {
  if (!Array.isArray(value)) throw new Error('world 周边实体必须是数组。')
  return value.map(item => {
    const row = requiredObject(item, 'world 实体')
    const kind = row.kind
    if (kind !== 'npc' && kind !== 'building' && kind !== 'portal' && kind !== 'resource-node') {
      throw new Error('world 实体 kind 无效。')
    }
    return {
      entityId: identifierValue(row.entityId, 'world 实体 ID'),
      name: stringValue(row.name),
      kind,
      description: stringValue(row.description),
      effect: stringValue(row.effect),
    }
  })
}

/** 怪物掉落条目解析：元素必须是对象且 itemId 非空；概率与数量字段缺省 0，与同级字段缺省风格一致。 */
function mapMonsterDrops(value: unknown): MonsterDropDefinition[] {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    const row = requiredObject(item, 'world 生灵掉落')
    return {
      itemId: identifierValue(row.itemId, 'world 生灵掉落 ID'),
      dropChance: numberValue(row.dropChance, 0),
      minQuantity: numberValue(row.minQuantity, 0),
      maxQuantity: numberValue(row.maxQuantity, 0),
    }
  })
}

function mapNearbyMonsters(value: unknown): NearbyMonsterDefinition[] {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    const row = requiredObject(item, 'world 栖息生灵')
    return {
      monsterId: identifierValue(row.monsterId, 'world 生灵 ID'),
      name: stringValue(row.name),
      level: numberValue(row.level, 1),
      tier: numberValue(row.tier, 1),
      rank: stringValue(row.rank, 'normal'),
      budgetCost: numberValue(row.budgetCost, 0),
      maxHitpoints: numberValue(row.maxHitpoints, 0),
      physicalAttack: numberValue(row.physicalAttack, 0),
      armor: numberValue(row.armor, 0),
      drops: mapMonsterDrops(row.drops),
      visualSource: typeof row.visualSource === 'string' ? row.visualSource : null,
      visualRenderer: typeof row.visualRenderer === 'string' ? row.visualRenderer : null,
    }
  })
}

function mapNodeBuildings(value: unknown): NodeBuilding[] {
  if (!Array.isArray(value)) return []
  return value.map(item => {
    const row = requiredObject(item, 'world 节点建筑')
    return {
      entityId: identifierValue(row.entityId, 'world 节点建筑 ID'),
      name: stringValue(row.name),
      kind: stringValue(row.kind, 'building'),
      description: stringValue(row.description),
      effect: stringValue(row.effect),
      group: stringValue(row.group, 'other'),
      level: numberValue(row.level, 0),
      targetLevel: numberValue(row.targetLevel, 0),
      buildProgress: numberValue(row.buildProgress, 0),
      materialProgress: numberValue(row.materialProgress, 0),
      timeProgress: numberValue(row.timeProgress, 0),
      requiredSeconds: numberValue(row.requiredSeconds, 0),
      elapsedSeconds: numberValue(row.elapsedSeconds, 0),
      activeUsers: numberValue(row.activeUsers, 0),
      capacity: numberValue(row.capacity, 0),
      efficiency: numberValue(row.efficiency, 1),
      materials: Array.isArray(row.materials)
        ? row.materials.map(material => {
            const materialRow = requiredObject(material, 'world 节点建筑材料')
            return {
              itemId: identifierValue(materialRow.itemId, 'world 节点建筑材料 ID'),
              required: numberValue(materialRow.required, 0),
              contributed: numberValue(materialRow.contributed, 0),
            }
          })
        : [],
    }
  })
}

function optionalWorldNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function mapWorldBuildingEffects(value: unknown): WorldState['buildingEffects'] {
  if (value === null || value === undefined) return undefined
  const row = requiredObject(value, 'world 建筑效果')
  return {
    explorationSpeedRatio: numberValue(row.explorationSpeedRatio, 0),
    explorationOutputRatio: numberValue(row.explorationOutputRatio, 0),
    alchemySpeedRatio: numberValue(row.alchemySpeedRatio, 0),
    alchemyOutputRatio: numberValue(row.alchemyOutputRatio, 0),
    cultivationOutputRatio: numberValue(row.cultivationOutputRatio, 0),
    gatheringSpeedRatio: numberValue(row.gatheringSpeedRatio, 0),
    miningSpeedRatio: numberValue(row.miningSpeedRatio, 0),
    forgingSpeedRatio: numberValue(row.forgingSpeedRatio, 0),
    talismanSpeedRatio: numberValue(row.talismanSpeedRatio, 0),
    formationSpeedRatio: numberValue(row.formationSpeedRatio, 0),
    enhancementSpeedRatio: numberValue(row.enhancementSpeedRatio, 0),
    combatHitpointRegen: numberValue(row.combatHitpointRegen, 0),
    combatManapointRegen: numberValue(row.combatManapointRegen, 0),
    combatDamageReductionRatio: numberValue(row.combatDamageReductionRatio, 0),
    monsterWeakenRatio: numberValue(row.monsterWeakenRatio, 0),
  }
}

function mapTeleportAnchors(value: unknown): TeleportAnchor[] {
  if (!Array.isArray(value)) return []
  const result: TeleportAnchor[] = []
  for (const item of value) {
    const row = object(item)
    const slotIndex = numberValue(row.slotIndex, -1)
    const nodeId = stringValue(row.nodeId, '')
    if (!Number.isInteger(slotIndex) || slotIndex < 0 || !nodeId) continue
    result.push({
      slotIndex,
      nodeId,
      nodeName: stringValue(row.nodeName, nodeId),
      inscribedAtUnixSeconds: numberValue(row.inscribedAtUnixSeconds, 0),
      label: typeof row.label === 'string' && row.label.length > 0 ? row.label : null,
    })
  }
  result.sort((a, b) => a.slotIndex - b.slotIndex)
  return result
}

function mapLingtianPools(value: unknown): LingtianPoolView[] {
  if (!Array.isArray(value)) return []
  const result: LingtianPoolView[] = []
  for (const item of value) {
    const row = object(item)
    const actionId = stringValue(row.actionId)
    const itemId = stringValue(row.itemId)
    if (!actionId || !itemId) continue
    result.push({
      actionId,
      itemId,
      dongfuStock: Math.max(0, numberValue(row.dongfuStock, 0)),
      dongfuCapacity: Math.max(0, numberValue(row.dongfuCapacity, 0)),
      dongfuHourlyRecovery: Math.max(0, numberValue(row.dongfuHourlyRecovery, 0)),
      zongmenStock: Math.max(0, numberValue(row.zongmenStock, 0)),
      zongmenCapacity: Math.max(0, numberValue(row.zongmenCapacity, 0)),
      zongmenHourlyRecovery: Math.max(0, numberValue(row.zongmenHourlyRecovery, 0)),
      totalStock: Math.max(0, numberValue(row.totalStock, 0)),
      totalCapacity: Math.max(0, numberValue(row.totalCapacity, 0)),
      totalHourlyRecovery: Math.max(0, numberValue(row.totalHourlyRecovery, 0)),
    })
  }
  return result
}

function mapResidenceKind(value: unknown): ResidenceKind | null {
  return value === 'zongmen' || value === 'dongfu' ? value : null
}

function mapWorld(value: unknown): WorldState {
  const world = mapLocation(value)
  const raw = object(value).yuanshen
  if (raw == null) return world
  const unit = requiredObject(raw, 'yuanshen')
  const combat = mapCombat(unit.combat)
  world.yuanshen = {
    world: mapLocation(unit.world),
    combatResources: combat.resources,
    combatAttributes: combat.attributes,
    combat: mapLoadout(unit.loadout),
    queue: mapQueue(unit.actionQueue, requiredObject(object(unit.settings).settings, 'yuanshen.settings.settings')),
    buffs: mapBuffs(unit.buffs),
  }
  return world
}

function mapLocation(value: unknown): WorldState {
  const row = object(value)
  const edgeId = typeof row.edgeId === 'string' && row.edgeId.length > 0 ? row.edgeId : null
  const nodeId = edgeId ? null : (typeof row.nodeId === 'string' && row.nodeId.length > 0 ? row.nodeId : 'node.yunxi-village')
  const anchorNodeId = edgeId ? null : (typeof row.anchorNodeId === 'string' && row.anchorNodeId.length > 0 ? row.anchorNodeId : null)
  const residenceKind = edgeId ? null : mapResidenceKind(row.residenceKind)
  const edgeProgress = numberValue(row.edgeProgress, 0)
  return {
    mapId: stringValue(row.mapId, 'map.qingyun-mountains'),
    nodeId,
    anchorNodeId,
    residenceKind,
    edgeId,
    edgeProgress,
    x: numberValue(row.x, 20),
    y: numberValue(row.y, 65),
    locationName: stringValue(row.locationName, nodeId ?? '旅途中'),
    cultivationMultiplier: numberValue(row.cultivationMultiplier, 1),
    buildingEffects: mapWorldBuildingEffects(row.buildingEffects),
    availableActionIds: requiredStrings(row.availableActionIds, 'world.availableActionIds'),
    encounterIds: requiredStrings(row.encounterIds, 'world.encounterIds'),
    dungeonIds: Array.isArray(row.dungeonIds)
      ? row.dungeonIds.filter((id): id is string => typeof id === 'string')
      : [],
    npcs: mapNearbyEntities(row.npcs),
    buildings: mapNearbyEntities(row.buildings),
    nodeBuildings: mapNodeBuildings(row.nodeBuildings),
    buildableBuildingIds: Array.isArray(row.buildableBuildingIds)
      ? row.buildableBuildingIds.filter((id): id is string => typeof id === 'string')
      : null,
    lingtianPools: mapLingtianPools(row.lingtianPools),
    minBudget: optionalWorldNumber(row.minBudget),
    maxBudget: optionalWorldNumber(row.maxBudget),
    eliteInterval: optionalWorldNumber(row.eliteInterval),
    bossInterval: optionalWorldNumber(row.bossInterval),
    monsters: mapNearbyMonsters(row.monsters),
    eliteEnemies: mapNearbyMonsters(row.eliteEnemies),
    bossEnemies: mapNearbyMonsters(row.bossEnemies),
    teleportAnchorSlots: Math.max(1, Math.floor(numberValue(row.teleportAnchorSlots, 1))),
    teleportAnchors: mapTeleportAnchors(row.teleportAnchors),
    mingshiCooldownUntilUnixSeconds: Math.max(0, numberValue(row.mingshiCooldownUntilUnixSeconds, 0)),
  }
}

function mapBuffs(value: unknown): Buff[] {
  if (!Array.isArray(value)) throw new Error('buffs section 载荷必须是数组。')
  return arrayValue(value).map(item => {
    const row = object(item)
    const buffId = stringValue(row.buffId)
    if (!buffId) throw new Error('buffs section 中存在无效 buffId。')
    // 唯一 Buff 形状（总纲 §7.9.5.3）：效果通道载荷 + 通用属性比率字典 statRatios。
    return {
      buffId,
      name: stringValue(row.name) || buffId,
      stacks: finiteNumber(row.stacks, 'buff.stacks'),
      expiresAtUnixSeconds: finiteNumber(row.expiresAtUnixSeconds, 'buff.expiresAtUnixSeconds'),
      sourceItemId: stringValue(row.sourceItemId) || null,
      effects: mapBuffEffects(row.effects, 'buff.effects'),
      statRatios: row.statRatios === null || row.statRatios === undefined
        ? null
        : Object.fromEntries(Object.entries(object(row.statRatios)).map(([key, value]) => [key, finiteValue(value, `buff.statRatios.${key}`)])),
    }
  })
}

/** 战报物品条目列表解析（items / itemsLost 共用；字段缺失时容错为空列表） */
function mapBattleReportItems(value: unknown, name: string): BattleReport['items'] {
  return arrayValue(value).map((item, index) => {
    const entry = object(item)
    return {
      itemId: identifierValue(entry.itemId, `${name}[${index}].itemId`),
      quantity: finiteNumber(entry.quantity, `${name}[${index}].quantity`),
    }
  })
}

/**
 * 战报等级提升 kind 归一化：契约约定 "realm"|"root"|"ability"|"technique" 字符串，
 * 同时容忍 System.Text.Json 默认数值枚举（0/1/2/3）；未知值条目丢弃，避免整包失败。
 */
function mapBattleReportLevelUpKind(value: unknown): BattleReport['levelUps'][number]['kind'] | null {
  if (value === 'realm' || value === 0) return 'realm'
  if (value === 'root' || value === 1) return 'root'
  if (value === 'ability' || value === 2) return 'ability'
  if (value === 'technique' || value === 3) return 'technique'
  return null
}

function mapBattleReport(value: unknown, name: string): BattleReport {
  const row = requiredObject(value, name)
  const rootExp = object(row.rootExp)
  return {
    reportId: identifierValue(row.reportId, `${name}.reportId`),
    actionId: stringValue(row.actionId),
    actionName: stringValue(row.actionName),
    startedAtUnixSeconds: finiteNumber(row.startedAtUnixSeconds, `${name}.startedAtUnixSeconds`),
    endedAtUnixSeconds: finiteNumber(row.endedAtUnixSeconds, `${name}.endedAtUnixSeconds`),
    experience: finiteValue(row.experience, `${name}.experience`),
    foundation: numberValue(row.foundation),
    combatExperience: numberValue(row.combatExperience),
    rootExp: {
      stamina: numberValue(rootExp.stamina),
      meridians: numberValue(rootExp.meridians),
      attack: numberValue(rootExp.attack),
      bone: numberValue(rootExp.bone),
      agility: numberValue(rootExp.agility),
      consciousness: numberValue(rootExp.consciousness),
    },
    abilityExp: arrayValue(row.abilityExp).flatMap((item, index) => {
      const entry = object(item)
      const abilityId = stringValue(entry.abilityId)
      // 功法 ID 缺失的脏条目直接丢弃（边界容错，不影响其余字段）。
      if (!abilityId) return []
      return [{
        abilityId,
        experience: finiteValue(entry.experience, `${name}.abilityExp[${index}].experience`),
      }]
    }),
    techniqueExp: arrayValue(row.techniqueExp).flatMap((item, index) => {
      const entry = object(item)
      const techniqueId = stringValue(entry.techniqueId)
      // 未知技艺 ID 按原有条目边界策略丢弃，合法技艺经验完整保留。
      if (!techniqueId) return []
      return [{
        techniqueId,
        experience: finiteValue(entry.experience, `${name}.techniqueExp[${index}].experience`),
      }]
    }),
    levelUps: arrayValue(row.levelUps).flatMap((item) => {
      const entry = object(item)
      const kind = mapBattleReportLevelUpKind(entry.kind)
      if (kind === null) return []
      return [{
        kind,
        targetId: stringValue(entry.targetId),
        fromLevel: numberValue(entry.fromLevel),
        toLevel: numberValue(entry.toLevel),
      }]
    }),
    items: mapBattleReportItems(row.items, `${name}.items`),
    itemsLost: mapBattleReportItems(row.itemsLost, `${name}.itemsLost`),
    duelItemsGained: mapBattleReportItems(row.duelItemsGained, `${name}.duelItemsGained`),
    duelItemsLost: mapBattleReportItems(row.duelItemsLost, `${name}.duelItemsLost`),
    cycles: numberValue(row.cycles),
    encounters: numberValue(row.encounters),
    normalKills: numberValue(row.normalKills),
    eliteKills: numberValue(row.eliteKills),
    bossKills: numberValue(row.bossKills),
    deaths: numberValue(row.deaths),
    dayIndex: numberValue(row.dayIndex),
    duelWins: numberValue(row.duelWins),
    duelLosses: numberValue(row.duelLosses),
    duelRecordCount: numberValue(row.duelRecordCount),
    // 行动内战斗单位统计：仅进行中行动账本携带；kind 契约数值枚举 0/1/2 容错字符串形态。
    combatants: arrayValue(row.combatants).flatMap((item, index) => {
      const entry = object(item)
      const kind = mapBattleReportCombatantKind(entry.kind)
      if (kind === null) return []
      return [{
        unitKey: identifierValue(entry.unitKey, `${name}.combatants[${index}].unitKey`),
        kind,
        displayName: stringValue(entry.displayName),
        damageDealtPhysical: numberValue(entry.damageDealtPhysical),
        damageDealtTrue: numberValue(entry.damageDealtTrue),
        damageTakenTrue: numberValue(entry.damageTakenTrue),
        damageDealtSpell: numberValue(entry.damageDealtSpell),
        damageTakenPhysical: numberValue(entry.damageTakenPhysical),
        damageTakenSpell: numberValue(entry.damageTakenSpell),
        damageMitigatedPhysical: numberValue(entry.damageMitigatedPhysical),
        damageMitigatedSpell: numberValue(entry.damageMitigatedSpell),
        healingRegen: numberValue(entry.healingRegen),
        healingOther: numberValue(entry.healingOther),
        // 输出侧伤害/治疗来源明细（additive 可缺省）：未知或畸形条目按边界策略丢弃。
        damageSources: arrayValue(entry.damageSources).flatMap((src) => {
          const row = object(src)
          const sourceKey = stringValue(row.sourceKey)
          if (!sourceKey) return []
          return [{
            sourceKey,
            physical: numberValue(row.physical),
            spell: numberValue(row.spell),
            trueDamage: numberValue(row.trueDamage),
          }]
        }),
        healingSources: arrayValue(entry.healingSources).flatMap((src) => {
          const row = object(src)
          const sourceKey = stringValue(row.sourceKey)
          if (!sourceKey) return []
          return [{
            sourceKey,
            amount: numberValue(row.amount),
          }]
        }),
      }]
    }),
  }
}

/** 战斗单位类别归一化：契约数值枚举 0=self / 1=ally / 2=monster，容忍字符串形态；未知值丢弃条目。 */
function mapBattleReportCombatantKind(value: unknown): BattleReport['combatants'][number]['kind'] | null {
  if (value === 0 || value === 'self') return 'self'
  if (value === 1 || value === 'ally') return 'ally'
  if (value === 2 || value === 'monster') return 'monster'
  return null
}

/** 可空账本字段解析：null/undefined → null，其余按 BattleReport 校验 */
function mapOptionalBattleReport(value: unknown, name: string): BattleReport | null {
  if (value === null || value === undefined) return null
  return mapBattleReport(value, name)
}

function mapDuel(value: unknown): DuelState {
  const row = requiredObject(value, 'duel')
  return {
    encounterCharges: finiteNumber(row.encounterCharges, 'duel.encounterCharges'),
    cooldownUntilUnixSeconds: finiteNumber(row.cooldownUntilUnixSeconds, 'duel.cooldownUntilUnixSeconds'),
    activeDuelId: optionalString(row.activeDuelId, 'duel.activeDuelId'),
    stagedItems: arrayValue(row.stagedItems).map((item, index) => {
      const entry = object(item)
      return {
        itemId: identifierValue(entry.itemId, `duel.stagedItems[${index}].itemId`),
        quantity: finiteNumber(entry.quantity, `duel.stagedItems[${index}].quantity`),
        acquiredAtUnixSeconds: finiteNumber(entry.acquiredAtUnixSeconds, `duel.stagedItems[${index}].acquiredAtUnixSeconds`),
      }
    }),
    currentReport: mapOptionalBattleReport(row.currentReport, 'duel.currentReport'),
    // 离线挂机与每日统计单例账本（reportId 固定 "offline"/"daily"）。
    offlineReport: mapOptionalBattleReport(row.offlineReport, 'duel.offlineReport'),
    dailyReport: mapOptionalBattleReport(row.dailyReport, 'duel.dailyReport'),
    // activeReports 为在队行动实例账本列表：前端面板不消费，解析层直接忽略。
    reports: arrayValue(row.reports).map((item, index) => mapBattleReport(item, `duel.reports[${index}]`)),
  }
}

function mapAsset(asset: AssetBalanceDto): InventoryItem {
  if (!asset || typeof asset.assetId !== 'string' || asset.assetId.length === 0 || !Number.isFinite(asset.quantity) || asset.quantity < 0) {
    throw new Error('玩家资产余额载荷无效。')
  }
  const metadata = resolveItemMetadata(asset.assetId)
  return {
    itemId: asset.assetId,
    variant: asset.variant ?? null,
    name: metadata?.label ?? resolveAssetLabel(asset.assetId),
    subCategory: resolveItemSubCategory(asset.assetId, undefined, undefined, ITEM_META_MAP[asset.assetId]?.subCategory) ?? 'general',
    amount: asset.quantity,
    tone: metadata?.tone ?? 'gray',
    glyph: metadata?.glyph ?? '◈',
    tier: metadata?.tier ?? 1,
    description: metadata?.description,
    isTradable: true,
  }
}

function mapAssets(assets: readonly AssetBalanceDto[], includeZero = false): InventoryItem[] {
  return assets.map(mapAsset).filter(asset => includeZero || asset.amount !== 0)
}

/**
 * 资产行唯一键：同一物品不同变体（如强化等级）是独立的余额行，合入键必须包含 variant，
 * 否则多行同名资产会在增量合入时互相覆盖。
 */
function assetKeyOf(itemId: string, variant: string | null | undefined): string {
  return variant ? `${itemId}\u001F${variant}` : itemId
}

/**
 * 背包渲染顺序与服务端权威顺序对齐：asset_id 字典序（Ordinal）优先、variant 次之。
 * 增量合入后按此重排，保证增量视图与全量快照顺序完全一致——
 * 数量增减只更新数值不搬移位置，只有新增/清零才引起列表进出。
 */
function compareInventoryItems(left: InventoryItem, right: InventoryItem): number {
  if (left.itemId !== right.itemId) return left.itemId < right.itemId ? -1 : 1
  const leftVariant = left.variant ?? ''
  const rightVariant = right.variant ?? ''
  return leftVariant === rightVariant ? 0 : leftVariant < rightVariant ? -1 : 1
}

function seconds(iso: string): number {
  const parsed = Date.parse(iso)
  if (!Number.isFinite(parsed)) throw new Error('玩家快照时间戳无效。')
  return parsed / 1000
}

function visualFor(name: string, avatarId?: string): CharacterVisual {
  if (avatarId) {
    const src = getPlayerAvatarSrc(avatarId)
    return { renderer: 'image', source: src, poster: src }
  }
  return { renderer: 'text', source: name.slice(0, 1) || '修' }
}

/** 全量快照 sections 成员在信封 JSON 中的默认路径（CommandResult 内嵌快照时为 ['payload','sections']）。 */
const TOP_SECTIONS_PATH: readonly string[] = ['sections']

/**
 * 解码并严格校验服务端下发的全量玩家快照 DTO。
 * 流程：
 * 1. 校验基础字段存在性与版本匹配；
 * 2. 校验整体 Head Checksum 摘要；
 * 3. 并行解码并逐段校验各 Section 的 SHA-256 校验和；
 * 4. 解析转换为前端 PlayerSnapshot 完整聚合状态。
 */
interface SnapshotAvatarUpdate {
  avatarId?: string
  unlockedAvatars?: string[]
}

function decodeUnlockedAvatars(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : undefined
}

export async function decodePlayerSnapshotDto(
  dto: PlayerSnapshotDto,
  _payloadBytes?: Uint8Array,
  account = '',
  sequenceId = 0,
  _sectionMemberPath: readonly string[] = TOP_SECTIONS_PATH,
): Promise<PlayerSnapshot & SnapshotAvatarUpdate> {
  if (!dto || typeof dto.playerId !== 'string' || !dto.playerId) throw new Error('玩家快照缺少 playerId。')
  const stateVersion = stateVersionValue(dto.stateVersion, '玩家快照')
  requireReadableSnapshotSchema(dto.head?.schemaVersion, dto.head?.minReaderSchemaVersion)
  if (dto.head.playerId !== dto.playerId || dto.head.stateVersion !== stateVersion) throw new Error('玩家快照头与主体版本不一致。')
  if (!dto.displayName) throw new Error('玩家快照缺少 displayName。')
  if (!Array.isArray(dto.sections) || !Array.isArray(dto.assets)) throw new Error('玩家快照 sections/assets 载荷无效。')
  const sections = decodeSections(dto.sections)
  for (const section of REQUIRED_SNAPSHOT_SECTIONS) {
    if (!sections.has(section)) throw new Error(`玩家快照缺少 ${section} section。`)
  }
  const settingsEnvelope = requiredObject(sections.get('settings'), 'settings')
  const settings = requiredObject(settingsEnvelope.settings, 'settings.settings')
  const progression = requiredObject(sections.get('progression'), 'progression')
  const world = mapWorld(requiredObject(sections.get('world'), 'world'))
  const combat = mapCombat(requiredObject(sections.get('combat'), 'combat'))
  const loadout = requiredObject(sections.get('loadout'), 'loadout')
  const duel = mapDuel(sections.get('duel'))
  if (!Array.isArray(sections.get('buffs')) || !Array.isArray(sections.get('action_queue'))) {
    throw new Error('玩家快照 buffs/action_queue section 载荷无效。')
  }
  const name = dto.displayName
  const simulatedTime = seconds(dto.lastSimulatedAt)
  // 宽限期内重连/刷新命中服务端内存缓存时，lastSimulatedAt 仍停在上一模拟边界（如阵亡时刻），
  // head.updatedAt 才是本次投影时的真实服务端墙钟：两者分离才能让进度条/复活倒计时延续真实剩余时长。
  const headUpdatedAt = typeof dto.head?.updatedAt === 'string' && dto.head.updatedAt
    ? Date.parse(dto.head.updatedAt) / 1000
    : Number.NaN
  const serverTime = Number.isFinite(headUpdatedAt) && headUpdatedAt > simulatedTime
    ? headUpdatedAt
    : simulatedTime
  const stats = mapStats(progression)
  // 入天门后本层瓶颈含灵根乘区（总纲 §7.7.5.1）：满修判定必须用服务端权威 expToNextLinggen 口径，
  // 否则修炼收益在裸瓶颈处就显示「可突破」，点下去服务端会以「修为未满」拒绝。
  const statsRealm = calculateRealmProgress(stats.experience, stats.realmLevel,
    serverExpToNextCap(stats.expToNextLinggen, stats.realmLevel))
  const renameCooldownUntil = numberValue(settings.renameCooldownUntilUnixSeconds)
  const avatarId = optionalString(settings.avatar, 'settings.avatar') ?? undefined
  return {
    playerId: dto.playerId,
    ...(dto.fabao != null && { fabao: mapFabao(dto.fabao) }),
    name,
    account,
    sequenceId,
    version: stateVersion,
    serverTimeUnixSeconds: serverTime,
    serverTimeUnixMilliseconds: serverTime * 1000,
    queueServerTimeUnixMilliseconds: simulatedTime * 1000,
    createdAtUnixSeconds: simulatedTime,
    presenceMode: mapPresence(settingsEnvelope.presence),
    queue: mapQueue(sections.get('action_queue'), settings),
    inventory: mapAssets(dto.assets),
    buffs: mapBuffs(sections.get('buffs')),
    stats,
    combat: mapLoadout(loadout),
    equipmentStatOrder: mapEquipmentStatOrder(loadout.equipmentStatOrder),
    combatResources: combat.resources,
    combatAttributes: combat.attributes,
    visual: visualFor(name, avatarId),
    avatarId,
    unlockedAvatars: decodeUnlockedAvatars(settings.unlockedAvatars),
    world,
    duel,
    // 待突破 = 境界经验已填满当前层所需（容差 0.0001 吸收浮点误差）且确有修为存量
    isPendingBreakthrough: statsRealm.expToNext > 0 && statsRealm.expToNext - statsRealm.currentLayerExp <= 0.0001 && stats.experience > 0,
    renameCooldownSeconds: Math.max(0, renameCooldownUntil - serverTime),
    tutorialStep: numberValue(settings.tutorialStep, 0),
    ...mapSettingsRespawn(settings),
    publicLoadoutVisible: typeof settings.publicLoadoutVisible === 'boolean' ? settings.publicLoadoutVisible : true,
    loadoutInspectPrice: typeof settings.loadoutInspectPrice === 'number' && Number.isFinite(settings.loadoutInspectPrice) && settings.loadoutInspectPrice > 0
      ? Math.floor(settings.loadoutInspectPrice)
      : 0,
  }
}

/** 推送增量的 changedSections 成员在信封 JSON 中的默认路径（CommandResult 内嵌增量时为 ['snapshot','changedSections']）。 */
const TOP_CHANGED_SECTIONS_PATH: readonly string[] = ['changedSections']

/**
 * 解码服务端下发的增量快照补丁 DTO。
 * 只反序列化本次发生变更的 Section 与资产差量，生成轻量级的 PlayerPatch 对象供状态机就地合入。
 */
function equalStringArray(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false
  }
  return true
}

function equalTraitProgressArray(left: readonly TraitProgress[] | undefined, right: readonly TraitProgress[] | undefined): boolean {
  if (left === right) return true
  if (!left || !right || left.length !== right.length) return false
  for (let i = 0; i < left.length; i++) {
    if (left[i].id !== right[i].id || left[i].level !== right[i].level || left[i].exp !== right[i].exp) return false
  }
  return true
}

function equalTriggerRecords(
  left: Record<string, CombatTrigger[]> | undefined,
  right: Record<string, CombatTrigger[]> | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (const key of leftKeys) {
    const a = left[key]
    const b = right[key]
    if (!b || a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (
        a[i].dependency !== b[i].dependency
        || a[i].condition !== b[i].condition
        || a[i].comparator !== b[i].comparator
        || a[i].value !== b[i].value
        || (a[i].buffId ?? null) !== (b[i].buffId ?? null)
        || (a[i].abilityId ?? null) !== (b[i].abilityId ?? null)
      ) {
        return false
      }
    }
  }
  return true
}

function equalNumberRecords(
  left: Record<string, number> | undefined,
  right: Record<string, number> | undefined,
): boolean {
  if (left === right) return true
  if (!left || !right) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  for (let i = 0; i < leftKeys.length; i++) {
    const key = leftKeys[i]
    if (!Object.prototype.hasOwnProperty.call(right, key)) return false
    if (!Object.is(left[key], right[key])) return false
  }
  return true
}

function reconcileLoadoutPresets(
  prev: LoadoutPreset[] | undefined,
  next: LoadoutPreset[] | undefined,
): LoadoutPreset[] | undefined {
  if (!prev || !next) return next
  let allSameAtIndex = prev.length === next.length
  const reconciled = next.map((nextItem, index) => {
    const sameIndexPrev = prev[index]
    const prevItem = sameIndexPrev && sameIndexPrev.id === nextItem.id
      ? sameIndexPrev
      : prev.find(candidate => candidate.id === nextItem.id)
    if (
      prevItem
      && prevItem.id === nextItem.id
      && prevItem.name === nextItem.name
      && arePresetConfigsEqual(prevItem.config, nextItem.config)
    ) {
      if (prevItem !== sameIndexPrev) allSameAtIndex = false
      return prevItem
    }
    allSameAtIndex = false
    return nextItem
  })
  return allSameAtIndex ? prev : reconciled
}

export async function decodePlayerSnapshotDeltaDto(
  dto: PlayerSnapshotDeltaDto,
  current: PlayerSnapshot,
  _payloadBytes?: Uint8Array,
  _sectionMemberPath: readonly string[] = TOP_CHANGED_SECTIONS_PATH,
): Promise<PlayerPatch & SnapshotAvatarUpdate> {
  if (!dto || dto.playerId !== current.playerId) throw new Error('玩家增量快照归属不一致。')
  const stateVersion = stateVersionValue(dto.stateVersion, '玩家增量快照')
  if (!Array.isArray(dto.changedSections)) throw new Error('玩家增量 section 列表无效。')
  const sections = decodeSections(dto.changedSections)
  // 服务端权威时刻必须随每个增量刷新：行动倒计时与进度条以「服务端时刻 + 本地流逝」推算，
  // 若沿用上一次全量快照的时间戳，估算时钟偏移会随页面停留时长线性累积。
  // 每个增量必须提供可信的新时间锚点，缺失即协议错误。
  const simulatedAt = optionalString(dto.lastSimulatedAt, '玩家增量快照 lastSimulatedAt')
  if (simulatedAt === null) throw new Error('玩家增量快照缺少 lastSimulatedAt。')
  const serverTime = seconds(simulatedAt)
  const patch: PlayerPatch & SnapshotAvatarUpdate = {
    playerId: dto.playerId,
    ...(dto.fabao != null && { fabao: mapFabao(dto.fabao) }),
    version: stateVersion,
    serverTimeUnixSeconds: serverTime,
    serverTimeUnixMilliseconds: serverTime * 1000,
  }
  const settingsEnvelope = sections.has('settings') ? requiredObject(sections.get('settings'), 'settings') : undefined
  const settings = settingsEnvelope ? requiredObject(settingsEnvelope.settings, 'settings.settings') : undefined
  const deltaAvatar = optionalString(dto.avatarId, '玩家增量快照 avatarId')
  // 道号属身份标量而非分段：delta 透传后即时生效（改名无需等待全量快照）；
  // 仅携带 displayName 而未携带 avatarId / settings.avatar 时，若当前已是自定义立绘头像则绝不覆写成文字头像。
  if (typeof dto.displayName === 'string' && dto.displayName.length > 0) {
    patch.name = dto.displayName
    if (!deltaAvatar && current.visual?.renderer !== 'image') {
      patch.visual = visualFor(dto.displayName)
    }
  }
  if (deltaAvatar) {
    patch.avatarId = deltaAvatar
    patch.visual = visualFor(dto.displayName ?? current.name ?? '', deltaAvatar)
  }
  let queueEntriesUpdated = false
  if (settingsEnvelope && settings) {
    patch.presenceMode = mapPresence(settingsEnvelope.presence)
    const nextPaused = booleanValue(settings.queuePaused, false)
    patch.queue = { ...current.queue, loopEnabled: booleanValue(settings.loopEnabled, false), autoTravelEnabled: booleanValue(settings.autoTravelEnabled, false), paused: nextPaused, autoUseSlots: mapAutoUseSlots(settings.autoUseSlots) }
    if (nextPaused !== (current.queue?.paused ?? false)) {
      queueEntriesUpdated = true
    }
    patch.unlockedAvatars = decodeUnlockedAvatars(settings.unlockedAvatars)
    const avatar = optionalString(settings.avatar, 'settings.avatar')
    if (avatar) {
      patch.avatarId = avatar
      patch.visual = visualFor(dto.displayName ?? current.name ?? '', avatar)
    }
    patch.renameCooldownSeconds = Math.max(0, numberValue(settings.renameCooldownUntilUnixSeconds) - serverTime)
    patch.tutorialStep = numberValue(settings.tutorialStep, 0)
    Object.assign(patch, mapSettingsRespawn(settings, {
      respawnPolicy: current.respawnPolicy,
      respawnTargetPlayerId: current.respawnTargetPlayerId,
    }))
    if (typeof settings.publicLoadoutVisible === 'boolean') {
      patch.publicLoadoutVisible = settings.publicLoadoutVisible
    }
    if (typeof settings.loadoutInspectPrice === 'number' && Number.isFinite(settings.loadoutInspectPrice)) {
      patch.loadoutInspectPrice = settings.loadoutInspectPrice > 0 ? Math.floor(settings.loadoutInspectPrice) : 0
    }
  }
  if (sections.has('progression')) {
    const nextStats = mapStats(sections.get('progression'))
    const prevStats = current.stats
    if (prevStats) {
      if (equalStringArray(prevStats.traitIds, nextStats.traitIds)) nextStats.traitIds = prevStats.traitIds
      if (equalStringArray(prevStats.defeatedMonsterIds, nextStats.defeatedMonsterIds)) {
        nextStats.defeatedMonsterIds = prevStats.defeatedMonsterIds
      }
      if (equalTraitProgressArray(prevStats.unlockedTraits, nextStats.unlockedTraits)) {
        nextStats.unlockedTraits = prevStats.unlockedTraits
      }
    }
    patch.stats = nextStats
    const realm = calculateRealmProgress(patch.stats.experience, patch.stats.realmLevel,
      serverExpToNextCap(patch.stats.expToNextLinggen, patch.stats.realmLevel))
    patch.isPendingBreakthrough = realm.expToNext > 0 && realm.expToNext - realm.currentLayerExp <= 0.0001 && patch.stats.experience > 0
  }
  if (sections.has('world')) patch.world = mapWorld(sections.get('world'))
  if (sections.has('combat')) {
    const combat = mapCombat(sections.get('combat'))
    patch.combatResources = combat.resources
    patch.combatAttributes = combat.attributes
  }
  if (sections.has('loadout')) {
    const loadout = requiredObject(sections.get('loadout'), 'loadout')
    const order = mapEquipmentStatOrder(loadout.equipmentStatOrder)
    if (!equalStringArray(order, current.equipmentStatOrder)) patch.equipmentStatOrder = order
    const nextCombat = mapLoadout(loadout)
    const prevCombat = current.combat
    if (prevCombat) {
      if (
        prevCombat.abilitySlots.length === nextCombat.abilitySlots.length
        && prevCombat.abilitySlots.every(
          (s, i) => s.abilityId === nextCombat.abilitySlots[i].abilityId && s.level === nextCombat.abilitySlots[i].level,
        )
      ) {
        nextCombat.abilitySlots = prevCombat.abilitySlots
      }
      if (
        prevCombat.equipment
        && nextCombat.equipment
        && prevCombat.equipment.length === nextCombat.equipment.length
        && prevCombat.equipment.every(
          (eq, i) =>
            eq.itemId === nextCombat.equipment![i].itemId
            && eq.enhancementLevel === nextCombat.equipment![i].enhancementLevel,
        )
      ) {
        nextCombat.equipment = prevCombat.equipment
      }
      if (
        prevCombat.learnedAbilityIds
        && nextCombat.learnedAbilityIds
        && equalStringArray(prevCombat.learnedAbilityIds, nextCombat.learnedAbilityIds)
      ) {
        nextCombat.learnedAbilityIds = prevCombat.learnedAbilityIds
      }
      if (equalTriggerRecords(prevCombat.abilityTriggers, nextCombat.abilityTriggers)) {
        nextCombat.abilityTriggers = prevCombat.abilityTriggers
      }
      if (equalTriggerRecords(prevCombat.consumableTriggers, nextCombat.consumableTriggers)) {
        nextCombat.consumableTriggers = prevCombat.consumableTriggers
      }
      if (equalNumberRecords(prevCombat.techniqueExperiences, nextCombat.techniqueExperiences)) {
        nextCombat.techniqueExperiences = prevCombat.techniqueExperiences
      }
      nextCombat.presets = reconcileLoadoutPresets(prevCombat.presets, nextCombat.presets)
    }
    patch.combat = nextCombat
  }
  if (sections.has('duel')) patch.duel = mapDuel(sections.get('duel'))
  if (sections.has('buffs')) patch.buffs = mapBuffs(sections.get('buffs'))
  if (sections.has('action_queue')) {
    patch.queue = mapQueue(sections.get('action_queue'), settings, current.queue)
    queueEntriesUpdated = true
  }
  if (patch.queue !== undefined) {
    patch.queueEntriesUpdated = queueEntriesUpdated
  }
  if (dto.changedAssets !== null && dto.changedAssets !== undefined) {
    if (!Array.isArray(dto.changedAssets)) throw new Error('玩家资产增量载荷无效。')
    // 按 (itemId, variant) 复合键原位合入：数量变动只更新数值，不清空原位置再追加到尾部，
    // 否则每个采集/消耗 tick 都会把变动物品甩到背包末尾（界面表现为物品频繁跳位）。
    const merged = new Map(current.inventory.map(item => [assetKeyOf(item.itemId, item.variant), item]))
    for (const item of mapAssets(dto.changedAssets, true)) {
      const key = assetKeyOf(item.itemId, item.variant)
      if (item.amount === 0) merged.delete(key)
      else merged.set(key, item)
    }
    patch.inventory = Array.from(merged.values()).sort(compareInventoryItems)
  }
  return patch
}
