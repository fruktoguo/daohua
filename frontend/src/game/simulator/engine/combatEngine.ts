import { regenerateMana } from './fabaoMana.ts'
import {
  FIRE_COVER, MIRROR, SWORDS, actionPaused, convertBurn, dispelOne, expireSummons, healingReceivedMultiplier,
  onFabaoDamage, onManaSpent, requireDecision, resolveUnitElement, stopFabao, stun, summon, tickFabao,
} from './fabaoCombat.ts'
export { chargeFabao, healingReceivedMultiplier, onManaSpent, resolveUnitElement } from './fabaoCombat.ts'
import { refreshDebuffs, trialBuff } from './jindanTrial.ts'
// 确定性战斗推进、出手决策、伤害结算、特质与触发器引擎
// 严格对应 DaoHua.Ecs.Combat.DeterministicCombatEngine / CombatActSystem / CombatPhaseSystems / CombatEventAdvanceSystem / CombatTriggerMath

import { createSeed, roundToEven } from './math.ts'
import { deterministicRollNext } from './deterministicRoll.ts'
import { attackConversionStacks } from '../../attackConversion.ts'
import { abilityAttackConversion, abilityBuffSpecs, abilityChannel, usesSupportBranch } from './buffSpecs.ts'
import {
  CombatEncounterState,
  CombatOutcome,
  CombatSide,
  CombatStatSources,
  CombatantState,
  CombatUnitStatsBook,
  buffEffectValue,
  normalizeBuffStacks,
  type AllyMark,
  type CombatAdvanceResult,
  type CombatBuffState,
  type CombatEvent,
  type CombatHitContext,
} from './combatModels.ts'
import type { SkillSlotDefinition } from './catalog.ts'
import {
  BATTLE_LIFETIME_SECONDS,
  BuffEffectChannel,
  BuffIds,
  CANTIAN_DEFENSE_RATIO,
  CANTIAN_MAGIC_RESISTANCE_RATIO,
  CombatDamageKind,
  CombatElement,
  ELEI_AD_RATIO,
  ELEI_AP_RATIO,
  ELEI_COOLDOWN_SECONDS,
  EquipmentIds,
  EquipmentPassives,
  PercentCurveMode,
  QINGMING_INITIAL_JIANYI_STACKS,
  TraitIds,
  XINGYUN_AD_RATIO,
  XINGYUN_AP_RATIO,
  XINGYUN_BURN_AD_RATIO,
  XINGYUN_BURN_AP_RATIO,
  XINGYUN_TRIGGER_AT_SECONDS,
  XUANSHU_MAX_STACKS,
  XUANSHU_PER_STACK_SKILL_BONUS_POINTS,
  XUEJI_FORMATION_ITEM_ID,
  XUEJI_STACK_BUFF_NAME,
  canTalismanCrit,
  containsTrait,
  isAttackConversionBuff,
  isBattleEquipmentBuff,
  resolveBattleActionSpeed,
  isQingtianBuff,
  mergeBuffExpiry,
  parseBuffEffects,
  parseCombatElement,
  percentMultiplier,
  shanshenbuCooldownSeconds,
  talismanCooldownSpeedPoints,
  talismanManaCostMultiplier,
  traitLevelScale,
  xueqihuadunConversionRatio,
  type CombatantStats,
} from './rules.ts'
import { evaluateTriggers, readPendingCastingAbilityId, resolveBasicAttackHolds } from './triggerEvaluator.ts'
import {
  CombatFactTracker,
  EMPTY_WAKE_MASK,
  FULL_FACT_DELTA,
  FULL_WAKE_MASK,
  UnitChannel,
  foldPendingWake,
  maskIntersects,
  resolveTriggerListWakeMask,
  type CombatFactDelta,
  type SlotWakeMask,
} from './triggerWake.ts'
import {
  SimultaneousCombatWave,
  addJianjueStacks,
  addQingtianRageStack,
  addQingtianStacks,
  limitDamageForHaste,
  type BasicHitDamageSegment,
} from './simultaneousWave.ts'
import type { AbilityBuffJson, AbilityJson, ConsumableDefinition, ConsumableStrike } from './types.ts'

export const MAX_EVENTS_PER_ADVANCE = 100_000
const SKILL_SIDE_OFFSET = 0x1000n
const ALLY_SIDE_BASE = 0x400n
const SYMMETRIC_SIDE_A_OFFSET = 0x2000n
const SYMMETRIC_SIDE_B_OFFSET = 0x3000n
const SYMMETRIC_RESOLVE_TARGET_CHANNEL = 18n
const SYMMETRIC_DECIDE_TARGET_CHANNEL = 19n
/** 全场随机技能（randomAllUnits）的目标抽取通道，与技能选敌 16/17/20+ 及触发器 64+ 通道隔离。 */
const RANDOM_ALL_UNITS_TARGET_CHANNEL = 40n
const BUFF_TICK_SECONDS = 5
const THREAT_TICK_SECONDS = 1

export function allySide(memberIndex: number): bigint {
  return memberIndex === 0 ? 0n : ALLY_SIDE_BASE + BigInt(memberIndex)
}

/** 按战斗自然时刻与槽位独立判定，不推进攻击随机流。 */
export function combatConsumableSaved(battle: CombatEncounterState, caster: CombatantState, slotIndex: number, itemId: string): boolean {
  if (!caster.stats.consumableSavePoints) return false
  const side = symmetricUnitSide(battle.seed, caster.side, caster.sideIndex)
  const channel = createSeed(itemId, 0) ^ BigInt(slotIndex)
  return deterministicRollNext(battle.seed, side, roundToEven(battle.elapsedSeconds * 1e7) / 1e7, channel) < caster.stats.consumableSavePoints / 100
}

function formationEffect(caster: CombatantState, buffId: string): number {
  const buff = caster.buffs.find(entry => entry.buffId === buffId)
  const effect = buff?.effects?.find(entry => entry.channel === BuffEffectChannel.FormationEffectPoints)
  return 1 + (effect?.value ?? 0) / 100
}

/** 对称模式随机流分组标识：按 seed 最低位在 SideA/SideB 间公平翻转，消除固定侧位偏移。 */
export function symmetricUnitSide(seed: bigint, side: CombatSide, sideIndex: number): bigint {
  const flipped = (seed & 1n) !== 0n
  const effectiveSide = flipped ? CombatEncounterState.opposite(side) : side
  const base = effectiveSide === CombatSide.SideA ? SYMMETRIC_SIDE_A_OFFSET : SYMMETRIC_SIDE_B_OFFSET
  return base + BigInt(sideIndex)
}

function getActiveWave(encounter: CombatEncounterState | null): SimultaneousCombatWave | null {
  return encounter?.activeWave instanceof SimultaneousCombatWave ? encounter.activeWave : null
}

function isTargetAlive(encounter: CombatEncounterState | null, target: CombatantState): boolean {
  const wave = getActiveWave(encounter)
  return wave ? wave.isLocallyAlive(target) : target.isAlive
}

function hasActiveAttackConversion(unit: CombatantState): boolean {
  return unit.buffs.length > 0 &&
    (unit.buffStacks(BuffIds.ShuangjiYin) > 0 || unit.buffStacks(BuffIds.ShuangjiYang) > 0)
}

// 身化五岳也须读取归零后的技能攻击，但不占用双极转换的施法互斥状态。
function usesEffectiveSkillAttack(unit: CombatantState): boolean {
  return containsTrait(unit.traits, TraitIds.Shenhuawuyue) || hasActiveAttackConversion(unit)
}

function abilityText(obj: Record<string, unknown>, key: string): string | null {
  const v = obj[key]
  return typeof v === 'string' ? v : null
}

