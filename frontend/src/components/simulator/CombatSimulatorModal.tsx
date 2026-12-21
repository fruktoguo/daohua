import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { isImeComposingKeyEvent, Modal } from '../Modal'
import { DropdownSelect } from '../DropdownSelect'
import { UnitNumber } from '../UnitNumber'
import { getJindanPathName, getTribulationCloudName, JINDAN_FAILURE_POINTS_PER_STACK, JINDAN_MAX_GRADE, JINDAN_PATH_METAS, resolveJindanEffectiveWave } from '../../game/jindanCalculations'
import { validTrial, type JindanTrial } from '../../game/simulator/engine/jindanTrial'
import { Icon } from '../Icon'
import {
  FloatingInfoCard,
  FloatingMenuDivider,
  FloatingMenuGroup,
  FloatingMenuItem,
  FloatingPopover,
} from '../FloatingPopover'
import { isExternalLocaleActive, localeParens, resolveAssetName, resolveLocalizedEntityName } from '../../game/entityNames'
import { TRAIT_DEFINITIONS } from '../../game/combatConstants'
import { humanizeEntityId } from '../../game/terminalIdleTelemetry'
import { getT, hasTranslation, useT, type TFunction } from '../../i18n'
import { useGameStore } from '../../game/gameStore'
import { useDocumentVisible } from '../../game/combatVfxStore'
import { useSocialStore } from '../../game/socialStore'
import {
  createSimulatorBridge,
  recommendedSimulatorConcurrency,
  runSimulatorBatch,
  type SimulatorBridge,
} from '../../game/simulator/simulatorBridge'
import { fetchSimulatorEnvironment, fetchSimulatorProfile, resolveApiErrorMessage } from '../../network/apiClient'
import type {
  SimulatorDungeonCatalogEntryDto,
  SimulatorEnvironmentDto, SimulatorMode, SimulatorProfileDto,
  SimulatorResolveRequestDto, SimulatorResolveResultDto, SimulatorRunRequestDto, SimulatorRunResultDto,
} from '../../game/simulator/simulatorTypes'
type SimulatorNodeEnvironmentDto = SimulatorEnvironmentDto['nodes'][number]
import { SIMULATOR_FORMAT_VERSION, SIMULATOR_PROFILE_VERSION } from '../../game/simulator/simulatorTypes'
import { useSimulatorStore } from '../../game/simulator/simulatorStore'
import { DUNGEON_DIFFICULTIES, getDungeonDifficultyMeta } from '../../game/dungeonRules'
import { applyLoadoutPresetToSimulatorProfile } from '../../game/loadoutPresets'
import { SimulatorProfileEditor } from './SimulatorProfileEditor'
import { SimulatorResults } from './SimulatorResults'
import type { CombatAttributes, LoadoutPreset } from '../../game/types'

interface Props { open: boolean; onClose: () => void }
const EMPTY_SIM_PRESETS: readonly LoadoutPreset[] = []