function abilityNumber(obj: Record<string, unknown>, key: string): number {
  const v = obj[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

function abilityFlag(obj: Record<string, unknown>, key: string): boolean {
  return obj[key] === true
}

function abilityElement(ability: AbilityJson): CombatElement {
  return parseCombatElement(typeof ability.element === 'string' ? ability.element : 'none')
}

function roll(seed: bigint, side: bigint, count: number, channel: bigint): number {
  return deterministicRollNext(seed, side, count, channel)
}

export function selectTarget(
  opponents: readonly CombatantState[],
  seed: bigint,
  side: bigint,
  count: number,
  channel: bigint,
  ignoreThreat = false,
  encounter: CombatEncounterState | null = null,
): CombatantState | null {
  let aliveCount = 0
  let total = 0
  let first: CombatantState | null = null
  for (let i = 0; i < opponents.length; i++) {
    const unit = opponents[i]
    if (!isTargetAlive(encounter, unit)) continue
    if (first === null) first = unit
    aliveCount++
    total += unit.effectiveThreat
  }
  if (aliveCount === 0) return null
  if (aliveCount === 1) return first
  const r = roll(seed, side, count, channel)
  if (ignoreThreat || total <= 1e-12) {
    return pickAliveAt(opponents, Math.min(aliveCount - 1, Math.trunc(r * aliveCount)), encounter)
  }
  let ticket = r * total
  let last: CombatantState | null = null
  for (let i = 0; i < opponents.length; i++) {
    const unit = opponents[i]
    if (!isTargetAlive(encounter, unit)) continue
    last = unit
    if (ticket < unit.effectiveThreat) return unit
    ticket -= unit.effectiveThreat
  }
  return last
}

export function selectTargets(
  opponents: readonly CombatantState[],
  maxTargets: number,
  seed: bigint,
  side: bigint,
  count: number,
  channel: bigint,
  ignoreThreatOnPrimary = false,
  encounter: CombatEncounterState | null = null,
): CombatantState[] {
  const result: CombatantState[] = []
  while (result.length < maxTargets) {
    const rollCh = channel + BigInt(result.length)
    const r = roll(seed, side, count, rollCh)
    let total = 0
    let aliveRemaining = 0
    for (let i = 0; i < opponents.length; i++) {
      const unit = opponents[i]
      if (!isTargetAlive(encounter, unit) || result.includes(unit)) continue
      aliveRemaining++
      total += unit.effectiveThreat
    }
    if (aliveRemaining === 0) break
    let chosen: CombatantState | null = null
    if ((ignoreThreatOnPrimary && result.length === 0) || total <= 1e-12) {
      chosen = pickAliveExcluding(
        opponents,
        result,
        Math.min(aliveRemaining - 1, Math.trunc(r * aliveRemaining)),
        encounter,
      )
    } else {
      let ticket = r * total
      for (let i = 0; i < opponents.length; i++) {
        const unit = opponents[i]
        if (!isTargetAlive(encounter, unit) || result.includes(unit)) continue
        chosen = unit
        if (ticket < unit.effectiveThreat) break
        ticket -= unit.effectiveThreat
      }
    }
    if (chosen === null) break
    result.push(chosen)
  }
  return result
}

function pickAliveAt(
  opponents: readonly CombatantState[],
  wanted: number,
  encounter: CombatEncounterState | null = null,
): CombatantState | null {
  let seen = 0
  for (let i = 0; i < opponents.length; i++) {
    const unit = opponents[i]
    if (!isTargetAlive(encounter, unit)) continue
    if (seen++ === wanted) return unit
  }
  return null
}

function pickAliveExcluding(
  opponents: readonly CombatantState[],
  picked: readonly CombatantState[],
  wanted: number,
  encounter: CombatEncounterState | null = null,
): CombatantState | null {
  let seen = 0
  for (let i = 0; i < opponents.length; i++) {
    const unit = opponents[i]
    if (!isTargetAlive(encounter, unit) || picked.includes(unit)) continue
    if (seen++ === wanted) return unit
  }
  return null
}

export function selectEnemyTarget(
  encounter: CombatEncounterState,
  side: bigint,
  attackerCount: number,
  channel: bigint,
): CombatantState | null {
  return selectTarget(encounter.enemies, encounter.seed, side, attackerCount, channel, false, encounter)
}

export function lowestHitpointsRatioAlly(allies: readonly CombatantState[]): CombatantState | null {
  let weakest: CombatantState | null = null
  let weakestRatio = Number.POSITIVE_INFINITY
  for (let i = 0; i < allies.length; i++) {
    const ally = allies[i]
    if (!ally.isAlive) continue
    const ratio = ally.hitpoints / Math.max(1, ally.stats.maxHitpoints)
    if (weakest === null || ratio < weakestRatio) {
      weakest = ally
      weakestRatio = ratio
    }
  }
  return weakest
}

function elementBonusPoints(stats: CombatantStats, element: CombatElement): number {
  switch (element) {
    case CombatElement.Metal:
      return stats.metalDamageBonusPoints
    case CombatElement.Wood:
      return stats.woodDamageBonusPoints
    case CombatElement.Water:
      return stats.waterDamageBonusPoints
    case CombatElement.Fire:
      return stats.fireDamageBonusPoints
    case CombatElement.Earth:
      return stats.earthDamageBonusPoints
    default:
      return 0
  }
}

function elementReductionPoints(stats: CombatantStats, element: CombatElement): number {
  switch (element) {
    case CombatElement.Metal:
      return stats.metalDamageReductionPoints
    case CombatElement.Wood:
      return stats.woodDamageReductionPoints
    case CombatElement.Water:
      return stats.waterDamageReductionPoints
    case CombatElement.Fire:
      return stats.fireDamageReductionPoints
    case CombatElement.Earth:
      return stats.earthDamageReductionPoints
    default:
      return 0
  }
}

const DOUBLE_MIN_POSITIVE = 4.9406564584124654e-324 // C# double.Epsilon (Subnormal min positive)

export function applyCombatExperienceContest(
  accuracy: number,
  evasion: number,
  attackerCombatExp: number,
  defenderCombatExp: number,
): [number, number] {
  if (attackerCombatExp <= 0 && defenderCombatExp <= 0) return [accuracy, evasion]
  const denom = Math.max(defenderCombatExp, DOUBLE_MIN_POSITIVE)
  let r = attackerCombatExp / denom
  if (r < 0.1) r = 0.1
  else if (r > 10) r = 10
  if (r >= 1) {
    return [accuracy * Math.min(2, 1 + (r - 1) / 8), evasion * Math.max(0.5, 1 - (r - 1) / 16)]
  }
  const s = 1 / r
  return [accuracy * Math.max(0.5, 1 - (s - 1) / 16), evasion * Math.min(2, 1 + (s - 1) / 8)]
}

function applyCategoryResistance(rawDamage: number, resistance: number, resistanceBase: number): number {
  if (rawDamage <= 0) return 0
  return rawDamage * (resistanceBase / (resistanceBase + resistance))
}

/**
 * 闪避 vs 命中根号慢尾对抗概率（总纲 §7.7.3 第 1 条）：
 * r = E / (2A + 100)，P_miss = r³ / (1 + 0.5r²√r + r³)，E <= 0 时为 0；命中判定为 roll >= P_miss。
 * 数学等价倒数稳定式固定操作次序——防 r³ 极端溢出 Infinity/Infinity = NaN，全程无 pow，
 * sqrt 为 IEEE-754 正确舍入；与服务端 C# CalculateEvadeChance 严格同操作次序，位级一致。
 */
export function calculateEvadeChance(evasion: number, accuracy: number): number {
  if (evasion <= 0) return 0
  const hitTerm = 2.0 * accuracy + 100.0
  const r = evasion / hitTerm
  const sqrtR = Math.sqrt(r)
  const invR3 = 1.0 / (r * r * r)
  const denom = (1.0 + 0.5 / sqrtR) + invR3
  return 1.0 / denom
}

export function resolveHit(context: CombatHitContext): void {
  const encounter = context.encounter
  const target = context.target
  const side = context.side
  const abilityId = context.abilityId
  const attack = context.attackStats
  const defense = target.effectiveStats
  const physicalHit = target.incomingDamageKind(attack.damageKind) === CombatDamageKind.Physical
  const attackEffective = context.attacker.effectiveStats

  const contestRoll = roll(encounter.seed, side, context.count, 0n)
  const broken =
    attackEffective.breakPower > defense.parryResolve &&
    contestRoll <
      attackEffective.breakPower /
        (attackEffective.breakPower + defense.parryResolve + 100)
  const parried =
    defense.parryResolve > attackEffective.breakPower &&
    contestRoll <
      defense.parryResolve /
        (defense.parryResolve + attackEffective.breakPower + 100)

  let accuracy = attackEffective.accuracy * (broken ? 2 : 1) * (context.doubleAccuracy ? 2 : 1)
  const lipihuashan = abilityId === 'ability.lipihuashan'
  if (lipihuashan) accuracy *= 0.5
  let evasion = defense.evasion * (parried ? 2 : 1)
  ;[accuracy, evasion] = applyCombatExperienceContest(
    accuracy,
    evasion,
    attack.combatExperience,
    defense.combatExperience,
  )

  const hit = abilityId === 'ability.tribulation-jimie' ||
    roll(encounter.seed, side, context.count, 1n) >= calculateEvadeChance(evasion, accuracy)
  if (context.zeroDirectDamage) {
    context.hit = hit
    context.critical = false
    context.broken = broken
    context.parried = parried
    context.rawDamage = 0
    context.damage = 0
    return
  }
  const criticalPoints = attackEffective.critical * (broken ? 2 : 1)
  const critical =
    hit &&
    (lipihuashan || roll(encounter.seed, side, context.count, 2n) <
      criticalPoints / (criticalPoints + defense.criticalResistance + 100))
  let resistance = physicalHit ? defense.defense : defense.magicResistance
  resistance *= parried ? 2 : 1
  if (target.trial?.path === 'jindan.buxiu' && target === target.trial.player) resistance = 0

  const rawDamage =
    abilityId === null
      ? (attackEffective.attackPower + (context.attacker.summonSourceId === MIRROR ? attackEffective.spellAttack * 0.5 : 0)) *
        percentMultiplier(attackEffective.basicAttackBonusPoints, PercentCurveMode.Linear)
      : abilityId === SWORDS || usesEffectiveSkillAttack(context.attacker)
        ? attack.attackPower
        : attack.attackPower + context.attacker.buffTotal(BuffEffectChannel.AttackPower)
  context.rawDamage = rawDamage

  let damage = hit
    ? applyCategoryResistance(rawDamage, resistance, attack.resistanceBase)
    : 0
  damage *= percentMultiplier(
    attack.damageKind === CombatDamageKind.Physical
      ? attack.physicalDamageBonusPoints
      : attack.spellDamageBonusPoints,
    PercentCurveMode.Linear,
  )
  if (attack.element !== CombatElement.None) {
    damage *= percentMultiplier(
      elementBonusPoints(attack.element === CombatElement.Water ? attackEffective : attack, attack.element),
      PercentCurveMode.Linear,
    )
  }
  damage *= percentMultiplier(
    attack.totalDamageBonusPoints + context.attacker.buffTotal(BuffEffectChannel.DamageBonusPoints),
    PercentCurveMode.Linear,
  )
  damage *= percentMultiplier(
    physicalHit ? defense.physicalDamageReductionPoints : defense.spellDamageReductionPoints,
    PercentCurveMode.NonLinear,
  )
  if (attack.element !== CombatElement.None) {
    damage *= percentMultiplier(
      elementReductionPoints(defense, attack.element),
      PercentCurveMode.NonLinear,
    )
  }
  if (critical) {
    damage *= percentMultiplier(
      attack.criticalDamagePoints +
        context.attacker.buffTotal(BuffEffectChannel.CriticalDamagePoints),
      PercentCurveMode.Linear,
    )
  }
  damage *= percentMultiplier(
    defense.damageAbsorptionPoints +
      target.bonusAbsorptionPoints +
      target.buffTotal(BuffEffectChannel.DamageAbsorptionPoints),
    PercentCurveMode.NonLinear,
  )
  if (
    context.postFinalDamageMultiplier !== undefined &&
    context.postFinalDamageMultiplier !== 1.0
  ) {
    damage *= context.postFinalDamageMultiplier
  }
  if (hit && target.buffs.length > 0) {
    let takenBonus = target.buffTotal(BuffEffectChannel.DamageTakenBonusPoints)
    if (abilityId === null) {
      takenBonus += target.buffTotal(BuffEffectChannel.BasicAttackDamageTakenBonusPoints)
    }
    if (takenBonus !== 0) {
      damage *= percentMultiplier(takenBonus, PercentCurveMode.Linear)
    }
  }
  if (hit) {
    if (target.trial) damage *= target.trial.multiplier(target, critical, abilityId !== null)
    const fixedBonus =
      attack.fixedDamageBonus +
      (attack.damageKind === CombatDamageKind.Physical
        ? attack.fixedPhysicalDamageBonus
        : attack.fixedSpellDamageBonus)
    const fixedReduction =
      defense.fixedDamageReduction +
      (physicalHit ? defense.fixedPhysicalDamageReduction : defense.fixedSpellDamageReduction)
    damage = Math.max(0, damage + fixedBonus - fixedReduction)
  }
  context.hit = hit
  context.critical = critical
  context.broken = broken
  context.parried = parried
  context.damage = Math.max(0, damage)
}

/**
 * 计算即时打击消耗品的抗性穿甲前原始威力（与服务端 DeterministicCombatEngine.ResolveConsumableStrikePower 1:1 镜像）：
 * 归属符箓（talisman）时并入 talismanDamageBonusPoints（Linear 曲线，符箓技艺每级 +1 点）。
 */
export function resolveConsumableStrikePower(
  item: { displaySubCategory: string },
  strike: Pick<
    ConsumableStrike,
    'manaDamageRatio' | 'hitpointDamageRatio' | 'spellAttackRatio' | 'physicalAttackRatio' | 'flatDamage'
  >,
  casterStats: CombatantStats,
): number {
  let basePower =
    strike.manaDamageRatio * casterStats.maxManapoints +
    strike.hitpointDamageRatio * casterStats.maxHitpoints +
    strike.spellAttackRatio * casterStats.spellAttack +
    strike.physicalAttackRatio * casterStats.attackPower +
    strike.flatDamage
  basePower *= 1 + (casterStats.consumableEffectPoints ?? 0) / 100
  if (item.displaySubCategory !== 'talisman') return basePower
  return (
    basePower * percentMultiplier(casterStats.talismanDamageBonusPoints, PercentCurveMode.Linear)
  )
}

/** 计算怒焰符类即时消耗品施加的燃烧层数（受符箓伤害增幅 Linear 放大并向下取整，保底 1 层）。 */
export function resolveConsumableRanhunStacks(
  item: { displaySubCategory: string },
  strike: Pick<ConsumableStrike, 'ranhunBaseStacks' | 'ranhunSpellAttackRatio'>,
  casterStats: CombatantStats,
): number {
  if (strike.ranhunBaseStacks <= 0 && strike.ranhunSpellAttackRatio <= 0) return 0
  let rawStacks =
    Math.max(0, casterStats.spellAttack) * strike.ranhunSpellAttackRatio + strike.ranhunBaseStacks
  if (item.displaySubCategory === 'talisman') {
    rawStacks *= percentMultiplier(casterStats.talismanDamageBonusPoints, PercentCurveMode.Linear)
  }
  rawStacks *= 1 + (casterStats.consumableEffectPoints ?? 0) / 100
  return Math.max(1, Math.floor(rawStacks + 1e-9))
}

/** 计算消耗品实际冷却秒数（归属符箓时叠加「符法·疾」冷却加速 NonLinear 曲线）。 */
export function resolveConsumableCooldownSeconds(
  item: { displaySubCategory: string },
  consumable: Pick<ConsumableDefinition, 'cooldownSeconds'>,
  traits: readonly string[] | null | undefined,
  traitLevels?: Record<string, number> | null,
  cooldownPoints = 0,
): number {
  const speedPoints = item.displaySubCategory === 'talisman' ? talismanCooldownSpeedPoints(traits, traitLevels) : 0
  return consumable.cooldownSeconds * percentMultiplier(speedPoints, PercentCurveMode.NonLinear)
    * percentMultiplier(cooldownPoints, PercentCurveMode.NonLinear)
}

/** 计算消耗品实际灵力消耗（归属符箓且携带「符法·疾」时灵力消耗提升 300% 即 ×4.0）。 */
export function resolveConsumableManaCost(
  item: { displaySubCategory: string },
  baseManaCostRatio: number,
  casterStats: CombatantStats,
): number {
  if (baseManaCostRatio <= 0) return 0
  const mult =
    item.displaySubCategory === 'talisman' ? talismanManaCostMultiplier(casterStats.traits) : 1.0
  return baseManaCostRatio * mult * casterStats.maxManapoints
}

/** 计算消耗品实际气血消耗（按当前气血而非上限折算；「符法·疾」灵力消耗惩罚不波及本通道）。 */
export function resolveConsumableHitpointCost(
  baseHitpointCostRatio: number,
  currentHitpoints: number,
): number {
  return baseHitpointCostRatio > 0 ? baseHitpointCostRatio * currentHitpoints : 0
}

/**
 * 计算单位当前战时有效生命自动回复（每 5 秒回复量，与战内 5 秒回复跳字严格同口径）：
 * (stats.hpRegen + Σbuff.hpRegen) × (1 + Σbuff.hpRegenPostRatio)，下限截断为 0。
 */
export function resolveEffectiveHpRegen(unit: CombatantState): number {
  let hp = unit.stats.hpRegen
  let hpPost = 0
  const buffs = unit.buffs
  for (let i = 0; i < buffs.length; i++) {
    const buff = buffs[i]
    const effects = buff.effects
    if (!effects || effects.length === 0) continue
    const stacks = buff.stacks
    for (let j = 0; j < effects.length; j++) {
      const effect = effects[j]
      if (effect.channel === BuffEffectChannel.HpRegen) {
        hp += effect.value * stacks
      } else if (effect.channel === BuffEffectChannel.HpRegenPostRatio) {
        hpPost += effect.value * stacks
      }
    }
  }
  return Math.max(0, hp * (1 + hpPost))
}

/**
 * 计算即时消耗品的单次气血瞬回量：固定回复 hitpointRestore 加上按战时有效生命自动回复倍率折算、
 * 并受当前有效治疗加成（healingBonusPoints，Linear 乘区）与受疗方减疗（业火 NonLinear）修正的瞬回量。
 */
export function resolveConsumableHitpointRestore(
  flatRestore: number,
  regenRatio: number,
  caster: CombatantState | null,
): number {
  let total = flatRestore
  if (regenRatio > 0 && caster !== null) {
    const effectiveHpRegen = resolveEffectiveHpRegen(caster)
    const healingMult = percentMultiplier(
      caster.effectiveStats.effects.healingBonusPoints,
      PercentCurveMode.Linear,
    )
    total += effectiveHpRegen * regenRatio * healingMult
  }
  total *= healingReceivedMultiplier(caster)
  return Math.max(0, total)
}

/**
 * 判定直伤符箓是否命中（总纲 §20.2）：执行纯命中/闪避对抗（含战斗经验对抗修正），
 * 不参与破招/化解，走独立确定性随机通道 26。
 */
export function rollTalismanHit(
  seed: bigint,
  side: bigint,
  rollIndex: number,
  caster: CombatantState,
  target: CombatantState,
): boolean {
  const attackEff = caster.effectiveStats
  const defenseEff = target.effectiveStats
  const [accuracy, evasion] = applyCombatExperienceContest(
    attackEff.accuracy,
    defenseEff.evasion,
    caster.stats.combatExperience,
    target.stats.combatExperience,
  )
  return roll(seed, side, rollIndex, 26n) >= calculateEvadeChance(evasion, accuracy)
}

/** 判定直伤符箓是否触发暴击（仅携带「符法·破阵」时开启，走独立通道 25）。 */
export function rollTalismanCrit(
  seed: bigint,
  side: bigint,
  rollIndex: number,
  caster: CombatantState,
  target: CombatantState,
): boolean {
  if (!canTalismanCrit(caster.stats.traits)) return false
  const attackEff = caster.effectiveStats
  const defenseEff = target.effectiveStats
  if (attackEff.critical <= 0) return false
  return (
    roll(seed, side, rollIndex, 25n) <
    attackEff.critical / (attackEff.critical + defenseEff.criticalResistance + 100)
  )
}

export function resolveStrikeDamage(
  attack: CombatantStats,
  target: CombatantState,
  critical = false,
  isTalismanOrFormation = false,
): number {
  const defense = target.effectiveStats
  const physicalHit = target.incomingDamageKind(attack.damageKind) === CombatDamageKind.Physical
  const resistance = target.trial?.path === 'jindan.buxiu' && target === target.trial.player
    ? 0 : physicalHit ? defense.defense : defense.magicResistance
  const rawDamage = attack.attackPower
  let damage = applyCategoryResistance(rawDamage, resistance, attack.resistanceBase)
  damage *= percentMultiplier(
    attack.damageKind === CombatDamageKind.Physical
      ? attack.physicalDamageBonusPoints
      : attack.spellDamageBonusPoints,
    PercentCurveMode.Linear,
  )
  if (attack.element !== CombatElement.None) {
    damage *= percentMultiplier(
      elementBonusPoints(attack, attack.element),
      PercentCurveMode.Linear,
    )
  }
  damage *= percentMultiplier(attack.totalDamageBonusPoints, PercentCurveMode.Linear)
  damage *= percentMultiplier(
    physicalHit ? defense.physicalDamageReductionPoints : defense.spellDamageReductionPoints,
    PercentCurveMode.NonLinear,
  )
  if (attack.element !== CombatElement.None) {
    damage *= percentMultiplier(
      elementReductionPoints(defense, attack.element),
      PercentCurveMode.NonLinear,
    )
  }
  if (critical) {
    damage *= percentMultiplier(attack.criticalDamagePoints, PercentCurveMode.Linear)
  }
  damage *= percentMultiplier(
    defense.damageAbsorptionPoints +
      target.bonusAbsorptionPoints +
      target.buffTotal(BuffEffectChannel.DamageAbsorptionPoints),
    PercentCurveMode.NonLinear,
  )
  if (isTalismanOrFormation) {
    const talismanFormationRed = target.buffTotal(
      BuffEffectChannel.TalismanFormationDamageReductionPoints,
    )
    if (talismanFormationRed !== 0) {
      damage *= percentMultiplier(talismanFormationRed, PercentCurveMode.NonLinear)
    }
  }
  if (target.buffs.length > 0) {
    const takenBonus = target.buffTotal(BuffEffectChannel.DamageTakenBonusPoints)
    if (takenBonus !== 0) {
      damage *= percentMultiplier(takenBonus, PercentCurveMode.Linear)
    }
  }
  if (target.trial) damage *= target.trial.multiplier(target, critical, false, isTalismanOrFormation)
  const fixedBonus =
    attack.fixedDamageBonus +
    (attack.damageKind === CombatDamageKind.Physical
      ? attack.fixedPhysicalDamageBonus
      : attack.fixedSpellDamageBonus)
  const fixedReduction =
    defense.fixedDamageReduction +
    (physicalHit ? defense.fixedPhysicalDamageReduction : defense.fixedSpellDamageReduction)
  return Math.max(0, damage + fixedBonus - fixedReduction)
}

// ---------- 伤害扣血裁决与蓄意/燃魂/血气化盾/养剑术 ----------

export function applyCombatDamage(
  encounter: CombatEncounterState | null,
  attacker: CombatantState,
  target: CombatantState,
  damage: number,
  accumulateXuyi = true,
  bypassShield = false,
  basicHit: BasicHitDamageSegment | null = null,
  isDirectHit = true,
  accumulateXueji = true,
  shieldMultiplier = 1,
  elemental = true,
  healthCost = false,
  directBasic = false,
): { damage: number; actual: number } {
  // 镜像乘区在同刻分支之前只结算一次，不能折入本体面板的增减伤点数。
  if (!healthCost) {
    if (attacker.mirrorMana > 0) damage *= attacker.mirrorMana / (attacker.mirrorMana + 165_000)
    if (target.mirrorMana > 0) damage *= 1 + 495_000 / target.mirrorMana
  }
  const wave = getActiveWave(encounter)
  if (wave) {
    return wave.recordDamage(
      attacker,
      target,
      damage,
      accumulateXuyi,
      bypassShield,
      basicHit,
      isDirectHit,
      accumulateXueji,
      elemental,
      healthCost,
      directBasic,
    )
  }
  if (!target.isAlive) return { damage: 0, actual: 0 }
  let remaining = Math.max(0, damage)
  // 单次直接打击按比例抵挡（如天罡护体符）：位于抗性减伤后、护盾扣减前，且仅抵抗直接打击；一经触发立即消耗。
  if (isDirectHit && remaining > 0) {
    const blockRatio = target.buffTotal(BuffEffectChannel.NextHitDamageBlockRatio)
    if (blockRatio > 0) {
      const capRatio = target.buffTotal(BuffEffectChannel.NextHitDamageBlockMaxHpRatio)
      const maxBlock = capRatio > 0 ? target.stats.maxHitpoints * capRatio : Number.POSITIVE_INFINITY
      const blocked = Math.min(remaining * Math.min(1, blockRatio), maxBlock)
      remaining = Math.max(0, remaining - blocked)
      target.removeBuffsWhere((b) => buffEffectValue(b, BuffEffectChannel.NextHitDamageBlockRatio) > 0)
    }
  }
  let shieldAbsorbed = 0
  if (!bypassShield && target.shield > 0 && remaining > 0) {
    shieldAbsorbed = Math.min(target.shield, remaining * shieldMultiplier)
    target.shield = Math.max(0, target.shield - shieldAbsorbed)
    remaining = Math.max(0, remaining - shieldAbsorbed / shieldMultiplier)
  }
  const hpDamage = remaining > 0 ? limitDamageForHaste(attacker, target.hitpoints, remaining) : 0
  const before = target.hitpoints
  target.hitpoints = Math.max(0, before - hpDamage)
  const actual = before - target.hitpoints
  if (!healthCost) target.settleEquipmentDamage(attacker, actual, directBasic)
  if (!target.isAlive) target.shield = 0
  target.syncDerivedStacks()
  if (encounter && !healthCost) onFabaoDamage(encounter, attacker, target, actual, elemental && !basicHit?.rage)
  if (
    accumulateXuyi &&
    actual > 0 &&
    target.isAlive &&
    containsTrait(target.stats.traits, TraitIds.Xuyi)
  ) {
    const addStacks = normalizeBuffStacks(actual * traitLevelScale(target.stats.traitLevels, TraitIds.Xuyi))
    if (addStacks > 0) {
      const existing = target.buffs.find((b) => b.buffId === BuffIds.Xuyi)
      target.setBuff({
        buffId: BuffIds.Xuyi,
        expiresAtSeconds: Number.MAX_VALUE,
        stacks: (existing ? existing.stacks : 0) + addStacks,
        name: '蓄意',
        resetOnWave: true,
        missingHitpointsPerStack: 0,
        effects: null,
        statRatios: null,
        sourceUnitId: null,
      })
    }
  }
  const totalDealt = shieldAbsorbed + hpDamage
  if (!basicHit?.rage && attacker !== target && totalDealt > 0 && target.isAlive) {
    addJianjueStacks(target, 1)
  }
  if (attacker.side !== target.side && (shieldAbsorbed > 0 || actual > 0)) {
    if (basicHit) basicHit.qingtianHit.counted = true
    else addQingtianStacks(target, 1)
  }
  if (!target.isAlive) {
    target.removeBuffsWhere((b) => isQingtianBuff(b.buffId) || b.buffId === BuffIds.Shengjizhanfang)
    if (encounter) encounter.notifyAliveCountsChanged()
  }
  if (accumulateXueji && actual > 0 && encounter) {
    onUnitHpLost(encounter, target, actual, encounter.elapsedSeconds, true)
  }
  return { damage: totalDealt, actual }
}

interface PlannedXuejiBurst {
  caster: CombatantState
  target: CombatantState
  damage: number
  unmitigated: number
  element: CombatElement
}

function addXuejiStacks(caster: CombatantState, gain: number): number {
  const nextStacks = caster.buffStacks(BuffIds.Xueji) + gain
  caster.setBuff({
    buffId: BuffIds.Xueji,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks: nextStacks,
    name: XUEJI_STACK_BUFF_NAME,
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
  return nextStacks
}

function selectHighestAbsoluteHpOpponent(
  encounter: CombatEncounterState,
  caster: CombatantState,
): CombatantState | null {
  const opponents = encounter.opponentsOf(caster)
  let best: CombatantState | null = null
  let highestHp = -1
  for (let i = 0; i < opponents.length; i++) {
    const foe = opponents[i]
    if (!foe.isAlive) continue
    if (foe.hitpoints > highestHp) {
      highestHp = foe.hitpoints
      best = foe
    }
  }
  return best
}

function prepareXuejiBurst(
  caster: CombatantState,
  target: CombatantState,
  stacks: number,
): PlannedXuejiBurst {
  caster.removeBuffsWhere((b) => b.buffId === BuffIds.Xueji)
  const rawDamage =
    stacks * formationEffect(caster, BuffIds.XuejiFormation) * percentMultiplier(caster.stats.formationDamageBonusPoints, PercentCurveMode.Linear)
  const strikeElement = resolveUnitElement(caster, CombatElement.None)
  const damageBonusPoints =
    caster.stats.totalDamageBonusPoints + caster.buffTotal(BuffEffectChannel.DamageBonusPoints)
  const strikeStats: CombatantStats = {
    ...caster.effectiveStats,
    attackPower: rawDamage,
    damageKind: CombatDamageKind.Spell,
    element: strikeElement,
    totalDamageBonusPoints: damageBonusPoints,
  }
  const unmitigated = rawDamage * percentMultiplier(damageBonusPoints, PercentCurveMode.Linear)
  const damage = Math.max(0, resolveStrikeDamage(strikeStats, target, false, true))
  return { caster, target, damage, unmitigated, element: strikeElement }
}

function executePlannedXuejiBurst(
  encounter: CombatEncounterState,
  burst: PlannedXuejiBurst,
  atSeconds: number,
  directEvents: CombatEvent[] | null,
): void {
  if (!(burst.damage > 0)) return
  const { caster, target } = burst
  const settled = applyCombatDamage(
    encounter,
    caster,
    target,
    burst.damage,
    true,
    false,
    null,
    true,
    false,
  )
  applyRanhun(caster, target, burst.element, settled.actual, atSeconds, encounter)
  caster.threat += settled.damage
  const damageKind = target.incomingDamageKind(CombatDamageKind.Spell)
  encounter.statsBook?.recordHitUnit(
    caster,
    target,
    damageKind,
    settled.damage,
    Math.max(0, burst.unmitigated - settled.damage),
    burst.element,
    XUEJI_FORMATION_ITEM_ID,
  )
  const ev: CombatEvent = {
    atSeconds,
    attackerId: caster.id,
    targetId: target.id,
    damage: settled.damage,
    hit: true,
    damageKind,
    targetHitpointsAfter: target.hitpoints,
    critical: false,
    break: false,
    parried: false,
    abilityId: XUEJI_FORMATION_ITEM_ID,
    healing: 0,
    attackerManapointsAfter: caster.manapoints,
    targetManapointsAfter: target.manapoints,
    attackerShieldAfter: caster.shield,
    targetShieldAfter: target.shield,
  }
  if (directEvents !== null) {
    directEvents.push(ev)
  } else {
    ;(encounter.derivedEvents ??= []).push(ev)
  }
}

/**
 * 任意战斗单位发生实际气血扣除后调用（严格对应 DaoHua.Ecs.CombatFormationReactions.OnUnitHpLost）：
 * 为全场存活、未时间冻结的「血祭阵」布阵者叠加「血祭」层数，并在层数严格超过自身最大生命值时立即爆发。
 */
export function onUnitHpLost(
  encounter: CombatEncounterState | null,
  _victim: CombatantState,
  actualLoss: number,
  atSeconds: number,
  allowXuejiAccumulate = true,
  directEvents: CombatEvent[] | null = null,
): void {
  if (!allowXuejiAccumulate || !encounter || !(actualLoss > 0)) return
  const gain = normalizeBuffStacks(actualLoss)
  if (gain <= 0) return

  const wave = getActiveWave(encounter)
  if (wave) {
    wave.addXuejiGain(gain)
    return
  }

  const flip = encounter.isSymmetric && (encounter.seed & 1n) !== 0n
  const firstSide = flip ? encounter.sideB : encounter.sideA
  const secondSide = flip ? encounter.sideA : encounter.sideB
  const processSide = (side: readonly CombatantState[]) => {
    for (let i = 0; i < side.length; i++) {
      const caster = side[i]
      if (!caster.isAlive || caster.isTimeFrozen || caster.buffStacks(BuffIds.XuejiFormation) <= 0) {
        continue
      }
      const nextStacks = addXuejiStacks(caster, gain)
      if (!(nextStacks > caster.stats.maxHitpoints)) continue
      const target = selectHighestAbsoluteHpOpponent(encounter, caster)
      if (!target) continue
      const burst = prepareXuejiBurst(caster, target, nextStacks)
      executePlannedXuejiBurst(encounter, burst, atSeconds, directEvents)
    }
  }
  processSide(firstSide)
  processSide(secondSide)
}

/** 对称同刻波次收尾时统一结算本波累积的全场血祭层数与爆发（严格对应 CombatFormationReactions.CommitWaveXueji）。 */
function commitWaveXueji(
  encounter: CombatEncounterState,
  totalGain: number,
  atSeconds: number,
  events: CombatEvent[],
): void {
  if (!(totalGain > 0)) return
  const flip = encounter.isSymmetric && (encounter.seed & 1n) !== 0n
  const firstSide = flip ? encounter.sideB : encounter.sideA
  const secondSide = flip ? encounter.sideA : encounter.sideB
  const planned: PlannedXuejiBurst[] = []
  const collectSide = (side: readonly CombatantState[]) => {
    for (let i = 0; i < side.length; i++) {
      const caster = side[i]
      if (!caster.isAlive || caster.isTimeFrozen || caster.buffStacks(BuffIds.XuejiFormation) <= 0) {
        continue
      }
      const nextStacks = addXuejiStacks(caster, totalGain)
      if (!(nextStacks > caster.stats.maxHitpoints)) continue
      const target = selectHighestAbsoluteHpOpponent(encounter, caster)
      if (!target) continue
      planned.push(prepareXuejiBurst(caster, target, nextStacks))
    }
  }
  collectSide(firstSide)
  collectSide(secondSide)
  for (let i = 0; i < planned.length; i++) {
    if (!planned[i].target.isAlive) continue
    executePlannedXuejiBurst(encounter, planned[i], atSeconds, events)
  }
}

function buildStrikeStats(
  unit: CombatantState,
  power: number,
  kind: CombatDamageKind,
  element: CombatElement,
): CombatantStats {
  return {
    ...unit.effectiveStats,
    attackPower: power,
    damageKind: kind,
    element: resolveUnitElement(unit, element),
    totalDamageBonusPoints:
      unit.stats.totalDamageBonusPoints + unit.buffTotal(BuffEffectChannel.DamageBonusPoints),
  }
}

export function addRanhunStacks(
  attacker: CombatantState,
  target: CombatantState,
  stacks: number,
  at: number,
  encounter: CombatEncounterState | null = null,
): void {
  const normalizedStacks = normalizeBuffStacks(stacks)
  if (normalizedStacks <= 0 || !isTargetAlive(encounter, target)) return
  const wave = getActiveWave(encounter)
  const apply = () => {
    if (!target.isAlive) return
    const existing = target.buffs.find((b) => b.buffId === BuffIds.Ranhun)
    target.setBuff({
      buffId: BuffIds.Ranhun,
      expiresAtSeconds: mergeBuffExpiry(existing?.expiresAtSeconds, at + 5),
      stacks: normalizedStacks + (existing ? existing.stacks : 0),
      name: '燃烧',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [{ channel: BuffEffectChannel.FireSpellDamagePerSecond, value: 1 }],
      statRatios: null,
      sourceUnitId: attacker.id,
    })
    convertBurn(target)
  }
  if (wave) wave.deferBuffOp(apply)
  else apply()
}

export function applyRanhun(
  attacker: CombatantState,
  target: CombatantState,
  element: CombatElement,
  actual: number,
  at: number,
  encounter: CombatEncounterState | null = null,
): void {
  if (
    actual <= 0 ||
    !isTargetAlive(encounter, target) ||
    element !== CombatElement.Fire ||
    !containsTrait(attacker.stats.traits, TraitIds.Ranhun)
  ) {
    return
  }
  const stacks = Math.max(
    1,
    Math.floor(actual * 0.02 * traitLevelScale(attacker.stats.traitLevels, TraitIds.Ranhun)),
  )
  addRanhunStacks(attacker, target, stacks, at, encounter)
}

export function applyXueqihuadun(
  encounter: CombatEncounterState | null,
  unit: CombatantState,
): number {
  if (!unit.isAlive || !containsTrait(unit.stats.traits, TraitIds.Xueqihuadun)) return 0
  const threshold = unit.stats.maxHitpoints * 0.2
  if (unit.hitpoints <= threshold + 1e-9) return 0
  const excess = unit.hitpoints - threshold
  const settled = applyCombatDamage(encounter, unit, unit, excess, true, true, null, false, true, 1, false, true)
  if (settled.actual <= 0 || !unit.isAlive) return 0
  const threatOnTaken = unit.stats.effects.threatOnTakenPoints
  if (threatOnTaken > 0) {
    unit.threat += (excess * threatOnTaken) / 100.0
  }
  const shieldGain =
    settled.actual * xueqihuadunConversionRatio(unit.stats.traits, unit.stats.traitLevels)
  unit.shield += shieldGain
  return shieldGain
}

export function applyEquipmentBattleStart(unit: CombatantState): void {
  if (
    !unit.isAlive ||
    ((unit.stats.equipmentPassives ?? 0) & EquipmentPassives.QingmingJianyi) === 0
  ) {
    return
  }
  const scale = traitLevelScale(unit.stats.traitLevels, TraitIds.Yangjianshu)
  const existing = unit.buffs.find((b) => b.buffId === BuffIds.Jianyi)
  const nextStacks = (existing ? existing.stacks : 0) + QINGMING_INITIAL_JIANYI_STACKS
  const expiresAt = mergeBuffExpiry(existing?.expiresAtSeconds, 10.0)
  unit.setBuff({
    buffId: BuffIds.Jianyi,
    expiresAtSeconds: expiresAt,
    stacks: nextStacks,
    name: '剑意',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [
      { channel: BuffEffectChannel.AttackPowerPostRatio, value: 0.3 * scale },
      { channel: BuffEffectChannel.CriticalPostRatio, value: 0.3 * scale },
      { channel: BuffEffectChannel.CriticalDamagePoints, value: 30.0 * scale },
    ],
    statRatios: null,
    sourceUnitId: null,
  })
}

/** 先统计双方人数，防止先结算的一方覆盖另一方的资格。净行速为零也保留开场标记。 */
function applyQieying(encounter: CombatEncounterState): void {
  const canSteal = (u: CombatantState) => ((u.stats.equipmentPassives ?? 0) & EquipmentPassives.Qieying) && !u.buffStacks(BuffIds.Qieying)
  function count(units: readonly CombatantState[]) {
    let alive = 0, wearers = 0
    for (const u of units) if (u.isAlive) {
      alive++
      if (canSteal(u)) wearers++
    }
    return { alive, wearers }
  }
  function apply(units: readonly CombatantState[], opponents: ReturnType<typeof count>) {
    for (const unit of units) {
      if (!unit.isAlive) continue
      const steals = canSteal(unit)
      if (!steals && !opponents.wearers) continue
      const value = 10 * ((steals ? opponents.alive : 0) - opponents.wearers)
      unit.setBuff({ ...trialBuff(BuffIds.Qieying, '窃影', 1,
        [{ channel: BuffEffectChannel.ActionSpeedPoints, value }], BATTLE_LIFETIME_SECONDS), resetOnWave: false })
    }
  }
  const a = count(encounter.playerAllies), b = count(encounter.enemies)
  if (!a.wearers && !b.wearers) return
  apply(encounter.playerAllies, b)
  apply(encounter.enemies, a)
}

export function applyBattleStartReactions(encounter: CombatEncounterState): void {
  if (encounter.battleStartReactionsApplied || encounter.elapsedSeconds > 1e-12) return
  encounter.battleStartReactionsApplied = true
  applyQieying(encounter)
  for (let i = 0; i < encounter.playerAllies.length; i++) {
    applyXueqihuadun(encounter, encounter.playerAllies[i])
    applyEquipmentBattleStart(encounter.playerAllies[i])
  }
  for (let i = 0; i < encounter.enemies.length; i++) {
    applyXueqihuadun(encounter, encounter.enemies[i])
    applyEquipmentBattleStart(encounter.enemies[i])
  }
}

export function addShengjiZhanfangStacks(
  encounter: CombatEncounterState | null,
  caster: CombatantState,
  nominalHealAmount: number,
): void {
  if (
    !Number.isFinite(nominalHealAmount) ||
    nominalHealAmount <= 1e-9 ||
    !isTargetAlive(encounter, caster) ||
    !containsTrait(caster.stats.traits, TraitIds.Shengjizhanfang)
  ) {
    return
  }
  const gain = normalizeBuffStacks(
    nominalHealAmount * traitLevelScale(caster.stats.traitLevels, TraitIds.Shengjizhanfang),
  )
  if (gain <= 0) return
  const wave = getActiveWave(encounter)
  if (wave) {
    wave.addShengjiZhanfangGain(caster, gain)
    return
  }
  if (!caster.isAlive) return
  const existing = caster.buffs.find((b) => b.buffId === BuffIds.Shengjizhanfang)
  caster.setBuff({
    buffId: BuffIds.Shengjizhanfang,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks: (existing ? existing.stacks : 0) + gain,
    name: '生机绽放',
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  })
}

export function settleWaveEndShields(
  encounter: CombatEncounterState,
  events: CombatEvent[] | null = null,
): void {
  if (encounter.waveEndShieldsSettled || encounter.outcome === CombatOutcome.Running) return
  encounter.waveEndShieldsSettled = true
  const settleSide = (units: readonly CombatantState[]) => {
    for (let i = 0; i < units.length; i++) {
      const unit = units[i]
      unit.removeBuffsWhere((buff) => isQingtianBuff(buff.buffId) ||
        (encounter.isSymmetric && (isAttackConversionBuff(buff.buffId) || isBattleEquipmentBuff(buff.buffId))))
      const remainingShield = unit.shield
      unit.shield = 0
      if (
        remainingShield <= 1e-9 ||
        !unit.isAlive ||
        !containsTrait(unit.stats.traits, TraitIds.Xueqihuadun)
      ) {
        continue
      }
      // 血气化盾波末回血不再吃治疗增幅，1:1 转化并按额定盾值（含满血溢出）叠加生机绽放层数。
      const rawHeal = remainingShield
      const healed = Math.min(unit.stats.maxHitpoints - unit.hitpoints, Math.max(0, rawHeal))
      if (healed > 1e-9) {
        unit.hitpoints += healed
        unit.syncDerivedStacks()
        encounter.statsBook?.recordHealingUnit(unit, false, healed, TraitIds.Xueqihuadun)
        events?.push({
          atSeconds: encounter.elapsedSeconds,
          attackerId: unit.id,
          targetId: unit.id,
          damage: 0,
          hit: true,
          damageKind: CombatDamageKind.Physical,
          targetHitpointsAfter: unit.hitpoints,
          critical: false,
          break: false,
          parried: false,
          abilityId: TraitIds.Xueqihuadun,
          healing: healed,
          attackerManapointsAfter: unit.manapoints,
          targetManapointsAfter: unit.manapoints,
          attackerShieldAfter: 0,
          targetShieldAfter: 0,
        })
      }
      addShengjiZhanfangStacks(encounter, unit, rawHeal)
    }
  }
  settleSide(encounter.playerAllies)
  settleSide(encounter.enemies)
}

function emitTraitOnHit(
  context: CombatHitContext,
  derivedEvents: CombatEvent[],
): void {
  if (!context.hit || !context.attacker.isAlive) return
  const wave = getActiveWave(context.encounter)
  applyRanhun(
    context.attacker,
    context.target,
    context.attackStats.element,
    context.actualDamage,
    context.atSeconds,
    context.encounter,
  )
  const attacker = context.attacker
  if (!containsTrait(attacker.stats.traits, TraitIds.Xuyi)) return
  const buff = attacker.buffs.find((b) => b.buffId === BuffIds.Xuyi)
  if (!buff || buff.stacks <= attacker.stats.maxHitpoints) return
  if (wave && !wave.tryConsumeXuyi(attacker)) return
  if (wave) {
    wave.deferBuffOp(() => attacker.removeBuffsWhere((b) => b.buffId === BuffIds.Xuyi), 'remove')
  } else {
    attacker.removeBuffsWhere((b) => b.buffId === BuffIds.Xuyi)
  }
  const opponents = context.encounter.opponentsOf(attacker)

  const splashElement = resolveUnitElement(attacker, CombatElement.None)
  const burst = (target: CombatantState, primary: boolean) => {
    const strikeElement = primary ? CombatElement.None : splashElement
    const rawDamage = primary
      ? buff.stacks
      : resolveStrikeDamage(
          buildStrikeStats(attacker, buff.stacks, CombatDamageKind.Physical, strikeElement),
          target,
        )
    const settled = applyCombatDamage(context.encounter, attacker, target, rawDamage, false)
    if (attacker.side !== target.side) {
      if (wave) wave.addThreatDelta(attacker, settled.damage)
      else attacker.threat += settled.damage
    }
    context.encounter.statsBook?.recordHitUnit(
      attacker,
      target,
      primary ? CombatDamageKind.True : CombatDamageKind.Physical,
      settled.damage,
      primary ? 0 : Math.max(0, buff.stacks - settled.damage),
      strikeElement,
      TraitIds.Xuyi,
    )
    derivedEvents.push({
      atSeconds: context.atSeconds,
      attackerId: attacker.id,
      targetId: target.id,
      damage: settled.damage,
      hit: true,
      damageKind: primary ? CombatDamageKind.True : CombatDamageKind.Physical,
      targetHitpointsAfter: target.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: TraitIds.Xuyi,
      healing: 0,
      attackerManapointsAfter: attacker.manapoints,
      targetManapointsAfter: target.manapoints,
      attackerShieldAfter: attacker.shield,
      targetShieldAfter: target.shield,
    })
  }

  if (isTargetAlive(context.encounter, context.target)) burst(context.target, true)
  for (let i = 0; i < opponents.length; i++) {
    const opp = opponents[i]
    if (isTargetAlive(context.encounter, opp) && opp !== context.target) burst(opp, false)
  }
}

function tickRanhun(
  encounter: CombatEncounterState,
  target: CombatantState,
  at: number,
  events: CombatEvent[],
): void {
  if (!target.isAlive) return
  const buffs = target.buffs
  for (let i = 0; i < buffs.length; i++) {
    const buff = buffs[i]
    let dotValue = 0
    if (buff.effects) {
      for (let j = 0; j < buff.effects.length; j++) {
        if (buff.effects[j].channel === BuffEffectChannel.FireSpellDamagePerSecond) {
          dotValue = buff.effects[j].value
          break
        }
      }
    }
    const power = dotValue * buff.stacks
    if (power <= 0 || buff.expiresAtSeconds + 1e-9 < at) continue
    const source = encounter.findUnit(buff.sourceUnitId)
    if (!source) {
      throw new Error(`持续伤害缺少战斗来源: ${buff.sourceUnitId ?? 'null'}`)
    }
    const attack = buildStrikeStats(source, power, CombatDamageKind.Spell, CombatElement.Fire)
    const damage = resolveStrikeDamage(attack, target)
    const settled = applyCombatDamage(encounter, source, target, damage, true, false, null, false)
    // 友方燃烧（如雷劫友伤施加）跳伤不计威胁（总纲 §7.8.1）。
    if (source.side !== target.side) source.threat += settled.damage
    const damageKind = target.incomingDamageKind(attack.damageKind)
    encounter.statsBook?.recordHitUnit(
      source,
      target,
      damageKind,
      settled.damage,
      Math.max(0, power - settled.damage),
      attack.element,
      TraitIds.Ranhun,
    )
    events.push({
      atSeconds: at,
      attackerId: source.id,
      targetId: target.id,
      damage: settled.damage,
      hit: true,
      damageKind,
      targetHitpointsAfter: target.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: TraitIds.Ranhun,
      healing: 0,
      attackerManapointsAfter: source.manapoints,
      targetManapointsAfter: target.manapoints,
      attackerShieldAfter: source.shield,
      targetShieldAfter: target.shield,
    })
    break
  }
  tickYehuo(encounter, target, at, events)
  if (
    at > 1e-9 &&
    target.isAlive &&
    containsTrait(target.stats.traits, TraitIds.Yangjianshu) &&
    (target.lastDirectDamageAtSeconds < 0 || at - target.lastDirectDamageAtSeconds >= 1.0 - 1e-9)
  ) {
    const scale = traitLevelScale(target.stats.traitLevels, TraitIds.Yangjianshu)
    const existing = target.buffs.find((b) => b.buffId === BuffIds.Jianyi)
    const nextStacks = (existing ? existing.stacks : 0) + 1
    const expiresAt = mergeBuffExpiry(existing?.expiresAtSeconds, at + 10.0)
    target.setBuff({
      buffId: BuffIds.Jianyi,
      expiresAtSeconds: expiresAt,
      stacks: nextStacks,
      name: '剑意',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [
        { channel: BuffEffectChannel.AttackPowerPostRatio, value: 0.3 * scale },
        { channel: BuffEffectChannel.CriticalPostRatio, value: 0.3 * scale },
        { channel: BuffEffectChannel.CriticalDamagePoints, value: 30.0 * scale },
      ],
      statRatios: null,
      sourceUnitId: null,
    })
  }
}

function tickYehuo(
  encounter: CombatEncounterState,
  target: CombatantState,
  at: number,
  events: CombatEvent[],
): void {
  if (!target.isAlive || target.buffs.length === 0) return
  let yehuo: CombatBuffState | null = null
  for (let i = 0; i < target.buffs.length; i++) {
    const b = target.buffs[i]
    if (
      b.stacks > 0 &&
      buffEffectValue(b, BuffEffectChannel.YehuoBurnPerSecond) > 0 &&
      b.expiresAtSeconds + 1e-9 >= at
    ) {
      yehuo = b
      break
    }
  }
  if (!yehuo) return
  const ratio = buffEffectValue(yehuo, BuffEffectChannel.YehuoBurnPerSecond)
  const eff = target.effectiveStats
  const power =
    (eff.attackPower + eff.spellAttack + eff.defense + eff.magicResistance) * ratio * yehuo.stacks
  if (power <= 0) return
  const source =
    encounter.findUnit(yehuo.sourceUnitId) ??
    (encounter.enemies.length > 0 ? encounter.enemies[0] : target)
  const attack = buildStrikeStats(source, power, CombatDamageKind.Spell, CombatElement.Fire)
  const damage = resolveStrikeDamage(attack, target)
  const settled = applyCombatDamage(encounter, source, target, damage, true, false, null, false)
  if (source.side !== target.side) source.threat += settled.damage
  const damageKind = target.incomingDamageKind(attack.damageKind)
  encounter.statsBook?.recordHitUnit(
    source,
    target,
    damageKind,
    settled.damage,
    Math.max(0, power - settled.damage),
    attack.element,
    yehuo.buffId,
  )
  events.push({
    atSeconds: at,
    attackerId: source.id,
    targetId: target.id,
    damage: settled.damage,
    hit: true,
    damageKind,
    targetHitpointsAfter: target.hitpoints,
    critical: false,
    break: false,
    parried: false,
    abilityId: yehuo.buffId,
    healing: 0,
    attackerManapointsAfter: source.manapoints,
    targetManapointsAfter: target.manapoints,
    attackerShieldAfter: source.shield,
    targetShieldAfter: target.shield,
  })
}

// ---------- 内联命中触发器管线（Strict Order: 50 -> 100 -> 110 -> 200 -> 300 -> 400） ----------

function triggerHpDrain(context: CombatHitContext, points: number, derivedEvents: CombatEvent[]): void {
  if (!context.hit || context.damage <= 0 || !context.attacker.isAlive) return
  if (points <= 0) return
  const rawHeal =
    ((context.damage * points) / 100) *
    percentMultiplier(context.attacker.effectiveStats.effects.healingBonusPoints, PercentCurveMode.Linear) *
    healingReceivedMultiplier(context.attacker)
  if (rawHeal <= 0) return
  const wave = getActiveWave(context.encounter)
  if (wave) {
    wave.recordHeal(context.attacker, context.attacker, rawHeal, CombatStatSources.HpDrain, -1, 'hpDrain')
    derivedEvents.push({
      atSeconds: context.atSeconds,
      attackerId: context.attacker.id,
      targetId: context.attacker.id,
      damage: 0,
      hit: true,
      damageKind: context.attackStats.damageKind,
      targetHitpointsAfter: context.attacker.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: context.abilityId,
      healing: rawHeal,
      attackerManapointsAfter: null,
      targetManapointsAfter: null,
    })
    return
  }
  const healing = Math.min(context.attacker.stats.maxHitpoints - context.attacker.hitpoints, rawHeal)
  if (healing <= 0) return
  context.attacker.hitpoints += healing
  context.attacker.syncDerivedStacks()
  context.encounter.statsBook?.recordHealingUnit(context.attacker, false, healing, CombatStatSources.HpDrain)
  derivedEvents.push({
    atSeconds: context.atSeconds,
    attackerId: context.attacker.id,
    targetId: context.attacker.id,
    damage: 0,
    hit: true,
    damageKind: context.attackStats.damageKind,
    targetHitpointsAfter: context.attacker.hitpoints,
    critical: false,
    break: false,
    parried: false,
    abilityId: context.abilityId,
    healing,
    attackerManapointsAfter: null,
    targetManapointsAfter: null,
  })
}

function triggerManaDrain(context: CombatHitContext, points: number): void {
  if (!context.hit || context.damage <= 0 || !context.attacker.isAlive) return
  if (points <= 0) return
  const wave = getActiveWave(context.encounter)
  if (wave) {
    const drainedWave = Math.min(wave.getEffectiveMana(context.target), (context.damage * points) / 100)
    if (drainedWave <= 0) return
    wave.addManaDelta(context.target, -drainedWave)
    wave.addManaDelta(context.attacker, drainedWave)
    return
  }
  const drained = Math.min(context.target.manapoints, (context.damage * points) / 100)
  if (drained <= 0) return
  context.target.manapoints -= drained
  context.attacker.manapoints = Math.min(
    context.attacker.stats.maxManapoints,
    context.attacker.manapoints + drained,
  )
}

function triggerDamageReflect(
  context: CombatHitContext,
  derivedEvents: CombatEvent[],
): void {
  if (!context.hit || context.damage <= 0) return
  const reflectorStats = context.target.effectiveStats
  const points = reflectorStats.effects.damageReflectPoints
  if (points <= 0) return
  if (!isTargetAlive(context.encounter, context.attacker)) return
  const rawDamage = ((reflectorStats.defense + reflectorStats.magicResistance) * points) / 100
  const attackerStats = context.attacker.effectiveStats
  const damage = applyCategoryResistance(rawDamage, attackerStats.defense, reflectorStats.resistanceBase)
    * percentMultiplier(attackerStats.physicalDamageReductionPoints, PercentCurveMode.NonLinear)
    * (context.attacker.trial?.cloud === context.attacker ? context.attacker.trial.multiplier(context.attacker, false, false) : 1)
  if (damage <= 0) return
  const reflected = applyCombatDamage(context.encounter, context.target, context.attacker, damage, true, false, null, true, true, 1, false).damage
  const wave = getActiveWave(context.encounter)
  if (wave) wave.addThreatDelta(context.target, reflected)
  else context.target.threat += reflected
  context.encounter.statsBook?.recordHitUnit(
    context.target,
    context.attacker,
    CombatDamageKind.Physical,
    reflected,
    Math.max(0, rawDamage - reflected),
    CombatElement.None,
    CombatStatSources.Reflect,
  )
  derivedEvents.push({
    atSeconds: context.atSeconds,
    attackerId: context.target.id,
    targetId: context.attacker.id,
    damage: reflected,
    hit: true,
    damageKind: CombatDamageKind.Physical,
    targetHitpointsAfter: context.attacker.hitpoints,
    critical: false,
    break: false,
    parried: false,
    abilityId: null,
    healing: 0,
    attackerManapointsAfter: context.target.manapoints,
    targetManapointsAfter: context.attacker.manapoints,
    attackerShieldAfter: context.target.shield,
    targetShieldAfter: context.attacker.shield,
  })
}

function triggerThreatOnTaken(context: CombatHitContext, points: number): void {
  if (!context.hit || points <= 0) return
  const gained = (context.rawDamage * points) / 100
  if (gained <= 0) return
  const wave = getActiveWave(context.encounter)
  if (wave) wave.addThreatDelta(context.target, gained)
  else context.target.threat += gained
}

/** 天雷与血煞共用伤害、吸血与统计。只有自然命中反应才抽样、扣灵并写冷却。 */
function executeReactiveFormations(encounter: CombatEncounterState, ally: CombatantState, target: CombatantState,
  at: number, derivedEvents: CombatEvent[], naturalRoll?: () => boolean, reselect?: () => CombatantState | null): void {
  const wave = getActiveWave(encounter)
  if (ally.buffStacks('formation.tianlei') > 0) {
    const canTrigger =
      ally.lastTianleiTriggerAtSeconds < 0 ||
      at - ally.lastTianleiTriggerAtSeconds >= 1.0 - 1e-9
    const manaCost = ally.stats.maxManapoints * 0.01
    const availMana = wave ? wave.getEffectiveMana(ally) : ally.manapoints
    if (!naturalRoll || (canTrigger && availMana >= manaCost && naturalRoll())) {
      if (naturalRoll) {
        if (wave) wave.addManaDelta(ally, -manaCost)
        else ally.manapoints = Math.max(0, ally.manapoints - manaCost)
        onManaSpent(ally, manaCost, wave)
        ally.lastTianleiTriggerAtSeconds = at
      }
      // 阵法伤害增幅在抗性穿甲前并入第一层原始威力（阵法技艺每级 +1 点）；不放大耗蓝代价。
      const rawDamage =
        (ally.effectiveStats.spellAttack * 0.5 + 10) *
        formationEffect(ally, 'formation.tianlei') * percentMultiplier(ally.stats.formationDamageBonusPoints, PercentCurveMode.Linear)
      const strikeElement = resolveUnitElement(ally, CombatElement.Wood)
      const damageBonusPoints =
        ally.stats.totalDamageBonusPoints + ally.buffTotal(BuffEffectChannel.DamageBonusPoints)
      const strikeStats: CombatantStats = {
        ...ally.effectiveStats,
        attackPower: rawDamage,
        damageKind: CombatDamageKind.Spell,
        element: strikeElement,
        totalDamageBonusPoints: damageBonusPoints,
      }
      const unmitigatedTianlei =
        rawDamage * percentMultiplier(damageBonusPoints, PercentCurveMode.Linear)
      const rawDmg = Math.max(0, resolveStrikeDamage(strikeStats, target, false, true))
      if (rawDmg > 0) {
        const settled = applyCombatDamage(encounter, ally, target, rawDmg)
        const actualDamage = settled.actual
        applyRanhun(ally, target, strikeElement, actualDamage, at, encounter)
        if (wave) wave.addThreatDelta(ally, settled.damage)
        else ally.threat += settled.damage
        const damageKind = target.incomingDamageKind(CombatDamageKind.Spell)
        encounter.statsBook?.recordHitUnit(
          ally,
          target,
          damageKind,
          settled.damage,
          Math.max(0, unmitigatedTianlei - settled.damage),
          strikeElement,
          'item.tianlei-formation-disk',
        )
        derivedEvents.push({
          atSeconds: at,
          attackerId: ally.id,
          targetId: target.id,
          damage: settled.damage,
          hit: true,
          damageKind,
          targetHitpointsAfter: target.hitpoints,
          critical: false,
          break: false,
          parried: false,
          abilityId: 'item.tianlei-formation-disk',
          healing: 0,
          attackerManapointsAfter: ally.manapoints,
          targetManapointsAfter: target.manapoints,
          attackerShieldAfter: ally.shield,
          targetShieldAfter: target.shield,
        })
      }
    }
  }

  if (!isTargetAlive(encounter, target)) {
    const next = reselect?.()
    if (!next) return
    target = next
  }

  if (ally.buffStacks('formation.xuesha') > 0) {
    const canTrigger =
      ally.lastXueshaTriggerAtSeconds < 0 ||
      at - ally.lastXueshaTriggerAtSeconds >= 1.0 - 1e-9
    if (!naturalRoll || (canTrigger && naturalRoll())) {
      if (naturalRoll) ally.lastXueshaTriggerAtSeconds = at
      // 阵法伤害增幅在抗性穿甲前并入第一层原始威力（阵法技艺每级 +1 点）；不放大自损代价，吸血随实伤自然联动。
      const rawDamage =
        ally.stats.maxHitpoints *
        0.1 *
        formationEffect(ally, 'formation.xuesha') * percentMultiplier(ally.stats.formationDamageBonusPoints, PercentCurveMode.Linear)
      const strikeElement = resolveUnitElement(ally, CombatElement.None)
      const strikeStats: CombatantStats = {
        ...ally.effectiveStats,
        attackPower: rawDamage,
        damageKind: CombatDamageKind.Physical,
        element: strikeElement,
        totalDamageBonusPoints:
          ally.stats.totalDamageBonusPoints + ally.buffTotal(BuffEffectChannel.DamageBonusPoints),
      }
      const rawDmg = Math.max(0, resolveStrikeDamage(strikeStats, target, false, true))
      if (rawDmg > 0) {
        const settled = applyCombatDamage(encounter, ally, target, rawDmg)
        const actualDamage = settled.actual
        applyRanhun(ally, target, strikeElement, actualDamage, at, encounter)
        const rawHeal =
          actualDamage *
          percentMultiplier(
            ally.effectiveStats.effects.healingBonusPoints,
            PercentCurveMode.Linear,
          ) *
          healingReceivedMultiplier(ally)
        let heal: number
        if (wave) {
          heal = rawHeal
          wave.recordHeal(ally, ally, rawHeal, 'item.xuesha-formation-disk', -1, 'hpDrain')
        } else {
          heal = Math.min(ally.stats.maxHitpoints - ally.hitpoints, rawHeal)
          if (heal > 0) {
            ally.hitpoints += heal
            ally.syncDerivedStacks()
            encounter.statsBook?.recordHealingUnit(ally, false, heal, 'item.xuesha-formation-disk')
          }
        }
        if (wave) wave.addThreatDelta(ally, settled.damage)
        else ally.threat += settled.damage
        const unmitigatedXuesha =
          rawDamage *
          percentMultiplier(strikeStats.totalDamageBonusPoints, PercentCurveMode.Linear)
        encounter.statsBook?.recordHitUnit(
          ally,
          target,
          CombatDamageKind.Physical,
          settled.damage,
          Math.max(0, unmitigatedXuesha - settled.damage),
          strikeElement,
          'item.xuesha-formation-disk',
        )
        // 伤害与自疗分帧发出（与后端 CombatTriggerMath 同口径）：避免战报把自疗归到敌方名下。
        derivedEvents.push({
          atSeconds: at,
          attackerId: ally.id,
          targetId: target.id,
          damage: settled.damage,
          hit: true,
          damageKind: CombatDamageKind.Physical,
          targetHitpointsAfter: target.hitpoints,
          critical: false,
          break: false,
          parried: false,
          abilityId: 'item.xuesha-formation-disk',
          healing: 0,
          attackerManapointsAfter: ally.manapoints,
          targetManapointsAfter: target.manapoints,
          attackerShieldAfter: ally.shield,
          targetShieldAfter: target.shield,
        })
        if (heal > 0) {
          derivedEvents.push({
            atSeconds: at,
            attackerId: ally.id,
            targetId: ally.id,
            damage: 0,
            hit: true,
            damageKind: CombatDamageKind.Physical,
            targetHitpointsAfter: ally.hitpoints,
            critical: false,
            break: false,
            parried: false,
            abilityId: 'item.xuesha-formation-disk',
            healing: heal,
            attackerManapointsAfter: ally.manapoints,
            targetManapointsAfter: ally.manapoints,
            attackerShieldAfter: ally.shield,
            targetShieldAfter: ally.shield,
          })
        }
      }
    }
  }
}

function triggerFormationReactiveStrike(
  context: CombatHitContext,
  derivedEvents: CombatEvent[],
  rollState: { ch: bigint },
): void {
  const encounter = context.encounter
  if (!context.hit || context.damage <= 0 || !isTargetAlive(encounter, context.target)) return
  const wave = getActiveWave(encounter)
  const allies = encounter.opponentsOf(context.target)
  for (let i = 0; i < allies.length; i++) {
    const ally = allies[i]
    if (!isTargetAlive(encounter, ally) || !isTargetAlive(encounter, context.target)) continue

    executeReactiveFormations(encounter, ally, context.target, context.atSeconds, derivedEvents,
      () => roll(encounter.seed, context.side, context.count, rollState.ch++) < 0.2)
  }

  // 3. 镇岳玄阵盘：自身存活受击时（1s 内置 CD），对攻击方触发土系物理阵法反震 (60% Armor + 40% MagicResistance) × 阵法增伤
  const defender = context.target
  const attacker = context.attacker
  if (
    isTargetAlive(encounter, defender) &&
    defender.buffStacks('formation.zhenyue') > 0 &&
    defender !== attacker &&
    isTargetAlive(encounter, attacker)
  ) {
    const canTrigger =
      defender.lastZhenyueTriggerAtSeconds < 0 ||
      context.atSeconds - defender.lastZhenyueTriggerAtSeconds >= 1.0 - 1e-9
    if (canTrigger) {
      defender.lastZhenyueTriggerAtSeconds = context.atSeconds
      const eff = defender.effectiveStats
      const rawDamage =
        (eff.defense * 0.6 + eff.magicResistance * 0.4) *
        formationEffect(defender, 'formation.zhenyue') * percentMultiplier(defender.stats.formationDamageBonusPoints, PercentCurveMode.Linear)
      if (rawDamage > 0) {
        const strikeElement = resolveUnitElement(defender, CombatElement.Earth)
        const strikeStats: CombatantStats = {
          ...eff,
          attackPower: rawDamage,
          damageKind: CombatDamageKind.Physical,
          element: strikeElement,
          totalDamageBonusPoints:
            defender.stats.totalDamageBonusPoints + defender.buffTotal(BuffEffectChannel.DamageBonusPoints),
        }
        const rawDmg = Math.max(0, resolveStrikeDamage(strikeStats, attacker, false, true))
        if (rawDmg > 0) {
          const settled = applyCombatDamage(encounter, defender, attacker, rawDmg)
          const dealtDamage = settled.damage
          applyRanhun(defender, attacker, strikeElement, settled.actual, context.atSeconds, encounter)
          if (wave) wave.addThreatDelta(defender, dealtDamage)
          else defender.threat += dealtDamage
          encounter.statsBook?.recordHitUnit(
            defender,
            attacker,
            CombatDamageKind.Physical,
            dealtDamage,
            Math.max(0, rawDamage - dealtDamage),
            strikeElement,
            'item.zhenyue-formation-disk',
          )
          derivedEvents.push({
            atSeconds: context.atSeconds,
            attackerId: defender.id,
            targetId: attacker.id,
            damage: dealtDamage,
            hit: true,
            damageKind: CombatDamageKind.Physical,
            targetHitpointsAfter: attacker.hitpoints,
            critical: false,
            break: false,
            parried: false,
            abilityId: 'item.zhenyue-formation-disk',
            healing: 0,
            attackerManapointsAfter: defender.manapoints,
            targetManapointsAfter: attacker.manapoints,
            attackerShieldAfter: defender.shield,
            targetShieldAfter: attacker.shield,
          })
        }
      }
    }
  }
}

function collectPeriodicFormationCasters(
  units: readonly CombatantState[],
  casters: CombatantState[],
): void {
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    if (!unit.isAlive || unit.isTimeFrozen) continue
    if (
      unit.buffStacks('formation.gengjin') > 0 ||
      unit.buffStacks('formation.fentian') > 0 ||
      unit.buffStacks('formation.zhenyue') > 0
    ) {
      casters.push(unit)
    }
  }
}

function pickHighestThreatAlive(
  encounter: CombatEncounterState,
  units: readonly CombatantState[],
): CombatantState | null {
  let best: CombatantState | null = null
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    if (!isTargetAlive(encounter, unit)) continue
    if (best === null || unit.effectiveThreat > best.effectiveThreat) best = unit
  }
  return best
}

function executePeriodicFormationsForUnit(
  encounter: CombatEncounterState,
  caster: CombatantState,
  at: number,
  events: CombatEvent[],
  free = false,
): void {
  if (!caster.isAlive) return
  const wave = getActiveWave(encounter)
  const opponents = encounter.opponentsOf(caster)
  const formationMult = percentMultiplier(caster.stats.formationDamageBonusPoints, PercentCurveMode.Linear)

  // 1. 庚金剑阵盘：每 5s 耗 2% MaxMP，对最高威胁存活敌方斩出 (180% AD + 25) × 阵法增伤 金系物理重击
  if (caster.buffStacks('formation.gengjin') > 0) {
    const manaCost = free ? 0 : caster.stats.maxManapoints * 0.02
    const availMana = wave ? wave.getEffectiveMana(caster) : caster.manapoints
    const target = pickHighestThreatAlive(encounter, opponents)
    if (target !== null && availMana >= manaCost - 1e-9) {
      if (wave) wave.addManaDelta(caster, -manaCost)
      else caster.manapoints = Math.max(0, caster.manapoints - manaCost)
      onManaSpent(caster, manaCost, wave)
      const eff = caster.effectiveStats
      const rawDamage = (eff.attackPower * 1.8 + 25.0) * formationMult * formationEffect(caster, 'formation.gengjin')
      const strikeElement = resolveUnitElement(caster, CombatElement.Metal)
      const strikeStats: CombatantStats = {
        ...eff,
        attackPower: rawDamage,
        damageKind: CombatDamageKind.Physical,
        element: strikeElement,
        totalDamageBonusPoints:
          caster.stats.totalDamageBonusPoints + caster.buffTotal(BuffEffectChannel.DamageBonusPoints),
      }
      const rawDmg = Math.max(0, resolveStrikeDamage(strikeStats, target, false, true))
      if (rawDmg > 0) {
        const settled = applyCombatDamage(encounter, caster, target, rawDmg)
        const dealtDamage = settled.damage
        applyRanhun(caster, target, strikeElement, settled.actual, at, encounter)
        if (wave) wave.addThreatDelta(caster, dealtDamage)
        else caster.threat += dealtDamage
        encounter.statsBook?.recordHitUnit(
          caster,
          target,
          CombatDamageKind.Physical,
          dealtDamage,
          Math.max(0, rawDamage - dealtDamage),
          strikeElement,
          'item.gengjin-formation-disk',
        )
        events.push({
          atSeconds: at,
          attackerId: caster.id,
          targetId: target.id,
          damage: dealtDamage,
          hit: true,
          damageKind: CombatDamageKind.Physical,
          targetHitpointsAfter: target.hitpoints,
          critical: false,
          break: false,
          parried: false,
          abilityId: 'item.gengjin-formation-disk',
          healing: 0,
          attackerManapointsAfter: caster.manapoints,
          targetManapointsAfter: target.manapoints,
          attackerShieldAfter: caster.shield,
          targetShieldAfter: target.shield,
        })
      }
    }
  }

  // 2. 焚天炎阵盘：每 5s 耗 4% MaxMP，对全体存活敌方降下 (120% AP + 10% MaxMP) × 阵法增伤 火系术法轰击
  if (caster.buffStacks('formation.fentian') > 0) {
    const manaCost = free ? 0 : caster.stats.maxManapoints * 0.04
    const availMana = wave ? wave.getEffectiveMana(caster) : caster.manapoints
    let hasAliveOpponent = false
    for (let i = 0; i < opponents.length; i++) {
      if (isTargetAlive(encounter, opponents[i])) {
        hasAliveOpponent = true
        break
      }
    }
    if (hasAliveOpponent && availMana >= manaCost - 1e-9) {
      if (wave) wave.addManaDelta(caster, -manaCost)
      else caster.manapoints = Math.max(0, caster.manapoints - manaCost)
      onManaSpent(caster, manaCost, wave)
      const eff = caster.effectiveStats
      const rawDamage = (eff.spellAttack * 1.2 + caster.stats.maxManapoints * 0.1) * formationMult * formationEffect(caster, 'formation.fentian')
      const strikeElement = resolveUnitElement(caster, CombatElement.Fire)
      const strikeStats: CombatantStats = {
        ...eff,
        attackPower: rawDamage,
        damageKind: CombatDamageKind.Spell,
        element: strikeElement,
        totalDamageBonusPoints:
          caster.stats.totalDamageBonusPoints + caster.buffTotal(BuffEffectChannel.DamageBonusPoints),
      }
      for (let i = 0; i < opponents.length; i++) {
        const foe = opponents[i]
        if (!isTargetAlive(encounter, foe)) continue
        const rawDmg = Math.max(0, resolveStrikeDamage(strikeStats, foe, false, true))
        if (rawDmg <= 0) continue
        const settled = applyCombatDamage(encounter, caster, foe, rawDmg)
        const dealtDamage = settled.damage
        applyRanhun(caster, foe, strikeElement, settled.actual, at, encounter)
        if (wave) wave.addThreatDelta(caster, dealtDamage)
        else caster.threat += dealtDamage
        const damageKind = foe.incomingDamageKind(CombatDamageKind.Spell)
        encounter.statsBook?.recordHitUnit(
          caster,
          foe,
          damageKind,
          dealtDamage,
          Math.max(0, rawDamage - dealtDamage),
          strikeElement,
          'item.fentian-formation-disk',
        )
        events.push({
          atSeconds: at,
          attackerId: caster.id,
          targetId: foe.id,
          damage: dealtDamage,
          hit: true,
          damageKind,
          targetHitpointsAfter: foe.hitpoints,
          critical: false,
          break: false,
          parried: false,
          abilityId: 'item.fentian-formation-disk',
          healing: 0,
          attackerManapointsAfter: caster.manapoints,
          targetManapointsAfter: foe.manapoints,
          attackerShieldAfter: caster.shield,
          targetShieldAfter: foe.shield,
        })
      }
    }
  }

  // 3. 镇岳玄阵盘：每 5s 耗 2% MaxMP，为自身凝结 5% MaxHP 永久战内护盾
  if (caster.buffStacks('formation.zhenyue') > 0) {
    const manaCost = free ? 0 : caster.stats.maxManapoints * 0.02
    const availMana = wave ? wave.getEffectiveMana(caster) : caster.manapoints
    const shieldGain = caster.stats.maxHitpoints * 0.05
    if (shieldGain > 0 && availMana >= manaCost - 1e-9) {
      if (wave) wave.addManaDelta(caster, -manaCost)
      else caster.manapoints = Math.max(0, caster.manapoints - manaCost)
      onManaSpent(caster, manaCost, wave)
      if (wave) wave.addShieldGain(caster, shieldGain)
      else caster.shield += shieldGain
    }
  }
}

/** 只引动布阵者自己的主动事件，不推进自然周期，也不触发镇岳反震或血祭。 */
export function triggerActiveFormations(encounter: CombatEncounterState, caster: CombatantState,
  targets: readonly CombatantState[], events: CombatEvent[]): void {
  if (!caster.isAlive || caster.isTimeFrozen) return
  const opponents = encounter.opponentsOf(caster)
  const select = () => targets.find(u => opponents.includes(u) && isTargetAlive(encounter, u)) ?? pickHighestThreatAlive(encounter, opponents)
  const target = select()
  if (target) executeReactiveFormations(encounter, caster, target, encounter.elapsedSeconds, events, undefined, select)
  executePeriodicFormationsForUnit(encounter, caster, encounter.elapsedSeconds, events, true)
}

export function onTalismanUsed(encounter: CombatEncounterState, caster: CombatantState, targets: readonly CombatantState[] = []): void {
  if (!((caster.stats.equipmentPassives ?? 0) & EquipmentPassives.FuyinZhuzhen)) return
  const events = encounter.derivedEvents ??= []
  triggerActiveFormations(encounter, caster, targets, events)
  if (!encounter.activeWave) {
    interruptDeadUnits(encounter)
    if (encounter.outcome === CombatOutcome.Running) applyOutcomePhase(encounter, events)
  }
}

function tickPeriodicFormations(
  encounter: CombatEncounterState,
  at: number,
  events: CombatEvent[],
): void {
  const casters: CombatantState[] = []
  const flipOrder = encounter.isSymmetric && (encounter.seed & 1n) !== 0n
  const firstSide = flipOrder ? encounter.enemies : encounter.playerAllies
  const secondSide = flipOrder ? encounter.playerAllies : encounter.enemies
  collectPeriodicFormationCasters(firstSide, casters)
  collectPeriodicFormationCasters(secondSide, casters)
  if (casters.length === 0) return

  if (encounter.isSymmetric && casters.length > 1 && encounter.activeWave === null) {
    const wave = new SimultaneousCombatWave(events.length)
    encounter.activeWave = wave
    try {
      for (let i = 0; i < casters.length; i++) {
        wave.beginActor()
        executePeriodicFormationsForUnit(encounter, casters[i], at, events)
      }
    } finally {
      encounter.activeWave = null
    }
    wave.commit(encounter, events, (gain) => commitWaveXueji(encounter, gain, at, events))
    return
  }

  for (let i = 0; i < casters.length; i++) {
    executePeriodicFormationsForUnit(encounter, casters[i], at, events)
  }
}

function emitEquipmentOnHit(
  context: CombatHitContext,
  derivedEvents: CombatEvent[],
): void {
  const attacker = context.attacker
  if (
    !context.hit ||
    !context.critical ||
    !attacker.isAlive ||
    ((attacker.stats.equipmentPassives ?? 0) & EquipmentPassives.Elei) === 0
  ) {
    return
  }
  const encounter = context.encounter
  if (!isTargetAlive(encounter, context.target)) return
  if (
    attacker.lastEleiTriggerAtSeconds >= 0 &&
    context.atSeconds - attacker.lastEleiTriggerAtSeconds < ELEI_COOLDOWN_SECONDS - 1e-9
  ) {
    return
  }

  attacker.lastEleiTriggerAtSeconds = context.atSeconds
  const eff = attacker.effectiveStats
  const power = eff.attackPower * ELEI_AD_RATIO + eff.spellAttack * ELEI_AP_RATIO
  if (power <= 0) return

  const strikeElement = resolveUnitElement(attacker, CombatElement.Wood)
  const strikeStats = buildStrikeStats(attacker, power, CombatDamageKind.Spell, strikeElement)
  const damage = resolveStrikeDamage(strikeStats, context.target)
  equipmentStrike(encounter, attacker, context.target, power, damage, context.target.incomingDamageKind(strikeStats.damageKind),
    strikeElement, EquipmentIds.ChanghuPendant, context.atSeconds, derivedEvents, context.friendlyFire)
}

function equipmentStrike(encounter: CombatEncounterState, attacker: CombatantState, target: CombatantState,
  power: number, rawDamage: number, damageKind: CombatDamageKind, strikeElement: CombatElement, itemId: string,
  at: number, derivedEvents: CombatEvent[], friendlyFire = false): void {
  const wave = getActiveWave(encounter)
  const settled = applyCombatDamage(encounter, attacker, target, rawDamage)
  if (strikeElement !== CombatElement.None) applyRanhun(attacker, target, strikeElement, settled.actual, at, encounter)
  if (!friendlyFire) {
    if (wave) wave.addThreatDelta(attacker, settled.damage)
    else attacker.threat += settled.damage
  }
  encounter.statsBook?.recordHitUnit(
    attacker,
    target,
    damageKind,
    settled.damage,
    Math.max(0, power - settled.damage),
    strikeElement,
    itemId,
  )
  derivedEvents.push({
    atSeconds: at,
    attackerId: attacker.id,
    targetId: target.id,
    damage: settled.damage,
    hit: true,
    damageKind,
    targetHitpointsAfter: target.hitpoints,
    critical: false,
    break: false,
    parried: false,
    abilityId: itemId,
    healing: 0,
    attackerManapointsAfter: attacker.manapoints,
    targetManapointsAfter: target.manapoints,
    attackerShieldAfter: attacker.shield,
    targetShieldAfter: target.shield,
  })
}

function drainPendingTriggers(encounter: CombatEncounterState): void {
  const pending = encounter.pendingTriggers
  if (pending.length === 0) return
  // 同次命中的 Attacker 与 Target 可能各自衍生事件，保持同一个 _rollChannel (自 64 起) 与 DerivedEvents 共享
  const derivedByContext = new Map<CombatHitContext, { events: CombatEvent[]; rollState: { ch: bigint } }>()

  for (let i = 0; i < pending.length; i++) {
    const trig = pending[i]
    let state = derivedByContext.get(trig.hitContext)
    if (!state) {
      state = { events: [], rollState: { ch: 64n } }
      derivedByContext.set(trig.hitContext, state)
    }
    const ctx = trig.hitContext
    const isAttacker = trig.attacker === ctx.attacker
    // 注意：EmitHitTriggers 入队序先 Attacker 条目（Order 50, 60, 100, 110）再 Target 条目（Order 200, 300, 400）
    if (isAttacker) {
      emitTraitOnHit(ctx, state.events)
      emitEquipmentOnHit(ctx, state.events)
      triggerHpDrain(ctx, ctx.attacker.stats.effects.hpDrainPoints + ctx.attacker.buffStacks('buff.zhuyingjue') * 0.5, state.events)
      triggerManaDrain(ctx, ctx.attacker.stats.effects.mpDrainPoints)
    } else {
      triggerDamageReflect(ctx, state.events)
      triggerThreatOnTaken(ctx, ctx.target.stats.effects.threatOnTakenPoints)
      triggerFormationReactiveStrike(ctx, state.events, state.rollState)
    }

    // Attacker 处理不会写入主事件灵力，Target 是该 Hit 的末尾条（等价于 Settle）；友伤只有 Attacker 条，由其收尾。
    if (!isAttacker || ctx.friendlyFire) {
      const mainEv = trig.events[trig.mainEventIndex]
      mainEv.attackerManapointsAfter = ctx.attacker.manapoints
      mainEv.targetManapointsAfter = ctx.target.manapoints
      mainEv.attackerShieldAfter = ctx.attacker.shield
      mainEv.targetShieldAfter = ctx.target.shield
      for (let d = 0; d < state.events.length; d++) {
        trig.events.push(state.events[d])
      }
    }
  }
  pending.length = 0
}

// ---------- 出手系统（CombatActSystem） ----------

function initialBuffStacks(
  buff: AbilityBuffJson,
  caster: CombatantState,
  target: CombatantState,
  growth: number,
): number {
  const hasFixedBaseStacks = Object.prototype.hasOwnProperty.call(buff, 'baseStacks')
  const baseStacks =
    typeof buff.baseStacks === 'number' && Number.isFinite(buff.baseStacks)
      ? Math.max(1, normalizeBuffStacks(buff.baseStacks))
      : 1.0
  const missingPerStack = abilityNumber(buff, 'missingHitpointsPerStack')
  if (missingPerStack > 0) {
    const missing = Math.max(0, target.stats.maxHitpoints - target.hitpoints)
    return Math.floor((missing * growth) / missingPerStack + 1e-9)
  }
  const spellAttackPercent = abilityNumber(buff, 'spellAttackStackPercent')
  if (spellAttackPercent > 0) {
    const extraStacks = Math.max(0, caster.effectiveStats.spellAttack) * spellAttackPercent * growth
    const healingMult = percentMultiplier(
      caster.effectiveStats.effects.healingBonusPoints,
      PercentCurveMode.Linear,
    )
    const totalStacks = (baseStacks + extraStacks) * healingMult
    return Math.max(1, Math.floor(totalStacks + 1e-9))
  }
  const resistancePerStack = abilityNumber(buff, 'resistancePerStack')
  if (resistancePerStack > 0) {
    const resistance = caster.stats.defense + caster.stats.magicResistance
    const ratio = abilityNumber(buff, 'resistanceStackRatio')
    return baseStacks + Math.floor((resistance * ratio * growth) / resistancePerStack + 1e-9)
  }
  // 与服务端 InitialStacks 同式：纯固定层数型 Buff 的成长只放大最终总层数并向上取整。
  return hasFixedBaseStacks
    ? Math.max(1, Math.ceil(baseStacks * growth - 1e-9))
    : baseStacks
}

export function grantAbilityBuff(
  buff: AbilityBuffJson,
  caster: CombatantState,
  target: CombatantState,
  grantedAtSeconds: number,
  levelGrowth: number,
  abilityId: string,
  encounter: CombatEncounterState | null = null,
  includeCasterSkillBonus = true,
  stacksOverride: number | null = null,
): void {
  const wave = getActiveWave(encounter)
  if (!wave && !target.isAlive) return
  // 与后端 CombatActSystem.GrantBuff 严格对齐：在调用当刻（Phase 1 波初快照）立即求值成长乘区、层数与效果快照，
  // 同刻波次仅经 wave.deferBuffOp 延迟最终层数合并写回与跨单位唤醒，确保同刻顺序无关。
  const baseBuffId = abilityText(buff, 'buffId') ?? `ability-buff:${abilityId}`
  const policy = abilityText(buff, 'stackPolicy') ?? 'capped'
  const buffId = policy === 'perCaster' ? `${baseBuffId}:${caster.id}` : baseBuffId
  const missingPerStack = abilityNumber(buff, 'missingHitpointsPerStack')
  const spellStackPercent = abilityNumber(buff, 'spellAttackStackPercent')
  const resistancePerStack = abilityNumber(buff, 'resistancePerStack')
  const hasFixedBaseStacks = Object.prototype.hasOwnProperty.call(buff, 'baseStacks')
  const hasStackDerivation = missingPerStack > 0 || spellStackPercent > 0 || resistancePerStack > 0 || hasFixedBaseStacks
  const noLevelGrowth = abilityFlag(buff, 'noLevelGrowth')
  const effectiveLevelGrowth = noLevelGrowth ? 1.0 : levelGrowth

  const skillMult = includeCasterSkillBonus && !noLevelGrowth
    ? percentMultiplier(caster.effectiveStats.skillBonusPoints, PercentCurveMode.Linear)
    : 1.0
  const growth = effectiveLevelGrowth * skillMult
  const effectGrowth = hasStackDerivation ? 1.0 : effectiveLevelGrowth
  const initialStacks = stacksOverride ?? initialBuffStacks(buff, caster, target, growth)
  const proposedExpiry = grantedAtSeconds + Math.max(0, abilityNumber(buff, 'durationSeconds'))

  const grant: CombatBuffState = {
    buffId,
    expiresAtSeconds: proposedExpiry,
    stacks: initialStacks,
    name: abilityText(buff, 'name') ?? baseBuffId,
    resetOnWave: buff.resetOnWave === true,
    missingHitpointsPerStack: missingPerStack > 0 ? missingPerStack / growth : 0,
    effects: parseBuffEffects(buff, effectGrowth),
    statRatios: null,
    sourceUnitId: caster.id,
  }
  // replace（新值覆盖）：以本次授予层数作为封顶，累加后恒为新层数（总纲 §7.9.5.1）。
  const stackCap =
    policy === 'replace' ? initialStacks : Math.max(1, normalizeBuffStacks(abilityNumber(buff, 'maxStacks')))

  const apply = () => {
    if (!target.isAlive) return
    const existing = target.buffs.find((b) => b.buffId === buffId)
    let nextStacks = initialStacks
    if (existing) {
      nextStacks =
        policy === 'maxKeep'
          ? Math.max(existing.stacks, initialStacks)
          : Math.min(stackCap, existing.stacks + initialStacks)
    }
    const mergedExpiry = mergeBuffExpiry(existing?.expiresAtSeconds, proposedExpiry)
    target.setBuff({ ...grant, stacks: nextStacks, expiresAtSeconds: mergedExpiry })
    if (caster !== target && caster.skillWakePending) {
      for (let i = 0; i < caster.skillWakePending.length; i++) {
        const cur = caster.skillWakePending[i]
        caster.skillWakePending[i] = {
          ...cur,
          allySide: cur.allySide | UnitChannel.Buff,
          enemySide: cur.enemySide | UnitChannel.Buff,
        }
      }
    }
    target.syncDerivedStacks()
  }
  if (wave) wave.deferBuffOp(apply)
  else apply()
}

export function notifyUnitAttacked(
  encounter: CombatEncounterState | null,
  _attacker: CombatantState,
  target: CombatantState,
  at: number,
): void {
  if (!isTargetAlive(encounter, target)) return
  const pending = target.pendingSkillIndex
  if (pending < 0 || pending >= target.skills.length) return
  const slot = target.skills[pending]
  const buffSpecs = abilityBuffSpecs(slot.ability, 'channelingAttackedBuff', 'channelingAttackedBuffs')
  if (buffSpecs.length === 0) return
  const abilityId = abilityText(slot.ability, 'id') ?? ''
  const levelGrowth = 1 + 0.02 * (Math.max(1, slot.level) - 1)
  for (const buffSpec of buffSpecs) {
    grantAbilityBuff(buffSpec, target, target, at, levelGrowth, abilityId, encounter)
  }
}

function consumeJianyiAfterDirectDamage(
  encounter: CombatEncounterState,
  caster: CombatantState,
): void {
  caster.lastDirectDamageAtSeconds = encounter.elapsedSeconds
  if (caster.buffStacks(BuffIds.Jianyi) <= 0) return
  const wave = getActiveWave(encounter)
  if (wave) wave.deferBuffOp(() => caster.removeBuffsWhere((b) => b.buffId === BuffIds.Jianyi), 'remove')
  else caster.removeBuffsWhere((b) => b.buffId === BuffIds.Jianyi)
}

function qingtianRagePower(attacker: CombatantState, stacks: number): number {
  const { defense, magicResistance } = attacker.effectiveStats
  return (defense + magicResistance) * 0.1 * stacks
}

function calculateExtraPhysicalDamage(power: number, resistanceBase: number, target: CombatantState): number {
  const stats = target.effectiveStats
  const damage = applyCategoryResistance(power, stats.defense, resistanceBase) *
    percentMultiplier(stats.physicalDamageReductionPoints, PercentCurveMode.NonLinear) *
    percentMultiplier(
      stats.damageAbsorptionPoints + target.bonusAbsorptionPoints +
        target.buffTotal(BuffEffectChannel.DamageAbsorptionPoints),
      PercentCurveMode.NonLinear,
    )
  return Math.max(0, damage - (stats.fixedDamageReduction + stats.fixedPhysicalDamageReduction))
}

function chantDamageMultiplier(unit: CombatantState, originalSeconds: number): number {
  return containsTrait(unit.traits, TraitIds.Daoguanzhiwang)
    ? 1 + 0.1 * traitLevelScale(unit.traitLevels, TraitIds.Daoguanzhiwang) * originalSeconds
    : 1
}

function resolveAttack(
  encounter: CombatEncounterState,
  attacker: CombatantState,
  target: CombatantState,
  side: bigint,
  at: number,
  events: CombatEvent[],
  statsOverride: CombatantStats | null = null,
  countOverride: number | null = null,
  abilityId: string | null = null,
  doubleAccuracy = false,
  abilityNameOverride: string | null = null,
  extraRanhunStacks = 0,
  zeroDirectDamage = false,
  onHitBuffs: readonly AbilityBuffJson[] | null = null,
  levelGrowth = 1,
  postFinalDamageMultiplier = 1.0,
  friendlyFire = false,
  ability?: AbilityJson,
  followup = false,
): boolean {
  if (!attacker.isAlive || !isTargetAlive(encounter, target)) return false
  const wave = getActiveWave(encounter)
  let rawAttackStats = statsOverride ?? attacker.stats
  const burnStacks = abilityId === 'ability.weihaijue' ? target.buffStacks(BuffIds.Ranhun) : 0
  if (burnStacks) rawAttackStats = { ...rawAttackStats, attackPower: rawAttackStats.attackPower + burnStacks * 3 }
  const resolvedElement = resolveUnitElement(attacker, rawAttackStats.element)
  const attackStats =
    resolvedElement === rawAttackStats.element
      ? rawAttackStats
      : { ...rawAttackStats, element: resolvedElement }
  const context: CombatHitContext = {
    encounter,
    attacker,
    target,
    attackStats,
    abilityId,
    doubleAccuracy,
    zeroDirectDamage,
    postFinalDamageMultiplier: abilityId === null
      ? chantDamageMultiplier(attacker, attacker.stats.attackIntervalSeconds)
      : postFinalDamageMultiplier,
    friendlyFire,
    side,
    count: countOverride ?? attacker.attackCount,
    atSeconds: at,
    broken: false,
    parried: false,
    hit: false,
    critical: false,
    rawDamage: 0,
    damage: 0,
    actualDamage: 0,
  }
  resolveHit(context)
  // 只消费命中之前的燃烧，保留本次命中新增的层数。
  if (burnStacks && context.hit) target.removeBuffsWhere(b => b.buffId === BuffIds.Ranhun)
  const oldRage = abilityId === null ? attacker.buffStacks(BuffIds.QingtianRage) : 0
  // 主段伤害可以改变双抗叠层。附伤的两方数值必须在主段落账前读取。
  const ragePower = oldRage > 0 && context.hit ? qingtianRagePower(attacker, oldRage) : 0
  const rageDamage = ragePower > 0 ? calculateExtraPhysicalDamage(ragePower, attackStats.resistanceBase, target) : 0
  const linkedHit = rageDamage > 0 ? { counted: false } : null
  // 同刻互击要等统一落账，虚拟扣血不代表最终扣血。
  const basic = abilityId === null && context.hit && attacker.side !== target.side
  const settled = applyCombatDamage(encounter, attacker, target, context.damage, true, false,
    linkedHit ? { qingtianHit: linkedHit, rage: false } : null, true, true,
    ability ? Math.max(1, abilityNumber(ability, 'shieldDamageMultiplier')) : 1, true, false, basic)
  context.damage = settled.damage
  context.actualDamage = settled.actual
  let dealtDirectDamage = context.hit && context.damage > 0
  const damageKind = target.incomingDamageKind(attackStats.damageKind)
  encounter.statsBook?.recordHitUnit(
    attacker,
    target,
    damageKind,
    context.damage,
    context.hit ? Math.max(0, context.rawDamage - context.damage) : 0,
    context.attackStats.element,
    abilityId ?? CombatStatSources.BasicAttack,
  )
  attacker.attackCount += 1
  // 友伤不累积威胁（总纲 §7.8.1）。
  if (!friendlyFire) {
    if (wave) wave.addThreatDelta(attacker, context.damage)
    else attacker.threat += context.damage
  }
  const mainEventIndex = events.length
  events.push({
    atSeconds: at,
    attackerId: attacker.id,
    targetId: target.id,
    damage: context.damage,
    hit: context.hit,
    damageKind,
    targetHitpointsAfter: target.hitpoints,
    critical: context.critical,
    break: context.broken,
    parried: context.parried,
    abilityId,
    abilityNameOverride,
    healing: 0,
    attackerManapointsAfter: null,
    targetManapointsAfter: null,
    attackerShieldAfter: attacker.shield,
    targetShieldAfter: target.shield,
  })
  if (linkedHit && isTargetAlive(encounter, target)) {
    const extra = applyCombatDamage(encounter, attacker, target, rageDamage, false, false,
      { qingtianHit: linkedHit, rage: true })
    if (extra.damage > 0) {
      dealtDirectDamage = true
      if (wave) wave.addThreatDelta(attacker, extra.damage)
      else attacker.threat += extra.damage
      encounter.statsBook?.recordHitUnit(
        attacker, target, CombatDamageKind.Physical, extra.damage, Math.max(0, ragePower - extra.damage),
        CombatElement.None, TraitIds.Qingtianzhinu,
      )
      events.push({
        atSeconds: at,
        attackerId: attacker.id,
        targetId: target.id,
        damage: extra.damage,
        hit: true,
        damageKind: CombatDamageKind.Physical,
        targetHitpointsAfter: target.hitpoints,
        critical: false,
        break: false,
        parried: false,
        abilityId: TraitIds.Qingtianzhinu,
        healing: 0,
        attackerManapointsAfter: attacker.manapoints,
        targetManapointsAfter: target.manapoints,
        attackerShieldAfter: attacker.shield,
        targetShieldAfter: target.shield,
      })
    }
  }
  if (!wave && linkedHit?.counted) addQingtianStacks(target, 1)
  encounter.pendingTriggers.push({ attacker, target, hitContext: context, events, mainEventIndex })
  // 友伤只派发攻击方侧反应；受击方侧（反伤/受击涨威胁/阵盘反击）不生效。
  if (!friendlyFire) {
    encounter.pendingTriggers.push({ attacker: target, target: attacker, hitContext: context, events, mainEventIndex })
  }
  drainPendingTriggers(encounter)
  if (oldRage > 0) {
    if (wave) wave.deferBuffOp(() => addQingtianRageStack(attacker, oldRage))
    else addQingtianRageStack(attacker, oldRage)
  }
  if (
    !context.hit &&
    !friendlyFire &&
    isTargetAlive(encounter, target) &&
    containsTrait(target.stats.traits, TraitIds.Shanshenbu)
  ) {
    const shanshenCd = shanshenbuCooldownSeconds(target.stats.traits, target.stats.traitLevels)
    if (
      target.lastShanshenbuTriggerAtSeconds < 0 ||
      at - target.lastShanshenbuTriggerAtSeconds >= shanshenCd - 1e-9
    ) {
      target.lastShanshenbuTriggerAtSeconds = at
      const grantYixing = () => {
        if (!target.isAlive) return
        const cur = target.buffs.find((b) => b.buffId === BuffIds.Yixing)
        const nextStacks = Math.min(99, (cur ? cur.stacks : 0) + 1)
        const exp = mergeBuffExpiry(cur?.expiresAtSeconds, at + 5.0)
        target.setBuff({
          buffId: BuffIds.Yixing,
          expiresAtSeconds: exp,
          stacks: nextStacks,
          name: '移形',
          resetOnWave: true,
          missingHitpointsPerStack: 0,
          effects: [{ channel: BuffEffectChannel.EvasionPostRatio, value: 1.0 }],
          statRatios: null,
          sourceUnitId: null,
        })
      }
      if (wave) wave.deferBuffOp(grantYixing)
      else grantYixing()
    }
  }
  if (context.hit && extraRanhunStacks > 0) {
    addRanhunStacks(attacker, target, extraRanhunStacks, at, encounter)
  }
  if (context.hit && isTargetAlive(encounter, target) && onHitBuffs && onHitBuffs.length > 0) {
    for (let i = 0; i < onHitBuffs.length; i++) {
      grantAbilityBuff(onHitBuffs[i], attacker, target, at, levelGrowth, abilityId ?? '', encounter)
    }
  }
  if (context.hit && isTargetAlive(encounter, target)) {
    if (abilityId === 'ability.jieliuzhan') {
      if (wave) wave.stuns.push(target)
      else stun(encounter, target)
    }
    if (abilityId === 'ability.sanhua' && !followup && dispelOne(target)) {
      resolveAttack(encounter, attacker, target, side, at, events, statsOverride, context.count + 1,
        abilityId, false, null, 0, false, null, 1, 1, false, undefined, true)
    }
  }
  if (context.hit && ability && target.isAlive) {
    const burn = abilityNumber(ability, 'burnCurrentManaRatio') * target.manapoints
    if (burn > 1e-9) {
      target.manapoints -= burn
      const extra = applyCombatDamage(encounter, attacker, target, burn, true, false, null, false, true, 1, false)
      trialDamageEvent(encounter, attacker, target, extra.damage, abilityId!, at, events)
    }
    if (target.isAlive && abilityFlag(ability, 'extendAllDebuffs')) refreshDebuffs(target, at)
  }
  if (dealtDirectDamage && !abilityId && target.trial?.path === 'jindan.qianren' && target === target.trial.cloud && target.isAlive) {
    target.setBuff(trialBuff(BuffIds.Suiyun, '碎云', Math.min(50, target.buffStacks(BuffIds.Suiyun) + 1),
      [{ channel: BuffEffectChannel.BasicAttackDamageTakenBonusPoints, value: 2 }]))
  }
  return dealtDirectDamage
}

/** 吞噬状态：统计并移除己方与对方全部存活单位身上指定状态的层数，返回吞噬总层数（总纲 §7.8.5）。 */
function devourBuff(encounter: CombatEncounterState, caster: CombatantState, buffId: string): number {
  if (isAttackConversionBuff(buffId) || isBattleEquipmentBuff(buffId)) return 0
  const wave = getActiveWave(encounter)
  let total = 0
  const collect = (units: readonly CombatantState[]) => {
    for (let i = 0; i < units.length; i++) {
      const unit = units[i]
      if (!isTargetAlive(encounter, unit)) continue
      const stacks = unit.buffStacks(buffId)
      if (stacks <= 0) continue
      total += stacks
      if (wave) wave.deferBuffOp(() => unit.removeBuffsWhere((b) => b.buffId === buffId), 'remove')
      else unit.removeBuffsWhere((b) => b.buffId === buffId)
    }
  }
  collect(encounter.alliesOf(caster))
  collect(encounter.opponentsOf(caster))
  return total
}

function applyAttackConversion(
  encounter: CombatEncounterState,
  caster: CombatantState,
  conversion: NonNullable<ReturnType<typeof abilityAttackConversion>>,
  level: number,
): void {
  const carry = {
    ...conversion,
    stacks: attackConversionStacks(conversion.buffId === BuffIds.ShuangjiYin, level),
    effects: null,
    expiresAtSeconds: encounter.elapsedSeconds + 60,
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    statRatios: null,
    sourceUnitId: caster.id,
  }
  const apply = () => {
    if (!caster.isAlive) return
    caster.setBuff(carry)
    caster.syncDerivedStacks()
  }
  const wave = getActiveWave(encounter)
  if (wave) wave.deferBuffOp(apply)
  else apply()
}

function castSkill(
  encounter: CombatEncounterState,
  caster: CombatantState,
  allies: readonly CombatantState[],
  opponents: readonly CombatantState[],
  target: CombatantState | null,
  slot: SkillSlotDefinition,
  slotIndex: number,
  side: bigint,
  events: CombatEvent[],
): void {
  const wave = getActiveWave(encounter)
  const ability = slot.ability
  const karma = abilityFlag(ability, 'channelKarmaPerDebuffKind')
  if (karma && target) {
    const kinds = target.countDebuffs()
    if (kinds) caster.setBuff(trialBuff(BuffIds.Yinguo, '因果', caster.buffStacks(BuffIds.Yinguo) + kinds, [
      { channel: BuffEffectChannel.AttackPowerPostRatio, value: .1 },
      { channel: BuffEffectChannel.SpellAttackPostRatio, value: .1 },
      { channel: BuffEffectChannel.CriticalDamagePoints, value: 10 },
    ], encounter.elapsedSeconds + 60))
    const channel = abilityChannel(ability)
    if (channel && abilityFlag(ability, 'channelStrikeOnFinalTickOnly') && caster.buffStacks(channel.buffId) > 1) return
  }
  const spell = abilityText(ability, 'category') === 'spell'
  const attackBase = spell
    ? caster.effectiveStats.spellAttack
    : usesEffectiveSkillAttack(caster) ? caster.effectiveStats.attackPower : caster.stats.attackPower
  const id = abilityText(ability, 'id') ?? ''
  const levelGrowth = 1 + 0.02 * (Math.max(1, slot.level) - 1)
  const targetType = abilityText(ability, 'targetType')

  if (wave) {
    wave.addThreatDelta(caster, abilityNumber(ability, 'threatGain') * levelGrowth)
    wave.addThreatBonusDelta(caster, abilityNumber(ability, 'threatPoints') * levelGrowth)
  } else {
    caster.threat += abilityNumber(ability, 'threatGain') * levelGrowth
    caster.threatBonusPoints += abilityNumber(ability, 'threatPoints') * levelGrowth
  }

  const skillBonusMult = percentMultiplier(caster.effectiveStats.skillBonusPoints, PercentCurveMode.Linear)
  const healOutput =
    attackBase *
      skillBonusMult *
      abilityNumber(ability, 'healingRatio') *
      levelGrowth +
    abilityNumber(ability, 'flatHealing') * levelGrowth

  const healing = abilityText(ability, 'effectType') === 'heal' || healOutput > 0
  const healWithBonus = healing
    ? healOutput * percentMultiplier(caster.effectiveStats.effects.healingBonusPoints, PercentCurveMode.Linear)
    : 0
  if (healing) {
    const output = healWithBonus
    const applyHeal = (ally: CombatantState) => {
      const effectiveOutput = Math.max(0, output) * healingReceivedMultiplier(ally)
      if (wave) {
        const eventIdx = events.length
        wave.recordHeal(caster, ally, effectiveOutput, id, eventIdx)
        events.push({
          atSeconds: encounter.elapsedSeconds,
          attackerId: caster.id,
          targetId: ally.id,
          damage: 0,
          hit: true,
          damageKind: spell ? CombatDamageKind.Spell : CombatDamageKind.Physical,
          targetHitpointsAfter: ally.hitpoints,
          critical: false,
          break: false,
          parried: false,
          abilityId: id,
          healing: effectiveOutput,
          attackerManapointsAfter: caster.manapoints,
          targetManapointsAfter: ally.manapoints,
          attackerShieldAfter: caster.shield,
          targetShieldAfter: ally.shield,
        })
        return
      }
      const healed = Math.min(ally.stats.maxHitpoints - ally.hitpoints, effectiveOutput)
      ally.hitpoints += healed
      ally.syncDerivedStacks()
      if (healed > 0) encounter.statsBook?.recordHealingUnit(caster, false, healed, id)
      events.push({
        atSeconds: encounter.elapsedSeconds,
        attackerId: caster.id,
        targetId: ally.id,
        damage: 0,
        hit: true,
        damageKind: spell ? CombatDamageKind.Spell : CombatDamageKind.Physical,
        targetHitpointsAfter: ally.hitpoints,
        critical: false,
        break: false,
        parried: false,
        abilityId: id,
        healing: healed,
        attackerManapointsAfter: caster.manapoints,
        targetManapointsAfter: ally.manapoints,
        attackerShieldAfter: caster.shield,
        targetShieldAfter: ally.shield,
      })
    }
    let recipients = 0
    if (targetType === 'self') {
      applyHeal(caster)
      recipients = 1
    } else if (targetType === 'allAllies') {
      for (let i = 0; i < allies.length; i++) {
        if (allies[i].isAlive) {
          applyHeal(allies[i])
          recipients++
        }
      }
    } else {
      const weakest = lowestHitpointsRatioAlly(allies)
      if (weakest) {
        applyHeal(weakest)
        recipients = 1
      }
    }
    if (recipients > 0 && output > 1e-9) {
      addShengjiZhanfangStacks(encounter, caster, output * recipients)
    }
    return
  }

  const maxHpDamageRatio = abilityNumber(ability, 'maxHpDamageRatio')
  const shieldDamageRatio = abilityNumber(ability, 'shieldDamageRatio')
  const hasDamage =
    abilityNumber(ability, 'damageRatio') +
      abilityNumber(ability, 'flatDamage') +
      maxHpDamageRatio +
      shieldDamageRatio >
    0
  const ranhunBase = abilityNumber(ability, 'ranhunBaseStacks')
  const ranhunRatio = abilityNumber(ability, 'ranhunSpellAttackRatio')
  const onHitBuffSpecs = abilityBuffSpecs(ability, 'onHitBuff', 'onHitBuffs')
  const selfBuffSpecs = abilityBuffSpecs(ability, 'selfBuff', 'selfBuffs')
  const hasOffensivePayload =
    hasDamage || ranhunBase > 0 || ranhunRatio > 0 || onHitBuffSpecs.length > 0
  if (usesSupportBranch(targetType, hasOffensivePayload)) {
    if (id === 'ability.huanchaojia' || id === 'ability.zhaoyingya') {
      summon(encounter, caster, id, wave, basicAttackSeconds)
    }
    if (id === 'ability.guilanyin') {
      const recipient = lowestHitpointsRatioAlly(allies)
      if (recipient) {
        const shield = caster.effectiveStats.spellAttack * 2.4 * levelGrowth * skillBonusMult
        if (wave) wave.addShieldGain(recipient, shield)
        else recipient.shield += shield
      }
    }
    const conversion = abilityAttackConversion(ability)
    if (conversion) applyAttackConversion(encounter, caster, conversion, slot.level)
    const shieldMaxHpRatio = abilityNumber(ability, 'shieldMaxHpRatio')
    if (shieldMaxHpRatio > 0) {
      const shieldGain = caster.stats.maxHitpoints * shieldMaxHpRatio * levelGrowth * skillBonusMult
      if (shieldGain > 0) {
        if (wave) wave.addShieldGain(caster, shieldGain)
        else caster.shield += shieldGain
      }
    }
    const buffSpecs = abilityBuffSpecs(ability)
    // 吞噬状态技能（总纲 §7.8.5）：先清除全场存活单位身上的指定状态，再以吞噬总层数折算自身 Buff 层数。
    const devourBuffId = abilityText(ability, 'devourBuffId')
    const devouredStacks = devourBuffId
      ? devourBuff(encounter, caster, devourBuffId) *
        abilityNumber(ability, 'devourStackRatio') *
        levelGrowth *
        skillBonusMult
      : null
    if (devouredStacks !== null) {
      const stacks = Math.floor(devouredStacks + 1e-9)
      if (stacks >= 1) {
        for (let b = 0; b < buffSpecs.length; b++) {
          grantAbilityBuff(buffSpecs[b], caster, caster, encounter.elapsedSeconds, levelGrowth, id, encounter, true, stacks)
        }
      }
    } else if (buffSpecs.length > 0) {
      if (targetType === 'lowestHitpointsAlly') {
        const weakest = lowestHitpointsRatioAlly(allies)
        if (weakest) {
          for (let b = 0; b < buffSpecs.length; b++) {
            grantAbilityBuff(buffSpecs[b], caster, weakest, encounter.elapsedSeconds, levelGrowth, id, encounter)
          }
        }
      } else if (targetType === 'allAllies') {
        for (let i = 0; i < allies.length; i++) {
          if (allies[i].isAlive) {
            for (let b = 0; b < buffSpecs.length; b++) {
              grantAbilityBuff(
                buffSpecs[b],
                caster,
                allies[i],
                encounter.elapsedSeconds,
                levelGrowth,
                id,
                encounter,
              )
            }
          }
        }
      } else {
        for (let b = 0; b < buffSpecs.length; b++) {
          grantAbilityBuff(buffSpecs[b], caster, caster, encounter.elapsedSeconds, levelGrowth, id, encounter)
        }
      }
    }
    events.push({
      atSeconds: encounter.elapsedSeconds,
      attackerId: caster.id,
      targetId: caster.id,
      damage: 0,
      hit: true,
      damageKind: spell ? CombatDamageKind.Spell : CombatDamageKind.Physical,
      targetHitpointsAfter: caster.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: id,
      healing: 0,
      attackerManapointsAfter: caster.manapoints,
      targetManapointsAfter: caster.manapoints,
      attackerShieldAfter: caster.shield,
      targetShieldAfter: caster.shield,
    })
    return
  }

  const consumeAllShield = abilityFlag(ability, 'consumeAllShield')
  const currentShield = caster.shield
  if (consumeAllShield && currentShield > 0) {
    if (wave) wave.consumeAllShield(caster)
    else caster.shield = 0
  }
  let skillPower =
    attackBase *
      skillBonusMult *
      abilityNumber(ability, 'damageRatio') *
      levelGrowth +
    abilityNumber(ability, 'flatDamage') * levelGrowth
  if (id === 'ability.chenbeizhang') skillPower += caster.effectiveStats.defense * 1.2 * skillBonusMult * levelGrowth
  if (id === 'ability.tunri') {
    skillPower += caster.tunriMana * skillBonusMult * levelGrowth
    caster.tunriMana = 0
  }
  if (maxHpDamageRatio > 0 || shieldDamageRatio > 0) {
    skillPower +=
      (caster.stats.maxHitpoints * maxHpDamageRatio +
        (consumeAllShield ? currentShield : caster.shield) * shieldDamageRatio) *
      skillBonusMult *
      levelGrowth
  }

  const stats: CombatantStats = {
    ...caster.stats,
    attackPower: skillPower,
    damageKind: spell ? CombatDamageKind.Spell : CombatDamageKind.Physical,
    element: abilityElement(ability),
  }

  const consumeBuffId = abilityText(ability, 'consumeBuffId')
  const consumeBuffExtraPerStack = abilityNumber(ability, 'consumeBuffExtraDamagePerStack')
  const consumedBuffStacks = consumeBuffId ? caster.buffStacks(consumeBuffId) : 0
  const postFinalDamageMultiplier = (
    consumedBuffStacks > 0 && consumeBuffExtraPerStack > 0
      ? 1.0 + consumeBuffExtraPerStack * consumedBuffStacks
      : 1.0
  ) * chantDamageMultiplier(caster,
    (abilityNumber(ability, 'castMilliseconds') / 1000) * (abilityChannel(ability)?.ticks ?? 1))

  const count = caster.skillCastCount + 1
  const hasYixing = caster.buffStacks(BuffIds.Yixing) > 0
  const abilityNameOverride = hasYixing ? abilityText(ability, 'yixingMorphName') : null
  const effectiveTargetType = hasYixing
    ? (abilityText(ability, 'yixingMorphTargetType') ?? targetType)
    : targetType
  const ignorePrimaryThreat =
    hasYixing && containsTrait(caster.stats.traits, TraitIds.Jianyuxin)
  const extraRanhunStacks =
    ranhunBase > 0 || ranhunRatio > 0
      ? Math.max(
          1,
          Math.floor(
            (Math.max(0, attackBase) * skillBonusMult * ranhunRatio + ranhunBase) * levelGrowth +
              1e-9,
          ),
        )
      : 0
  const rawMaxTargets = ability.maxTargets
  const maxTargets =
    typeof rawMaxTargets === 'number' && Number.isFinite(rawMaxTargets)
      ? Math.trunc(rawMaxTargets)
      : 0
  const zeroDirectDamage = !hasDamage
  let killedAnyTarget = false
  let dealtAnyDirectDamage = false
  const attackedTargets: CombatantState[] = []
  const friendlyDamageRatio = abilityNumber(ability, 'friendlyDamageRatio')
  const strike = (foe: CombatantState, rollCountOverride: number | null, friendly = false) => {
    // 友伤不是敌对攻击行为：不计入吟唱受袭通知。
    if (!friendly && !attackedTargets.includes(foe)) attackedTargets.push(foe)
    const wasAlive = isTargetAlive(encounter, foe)
    const dealt = resolveAttack(
      encounter,
      caster,
      foe,
      side,
      encounter.elapsedSeconds,
      events,
      stats,
      rollCountOverride,
      id,
      hasYixing,
      abilityNameOverride,
      extraRanhunStacks,
      zeroDirectDamage,
      onHitBuffSpecs,
      levelGrowth,
      postFinalDamageMultiplier * (friendly ? friendlyDamageRatio : 1) * (karma ? 1 +
        abilityNumber(ability, 'extraDamagePerTribulationDebuffStack') *
        (foe.buffStacks(BuffIds.Mabi) + foe.buffStacks(BuffIds.Yehuo) + foe.buffStacks(BuffIds.Leiyin)) : 1),
      friendly,
      ability,
    )
    if (dealt) dealtAnyDirectDamage = true
    if (wasAlive && !isTargetAlive(encounter, foe)) killedAnyTarget = true
  }

  if (id === 'ability.wanjianguizong') {
    // 剑数在蓄力完成时锁定；逐剑重选存活敌人，以当前攻击序号独立判定。
    let swords = 0
    for (const unit of allies) if (isTargetAlive(encounter, unit)) swords++
    for (const unit of opponents) if (isTargetAlive(encounter, unit)) swords++
    for (let i = 0; i < swords; i++) {
      const foe = selectTarget(opponents, encounter.seed, side, caster.attackCount, 41n, false, encounter)
      if (!foe) break
      strike(foe, null)
    }
  } else if (effectiveTargetType === 'randomAllUnits') {
    // 全场随机（总纲 §7.8.2-3）：对方阵列在前、己方阵列（含自身）在后，无视威胁等概率抽取 1 名存活单位。
    const pool = [...opponents, ...allies]
    const picked = selectTarget(pool, encounter.seed, side, count, RANDOM_ALL_UNITS_TARGET_CHANNEL, true, encounter)
    if (picked === null) return
    strike(picked, count, picked.side === caster.side)
  } else if (effectiveTargetType === 'allEnemies') {
    const picked = selectTargets(
      opponents,
      maxTargets > 0 ? maxTargets : 0x7fffffff,
      encounter.seed,
      side,
      count,
      17n,
      ignorePrimaryThreat,
      encounter,
    )
    if (picked.length === 0) return
    for (let i = 0; i < picked.length; i++) {
      strike(picked[i], count)
    }
  } else {
    let single =
      !ignorePrimaryThreat && target && isTargetAlive(encounter, target)
        ? target
        : selectTarget(opponents, encounter.seed, side, count, 16n, ignorePrimaryThreat, encounter)
    if (single === null) return
    // 两招新连击从首刀起使用攻击序号，避免首刀施法序号与后续攻击序号重合。
    strike(single, id === 'ability.duanlangzhan' || id === 'ability.zhuifengwulianzhan' ? null : count)

    const hitCount = Math.max(1, Math.trunc(abilityNumber(ability, 'hitCount')))
    for (let hitIndex = 1; hitIndex < hitCount && isTargetAlive(encounter, single); hitIndex++) {
      strike(single, null)
    }

    const chainMax = Math.trunc(abilityNumber(ability, 'chainOnKillCount'))
    for (let chainIndex = 0; chainIndex < chainMax && !isTargetAlive(encounter, single); chainIndex++) {
      single = selectTarget(
        opponents,
        encounter.seed,
        side,
        count,
        20n + BigInt(chainIndex),
        false,
        encounter,
      )
      if (single === null || !isTargetAlive(encounter, single)) break
      strike(single, count)
    }
  }
  if (karma) caster.removeBuffsWhere(b => b.buffId === BuffIds.Yinguo)
  for (let i = 0; i < attackedTargets.length; i++) {
    notifyUnitAttacked(encounter, caster, attackedTargets[i], encounter.elapsedSeconds)
  }
  if (consumeBuffId && consumedBuffStacks > 0) {
    if (wave) wave.deferBuffOp(() => caster.removeBuffsWhere((b) => b.buffId === consumeBuffId), 'remove')
    else caster.removeBuffsWhere((b) => b.buffId === consumeBuffId)
  }
  if (dealtAnyDirectDamage) {
    consumeJianyiAfterDirectDamage(encounter, caster)
  }
  if (hasYixing) {
    if (wave) wave.deferBuffOp(() => caster.consumeOneBuffStack(BuffIds.Yixing), 'remove')
    else caster.consumeOneBuffStack(BuffIds.Yixing)
  }
  if (
    hasYixing &&
    killedAnyTarget &&
    abilityFlag(ability, 'resetCooldownOnYixingKill') &&
    caster.skillCooldownUntil &&
    slotIndex >= 0 &&
    slotIndex < caster.skillCooldownUntil.length
  ) {
    caster.skillCooldownUntil[slotIndex] = 0
  }
  if (isTargetAlive(encounter, caster) && selfBuffSpecs.length > 0) {
    for (let i = 0; i < selfBuffSpecs.length; i++) {
      const spec = selfBuffSpecs[i]
      if (abilityFlag(spec, 'skipIfHasYixing') && hasYixing) continue
      grantAbilityBuff(spec, caster, caster, encounter.elapsedSeconds, levelGrowth, id, encounter)
    }
  }
}

function triggerCantianJueyi(
  encounter: CombatEncounterState,
  caster: CombatantState,
  opponents: readonly CombatantState[],
  events: CombatEvent[],
): void {
  if (!isTargetAlive(encounter, caster) || caster.buffStacks(BuffIds.CantianJueyi) <= 0) return
  const eff = caster.effectiveStats
  const power =
    eff.defense * CANTIAN_DEFENSE_RATIO +
    eff.magicResistance * CANTIAN_MAGIC_RESISTANCE_RATIO
  if (power <= 0) return

  let hasAnyAliveOpponent = false
  for (let i = 0; i < opponents.length; i++) {
    if (isTargetAlive(encounter, opponents[i])) {
      hasAnyAliveOpponent = true
      break
    }
  }
  if (!hasAnyAliveOpponent) return

  const wave = getActiveWave(encounter)
  const strikeElement = resolveUnitElement(caster, CombatElement.Earth)
  const at = encounter.elapsedSeconds
  for (let i = 0; i < opponents.length; i++) {
    const foe = opponents[i]
    if (!isTargetAlive(encounter, foe)) continue
    const strikeStats = buildStrikeStats(caster, power, CombatDamageKind.Physical, strikeElement)
    const rawDamage = Math.max(0, resolveStrikeDamage(strikeStats, foe))
    const settled = applyCombatDamage(encounter, caster, foe, rawDamage)
    applyRanhun(caster, foe, strikeElement, settled.actual, at, encounter)
    if (wave) wave.addThreatDelta(caster, settled.damage)
    else caster.threat += settled.damage
    encounter.statsBook?.recordHitUnit(
      caster,
      foe,
      CombatDamageKind.Physical,
      settled.damage,
      Math.max(0, power - settled.damage),
      strikeElement,
      EquipmentIds.GoldenApeCloak,
    )
    events.push({
      atSeconds: at,
      attackerId: caster.id,
      targetId: foe.id,
      damage: settled.damage,
      hit: true,
      damageKind: CombatDamageKind.Physical,
      targetHitpointsAfter: foe.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: BuffIds.CantianJueyi,
      healing: 0,
      attackerManapointsAfter: caster.manapoints,
      targetManapointsAfter: foe.manapoints,
      attackerShieldAfter: caster.shield,
      targetShieldAfter: foe.shield,
    })
  }
}

function applyXuanshuYanfa(
  encounter: CombatEncounterState,
  caster: CombatantState,
): void {
  if (!isTargetAlive(encounter, caster) || ((caster.stats.equipmentPassives ?? 0) & EquipmentPassives.XuanshuYanfa) === 0) {
    return
  }
  const grant = () => {
    if (!caster.isAlive) return
    const cur = caster.buffStacks(BuffIds.Tianshu)
    const next = Math.min(XUANSHU_MAX_STACKS, cur + 1)
    if (next <= cur) return
    caster.setBuff({
      buffId: BuffIds.Tianshu,
      expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
      stacks: next,
      name: '天枢',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [{ channel: BuffEffectChannel.SkillBonusPoints, value: XUANSHU_PER_STACK_SKILL_BONUS_POINTS }],
      statRatios: null,
      sourceUnitId: null,
    })
  }
  const wave = getActiveWave(encounter)
  if (wave) wave.deferBuffOp(grant)
  else grant()
}

function releaseMingmie(encounter: CombatEncounterState, unit: CombatantState,
  opponents: readonly CombatantState[], events: CombatEvent[], firstEvent: number, skillId: string): void {
  const power = unit.buffStacks(BuffIds.Mingmie)
  if (!power) return
  unit.clearMingmie()
  // 只取本技能命中的首个敌方主目标，排除友方治疗和衍生事件，主目标已死不转移。
  let target: CombatantState | undefined
  for (let i = firstEvent; i < events.length && !target; i++) {
    const event = events[i]
    if (event.attackerId === unit.id && event.abilityId === skillId) target = opponents.find(u => u.id === event.targetId)
  }
  target ??= opponents.find(u => isTargetAlive(encounter, u))
  if (target && isTargetAlive(encounter, target)) {
    const damage = calculateExtraPhysicalDamage(power, unit.effectiveStats.resistanceBase, target)
    equipmentStrike(encounter, unit, target, power, damage, CombatDamageKind.Physical, CombatElement.None,
      EquipmentIds.BuyeXiandengJie, encounter.elapsedSeconds, events)
  }
}

function resolvePending(
  encounter: CombatEncounterState,
  unit: CombatantState,
  allies: readonly CombatantState[],
  opponents: readonly CombatantState[],
  target: CombatantState | null,
  side: bigint,
  events: CombatEvent[],
  waveCasting?: ReadonlyMap<CombatantState, number>,
  preclearedPendingSkillIndex?: number,
): void {
  const pending = preclearedPendingSkillIndex ?? unit.pendingSkillIndex
  unit.pendingSkillIndex = -1
  if (pending >= 0 && pending < unit.skills.length) {
    const slot = unit.skills[pending]
    const firstEvent = events.length
    const channel = abilityChannel(slot.ability)
    castSkill(
      encounter,
      unit,
      allies,
      opponents,
      target,
      slot,
      pending,
      side + SKILL_SIDE_OFFSET,
      events,
    )
    if (events.length > firstEvent && ((unit.stats.equipmentPassives ?? 0) & EquipmentPassives.Mingmie) &&
        (!channel || unit.buffStacks(channel.buffId) === channel.ticks)) {
      releaseMingmie(encounter, unit, opponents, events, firstEvent, abilityText(slot.ability, 'id') ?? '')
    }
    // 引导技能每跳扣 1 层引导状态；仅最后一跳视为「术法完成」。
    // 对称同刻波次内先基于波初层数判定是否末跳，再延迟至波末扣层，防止同拍受击丢失引导期状态。
    let castCompleted = true
    if (channel) {
      const remaining = unit.buffStacks(channel.buffId)
      if (remaining > 0) {
        castCompleted = remaining <= 1 + 1e-12
        const wave = getActiveWave(encounter)
        if (wave) wave.deferBuffOp(() => unit.consumeOneBuffStack(channel.buffId), 'remove')
        else unit.consumeOneBuffStack(channel.buffId)
      }
    }
    unit.skillCastCount += 1
    triggerCantianJueyi(encounter, unit, opponents, events)
    if (castCompleted && abilityText(slot.ability, 'category') === 'spell') {
      applyXuanshuYanfa(encounter, unit)
    }
    return
  }
  if (target !== null && !containsTrait(unit.stats.traits, TraitIds.Cangfeng)) {
    if (unit.skills.length > 0) {
      const holds = unit.basicAttackHoldAbilityIds ??= resolveBasicAttackHolds(unit.skills)
      if (holds.length > 0) {
        const casting = readPendingCastingAbilityId(target.skills, waveCasting?.get(target) ?? target.pendingSkillIndex)
        if (casting && holds.includes(casting)) {
          // 取消伤害和受击，但照常消耗抽样序号，下一拍重新选敌。
          unit.attackCount += 1
          return
        }
      }
    }
    const dealtBasicDamage = resolveAttack(
      encounter,
      unit,
      target,
      side,
      encounter.elapsedSeconds,
      events,
    )
    notifyUnitAttacked(encounter, unit, target, encounter.elapsedSeconds)
    if (dealtBasicDamage) {
      consumeJianyiAfterDirectDamage(encounter, unit)
    }
    triggerCantianJueyi(encounter, unit, opponents, events)
  }
}

function buildSkillWakeMasks(
  skills: readonly SkillSlotDefinition[],
  selfInEnemies: boolean,
): SlotWakeMask[] {
  const masks: SlotWakeMask[] = new Array(skills.length)
  for (let i = 0; i < skills.length; i++) {
    const trigs = skills[i].triggers
    masks[i] = trigs && trigs.length > 0 ? resolveTriggerListWakeMask(trigs, selfInEnemies) : EMPTY_WAKE_MASK
  }
  return masks
}

function buildFullPending(count: number): SlotWakeMask[] {
  const arr: SlotWakeMask[] = new Array(count)
  for (let i = 0; i < count; i++) arr[i] = FULL_WAKE_MASK
  return arr
}

/** 引导起手：为施法者挂上引导状态，层数 = 剩余跳数（波次清零、无数值效果，只承载进度）。 */
function startChannel(unit: CombatantState, channel: { ticks: number; buffId: string; name: string }): void {
  unit.setBuff({
    buffId: channel.buffId,
    expiresAtSeconds: Number.MAX_VALUE,
    stacks: channel.ticks,
    name: channel.name,
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: unit.id,
  })
}

/** 仅技能首次扣灵时结算；法宝供灵、符箓、阵法等仍只走通用耗灵反应。 */
function spendSkillMana(encounter: CombatEncounterState, unit: CombatantState, cost: number): void {
  if (cost <= 0) return
  const before = unit.manapoints
  unit.manapoints -= cost
  const paid = before - unit.manapoints
  const mask = unit.isSummon ? 0 : unit.stats.equipmentPassives ?? 0
  const fabao = unit.fabao
  if ((mask & EquipmentPassives.Guichao) && fabao?.fabaoItemId) {
    fabao.fabaoMana = Math.min(fabao.maxFabaoMana, fabao.fabaoMana + paid)
  }
  if (mask & EquipmentPassives.Tongxin) {
    const stacks = Math.floor(paid * 30 / 100)
    const target = stacks && lowestHitpointsRatioAlly(encounter.alliesOf(unit))
    if (target) grantAbilityBuff({ buffId: 'buff.ganlu', name: '甘露', durationSeconds: 10,
      hpRegenPerSecond: 1, stackPolicy: 'maxKeep' }, unit, target, encounter.elapsedSeconds,
      1, EquipmentIds.JiaoleiTongxinPei, encounter, false, stacks)
  }
  onManaSpent(unit, cost)
}

function actionSpeedFor(unit: CombatantState, baseCooldownMilliseconds = 0): number {
  const phaseSpeed = unit.trial?.cloud === unit ? unit.trial.phase?.[2] ?? 0 : 0
  return resolveBattleActionSpeed(unit.effectiveStats.actionSpeedPoints + phaseSpeed, unit.traits, unit.traitLevels, baseCooldownMilliseconds)
}

function activeSkillCooldownSpeed(unit: CombatantState, baseCooldownMilliseconds: number): number {
  const points = unit.stats.cooldownReductionPoints
  if (baseCooldownMilliseconds > 0 && containsTrait(unit.traits, TraitIds.Wobudaole)) return points - 100
  return containsTrait(unit.traits, TraitIds.Bietingzhiyindao)
    ? points + 200 * traitLevelScale(unit.traitLevels, TraitIds.Bietingzhiyindao)
    : points
}

/** 引导续跳规划：持有引导状态且仍有剩余跳数时按实时行动速度排下一跳；不扣蓝、不改写起手时已记录的冷却。 */
function continueChannel(encounter: CombatEncounterState, unit: CombatantState): boolean {
  const skills = unit.skills
  for (let i = 0; i < skills.length; i++) {
    const channel = abilityChannel(skills[i].ability)
    if (!channel || unit.buffStacks(channel.buffId) <= 0) continue
    const tickSeconds = Math.max(
      1e-9,
      (abilityNumber(skills[i].ability, 'castMilliseconds') / 1000) *
        percentMultiplier(actionSpeedFor(unit, abilityNumber(skills[i].ability, 'cooldownMilliseconds')), PercentCurveMode.NonLinear),
    )
    unit.pendingSkillIndex = i
    unit.nextAttackAtSeconds = encounter.elapsedSeconds + tickSeconds
    unit.pendingActionDurationSeconds = tickSeconds
    return true
  }
  return false
}

export function decideNextAction(
  encounter: CombatEncounterState,
  unit: CombatantState,
  allies: readonly CombatantState[],
  opponents: readonly CombatantState[],
  target: CombatantState | null,
  dryRun = false,
): void {
  if (actionPaused(unit)) return requireDecision(encounter, unit)
  const skills = unit.skills
  // 引导中（引导状态仍有剩余跳数）不再评估任何技能或普攻，直接续排下一跳（总纲 §7.8.4）。
  if (skills.length > 0 && unit.buffs.length > 0 && continueChannel(encounter, unit)) return
  if (skills.length > 0) {
    const phaseSkill = unit.trial?.cloud === unit ? unit.trial.nextSkill() : null
    let cooldowns = unit.skillCooldownUntil
    if (!cooldowns) {
      cooldowns = new Array<number>(skills.length).fill(0)
      unit.skillCooldownUntil = cooldowns
    }
    const selfInEnemies = allies === encounter.enemies
    let masks = unit.skillWakeMasks
    if (!masks) {
      masks = buildSkillWakeMasks(skills, selfInEnemies)
      unit.skillWakeMasks = masks
    }
    let pending = unit.skillWakePending
    if (!pending) {
      pending = buildFullPending(skills.length)
      unit.skillWakePending = pending
    }
    let verdicts = unit.skillTriggerVerdicts
    if (!verdicts) {
      verdicts = new Array<boolean | null>(skills.length).fill(null)
      unit.skillTriggerVerdicts = verdicts
    }
    let verdictTargets = unit.skillVerdictTargets
    if (!verdictTargets) {
      verdictTargets = new Array<CombatantState | null>(skills.length).fill(null)
      unit.skillVerdictTargets = verdictTargets
    }
    const tracking =
      encounter.wakeTracking && !containsTrait(unit.stats.traits, TraitIds.Cangfeng)
    for (let i = 0; i < skills.length; i++) {
      const slot = skills[i]
      if (phaseSkill !== null ? i !== phaseSkill : cooldowns[i] > encounter.elapsedSeconds + 1e-12) continue
      if (abilityAttackConversion(slot.ability) && hasActiveAttackConversion(unit)) continue
      const triggers = slot.triggers
      if (triggers && triggers.length > 0) {
        const cached = verdicts[i]
        if (
          cached !== null &&
          tracking &&
          !masks[i].requiresLiveSkillCheck &&
          verdictTargets[i] === target &&
          !maskIntersects(masks[i], pending[i])
        ) {
          if (!cached) continue
        } else {
          const matched = evaluateTriggers(
            triggers,
            unit,
            target,
            allies,
            opponents,
            encounter.elapsedSeconds,
          )
          verdicts[i] = matched
          verdictTargets[i] = target
          pending[i] = EMPTY_WAKE_MASK
          if (!matched) continue
        }
      }
      const hpCostRatio = abilityNumber(slot.ability, 'hpCostMaxHpRatio')
      const hpCost = hpCostRatio > 0 ? unit.stats.maxHitpoints * hpCostRatio : 0
      if (hpCost > 0 && unit.hitpoints <= hpCost + 1e-9) continue
      const tunri = slot.ability.id === 'ability.tunri'
      const manaCost = tunri ? unit.manapoints * 0.3 : abilityNumber(slot.ability, 'manaCost')
      if (unit.manapoints < manaCost || (tunri && manaCost <= 0)) continue
      if (dryRun) unit.manapoints -= manaCost
      else {
        unit.tunriMana = tunri ? manaCost : 0
        spendSkillMana(encounter, unit, manaCost)
      }
      if (hpCost > 0) {
        const hpBefore = unit.hitpoints
        unit.hitpoints = Math.max(1e-9, unit.hitpoints - hpCost)
        const hpLoss = hpBefore - unit.hitpoints
        unit.syncDerivedStacks()
        if (!dryRun && hpLoss > 0) {
          onUnitHpLost(encounter, unit, hpLoss, encounter.elapsedSeconds, true)
        }
      }
      const cdMs = abilityNumber(slot.ability, 'cooldownMilliseconds')
      const castSeconds = Math.max(
        1e-9,
        (abilityNumber(slot.ability, 'castMilliseconds') / 1000) *
          percentMultiplier(actionSpeedFor(unit, cdMs), PercentCurveMode.NonLinear),
      )
      unit.pendingSkillIndex = i
      unit.nextAttackAtSeconds = encounter.elapsedSeconds + castSeconds
      unit.pendingActionDurationSeconds = castSeconds
      const cdMult = percentMultiplier(
        activeSkillCooldownSpeed(unit, cdMs),
        PercentCurveMode.NonLinear,
      )
      // 引导技能冷却自预计引导结束时刻起算：起手时刻 + 总跳数 × 单跳间隔。
      const channel = abilityChannel(slot.ability)
      const castEndAt = channel ? encounter.elapsedSeconds + castSeconds * channel.ticks : unit.nextAttackAtSeconds
      cooldowns[i] = castEndAt + (cdMs / 1000) * cdMult
      if (channel) startChannel(unit, channel)
      return
    }
  }
  unit.pendingSkillIndex = -1
  if (containsTrait(unit.stats.traits, TraitIds.Cangfeng)) {
    let idleNextAt = Math.floor(encounter.elapsedSeconds + 1e-9) + 1.0
    if (unit.skillCooldownUntil) {
      for (let i = 0; i < unit.skillCooldownUntil.length && i < skills.length; i++) {
        if (
          unit.skillCooldownUntil[i] > encounter.elapsedSeconds + 1e-9 &&
          unit.skillCooldownUntil[i] < idleNextAt
        ) {
          idleNextAt = unit.skillCooldownUntil[i]
        }
      }
    }
    unit.nextAttackAtSeconds = Math.max(encounter.elapsedSeconds + 1e-6, idleNextAt)
    unit.pendingActionDurationSeconds = unit.nextAttackAtSeconds - encounter.elapsedSeconds
    return
  }
  unit.pendingActionDurationSeconds = basicAttackSeconds(unit)
  unit.nextAttackAtSeconds = encounter.elapsedSeconds + unit.pendingActionDurationSeconds
}

function basicAttackSeconds(unit: CombatantState): number {
  return unit.stats.attackIntervalSeconds *
    percentMultiplier(unit.stats.attackSpeedPoints + unit.buffTotal(BuffEffectChannel.AttackSpeedPoints), PercentCurveMode.NonLinear) *
    percentMultiplier(actionSpeedFor(unit), PercentCurveMode.NonLinear)
}

function decideNextActionsSimultaneously(
  encounter: CombatEncounterState,
  units: readonly CombatantState[],
): void {
  const plans: Array<{
    unit: CombatantState
    skillIndex: number
    manaCost: number
    hpCost: number
    nextAttackAt: number
    duration: number
    cdUntil: number
    channel: { ticks: number; buffId: string; name: string } | null
  }> = []
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    if (!unit.isAlive) continue
    if (actionPaused(unit)) {
      requireDecision(encounter, unit)
      continue
    }
    const allies = encounter.alliesOf(unit)
    const opponents = encounter.opponentsOf(unit)
    const side = symmetricUnitSide(encounter.seed, unit.side, unit.sideIndex)
    const target = selectTarget(
      opponents,
      encounter.seed,
      side,
      unit.attackCount,
      SYMMETRIC_DECIDE_TARGET_CHANNEL,
    )
    const savedMana = unit.manapoints
    const savedHp = unit.hitpoints
    const savedPending = unit.pendingSkillIndex
    const savedNext = unit.nextAttackAtSeconds
    const savedDuration = unit.pendingActionDurationSeconds
    const savedCd = unit.skillCooldownUntil ? [...unit.skillCooldownUntil] : null
    const wasChanneling = unit.buffs.length > 0 && unit.skills.some((s) => {
      const c = abilityChannel(s.ability)
      return c !== null && unit.buffStacks(c.buffId) > 0
    })
    decideNextAction(encounter, unit, allies, opponents, target, true)
    const chosenSkill = unit.pendingSkillIndex
    // 规划阶段不得落账引导状态：起手引导的状态在统一提交阶段才挂上（与服务端 ApplySkillStart 同序）。
    const startedChannel =
      !wasChanneling && chosenSkill >= 0 ? abilityChannel(unit.skills[chosenSkill].ability) : null
    if (startedChannel) unit.removeBuffsWhere((b) => b.buffId === startedChannel.buffId)
    const spentMana = savedMana - unit.manapoints
    const spentHp = savedHp - unit.hitpoints
    const chosenNext = unit.nextAttackAtSeconds
    const chosenDuration = unit.pendingActionDurationSeconds
    const chosenCd = chosenSkill >= 0 && unit.skillCooldownUntil ? unit.skillCooldownUntil[chosenSkill] : 0
    unit.manapoints = savedMana
    if (unit.hitpoints !== savedHp) {
      unit.hitpoints = savedHp
      unit.syncDerivedStacks()
    }
    unit.pendingSkillIndex = savedPending
    unit.nextAttackAtSeconds = savedNext
    unit.pendingActionDurationSeconds = savedDuration
    if (savedCd) unit.skillCooldownUntil = savedCd
    plans.push({
      unit,
      skillIndex: chosenSkill,
      manaCost: spentMana,
      hpCost: spentHp,
      nextAttackAt: chosenNext,
      duration: chosenDuration,
      cdUntil: chosenCd,
      channel: startedChannel,
    })
  }
  for (let i = 0; i < plans.length; i++) {
    const p = plans[i]
    p.unit.pendingActionDurationSeconds = p.duration
    if (p.skillIndex >= 0) {
      p.unit.tunriMana = p.unit.skills[p.skillIndex].ability.id === 'ability.tunri' ? p.manaCost : 0
      spendSkillMana(encounter, p.unit, p.manaCost)
      if (p.hpCost > 0) {
        const hpBefore = p.unit.hitpoints
        p.unit.hitpoints = Math.max(1e-9, p.unit.hitpoints - p.hpCost)
        const hpLoss = hpBefore - p.unit.hitpoints
        p.unit.syncDerivedStacks()
        if (hpLoss > 0) {
          onUnitHpLost(encounter, p.unit, hpLoss, encounter.elapsedSeconds, true)
        }
      }
      p.unit.pendingSkillIndex = p.skillIndex
      p.unit.nextAttackAtSeconds = p.nextAttackAt
      if (!p.unit.skillCooldownUntil) {
        p.unit.skillCooldownUntil = new Array<number>(p.unit.skills.length).fill(0)
      }
      p.unit.skillCooldownUntil[p.skillIndex] = p.cdUntil
      if (p.channel) startChannel(p.unit, p.channel)
    } else {
      p.unit.pendingSkillIndex = -1
      p.unit.nextAttackAtSeconds = p.nextAttackAt
    }
  }
}

export function decideInitialActions(encounter: CombatEncounterState): void {
  applyBattleStartReactions(encounter)
  if (encounter.isSymmetric) {
    const units: CombatantState[] = []
    for (let i = 0; i < encounter.sideA.length; i++) {
      if (encounter.sideA[i].isAlive && encounter.sideA[i].pendingSkillIndex < 0) units.push(encounter.sideA[i])
    }
    for (let i = 0; i < encounter.sideB.length; i++) {
      if (encounter.sideB[i].isAlive && encounter.sideB[i].pendingSkillIndex < 0) units.push(encounter.sideB[i])
    }
    decideNextActionsSimultaneously(encounter, units)
    return
  }
  for (let i = 0; i < encounter.enemies.length; i++) {
    const enemy = encounter.enemies[i]
    if (enemy.isAlive && enemy.pendingSkillIndex < 0) {
      decideNextAction(
        encounter,
        enemy,
        encounter.enemies,
        encounter.playerAllies,
        selectTarget(encounter.playerAllies, encounter.seed, BigInt(1 + i), enemy.attackCount, 19n),
      )
    }
  }
  for (let i = 0; i < encounter.playerAllies.length; i++) {
    const ally = encounter.playerAllies[i]
    if (ally.isAlive && ally.pendingSkillIndex < 0) {
      decideNextAction(
        encounter,
        ally,
        encounter.playerAllies,
        encounter.enemies,
        selectEnemyTarget(encounter, allySide(i), 0, 3n),
      )
    }
  }
}

// ---------- 相位系统（BuffTick / AllyRespawn / AllyAct / EnemyAct / AllyDowned / Outcome） ----------

function applySecondHeal(unit: CombatantState, statsBook: CombatUnitStatsBook | null, hpPerSecond: number): void {
  if (hpPerSecond > 0) hpPerSecond *= healingReceivedMultiplier(unit)
  const hpBefore = unit.hitpoints
  unit.hitpoints = Math.max(0, Math.min(unit.stats.maxHitpoints, unit.hitpoints + hpPerSecond))
  if (unit.hitpoints > hpBefore) {
    statsBook?.recordHealingUnit(unit, true, unit.hitpoints - hpBefore)
  }
  if (!unit.isAlive) {
    unit.shield = 0
    unit.removeBuffsWhere((b) => isQingtianBuff(b.buffId) || b.buffId === BuffIds.Shengjizhanfang)
  }
  unit.syncDerivedStacks()
}

function tickUnitBuffEffects(
  encounter: CombatEncounterState,
  unit: CombatantState,
  statsBook: CombatUnitStatsBook | null,
  regenTick: boolean,
  secondTick: boolean,
  effectAt: number,
): void {
  const buffs = unit.buffs
  if (secondTick) {
    let threatPoints = 0
    let hpPerSecond = 0
    for (let i = 0; i < buffs.length; i++) {
      const effects = buffs[i].effects
      if (!effects) continue
      const stacks = buffs[i].stacks
      for (let j = 0; j < effects.length; j++) {
        const eff = effects[j]
        if (eff.channel === BuffEffectChannel.ThreatPerSecondMaxHpPoints) {
          threatPoints += eff.value * stacks
        } else if (eff.channel === BuffEffectChannel.HpRegenPerSecond) {
          hpPerSecond += eff.value * stacks
        }
      }
    }
    if (threatPoints !== 0) {
      unit.threat = Math.max(0, unit.threat + (unit.stats.maxHitpoints * threatPoints) / 100)
    }
    if (hpPerSecond !== 0 && unit.isAlive) applySecondHeal(unit, statsBook, hpPerSecond)
  }
  if (!regenTick) return
  let hp = unit.stats.hpRegen
  let mp = unit.stats.mpRegen
  let hpPost = 0
  let mpPost = 0
  for (let i = 0; i < buffs.length; i++) {
    const effects = buffs[i].effects
    if (!effects) continue
    const stacks = buffs[i].stacks
    for (let j = 0; j < effects.length; j++) {
      const eff = effects[j]
      if (eff.channel === BuffEffectChannel.HpRegen) hp += eff.value * stacks
      else if (eff.channel === BuffEffectChannel.HpRegenPostRatio) hpPost += eff.value * stacks
      else if (eff.channel === BuffEffectChannel.MpRegen) mp += eff.value * stacks
      else if (eff.channel === BuffEffectChannel.MpRegenPostRatio) mpPost += eff.value * stacks
    }
  }
  hp *= 1 + hpPost
  mp *= 1 + mpPost
  if (hp > 0) hp *= healingReceivedMultiplier(unit)
  if (unit.isAlive && hp !== 0) {
    const hpBefore = unit.hitpoints
    unit.hitpoints = Math.max(0, Math.min(unit.stats.maxHitpoints, unit.hitpoints + hp))
    if (unit.hitpoints > hpBefore) {
      statsBook?.recordHealingUnit(unit, true, unit.hitpoints - hpBefore)
    }
    if (!unit.isAlive) {
      unit.shield = 0
      unit.removeBuffsWhere((b) => isQingtianBuff(b.buffId) || b.buffId === BuffIds.Shengjizhanfang)
    }
    unit.syncDerivedStacks()
  }
  if (mp !== 0) {
    unit.manapoints = Math.max(0, regenerateMana(unit.fabao, unit.manapoints, unit.stats.maxManapoints, mp))
  }
  if (unit.isAlive && unit.buffStacks('formation.tianlei') > 0) {
    const cost = Math.min(unit.manapoints, unit.stats.maxManapoints * 0.01)
    unit.manapoints -= cost
    onManaSpent(unit, cost)
  }
  if (unit.isAlive && unit.buffStacks('formation.xuesha') > 0 && unit.hitpoints > 1) {
    const hpBefore = unit.hitpoints
    unit.hitpoints = Math.max(1, unit.hitpoints - unit.stats.maxHitpoints * 0.01)
    const loss = hpBefore - unit.hitpoints
    if (loss > 0) {
      unit.syncDerivedStacks()
      onUnitHpLost(encounter, unit, loss, effectAt, true)
    }
  }
}

function collectXingyunCasters(
  units: readonly CombatantState[],
  casters: CombatantState[],
): void {
  for (let i = 0; i < units.length; i++) {
    const unit = units[i]
    if (
      unit.starfallTriggered ||
      unit.isTimeFrozen ||
      ((unit.stats.equipmentPassives ?? 0) & EquipmentPassives.Xingyun) === 0
    ) {
      continue
    }
    unit.starfallTriggered = true
    if (unit.isAlive) casters.push(unit)
  }
}

function executeSingleXingyun(
  encounter: CombatEncounterState,
  caster: CombatantState,
  at: number,
  events: CombatEvent[],
): void {
  if (!caster.isAlive) return
  const opponents = encounter.opponentsOf(caster)
  let hasAnyAliveOpponent = false
  for (let i = 0; i < opponents.length; i++) {
    if (isTargetAlive(encounter, opponents[i])) {
      hasAnyAliveOpponent = true
      break
    }
  }
  if (!hasAnyAliveOpponent) return

  const eff = caster.effectiveStats
  const ad = eff.attackPower
  const ap = eff.spellAttack
  const power = ad * XINGYUN_AD_RATIO + ap * XINGYUN_AP_RATIO
  const burnStacks = Math.max(
    1,
    Math.floor(ad * XINGYUN_BURN_AD_RATIO + ap * XINGYUN_BURN_AP_RATIO + 1e-9),
  )
  const wave = getActiveWave(encounter)
  const strikeElement = resolveUnitElement(caster, CombatElement.Fire)
  for (let i = 0; i < opponents.length; i++) {
    const foe = opponents[i]
    if (!isTargetAlive(encounter, foe)) continue
    const strikeStats = buildStrikeStats(
      caster,
      Math.max(0, power),
      CombatDamageKind.Physical,
      strikeElement,
    )
    const rawDamage = power > 0 ? Math.max(0, resolveStrikeDamage(strikeStats, foe)) : 0
    const settled = applyCombatDamage(encounter, caster, foe, rawDamage)
    applyRanhun(caster, foe, strikeElement, settled.actual, at, encounter)
    if (wave) wave.addThreatDelta(caster, settled.damage)
    else caster.threat += settled.damage
    encounter.statsBook?.recordHitUnit(
      caster,
      foe,
      CombatDamageKind.Physical,
      settled.damage,
      Math.max(0, power - settled.damage),
      strikeElement,
      EquipmentIds.StarfallCrown,
    )
    events.push({
      atSeconds: at,
      attackerId: caster.id,
      targetId: foe.id,
      damage: settled.damage,
      hit: true,
      damageKind: CombatDamageKind.Physical,
      targetHitpointsAfter: foe.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: EquipmentIds.StarfallCrown,
      healing: 0,
      attackerManapointsAfter: caster.manapoints,
      targetManapointsAfter: foe.manapoints,
      attackerShieldAfter: caster.shield,
      targetShieldAfter: foe.shield,
    })
    if (isTargetAlive(encounter, foe)) {
      addRanhunStacks(caster, foe, burnStacks, at, encounter)
    }
  }
}

function tickXingyun(
  encounter: CombatEncounterState,
  at: number,
  events: CombatEvent[],
): void {
  if (at < XINGYUN_TRIGGER_AT_SECONDS - 1e-9) return
  const casters: CombatantState[] = []
  const flipOrder = encounter.isSymmetric && (encounter.seed & 1n) !== 0n
  const firstSide = flipOrder ? encounter.enemies : encounter.playerAllies
  const secondSide = flipOrder ? encounter.playerAllies : encounter.enemies
  collectXingyunCasters(firstSide, casters)
  collectXingyunCasters(secondSide, casters)
  if (casters.length === 0) return

  if (encounter.isSymmetric && casters.length > 1 && encounter.activeWave === null) {
    const wave = new SimultaneousCombatWave(events.length)
    encounter.activeWave = wave
    try {
      for (let i = 0; i < casters.length; i++) {
        wave.beginActor()
        executeSingleXingyun(encounter, casters[i], at, events)
      }
    } finally {
      encounter.activeWave = null
    }
    wave.commit(encounter, events, (gain) => commitWaveXueji(encounter, gain, at, events))
    return
  }

  for (let i = 0; i < casters.length; i++) {
    executeSingleXingyun(encounter, casters[i], at, events)
  }
}

function executeSingleShengjiZhanfang(
  encounter: CombatEncounterState,
  caster: CombatantState,
  at: number,
  events: CombatEvent[],
): void {
  if (!caster.isAlive) return
  const stacks = caster.buffStacks(BuffIds.Shengjizhanfang)
  if (stacks <= 0) return
  const wave = getActiveWave(encounter)
  if (!containsTrait(caster.stats.traits, TraitIds.Shengjizhanfang)) {
    if (wave) {
      wave.deferBuffOp(() => caster.removeBuffsWhere((b) => b.buffId === BuffIds.Shengjizhanfang), 'remove')
    } else {
      caster.removeBuffsWhere((b) => b.buffId === BuffIds.Shengjizhanfang)
    }
    return
  }
  const opponents = encounter.opponentsOf(caster)
  let hasAliveOpponent = false
  for (let i = 0; i < opponents.length; i++) {
    if (isTargetAlive(encounter, opponents[i])) {
      hasAliveOpponent = true
      break
    }
  }
  if (!hasAliveOpponent) return

  if (wave) {
    wave.deferBuffOp(() => caster.removeBuffsWhere((b) => b.buffId === BuffIds.Shengjizhanfang), 'remove')
  } else {
    caster.removeBuffsWhere((b) => b.buffId === BuffIds.Shengjizhanfang)
  }
  const strikeElement = resolveUnitElement(caster, CombatElement.None)
  const strikeStats = buildStrikeStats(caster, stacks, CombatDamageKind.Spell, strikeElement)
  for (let i = 0; i < opponents.length; i++) {
    const foe = opponents[i]
    if (!isTargetAlive(encounter, foe)) continue
    const damage = Math.max(0, resolveStrikeDamage(strikeStats, foe))
    const settled = applyCombatDamage(encounter, caster, foe, damage)
    applyRanhun(caster, foe, strikeElement, settled.actual, at, encounter)
    if (wave) wave.addThreatDelta(caster, settled.damage)
    else caster.threat += settled.damage
    const damageKind = foe.incomingDamageKind(strikeStats.damageKind)
    encounter.statsBook?.recordHitUnit(
      caster,
      foe,
      damageKind,
      settled.damage,
      Math.max(0, stacks - settled.damage),
      strikeElement,
      TraitIds.Shengjizhanfang,
    )
    events.push({
      atSeconds: at,
      attackerId: caster.id,
      targetId: foe.id,
      damage: settled.damage,
      hit: true,
      damageKind,
      targetHitpointsAfter: foe.hitpoints,
      critical: false,
      break: false,
      parried: false,
      abilityId: TraitIds.Shengjizhanfang,
      healing: 0,
      attackerManapointsAfter: caster.manapoints,
      targetManapointsAfter: foe.manapoints,
      attackerShieldAfter: caster.shield,
      targetShieldAfter: foe.shield,
    })
  }
}

function tickShengjiZhanfang(
  encounter: CombatEncounterState,
  firstSide: readonly CombatantState[],
  secondSide: readonly CombatantState[],
  at: number,
  events: CombatEvent[],
): void {
  const casters: CombatantState[] = []
  for (let i = 0; i < firstSide.length; i++) {
    const unit = firstSide[i]
    if (unit.isAlive && !unit.isTimeFrozen && unit.buffStacks(BuffIds.Shengjizhanfang) > 0) {
      if (!containsTrait(unit.stats.traits, TraitIds.Shengjizhanfang)) {
        unit.removeBuffsWhere((b) => b.buffId === BuffIds.Shengjizhanfang)
        continue
      }
      casters.push(unit)
    }
  }
  for (let i = 0; i < secondSide.length; i++) {
    const unit = secondSide[i]
    if (unit.isAlive && !unit.isTimeFrozen && unit.buffStacks(BuffIds.Shengjizhanfang) > 0) {
      if (!containsTrait(unit.stats.traits, TraitIds.Shengjizhanfang)) {
        unit.removeBuffsWhere((b) => b.buffId === BuffIds.Shengjizhanfang)
        continue
      }
      casters.push(unit)
    }
  }
  if (casters.length === 0) return

  if (encounter.isSymmetric && casters.length > 1 && encounter.activeWave === null) {
    const wave = new SimultaneousCombatWave(events.length)
    encounter.activeWave = wave
    try {
      for (let i = 0; i < casters.length; i++) {
        wave.beginActor()
        executeSingleShengjiZhanfang(encounter, casters[i], at, events)
      }
    } finally {
      encounter.activeWave = null
    }
    wave.commit(encounter, events, (gain) => commitWaveXueji(encounter, gain, at, events))
    return
  }

  for (let i = 0; i < casters.length; i++) {
    executeSingleShengjiZhanfang(encounter, casters[i], at, events)
  }
}

function applyEnvironmentSecondChannels(
  encounter: CombatEncounterState,
  unit: CombatantState,
  at: number,
  events: CombatEvent[],
): void {
  if (!unit.isAlive || unit.buffs.length === 0) return
  const hpDecayRatio = unit.buffTotal(BuffEffectChannel.MaxHpDecayPerSecondRatio)
  if (hpDecayRatio > 0) {
    const loss = Math.min(unit.hitpoints, unit.stats.maxHitpoints * hpDecayRatio)
    if (loss > 0) {
      unit.hitpoints = Math.max(0, unit.hitpoints - loss)
      if (!unit.isAlive) {
        unit.shield = 0
        unit.removeBuffsWhere((b) => isQingtianBuff(b.buffId) || b.buffId === BuffIds.Shengjizhanfang)
        encounter.notifyAliveCountsChanged()
      }
      unit.syncDerivedStacks()
      const envId =
        unit.buffStacks(BuffIds.JieyunDecay) > 0 ? BuffIds.JieyunDecay : BuffIds.KurongJieqi
      events.push({
        atSeconds: at,
        attackerId: unit.id,
        targetId: unit.id,
        damage: loss,
        hit: true,
        damageKind: CombatDamageKind.True,
        targetHitpointsAfter: unit.hitpoints,
        critical: false,
        break: false,
        parried: false,
        abilityId: envId,
        healing: 0,
        attackerManapointsAfter: unit.manapoints,
        targetManapointsAfter: unit.manapoints,
        attackerShieldAfter: unit.shield,
        targetShieldAfter: unit.shield,
      })
      onUnitHpLost(encounter, unit, loss, at, true, events)
    }
  }
  const mpDrainRatio = unit.buffTotal(BuffEffectChannel.MaxMpDrainPerSecondRatio)
  if (mpDrainRatio > 0 && unit.isAlive && unit.manapoints > 0) {
    unit.manapoints = Math.max(0, unit.manapoints - unit.stats.maxManapoints * mpDrainRatio)
  }
}

function expireUnitBuffs(unit: CombatantState, effectAt: number, events: CombatEvent[]): void {
  if (unit.buffs.length === 0) return
  if (unit.isTimeFrozen) {
    unit.removeBuffsWhere(
      (b) => buffEffectValue(b, BuffEffectChannel.FreezeUnitClock) > 0 && b.expiresAtSeconds <= effectAt + 1e-9,
    )
  }
  if (!unit.isTimeFrozen && unit.buffs.length > 0) {
    // 到期直接返还气血通道（如长生返元）：不吃治疗增幅、不受减疗影响、不触发生机绽放。
    if (unit.isAlive) {
      let delayedHeal = 0
      const buffs = unit.buffs
      for (let i = 0; i < buffs.length; i++) {
        const buff = buffs[i]
        if (buff.expiresAtSeconds > effectAt + 1e-9) continue
        const amount = buffEffectValue(buff, BuffEffectChannel.DelayedFlatHealOnExpire)
        if (amount > 0) delayedHeal += amount
      }
      if (delayedHeal > 1e-9) {
        const healed = Math.min(unit.stats.maxHitpoints - unit.hitpoints, delayedHeal)
        if (healed > 1e-9) {
          unit.hitpoints = Math.min(unit.stats.maxHitpoints, unit.hitpoints + healed)
          unit.syncDerivedStacks()
          events.push({
            atSeconds: effectAt,
            attackerId: unit.id,
            targetId: unit.id,
            damage: 0,
            hit: true,
            damageKind: CombatDamageKind.True,
            targetHitpointsAfter: unit.hitpoints,
            critical: false,
            break: false,
            parried: false,
            abilityId: BuffIds.ChangshengReturn,
            healing: healed,
            attackerManapointsAfter: unit.manapoints,
            targetManapointsAfter: unit.manapoints,
            attackerShieldAfter: unit.shield,
            targetShieldAfter: unit.shield,
          })
        }
      }
    }
    unit.removeBuffsWhere((b) => b.expiresAtSeconds <= effectAt + 1e-9)
  }
}

function trialDamageEvent(encounter: CombatEncounterState, source: CombatantState, target: CombatantState,
  damage: number, abilityId: string, atSeconds: number, events: CombatEvent[]) {
  encounter.statsBook?.recordHitUnit(source, target, CombatDamageKind.True, damage, 0, CombatElement.None, abilityId)
  events.push({ atSeconds, attackerId: source.id, targetId: target.id, damage, abilityId,
    damageKind: CombatDamageKind.True, hit: true, critical: false, break: false, parried: false, healing: 0,
    targetHitpointsAfter: target.hitpoints, attackerManapointsAfter: source.manapoints, targetManapointsAfter: target.manapoints,
    attackerShieldAfter: source.shield, targetShieldAfter: target.shield })
}

function tickTrial(encounter: CombatEncounterState, at: number, regen: boolean, events: CombatEvent[]) {
  const { player, cloud, path, pulseDamage } = encounter.player.trial!
  if (!cloud.isAlive) return
  if (path === 'jindan.liuguang' && Math.round(at) % 10 === 0) {
    cloud.setBuff(trialBuff(BuffIds.Jilei, '疾雷', Math.min(99, cloud.buffStacks(BuffIds.Jilei) + 1),
      [{ channel: BuffEffectChannel.ActionSpeedPoints, value: 10 }]))
  }
  if (!player.isAlive) return
  if (path === 'jindan.cangming') {
    if (cloud.manapoints > 1e-9) {
      const drain = player.manapoints * .1
      player.manapoints -= drain
      cloud.manapoints = Math.max(0, cloud.manapoints - drain)
    }
    if (cloud.manapoints <= 1e-9) player.removeBuffsWhere(b => b.buffId === BuffIds.ShilingLeiyu)
  } else if (path === 'jindan.qinghua') {
    const amount = player.hitpoints * .1
    for (const target of [player, cloud]) {
      if (!target.isAlive) continue
      const loss = Math.min(amount, target.hitpoints)
      target.hitpoints -= loss
      if (!target.isAlive) {
        target.shield = 0
        encounter.notifyAliveCountsChanged()
      }
      target.syncDerivedStacks()
      trialDamageEvent(encounter, target === player ? cloud : player, target, loss, BuffIds.KurongJieqi, at, events)
      onUnitHpLost(encounter, target, loss, at, true, events)
    }
  } else if (path === 'jindan.changsheng' && regen) {
    for (const target of [player, cloud]) {
      if (!target.isAlive) continue
      const source = target === player ? cloud : player
      const hit = applyCombatDamage(encounter, source, target, pulseDamage, false, true, null, false)
      trialDamageEvent(encounter, source, target, hit.damage, path, at, events)
      if (target === player && player.isAlive && hit.actual > 1e-9) {
        player.setBuff(trialBuff(BuffIds.ChangshengReturn + ':' + Math.round(at), '长生返元', 1,
          [{ channel: BuffEffectChannel.DelayedFlatHealOnExpire, value: hit.actual }], at + 2))
      }
    }
  }
}

function activateFabao(encounter: CombatEncounterState, unit: CombatantState, events: CombatEvent[]): void {
  const convert = unit.fabao?.fabaoItemId === FIRE_COVER && unit.buffStacks(BuffIds.Ranhun) > 0
  const before = convert ? unit.buffStacks('buff.ganlu') : 0
  const activation = tickFabao(encounter, unit)
  if (convert) {
    // 本秒旧甘露已跳，仅补开罩后多出的层数。
    const delta = unit.buffStacks('buff.ganlu') - before
    if (delta > 0) applySecondHeal(unit, encounter.statsBook, delta)
  }
  if (!activation) return
  if (activation.id === MIRROR) return summon(encounter, unit, MIRROR, null, basicAttackSeconds, activation.paid)
  const power = 2 * activation.paid / (activation.paid + 165_000)
  const side = symmetricUnitSide(encounter.seed, unit.side, unit.sideIndex)
  const opponents = encounter.opponentsOf(unit)
  for (let i = 0; i < 12 && unit.isAlive; i++) {
    const target = selectTarget(opponents, encounter.seed, side, unit.attackCount, 120n, false, encounter)
    if (!target) break
    const s = unit.effectiveStats
    resolveAttack(encounter, unit, target, side, encounter.elapsedSeconds, events,
      { ...s, attackPower: (s.attackPower + 0.3 * s.spellAttack) * power, damageKind: CombatDamageKind.Physical }, null, SWORDS)
  }
}

function applyBuffTickPhase(encounter: CombatEncounterState, effectAt: number, events: CombatEvent[]): void {
  const regenTick =
    effectAt > 1e-9 && Math.abs(effectAt / BUFF_TICK_SECONDS - Math.round(effectAt / BUFF_TICK_SECONDS)) <= 1e-9
  const secondTick =
    effectAt > 1e-9 &&
    Math.abs(effectAt / THREAT_TICK_SECONDS - Math.round(effectAt / THREAT_TICK_SECONDS)) <= 1e-9
  const flipSides = encounter.isSymmetric && (encounter.seed & 1n) !== 0n
  const firstSide = flipSides ? encounter.enemies : encounter.playerAllies
  const secondSide = flipSides ? encounter.playerAllies : encounter.enemies
  if (encounter.isSymmetric) encounter.deferAliveCountNotifications = true
  try {
    if (regenTick || secondTick) {
      const statsBook = encounter.statsBook
      const advanceSide = (side: readonly CombatantState[]) => {
        for (let i = 0; i < side.length; i++) {
          const unit = side[i]
          if (unit.isTimeFrozen) continue
          const aliveBefore = unit.isAlive
          tickUnitBuffEffects(encounter, unit, statsBook, regenTick, secondTick, effectAt)
          if (secondTick && unit.buffs.length > 0) {
            applyEnvironmentSecondChannels(encounter, unit, effectAt, events)
          }
          if (secondTick && unit.isAlive && unit.fabao?.fabaoItemId) activateFabao(encounter, unit, events)
          if (regenTick) applyXueqihuadun(encounter, unit)
          if (aliveBefore !== unit.isAlive) encounter.notifyAliveCountsChanged()
          if (secondTick) {
            tickRanhun(encounter, unit, effectAt, events)
          }
        }
      }
      advanceSide(firstSide)
      advanceSide(secondSide)
      if (secondTick) {
        if (encounter.player.trial) tickTrial(encounter, effectAt, regenTick, events)
        for (let i = 0; i < firstSide.length; i++) {
          if (firstSide[i].buffs.length > 0 && !firstSide[i].isTimeFrozen) {
            firstSide[i].decayBuffStacksPerSecond()
          }
        }
        for (let i = 0; i < secondSide.length; i++) {
          if (secondSide[i].buffs.length > 0 && !secondSide[i].isTimeFrozen) {
            secondSide[i].decayBuffStacksPerSecond()
          }
        }
        tickShengjiZhanfang(encounter, firstSide, secondSide, effectAt, events)
      }
      if (regenTick) {
        tickPeriodicFormations(encounter, effectAt, events)
      }
    }
    if (effectAt >= XINGYUN_TRIGGER_AT_SECONDS - 1e-9) {
      tickXingyun(encounter, effectAt, events)
    }
    for (let i = 0; i < firstSide.length; i++) {
      expireUnitBuffs(firstSide[i], effectAt, events)
    }
    for (let i = 0; i < secondSide.length; i++) {
      expireUnitBuffs(secondSide[i], effectAt, events)
    }
  } finally {
    if (encounter.isSymmetric) encounter.flushAliveCountNotifications()
  }
}

function interruptUnitCast(unit: CombatantState): void {
  const pending = unit.pendingSkillIndex
  unit.pendingSkillIndex = -1
  if (pending >= 0) unit.pendingActionDurationSeconds = 0
  // 引导技能（总纲 §7.8.4）：同时移除引导状态；已结算至少 1 跳时不退还、冷却照常。
  let channelStarted = false
  for (let i = 0; i < unit.skills.length; i++) {
    const channel = abilityChannel(unit.skills[i].ability)
    if (!channel) continue
    const remaining = unit.buffStacks(channel.buffId)
    if (remaining <= 0) continue
    if (i === pending && remaining < channel.ticks) channelStarted = true
    unit.removeBuffsWhere((b) => b.buffId === channel.buffId)
  }
  if (pending < 0 || pending >= unit.skills.length || channelStarted) return
  const ability = unit.skills[pending].ability
  unit.manapoints = Math.min(
    unit.stats.maxManapoints,
    unit.manapoints + (ability.id === 'ability.tunri' ? unit.tunriMana : abilityNumber(ability, 'manaCost')),
  )
  unit.tunriMana = 0
  const hpCostRatio = abilityNumber(ability, 'hpCostMaxHpRatio')
  if (hpCostRatio > 0 && unit.isAlive) {
    unit.hitpoints = Math.min(
      unit.stats.maxHitpoints,
      unit.hitpoints + unit.stats.maxHitpoints * hpCostRatio,
    )
    unit.syncDerivedStacks()
  }
  if (unit.skillCooldownUntil && pending < unit.skillCooldownUntil.length) {
    unit.skillCooldownUntil[pending] = 0
  }
}

function interruptAllCasts(encounter: CombatEncounterState): void {
  for (let i = 0; i < encounter.playerAllies.length; i++) interruptUnitCast(encounter.playerAllies[i])
  for (let i = 0; i < encounter.enemies.length; i++) interruptUnitCast(encounter.enemies[i])
}

function hasPendingCastOrChannel(unit: CombatantState): boolean {
  if (unit.pendingSkillIndex >= 0) return true
  if (unit.buffs.length === 0 || unit.skills.length === 0) return false
  for (let i = 0; i < unit.skills.length; i++) {
    const channel = abilityChannel(unit.skills[i].ability)
    if (channel && unit.buffStacks(channel.buffId) > 0) return true
  }
  return false
}

export function interruptDeadUnits(encounter: CombatEncounterState): void {
  const firstSide = encounter.isSymmetric ? encounter.sideA : encounter.playerAllies
  const secondSide = encounter.isSymmetric ? encounter.sideB : encounter.enemies
  for (let i = 0; i < firstSide.length; i++) {
    if (!firstSide[i].isAlive && hasPendingCastOrChannel(firstSide[i])) {
      interruptUnitCast(firstSide[i])
    }
  }
  for (let i = 0; i < secondSide.length; i++) {
    if (!secondSide[i].isAlive && hasPendingCastOrChannel(secondSide[i])) {
      interruptUnitCast(secondSide[i])
    }
  }
}

function anyAliveUnits(units: readonly CombatantState[]): boolean {
  for (let i = 0; i < units.length; i++) {
    if (units[i].isAlive) return true
  }
  return false
}

function applyOutcomePhase(encounter: CombatEncounterState, events: CombatEvent[]): void {
  const alliesAlive = anyAliveUnits(encounter.playerAllies)
  const enemiesAlive = anyAliveUnits(encounter.enemies)
  if (!alliesAlive && !encounter.wipeEndsBattle && Number.isFinite(encounter.nextAllyRespawnAtSeconds)) {
    encounter.outcome = CombatOutcome.Running
  } else if (alliesAlive && enemiesAlive) {
    encounter.outcome = CombatOutcome.Running
  } else if (alliesAlive && !enemiesAlive) {
    encounter.outcome = CombatOutcome.PlayerWon
  } else if (!alliesAlive && enemiesAlive) {
    encounter.outcome = CombatOutcome.EnemyWon
  } else {
    encounter.outcome = CombatOutcome.Draw
  }
  if (encounter.outcome !== CombatOutcome.Running) {
    expireSummons(encounter, true)
    settleWaveEndShields(encounter, events)
  }
}

// ---------- 边界推进与调度 ----------

function scanBuffUnit(
  unit: CombatantState,
  elapsedSeconds: number,
  state: { next: number; regenPending: boolean; threatTickPending: boolean },
): void {
  const buffs = unit.buffs
  if (unit.summonSourceId && unit.isAlive) state.next = Math.min(state.next, unit.summonExpiresAtSeconds)
  if (unit.isTimeFrozen) {
    for (let i = 0; i < buffs.length; i++) {
      if (
        buffEffectValue(buffs[i], BuffEffectChannel.FreezeUnitClock) > 0 &&
        buffs[i].expiresAtSeconds < state.next
      ) {
        state.next = buffs[i].expiresAtSeconds
      }
    }
    return
  }
  if (unit.isAlive && unit.fabao?.fabaoItemId) state.threatTickPending = true
  if (unit.stats.hpRegen !== 0 || unit.stats.mpRegen !== 0) state.regenPending = true
  if (buffs.length > 0) {
    if (unit.buffRegenTickPending) state.regenPending = true
    if (unit.buffSecondTickPending) state.threatTickPending = true
    for (let i = 0; i < buffs.length; i++) {
      if (buffs[i].expiresAtSeconds < state.next) state.next = buffs[i].expiresAtSeconds
    }
  }
  if (
    !state.regenPending &&
    (buffs.length > 0 || unit.externalBuffStacks !== null) &&
    (unit.buffStacks('formation.tianlei') > 0 ||
      unit.buffStacks('formation.xuesha') > 0 ||
      unit.buffStacks('formation.gengjin') > 0 ||
      unit.buffStacks('formation.fentian') > 0 ||
      unit.buffStacks('formation.zhenyue') > 0)
  ) {
    state.regenPending = true
  }
  if (!state.regenPending && containsTrait(unit.stats.traits, TraitIds.Xueqihuadun)) {
    state.regenPending = true
  }
  if (!state.threatTickPending && containsTrait(unit.stats.traits, TraitIds.Yangjianshu)) {
    state.threatTickPending = true
  }
  if (
    unit.isAlive &&
    elapsedSeconds < XINGYUN_TRIGGER_AT_SECONDS - 1e-9 &&
    !unit.starfallTriggered &&
    ((unit.stats.equipmentPassives ?? 0) & EquipmentPassives.Xingyun) !== 0 &&
    XINGYUN_TRIGGER_AT_SECONDS < state.next
  ) {
    state.next = XINGYUN_TRIGGER_AT_SECONDS
  }
}

function nextBuffBoundary(encounter: CombatEncounterState): number {
  const state = {
    next: Number.POSITIVE_INFINITY,
    regenPending: false,
    threatTickPending: false,
  }
  for (let i = 0; i < encounter.playerAllies.length; i++) {
    scanBuffUnit(encounter.playerAllies[i], encounter.elapsedSeconds, state)
  }
  for (let i = 0; i < encounter.enemies.length; i++) {
    scanBuffUnit(encounter.enemies[i], encounter.elapsedSeconds, state)
  }
  if (state.regenPending) {
    state.next = Math.min(
      state.next,
      (Math.floor(encounter.elapsedSeconds / BUFF_TICK_SECONDS) + 1) * BUFF_TICK_SECONDS,
    )
  }
  if (state.threatTickPending) {
    state.next = Math.min(
      state.next,
      (Math.floor(encounter.elapsedSeconds / THREAT_TICK_SECONDS) + 1) * THREAT_TICK_SECONDS,
    )
  }
  return state.next
}

function naturalNextAttackOrRespawn(encounter: CombatEncounterState): number {
  if (encounter.isAllAlliesDowned) return encounter.nextAllyRespawnAtSeconds
  let next = Number.POSITIVE_INFINITY
  for (let i = 0; i < encounter.playerAllies.length; i++) {
    const ally = encounter.playerAllies[i]
    if (ally.isTimeFrozen || actionPaused(ally)) continue
    if (ally.isAlive && ally.nextAttackAtSeconds < next) next = ally.nextAttackAtSeconds
    else if (!ally.isAlive && ally.respawnAtSeconds < next) next = ally.respawnAtSeconds
  }
  for (let i = 0; i < encounter.enemies.length; i++) {
    const enemy = encounter.enemies[i]
    if (enemy.isTimeFrozen || actionPaused(enemy)) continue
    if (enemy.isAlive && enemy.nextAttackAtSeconds < next) next = enemy.nextAttackAtSeconds
  }
  return next
}

export function nextCombatBoundarySeconds(
  encounter: CombatEncounterState,
  targetSeconds: number,
): number {
  const next = naturalNextAttackOrRespawn(encounter)
  const effectAt = nextBuffBoundary(encounter)
  return Math.min(targetSeconds, Math.min(next, effectAt))
}

export type CombatBoundaryAfterHook = (
  encounter: CombatEncounterState,
  delta: CombatFactDelta,
  acted: boolean,
) => void

export class CombatBoundaryHookDispatcher {
  private readonly afterBoundary: CombatBoundaryAfterHook
  private readonly tracker: CombatFactTracker | null
  private readonly nextCastingWake: ((encounter: CombatEncounterState) => number) | null
  private accAllies = new Uint8Array(0)
  private accEnemies = new Uint8Array(0)
  private accAllyUnion = 0
  private accEnemyUnion = 0
  private accFacts = 0

  constructor(
    afterBoundary: CombatBoundaryAfterHook,
    tracked: CombatEncounterState | null = null,
    nextCastingWake: ((encounter: CombatEncounterState) => number) | null = null,
  ) {
    this.afterBoundary = afterBoundary
    this.tracker = tracked ? new CombatFactTracker(tracked) : null
    this.nextCastingWake = nextCastingWake
  }

  nextConsumableCastingWakeSeconds(encounter: CombatEncounterState): number {
    if (encounter.outcome !== CombatOutcome.Running || encounter.player.isTimeFrozen) {
      return Number.POSITIVE_INFINITY
    }
    return this.nextCastingWake ? this.nextCastingWake(encounter) : Number.POSITIVE_INFINITY
  }

  markExternal(): void {
    this.tracker?.markExternal()
  }

  foldFacts(encounter: CombatEncounterState): void {
    if (!this.tracker) {
      foldPendingWake(encounter, FULL_FACT_DELTA)
      return
    }
    const delta = this.tracker.advance(encounter)
    foldPendingWake(encounter, delta)
    if (delta.allies) {
      if (this.accAllies.length < delta.allies.length) {
        const next = new Uint8Array(delta.allies.length)
        next.set(this.accAllies)
        this.accAllies = next
      }
      for (let i = 0; i < delta.allies.length; i++) this.accAllies[i] |= delta.allies[i]
    }
    if (delta.enemies) {
      if (this.accEnemies.length < delta.enemies.length) {
        const next = new Uint8Array(delta.enemies.length)
        next.set(this.accEnemies)
        this.accEnemies = next
      }
      for (let i = 0; i < delta.enemies.length; i++) this.accEnemies[i] |= delta.enemies[i]
    }
    this.accAllyUnion |= delta.allyUnion
    this.accEnemyUnion |= delta.enemyUnion
    this.accFacts |= delta.facts
  }

  onOutcome(encounter: CombatEncounterState, acted: boolean): void {
    this.foldFacts(encounter)
    if (!this.tracker) {
      this.afterBoundary(encounter, FULL_FACT_DELTA, acted)
      return
    }
    const allyCount = encounter.memberCount
    const enemyCount = encounter.enemies.length
    const alliesCopy = new Uint8Array(allyCount)
    alliesCopy.set(this.accAllies.subarray(0, Math.min(this.accAllies.length, allyCount)))
    const enemiesCopy = new Uint8Array(enemyCount)
    enemiesCopy.set(this.accEnemies.subarray(0, Math.min(this.accEnemies.length, enemyCount)))
    const delta: CombatFactDelta = {
      allies: alliesCopy,
      enemies: enemiesCopy,
      allyUnion: this.accAllyUnion,
      enemyUnion: this.accEnemyUnion,
      facts: this.accFacts,
    }
    this.accAllies.fill(0)
    this.accEnemies.fill(0)
    this.accAllyUnion = 0
    this.accEnemyUnion = 0
    this.accFacts = 0
    this.afterBoundary(encounter, delta, acted)
  }
}

function registerNewlyDownedAllies(
  encounter: CombatEncounterState,
  playerDeaths: { list: number[] | null },
  allyDeaths: { list: AllyMark[] | null },
): void {
  if (encounter.playerRespawnSeconds <= 0) return
  for (let i = 0; i < encounter.playerAllies.length; i++) {
    const ally = encounter.playerAllies[i]
    if (ally.isSummon || ally.isAlive || Number.isFinite(ally.respawnAtSeconds)) {
      continue
    }
    if (ally.fabao?.fabaoItemId) stopFabao(ally)
    ally.removeBuffsWhere(b => b.buffId === 'action.replan')
    ally.respawnAtSeconds = encounter.elapsedSeconds + encounter.playerRespawnSeconds
    ally.respawnDeadlineSeconds = encounter.elapsedSeconds + encounter.playerRespawnSeconds * 2
    if (encounter.isAllAlliesDowned) interruptAllCasts(encounter)
    else interruptUnitCast(ally)
    if (i === encounter.selfIndex) {
      ;(playerDeaths.list ??= []).push(encounter.elapsedSeconds)
    } else {
      ;(allyDeaths.list ??= []).push({ memberIndex: i, atSeconds: encounter.elapsedSeconds })
    }
  }
}

function advanceEncounterClock(encounter: CombatEncounterState, nextElapsed: number): void {
  const prev = encounter.elapsedSeconds
  const dt = nextElapsed - prev
  encounter.elapsedSeconds = nextElapsed
  if (dt <= 0) return
  for (let i = 0; i < encounter.playerAllies.length; i++) {
    const unit = encounter.playerAllies[i]
    if (unit.isTimeFrozen) unit.shiftTimersForTimeFreeze(prev, dt)
    else if (actionPaused(unit)) unit.nextAttackAtSeconds += dt
  }
  for (let i = 0; i < encounter.enemies.length; i++) {
    const unit = encounter.enemies[i]
    if (unit.isTimeFrozen) unit.shiftTimersForTimeFreeze(prev, dt)
    else if (actionPaused(unit)) unit.nextAttackAtSeconds += dt
  }
}

function isDue(encounter: CombatEncounterState, unit: CombatantState): boolean {
  if (!unit.isAlive || unit.isTimeFrozen || actionPaused(unit) || unit.nextAttackAtSeconds > encounter.elapsedSeconds + 1e-12) return false
  if (!unit.buffStacks('action.replan')) return true
  unit.removeBuffsWhere(b => b.buffId === 'action.replan')
  const opponents = encounter.opponentsOf(unit)
  const side = symmetricUnitSide(encounter.seed, unit.side, unit.sideIndex)
  decideNextAction(encounter, unit, encounter.alliesOf(unit), opponents,
    selectTarget(opponents, encounter.seed, side, unit.attackCount, SYMMETRIC_DECIDE_TARGET_CHANNEL))
  return false
}

function advanceCombatBoundary(
  encounter: CombatEncounterState,
  targetSeconds: number,
  events: CombatEvent[],
  playerDeaths: { list: number[] | null },
  playerRespawns: { list: number[] | null },
  allyDeaths: { list: AllyMark[] | null },
  allyRespawns: { list: AllyMark[] | null },
  hook: CombatBoundaryHookDispatcher | null,
): boolean {
  const nextAtkOrRespawn = naturalNextAttackOrRespawn(encounter)
  const effectAt = nextBuffBoundary(encounter)
  const naturalBoundary = Math.min(nextAtkOrRespawn, effectAt)
  if (!Number.isFinite(naturalBoundary)) {
    throw new Error('战斗攻击时间无效。')
  }
  if (hook !== null) {
    const castingWake = hook.nextConsumableCastingWakeSeconds(encounter)
    if (
      castingWake > encounter.elapsedSeconds + 1e-9 &&
      castingWake < naturalBoundary - 1e-9 &&
      castingWake <= targetSeconds + 1e-12
    ) {
      advanceEncounterClock(encounter, Math.min(castingWake, targetSeconds))
      hook.onOutcome(encounter, false)
      encounter.drainDerivedEvents(events)
      applyOutcomePhase(encounter, events)
      return true
    }
  }
  if (naturalBoundary > targetSeconds) {
    advanceEncounterClock(encounter, targetSeconds)
    return false
  }
  advanceEncounterClock(encounter, Math.max(encounter.elapsedSeconds, naturalBoundary))

  expireSummons(encounter)
  let acted = false
  if (effectAt <= encounter.elapsedSeconds + 1e-12) {
    applyBuffTickPhase(encounter, effectAt, events)
    encounter.drainDerivedEvents(events)
    if (encounter.isSymmetric) {
      interruptDeadUnits(encounter)
    } else {
      for (let i = 0; i < encounter.enemies.length; i++) {
        if (!encounter.enemies[i].isAlive && hasPendingCastOrChannel(encounter.enemies[i])) {
          interruptUnitCast(encounter.enemies[i])
        }
      }
    }
  }

  // 倒地复活（不动点收敛循环防下标顺序污染）
  const allyCount = encounter.memberCount
  for (let pass = 0; pass < allyCount; pass++) {
    let revivedInPass = false
    for (let i = 0; i < allyCount; i++) {
      const ally = encounter.playerAllies[i]
      if (
        ally.isAlive ||
        !Number.isFinite(ally.respawnAtSeconds) ||
        ally.respawnAtSeconds > encounter.elapsedSeconds + 1e-12
      ) {
        continue
      }
      if (!encounter.canRespawn(i).ok) continue
      hook?.foldFacts(encounter)
      ally.respawnWaitingUntilSeconds = Number.POSITIVE_INFINITY
      ally.hitpoints = ally.stats.maxHitpoints
      ally.syncDerivedStacks()
      ally.respawnAtSeconds = Number.POSITIVE_INFINITY
      ally.respawnDeadlineSeconds = Number.POSITIVE_INFINITY
      encounter.notifyAliveCountsChanged()
      hook?.foldFacts(encounter)
      decideInitialActions(encounter)
      if (i === encounter.selfIndex) {
        ;(playerRespawns.list ??= []).push(encounter.elapsedSeconds)
      } else {
        ;(allyRespawns.list ??= []).push({ memberIndex: i, atSeconds: encounter.elapsedSeconds })
      }
      acted = true
      revivedInPass = true
    }
    if (!revivedInPass) break
  }
  for (let i = 0; i < allyCount; i++) {
    const ally = encounter.playerAllies[i]
    if (
      ally.isAlive ||
      !Number.isFinite(ally.respawnAtSeconds) ||
      ally.respawnAtSeconds > encounter.elapsedSeconds + 1e-12
    ) {
      continue
    }
    const can = encounter.canRespawn(i)
    if (!can.ok) {
      ally.respawnAtSeconds = Math.max(can.retryAtSeconds, ally.respawnAtSeconds)
      ally.respawnWaitingUntilSeconds = ally.respawnAtSeconds
    }
  }

  // 出手与倒地
  if (encounter.isSymmetric) {
    const dueUnits: CombatantState[] = []
    const flip = (encounter.seed & 1n) !== 0n
    const firstSide = flip ? encounter.sideB : encounter.sideA
    const secondSide = flip ? encounter.sideA : encounter.sideB
    for (let i = 0; i < firstSide.length; i++) {
      if (isDue(encounter, firstSide[i])) {
        dueUnits.push(firstSide[i])
      }
    }
    for (let i = 0; i < secondSide.length; i++) {
      if (isDue(encounter, secondSide[i])) {
        dueUnits.push(secondSide[i])
      }
    }
    if (dueUnits.length === 1) {
      const u = dueUnits[0]
      const allies = encounter.alliesOf(u)
      const opponents = encounter.opponentsOf(u)
      const side = symmetricUnitSide(encounter.seed, u.side, u.sideIndex)
      const target = selectTarget(
        opponents,
        encounter.seed,
        side,
        u.attackCount,
        SYMMETRIC_RESOLVE_TARGET_CHANNEL,
      )
      resolvePending(encounter, u, allies, opponents, target, side, events)
      interruptDeadUnits(encounter)
      if (u.isAlive) {
        decideNextAction(
          encounter,
          u,
          allies,
          opponents,
          selectTarget(opponents, encounter.seed, side, u.attackCount, SYMMETRIC_DECIDE_TARGET_CHANNEL),
        )
      }
      acted = true
    } else if (dueUnits.length > 1) {
      const wave = new SimultaneousCombatWave(events.length)
      const pendingSkills = new Array<number>(dueUnits.length)
      let waveCasting: Map<CombatantState, number> | undefined
      for (let i = 0; i < dueUnits.length; i++) {
        const unit = dueUnits[i]
        const pending = unit.pendingSkillIndex
        pendingSkills[i] = pending
        if (pending >= 0) (waveCasting ??= new Map()).set(unit, pending)
        unit.pendingSkillIndex = -1
      }
      encounter.activeWave = wave
      encounter.deferAliveCountNotifications = true
      try {
        for (let i = 0; i < dueUnits.length; i++) {
          wave.beginActor()
          const u = dueUnits[i]
          const allies = encounter.alliesOf(u)
          const opponents = encounter.opponentsOf(u)
          const side = symmetricUnitSide(encounter.seed, u.side, u.sideIndex)
          const target = selectTarget(
            opponents,
            encounter.seed,
            side,
            u.attackCount,
            SYMMETRIC_RESOLVE_TARGET_CHANNEL,
          )
          resolvePending(encounter, u, allies, opponents, target, side, events, waveCasting, pendingSkills[i])
        }
      } finally {
        encounter.activeWave = null
        wave.commit(encounter, events, (gain) =>
          commitWaveXueji(encounter, gain, encounter.elapsedSeconds, events),
        )
        encounter.flushAliveCountNotifications()
      }
      interruptDeadUnits(encounter)
      decideNextActionsSimultaneously(encounter, dueUnits)
      acted = true
    } else {
      interruptDeadUnits(encounter)
    }
  } else {
    if (!encounter.isAllAlliesDowned) {
      for (let i = 0; i < encounter.playerAllies.length; i++) {
        const ally = encounter.playerAllies[i]
        if (isDue(encounter, ally)) {
          const side = allySide(i)
          resolvePending(
            encounter,
            ally,
            encounter.playerAllies,
            encounter.enemies,
            selectEnemyTarget(encounter, side, ally.attackCount, 3n),
            side,
            events,
          )
          if (ally.isAlive) {
            hook?.foldFacts(encounter)
            decideNextAction(
              encounter,
              ally,
              encounter.playerAllies,
              encounter.enemies,
              selectEnemyTarget(encounter, side, ally.attackCount, 3n),
            )
          } else {
            interruptUnitCast(ally)
          }
          acted = true
        }
      }
      for (let i = 0; i < encounter.enemies.length; i++) {
        const enemy = encounter.enemies[i]
        if (isDue(encounter, enemy)) {
          const side = BigInt(1 + i)
          const target = selectTarget(
            encounter.playerAllies,
            encounter.seed,
            side,
            enemy.attackCount,
            18n,
          )
          resolvePending(
            encounter,
            enemy,
            encounter.enemies,
            encounter.playerAllies,
            target,
            side,
            events,
          )
          if (enemy.isAlive) {
            hook?.foldFacts(encounter)
            decideNextAction(
              encounter,
              enemy,
              encounter.enemies,
              encounter.playerAllies,
              selectTarget(encounter.playerAllies, encounter.seed, side, enemy.attackCount, 19n),
            )
          } else {
            interruptUnitCast(enemy)
          }
          acted = true
        }
      }
    }
    registerNewlyDownedAllies(encounter, playerDeaths, allyDeaths)
    interruptDeadUnits(encounter)
  }

  encounter.drainDerivedEvents(events)
  expireSummons(encounter)
  encounter.sequence += 1
  applyOutcomePhase(encounter, events)
  hook?.onOutcome(encounter, acted)
  encounter.drainDerivedEvents(events)
  return true
}

export function advanceCombatTo(
  encounter: CombatEncounterState,
  targetSeconds: number,
  hook: CombatBoundaryHookDispatcher | null = null,
): CombatAdvanceResult {
  const from = encounter.elapsedSeconds
  const events: CombatEvent[] = []
  const playerDeaths: { list: number[] | null } = { list: null }
  const playerRespawns: { list: number[] | null } = { list: null }
  const allyDeaths: { list: AllyMark[] | null } = { list: null }
  const allyRespawns: { list: AllyMark[] | null } = { list: null }

  if (encounter.outcome === CombatOutcome.Running) {
    applyOutcomePhase(encounter, events)
    hook?.onOutcome(encounter, false)
  }
  encounter.drainDerivedEvents(events)

  const cappedTarget = Math.min(targetSeconds, encounter.maxBattleSeconds)
  let eventCount = 0
  while (
    encounter.outcome === CombatOutcome.Running &&
    encounter.elapsedSeconds < cappedTarget - 1e-12
  ) {
    if (++eventCount > MAX_EVENTS_PER_ADVANCE) {
      throw new Error('战斗推进超过最大事件数。')
    }
    if (
      !advanceCombatBoundary(
        encounter,
        cappedTarget,
        events,
        playerDeaths,
        playerRespawns,
        allyDeaths,
        allyRespawns,
        hook,
      )
    ) {
      break
    }
  }

  if (
    encounter.outcome === CombatOutcome.Running &&
    Number.isFinite(encounter.maxBattleSeconds) &&
    encounter.elapsedSeconds >= encounter.maxBattleSeconds - 1e-12
  ) {
    encounter.outcome = CombatOutcome.EnemyWon
    encounter.timedOut = true
    expireSummons(encounter, true)
    settleWaveEndShields(encounter, events)
  }

  return {
    encounterId: encounter.encounterId,
    fromSeconds: from,
    toSeconds: targetSeconds,
    outcome: encounter.outcome,
    events,
    sequence: encounter.sequence,
    playerDeathTimestamps: playerDeaths.list,
    playerRespawnTimestamps: playerRespawns.list,
    allyDeathMarks: allyDeaths.list,
    allyRespawnMarks: allyRespawns.list,
  }
}