function isAbortError(err: unknown): boolean {
  return (
    (err instanceof Error && err.name === 'AbortError') ||
    (typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError')
  )
}

const DURATION_PRESETS = [600, 1800, 3600, 7200, 21600, 86400]
const DUNGEON_REPEAT_PRESETS = [1, 5, 10, 28, 56]
const ALL_DUNGEON_DIFFICULTIES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
const VIRTUAL_DUNGEON_DIFFICULTIES = [0, 1, 2]
const REALITY_DUNGEON_DIFFICULTIES = [3, 4, 5, 6, 7, 8, 9, 10]
const MAX_MEMBERS = 5
const SIMULATED_CONSUMABLE_STOCK = 1_000_000_000
const INT64_MIN = -(1n << 63n)
const INT64_MAX = (1n << 63n) - 1n

/**
 * 校验并修复阵容成员上的指定队友存活复活目标（respawnPolicy === 2）：
 * 当导入或移除成员导致目标不在当前推演阵容中（或自指）时，自动回退为立即复活（0）并置空悬空目标 ID。
 */
export function normalizeRosterRespawnTargets(
  roster: readonly SimulatorProfileDto[],
): SimulatorProfileDto[] {
  return roster.map((member, idx) => {
    const rawTarget = typeof member.respawnTargetPlayerId === 'string'
      ? member.respawnTargetPlayerId.trim()
      : ''
    const targetLower = rawTarget.toLowerCase()
    const hasValidTarget =
      targetLower.length > 0 &&
      roster.some(
        (other, otherIdx) =>
          otherIdx !== idx &&
          typeof other.sourcePlayerId === 'string' &&
          other.sourcePlayerId.trim().toLowerCase() === targetLower,
      )
    if (member.respawnPolicy === 2 && !hasValidTarget) {
      return { ...member, respawnPolicy: 0, respawnTargetPlayerId: null }
    }
    if (member.respawnTargetPlayerId !== null && !hasValidTarget) {
      return { ...member, respawnTargetPlayerId: null }
    }
    return member
  })
}

const SIMULATOR_ENTITY_ID_IN_ERROR_RE =
  /\b(?:ability-buff:[a-z0-9._:-]+|(?:tribulation\.jindan|tribulation|jindan|item\.tome|item\.fragment|item|equipment\.tool|equipment|ability|buff|trait|building|dungeon|encounter|enemy|monster|node|map)\.[a-z0-9._-]+)\b/gi

const SIMULATOR_UNKNOWN_NAME_KEY_BY_KIND = {
  ability: 'common.unknownName.ability',
  buff: 'common.unknownName.buff',
  building: 'common.unknownName.building',
  dungeon: 'common.unknownName.location',
  encounter: 'common.unknownName.location',
  enemy: 'common.unknownName.enemy',
  equipment: 'common.unknownName.equipment',
  item: 'common.unknownName.item',
  location: 'common.unknownName.location',
  trait: 'common.unknownName.trait',
} as const

function resolveKnownOrHumanizedEntityName(
  t: TFunction,
  kind: keyof typeof SIMULATOR_UNKNOWN_NAME_KEY_BY_KIND,
  id: string,
): string {
  const resolved = kind === 'item' || kind === 'equipment'
    ? resolveAssetName(t, id)
    : resolveLocalizedEntityName(t, kind, id)
  const unknownLabel = t(SIMULATOR_UNKNOWN_NAME_KEY_BY_KIND[kind])
  if (!resolved || resolved === unknownLabel || resolved === id) {
    return humanizeEntityId(id, id)
  }
  return resolved
}

function localizeEmbeddedEntityIds(text: string, t: TFunction): string {
  return text.replace(SIMULATOR_ENTITY_ID_IN_ERROR_RE, id => {
    if (id.startsWith('node.') || id.startsWith('map.')) {
      return resolveKnownOrHumanizedEntityName(t, 'location', id)
    }
    if (id.startsWith('dungeon.')) {
      return resolveKnownOrHumanizedEntityName(t, 'dungeon', id)
    }
    if (id.startsWith('encounter.') || id.startsWith('tribulation.jindan.')) {
      return resolveKnownOrHumanizedEntityName(t, 'encounter', id)
    }
    if (id.startsWith('enemy.') || id.startsWith('monster.') || id.startsWith('tribulation.cloud-')) {
      return resolveKnownOrHumanizedEntityName(t, 'enemy', id)
    }
    if (id.startsWith('jindan.')) {
      const slug = id.slice('jindan.'.length)
      const key = `insight.jindan.pathName.${slug}`
      const translated = t(key)
      return translated && translated !== key ? translated : humanizeEntityId(id, id)
    }
    if (id.startsWith('trait.')) {
      return resolveKnownOrHumanizedEntityName(t, 'trait', id)
    }
    if (id.startsWith('buff.') || id.startsWith('ability-buff:')) {
      return resolveKnownOrHumanizedEntityName(t, 'buff', id)
    }
    if (id.startsWith('building.')) {
      return resolveKnownOrHumanizedEntityName(t, 'building', id)
    }
    if (id.startsWith('ability.')) {
      return resolveKnownOrHumanizedEntityName(t, 'ability', id)
    }
    return resolveKnownOrHumanizedEntityName(t, id.startsWith('equipment.') ? 'equipment' : 'item', id)
  })
}

const SIMULATOR_WORKER_EXACT_EN: Readonly<Record<string, string>> = {
  '预演契约版本不匹配。': 'Simulator contract version mismatch.',
  '环境快照配表指纹与当前配表不一致。': 'Environment snapshot game-data fingerprint does not match the current catalog.',
  '推演成员数必须位于 1~5。': 'Simulator roster size must be between 1 and 5.',
  '角色档案契约版本不匹配。': 'Member profile contract version mismatch.',
  '角色档案配表指纹与当前配表不一致。': 'Member profile game-data fingerprint does not match the current catalog.',
  '推演成员包含重复角色。': 'Simulator roster contains duplicate characters.',
  '目标节点不存在。': 'Target node does not exist.',
  '环境快照缺少目标节点条目，拒绝推演。': 'Target node entry is missing from the environment snapshot.',
  '推演种子必须是 64 位整数十进制字符串。': 'Simulation seed must be a 64-bit signed integer decimal string.',
  '推演请求缺少环境或成员参数。': 'Simulation request is missing environment or roster parameters.',
  '目标副本所属节点不存在。': 'Target dungeon node does not exist.',
  '目标节点不存在或没有讨伐遭遇池。': 'Target node does not exist or has no combat encounter pool.',
  '目标节点没有可用讨伐行动。': 'Target node has no available combat action.',
  '目标节点遭遇池引用了缺失的遭遇定义。': 'Target node encounter pool references a missing encounter definition.',
  '追忆副本节点与请求节点不一致。': 'Dungeon node does not match the requested node.',
  '追忆副本难度必须位于 0~10。': 'Dungeon difficulty must be between 0 and 10.',
  '讨伐难度必须位于 0~5。': 'Combat difficulty must be between 0 and 5.',
  '推演时长必须位于 1~86400 秒。': 'Simulation duration must be between 1 and 86,400 seconds.',
  '预演档案源玩家标识无效。': 'Invalid source player ID in simulator profile.',
  '预演档案复活策略无效。': 'Invalid respawn policy in simulator profile.',
  '预演档案复活目标无效。': 'Invalid respawn target in simulator profile.',
  '指定队友存活复活策略必须指定复活目标。': 'Target-ally respawn policy requires selecting a teammate.',
  '复活目标不在当前推演阵容中。': 'Selected respawn target is not in the current simulator roster.',
  '复活目标必须是阵容中的另一名成员。': 'Respawn target must be another member in the roster.',
  '触发条件对象无效。': 'Invalid trigger condition target.',
  '触发条件逻辑连接符必须为 and 或 or。': 'Trigger logical operator must be "and" or "or".',
  '施放条件只可观察自身或目标。': 'Casting trigger conditions can only observe self or target.',
  '仅主动技能的目标施放条件可配置停普攻。': 'Hold-basic-attack can only be used on target casting conditions of active abilities.',
  '施放条件必须选择有读条的主动技能。': 'Casting trigger condition requires selecting a casted active ability.',
  '剩余读条时间条件只可观察自身或目标。': 'Remaining cast time conditions can only observe self or target.',
  '触发条件类型对所选对象不可用。': 'Trigger condition type is not available for the selected target.',
  '触发条件比对方式与类型不匹配。': 'Trigger comparator does not match the condition type.',
  '触发条件阈值无效。': 'Invalid trigger condition threshold.',
  '触发条件必须是数组。': 'Trigger conditions must be an array.',
  '状态层数条件必须指定具体状态。': 'Buff-stack trigger condition requires selecting a buff.',
  '增益效果通道无效。': 'Invalid buff effect channel.',
  '技能 Buff 数值无效。': 'Invalid ability buff value.',
  '技能 Buff 的 stackPolicy 无效。': 'Invalid ability buff stackPolicy.',
  '技能 Buff 必须配置正持续时长。': 'Ability buff must specify a positive duration.',
  '环境快照节点列表缺失。': 'Environment snapshot node list is missing.',
  '环境快照捕获时间无效。': 'Environment snapshot timestamp is invalid.',
  '环境快照节点标识为空或重复。': 'Duplicate or empty node ID in environment snapshot.',
}

const TRAIT_ID_BY_ZH_NAME: ReadonlyMap<string, string> = new Map(
  Object.values(TRAIT_DEFINITIONS).map(tr => [tr.name, tr.id]),
)

const SIMULATOR_MEMBER_CLAUSE_EN: Readonly<Record<string, string>> = {
  '基础数值无效': 'Invalid base stats',
  '境界无效': 'Invalid realm level',
  '根基点数无效': 'Invalid Root Base points',
  '金丹道途记录无效': 'Invalid Golden Core path grade entry',
  '激活金丹道途无效': 'Invalid active Golden Core path',
  '激活金丹尚未证得品阶': 'Active Golden Core path has no proven grade',
  '缺必需段': 'Missing required profile sections',
  '装备条目无效': 'Invalid equipment entry',
  '装备强化等级无效': 'Invalid equipment enhancement level',
  '装备槽位冲突': 'Equipment slot conflict',
  '功法槽位过多': 'Too many ability slots',
  '功法槽位无效': 'Invalid ability slot',
  '功法等级无效': 'Invalid ability level',
  '未携带符法·天命，术法位不能装配符箓': 'Active ability slots cannot equip talismans without Talisman Destiny',
  '术法位符箓无效或重复装配': 'Invalid or duplicate talisman in active ability slot',
  '功法不存在或重复装配': 'Unknown or duplicate ability equipped',
  '内功位只能装配心法内功': 'Internal slot can only equip internal cultivation arts',
  '术法位只能装配神通术法': 'Active slots can only equip active abilities',
  '功法经验条目无效': 'Invalid ability experience entry',
  '技艺经验条目无效': 'Invalid art experience entry',
  '特质不存在或重复': 'Unknown or duplicate trait',
  '觉醒特质不存在': 'Unknown awakened trait',
  '特质等级无效': 'Invalid trait level',
  '功法触发条件键无效': 'Invalid ability trigger key',
  '消耗品触发条件最多配置 64 项': 'At most 64 consumable trigger entries are allowed',
  '消耗品触发条件键无效': 'Invalid consumable trigger key',
  '资产条目无效': 'Invalid asset entry',
  '资产数量无效': 'Invalid asset quantity',
  '资产存在重复条目': 'Duplicate asset entries',
  '战斗消耗品槽位无效': 'Invalid combat consumable slot',
  '战斗消耗品槽数量或时钟无效': 'Invalid combat consumable slot quantity or timer',
  '空消耗品槽不能启用': 'Empty consumable slot cannot be enabled',
  '术法位符箓冷却条目失配': 'Mismatched cooldown entry for ability-slot talisman',
  '符箓不能同时装配在术法槽与消耗品槽': 'A talisman cannot be equipped in both an ability slot and a consumable slot',
  '消耗品槽物品不适用于战斗栏': 'Consumable slot item cannot be used in combat',
  '药品栏只能装配药品类即时消耗品': 'Potion bar can only equip instant potion consumables',
  '消耗品槽同物品槽数超限': 'Too many consumable slots for the same item',
  '战外增益条目无效': 'Invalid out-of-combat buff entry',
  '战外增益效果通道无效': 'Invalid out-of-combat buff effect channel',
  '战外增益效果数值无效': 'Invalid out-of-combat buff effect value',
  '战内增益条目无效': 'Invalid in-combat buff carry entry',
  '战内增益效果通道无效': 'Invalid in-combat buff carry effect channel',
  '战内增益效果数值无效': 'Invalid in-combat buff carry effect value',
  '增益效果通道无效': 'Invalid buff effect channel',
  '增益效果数值无效': 'Invalid buff effect value',
  '技能冷却列表缺失': 'Missing ability cooldown list',
  '技能冷却条目无效': 'Invalid ability cooldown entry',
  '吟唱状态无效': 'Invalid casting state',
}

function localizeTraitToken(token: string, t: TFunction): string {
  const trimmed = token.trim()
  const traitId = trimmed.startsWith('trait.') ? trimmed : TRAIT_ID_BY_ZH_NAME.get(trimmed)
  if (traitId) {
    return resolveKnownOrHumanizedEntityName(t, 'trait', traitId)
  }
  return localizeEmbeddedEntityIds(trimmed, t)
}

/**
 * 将模拟器 Worker 抛出的 SimulatorValidationError 等中文校验异常与裸实体 ID 转换为当前激活语言可读文案。
 */
export function formatSimulatorWorkerError(err: unknown, t: TFunction = getT()): string {
  const raw = (err instanceof Error ? err.message : String(err))
    .replace(/^SimulatorValidationError:\s*/, '')
    .trim()
  if (!isExternalLocaleActive()) return localizeEmbeddedEntityIds(raw, t)
  const exact = SIMULATOR_WORKER_EXACT_EN[raw]
  if (exact) return exact
  const dungeonMissing = raw.match(/^目标追忆副本不存在：(.+?)。?$/)
  if (dungeonMissing) {
    return `Target dungeon does not exist: ${localizeEmbeddedEntityIds(dungeonMissing[1], t)}.`
  }
  const dungeonRepeats = raw.match(/^追忆副本模拟次数必须位于\s*(\d+)~(\d+)。?$/)
  if (dungeonRepeats) {
    return `Dungeon simulation repeat count must be between ${dungeonRepeats[1]} and ${dungeonRepeats[2]}.`
  }
  const triggerLimit = raw.match(/^触发条件最多\s*(\d+)\s*条。?$/)
  if (triggerLimit) {
    return `At most ${triggerLimit[1]} trigger conditions are allowed.`
  }
  const buffMatch = raw.match(/^触发条件引用了不存在的状态：(.+?)。?$/)
  if (buffMatch) {
    return `Trigger condition references an unknown buff: ${localizeEmbeddedEntityIds(buffMatch[1], t)}.`
  }
  const envNodeMissing = raw.match(/^环境快照节点不存在：(.+?)。?$/)
  if (envNodeMissing) {
    return `Environment node not found: ${localizeEmbeddedEntityIds(envNodeMissing[1], t)}.`
  }
  const envNodeInvalid = raw.match(/^环境快照节点\s+(\S+)\s+(.+?)。?$/)
  if (envNodeInvalid) {
    return `${t('combat.simulator.error.environment')} (${localizeEmbeddedEntityIds(envNodeInvalid[1], t)})`
  }
  const mutualTrait = raw.match(/^预演档案第\s*(\d+)\s*名成员特质「(.+?)」与「(.+?)」互斥，无法同时装配。?$/)
  if (mutualTrait) {
    return `Member #${mutualTrait[1]}: mutually exclusive traits cannot be equipped together (${localizeTraitToken(mutualTrait[2], t)} / ${localizeTraitToken(mutualTrait[3], t)}).`
  }
  const memberEquipMissing = raw.match(/^预演档案第\s*(\d+)\s*名成员装备了不存在的装备：(.+?)。?$/)
  if (memberEquipMissing) {
    return `Member #${memberEquipMissing[1]} equipped an unknown item: ${localizeEmbeddedEntityIds(memberEquipMissing[2], t)}.`
  }
  const memberTraitCap = raw.match(/^预演档案第\s*(\d+)\s*名成员特质点数超出上限[：:].*?(\d+).*?(\d+).*?$/)
  if (memberTraitCap) {
    return `Member #${memberTraitCap[1]}: equipped trait cost (${memberTraitCap[3]}) exceeds capacity (${memberTraitCap[2]}).`
  }
  const memberGeneric = raw.match(/^预演档案第\s*(\d+)\s*名成员(.+?)。?$/)
  if (memberGeneric) {
    const clause = memberGeneric[2].trim()
    const mappedClause = SIMULATOR_MEMBER_CLAUSE_EN[clause]
    if (mappedClause) {
      return `Member #${memberGeneric[1]}: ${mappedClause}.`
    }
    const detail = localizeEmbeddedEntityIds(clause, t)
    if (/[\u4e00-\u9fff]/.test(detail)) {
      return `Member #${memberGeneric[1]}: ${t('combat.simulator.error.members')}`
    }
    return `Member #${memberGeneric[1]}: ${detail}.`
  }
  const localized = localizeEmbeddedEntityIds(raw, t)
  if (/[\u4e00-\u9fff]/.test(localized)) {
    return t('combat.simulator.error.validationFailed')
  }
  return localized
}

/** 模拟推演前补足已启用消耗品槽位及主动术法槽符箓所需虚拟库存，不污染面板状态且不在 UI 展示库存。 */
function withSimulatedConsumableStock(members: readonly SimulatorProfileDto[]): SimulatorProfileDto[] {
  return members.map(member => {
    const enabledIds = new Set<string>()
    for (const slot of member.combatAutoUseSlots) {
      if (slot.enabled && slot.itemId) enabledIds.add(slot.itemId)
    }
    for (let i = 1; i < member.abilitySlots.length; i++) {
      const aid = member.abilitySlots[i]?.abilityId
      if (aid && aid.startsWith('item.')) enabledIds.add(aid)
    }
    if (enabledIds.size === 0) return member
    const assets = member.assets.map(a =>
      !a.variant && enabledIds.has(a.itemId)
        ? { ...a, quantity: Math.max(a.quantity, SIMULATED_CONSUMABLE_STOCK) }
        : a
    )
    for (const itemId of enabledIds) {
      if (!assets.some(a => a.itemId === itemId && !a.variant)) {
        assets.push({ itemId, variant: '', quantity: SIMULATED_CONSUMABLE_STOCK })
      }
    }
    const combatAutoUseSlots = member.combatAutoUseSlots.map(slot =>
      slot.enabled && slot.itemId
        ? { ...slot, quantity: Math.max(slot.quantity, SIMULATED_CONSUMABLE_STOCK) }
        : slot
    )
    return { ...member, assets, combatAutoUseSlots }
  })
}

function parseSeed(value: string): boolean {
  if (!/^-?\d+$/.test(value)) return false
  try {
    const v = BigInt(value)
    return v >= INT64_MIN && v <= INT64_MAX
  } catch { return false }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function validateProfileShape(value: unknown): boolean {
  if (!isRecord(value)) return false
  if (value.formatVersion !== SIMULATOR_PROFILE_VERSION || typeof value.gameDataFingerprint !== 'string') return false
  if (typeof value.displayName !== 'string' || !isFiniteNumber(value.realmLevel)) return false
  const core = value.coreAttributes
  if (!isRecord(core)) return false
  for (const key of ['staminaExp', 'meridiansExp', 'attackExp', 'boneExp', 'agilityExp', 'consciousnessExp'])
    if (!isFiniteNumber(core[key])) return false
  if (!Array.isArray(value.abilitySlots) || !Array.isArray(value.equipment) || !Array.isArray(value.assets)) return false
  for (const key of ['hitpoints', 'maxHitpoints', 'manapoints', 'maxManapoints', 'regenCarrySeconds',
    'experience', 'foundation', 'combatExperience', 'lifetimeExperience', 'capturedAtUnixSeconds', 'respawnPolicy'])
    if (!isFiniteNumber(value[key])) return false
  if (!(value.sourcePlayerId === null || typeof value.sourcePlayerId === 'string')) return false
  return true
}

function toCombatAttributes(raw: Record<string, unknown> | undefined): CombatAttributes | null {
  if (!raw || !isFiniteNumber(raw.maxHitpoints)) return null
  const n = (key: string) => isFiniteNumber(raw[key]) ? raw[key] : 0
  const effects = isRecord(raw.effects) ? raw.effects : {}
  const effect = (key: string) => isFiniteNumber(effects[key]) ? effects[key] : 0
  return {
    maxHitpoints: n('maxHitpoints'), maxManapoints: n('maxManapoints'),
    physicalAttack: n('physicalAttack'), spellAttack: n('spellAttack'),
    armor: n('armor'), magicResistance: n('magicResistance'),
    accuracy: n('accuracy'), evasion: n('evasion'),
    critical: n('critical'), criticalResistance: n('criticalAvoidance'),
    criticalDamagePoints: n('criticalDamagePoints'),
    breakPower: n('breakPower'), parryResolve: n('parry'),
    hpRegenPerFiveSeconds: n('hpRegen'), mpRegenPerFiveSeconds: n('mpRegen'),
    attackIntervalMilliseconds: n('attackIntervalSeconds') * 1000,
    physicalDamageBonusPoints: n('physicalDamageBonusPoints'),
    spellDamageBonusPoints: n('spellDamageBonusPoints'),
    metalDamageBonusPoints: n('metalDamageBonusPoints'),
    woodDamageBonusPoints: n('woodDamageBonusPoints'),
    waterDamageBonusPoints: n('waterDamageBonusPoints'),
    fireDamageBonusPoints: n('fireDamageBonusPoints'),
    earthDamageBonusPoints: n('earthDamageBonusPoints'),
    totalDamageBonusPoints: n('totalDamageBonusPoints'),
    basicAttackBonusPoints: n('basicAttackBonusPoints'),
    skillBonusPoints: n('skillBonusPoints'),
    talismanDamageBonusPoints: n('talismanDamageBonusPoints'),
    formationDamageBonusPoints: n('formationDamageBonusPoints'),
    physicalDamageReductionPoints: n('physicalDamageReductionPoints'),
    spellDamageReductionPoints: n('spellDamageReductionPoints'),
    metalDamageReductionPoints: n('metalDamageReductionPoints'),
    woodDamageReductionPoints: n('woodDamageReductionPoints'),
    waterDamageReductionPoints: n('waterDamageReductionPoints'),
    fireDamageReductionPoints: n('fireDamageReductionPoints'),
    earthDamageReductionPoints: n('earthDamageReductionPoints'),
    damageAbsorptionPoints: n('damageAbsorptionPoints'),
    fixedDamageBonus: n('fixedDamageBonus'), fixedDamageReduction: n('fixedDamageReduction'),
    fixedPhysicalDamageBonus: n('fixedPhysicalDamageBonus'),
    fixedPhysicalDamageReduction: n('fixedPhysicalDamageReduction'),
    fixedSpellDamageBonus: n('fixedSpellDamageBonus'),
    fixedSpellDamageReduction: n('fixedSpellDamageReduction'),
    attackSpeedPoints: n('attackSpeedPoints'), actionSpeedPoints: n('actionSpeedPoints'),
    cooldownReductionPoints: n('cooldownReductionPoints'),
    cultivationExpBonusPoints: n('cultivationExpBonusPoints'),
    combatExpBonusPoints: n('combatExpBonusPoints'),
    threatBonusPoints: n('threatBonusPoints'),
    hpDrainPoints: effect('hpDrainPoints'), mpDrainPoints: effect('mpDrainPoints'),
    damageReflectPoints: effect('damageReflectPoints'), healingBonusPoints: effect('healingBonusPoints'),
    traits: Array.isArray(raw.traits) ? raw.traits.filter((x): x is string => typeof x === 'string') : null,
    traitLevels: isRecord(raw.traitLevels) ? raw.traitLevels as Record<string, number> : null,
  }
}

export const CombatSimulatorModal = memo(function CombatSimulatorModal({ open, onClose }: Props) {
  const t = useT()
  const playerId = useGameStore(state => state.playerId)
  const name = useGameStore(state => state.name)
  const maps = useGameStore(state => state.maps)
  const storeDungeons = useGameStore(state => state.dungeons)
  const worldNodeId = useGameStore(state => state.world?.nodeId)
  const setNotice = useGameStore(state => state.setNotice)
  const loadoutPresets = useGameStore(state => (open ? (state.combat?.presets ?? EMPTY_SIM_PRESETS) : EMPTY_SIM_PRESETS))
  const party = useSocialStore(state => state.party)
  const [allyTarget, setAllyTarget] = useState('')
  const [presetTarget, setPresetTarget] = useState('')
  const [mobileMoreOpen, setMobileMoreOpen] = useState(false)
  const bridgeRef = useRef<SimulatorBridge | null>(null)
  const cancelBatchRef = useRef<(() => void) | null>(null)
  const openGenRef = useRef(0)
  const runIdRef = useRef(0)
  const runStartedAtRef = useRef(0)
  const previewGenRef = useRef(0)
  const dungeonInitRef = useRef(false)
  const configEpochRef = useRef(0)
  const customSeqRef = useRef(0)
  const importRef = useRef<Record<string, { seq: number; epoch: number; ctl: AbortController }>>({})
  const documentVisible = useDocumentVisible()

  const initialized = useSimulatorStore(s => s.initialized)
  const setInitialized = useSimulatorStore(s => s.setInitialized)
  const members = useSimulatorStore(s => s.members)
  const setMembers = useSimulatorStore(s => s.setMembers)
  const environment = useSimulatorStore(s => s.environment)
  const setEnvironment = useSimulatorStore(s => s.setEnvironment)
  const combatNodeIds = useSimulatorStore(s => s.combatNodeIds)
  const setCombatNodeIds = useSimulatorStore(s => s.setCombatNodeIds)
  const dungeonCatalog = useSimulatorStore(s => s.dungeonCatalog)
  const setDungeonCatalog = useSimulatorStore(s => s.setDungeonCatalog)
  const simMode = useSimulatorStore(s => s.simMode)
  const setSimMode = useSimulatorStore(s => s.setSimMode)
  const configuredTrial = useSimulatorStore(s => s.trial)
  const setTrial = useSimulatorStore(s => s.setTrial)
  const path = useGameStore(s => s.stats.jindanSelectedPathId || s.stats.jindanActivePathId || JINDAN_PATH_METAS[0].id)
  const grades = useGameStore(s => s.stats.jindanPathGrades)
  const pending = useGameStore(s => s.stats.jindanPendingWaves)
  const stacks = useGameStore(s => s.stats.jindanFailureStacks ?? 0)
  const nextWave = useCallback((id: string) => Math.min(JINDAN_MAX_GRADE, resolveJindanEffectiveWave(id, grades, pending) + 1), [grades, pending])
  const trial = useMemo(() => configuredTrial ?? { pathId: path, startWave: nextWave(path), failureStacks: stacks },
    [configuredTrial, path, nextWave, stacks])
  const trialNode = environment?.nodes.find(n => n.nodeId === worldNodeId)?.nodeId ?? environment?.nodes[0]?.nodeId ?? ''
  const activeTab = useSimulatorStore(s => s.activeTab)
  const setActiveTab = useSimulatorStore(s => s.setActiveTab)
  const mobileConfigPane = useSimulatorStore(s => s.mobileConfigPane)
  const setMobileConfigPane = useSimulatorStore(s => s.setMobileConfigPane)
  const profileSubTab = useSimulatorStore(s => s.profileSubTab)
  const setProfileSubTab = useSimulatorStore(s => s.setProfileSubTab)
  const selectedMemberIndex = useSimulatorStore(s => s.selectedMemberIndex)
  const setSelectedMemberIndex = useSimulatorStore(s => s.setSelectedMemberIndex)
  const selectedMapId = useSimulatorStore(s => s.selectedMapId)
  const setSelectedMapId = useSimulatorStore(s => s.setSelectedMapId)
  const selectedNodeIds = useSimulatorStore(s => s.selectedNodeIds)
  const setSelectedNodeIds = useSimulatorStore(s => s.setSelectedNodeIds)
  const difficulties = useSimulatorStore(s => s.difficulties)
  const setDifficulties = useSimulatorStore(s => s.setDifficulties)
  const durationSeconds = useSimulatorStore(s => s.durationSeconds)
  const setDurationSeconds = useSimulatorStore(s => s.setDurationSeconds)
  const selectedDungeonIds = useSimulatorStore(s => s.selectedDungeonIds)
  const setSelectedDungeonIds = useSimulatorStore(s => s.setSelectedDungeonIds)
  const dungeonDifficulties = useSimulatorStore(s => s.dungeonDifficulties)
  const setDungeonDifficulties = useSimulatorStore(s => s.setDungeonDifficulties)
  const dungeonRepeatCount = useSimulatorStore(s => s.dungeonRepeatCount)
  const setDungeonRepeatCount = useSimulatorStore(s => s.setDungeonRepeatCount)
  const seed = useSimulatorStore(s => s.seed)
  const setSeed = useSimulatorStore(s => s.setSeed)
  const results = useSimulatorStore(s => s.results)
  const setResults = useSimulatorStore(s => s.setResults)
  const runStamp = useSimulatorStore(s => s.runStamp)
  const setRunStamp = useSimulatorStore(s => s.setRunStamp)
  const preview = useSimulatorStore(s => s.preview)
  const setPreview = useSimulatorStore(s => s.setPreview)
  const [running, setRunning] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [resolvingPreview, setResolvingPreview] = useState(false)
  const configDirty = useSimulatorStore(s => s.configDirty)
  const setConfigDirty = useSimulatorStore(s => s.setConfigDirty)
  const sessionEpoch = useSimulatorStore(s => s.sessionEpoch)
  const resetSession = useSimulatorStore(s => s.resetSession)

  const bridge = useCallback(() => {
    if (!bridgeRef.current) bridgeRef.current = createSimulatorBridge()
    return bridgeRef.current
  }, [])

  const nodeEnvMap = useMemo(() => {
    const map = new Map<string, SimulatorNodeEnvironmentDto>()
    for (const node of environment?.nodes ?? []) map.set(node.nodeId, node)
    return map
  }, [environment])

  const validCombatNodeSet = useMemo(() => (
    combatNodeIds ? new Set(combatNodeIds) : null
  ), [combatNodeIds])

  const combatNodes = useMemo(() => {
    if (!environment || !validCombatNodeSet) return []
    return (maps ?? []).flatMap(map => (map.nodes ?? [])
      .filter(node => (
        (node.encounterIds?.length ?? 0) > 0
        && nodeEnvMap.has(node.nodeId)
        && validCombatNodeSet.has(node.nodeId)
      ))
      .map(node => ({
        id: node.nodeId,
        name: resolveLocalizedEntityName(t, 'location', node.nodeId, node.name),
        mapId: map.mapId,
        mapName: resolveLocalizedEntityName(t, 'location', map.mapId, map.name),
        entry: nodeEnvMap.get(node.nodeId)!,
      })))
  }, [environment, maps, nodeEnvMap, t, validCombatNodeSet])

  const regionOptions = useMemo(() => {
    const seen = new Map<string, { mapId: string; mapName: string; count: number }>()
    for (const node of combatNodes) {
      const existing = seen.get(node.mapId)
      if (existing) existing.count += 1
      else seen.set(node.mapId, { mapId: node.mapId, mapName: node.mapName, count: 1 })
    }
    return [...seen.values()]
  }, [combatNodes])

  const filteredNodes = useMemo(() =>
    selectedMapId === 'all' ? combatNodes : combatNodes.filter(n => n.mapId === selectedMapId),
  [combatNodes, selectedMapId])

  const nodeMetaMap = useMemo(() => {
    const map = new Map<string, { name: string; mapId: string; mapName: string }>()
    for (const m of maps ?? []) {
      for (const n of m.nodes ?? []) {
        map.set(n.nodeId, {
          name: resolveLocalizedEntityName(t, 'location', n.nodeId, n.name),
          mapId: m.mapId,
          mapName: resolveLocalizedEntityName(t, 'location', m.mapId, m.name),
        })
      }
    }
    return map
  }, [maps, t])

  const dungeonEntries = useMemo(() => {
    const storeDungeonById = new Map((storeDungeons ?? []).map(d => [d.dungeonId, d]))
    const source: SimulatorDungeonCatalogEntryDto[] = dungeonCatalog && dungeonCatalog.length > 0
      ? dungeonCatalog
      : (storeDungeons ?? []).map(d => ({
          id: d.dungeonId,
          name: d.name,
          description: d.description ?? '',
          nodeId: d.nodeId,
          tier: d.tier ?? 1,
          baseLevel: d.baseLevel,
          totalWaves: d.totalWaves ?? d.waves.length,
          minMonsterLevel: d.minMonsterLevel ?? d.baseLevel,
          recommendedValuation: d.recommendedValuation ? [...d.recommendedValuation] : [],
        }))
    return source.map(d => {
      const meta = nodeMetaMap.get(d.nodeId)
      const storeDef = storeDungeonById.get(d.id)
      const descKey = `game.dungeon.${d.id}.description`
      const localizedDesc = hasTranslation(descKey) ? t(descKey) : undefined
      return {
        ...d,
        name: resolveLocalizedEntityName(t, 'dungeon', d.id, storeDef?.name, d.name),
        description: (localizedDesc && localizedDesc !== descKey ? localizedDesc : undefined) ?? storeDef?.description ?? d.description,
        nodeName: resolveLocalizedEntityName(t, 'location', d.nodeId, meta?.name),
        mapId: meta?.mapId ?? '',
        mapName: meta ? resolveLocalizedEntityName(t, 'location', meta.mapId, meta.mapName) : '',
        entry: nodeEnvMap.get(d.nodeId) ?? null,
      }
    })
  }, [dungeonCatalog, nodeEnvMap, nodeMetaMap, storeDungeons, t])

  const dungeonEntryMap = useMemo(() => {
    const map = new Map<string, (typeof dungeonEntries)[number]>()
    for (const d of dungeonEntries) map.set(d.id, d)
    return map
  }, [dungeonEntries])

  const nodeName = useCallback((id: string) =>
    resolveLocalizedEntityName(
      t,
      'location',
      id,
      combatNodes.find(n => n.id === id)?.name ?? nodeMetaMap.get(id)?.name,
    ), [combatNodes, nodeMetaMap, t])

  const alive = useCallback((gen: number) => open && openGenRef.current === gen, [open])

  const abortAllImports = useCallback(() => {
    configEpochRef.current += 1
    customSeqRef.current += 1
    for (const entry of Object.values(importRef.current)) entry.ctl.abort()
    importRef.current = {}
  }, [])

  const nextImport = useCallback((key: string) => {
    const gen = openGenRef.current
    const epoch = configEpochRef.current
    importRef.current[key]?.ctl.abort()
    const entry = { seq: (importRef.current[key]?.seq ?? 0) + 1, epoch, ctl: new AbortController() }
    importRef.current[key] = entry
    return { gen, seq: entry.seq, epoch, signal: entry.ctl.signal }
  }, [])

  const importOk = useCallback((key: string, gen: number, seq: number, epoch: number) =>
    alive(gen)
    && configEpochRef.current === epoch
    && importRef.current[key]?.seq === seq
    && importRef.current[key]?.epoch === epoch, [alive])

  const importSelf = useCallback(async (presetId?: string) => {
    const preSnap = useSimulatorStore.getState()
    const preIdx = Math.min(preSnap.selectedMemberIndex, Math.max(0, preSnap.members.length - 1))
    const preActive = preSnap.members[preIdx]
    const lockedCustomSlot = preActive && !preActive.sourcePlayerId ? preActive : null
    const lockedCustomIdx = lockedCustomSlot ? preIdx : -1
    const { gen, seq, epoch, signal } = nextImport('self')
    const rawProfile = await fetchSimulatorProfile(playerId, undefined, signal)
    if (!importOk('self', gen, seq, epoch)) return
    const liveStore = useGameStore.getState()
    const targetPreset = presetId ? liveStore.combat?.presets?.find(p => p.id === presetId) : undefined
    const profile = targetPreset
      ? applyLoadoutPresetToSimulatorProfile(rawProfile, targetPreset, {
          items: liveStore.items,
          equipment: liveStore.equipment,
          abilities: liveStore.abilities,
        })
      : rawProfile
    let rejectedFull = false
    setMembers(prev => {
      // 发起导入前已锁定的自定义角色槽位：避免 await 期间切换页签导致快照覆盖错位
      const customIdx = lockedCustomSlot
        ? (prev[lockedCustomIdx] === lockedCustomSlot ? lockedCustomIdx : prev.indexOf(lockedCustomSlot))
        : -1
      if (customIdx >= 0 && !prev[customIdx].sourcePlayerId) {
        const clonedForCustom: SimulatorProfileDto = {
          ...profile,
          sourcePlayerId: null,
          displayName: prev[customIdx].displayName || profile.displayName,
        }
        return normalizeRosterRespawnTargets(prev.map((m, idx) => (idx === customIdx ? clonedForCustom : m)))
      }
      const existingIdx = prev.findIndex(m => m.sourcePlayerId === profile.sourcePlayerId)
      if (existingIdx < 0 && prev.length >= MAX_MEMBERS) {
        rejectedFull = true
        setError(t('combat.simulator.error.memberFull'))
        return prev
      }
      if (existingIdx >= 0) {
        setSelectedMemberIndex(existingIdx)
        return normalizeRosterRespawnTargets(prev.map((m, idx) => (idx === existingIdx ? profile : m)))
      }
      setSelectedMemberIndex(0)
      return normalizeRosterRespawnTargets([profile, ...prev])
    })
    if (rejectedFull) return
    setTrial(null)
    setError(null)
    setLoadError(null)
    setConfigDirty(v => v + 1)
  }, [playerId, nextImport, importOk, setConfigDirty, setMembers, setSelectedMemberIndex, setTrial, t])

  const triggerImportSelf = useCallback((presetId?: string) => {
    configEpochRef.current += 1
    importSelf(presetId).catch(err => {
      if (!isAbortError(err)) setError(resolveApiErrorMessage(err, undefined, 'combat.simulator.importTeammateOffline', t))
    })
  }, [importSelf, t])

  const validPresetTarget = useMemo(
    () => (presetTarget && loadoutPresets.some(p => p.id === presetTarget) ? presetTarget : ''),
    [loadoutPresets, presetTarget],
  )

  const importAlly = useCallback(async (targetPlayerId: string) => {
    configEpochRef.current += 1
    const { gen, seq, epoch, signal } = nextImport(`ally:${targetPlayerId}`)
    const profile = await fetchSimulatorProfile(playerId, targetPlayerId, signal)
    if (!importOk(`ally:${targetPlayerId}`, gen, seq, epoch)) return
    let rejectedFull = false
    setMembers(prev => {
      const exists = prev.some(m => m.sourcePlayerId === profile.sourcePlayerId)
      if (!exists && prev.length >= MAX_MEMBERS) {
        rejectedFull = true
        setError(t('combat.simulator.error.memberFull'))
        return prev
      }
      const next = exists
        ? prev.map(m => (m.sourcePlayerId === profile.sourcePlayerId ? profile : m))
        : [...prev, profile]
      return normalizeRosterRespawnTargets(next)
    })
    if (rejectedFull) return
    setError(null)
    setLoadError(null)
    setConfigDirty(v => v + 1)
  }, [playerId, nextImport, importOk, t])

  const refreshEnvironment = useCallback(async () => {
    const { gen, seq, epoch, signal } = nextImport('env')
    const env = await fetchSimulatorEnvironment(playerId, signal)
    if (!importOk('env', gen, seq, epoch)) return
    setEnvironment(env)
    setLoadError(null)
    setConfigDirty(v => v + 1)
  }, [playerId, nextImport, importOk])

  useEffect(() => {
    if (!open) return
    const gen = ++openGenRef.current
    setError(null)
    setLoadError(null)
    // 弹窗打开即预热纯 TS Worker 与内嵌配表，并同步可用讨伐节点过滤清单
    void bridge().warm().catch(() => {})
    if (!combatNodeIds) {
      void bridge().listCombatNodeIds()
        .then(json => {
          if (!alive(gen)) return
          const parsed = JSON.parse(json)
          if (Array.isArray(parsed)) setCombatNodeIds(parsed.filter((id): id is string => typeof id === 'string'))
        })
        .catch(() => {})
    }
    if (!dungeonCatalog) {
      void bridge().listDungeons()
        .then(json => {
          if (!alive(gen)) return
          const parsed = JSON.parse(json)
          if (Array.isArray(parsed)) setDungeonCatalog(parsed as SimulatorDungeonCatalogEntryDto[])
        })
        .catch(() => {})
    }
    if (initialized && environment !== null && members.length > 0) return
    Promise.all([
      members.length === 0 ? importSelf() : Promise.resolve(),
      environment === null ? refreshEnvironment() : Promise.resolve(),
    ])
      .then(() => {
        if (alive(gen)) setInitialized(true)
      })
      .catch(err => {
        if (isAbortError(err)) return
        if (alive(gen)) setLoadError(resolveApiErrorMessage(err, undefined, 'combat.simulator.importTeammateOffline', t))
      })
  }, [open, initialized, sessionEpoch])

  useEffect(() => {
    if (!open) {
      openGenRef.current += 1
      runIdRef.current += 1
      previewGenRef.current += 1
      abortAllImports()
      cancelBatchRef.current?.()
      cancelBatchRef.current = null
      bridgeRef.current?.cancelAll()
      setRunning(false)
      setProgress('')
    }
  }, [open, abortAllImports])

  useEffect(() => () => {
    openGenRef.current += 1
    runIdRef.current += 1
    previewGenRef.current += 1
    abortAllImports()
    cancelBatchRef.current?.()
    cancelBatchRef.current = null
    bridgeRef.current?.cancelAll()
  }, [abortAllImports])

  useEffect(() => {
    if (combatNodes.length === 0) return
    const validIds = new Set(combatNodes.map(n => n.id))
    const filtered = selectedNodeIds.filter(id => validIds.has(id))
    if (filtered.length !== selectedNodeIds.length) {
      const preferred = worldNodeId && validIds.has(worldNodeId) ? worldNodeId : combatNodes[0].id
      setSelectedNodeIds(filtered.length > 0 ? filtered : [preferred])
      return
    }
    if (selectedNodeIds.length === 0) {
      const preferred = worldNodeId && validIds.has(worldNodeId) ? worldNodeId : combatNodes[0].id
      setSelectedNodeIds([preferred])
    }
  }, [combatNodes, selectedNodeIds, worldNodeId, setSelectedNodeIds])

  useEffect(() => {
    if (selectedMapId !== 'all' && regionOptions.length > 0 && !regionOptions.some(r => r.mapId === selectedMapId)) {
      setSelectedMapId('all')
    }
  }, [selectedMapId, regionOptions, setSelectedMapId])

  useEffect(() => {
    if (dungeonEntries.length === 0) return
    const validIds = new Set(dungeonEntries.map(d => d.id))
    const filtered = selectedDungeonIds.filter(id => validIds.has(id))
    if (filtered.length !== selectedDungeonIds.length) {
      const preferred = dungeonEntries.find(d => d.nodeId === worldNodeId)?.id ?? dungeonEntries[0].id
      dungeonInitRef.current = true
      setSelectedDungeonIds(filtered.length > 0 ? filtered : [preferred])
      return
    }
    if (!dungeonInitRef.current && selectedDungeonIds.length === 0) {
      const preferred = dungeonEntries.find(d => d.nodeId === worldNodeId)?.id ?? dungeonEntries[0].id
      dungeonInitRef.current = true
      setSelectedDungeonIds([preferred])
    } else if (selectedDungeonIds.length > 0) {
      dungeonInitRef.current = true
    }
  }, [dungeonEntries, selectedDungeonIds, worldNodeId, setSelectedDungeonIds])

  const updateMember = useCallback((index: number, next: SimulatorProfileDto) => {
    configEpochRef.current += 1
    setMembers(prev => prev.map((m, i) => (i === index ? next : m)))
    setConfigDirty(v => v + 1)
  }, [setConfigDirty, setMembers])

  const addCustom = useCallback(async () => {
    const gen = openGenRef.current
    configEpochRef.current += 1
    const epoch = configEpochRef.current
    const seq = ++customSeqRef.current
    try {
      const json = await bridge().createDefaultProfile()
      if (!alive(gen) || configEpochRef.current !== epoch || customSeqRef.current !== seq) return
      const profile = JSON.parse(json) as SimulatorProfileDto
      setMembers(prev => {
        if (prev.length >= MAX_MEMBERS) return prev
        const nextProfile: SimulatorProfileDto = {
          ...profile,
          displayName: `${t('combat.simulator.customMember')} ${prev.length + 1}`,
        }
        setSelectedMemberIndex(prev.length)
        return [...prev, nextProfile]
      })
      setConfigDirty(v => v + 1)
    } catch (err) {
      if (alive(gen) && configEpochRef.current === epoch && customSeqRef.current === seq && !isAbortError(err)) {
        setError(formatSimulatorWorkerError(err, t))
      }
    }
  }, [bridge, alive, setConfigDirty, setMembers, setSelectedMemberIndex, t])

  const exportConfig = useCallback(() => {
    const payload = {
      formatVersion: SIMULATOR_FORMAT_VERSION,
      simMode,
      trial: simMode === 'jindan' ? trial : undefined,
      members,
      environment,
      selectedNodeIds,
      difficulties,
      durationSeconds,
      selectedDungeonIds,
      dungeonDifficulties,
      dungeonRepeatCount,
      seed,
    }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'simulator-config.json'
    a.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }, [
    difficulties,
    dungeonDifficulties,
    dungeonRepeatCount,
    durationSeconds,
    environment,
    members,
    seed,
    selectedDungeonIds,
    selectedNodeIds,
    simMode,
    trial,
  ])

  const importConfig = useCallback(async (file: File) => {
    const gen = openGenRef.current
    abortAllImports()
    const epoch = configEpochRef.current
    const ownsConfig = () => alive(gen) && configEpochRef.current === epoch
    const fail = (key: string) => setError(t(key))
    try {
      const rawText = await file.text()
      if (!ownsConfig()) return
      let payload: unknown
      try {
        payload = JSON.parse(rawText)
      } catch {
        setError(t('combat.simulator.error.invalidJson'))
        return
      }
      if (!isRecord(payload) || payload.formatVersion !== SIMULATOR_FORMAT_VERSION) return fail('combat.simulator.error.version')
      if (!Array.isArray(payload.members) || payload.members.length < 1 || payload.members.length > MAX_MEMBERS)
        return fail('combat.simulator.error.members')
      const env = payload.environment
      if (!isRecord(env) || env.formatVersion !== SIMULATOR_FORMAT_VERSION || !Array.isArray(env.nodes)
        || !env.nodes.every(n => isRecord(n) && typeof n.nodeId === 'string'))
        return fail('combat.simulator.error.environment')
      const fingerprint = typeof env.gameDataFingerprint === 'string' ? env.gameDataFingerprint : ''
      if (!payload.members.every(m => validateProfileShape(m)))
        return fail('combat.simulator.error.members')
      const importedMode: SimulatorMode = payload.simMode === 'jindan' ? 'jindan' : payload.simMode === 'dungeon' ? 'dungeon' : 'combat'
      let activeDungeonMap: ReadonlyMap<string, SimulatorDungeonCatalogEntryDto> = dungeonEntryMap
      if (importedMode === 'dungeon' && activeDungeonMap.size === 0) {
        const parsed = JSON.parse(await bridge().listDungeons()) as unknown
        if (!ownsConfig()) return
        if (Array.isArray(parsed)) {
          const entries = parsed as SimulatorDungeonCatalogEntryDto[]
          setDungeonCatalog(entries)
          activeDungeonMap = new Map(entries.map(d => [d.id, d]))
        }
      }
      const envNodeIds = new Set((env.nodes as { nodeId: string }[]).map(n => n.nodeId))
      if (importedMode === 'jindan') {
        if (payload.members.length !== 1 || !payload.trial || !validTrial(payload.trial as JindanTrial)) return fail('combat.simulator.trialInvalid')
      } else if (importedMode === 'combat') {
        if (!Array.isArray(payload.selectedNodeIds) || payload.selectedNodeIds.length === 0
          || !payload.selectedNodeIds.every(id => typeof id === 'string'
            && envNodeIds.has(id)))
          return fail('combat.simulator.error.nodes')
        if (!Array.isArray(payload.difficulties) || payload.difficulties.length === 0
          || !payload.difficulties.every(d => Number.isInteger(d) && d >= 0 && d <= 5))
          return fail('combat.simulator.error.difficulties')
        if (!isFiniteNumber(payload.durationSeconds)
          || payload.durationSeconds < 1 || payload.durationSeconds > 86400)
          return fail('combat.simulator.error.duration')
      } else {
        if (!Array.isArray(payload.selectedDungeonIds) || payload.selectedDungeonIds.length === 0
          || !payload.selectedDungeonIds.every(id => {
            if (typeof id !== 'string' || !id.startsWith('dungeon.')) return false
            const entry = activeDungeonMap.get(id)
            return entry !== undefined && envNodeIds.has(entry.nodeId)
          }))
          return fail('combat.simulator.error.dungeons')
        if (!Array.isArray(payload.dungeonDifficulties) || payload.dungeonDifficulties.length === 0
          || !payload.dungeonDifficulties.every(d => Number.isInteger(d) && d >= 0 && d <= 10))
          return fail('combat.simulator.error.difficulties')
        if (!isFiniteNumber(payload.dungeonRepeatCount)
          || payload.dungeonRepeatCount < 1 || payload.dungeonRepeatCount > 200)
          return fail('combat.simulator.error.repeatCount')
      }
      if (typeof payload.seed !== 'string' || !parseSeed(payload.seed))
        return fail('combat.simulator.error.seed')
      const fpPayload = JSON.parse(await bridge().catalogFingerprint()) as { fingerprint?: string }
      if (!ownsConfig()) return
      const targetFp = typeof fpPayload.fingerprint === 'string' && fpPayload.fingerprint
        ? fpPayload.fingerprint
        : fingerprint
      const membersIn = (payload.members as SimulatorProfileDto[]).map(m => (
        m.gameDataFingerprint === targetFp ? m : { ...m, gameDataFingerprint: targetFp }
      ))
      const rawEnv = env as unknown as SimulatorEnvironmentDto
      const envIn: SimulatorEnvironmentDto = rawEnv.gameDataFingerprint === targetFp
        ? rawEnv
        : { ...rawEnv, gameDataFingerprint: targetFp }
      const fallbackNodeId = (env.nodes as { nodeId: string }[])[0]?.nodeId ?? ''
      const verifyNodeId = importedMode === 'jindan' ? fallbackNodeId : importedMode === 'dungeon'
        ? (activeDungeonMap.get((payload.selectedDungeonIds as string[])[0])?.nodeId ?? fallbackNodeId)
        : (payload.selectedNodeIds as string[])[0]
      const verifyReq: SimulatorResolveRequestDto = {
        formatVersion: SIMULATOR_FORMAT_VERSION, nodeId: verifyNodeId, members: membersIn, environment: envIn,
      }
      await bridge().resolveProfiles(JSON.stringify(verifyReq))
      if (!ownsConfig()) return
      setTrial(importedMode === 'jindan' ? payload.trial as JindanTrial : null)
      setSimMode(importedMode)
      setMembers(membersIn)
      setSelectedMemberIndex(0)
      setEnvironment(envIn)
      if (Array.isArray(payload.selectedNodeIds) && payload.selectedNodeIds.every(x => typeof x === 'string')) {
        setSelectedNodeIds(payload.selectedNodeIds)
      }
      if (Array.isArray(payload.difficulties) && payload.difficulties.every(d => Number.isInteger(d) && d >= 0 && d <= 5)) {
        setDifficulties(payload.difficulties as number[])
      }
      if (isFiniteNumber(payload.durationSeconds) && payload.durationSeconds >= 1 && payload.durationSeconds <= 86400) {
        setDurationSeconds(payload.durationSeconds)
      }
      if (Array.isArray(payload.selectedDungeonIds) && payload.selectedDungeonIds.every(x => typeof x === 'string')) {
        dungeonInitRef.current = true
        setSelectedDungeonIds(payload.selectedDungeonIds)
      }
      if (Array.isArray(payload.dungeonDifficulties) && payload.dungeonDifficulties.every(d => Number.isInteger(d) && d >= 0 && d <= 10)) {
        setDungeonDifficulties(payload.dungeonDifficulties as number[])
      }
      if (isFiniteNumber(payload.dungeonRepeatCount) && payload.dungeonRepeatCount >= 1 && payload.dungeonRepeatCount <= 200) {
        setDungeonRepeatCount(Math.trunc(payload.dungeonRepeatCount))
      }
      setSeed(payload.seed)
      setConfigDirty(v => v + 1)
      setLoadError(null)
      setError(null)
    } catch (err) {
      if (ownsConfig() && !isAbortError(err)) setError(formatSimulatorWorkerError(err, t))
    }
  }, [abortAllImports, alive, bridge, dungeonEntryMap, setConfigDirty, setDifficulties, setDungeonCatalog, setDungeonDifficulties, setDungeonRepeatCount, setDurationSeconds, setEnvironment, setMembers, setSeed, setSelectedDungeonIds, setSelectedMemberIndex, setSelectedNodeIds, setSimMode, setTrial, t])

  useEffect(() => {
    if (!running) {
      runStartedAtRef.current = 0
      setElapsedMs(0)
      return undefined
    }
    if (runStartedAtRef.current <= 0) {
      runStartedAtRef.current = Date.now()
    }
    if (!documentVisible) return undefined
    const syncElapsed = () => setElapsedMs(Math.max(0, Date.now() - runStartedAtRef.current))
    syncElapsed()
    const timer = window.setInterval(syncElapsed, 100)
    return () => window.clearInterval(timer)
  }, [running, documentVisible])

  const disabledReason = useMemo(() => {
    if (!environment) return t('combat.simulator.hintLoadingEnv')
    if (members.length === 0) return t('combat.simulator.hintNeedMembers')
    if (simMode === 'jindan') {
      if (members.length !== 1) return t('combat.simulator.trialSolo')
      return validTrial(trial) && trialNode ? null : t('combat.simulator.trialInvalid')
    }
    if (simMode === 'dungeon') {
      if (selectedDungeonIds.length === 0) return t('combat.simulator.hintNeedDungeons')
      if (dungeonDifficulties.length === 0) return t('combat.simulator.hintNeedDifficulties')
      return null
    }
    if (selectedNodeIds.length === 0) return t('combat.simulator.hintNeedNodes')
    if (difficulties.length === 0) return t('combat.simulator.hintNeedDifficulties')
    return null
  }, [difficulties.length, dungeonDifficulties.length, environment, members.length, selectedDungeonIds.length, selectedNodeIds.length, simMode, trial, trialNode, t])

  const formatDungeonDiffLabel = useCallback((difficulty: number) => {
    const meta = getDungeonDifficultyMeta(difficulty)
    return t('combat.dungeon.fullDifficultyLabel', {
      mode: t(`combat.dungeon.mode.${meta.mode}`),
      tier: t(`combat.dungeon.difficulty.${meta.key}`),
    })
  }, [t])

  const runAll = useCallback(async () => {
    if (!environment || members.length === 0 || running) return
    if (!parseSeed(seed)) { setError(t('combat.simulator.error.seed')); return }
    const isDungeon = simMode === 'dungeon'
    const isTrial = simMode === 'jindan'
    if (isTrial) {
      if (disabledReason) return
    } else if (isDungeon) {
      if (selectedDungeonIds.length === 0 || dungeonDifficulties.length === 0) return
      if (!Number.isFinite(dungeonRepeatCount) || dungeonRepeatCount < 1 || dungeonRepeatCount > 200) {
        setError(t('combat.simulator.error.repeatCount')); return
      }
    } else {
      if (selectedNodeIds.length === 0 || difficulties.length === 0) return
      if (!Number.isFinite(durationSeconds) || durationSeconds < 1 || durationSeconds > 86400) {
        setError(t('combat.simulator.error.duration')); return
      }
    }
    const sortedDungeonDiffs = [...dungeonDifficulties].sort((a, b) => a - b)
    const sortedFieldDiffs = [...difficulties].sort((a, b) => a - b)
    const combos: Array<{
      nodeId: string
      dungeonId?: string
      targetLabel: string
      difficulty: number
    }> = isTrial ? [{ nodeId: trialNode, targetLabel: getJindanPathName(trial.pathId), difficulty: 0 }] : isDungeon
      ? selectedDungeonIds.flatMap(dungeonId => {
          const d = dungeonEntryMap.get(dungeonId)
          if (!d) return []
          return sortedDungeonDiffs.map(difficulty => ({
            nodeId: d.nodeId,
            dungeonId: d.id,
            targetLabel: d.name,
            difficulty,
          }))
        })
      : selectedNodeIds.flatMap(nodeId => sortedFieldDiffs.map(difficulty => ({
          nodeId,
          targetLabel: nodeName(nodeId),
          difficulty,
        })))
    if (combos.length === 0) return

    const runId = ++runIdRef.current
    const gen = openGenRef.current
    previewGenRef.current += 1
    runStartedAtRef.current = Date.now()
    setRunning(true)
    setElapsedMs(0)
    setError(null)
    setProgress(t('combat.simulator.initializingKernel'))
    const frozenEnv = JSON.parse(JSON.stringify(environment)) as SimulatorEnvironmentDto
    const frozenMembers = withSimulatedConsumableStock(JSON.parse(JSON.stringify(members)) as SimulatorProfileDto[])
    const comboLabel = (combo: (typeof combos)[number]) => isTrial ? combo.targetLabel : isDungeon
      ? `${combo.targetLabel} ${formatDungeonDiffLabel(combo.difficulty)}`
      : `${combo.targetLabel} ${combo.difficulty === 0 ? t('combat.simulator.difficultyDefault') : `T${combo.difficulty}`}`
    const slots: Array<SimulatorRunResultDto | undefined> = new Array(combos.length)
    const owns = () => runIdRef.current === runId && openGenRef.current === gen
    const concurrency = recommendedSimulatorConcurrency()
    const batchDurationHint = isDungeon ? Math.max(1200, Math.trunc(dungeonRepeatCount) * 240) : durationSeconds
    let cancelBatch: (() => void) | null = null
    try {
      // 按当前最新配置解析真实气血/灵力上限，以满血满蓝入场推演（避免沿用导入快照残血或防抖延迟的旧上限）
      const resolveReq: SimulatorResolveRequestDto = {
        formatVersion: SIMULATOR_FORMAT_VERSION,
        nodeId: combos[0].nodeId,
        members: frozenMembers,
        environment: frozenEnv,
      }
      const resolvedJson = await bridge().resolveProfiles(JSON.stringify(resolveReq))
      if (!owns()) return
      const resolved = JSON.parse(resolvedJson) as SimulatorResolveResultDto
      for (const entry of resolved.members) {
        const target = frozenMembers[entry.memberIndex]
        const attrs = toCombatAttributes(entry.attributes as Record<string, unknown> | undefined)
        if (target && attrs) {
          target.maxHitpoints = attrs.maxHitpoints
          target.hitpoints = attrs.maxHitpoints
          target.maxManapoints = attrs.maxManapoints
          target.manapoints = attrs.maxManapoints
        }
      }
      const requestsJson = combos.map((combo) => {
        const request: SimulatorRunRequestDto = isDungeon
          ? {
              formatVersion: SIMULATOR_FORMAT_VERSION,
              nodeId: combo.nodeId,
              dungeonId: combo.dungeonId,
              difficulty: combo.difficulty,
              repeatCount: Math.trunc(dungeonRepeatCount),
              durationSeconds: 3600,
              seed,
              members: frozenMembers,
              environment: frozenEnv,
            }
          : {
              formatVersion: SIMULATOR_FORMAT_VERSION,
              nodeId: combo.nodeId,
              difficulty: combo.difficulty,
              durationSeconds,
              trial: isTrial ? trial : undefined,
              seed,
              members: frozenMembers,
              environment: frozenEnv,
            }
        return JSON.stringify(request)
      })
      const batch = runSimulatorBatch(requestsJson, {
        primaryBridge: bridge(),
        concurrency,
        durationSeconds: batchDurationHint,
        onItemStart: (index, startedCount, totalCount, activeConcurrency) => {
          if (!owns()) return
          if (activeConcurrency > 1) {
            if (startedCount === 1) {
              setProgress(`${t('combat.simulator.parallelWorkers', { count: activeConcurrency })} · 0/${totalCount} ${comboLabel(combos[index])}`)
            }
            return
          }
          setProgress(`${startedCount}/${totalCount} ${comboLabel(combos[index])}`)
        },
        onItemComplete: (index, resultJson, completedCount, totalCount, activeConcurrency) => {
          if (!owns()) return
          slots[index] = JSON.parse(resultJson) as SimulatorRunResultDto
          const prefix = activeConcurrency > 1
            ? `${t('combat.simulator.parallelWorkers', { count: activeConcurrency })} · `
            : ''
          setProgress(`${prefix}${completedCount}/${totalCount} ${comboLabel(combos[index])}`)
        },
      })
      cancelBatch = batch.cancel
      cancelBatchRef.current = cancelBatch
      await batch.promise
      if (!owns()) return
      const finalResults = slots.filter((x): x is SimulatorRunResultDto => x !== undefined)
      setResults(finalResults)
      setRunStamp({ dirty: configDirty, seed, startedAtUnixSeconds: environment.capturedAtUnixSeconds, mode: simMode })
      if (finalResults.length > 0) setActiveTab('results')
    } catch (err) {
      if (!owns()) return
      if (!isAbortError(err)) {
        setError(formatSimulatorWorkerError(err, t))
        const partial = slots.filter((x): x is SimulatorRunResultDto => x !== undefined)
        if (partial.length > 0) {
          setResults(partial)
          setRunStamp({ dirty: configDirty, seed, startedAtUnixSeconds: environment.capturedAtUnixSeconds, mode: simMode })
        }
      }
    } finally {
      if (cancelBatch && cancelBatchRef.current === cancelBatch) cancelBatchRef.current = null
      if (owns()) {
        setRunning(false)
        setProgress('')
      }
    }
  }, [
    bridge,
    configDirty,
    difficulties,
    dungeonDifficulties,
    dungeonEntryMap,
    dungeonRepeatCount,
    durationSeconds,
    environment,
    formatDungeonDiffLabel,
    members,
    nodeName,
    running,
    seed,
    selectedDungeonIds,
    selectedNodeIds,
    setActiveTab,
    setResults,
    setRunStamp,
    simMode,
    disabledReason,
    trial,
    trialNode,
    t,
  ])

  const cancelRun = useCallback(() => {
    runIdRef.current += 1
    previewGenRef.current += 1
    cancelBatchRef.current?.()
    cancelBatchRef.current = null
    bridgeRef.current?.cancelAll()
    setResolvingPreview(false)
    setRunning(false)
    setProgress('')
  }, [])

  const handleResetAllConfig = useCallback(() => {
    previewGenRef.current += 1
    abortAllImports()
    setResolvingPreview(false)
    setError(null)
    setLoadError(null)
    dungeonInitRef.current = false
    resetSession()
  }, [abortAllImports, resetSession])

  const staleResults = runStamp !== null && runStamp.dirty !== configDirty

  const previewNodeId = useMemo(() => {
    if (simMode === 'jindan') return trialNode
    if (simMode === 'dungeon') {
      for (const id of selectedDungeonIds) {
        const d = dungeonEntryMap.get(id)
        if (d) return d.nodeId
      }
      return dungeonEntries[0]?.nodeId ?? selectedNodeIds[0] ?? environment?.nodes[0]?.nodeId ?? ''
    }
    return selectedNodeIds[0] ?? ''
  }, [dungeonEntries, dungeonEntryMap, environment?.nodes, selectedDungeonIds, selectedNodeIds, simMode, trialNode])

  useEffect(() => {
    if (!environment || members.length === 0 || !previewNodeId) {
      setPreview(null)
      setResolvingPreview(false)
      return
    }
    if (!open || running) {
      setResolvingPreview(false)
      return
    }
    const ticket = ++previewGenRef.current
    const nodeId = previewNodeId
    setResolvingPreview(true)
    const timer = setTimeout(() => {
      const request: SimulatorResolveRequestDto = {
        formatVersion: SIMULATOR_FORMAT_VERSION, nodeId, members, environment,
      }
      bridge().resolveProfiles(JSON.stringify(request))
        .then(json => {
          if (previewGenRef.current === ticket) {
            setPreview(JSON.parse(json) as SimulatorResolveResultDto)
            setResolvingPreview(false)
          }
        })
        .catch(err => {
          if (previewGenRef.current === ticket) {
            if (!isAbortError(err)) {
              setError(formatSimulatorWorkerError(err, t))
            }
            setResolvingPreview(false)
          }
        })
    }, 250)
    return () => { clearTimeout(timer); previewGenRef.current += 1; setResolvingPreview(false) }
  }, [open, running, environment, members, previewNodeId, configDirty, bridge, setPreview, t])

  const randomSeed = useCallback(() => {
    const buf = new BigInt64Array(1)
    crypto.getRandomValues(buf)
    setSeed(String(buf[0]))
    setConfigDirty(v => v + 1)
  }, [])

  const copySeed = useCallback(() => {
    if (!navigator.clipboard) { setError(t('combat.simulator.error.clipboard')); return }
    navigator.clipboard.writeText(seed)
      .then(() => setNotice(t('combat.simulator.seedCopied')))
      .catch(() => setError(t('combat.simulator.error.clipboard')))
  }, [seed, setNotice, t])

  const resolvedAttrs = useMemo(() => {
    const map = new Map<number, CombatAttributes>()
    if (!preview) return map
    for (const member of preview.members) {
      const attrs = toCombatAttributes(member.attributes as Record<string, unknown> | undefined)
      if (attrs) map.set(member.memberIndex, attrs)
    }
    return map
  }, [preview])

  const safeMemberIndex = Math.min(selectedMemberIndex, Math.max(0, members.length - 1))
  const activeMember = members[safeMemberIndex] ?? null
  const selectedNodeSet = useMemo(() => new Set(selectedNodeIds), [selectedNodeIds])
  const difficultySet = useMemo(() => new Set(difficulties), [difficulties])
  const selectedDungeonSet = useMemo(() => new Set(selectedDungeonIds), [selectedDungeonIds])
  const dungeonDifficultySet = useMemo(() => new Set(dungeonDifficulties), [dungeonDifficulties])
  const allyCandidates = useMemo(() =>
    (party?.members ?? []).filter(m => m.playerId !== playerId
      && !members.some(existing => existing.sourcePlayerId === m.playerId)),
  [members, party?.members, playerId])

  const mobileRunSummary = useMemo(() => {
    if (simMode === 'jindan') return getJindanPathName(trial.pathId) + ' · ' + t('combat.simulator.trialWave', {
      wave: trial.startWave, cloud: getTribulationCloudName(trial.startWave),
    })
    if (simMode === 'dungeon') {
      return t('combat.simulator.mobileSummaryDungeon', {
        dungeons: selectedDungeonIds.length,
        diffs: dungeonDifficulties.length,
        runs: dungeonRepeatCount,
      })
    }
    const compactDuration = durationSeconds >= 3600 && durationSeconds % 3600 === 0
      ? `${durationSeconds / 3600}h`
      : durationSeconds >= 60 && durationSeconds % 60 === 0
        ? `${durationSeconds / 60}m`
        : `${durationSeconds}s`
    return t('combat.simulator.mobileSummaryCombat', {
      nodes: selectedNodeIds.length,
      diffs: difficulties.length,
      duration: compactDuration,
    })
  }, [
    difficulties.length,
    dungeonDifficulties.length,
    dungeonRepeatCount,
    durationSeconds,
    selectedDungeonIds.length,
    selectedNodeIds.length,
    trial,
    simMode,
    t,
  ])

  const removeMember = useCallback((idx: number) => {
    configEpochRef.current += 1
    setMembers(prev => {
      const next = normalizeRosterRespawnTargets(prev.filter((_, i) => i !== idx))
      setSelectedMemberIndex(curr => Math.min(curr > idx ? curr - 1 : curr, Math.max(0, next.length - 1)))
      return next
    })
    setConfigDirty(v => v + 1)
  }, [setConfigDirty, setMembers, setSelectedMemberIndex])

  return (
    <Modal open={open} onClose={() => { cancelRun(); onClose() }} labelledBy="wasm-sim-title" size="large" className="sim-modal">
      <div className="sim-modal-header">
        <div className="sim-modal-title-wrap">
          <span className="sim-title-icon"><Icon name="combat" size={20} /></span>
          <h2 id="wasm-sim-title" className="sim-title-text">{t('combat.simulator.modalTitle')}</h2>
          <FloatingPopover
            trigger="click"
            placement="bottom-start"
            size="small"
            content={() => (
              <FloatingInfoCard
                title={t('combat.simulator.modalTitle')}
                lines={[t('combat.simulator.note'), t('combat.simulator.cachedSessionNote')]}
              />
            )}
          >
            <button
              type="button"
              className="sim-mobile-note-btn"
              aria-label={t('combat.simulator.mobileNoteAria')}
            >
              ⓘ
            </button>
          </FloatingPopover>
        </div>

        <div className="sim-main-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'config'}
            className={`sim-main-tab sim-main-tab--desktop ${activeTab === 'config' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('config')}
          >
            {t('combat.simulator.tabConfig')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'config' && mobileConfigPane === 'party'}
            className={`sim-main-tab sim-main-tab--mobile ${activeTab === 'config' && mobileConfigPane === 'party' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('config')
              setMobileConfigPane('party')
            }}
          >
            {t('combat.simulator.mobileTabParty')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'config' && mobileConfigPane === 'run'}
            className={`sim-main-tab sim-main-tab--mobile ${activeTab === 'config' && mobileConfigPane === 'run' ? 'is-active' : ''}`}
            onClick={() => {
              setActiveTab('config')
              setMobileConfigPane('run')
            }}
          >
            {t('combat.simulator.mobileTabRun')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'results'}
            className={`sim-main-tab ${activeTab === 'results' ? 'is-active' : ''}`}
            onClick={() => setActiveTab('results')}
          >
            {t('combat.simulator.tabResults')}
            {((results && results.length > 0) || running) && <span className="sim-tab-dot" />}
          </button>
        </div>
      </div>

      <div className="sim-modal-body">
        {activeTab === 'config' ? (
          <div className="sim-config-layout" data-mobile-pane={mobileConfigPane}>
            {/* 左栏：阵容与属性编辑 */}
            <section className="sim-left-column">
              <div className="sim-party-editor">
                {/* 成员标签栏 */}
                <div className="sim-party-tabs">
                  {members.map((member, index) => (
                    <div
                      key={`${member.sourcePlayerId ?? 'custom'}-${index}`}
                      role="button"
                      tabIndex={0}
                      className={`sim-party-tab-btn ${index === safeMemberIndex ? 'is-active' : ''}`}
                      onClick={() => setSelectedMemberIndex(index)}
                      onKeyDown={e => {
                        if (e.target !== e.currentTarget || isImeComposingKeyEvent(e.nativeEvent)) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          setSelectedMemberIndex(index)
                        }
                      }}
                    >
                      <span>{member.displayName || `${t('combat.simulator.customMember')} ${index + 1}`}</span>
                      {member.sourcePlayerId === playerId && (
                        <span className="sim-tag-self">{t('combat.simulator.tagSelf')}</span>
                      )}
                      {!member.sourcePlayerId && (
                        <span className="sim-tag-self">{t('combat.simulator.custom')}</span>
                      )}
                      {!running && members.length > 1 && (
                        <button
                          aria-label={`${t('combat.simulator.remove')} ${member.displayName || `${t('combat.simulator.customMember')} ${index + 1}`}`}
                          type="button"
                          className="sim-tab-close"
                          title={t('combat.simulator.remove')}
                          onClick={e => { e.stopPropagation(); removeMember(index) }}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                  {members.length < MAX_MEMBERS && (
                    <button
                      type="button"
                      className="sim-party-tab-add"
                      disabled={running}
                      onClick={() => { void addCustom() }}
                    >
                      + {t('combat.simulator.addCustom')}
                    </button>
                  )}
                </div>

                {/* 导入与配置操作栏 */}
                <div className="sim-editor-toolbar">
                  <button type="button" className="sim-btn sim-btn--primary" disabled={running}
                    onClick={() => triggerImportSelf()}>
                    {t('combat.simulator.importSelf')}{localeParens(name)}
                  </button>
                  {loadoutPresets.length > 0 && (
                    <div className="sim-teammate-import-select">
                      <span>{t('combat.simulator.importPresetLabel')}:</span>
                      <select
                        aria-label={t('combat.simulator.importPresetLabel')}
                        className="sim-select wasm-sim-ally-select"
                        disabled={running}
                        value={validPresetTarget}
                        onChange={e => setPresetTarget(e.target.value)}
                      >
                        <option value="">{t('combat.simulator.selectPreset')}</option>
                        {loadoutPresets.map(p => (
                          <option key={p.id} value={p.id}>{p.name}</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="sim-btn sim-btn--secondary"
                        disabled={running || !validPresetTarget}
                        onClick={() => triggerImportSelf(validPresetTarget)}
                      >
                        {t('combat.simulator.importPresetBtn')}
                      </button>
                    </div>
                  )}
                  {allyCandidates.length > 0 && (
                    <div className="sim-teammate-import-select">
                      <span>{t('combat.simulator.importTeammate')}:</span>
                      <select className="sim-select wasm-sim-ally-select"
                        disabled={running || members.length >= MAX_MEMBERS}
                        value={allyTarget}
                        onChange={e => setAllyTarget(e.target.value)}>
                        <option value="">{t('combat.simulator.selectTeammate')}</option>
                        {allyCandidates.map(m => (
                          <option key={m.playerId} value={m.playerId}>{m.displayName}</option>
                        ))}
                      </select>
                      <button type="button" className="sim-btn sim-btn--secondary"
                        disabled={running || members.length >= MAX_MEMBERS || !allyTarget}
                        onClick={() => {
                          importAlly(allyTarget).catch(err => { if (!isAbortError(err)) setError(resolveApiErrorMessage(err, undefined, 'combat.simulator.importTeammateOffline', t)) })
                          setAllyTarget('')
                        }}>
                        {t('combat.simulator.importAlly')}
                      </button>
                    </div>
                  )}
                  <div className="wasm-sim-toolbar-right">
                    <button type="button" className="sim-btn sim-btn--secondary" disabled={running}
                      onClick={() => refreshEnvironment().catch(err => { if (!isAbortError(err)) setError(resolveApiErrorMessage(err, undefined, 'combat.simulator.importTeammateOffline', t)) })}>
                      {t('combat.simulator.refreshEnv')}
                    </button>
                    <button type="button" className="sim-btn sim-btn--secondary" disabled={running}
                      onClick={handleResetAllConfig}>
                      {t('combat.simulator.resetAllConfig')}
                    </button>
                    <button type="button" className="sim-btn sim-btn--secondary" disabled={running || members.length === 0} onClick={exportConfig}>
                      {t('combat.simulator.exportJson')}
                    </button>
                    <span className="transparent-file-btn-wrap">
                      <button
                        aria-hidden="true"
                        type="button"
                        className="sim-btn sim-btn--secondary"
                        disabled={running}
                        style={{ pointerEvents: 'none' }}
                        tabIndex={-1}
                      >
                        {t('combat.simulator.importJson')}
                      </button>
                      <input
                        accept=".json,application/json,text/plain"
                        aria-label={t('combat.simulator.importJson')}
                        disabled={running}
                        onChange={e => {
                          const f = e.target.files?.[0]
                          e.target.value = ''
                          if (f) void importConfig(f)
                        }}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          width: '100%',
                          height: '100%',
                          opacity: 0,
                          cursor: running ? 'not-allowed' : 'pointer',
                        }}
                        type="file"
                      />
                    </span>
                  </div>
                  <div className="sim-mobile-more-wrap">
                    <FloatingPopover
                      open={mobileMoreOpen}
                      onOpenChange={setMobileMoreOpen}
                      trigger="click"
                      placement="bottom-end"
                      interactive
                      size="auto"
                      content={({ close }) => (
                        <div className="sim-mobile-more-menu">
                          {loadoutPresets.length > 0 && (
                            <>
                              <FloatingMenuGroup title={t('combat.simulator.importPresetLabel')}>
                                {loadoutPresets.map(p => (
                                  <FloatingMenuItem
                                    key={p.id}
                                    label={p.name}
                                    disabled={running}
                                    onClick={() => {
                                      close()
                                      triggerImportSelf(p.id)
                                    }}
                                  />
                                ))}
                              </FloatingMenuGroup>
                              <FloatingMenuDivider />
                            </>
                          )}
                          {allyCandidates.length > 0 && (
                            <>
                              <FloatingMenuGroup title={t('combat.simulator.importTeammate')}>
                                {allyCandidates.map(m => (
                                  <FloatingMenuItem
                                    key={m.playerId}
                                    label={m.displayName}
                                    disabled={running || members.length >= MAX_MEMBERS}
                                    onClick={() => {
                                      close()
                                      importAlly(m.playerId).catch(err => {
                                        if (!isAbortError(err)) setError(resolveApiErrorMessage(err, undefined, 'combat.simulator.importTeammateOffline', t))
                                      })
                                    }}
                                  />
                                ))}
                              </FloatingMenuGroup>
                              <FloatingMenuDivider />
                            </>
                          )}
                          <FloatingMenuItem
                            label={t('combat.simulator.refreshEnv')}
                            disabled={running}
                            onClick={() => {
                              close()
                              refreshEnvironment().catch(err => {
                                if (!isAbortError(err)) setError(resolveApiErrorMessage(err, undefined, 'combat.simulator.importTeammateOffline', t))
                              })
                            }}
                          />
                          <FloatingMenuItem
                            label={t('combat.simulator.resetAllConfig')}
                            disabled={running}
                            onClick={() => {
                              close()
                              handleResetAllConfig()
                            }}
                          />
                          <FloatingMenuDivider />
                          <FloatingMenuItem
                            label={t('combat.simulator.exportJson')}
                            disabled={running || members.length === 0}
                            onClick={() => {
                              close()
                              exportConfig()
                            }}
                          />
                          <div className="transparent-file-btn-wrap transparent-file-btn-wrap--block">
                            <button
                              aria-hidden="true"
                              className="daohua-floating-menu-item daohua-floating-menu-item--gold"
                              disabled={running}
                              style={{ pointerEvents: 'none' }}
                              tabIndex={-1}
                              type="button"
                            >
                              <span className="daohua-floating-menu-label">{t('combat.simulator.importJson')}</span>
                            </button>
                            <input
                              accept=".json,application/json,text/plain"
                              aria-label={t('combat.simulator.importJson')}
                              disabled={running}
                              onChange={e => {
                                const f = e.target.files?.[0]
                                e.target.value = ''
                                close()
                                if (f) void importConfig(f)
                              }}
                              style={{
                                position: 'absolute',
                                inset: 0,
                                width: '100%',
                                height: '100%',
                                opacity: 0,
                                cursor: running ? 'not-allowed' : 'pointer',
                              }}
                              type="file"
                            />
                          </div>
                        </div>
                      )}
                    >
                      <button
                        type="button"
                        className="sim-btn sim-btn--secondary sim-mobile-more-btn"
                        disabled={running}
                        aria-expanded={mobileMoreOpen}
                      >
                        {t('combat.simulator.mobileMoreActions')} ⋯
                      </button>
                    </FloatingPopover>
                  </div>
                </div>

                {loadError && <div className="wasm-sim-error">{loadError}</div>}
                {error && <div className="wasm-sim-error">{error}</div>}
                <div className="wasm-sim-note">{t('combat.simulator.note')} {t('combat.simulator.cachedSessionNote')}</div>

                {activeMember ? (
                  <SimulatorProfileEditor
                    key={`${activeMember.sourcePlayerId ?? 'custom'}-${safeMemberIndex}`}
                    member={activeMember}
                    index={safeMemberIndex}
                    disabled={running}
                    allMembers={members}
                    subTab={profileSubTab}
                    onSubTabChange={setProfileSubTab}
                    resolvedAttributes={resolvedAttrs.get(safeMemberIndex) ?? null}
                    resolvingPreview={resolvingPreview && preview === null}
                    onChange={next => updateMember(safeMemberIndex, next)}
                  />
                ) : (
                  <div className="sim-results-empty">{t('combat.simulator.emptyParty')}</div>
                )}
              </div>
            </section>

            {/* 右栏：模式切换、目标地点/副本、难度、时长/次数与开始推演 */}
            <section className="sim-right-column">
              <div className="sim-config-panel">
                <div className="sim-config-section sim-config-section--inline sim-mode-switcher-section">
                  <div className="sim-inline-section-row">
                    <span className="sim-inline-label">{t('combat.simulator.modeLabel')}</span>
                    <div className="sim-mode-switcher" role="tablist" aria-label={t('combat.simulator.modeLabel')}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={simMode === 'combat'}
                        disabled={running}
                        className={`sim-mode-pill ${simMode === 'combat' ? 'is-active' : ''}`}
                        onClick={() => { if (simMode !== 'combat') { setSimMode('combat'); setConfigDirty(v => v + 1) } }}
                      >
                        {t('combat.simulator.modeCombat')}
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={simMode === 'dungeon'}
                        disabled={running}
                        className={`sim-mode-pill ${simMode === 'dungeon' ? 'is-active' : ''}`}
                        onClick={() => { if (simMode !== 'dungeon') { setSimMode('dungeon'); setConfigDirty(v => v + 1) } }}
                      >
                        {t('combat.simulator.modeDungeon')}
                      </button>
                      <button type="button" role="tab" aria-selected={simMode === 'jindan'} disabled={running}
                        className={`sim-mode-pill ${simMode === 'jindan' ? 'is-active' : ''}`}
                        onClick={() => { if (simMode !== 'jindan') { setSimMode('jindan'); setConfigDirty(v => v + 1) } }}>
                        {t('combat.simulator.modeJindan')}
                      </button>
                    </div>
                  </div>
                </div>

                {simMode === 'jindan' ? (
                  <div className="sim-config-section sim-config-section--inline">
                    <div className="sim-inline-section-row">
                      <span className="sim-inline-label">{t('insight.jindan.choosePreviewPathLabel')}</span>
                      <DropdownSelect label={t('insight.jindan.choosePreviewPathLabel')} disabled={running} value={trial.pathId}
                        options={JINDAN_PATH_METAS.map(({ id }) => ({ id, label: getJindanPathName(id) }))}
                        onSelect={pathId => { setTrial({ ...trial, pathId, startWave: nextWave(pathId) }); setConfigDirty(v => v + 1) }} />
                      <span className="sim-inline-label">{t('combat.simulator.trialStart')}</span>
                      <DropdownSelect label={t('combat.simulator.trialStart')} disabled={running} value={String(trial.startWave)}
                        options={Array.from({ length: JINDAN_MAX_GRADE }, (_, i) => ({ id: String(i + 1),
                          label: t('combat.simulator.trialWave', { wave: i + 1, cloud: getTribulationCloudName(i + 1) }) }))}
                        onSelect={id => { setTrial({ ...trial, startWave: Number(id) }); setConfigDirty(v => v + 1) }} />
                    </div>
                    <div className="sim-difficulty-hint">{t(`insight.jindan.trialShort.${trial.pathId.slice(7)}`)}</div>
                    <div className="sim-inline-section-row">
                      <span className="sim-inline-label">{t('combat.simulator.trialStacks')}</span>
                      <input className="sim-input sim-input--compact" type="number" min={0} step={1} disabled={running}
                        aria-label={t('combat.simulator.trialStacks')} value={trial.failureStacks}
                        onChange={e => {
                          const failureStacks = Number(e.target.value)
                          if (Number.isSafeInteger(failureStacks) && failureStacks >= 0) {
                            setTrial({ ...trial, failureStacks }); setConfigDirty(v => v + 1)
                          }
                        }} />
                      <span className="sim-seconds-hint">{t('insight.jindan.failurePoints')} <UnitNumber prefix="+" tone="gold" value={trial.failureStacks * JINDAN_FAILURE_POINTS_PER_STACK} /></span>
                    </div>
                    <div className="sim-difficulty-hint">{t('combat.simulator.trialHint')}</div>
                  </div>
                ) : simMode === 'combat' ? (
                  <>
                    <div className="sim-config-section sim-config-section--targets">
                      <div className="sim-inline-header-bar">
                        <div className="sim-inline-title-group">
                          <span className="sim-config-title">{t('combat.simulator.targets')}</span>
                          <span className="sim-selection-count-badge">
                            {t('combat.simulator.selectedNodesCount', { count: selectedNodeIds.length })}
                          </span>
                        </div>
                        <div className="sim-inline-toolbar-controls">
                          <select
                            className="sim-select sim-select--compact"
                            aria-label={t('combat.simulator.regionFilterLabel')}
                            disabled={running}
                            value={selectedMapId}
                            onChange={e => setSelectedMapId(e.target.value)}
                          >
                            <option value="all">{t('combat.simulator.regionAll')}{localeParens(combatNodes.length)}</option>
                            {regionOptions.map(region => (
                              <option key={region.mapId} value={region.mapId}>
                                {region.mapName}{localeParens(region.count)}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className="sim-batch-btn"
                            disabled={running || filteredNodes.length === 0}
                            onClick={() => {
                              setSelectedNodeIds(prev => {
                                const merged = new Set(prev)
                                for (const n of filteredNodes) merged.add(n.id)
                                return [...merged]
                              })
                              setConfigDirty(v => v + 1)
                            }}
                          >
                            {t('combat.simulator.selectAllNodes')}
                          </button>
                          <button
                            type="button"
                            className="sim-batch-btn sim-batch-btn--clear"
                            disabled={running || selectedNodeIds.length === 0}
                            onClick={() => { setSelectedNodeIds([]); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.simulator.clearSelectedNodes')}
                          </button>
                        </div>
                      </div>

                      <div className="sim-node-multiselect-container sim-node-multiselect-container--dense">
                        {filteredNodes.length > 0 ? (
                          <div className="sim-node-cards-grid sim-node-cards-grid--dense">
                            {filteredNodes.map(node => {
                              const checked = selectedNodeSet.has(node.id)
                              const hpRegen = node.entry.effects.combatHitpointRegen ?? 0
                              const mpRegen = node.entry.effects.combatManapointRegen ?? 0
                              const dr = node.entry.effects.combatDamageReductionRatio ?? 0
                              const weaken = node.entry.effects.monsterWeakenRatio ?? 0
                              const crowded = node.entry.usages.filter(u => u.efficiency < 1)
                              const effectTexts: string[] = []
                              if (hpRegen !== 0) effectTexts.push(t('combat.simulator.nodeHpRegen', { value: hpRegen }))
                              if (mpRegen !== 0) effectTexts.push(t('combat.simulator.nodeMpRegen', { value: mpRegen }))
                              if (dr !== 0) effectTexts.push(`${t('combat.simulator.reduction')}${Math.round(dr * 100)}%`)
                              if (weaken !== 0) effectTexts.push(`${t('combat.simulator.weaken')}${Math.round(weaken * 100)}%`)
                              for (const u of crowded) {
                                effectTexts.push(t('combat.simulator.crowdedEff', { pct: Math.round(u.efficiency * 100) }))
                              }
                              return (
                                <FloatingPopover
                                  key={node.id}
                                  trigger="hover"
                                  placement="top"
                                  size="small"
                                  interactive={false}
                                  displayContents
                                  content={() => (
                                    <FloatingInfoCard
                                      title={node.name}
                                      subtitle={node.mapName}
                                      badge={effectTexts.length > 0 ? t('combat.simulator.nodeBonusCount', { count: effectTexts.length }) : undefined}
                                      badgeTone="gold"
                                      lines={effectTexts.length > 0 ? effectTexts : [t('combat.simulator.noBuildingBonus')]}
                                    />
                                  )}
                                >
                                  <label className={`sim-node-card sim-node-card--dense ${checked ? 'is-selected' : ''}`}>
                                    <div className="sim-node-card-header">
                                      <input
                                        type="checkbox"
                                        className="sim-node-checkbox"
                                        disabled={running}
                                        checked={checked}
                                        onChange={e => {
                                          setSelectedNodeIds(prev =>
                                            e.target.checked ? [...prev, node.id] : prev.filter(id => id !== node.id))
                                          setConfigDirty(v => v + 1)
                                        }}
                                      />
                                      <span className="sim-node-name">{node.name}</span>
                                      {effectTexts.length > 0 && (
                                        <span className="sim-node-bonus-pill">
                                          {t('combat.simulator.nodeBonusCount', { count: effectTexts.length })}
                                        </span>
                                      )}
                                    </div>
                                    {selectedMapId === 'all' && (
                                      <div className="sim-node-dense-tags">
                                        <span className="sim-node-map-tag">{node.mapName}</span>
                                      </div>
                                    )}
                                  </label>
                                </FloatingPopover>
                              )
                            })}
                          </div>
                        ) : (
                          <div className="sim-difficulty-hint">
                            {environment ? t('combat.simulator.noNodes') : (loadError ?? t('combat.simulator.envLoading'))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="sim-config-section sim-config-section--inline">
                      <div className="sim-inline-section-row">
                        <span className="sim-inline-label">{t('combat.simulator.difficultyLabel')}</span>
                        <div className="sim-difficulty-inline-pills">
                          {[0, 1, 2, 3, 4, 5].map(d => {
                            const checked = difficultySet.has(d)
                            return (
                              <label key={d} className={`sim-difficulty-checkbox-card sim-difficulty-pill ${checked ? 'is-checked' : ''}`}>
                                <input
                                  type="checkbox"
                                  className="sim-difficulty-checkbox"
                                  disabled={running}
                                  checked={checked}
                                  onChange={e => {
                                    setDifficulties(prev => e.target.checked ? [...prev, d] : prev.filter(x => x !== d))
                                    setConfigDirty(v => v + 1)
                                  }}
                                />
                                <span className="sim-difficulty-card-label">
                                  {d === 0 ? t('combat.simulator.difficultyDefault') : `T${d}`}
                                </span>
                              </label>
                            )
                          })}
                        </div>
                        <div className="sim-inline-actions">
                          <button
                            type="button"
                            className="sim-batch-btn"
                            disabled={running}
                            onClick={() => { setDifficulties([0, 1, 2, 3, 4, 5]); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.simulator.selectAllDifficulties')}
                          </button>
                          <button
                            type="button"
                            className="sim-batch-btn sim-batch-btn--clear"
                            disabled={running}
                            onClick={() => { setDifficulties([0]); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.simulator.resetDifficulties')}
                          </button>
                        </div>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="sim-config-section sim-config-section--targets">
                      <div className="sim-inline-header-bar">
                        <div className="sim-inline-title-group">
                          <span className="sim-config-title">{t('combat.simulator.dungeonTargets')}</span>
                          <span className="sim-selection-count-badge">
                            {t('combat.simulator.selectedNodesCount', { count: selectedDungeonIds.length })}
                          </span>
                        </div>
                        <div className="sim-inline-toolbar-controls">
                          <button
                            type="button"
                            className="sim-batch-btn"
                            disabled={running || dungeonEntries.length === 0}
                            onClick={() => {
                              dungeonInitRef.current = true
                              setSelectedDungeonIds(dungeonEntries.map(d => d.id))
                              setConfigDirty(v => v + 1)
                            }}
                          >
                            {t('combat.simulator.selectAllNodes')}
                          </button>
                          <button
                            type="button"
                            className="sim-batch-btn sim-batch-btn--clear"
                            disabled={running || selectedDungeonIds.length === 0}
                            onClick={() => {
                              dungeonInitRef.current = true
                              setSelectedDungeonIds([])
                              setConfigDirty(v => v + 1)
                            }}
                          >
                            {t('combat.simulator.clearSelectedNodes')}
                          </button>
                        </div>
                      </div>

                      <div className="sim-node-multiselect-container sim-node-multiselect-container--dense">
                        {dungeonEntries.length > 0 ? (
                          <div className="sim-node-cards-grid sim-node-cards-grid--dense sim-dungeon-cards-grid">
                            {dungeonEntries.map(dungeon => {
                              const checked = selectedDungeonSet.has(dungeon.id)
                              const hpRegen = dungeon.entry?.effects.combatHitpointRegen ?? 0
                              const mpRegen = dungeon.entry?.effects.combatManapointRegen ?? 0
                              const dr = dungeon.entry?.effects.combatDamageReductionRatio ?? 0
                              const weaken = dungeon.entry?.effects.monsterWeakenRatio ?? 0
                              const crowded = dungeon.entry?.usages.filter(u => u.efficiency < 1) ?? []
                              const effectTexts: string[] = []
                              if (hpRegen !== 0) effectTexts.push(t('combat.simulator.nodeHpRegen', { value: hpRegen }))
                              if (mpRegen !== 0) effectTexts.push(t('combat.simulator.nodeMpRegen', { value: mpRegen }))
                              if (dr !== 0) effectTexts.push(`${t('combat.simulator.reduction')}${Math.round(dr * 100)}%`)
                              for (const u of crowded) {
                                effectTexts.push(t('combat.simulator.crowdedEff', { pct: Math.round(u.efficiency * 100) }))
                              }
                              const hoverLines = effectTexts.length > 0 ? [...effectTexts] : [t('combat.simulator.noBuildingBonus')]
                              if (weaken !== 0) hoverLines.push(t('combat.simulator.dungeonIgnoreWeakenNote'))
                              return (
                                <FloatingPopover
                                  key={dungeon.id}
                                  trigger="hover"
                                  placement="top"
                                  size="small"
                                  interactive={false}
                                  displayContents
                                  content={() => (
                                    <FloatingInfoCard
                                      title={t('combat.simulator.dungeonCardTitle', { name: dungeon.name, level: dungeon.baseLevel })}
                                      subtitle={dungeon.mapName ? `${dungeon.nodeName} · ${dungeon.mapName}` : dungeon.nodeName}
                                      badge={effectTexts.length > 0 ? t('combat.simulator.nodeBonusCount', { count: effectTexts.length }) : undefined}
                                      badgeTone="gold"
                                      lines={hoverLines}
                                    />
                                  )}
                                >
                                  <label className={`sim-node-card sim-node-card--dense sim-dungeon-card ${checked ? 'is-selected' : ''}`}>
                                    <div className="sim-node-card-header">
                                      <input
                                        type="checkbox"
                                        className="sim-node-checkbox"
                                        disabled={running}
                                        checked={checked}
                                        onChange={e => {
                                          dungeonInitRef.current = true
                                          setSelectedDungeonIds(prev =>
                                            e.target.checked ? [...prev, dungeon.id] : prev.filter(id => id !== dungeon.id))
                                          setConfigDirty(v => v + 1)
                                        }}
                                      />
                                      <span className="sim-node-name">{dungeon.name}</span>
                                      <span className="sim-dungeon-lv-badge">
                                        {t('combat.simulator.dungeonBaseLevelTag', { level: dungeon.baseLevel })}
                                      </span>
                                      {effectTexts.length > 0 && (
                                        <span className="sim-node-bonus-pill">
                                          {t('combat.simulator.nodeBonusCount', { count: effectTexts.length })}
                                        </span>
                                      )}
                                    </div>
                                    <div className="sim-node-dense-tags">
                                      <span className="sim-node-map-tag">{dungeon.nodeName}</span>
                                      <span className="sim-node-map-tag">· {t('combat.simulator.dungeonWavesTag', { waves: dungeon.totalWaves })}</span>
                                    </div>
                                  </label>
                                </FloatingPopover>
                              )
                            })}
                          </div>
                        ) : (
                          <div className="sim-difficulty-hint">{t('combat.simulator.noDungeons')}</div>
                        )}
                      </div>
                    </div>

                    <div className="sim-config-section sim-config-section--inline">
                      <div className="sim-inline-header-bar">
                        <div className="sim-inline-title-group">
                          <span className="sim-inline-label">{t('combat.simulator.difficultyLabel')}</span>
                          <span className="sim-selection-count-badge">
                            {t('combat.simulator.selectedDifficultiesCount', { count: dungeonDifficulties.length })}
                          </span>
                        </div>
                        <div className="sim-inline-actions">
                          <button
                            type="button"
                            className="sim-batch-btn"
                            disabled={running}
                            onClick={() => { setDungeonDifficulties(ALL_DUNGEON_DIFFICULTIES); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.simulator.selectAllDifficulties')}
                          </button>
                          <button
                            type="button"
                            className="sim-batch-btn"
                            disabled={running}
                            onClick={() => { setDungeonDifficulties(VIRTUAL_DUNGEON_DIFFICULTIES); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.dungeon.mode.virtual')}
                          </button>
                          <button
                            type="button"
                            className="sim-batch-btn"
                            disabled={running}
                            onClick={() => { setDungeonDifficulties(REALITY_DUNGEON_DIFFICULTIES); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.dungeon.mode.reality')}
                          </button>
                          <button
                            type="button"
                            className="sim-batch-btn sim-batch-btn--clear"
                            disabled={running}
                            onClick={() => { setDungeonDifficulties([0]); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.simulator.resetDungeonDifficulty')}
                          </button>
                        </div>
                      </div>

                      <div className="sim-dungeon-diff-groups">
                        {(['virtual', 'reality'] as const).map(mode => (
                          <div key={mode} className="sim-dungeon-diff-row">
                            <span className={`sim-dungeon-mode-tag is-${mode}`}>
                              {t(`combat.dungeon.mode.${mode}`)}
                            </span>
                            <div className="sim-difficulty-inline-pills">
                              {DUNGEON_DIFFICULTIES.filter(m => m.mode === mode).map(meta => {
                                const checked = dungeonDifficultySet.has(meta.level)
                                const tierName = t(`combat.dungeon.difficulty.${meta.key}`)
                                const fullLabel = formatDungeonDiffLabel(meta.level)
                                return (
                                  <label
                                    key={meta.level}
                                    title={t('combat.dungeon.tierOptionWithCost', { name: fullLabel, cost: meta.energyCost })}
                                    className={`sim-difficulty-checkbox-card sim-difficulty-pill sim-dungeon-diff-pill is-tone-${meta.styleTone} ${checked ? 'is-checked' : ''}`}
                                  >
                                    <input
                                      type="checkbox"
                                      className="sim-difficulty-checkbox"
                                      disabled={running}
                                      checked={checked}
                                      onChange={e => {
                                        setDungeonDifficulties(prev =>
                                          e.target.checked ? [...prev, meta.level] : prev.filter(x => x !== meta.level))
                                        setConfigDirty(v => v + 1)
                                      }}
                                    />
                                    <span className="sim-difficulty-card-label">{tierName}</span>
                                    <span className="sim-difficulty-card-sub">{meta.energyCost}</span>
                                  </label>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </>
                )}

                <div className="sim-config-section sim-config-section--inline">
                  {simMode === 'jindan' ? null : simMode === 'combat' ? (
                    <div className="sim-inline-section-row">
                      <span className="sim-inline-label">{t('combat.simulator.durationTitle')}</span>
                      <div className="sim-duration-inline-presets">
                        {DURATION_PRESETS.map(seconds => (
                          <button
                            key={seconds}
                            type="button"
                            disabled={running}
                            className={`sim-preset-btn sim-preset-btn--compact ${durationSeconds === seconds ? 'is-active' : ''}`}
                            onClick={() => { setDurationSeconds(seconds); setConfigDirty(v => v + 1) }}
                          >
                            {seconds >= 3600 ? `${seconds / 3600}h` : `${seconds / 60}m`}
                          </button>
                        ))}
                      </div>
                      <div className="sim-inline-duration-custom">
                        <input
                          type="number"
                          aria-label={t('combat.simulator.customDuration')}
                          className="sim-input sim-input--compact"
                          min={1}
                          max={86400}
                          step={1}
                          disabled={running}
                          value={durationSeconds}
                          onChange={e => {
                            const v = Number(e.target.value)
                            if (Number.isFinite(v)) { setDurationSeconds(v); setConfigDirty(x => x + 1) }
                          }}
                        />
                        <span className="sim-seconds-hint">
                          {t('combat.simulator.secondsUnit')} ({(durationSeconds / 3600).toFixed(2)}{t('combat.simulator.hoursUnit')})
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="sim-inline-section-row">
                      <span className="sim-inline-label">{t('combat.simulator.repeatCountTitle')}</span>
                      <div className="sim-duration-inline-presets">
                        {DUNGEON_REPEAT_PRESETS.map(count => (
                          <button
                            key={count}
                            type="button"
                            disabled={running}
                            className={`sim-preset-btn sim-preset-btn--compact ${dungeonRepeatCount === count ? 'is-active' : ''}`}
                            onClick={() => { setDungeonRepeatCount(count); setConfigDirty(v => v + 1) }}
                          >
                            {t('combat.simulator.runsPresetLabel', { count })}
                          </button>
                        ))}
                      </div>
                      <div className="sim-inline-duration-custom">
                        <input
                          type="number"
                          aria-label={t('combat.simulator.repeatCountTitle')}
                          className="sim-input sim-input--compact"
                          min={1}
                          max={200}
                          step={1}
                          disabled={running}
                          value={dungeonRepeatCount}
                          onChange={e => {
                            const v = Number(e.target.value)
                            if (Number.isFinite(v)) { setDungeonRepeatCount(Math.trunc(v)); setConfigDirty(x => x + 1) }
                          }}
                        />
                        <span className="sim-seconds-hint">{t('combat.simulator.runsUnitHint')}</span>
                      </div>
                    </div>
                  )}
                  <div className="sim-inline-section-row">
                    <span className="sim-inline-label">{t('combat.simulator.seedTitle')}</span>
                    <div className="wasm-sim-seed sim-inline-seed-group">
                      <input
                        type="text"
                        aria-label={t('combat.simulator.seedTitle')}
                        className="sim-input sim-input--compact wasm-sim-seed-input"
                        inputMode="numeric"
                        disabled={running}
                        value={seed}
                        onChange={e => {
                          if (/^-?\d{0,19}$/.test(e.target.value)) {
                            setSeed(e.target.value)
                            setConfigDirty(v => v + 1)
                          }
                        }}
                      />
                      <button type="button" className="sim-batch-btn" disabled={running} onClick={randomSeed}>
                        {t('combat.simulator.randomSeed')}
                      </button>
                      <button type="button" className="sim-batch-btn" disabled={running} onClick={copySeed}>
                        {t('combat.simulator.copySeed')}
                      </button>
                    </div>
                  </div>
                </div>

                {error && <div className="wasm-sim-error wasm-sim-error--inline" role="alert">{error}</div>}
                <div className="sim-action-area">
                  {!running ? (
                    <>
                      <button
                        type="button"
                        className="sim-run-button"
                        disabled={Boolean(disabledReason)}
                        onClick={runAll}
                      >
                        {t('combat.simulator.startSimulation')}
                      </button>
                      {disabledReason && (
                        <div className="wasm-sim-disabled-hint">{disabledReason}</div>
                      )}
                    </>
                  ) : (
                    <div className="wasm-sim-running-bar" role="status" aria-live="polite">
                      <span className="wasm-sim-spinner" aria-hidden="true" />
                      <span className="wasm-sim-progress">
                        {progress || t('combat.simulator.initializingKernel')}
                      </span>
                      <span className="wasm-sim-elapsed">
                        {t('combat.simulator.runningElapsed', { s: (elapsedMs / 1000).toFixed(1) })}
                      </span>
                      <button type="button" className="sim-btn sim-btn--secondary" onClick={cancelRun}>
                        {t('common.cancel')}
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </section>
          </div>
        ) : (
          <div className="sim-results-layout">
            {error && <div className="wasm-sim-error" role="alert">{error}</div>}
            {staleResults && (
              <div className="wasm-sim-stale-bar">
                <span>{t('combat.simulator.staleResults')}</span>
                <button
                  type="button"
                  className="sim-btn sim-btn--primary"
                  disabled={running || Boolean(disabledReason)}
                  onClick={runAll}
                >
                  {t('combat.simulator.rerunBtn')}
                </button>
              </div>
            )}
            {results && results.length > 0 ? (
              <SimulatorResults
                results={results}
                nodeName={nodeName}
                nodeEnvMap={nodeEnvMap}
                runSeed={runStamp?.seed ?? seed}
                startedAtUnixSeconds={runStamp?.startedAtUnixSeconds ?? 0}
              />
            ) : running ? (
              <div className="sim-results-empty">
                <div className="wasm-sim-running-bar" role="status" aria-live="polite">
                  <span className="wasm-sim-spinner" aria-hidden="true" />
                  <span className="wasm-sim-progress">
                    {progress || t('combat.simulator.initializingKernel')}
                  </span>
                  <span className="wasm-sim-elapsed">
                    {t('combat.simulator.runningElapsed', { s: (elapsedMs / 1000).toFixed(1) })}
                  </span>
                  <button type="button" className="sim-btn sim-btn--secondary" onClick={cancelRun}>
                    {t('common.cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="sim-results-empty">
                <p>{t('combat.simulator.noReportHint')}</p>
              </div>
            )}
          </div>
        )}
      </div>

      {activeTab === 'config' && (
        <div className="sim-mobile-sticky-bar">
          {!running ? (
            <>
              <button
                type="button"
                className="sim-mobile-sticky-summary"
                onClick={() => setMobileConfigPane(mobileConfigPane === 'party' ? 'run' : 'party')}
              >
                <span className="sim-mobile-sticky-summary-main">{mobileRunSummary}</span>
                {disabledReason && (
                  <span className="sim-mobile-sticky-summary-hint">{disabledReason}</span>
                )}
              </button>
              <button
                type="button"
                className="sim-run-button sim-mobile-sticky-run"
                disabled={Boolean(disabledReason)}
                onClick={runAll}
              >
                {t('combat.simulator.startSimulation')}
              </button>
            </>
          ) : (
            <div className="wasm-sim-running-bar sim-mobile-sticky-running" role="status" aria-live="polite">
              <span className="wasm-sim-spinner" aria-hidden="true" />
              <span className="wasm-sim-progress">
                {progress || t('combat.simulator.initializingKernel')}
              </span>
              <span className="wasm-sim-elapsed">
                {t('combat.simulator.runningElapsed', { s: (elapsedMs / 1000).toFixed(1) })}
              </span>
              <button type="button" className="sim-btn sim-btn--secondary" onClick={cancelRun}>
                {t('common.cancel')}
              </button>
            </div>
          )}
        </div>
      )}
    </Modal>
  )
})
