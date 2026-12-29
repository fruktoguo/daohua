// 组队协同推演会话容器与个人结算引擎（严格对应 DaoHua.Ecs.ActionParticipationSessionEngine 与 PlayerAggregate.Participation）

import { deterministicRollNext } from './deterministicRoll.ts'
import { resolveEncounterOrDungeon, type GameDataCatalog } from './catalog.ts'
import { PreparationRegen, recoveryBuffs, usesWallClock } from './consumableClock.ts'
import {
  advanceCombatPreparationCore,
  completeCombatAdvanceCore,
  initializeCombatAction,
  restoreCombatBattle,
  sumFrozenBuffStacks,
} from './combatActionRules.ts'
import {
  CombatBoundaryHookDispatcher,
  addRanhunStacks,
  addShengjiZhanfangStacks,
  advanceCombatTo,
  applyRanhun,
  applyCombatDamage,
  grantAbilityBuff,
  interruptDeadUnits,
  notifyUnitAttacked,
  onUnitHpLost,
  onManaSpent,
  resolveUnitElement,
  combatConsumableSaved,
  resolveConsumableCooldownSeconds,
  resolveConsumableHitpointCost,
  resolveConsumableHitpointRestore,
  resolveConsumableManaCost,
  resolveConsumableRanhunStacks,
  resolveConsumableStrikePower,
  resolveStrikeDamage,
  onTalismanUsed,
  rollTalismanCrit,
  rollTalismanHit,
  settleWaveEndShields,
} from './combatEngine.ts'
import {
  CombatOutcome,
  CombatantState,
  CombatEncounterState,
  sumBuffEffect,
  syncDerivedBuffStacks,
  type AllyMark,
  type CombatAdvanceResult,
  type CombatantSnapshot,
  type CombatUnitStatDocument,
  type CombatantTemplate,
} from './combatModels.ts'
import {
  TICKS_PER_MILLISECOND,
  addSecondsExactTicks,
  compareOrdinal,
  roundAwayFromZero,
  ticksDiffSeconds,
  ticksFromUnixSeconds,
  ticksToUnixSeconds,
  createSeed,
  roundToEven,
} from './math.ts'
import {
  MAX_UNIX_BOUNDARY_SECONDS,
  captureCombatState,
  completeResourceRegeneration,
} from './resourceBoundaries.ts'
import {
  AutoUseBar,
  BuffEffectChannel,
  BuffIds,
  CombatElement,
  PercentCurveMode,
  SlotGroupAbility,
  SlotGroupGeneral,
  SlotGroupPotion,
  TECHNIQUE_SUBCATEGORY_TALISMAN,
  abilityLevelForExp,
  canEquipTalismanInAbilitySlot,
  mergeBuffExpiry,
  parseConsumableEffects,
  parseBuffEffects,
  percentMultiplier,
  type CombatRespawnPolicy,
} from './rules.ts'
import {
  ActionQueueStatus,
  CombatExpeditionPhase,
  ConsumableScheduleMode,
  SimEventTail,
  SimPlayerRuntime,
  addCoreAspectExp,
  advanceIdleCombatSkills,
  combatBuffsFromCombatant,
  combatSkillsFromCombatant,
  createEmptyCombatSkillState,
  formatTrimmedFixed,
  resolveExpCapWithLinggen,
  splitAssetKey,
  type ActionConsumableSlot,
  type ActionParticipantSnapshot,
  type ActionSustainedBuff,
  type CombatSkillStateModel,
  type PlayerStatsDelta,
  type SimActionParticipationSpec,
  type SimActionState,
  type SimCombatExpeditionState,
  type SimEvent,
} from './simulationState.ts'
import {
  buildSkillSlotsFromAbilitySlots,
  evaluateTriggers,
  hasCastingRemainingCondition,
  nextCastingRemainingWakeSeconds,
  resolveConsumableTriggers,
} from './triggerEvaluator.ts'
import { isSoloActionCarry, resolveBattleActionSpeed } from './rules.ts'
import {
  BattleFact,
  EMPTY_WAKE_MASK,
  UnitChannel,
  resolveTriggerListWakeMask,
  unionWakeMask,
  wakeMaskWakesOn,
  type CombatFactDelta,
  type SlotWakeMask,
} from './triggerWake.ts'
import {
  EMPTY_BUILDING_EFFECTS,
  type CombatBuffCarryState,
  type PlayerState,
  type SimulatorAssetDto,
} from './types.ts'

const MAX_CONSUMABLE_CASCADE_PASSES = 256
const MAX_TRANSITIONS_PER_ADVANCE = 100_000
const OFFLINE_IDLE_LIMIT_HOURS = 72

export interface ActionParticipationTimedStats {
  atUnixSeconds: number
  delta: PlayerStatsDelta
}

export interface ActionParticipationMemberSettlement {
  fabao?: import('../../fabaoTypes').FabaoState
  sessionId: string
  sequence: number
  playerId: string
  fromTicks: bigint
  toTicks: bigint
  hitpoints: number
  manapoints: number
  regenCarrySeconds: number
  skills: CombatSkillStateModel
  buffs: CombatBuffCarryState[]
  expedition: SimCombatExpeditionState
  progressSeconds: number
  completedRepeats: number
  stats: ActionParticipationTimedStats[]
  assetDeltas: SimulatorAssetDto[]
  events: SimEvent[]
  combatStats: CombatUnitStatDocument[]
  droppedEventCount: number
  consumableSlots: ActionConsumableSlot[] | null
}

interface SessionConsumableSlot {
  memberIndex: number
  itemId: string
  group: string
  slotIndex: number
  cooldownUntilUnixSeconds: number
  sustainedExpiresAtUnixSeconds: number
  consumableEffectPoints?: number
}

// ---------- 等级惩罚与权重（严格对应 Domain.Player.ActionParticipationSpec） ----------

export function calculateLevelMalus(memberLevel: number, highestLevel: number): number {
  if (highestLevel <= 0 || memberLevel <= 0) return 0
  const gap = highestLevel - memberLevel
  const exemptGap = Math.max(memberLevel * 0.2, 12.0)
  if (gap <= exemptGap) return 0
  return Math.min(0.9, 0.03 * (gap - exemptGap))
}

export function captureSustainedBuffs(
  slots: readonly PlayerState['autoUseSlots'][number][],
  catalog: GameDataCatalog,
  effectPoints: number,
): ActionSustainedBuff[] | null {
  let list: ActionSustainedBuff[] | null = null
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    if (
      !slot.enabled ||
      slot.itemId === null ||
      (slot.group !== SlotGroupGeneral && slot.group !== SlotGroupPotion) ||
      slot.actionType !== AutoUseBar.Combat ||
      slot.remainingDurationSeconds <= 0
    ) {
      continue
    }
    const item = catalog.items.get(slot.itemId)
    if (
      !item ||
      item.category !== 'consumable' ||
      !item.consumable ||
      !item.consumable.isContinuous ||
      item.consumable.durationSeconds <= 0 ||
      item.consumable.durable ||
      !item.consumable.usableInBars.has(AutoUseBar.Combat)
    ) {
      continue
    }
    const rawItem = catalog.rawItems.get(item.id)
    const rawCons = rawItem?.consumable as Record<string, unknown> | undefined
    const rawBuffs = rawCons && Array.isArray(rawCons.buffs)
      ? (rawCons.buffs as Record<string, unknown>[])
      : null
    if (!rawBuffs) continue

    for (const buff of rawBuffs) {
      const buffId = String(buff.buffId)
      if (!list) list = []
      list = list.filter((entry) => entry.buffId !== buffId)
      const name = typeof buff.name === 'string' ? buff.name : buffId
      const teamWide =
        item.subCategory === 'formation' && buff.teamWide !== false
      list.push({
        buffId,
        remainingSeconds: slot.remainingDurationSeconds,
        stacks: 1,
        name,
        teamWide,
        effects: parseConsumableEffects(buff, effectPoints, true),
        statRatios: null,
      })
    }
  }
  return list
}

export function captureConsumableSlots(
  slots: readonly PlayerState['autoUseSlots'][number][],
  catalog: GameDataCatalog,
  abilitySlots?: readonly PlayerState['abilitySlots'][number][],
  talismanCooldowns?: Record<string, number>,
): ActionConsumableSlot[] | null {
  let list: ActionConsumableSlot[] | null = null
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    if (
      !slot.enabled ||
      slot.itemId === null ||
      (slot.group !== SlotGroupGeneral && slot.group !== SlotGroupPotion) ||
      slot.actionType !== AutoUseBar.Combat
    ) {
      continue
    }
    const item = catalog.items.get(slot.itemId)
    if (
      !item ||
      item.category !== 'consumable' ||
      !item.consumable ||
      item.consumable.durable ||
      !item.consumable.usableInBars.has(AutoUseBar.Combat)
    ) {
      continue
    }
    const c = item.consumable
    const isSustained = c.isContinuous && c.durationSeconds > 0 && !c.durable
    const mergedCooldownUntil =
      item.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN
        ? Math.max(slot.cooldownUntilUnixSeconds, talismanCooldowns?.[slot.itemId] ?? 0)
        : slot.cooldownUntilUnixSeconds
    if (!list) list = []
    // 注意：capture 时借用 sustainedExpiresAtUnixSeconds 暂存 RemainingSeconds，引擎构造时加 StartedAtUnixSeconds
    list.push({
      group: slot.group,
      slotIndex: slot.slotIndex,
      itemId: slot.itemId,
      cooldownUntilUnixSeconds: mergedCooldownUntil,
      consumableEffectPoints: slot.consumableEffectPoints,
      sustainedExpiresAtUnixSeconds: isSustained ? slot.remainingDurationSeconds : 0,
    })
  }
  if (abilitySlots) {
    for (let i = 1; i < abilitySlots.length; i++) {
      const itemIdText = abilitySlots[i].abilityId
      if (!itemIdText || !itemIdText.startsWith('item.')) continue
      const item = catalog.items.get(itemIdText)
      if (
        !item ||
        item.displaySubCategory !== TECHNIQUE_SUBCATEGORY_TALISMAN ||
        !item.consumable ||
        item.consumable.isContinuous ||
        item.consumable.durable ||
        !item.consumable.usableInBars.has(AutoUseBar.Combat)
      ) {
        continue
      }
      const cdUntil = talismanCooldowns ? (talismanCooldowns[itemIdText] ?? 0) : 0
      if (!list) list = []
      list.push({
        group: SlotGroupAbility,
        slotIndex: i,
        itemId: itemIdText,
        cooldownUntilUnixSeconds: cdUntil,
        sustainedExpiresAtUnixSeconds: 0,
      })
    }
  }
  return list
}

export function captureInternalArt(
  abilitySlots: readonly PlayerState['abilitySlots'][number][],
  abilityExperiences: Record<string, number>,
  catalog: GameDataCatalog,
): { abilityId: string; level: number } | null {
  if (abilitySlots.length === 0) return null
  const firstId = abilitySlots[0].abilityId
  if (!firstId) return null
  const ability = catalog.abilities.get(firstId)
  if (!ability || ability.discipline !== 'internal') return null
  let level = Math.max(1, abilitySlots[0].level)
  const exp = abilityExperiences[firstId] ?? 0
  if (exp > 0) level = Math.max(level, abilityLevelForExp(exp))
  return { abilityId: firstId, level }
}

/** 对应 `ActionParticipantSnapshot.FromState`。 */
export function buildActionParticipantSnapshot(
  state: PlayerState,
  catalog: GameDataCatalog,
  atUnixSeconds?: number,
): ActionParticipantSnapshot {
  const lastSimulatedUnix = ticksToUnixSeconds(state.lastSimulatedAtTicks)
  const hasAtUnix = atUnixSeconds !== undefined && Number.isFinite(atUnixSeconds)
  const referenceUnix = hasAtUnix ? Math.max(lastSimulatedUnix, atUnixSeconds) : lastSimulatedUnix
  const idleElapsed = hasAtUnix ? Math.max(0, atUnixSeconds - lastSimulatedUnix) : 0
  const activeBuffs = state.buffs.filter((b) => b.expiresAtUnixSeconds > referenceUnix)
  const evalState = activeBuffs.length === state.buffs.length ? state : { ...state, buffs: activeBuffs }
  const runtime = new SimPlayerRuntime(evalState)
  const attributes = runtime.resolveAttributes(catalog)
  const combatantStats = runtime.resolveAttributesForCombat(catalog)
  const externalBuffs: Record<string, number> = {}
  let hasExternal = false
  for (const b of activeBuffs) {
    externalBuffs[b.buffId] = (externalBuffs[b.buffId] ?? 0) + b.stacks
    hasExternal = true
  }
  const skills = buildSkillSlotsFromAbilitySlots(
    state.abilitySlots,
    catalog.abilities,
    state.abilityTriggers,
    combatantStats.traits,
  )
  const internalArt = captureInternalArt(state.abilitySlots, state.abilityExperiences, catalog)
  const consumableSlots = captureConsumableSlots(
    state.autoUseSlots,
    catalog,
    canEquipTalismanInAbilitySlot(state.traitIds) ? state.abilitySlots : undefined,
    state.talismanCooldowns,
  )
  const slottedConsumableIds = new Set<string>()
  if (consumableSlots) {
    for (let i = 0; i < consumableSlots.length; i++) {
      const id = consumableSlots[i].itemId
      if (id) slottedConsumableIds.add(id)
    }
  }
  const consumableTriggers: Record<string, typeof state.consumableTriggers[string]> = {}
  let hasConsumableTriggers = false
  if (slottedConsumableIds.size > 0) {
    for (const [k, v] of Object.entries(state.consumableTriggers)) {
      if (!slottedConsumableIds.has(k)) continue
      consumableTriggers[k] = structuredClone(v)
      hasConsumableTriggers = true
    }
  }
  const combatSkills =
    idleElapsed > 0
      ? advanceIdleCombatSkills(state.combatSkills, idleElapsed)
      : {
          cooldowns: state.combatSkills.cooldowns.map((c) => ({ ...c })),
          castingAbilityId: state.combatSkills.castingAbilityId,
          castRemainingSeconds: state.combatSkills.castRemainingSeconds,
          castCount: state.combatSkills.castCount,
        }

  const effectiveHitpoints =
    state.hitpoints <= 0 ? Math.min(1, attributes.maxHitpoints) : state.hitpoints

  return {
    playerId: state.playerId,
    displayName: state.displayName,
    realmLevel: state.realmLevel,
    stats: combatantStats,
    skills,
    initialHitpoints: Math.max(0, Math.min(attributes.maxHitpoints, effectiveHitpoints)),
    fabao: state.fabao && { ...state.fabao },
    initialManapoints: Math.max(0, Math.min(attributes.maxManapoints, state.manapoints)),
    searchSpeedPoints: attributes.searchSpeedPoints,
    dropBonusPoints: attributes.dropBonusPoints,
    levelMalus: 0, // 由 createActionParticipationSpec 统一计算填充
    externalBuffs: hasExternal ? externalBuffs : null,
    sustainedBuffs: captureSustainedBuffs(state.autoUseSlots, catalog, combatantStats.consumableEffectPoints),
    combatSkills,
    combatBuffs: state.combatBuffCarry
      .filter(b => !isSoloActionCarry(b.buffId) && b.buffId !== BuffIds.Shengjizhanfang)
      .map(b => ({ ...b })),
    respawnPolicy: state.respawnPolicy as CombatRespawnPolicy,
    respawnTargetPlayerId: state.respawnTargetPlayerId,
    regenCarrySeconds: state.regenCarrySeconds,
    consumableSlots,
    consumableTriggers: hasConsumableTriggers ? consumableTriggers : null,
    internalArtId: internalArt?.abilityId ?? null,
    internalArtLevel: internalArt?.level ?? 0,
  }
}

export function createActionParticipationSpec(
  sessionId: string,
  encounterId: string,
  nodeId: string,
  seed: bigint,
  startedAtUnixSeconds: number,
  snapshots: readonly ActionParticipantSnapshot[],
  actionId: string,
  monsterWeakenRatio: number,
  difficulty: number,
  dungeonId: string | null = null,
): SimActionParticipationSpec {
  let highest = 0
  let sumSearchSpeed = 0
  let totalDropBonusPoints = 0
  for (let i = 0; i < snapshots.length; i++) {
    if (snapshots[i].realmLevel > highest) highest = snapshots[i].realmLevel
    sumSearchSpeed += snapshots[i].searchSpeedPoints
    totalDropBonusPoints += snapshots[i].dropBonusPoints
  }
  const searchSpeedPoints = snapshots.length > 0 ? sumSearchSpeed / snapshots.length : 0

  const levelMaluses: number[] = []
  const assignmentWeights: number[] = []
  const members: ActionParticipantSnapshot[] = []
  for (let i = 0; i < snapshots.length; i++) {
    const m = snapshots[i]
    const malus = calculateLevelMalus(m.realmLevel, highest)
    levelMaluses.push(malus)
    const w = Math.max(0, 1 + m.dropBonusPoints / 100) * (1 - malus)
    assignmentWeights.push(w <= 0 ? 0 : w)
    members.push({ ...m, levelMalus: malus })
  }

  return {
    sessionId,
    encounterId,
    nodeId,
    seed,
    searchSpeedPoints,
    startedAtUnixSeconds,
    members,
    actionId,
    pvpEnabled: false,
    monsterWeakenRatio,
    difficulty,
    totalDropBonusPoints,
    levelMaluses,
    assignmentWeights,
    dungeonId,
  }
}

class SettlementCollector {
  readonly stats: ActionParticipationTimedStats[] = []
  readonly assets = new Map<string, number>()
  events = new SimEventTail()

  record = (delta: PlayerStatsDelta, atUnixSeconds: number): void => {
    // 容器只投递原始份额：个人修为瓶颈、底蕴兑换和升级记录须在成员单写者内结算。
    this.stats.push({
      atUnixSeconds,
      delta: { ...delta, experience: 0, foundation: 0 },
    })
  }

  addMutation(events: SimEventTail, deltas: Map<string, number>, includeAssets = true): void {
    this.events.fold(events.dropped)
    for (let i = 0; i < events.view.length; i++) {
      this.events.add(events.view[i])
    }
    if (!includeAssets) return
    for (const [k, qty] of deltas) {
      if (qty === 0) continue
      this.assets.set(k, (this.assets.get(k) ?? 0) + qty)
    }
  }

  reset(): void {
    this.stats.length = 0
    this.assets.clear()
    this.events = new SimEventTail()
  }
}

/**
 * 队伍会话唯一计算容器（严格对应 `DaoHua.Ecs.ActionParticipationSessionEngine`）。
 */
export class ActionParticipationSessionEngine {
  private readonly _spec: SimActionParticipationSpec
  private readonly _catalog: GameDataCatalog
  private readonly _members: SimPlayerRuntime[]
  private readonly _collectors: SettlementCollector[]
  private _battle: CombatEncounterState | null = null
  private _consumables: SessionConsumableSlot[] | null = null
  private _wakeMasks: SlotWakeMask[] | null = null
  private _hasCastingRemainingConsumableTrigger = false
  private _walletDirty = false
  // key = `${memberIndex}\0${itemId}\0${variant}`
  private readonly _workingWallet = new Map<string, number>()
  private readonly _assetDeltas = new Map<string, number>()
  private readonly _scheduleMode: ConsumableScheduleMode
  private _nextConsumableEvaluation: number
  private _advancedAtTicks: bigint
  private _sequence = 0
  private _endsAt: number | null = null
  private _naturalEndReason: string | null = null

  get advancedAtTicks(): bigint {
    return this._advancedAtTicks
  }

  get canonicalAction(): SimActionState {
    return this.action
  }

  configureDungeonRepeatMode(repeatCount: number, restartOnWipe: boolean): void {
    for (let i = 0; i < this._members.length; i++) {
      const act = this._members[i].actions[0]
      act.remainingRepeats = repeatCount
      act.dungeonRestartOnWipe = restartOnWipe
      act.dungeonClearedRuns = 0
      act.dungeonFailedRuns = 0
      act.dungeonTimedOutRuns = 0
      act.dungeonBestWaveCleared = 0
      act.dungeonFailedWaves = {}
    }
  }

  private get canonical(): SimPlayerRuntime {
    return this._members[0]
  }

  private get action(): SimActionState {
    return this.canonical.actions[0]
  }

  private constructor(
    spec: SimActionParticipationSpec,
    catalog: GameDataCatalog,
    scheduleMode: ConsumableScheduleMode,
  ) {
    this._spec = spec
    this._catalog = catalog
    this._scheduleMode = scheduleMode
    this._advancedAtTicks = ticksFromUnixSeconds(spec.startedAtUnixSeconds)
    this._nextConsumableEvaluation = spec.startedAtUnixSeconds + 5
    this._members = new Array(spec.members.length)
    this._collectors = new Array(spec.members.length)

    const actionDef = catalog.actions.get(spec.actionId)
    if (!actionDef) {
      throw new Error(`未知行动: ${spec.actionId}`)
    }

    for (let i = 0; i < spec.members.length; i++) {
      const frozen = spec.members[i]
      const baseState = createEmptyMemberState(
        frozen,
        spec,
        this._advancedAtTicks,
        catalog.fingerprint,
      )
      const member = new SimPlayerRuntime(baseState)
      member.isParticipationSessionContainer = true
      if (frozen.consumableTriggers) {
        for (const [k, v] of Object.entries(frozen.consumableTriggers)) {
          member.state.consumableTriggers[k] = structuredClone(v)
        }
      }
      member.state.abilitySlots.length = 0
      member.learnedAbilities.clear()
      if (frozen.internalArtId) {
        member.state.abilitySlots.push({
          abilityId: frozen.internalArtId,
          level: frozen.internalArtLevel,
        })
        member.learnedAbilities.add(frozen.internalArtId)
      }
      for (const skill of frozen.skills) {
        const abilityId = skill.ability.id
        if (!abilityId) continue
        member.state.abilitySlots.push({ abilityId, level: skill.level })
        member.learnedAbilities.add(abilityId)
      }
      const actionInst: SimActionState = {
        id: `${spec.sessionId}:${i}`,
        actionId: spec.actionId,
        difficulty: spec.difficulty,
        pvpEnabled: false,
        remainingRepeats: -1,
        completedRepeats: 0,
        progressSeconds: 0,
        status: ActionQueueStatus.Running,
        expedition: null,
        participation: {
          sessionId: spec.sessionId,
          spec,
          appliedSequence: 0,
          endsAtUnixSeconds: Number.POSITIVE_INFINITY,
        },
      }
      member.actions.push(actionInst)
      member.ensureActionReport(actionInst.id, spec.actionId, actionDef.name)
      const collector = new SettlementCollector()
      member.statsSink = collector.record
      this._members[i] = member
      this._collectors[i] = collector
    }

    const initEvents = new SimEventTail()
    const initDeltas = new Map<string, number>()
    initializeCombatAction(this.canonical, this.action, catalog, this._advancedAtTicks, initEvents)
    for (let i = 0; i < this._collectors.length; i++) {
      this._collectors[i].addMutation(initEvents, initDeltas, false)
    }

    const ledger: SessionConsumableSlot[] = []
    for (let i = 0; i < spec.members.length; i++) {
      const slots = spec.members[i].consumableSlots
      if (!slots || slots.length === 0) continue
      for (const slot of slots) {
        ledger.push({
          memberIndex: i,
          itemId: slot.itemId,
          group: slot.group,
          slotIndex: slot.slotIndex,
          cooldownUntilUnixSeconds: slot.cooldownUntilUnixSeconds,
          consumableEffectPoints: slot.consumableEffectPoints,
          sustainedExpiresAtUnixSeconds:
            slot.sustainedExpiresAtUnixSeconds > 0
              ? spec.startedAtUnixSeconds + slot.sustainedExpiresAtUnixSeconds
              : 0,
        })
      }
    }
    this._consumables = ledger.length > 0 ? ledger : null
    this.buildWakeMasks()
    this.synchronizeViews()
  }

  static create(
    spec: SimActionParticipationSpec,
    catalog: GameDataCatalog,
    workingWallet: readonly { memberIndex: number; itemId: string; variant: string; quantity: number }[] = [],
    scheduleMode: ConsumableScheduleMode = ConsumableScheduleMode.EventDriven,
  ): ActionParticipationSessionEngine {
    const engine = new ActionParticipationSessionEngine(spec, catalog, scheduleMode)
    engine.setWorkingWallet(workingWallet)
    engine.evaluateConsumables(engine._advancedAtTicks)
    engine.synchronizeViews()
    return engine
  }

  private buildWakeMasks(): void {
    this._wakeMasks = null
    this._hasCastingRemainingConsumableTrigger = false
    if (!this._consumables) return
    const masks: SlotWakeMask[] = new Array(this._consumables.length)
    for (let s = 0; s < this._consumables.length; s++) {
      const row = this._consumables[s]
      let mask = EMPTY_WAKE_MASK
      const item = this._catalog.items.get(row.itemId)
      if (item && item.consumable) {
        const triggers = resolveConsumableTriggers(
          row.itemId,
          item.consumable,
          this._members[row.memberIndex].state.consumableTriggers,
        )
        if (hasCastingRemainingCondition(triggers)) {
          this._hasCastingRemainingConsumableTrigger = true
        }
        mask = resolveTriggerListWakeMask(triggers, false)
        if (item.consumable.strike !== null || item.consumable.manaCostRatio > 0) {
          mask = unionWakeMask(mask, { ...EMPTY_WAKE_MASK, self: UnitChannel.Mana })
        }
        if (item.consumable.strike !== null && item.consumable.strike.hitpointCostRatio > 0) {
          mask = unionWakeMask(mask, { ...EMPTY_WAKE_MASK, self: UnitChannel.Hp })
        }
      }
      masks[s] = unionWakeMask(mask, {
        ...EMPTY_WAKE_MASK,
        self: UnitChannel.Alive,
        facts: BattleFact.External,
      })
    }
    this._wakeMasks = masks
  }

  setWorkingWallet(
    balances: readonly { memberIndex: number; itemId: string; variant: string; quantity: number }[],
  ): void {
    this._workingWallet.clear()
    for (const b of balances) {
      if (b.memberIndex < 0 || b.memberIndex >= this._members.length) continue
      if (!this.isRelevantConsumable(b.memberIndex, b.itemId)) continue
      const key = `${b.memberIndex}\0${b.itemId}\0${b.variant}`
      this._workingWallet.set(key, b.quantity)
    }
    this._walletDirty = true
  }

  private isRelevantConsumable(memberIndex: number, itemId: string): boolean {
    if (!this._consumables) return false
    for (const row of this._consumables) {
      if (row.memberIndex === memberIndex && row.itemId === itemId) return true
    }
    return false
  }

  takeAssetDeltas(): { memberIndex: number; itemId: string; variant: string; quantityDelta: number }[] {
    const out: { memberIndex: number; itemId: string; variant: string; quantityDelta: number }[] = []
    for (const [k, qty] of this._assetDeltas) {
      if (Math.abs(qty) <= 1e-12) continue
      const firstSep = k.indexOf('\0')
      const secondSep = k.indexOf('\0', firstSep + 1)
      const memberIndex = Number(k.slice(0, firstSep))
      const itemId = k.slice(firstSep + 1, secondSep)
      const variant = k.slice(secondSep + 1)
      out.push({ memberIndex, itemId, variant, quantityDelta: qty })
    }
    out.sort((a, b) => {
      if (a.memberIndex !== b.memberIndex) return a.memberIndex - b.memberIndex
      const itemCmp = compareOrdinal(a.itemId, b.itemId)
      if (itemCmp !== 0) return itemCmp
      return compareOrdinal(a.variant, b.variant)
    })
    this._assetDeltas.clear()
    return out
  }

  advanceTo(
    targetTicks: bigint,
    options?: { ignoreOfflineLimit?: boolean },
  ): ActionParticipationMemberSettlement[] {
    const fromTicks = this._advancedAtTicks
    if (targetTicks < fromTicks || this._endsAt !== null) {
      throw new Error('会话目标时间倒退或已经结束。')
    }
    const maxCapTicks = options?.ignoreOfflineLimit
      ? targetTicks
      : fromTicks + BigInt(OFFLINE_IDLE_LIMIT_HOURS * 3600) * 10_000_000n
    const cappedTargetTicks = targetTicks > maxCapTicks ? maxCapTicks : targetTicks
    let cursorTicks = fromTicks
    let actualEndTicks = targetTicks

    while (cursorTicks < cappedTargetTicks) {
      const cursorUnix = ticksToUnixSeconds(cursorTicks)
      let untilRegen = 5.0
      for (let i = 0; i < this._members.length; i++) {
        const { regenCarrySeconds, fabao } = this._members[i].state
        const charge = fabao && fabao.fabaoThreshold >= 0 && fabao.fabaoMana < fabao.maxFabaoMana
        const next = charge ? Math.floor(regenCarrySeconds + 1e-9) + 1 : 5
        untilRegen = Math.min(untilRegen, next - regenCarrySeconds)
      }

      const remainingTargetTicks = cappedTargetTicks - cursorTicks
      const stepTicksCandidate = BigInt(roundAwayFromZero(untilRegen * 10_000_000))
      const regenTicks = stepTicksCandidate < 1n ? 1n : stepTicksCandidate
      const wakeTicks = this.ticksUntilUnixBoundary(
        cursorTicks,
        cursorUnix,
        this.consumableWakeUnix(cursorUnix),
      )
      const clampedStep = wakeTicks !== null && wakeTicks < regenTicks ? wakeTicks : regenTicks
      const ticks = clampedStep < remainingTargetTicks ? clampedStep : remainingTargetTicks
      const windowEndTicks = cursorTicks + ticks
      let remaining = ticksDiffSeconds(cursorTicks, windowEndTicks)
      let transitions = 0

      while (remaining > 1e-9 && this._naturalEndReason === null) {
        if (++transitions > MAX_TRANSITIONS_PER_ADVANCE) {
          throw new Error('队伍会话超过单窗口转换上限。')
        }
        if (this.action.expedition!.phase === CombatExpeditionPhase.Combat) {
          remaining = this.advanceBattle(cursorTicks, windowEndTicks, remaining)
        } else {
          remaining = this.advancePreparation(cursorTicks, windowEndTicks, remaining)
        }
      }

      if (this._naturalEndReason !== null) {
        const stoppedAtTicks = addSecondsExactTicks(windowEndTicks, -Math.max(0, remaining))
        cursorTicks = stoppedAtTicks < cursorTicks ? cursorTicks : stoppedAtTicks
        this._advancedAtTicks = cursorTicks
        actualEndTicks = cursorTicks
        this.finalizeNaturalEnd(cursorTicks)
        break
      }

      cursorTicks = windowEndTicks
      this._advancedAtTicks = cursorTicks
      const advancedUnix = ticksToUnixSeconds(cursorTicks)
      if (this._scheduleMode === ConsumableScheduleMode.PeriodicTick) {
        if (advancedUnix >= this._nextConsumableEvaluation - 1e-9) {
          this._nextConsumableEvaluation += 5
          this.evaluateConsumables(cursorTicks)
        }
      } else if (this.pendingConsumableWake(advancedUnix)) {
        this.evaluateConsumableCascade(cursorTicks)
      }
      if (
        this._battle &&
        this._battle.outcome !== CombatOutcome.Running &&
        this.action.expedition?.phase === CombatExpeditionPhase.Combat
      ) {
        this.advanceBattle(cursorTicks, cursorTicks, 0)
        if (this._naturalEndReason !== null) {
          this.finalizeNaturalEnd(cursorTicks)
          actualEndTicks = cursorTicks
          break
        }
      }
      this.flushBattle()
      this.synchronizeViews()
    }

    this._advancedAtTicks = actualEndTicks
    const targetUnix = ticksToUnixSeconds(actualEndTicks)
    if (this._scheduleMode === ConsumableScheduleMode.PeriodicTick) {
      while (this._nextConsumableEvaluation <= targetUnix) this._nextConsumableEvaluation += 5
    } else {
      this._nextConsumableEvaluation = Math.max(this._nextConsumableEvaluation, targetUnix + 5)
    }

    if (this._naturalEndReason === null && targetTicks > cappedTargetTicks) {
      for (const collector of this._collectors) {
        collector.events.add({
          atTicks: targetTicks,
          code: 'offline.capped',
          message: `离线补算达到 ${OFFLINE_IDLE_LIMIT_HOURS} 小时上限，超出部分未累积收益。`,
          actionId: null,
          itemDeltas: null,
        })
      }
    }

    this.flushBattle()
    this.synchronizeViews()

    this._sequence += 1
    const canonicalStats = this.canonical.report!.combatStats.entries.map((row) => ({ ...row }))
    const results: ActionParticipationMemberSettlement[] = new Array(this._members.length)
    for (let i = 0; i < this._members.length; i++) {
      const member = this._members[i]
      const collector = this._collectors[i]
      const action = member.actions[0]
      const expedition = action.expedition!
      const memberConsumables = this._consumables
        ? this._consumables
            .filter((row) => row.memberIndex === i)
            .map((row) => ({
              group: row.group,
              slotIndex: row.slotIndex,
              itemId: row.itemId,
              cooldownUntilUnixSeconds: row.cooldownUntilUnixSeconds,
              consumableEffectPoints: row.consumableEffectPoints,
              sustainedExpiresAtUnixSeconds: row.sustainedExpiresAtUnixSeconds,
            }))
        : null

      const assetDeltas: SimulatorAssetDto[] = []
      for (const [k, qty] of collector.assets) {
        const { itemId, variant } = splitAssetKey(k)
        assetDeltas.push({ itemId, variant, quantity: qty })
      }

      results[i] = {
        sessionId: this._spec.sessionId,
        sequence: this._sequence,
        playerId: member.playerId,
        fromTicks,
        toTicks: actualEndTicks,
        hitpoints: member.state.hitpoints,
        fabao: member.state.fabao && { ...member.state.fabao },
        manapoints: member.state.manapoints,
        regenCarrySeconds: member.state.regenCarrySeconds,
        skills: {
          cooldowns: member.state.combatSkills.cooldowns.map((c) => ({ ...c })),
          castingAbilityId: member.state.combatSkills.castingAbilityId,
          castRemainingSeconds: member.state.combatSkills.castRemainingSeconds,
          castCount: member.state.combatSkills.castCount,
        },
        buffs: member.state.combatBuffCarry.map((b) => ({ ...b })),
        expedition,
        progressSeconds: action.progressSeconds,
        completedRepeats: action.completedRepeats,
        stats: [...collector.stats],
        assetDeltas,
        events: [...collector.events.view],
        combatStats: projectStats(canonicalStats, i),
        droppedEventCount: collector.events.dropped,
        consumableSlots: memberConsumables,
      }
      collector.reset()
    }
    return results
  }

  private bindBattleResources(battle: CombatEncounterState): void {
    for (let i = 0; i < battle.memberCount; i++) battle.playerAllies[i].fabao = this._members[i].state.fabao
  }

  private advancePreparation(fromTicks: bigint, targetTicks: bigint, remaining: number): number {
    const events = new SimEventTail()
    const deltas = new Map<string, number>()
    const expedition = this.action.expedition!
    const preparationSeconds = Math.min(
      remaining,
      Math.max(0, expedition.phaseDurationSeconds - expedition.phaseElapsedSeconds),
    )
    const wasRespawning = expedition.phase === CombatExpeditionPhase.Respawning
    const start = addSecondsExactTicks(targetTicks, -remaining)
    this.advancePreparationResources(preparationSeconds, start)

    const stateRef = {
      remainingSeconds: remaining,
      idleSkillChanged: false,
    }
    const battle = advanceCombatPreparationCore(
      this.canonical,
      this.action,
      this._catalog,
      null,
      fromTicks,
      targetTicks,
      stateRef,
      deltas,
      events,
    )

    if (wasRespawning && this.action.expedition?.phase !== CombatExpeditionPhase.Respawning) {
      this.resetConsumableCooldowns()
    }
    const entryElapsed = ticksDiffSeconds(fromTicks, targetTicks) - stateRef.remainingSeconds
    const entryAtTicks = addSecondsExactTicks(fromTicks, entryElapsed)
    const entryAtUnix = ticksToUnixSeconds(entryAtTicks)

    for (let i = 0; i < this._collectors.length; i++) {
      if (i === 0) {
        this._collectors[i].addMutation(events, deltas, true)
      } else {
        this._collectors[i].events.fold(events.dropped)
        for (let e = 0; e < events.view.length; e++) {
          const entry = events.view[e]
          if (entry.code !== 'combat.lost' && entry.code !== 'combat.downed') {
            this._collectors[i].events.add(entry)
          }
        }
        if (battle && !battle.playerAllies[i].isAlive) {
          const names = battle.enemies
            .map((enemy) => this._catalog.monsters.get(enemy.definitionId!)!.name)
            .join('、')
          this._collectors[i].events.add({
            atTicks: entryAtTicks,
            code: 'combat.downed',
            message: `你以倒地状态随队迎战：${names}。`,
            actionId: this._spec.actionId,
            itemDeltas: null,
          })
        }
        if (battle) {
          this._members[i].recordStats(entryAtUnix, { encounters: 1 })
        }
      }
    }

    this._battle = battle
    if (this._battle) {
      this.bindBattleResources(this._battle)
      this.canonical.state.hitpoints = this._battle.player.hitpoints
      this.canonical.state.manapoints = this._battle.player.manapoints
      this.canonical.state.combatSkills = combatSkillsFromCombatant(
        this._battle.player,
        this._battle.elapsedSeconds,
      )
      this.canonical.state.combatBuffCarry = combatBuffsFromCombatant(
        this._battle.player,
        this._battle.elapsedSeconds,
      )
      if (
        this._scheduleMode === ConsumableScheduleMode.PeriodicTick &&
        entryAtUnix >= this._nextConsumableEvaluation - 1e-9
      ) {
        this._nextConsumableEvaluation += 5
      }
      this.evaluateConsumableCascade(entryAtTicks)
      this.overlaySessionSustained(entryAtUnix)
    }
    this.synchronizeViews()
    return stateRef.remainingSeconds
  }

  private evaluateConsumables(atTicks: bigint, wakeDelta: CombatFactDelta | null = null): number {
    if (!this._consumables) return 0
    if (this._scheduleMode === ConsumableScheduleMode.EventDriven && this._battle === null) return 0
    let activated = 0
    const now = ticksToUnixSeconds(atTicks)
    if (
      this._battle !== null &&
      this._battle.outcome === CombatOutcome.Running &&
      (wakeDelta === null || (wakeDelta.allyUnion & UnitChannel.Alive) !== 0) &&
      this._consumables.some((row) => row.sustainedExpiresAtUnixSeconds > now)
    ) {
      this.overlaySessionSustained(now)
    }
    for (let s = 0; s < this._consumables.length; s++) {
      const row = this._consumables[s]
      if (
        wakeDelta !== null &&
        this._wakeMasks !== null &&
        s < this._wakeMasks.length &&
        !wakeMaskWakesOn(this._wakeMasks[s], wakeDelta, row.memberIndex)
      ) {
        continue
      }
      const item = this._catalog.items.get(row.itemId)
      if (
        !item ||
        item.category !== 'consumable' ||
        !item.consumable ||
        item.consumable.durable ||
        !item.consumable.usableInBars.has(AutoUseBar.Combat)
      ) {
        continue
      }
      const c = item.consumable
      if (c.isContinuous && c.durationSeconds > 0) {
        if (this.evaluateSustained(s, row, item.id, item.name, c.durationSeconds, atTicks, now)) {
          activated++
        }
      } else if (this.evaluateInstant(row, item.id, item.name, c, atTicks, now)) {
        activated++
      }
    }
    return activated
  }

  private evaluateSustained(
    index: number,
    row: SessionConsumableSlot,
    itemId: string,
    itemName: string,
    durationSeconds: number,
    atTicks: bigint,
    now: number,
  ): boolean {
    if (row.sustainedExpiresAtUnixSeconds > 0 && row.sustainedExpiresAtUnixSeconds <= now) {
      row = {
        ...row,
        sustainedExpiresAtUnixSeconds: 0,
        consumableEffectPoints: 0,
        cooldownUntilUnixSeconds: 0,
      }
      this._consumables![index] = row
      this.overlaySessionSustained(now)
      this._collectors[row.memberIndex].events.add({
        atTicks,
        code: 'auto-use.depleted',
        message: `${itemName} 的持续时间已耗尽。`,
        actionId: this._spec.actionId,
        itemDeltas: null,
      })
    }
    if (
      this._battle === null ||
      this._battle.outcome !== CombatOutcome.Running ||
      row.sustainedExpiresAtUnixSeconds > 0 ||
      this.availableQuantity(row.memberIndex, row.itemId) < 1
    ) {
      return false
    }
    const caster = this._battle.playerAllies[row.memberIndex]
    if (!caster.isAlive) return false
    const item = this._catalog.items.get(itemId)!
    const triggerList = resolveConsumableTriggers(
      itemId,
      item.consumable!,
      this._members[row.memberIndex].state.consumableTriggers,
    )
    if (triggerList.length > 0) {
      const target = highestThreatAlive(this._battle.enemies)
      if (
        !evaluateTriggers(
          triggerList,
          caster,
          target,
          this._battle.playerAllies,
          this._battle.enemies,
          this._battle.elapsedSeconds,
        )
      ) {
        return false
      }
    }
    this._consumables![index] = {
      ...row,
      consumableEffectPoints: caster.stats.consumableEffectPoints,
      sustainedExpiresAtUnixSeconds: now + durationSeconds,
      cooldownUntilUnixSeconds: 0,
    }
    this.overlaySessionSustained(now)
    this.spendConsumable(
      row.slotIndex,
      row.memberIndex,
      itemId,
      atTicks,
      now,
      `自动使用 ${itemName}，可生效 ${formatTrimmedFixed(durationSeconds, 6)} 秒。`,
    )
    return true
  }

  private evaluateInstant(
    row: SessionConsumableSlot,
    itemId: string,
    itemName: string,
    consumable: NonNullable<ReturnType<GameDataCatalog['items']['get']>>['consumable'] & {},
    atTicks: bigint,
    now: number,
  ): boolean {
    if (
      row.cooldownUntilUnixSeconds > now ||
      this.availableQuantity(row.memberIndex, row.itemId) < 1
    ) {
      return false
    }
    const rawItem = this._catalog.rawItems.get(itemId)
    const rawCons = rawItem?.consumable as Record<string, unknown> | undefined
    if (!rawCons) return false
    const hp = typeof rawCons.hitpointRestore === 'number' ? rawCons.hitpointRestore : 0
    const hpRegenRatio =
      typeof rawCons.hitpointRestoreRegenRatio === 'number' ? rawCons.hitpointRestoreRegenRatio : 0
    const mp = typeof rawCons.manapointRestore === 'number' ? rawCons.manapointRestore : 0
    const shieldMaxHpRatio =
      typeof rawCons.shieldMaxHpRatio === 'number' ? rawCons.shieldMaxHpRatio : 0
    const hasCleanse = consumable.cleanseAllDebuffs || consumable.cleanseDebuffCount > 0
    const rawBuffs = Array.isArray(rawCons.buffs)
      ? (rawCons.buffs as Record<string, unknown>[])
      : null
    const hasBuffs = rawBuffs !== null
    let hasCombatOnlyBlockBuff = false
    if (rawBuffs) {
      for (let bIdx = 0; bIdx < rawBuffs.length; bIdx++) {
        const ratio = rawBuffs[bIdx]?.nextHitDamageBlockRatio
        if (typeof ratio === 'number' && ratio > 0) {
          hasCombatOnlyBlockBuff = true
          break
        }
      }
    }
    const strike = consumable.strike
    if (!hasBuffs && hp === 0 && hpRegenRatio === 0 && mp === 0 && shieldMaxHpRatio === 0 && !hasCleanse && strike === null) return false

    const memberIndex = row.memberIndex
    const caster = this._battle ? this._battle.playerAllies[memberIndex] : null
    if (
      (shieldMaxHpRatio > 0 || hasCleanse || hasCombatOnlyBlockBuff) &&
      (!hasBuffs || hasCombatOnlyBlockBuff) &&
      hp === 0 &&
      hpRegenRatio === 0 &&
      mp === 0 &&
      strike === null &&
      (this._battle === null || this._battle.outcome !== CombatOutcome.Running)
    ) {
      return false
    }
    if (caster !== null ? !caster.isAlive : this._members[memberIndex].state.hitpoints <= 0) {
      return false
    }
    const target = this._battle ? highestThreatAlive(this._battle.enemies) : null
    const triggerList = resolveConsumableTriggers(
      itemId,
      consumable,
      this._members[memberIndex].state.consumableTriggers,
    )
    if (triggerList.length > 0) {
      const evalCaster = caster ?? this.buildSessionEvalCaster(memberIndex)
      const allies = this._battle ? this._battle.playerAllies : [evalCaster]
      const enemies = this._battle ? this._battle.enemies : []
      if (
        !evaluateTriggers(
          triggerList,
          evalCaster,
          target,
          allies,
          enemies,
          this._battle?.elapsedSeconds ?? 0,
          this._battle?.outcome === CombatOutcome.Running,
        )
      ) {
        return false
      }
    }
    if (consumable.cooldownSeconds <= 0) {
      throw new Error('自动即时消耗品必须配置正冷却。')
    }
    const itemDef = this._catalog.items.get(itemId)!
    let effectiveCasterStats = caster ? caster.effectiveStats : this._spec.members[memberIndex].stats
    const baseCasterStats = caster ? caster.stats : this._spec.members[memberIndex].stats
    const cooldown = resolveConsumableCooldownSeconds(
      itemDef,
      consumable,
      baseCasterStats.traits,
      baseCasterStats.traitLevels,
      baseCasterStats.consumableCooldownReductionPoints,
    )
    const scale = 1 + (baseCasterStats.consumableEffectPoints ?? 0) / 100

    if (strike !== null) {
      if (caster === null || this._battle === null) return false
      const manaCost = resolveConsumableManaCost(itemDef, strike.manaCostRatio, caster.stats)
      if (caster.manapoints < manaCost - 1e-9) return false
      const hpCost = resolveConsumableHitpointCost(strike.hitpointCostRatio, caster.hitpoints)
      if (caster.hitpoints < hpCost - 1e-9) return false
      const isAoE = strike.targetType === 'allEnemies'
      if (isAoE) {
        if (!this._battle.enemies.some((e) => e.isAlive)) return false
      } else if (target === null || !target.isAlive) {
        return false
      }
      const mpBeforeStrikeCost = caster.manapoints
      caster.manapoints = Math.max(0, mpBeforeStrikeCost - manaCost)
      onManaSpent(caster, mpBeforeStrikeCost - caster.manapoints)
      const hpBeforeStrikeCost = caster.hitpoints
      caster.hitpoints = Math.max(0, caster.hitpoints - hpCost)
      const hpSpentStrikeCost = hpBeforeStrikeCost - caster.hitpoints
      if (hpCost > 0) {
        caster.syncDerivedStacks()
        if (hpSpentStrikeCost > 0) {
          onUnitHpLost(this._battle, caster, hpSpentStrikeCost, this._battle.elapsedSeconds, true)
        }
        effectiveCasterStats = caster.effectiveStats
      }
      const hasDirectDamage =
        strike.manaDamageRatio > 0 ||
        strike.hitpointDamageRatio > 0 ||
        strike.spellAttackRatio > 0 ||
        strike.physicalAttackRatio > 0 ||
        strike.flatDamage > 0
      const ranhunStacks = resolveConsumableRanhunStacks(itemDef, strike, effectiveCasterStats)
      const totalDmgBonus =
        caster.stats.totalDamageBonusPoints + caster.buffTotal(BuffEffectChannel.DamageBonusPoints)
      const strikeElement = resolveUnitElement(
        caster,
        strike.element as CombatElement,
      )
      const rawPower = hasDirectDamage
        ? resolveConsumableStrikePower(itemDef, strike, effectiveCasterStats)
        : 0
      const strikeStats = {
        ...effectiveCasterStats,
        attackPower: rawPower,
        damageKind: strike.damageKind,
        element: strikeElement,
        totalDamageBonusPoints: totalDmgBonus,
      }
      let totalDamage = 0
      let anyHit = false
      let anyCrit = false
      const side = memberIndex === 0 ? 0n : 0x400n + BigInt(memberIndex)
      const rollBase = caster.attackCount + this._battle.sequence
      for (let eIdx = 0; eIdx < this._battle.enemies.length; eIdx++) {
        const foe = this._battle.enemies[eIdx]
        if (!foe.isAlive) continue
        if (!isAoE && foe !== target) continue
        let strikeHit = true
        if (hasDirectDamage) {
          strikeHit = rollTalismanHit(this._battle.seed, side, rollBase + eIdx, caster, foe)
          if (strikeHit) {
            anyHit = true
            const isCrit = rollTalismanCrit(
              this._battle.seed,
              side,
              rollBase + eIdx,
              caster,
              foe,
            )
            if (isCrit) anyCrit = true
            const isTalisman = itemDef.displaySubCategory === 'talisman'
            let dmg = resolveStrikeDamage(
              strikeStats as Parameters<typeof resolveStrikeDamage>[0],
              foe,
              isCrit,
              isTalisman,
            )
            const settled = applyCombatDamage(this._battle, caster, foe, dmg)
            dmg = settled.damage
            totalDamage += dmg
            applyRanhun(caster, foe, strikeElement, settled.actual, this._battle.elapsedSeconds, this._battle)
            if (foe.definitionId && this.canonical.report) {
              const book = this.canonical.report.combatStats
              const attackerKey = memberIndex === 0 ? 'player' : `ally:${memberIndex}`
              book.register(attackerKey, this._spec.members[memberIndex].displayName)
              const monster = this._catalog.monsters.get(foe.definitionId)
              book.register(`monster:${foe.definitionId}`, monster ? monster.name : foe.definitionId)
              book.recordHitKey(
                attackerKey,
                `monster:${foe.definitionId}`,
                foe.incomingDamageKind(strike.damageKind as Parameters<typeof book.recordHitKey>[2]),
                dmg,
                Math.max(0, rawPower - dmg),
                strikeElement,
                itemId,
              )
            }
          }
        }
        if (strikeHit) {
          if (ranhunStacks > 0) {
            addRanhunStacks(caster, foe, ranhunStacks, this._battle.elapsedSeconds, this._battle)
          }
          if (strike.onHitBuff !== null && foe.isAlive) {
            grantAbilityBuff(
              strike.onHitBuff,
              caster,
              foe,
              this._battle.elapsedSeconds,
              1.0,
              itemId,
              this._battle,
              false,
            )
          }
        }
        notifyUnitAttacked(this._battle, caster, foe, this._battle.elapsedSeconds)
      }
      if (itemDef.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN) {
        onTalismanUsed(this._battle, caster, isAoE ? this._battle.enemies : [target!])
      }
      interruptDeadUnits(this._battle)
      if (!this._battle.enemies.some((e) => e.isAlive)) {
        this._battle.outcome = CombatOutcome.PlayerWon
        settleWaveEndShields(this._battle, null)
      }
      this.syncMemberConsumableCooldown(
        memberIndex,
        row.itemId,
        consumable.uniqueEffectType,
        now + cooldown,
      )
      const strikeLog = hasDirectDamage
        ? anyHit
          ? `自动使用 ${itemName}，造成 ${formatTrimmedFixed(totalDamage, 2)} 点伤害${anyCrit ? '（暴击）' : ''}。`
          : `自动使用 ${itemName}，被目标闪避。`
        : ranhunStacks > 0
          ? `自动使用 ${itemName}，施加 ${formatTrimmedFixed(ranhunStacks, 2)} 层燃烧。`
          : `自动使用 ${itemName}。`
      this.spendConsumable(row.slotIndex, memberIndex, itemId, atTicks, now, strikeLog)
      return true
    }

    if (consumable.manaCostRatio > 0 || consumable.currentManaCostRatio > 0) {
      const fixedManaCost =
        consumable.manaCostRatio > 0
          ? resolveConsumableManaCost(itemDef, consumable.manaCostRatio, baseCasterStats)
          : 0
      const availMp = caster !== null ? caster.manapoints : this._members[memberIndex].state.manapoints
      if (fixedManaCost > 0 && availMp < fixedManaCost - 1e-9) return false
      const currentManaCost =
        consumable.currentManaCostRatio > 0
          ? Math.max(0, availMp) * consumable.currentManaCostRatio
          : 0
      const totalManaCost = fixedManaCost + currentManaCost
      if (totalManaCost > 0) {
        if (caster !== null) {
          caster.manapoints = Math.max(0, caster.manapoints - totalManaCost)
          onManaSpent(caster, availMp - caster.manapoints)
        } else {
          this._members[memberIndex].state.manapoints = Math.max(
            0,
            this._members[memberIndex].state.manapoints - totalManaCost,
          )
        }
      }
    }

    const healUnit = hpRegenRatio > 0 ? (caster ?? this.buildSessionEvalCaster(memberIndex)) : null
    const totalHpRestore = resolveConsumableHitpointRestore(hp, hpRegenRatio, healUnit) * scale
    let healed = 0
    let shieldGain = 0
    let cleansedNames: string[] | null = null
    if (caster !== null) {
      const before = caster.hitpoints
      caster.hitpoints = Math.min(caster.stats.maxHitpoints, caster.hitpoints + totalHpRestore)
      caster.manapoints = Math.min(caster.stats.maxManapoints, caster.manapoints + mp * scale)
      healed = caster.hitpoints - before
      if (healed > 0) caster.syncDerivedStacks()
      if (totalHpRestore > 1e-9 && this._battle?.outcome === CombatOutcome.Running) {
        addShengjiZhanfangStacks(this._battle, caster, totalHpRestore)
      }
      if (shieldMaxHpRatio > 0 && caster.isAlive && this._battle?.outcome === CombatOutcome.Running) {
        shieldGain = caster.stats.maxHitpoints * shieldMaxHpRatio * scale
        caster.shield += shieldGain
      }
      if (hasCleanse && caster.isAlive && this._battle?.outcome === CombatOutcome.Running) {
        cleansedNames = caster.cleanseDebuffs(
          consumable.cleanseDebuffCount,
          consumable.cleanseAllDebuffs,
        )
      }
    } else {
      const member = this._members[memberIndex]
      const before = member.state.hitpoints
      member.state.hitpoints = Math.min(member.state.maxHitpoints, member.state.hitpoints + totalHpRestore)
      member.state.manapoints = Math.min(member.state.maxManapoints, member.state.manapoints + mp * scale)
      healed = member.state.hitpoints - before
      this.syncSessionExpeditionResources(memberIndex)
    }
    if (healed > 0 && this.canonical.report) {
      this.canonical.report.combatStats.recordHealingKey(
        memberIndex === 0 ? 'player' : `ally:${memberIndex}`,
        this._spec.members[memberIndex].displayName,
        false,
        healed,
        itemId,
      )
    }
    if (rawBuffs) {
      for (const buff of rawBuffs) {
        const buffId = String(buff.buffId)
        const duration = typeof buff.durationSeconds === 'number' ? buff.durationSeconds : 0
        if (duration <= 0) continue
        const effects = parseConsumableEffects(buff, baseCasterStats.consumableEffectPoints)
        const name = typeof buff.name === 'string' ? buff.name : buffId
        const resetOnWave =
          buff.resetOnWave === true ||
          (typeof buff.nextHitDamageBlockRatio === 'number' && buff.nextHitDamageBlockRatio > 0)
        if (caster !== null) {
          const existing = caster.buffs.find((b) => b.buffId === buffId)
          const exp = mergeBuffExpiry(existing?.expiresAtSeconds, this._battle!.elapsedSeconds + duration)
          caster.setBuff({
            buffId,
            expiresAtSeconds: exp,
            stacks: 1,
            name,
            resetOnWave,
            missingHitpointsPerStack: 0,
            effects,
            statRatios: null,
            sourceUnitId: null,
          })
        } else if (!resetOnWave) {
          this.addCarryBuff(memberIndex, {
            buffId,
            remainingSeconds: duration,
            stacks: 1,
            name,
            missingHitpointsPerStack: 0,
            effects: effects ? effects.map((e) => ({ channel: e.channel, value: e.value })) : null,
            statRatios: null,
          })
        }
      }
    }
    this.syncMemberConsumableCooldown(
      memberIndex,
      row.itemId,
      consumable.uniqueEffectType,
      now + cooldown,
    )
    if (this._battle && caster && itemDef.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN) {
      onTalismanUsed(this._battle, caster)
    }
    const potionLog =
      hpRegenRatio > 0 && healed > 0
        ? `自动使用 ${itemName}，恢复 ${formatTrimmedFixed(healed, 2)} 点气血。`
        : shieldGain > 0
          ? `自动使用 ${itemName}，获得 ${formatTrimmedFixed(shieldGain, 2)} 点护盾。`
          : cleansedNames && cleansedNames.length > 0
            ? `自动使用 ${itemName}，解除 ${cleansedNames.join('、')}。`
            : `自动使用 ${itemName}。`
    this.spendConsumable(row.slotIndex, memberIndex, itemId, atTicks, now, potionLog)
    return true
  }

  private syncMemberConsumableCooldown(
    memberIndex: number,
    itemId: string,
    uniqueEffectType: number,
    nextCooldownUntil: number,
  ): void {
    if (!this._consumables) return
    for (let sIdx = 0; sIdx < this._consumables.length; sIdx++) {
      const other = this._consumables[sIdx]
      if (other.memberIndex !== memberIndex) continue
      const sameItem = other.itemId === itemId
      const otherConsumable =
        !sameItem && uniqueEffectType > 0
          ? this._catalog.items.get(other.itemId)?.consumable
          : null
      const sameUniqueEffect =
        uniqueEffectType > 0 && otherConsumable?.uniqueEffectType === uniqueEffectType
      if (!sameItem && !sameUniqueEffect) continue
      if (nextCooldownUntil > other.cooldownUntilUnixSeconds) {
        this._consumables[sIdx] = { ...other, cooldownUntilUnixSeconds: nextCooldownUntil }
      }
    }
  }

  private nextConsumableCastingWakeSeconds(battle: CombatEncounterState, nowUnix: number): number {
    if (
      !this._hasCastingRemainingConsumableTrigger ||
      !this._consumables ||
      battle.outcome !== CombatOutcome.Running
    ) {
      return Number.POSITIVE_INFINITY
    }
    const target = highestThreatAlive(battle.enemies)
    let next = Number.POSITIVE_INFINITY
    for (let s = 0; s < this._consumables.length; s++) {
      const row = this._consumables[s]
      const caster = battle.playerAllies[row.memberIndex]
      if (!caster.isAlive || this.availableQuantity(row.memberIndex, row.itemId) < 1) continue
      const item = this._catalog.items.get(row.itemId)
      const consumable = item?.consumable
      if (
        !item ||
        item.category !== 'consumable' ||
        !consumable ||
        consumable.durable ||
        !consumable.usableInBars.has(AutoUseBar.Combat)
      ) {
        continue
      }
      if (consumable.isContinuous && consumable.durationSeconds > 0) {
        if (row.sustainedExpiresAtUnixSeconds > nowUnix) continue
      } else if (row.cooldownUntilUnixSeconds > nowUnix) {
        continue
      }
      const triggers = resolveConsumableTriggers(
        item.id,
        consumable,
        this._members[row.memberIndex].state.consumableTriggers,
      )
      if (!hasCastingRemainingCondition(triggers)) continue
      const candidate = nextCastingRemainingWakeSeconds(
        triggers,
        caster,
        target,
        battle.elapsedSeconds,
        true,
      )
      if (candidate < next) next = candidate
    }
    return next
  }

  private consumableWakeUnix(now: number): number {
    if (this._scheduleMode === ConsumableScheduleMode.PeriodicTick) {
      return this._nextConsumableEvaluation
    }
    if (this._battle === null) return Number.POSITIVE_INFINITY
    let wake = Number.POSITIVE_INFINITY
    if (this._consumables) {
      for (let i = 0; i < this._consumables.length; i++) {
        const row = this._consumables[i]
        if (row.cooldownUntilUnixSeconds > now) wake = Math.min(wake, row.cooldownUntilUnixSeconds)
        if (row.sustainedExpiresAtUnixSeconds > now) {
          wake = Math.min(wake, row.sustainedExpiresAtUnixSeconds)
        }
      }
    }
    return wake
  }

  /**
   * 将消耗品唤醒墙钟秒数换算为推进至首个 `ticksToUnixSeconds(candidate) >= targetUnix`（且 `candidate > cursorTicks`）
   * 的整毫秒刻度所需 ticks；无待唤醒时返回 `null`。
   */
  private ticksUntilUnixBoundary(
    cursorTicks: bigint,
    cursorUnix: number,
    targetUnix: number,
  ): bigint | null {
    if (!Number.isFinite(targetUnix) || targetUnix >= MAX_UNIX_BOUNDARY_SECONDS) return null
    if (targetUnix <= cursorUnix) return 1n
    let candidateTicks = addSecondsExactTicks(cursorTicks, targetUnix - cursorUnix)
    while (candidateTicks <= cursorTicks || ticksToUnixSeconds(candidateTicks) < targetUnix) {
      const nextMs = candidateTicks / TICKS_PER_MILLISECOND + 1n
      candidateTicks = nextMs * TICKS_PER_MILLISECOND
    }
    return candidateTicks - cursorTicks
  }

  private pendingConsumableWake(now: number): boolean {
    if (!this._consumables) return false
    for (let i = 0; i < this._consumables.length; i++) {
      const row = this._consumables[i]
      if (
        (row.cooldownUntilUnixSeconds > 0 && row.cooldownUntilUnixSeconds <= now + 1e-9) ||
        (row.sustainedExpiresAtUnixSeconds > 0 && row.sustainedExpiresAtUnixSeconds <= now + 1e-9)
      ) {
        return true
      }
    }
    return false
  }

  private evaluateConsumableCascade(
    atTicks: bigint,
    wakeDelta: CombatFactDelta | null = null,
  ): void {
    if (this.evaluateConsumables(atTicks, wakeDelta) === 0) return
    for (
      let pass = 1;
      pass < MAX_CONSUMABLE_CASCADE_PASSES && this.evaluateConsumables(atTicks) > 0;
      pass++
    ) {
      // 同刻级联
    }
  }

  private availableQuantity(memberIndex: number, itemId: string): number {
    const prefix = `${memberIndex}\0${itemId}\0`
    let total = 0
    for (const [k, qty] of this._workingWallet) {
      if (k.startsWith(prefix)) total += qty
    }
    return total
  }

  private spendBalance(memberIndex: number, itemId: string): void {
    const prefix = `${memberIndex}\0${itemId}\0`
    let remaining = 1
    while (remaining > 1e-9) {
      let selectedKey: string | null = null
      let selectedVariant = ''
      for (const [k, qty] of this._workingWallet) {
        if (!k.startsWith(prefix) || qty <= 0) continue
        const variant = k.slice(prefix.length)
        if (selectedKey === null || compareOrdinal(variant, selectedVariant) < 0) {
          selectedKey = k
          selectedVariant = variant
        }
      }
      if (selectedKey === null) break
      const cur = this._workingWallet.get(selectedKey) ?? 0
      const spent = Math.min(remaining, cur)
      this._workingWallet.set(selectedKey, cur - spent)
      this._assetDeltas.set(selectedKey, (this._assetDeltas.get(selectedKey) ?? 0) - spent)
      remaining -= spent
      if (remaining <= 1e-9) return
    }
    throw new Error('会话消耗品共享余额不足。')
  }

  private overlaySessionSustained(nowUnix: number): void {
    if (!this._consumables || !this._battle) return
    const cleared = new Set<string>()
    const best = new Map<
      string,
      {
        unitIndex: number
        buffId: string
        name: string
        remainingSeconds: number
        effects: ReturnType<typeof parseBuffEffects>
      }
    >()
    for (let s = 0; s < this._consumables.length; s++) {
      const row = this._consumables[s]
      const item = this._catalog.items.get(row.itemId)
      if (
        !item ||
        !item.consumable ||
        !item.consumable.isContinuous ||
        item.consumable.durationSeconds <= 0 ||
        item.consumable.durable
      ) {
        continue
      }
      const rawItem = this._catalog.rawItems.get(item.id)
      const rawCons = rawItem?.consumable as Record<string, unknown> | undefined
      const rawBuffs = rawCons && Array.isArray(rawCons.buffs)
        ? (rawCons.buffs as Record<string, unknown>[])
        : null
      if (!rawBuffs) continue
      const remainingSeconds = row.sustainedExpiresAtUnixSeconds - nowUnix
      const baseTeamWide = item.subCategory === 'formation'
      for (const buff of rawBuffs) {
        const buffId = String(buff.buffId)
        const teamWide = baseTeamWide && buff.teamWide !== false
        const name = typeof buff.name === 'string' ? buff.name : buffId
        for (let u = 0; u < this._battle.playerAllies.length; u++) {
          if (!teamWide && u !== row.memberIndex) continue
          const ally = this._battle.playerAllies[u]
          const key = `${u}\0${buffId}`
          cleared.add(key)
          if (!ally.isAlive || remainingSeconds <= 0) continue
          const prev = best.get(key)
          if (!prev || remainingSeconds > prev.remainingSeconds) {
            best.set(key, {
              unitIndex: u,
              buffId,
              name,
              remainingSeconds,
              effects: parseConsumableEffects(buff, this._spec.members[row.memberIndex].stats.consumableEffectPoints, true),
            })
          }
        }
      }
    }
    // 先清理受本次同步影响的持续 Buff 槽，再写入各单位有效最长剩余时间，避免未充能队友空槽误删前序队友的阵盘
    for (const key of cleared) {
      const sep = key.indexOf('\0')
      const u = Number.parseInt(key.slice(0, sep), 10)
      const buffId = key.slice(sep + 1)
      this._battle.playerAllies[u].removeBuffsWhere((current) => current.buffId === buffId)
    }
    for (const entry of best.values()) {
      this._battle.playerAllies[entry.unitIndex].addBuff({
        buffId: entry.buffId,
        expiresAtSeconds: this._battle.elapsedSeconds + entry.remainingSeconds,
        stacks: 1,
        name: entry.name,
        resetOnWave: true,
        missingHitpointsPerStack: 0,
        effects: entry.effects,
        statRatios: null,
        sourceUnitId: null,
      })
    }
  }

  protected injectSustained(memberIndex: number, itemId: string, remainingSeconds: number): void {
    if (!this._battle) return
    const item = this._catalog.items.get(itemId)
    const rawItem = this._catalog.rawItems.get(itemId)
    const rawCons = rawItem?.consumable as Record<string, unknown> | undefined
    const rawBuffs = rawCons && Array.isArray(rawCons.buffs)
      ? (rawCons.buffs as Record<string, unknown>[])
      : null
    if (!item || !rawBuffs) return
    const baseTeamWide = item.subCategory === 'formation'
    const expiresAt = this._battle.elapsedSeconds + remainingSeconds
    for (const buff of rawBuffs) {
      const teamWide = baseTeamWide && buff.teamWide !== false
      const buffId = String(buff.buffId)
      const effects = remainingSeconds > 0 ? parseBuffEffects(buff, 1.0) : null
      const name = typeof buff.name === 'string' ? buff.name : buffId
      for (let u = 0; u < this._battle.playerAllies.length; u++) {
        if (!teamWide && u !== memberIndex) continue
        const unit = this._battle.playerAllies[u]
        unit.removeBuffsWhere((current) => current.buffId === buffId)
        if (remainingSeconds > 0 && unit.isAlive) {
          unit.addBuff({
            buffId,
            expiresAtSeconds: expiresAt,
            stacks: 1,
            name,
            resetOnWave: true,
            missingHitpointsPerStack: 0,
            effects,
            statRatios: null,
            sourceUnitId: null,
          })
        }
      }
    }
  }

  private spendConsumable(
    slotIndex: number,
    memberIndex: number,
    itemId: string,
    atTicks: bigint,
    nowUnix: number,
    message: string,
  ): void {
    const member = this._members[memberIndex]
    const points = this._spec.members[memberIndex].stats.consumableSavePoints
    const saved = this._battle
      ? combatConsumableSaved(this._battle, this._battle.playerAllies[memberIndex], slotIndex, itemId)
      : points > 0 && deterministicRollNext(BigInt(roundToEven(nowUnix * 1000)), BigInt(memberIndex), slotIndex, createSeed(itemId, 0)) < points / 100
    if (!saved) {
      this.spendBalance(memberIndex, itemId)
      member.recordStats(nowUnix, { lostItem: itemId, lostQuantity: 1 })
    }
    this._collectors[memberIndex].events.add({
      atTicks,
      code: 'auto-use.activated',
      message,
      actionId: this._spec.actionId,
      itemDeltas: null,
    })
  }

  private buildSessionEvalCaster(memberIndex: number): CombatantState {
    const member = this._members[memberIndex]
    const frozen = this._spec.members[memberIndex]
    const caster = new CombatantState(
      memberIndex === 0 ? 'player' : `ally:${memberIndex}`,
      frozen.stats,
      null,
    )
    caster.hitpoints = member.state.hitpoints
    caster.manapoints = member.state.manapoints
    const external = frozen.externalBuffs
    caster.externalBuffStacks = (buffId) => sumFrozenBuffStacks(external, buffId)
    const carried =
      memberIndex === 0
        ? this.canonical.state.combatBuffCarry
        : (this.action.expedition?.allies?.find((a) => a.memberIndex === memberIndex)?.combatBuffs ?? [])
    for (const entry of carried) {
      if (entry.remainingSeconds <= 0) continue
      caster.setBuff({
        buffId: entry.buffId,
        expiresAtSeconds: entry.remainingSeconds,
        stacks: entry.stacks,
        name: entry.name,
        resetOnWave: false,
        missingHitpointsPerStack: entry.missingHitpointsPerStack,
        effects: entry.effects,
        statRatios: entry.statRatios,
        sourceUnitId: null,
      })
    }
    caster.syncDerivedStacks()
    return caster
  }

  private syncSessionExpeditionResources(memberIndex: number): void {
    const expedition = this.action.expedition
    if (!expedition) return
    const member = this._members[memberIndex]
    const frozenStats = this._spec.members[memberIndex].stats
    const clampedHp = Math.max(0, Math.min(member.state.hitpoints, frozenStats.maxHitpoints))
    const clampedMp = Math.max(0, Math.min(member.state.manapoints, frozenStats.maxManapoints))
    if (memberIndex === 0) {
      this.action.expedition = {
        ...expedition,
        playerHitpoints: clampedHp,
        playerManapoints: clampedMp,
        playerState: expedition.playerState
          ? {
              ...expedition.playerState,
              hitpoints: clampedHp,
              manapoints: clampedMp,
              buffs: syncDerivedBuffStacks(
                expedition.playerState.buffs,
                frozenStats.maxHitpoints,
                clampedHp,
              ),
            }
          : null,
      }
      return
    }
    if (!expedition.allies) return
    const allies = expedition.allies.map((ally) =>
      ally.memberIndex === memberIndex
        ? {
            ...ally,
            state: {
              ...ally.state,
              hitpoints: clampedHp,
              manapoints: clampedMp,
              buffs: syncDerivedBuffStacks(
                ally.state.buffs,
                frozenStats.maxHitpoints,
                clampedHp,
              ),
            },
          }
        : ally,
    )
    this.action.expedition = { ...expedition, allies }
  }

  private addCarryBuff(memberIndex: number, carry: CombatBuffCarryState): void {
    if (memberIndex === 0) {
      this.canonical.state.combatBuffCarry = [
        ...this.canonical.state.combatBuffCarry.filter((e) => e.buffId !== carry.buffId),
        carry,
      ]
      return
    }
    const expedition = this.action.expedition
    if (!expedition || !expedition.allies) return
    const allies = expedition.allies.map((ally) => {
      if (ally.memberIndex !== memberIndex) return ally
      const current = ally.combatBuffs ?? []
      return {
        ...ally,
        combatBuffs: [...current.filter((e) => e.buffId !== carry.buffId), carry],
      }
    })
    this.action.expedition = { ...expedition, allies }
  }

  private advancePreparationResources(seconds: number, start: bigint): void {
    let expedition = this.action.expedition!
    let allies = expedition.allies ? [...expedition.allies] : []
    const from = ticksToUnixSeconds(start)
    const until = ticksToUnixSeconds(addSecondsExactTicks(start, seconds))
    const bonuses = this._members.map(() => new PreparationRegen())
    for (const row of this._consumables ?? []) {
      if (row.sustainedExpiresAtUnixSeconds <= from) continue
      const buffs = recoveryBuffs(this._catalog, row.itemId, this._spec.members[row.memberIndex].stats.consumableEffectPoints)
      if (!buffs.length) {
        // 组队槽以绝对到期时间表示；只平移纯战斗阵盘的期限，不平移使用冷却。
        row.sustainedExpiresAtUnixSeconds = until + (row.sustainedExpiresAtUnixSeconds - from)
      } else if (row.sustainedExpiresAtUnixSeconds >= until) {
        for (const buff of buffs) {
          bonuses.forEach((bonus, i) => {
            if (buff.teamWide || i === row.memberIndex) bonus.add(buff.buffId, buff.effects)
          })
        }
      }
    }
    const drainCarry = (entries: CombatBuffCarryState[], index: number) => entries.flatMap(entry => {
      if (!usesWallClock(entry.effects)) return [entry]
      const left = entry.remainingSeconds - seconds
      if (left >= -1e-7) bonuses[index].add(entry.buffId, entry.effects, entry.stacks)
      return left > 1e-9 ? [{ ...entry, remainingSeconds: left }] : []
    })
    this.canonical.state.combatBuffCarry = drainCarry(this.canonical.state.combatBuffCarry, 0)
    allies = allies.map(ally => ally.combatBuffs
      ? { ...ally, combatBuffs: drainCarry(ally.combatBuffs, ally.memberIndex) }
      : ally)
    for (let i = 0; i < this._members.length; i++) {
      const member = this._members[i]
      const hpBefore = member.state.hitpoints
      completeResourceRegeneration(member, this._catalog, seconds, false, bonuses[i])
      if (i === 0) {
        expedition = this.action.expedition!
        if (member.state.hitpoints <= 0 && expedition.playerRespawnAtSeconds !== null) {
          const next = expedition.playerRespawnAtSeconds - seconds
          if (next <= 0) {
            member.state.hitpoints = member.state.maxHitpoints
            expedition = {
              ...expedition,
              playerHitpoints: member.state.maxHitpoints,
              playerRespawnAtSeconds: null,
            }
            this._collectors[0].events.add({
              atTicks: this._advancedAtTicks,
              code: 'combat.respawned',
              message: '复活完成，气血与灵力恢复。',
              actionId: this._spec.actionId,
              itemDeltas: null,
            })
          } else {
            expedition = { ...expedition, playerRespawnAtSeconds: next }
          }
        }
        continue
      }
      if (member.state.hitpoints > hpBefore) {
        this.canonical.report!.combatStats.recordHealingKey(
          `ally:${i}`,
          member.displayName,
          true,
          member.state.hitpoints - hpBefore,
        )
      }
      const idx = allies.findIndex((a) => a.memberIndex === i)
      if (idx >= 0) {
        let allyState = allies[idx].state
        if (member.state.hitpoints <= 0 && allyState.respawnAtSeconds !== null) {
          const next = allyState.respawnAtSeconds - seconds
          if (next <= 0) {
            member.state.hitpoints = member.state.maxHitpoints
            allyState = {
              ...allyState,
              hitpoints: member.state.maxHitpoints,
              manapoints: member.state.manapoints,
              respawnAtSeconds: null,
            }
            this._collectors[i].events.add({
              atTicks: this._advancedAtTicks,
              code: 'combat.respawned',
              message: '复活完成，气血与灵力恢复。',
              actionId: this._spec.actionId,
              itemDeltas: null,
            })
          } else {
            allyState = {
              ...allyState,
              hitpoints: member.state.hitpoints,
              manapoints: member.state.manapoints,
              respawnAtSeconds: next,
            }
          }
        } else {
          allyState = {
            ...allyState,
            hitpoints: member.state.hitpoints,
            manapoints: member.state.manapoints,
          }
        }
        allies[idx] = { ...allies[idx], state: allyState }
      }
    }
    this.action.expedition = allies.length > 0 ? { ...expedition, allies } : expedition
  }

  private advanceBattle(fromTicks: bigint, targetTicks: bigint, remaining: number): number {
    const encounter = resolveEncounterOrDungeon(
      this._catalog,
      this.action.expedition!.encounterId,
    )!
    if (this._battle === null) {
      this._battle = restoreCombatBattle(this.canonical, this.action, encounter, this._catalog)
      this.bindBattleResources(this._battle)
    }
    const before = captureCombatStateForSession(this._battle, this.action.expedition!)

    let result: CombatAdvanceResult
    if (this._scheduleMode === ConsumableScheduleMode.EventDriven) {
      const battleFrom = this._battle.elapsedSeconds
      const hook = new CombatBoundaryHookDispatcher(
        (encounterCtx, delta) => {
          const atTicks = addSecondsExactTicks(fromTicks, encounterCtx.elapsedSeconds - battleFrom)
          this.evaluateConsumableCascade(atTicks, delta)
        },
        this._battle,
        (encounterCtx) => {
          const atTicks = addSecondsExactTicks(fromTicks, encounterCtx.elapsedSeconds - battleFrom)
          return this.nextConsumableCastingWakeSeconds(encounterCtx, ticksToUnixSeconds(atTicks))
        },
      )
      if (this._walletDirty) {
        hook.markExternal()
        this._walletDirty = false
      }
      result = advanceCombatTo(this._battle, battleFrom + remaining, hook)
    } else {
      result = advanceCombatTo(this._battle, this._battle.elapsedSeconds + remaining)
    }

    for (let i = 1; i < this._members.length; i++) {
      const member = this._members[i]
      const action = member.actions[0]
      action.expedition = projectExpedition(
        before,
        i,
        this._spec.members[0],
        this.canonical.state.combatSkills,
        this.canonical.state.combatBuffCarry,
      )
      const view = this.projectBattle(this._battle, i)
      const mEvents = new SimEventTail()
      const mDeltas = new Map<string, number>()
      const mRef = { remainingSeconds: remaining, completedActions: 0, completedRepeats: 0 }
      completeCombatAdvanceCore(
        member,
        action,
        encounter,
        this._catalog,
        view,
        projectResult(result, i),
        fromTicks,
        targetTicks,
        mRef,
        mDeltas,
        mEvents,
        null,
      )
      this._collectors[i].addMutation(mEvents, mDeltas, true)
    }

    const canonEvents = new SimEventTail()
    const canonDeltas = new Map<string, number>()
    const canonRef = { remainingSeconds: remaining, completedActions: 0, completedRepeats: 0 }
    completeCombatAdvanceCore(
      this.canonical,
      this.action,
      encounter,
      this._catalog,
      this._battle,
      result,
      fromTicks,
      targetTicks,
      canonRef,
      canonDeltas,
      canonEvents,
      null,
    )
    const next = canonRef.remainingSeconds
    this._collectors[0].addMutation(canonEvents, canonDeltas, true)

    for (let i = 0; i < this._members.length; i++) {
      const m = this._members[i]
      m.state.regenCarrySeconds += remaining - next
      if (m.state.regenCarrySeconds >= 5 - 1 / 10_000_000) {
        m.state.regenCarrySeconds = 0
      }
    }
    const battleOutcome = this._battle.outcome
    if (battleOutcome !== CombatOutcome.Running) {
      this._battle = null
      if (battleOutcome !== CombatOutcome.PlayerWon && this.action.dungeonRestartOnWipe) {
        this.resetConsumableCooldowns()
      }
    }
    if (
      this._spec.dungeonId &&
      battleOutcome !== CombatOutcome.Running &&
      this.action.remainingRepeats === 0
    ) {
      this._naturalEndReason =
        battleOutcome === CombatOutcome.PlayerWon || this.action.dungeonRestartOnWipe
          ? 'dungeon-completed'
          : 'dungeon-wiped'
    }
    this.flushBattle()
    this.synchronizeViews()
    return next
  }

  private resetConsumableCooldowns(): void {
    if (!this._consumables) return
    for (let i = 0; i < this._consumables.length; i++) {
      if (this._consumables[i].cooldownUntilUnixSeconds !== 0) {
        this._consumables[i] = { ...this._consumables[i], cooldownUntilUnixSeconds: 0 }
      }
    }
  }

  private flushBattle(): void {
    if (this._battle === null) return
    this.action.expedition = captureCombatStateForSession(this._battle, this.action.expedition!)
    this.canonical.state.hitpoints = this._battle.player.hitpoints
    this.canonical.state.manapoints = this._battle.player.manapoints
    this.canonical.state.combatSkills = combatSkillsFromCombatant(
      this._battle.player,
      this._battle.elapsedSeconds,
    )
    this.canonical.state.combatBuffCarry = combatBuffsFromCombatant(
      this._battle.player,
      this._battle.elapsedSeconds,
    )
  }

  private finalizeNaturalEnd(cursorTicks: bigint): void {
    this.flushBattle()
    this.canonical.state.combatBuffCarry = []
    for (let i = 0; i < this._members.length; i++) {
      if (this._members[i].state.hitpoints <= 0) {
        this._members[i].state.hitpoints = 1
      }
      this._members[i].state.combatBuffCarry = []
    }
    if (this.action.expedition) {
      this.action.expedition = {
        ...this.action.expedition,
        playerHitpoints: Math.max(1, this.canonical.state.hitpoints),
        playerRespawnAtSeconds: null,
        allies: this.action.expedition.allies
          ? this.action.expedition.allies.map((ally) => ({
              ...ally,
              combatBuffs: [],
              state:
                ally.state.hitpoints > 0
                  ? ally.state
                  : { ...ally.state, hitpoints: 1, respawnAtSeconds: null },
            }))
          : null,
      }
    }
    this.synchronizeViews()
    this._endsAt = ticksToUnixSeconds(cursorTicks)
  }

  private synchronizeViews(): void {
    const canonical = this.action.expedition!
    for (let i = 0; i < this._members.length; i++) {
      const member = this._members[i]
      member.lastSimulatedAtTicks = this._advancedAtTicks
      const action = member.actions[0]
      const view = projectExpedition(
        canonical,
        i,
        this._spec.members[0],
        this.canonical.state.combatSkills,
        this.canonical.state.combatBuffCarry,
      )
      action.expedition = view
      action.progressSeconds = this.action.progressSeconds
      action.completedRepeats = this.action.completedRepeats
      if (i === 0) continue
      member.state.hitpoints = view.playerHitpoints
      member.state.manapoints = view.playerManapoints
      const allyRow = canonical.allies!.find((a) => a.memberIndex === i)!
      member.state.combatSkills =
        allyRow.combatSkills ?? this._spec.members[i].combatSkills ?? createEmptyCombatSkillState()
      member.state.combatBuffCarry =
        allyRow.combatBuffs ?? this._spec.members[i].combatBuffs ?? []
    }
  }

  private projectBattle(canonical: CombatEncounterState, memberIndex: number): CombatEncounterState {
    const allyTemplates: CombatantTemplate[] = this._spec.members.map((m) => ({
      stats: m.stats,
      skills: m.skills,
    }))
    const allySnaps = canonical.playerAllies.slice(0, canonical.memberCount).map((u) =>
      projectSnapshotSources(CombatEncounterState.snapshot(u), memberIndex),
    )
    const enemyTemplates: CombatantTemplate[] = canonical.enemies.map((e) => ({
      stats: e.stats,
      skills: e.skills,
    }))
    const enemySnaps = canonical.enemies.map((e) =>
      projectSnapshotSources(CombatEncounterState.snapshot(e), memberIndex),
    )
    const view = CombatEncounterState.restoreAllied(
      canonical.encounterId,
      canonical.seed,
      allyTemplates,
      allySnaps,
      memberIndex,
      enemyTemplates,
      enemySnaps,
      canonical.elapsedSeconds,
      canonical.outcome,
      canonical.sequence,
      canonical.playerRespawnSeconds,
      canonical.wipeEndsBattle,
    )
    view.maxBattleSeconds = canonical.maxBattleSeconds
    view.timedOut = canonical.timedOut
    for (let i = 0; i < view.enemies.length; i++) {
      view.enemies[i].definitionId = canonical.enemies[i].definitionId
    }
    return view
  }
}

function captureCombatStateForSession(
  battle: CombatEncounterState,
  current: SimCombatExpeditionState,
): SimCombatExpeditionState {
  return captureCombatState(battle, current)
}

function highestThreatAlive(enemies: readonly CombatantState[]): CombatantState | null {
  let best: CombatantState | null = null
  for (let i = 0; i < enemies.length; i++) {
    const e = enemies[i]
    if (e.isAlive && (best === null || e.effectiveThreat > best.effectiveThreat)) {
      best = e
    }
  }
  return best
}

function projectSnapshotSources(
  snapshot: CombatantSnapshot,
  memberIndex: number,
): CombatantSnapshot {
  if (memberIndex === 0) return snapshot
  if (snapshot.summons) snapshot = { ...snapshot, summons: snapshot.summons.map(s => ({
    ...s, state: projectSnapshotSources(s.state, memberIndex),
  })) }
  if (!snapshot.buffs?.length) return snapshot
  let changed = false
  const projected = snapshot.buffs.map((buff) => {
    if (!buff.sourceUnitId) return buff
    const mapped = projectUnitKey(buff.sourceUnitId, memberIndex)
    if (mapped === buff.sourceUnitId) return buff
    changed = true
    return { ...buff, sourceUnitId: mapped }
  })
  return changed ? { ...snapshot, buffs: projected } : snapshot
}

function projectExpedition(
  canonical: SimCombatExpeditionState,
  memberIndex: number,
  canonicalSpec: ActionParticipantSnapshot,
  canonicalSkills: CombatSkillStateModel,
  canonicalBuffs: CombatBuffCarryState[],
): SimCombatExpeditionState {
  if (memberIndex === 0) return canonical
  const self = canonical.allies!.find((a) => a.memberIndex === memberIndex)!
  const projectedSelfState = projectSnapshotSources(self.state, memberIndex)
  const previousSelf = projectSnapshotSources(
    canonical.playerState ?? {
      hitpoints: canonical.playerHitpoints,
      manapoints: canonical.playerManapoints,
      nextAttackAtSeconds: canonical.playerNextAttackAtSeconds,
      attackCount: canonical.playerAttackCount,
      threat: canonical.playerThreat,
      pendingSkillIndex: -1,
      threatBonusPoints: 0,
      bonusAbsorptionPoints: 0,
      skillCooldownUntil: null,
      skillCastCount: 0,
      buffs: null,
      respawnAtSeconds: null,
      respawnPolicy: 0,
      respawnTargetIndex: -1,
      respawnDeadlineSeconds: null,
      respawnWaitingUntilSeconds: null,
      traits: [],
      traitLevels: null,
    },
    memberIndex,
  )
  const inCombat = canonical.phase === CombatExpeditionPhase.Combat
  const leaderSkillSlot =
    inCombat &&
    previousSelf.pendingSkillIndex >= 0 &&
    previousSelf.pendingSkillIndex < canonicalSpec.skills.length
      ? canonicalSpec.skills[previousSelf.pendingSkillIndex]
      : null
  const leaderPendingAction =
    leaderSkillSlot && typeof leaderSkillSlot.ability.id === 'string'
      ? leaderSkillSlot.ability.id
      : null
  let leaderPendingDuration = inCombat ? (previousSelf.pendingActionDurationSeconds ?? 0) : 0
  if (inCombat && leaderPendingDuration === 0) {
    const leaderActionSpeed = percentMultiplier(resolveBattleActionSpeed(
      canonicalSpec.stats.actionSpeedPoints +
        sumBuffEffect(previousSelf.buffs, BuffEffectChannel.ActionSpeedPoints),
      previousSelf.traits, previousSelf.traitLevels, leaderSkillSlot?.ability.cooldownMilliseconds ?? 0,
    ), PercentCurveMode.NonLinear)
    if (leaderSkillSlot) {
      const rawCastMs = leaderSkillSlot.ability.castMilliseconds
      const castMs = typeof rawCastMs === 'number' && Number.isFinite(rawCastMs) && rawCastMs > 0 ? rawCastMs : 0
      leaderPendingDuration = (castMs / 1000) * leaderActionSpeed
    } else {
      leaderPendingDuration =
        canonicalSpec.stats.attackIntervalSeconds *
        percentMultiplier(
          canonicalSpec.stats.attackSpeedPoints +
            sumBuffEffect(previousSelf.buffs, BuffEffectChannel.AttackSpeedPoints),
          PercentCurveMode.NonLinear,
        ) *
        leaderActionSpeed
    }
  }
  const others = canonical.allies!
    .filter((a) => a.memberIndex !== memberIndex)
    .map((ally) => ({ ...ally, state: projectSnapshotSources(ally.state, memberIndex) }))
  others.push({
    memberIndex: 0,
    state: previousSelf,
    combatSkills: canonicalSkills,
    combatBuffs: canonicalBuffs,
    pendingAction: leaderPendingAction,
    pendingActionDurationSeconds: leaderPendingDuration,
  })
  others.sort((left, right) => left.memberIndex - right.memberIndex)
  const projectedEnemies = canonical.enemies
    ? canonical.enemies.map((enemy) => ({
        ...enemy,
        state: projectSnapshotSources(enemy.state, memberIndex),
      }))
    : null
  return {
    ...canonical,
    selfIndex: memberIndex,
    playerHitpoints: projectedSelfState.hitpoints,
    playerManapoints: projectedSelfState.manapoints,
    playerNextAttackAtSeconds: projectedSelfState.nextAttackAtSeconds,
    playerAttackCount: projectedSelfState.attackCount,
    playerThreat: projectedSelfState.threat,
    playerState: canonical.phase === CombatExpeditionPhase.Combat ? projectedSelfState : null,
    playerRespawnAtSeconds:
      canonical.phase === CombatExpeditionPhase.Combat ||
      canonical.phase === CombatExpeditionPhase.InitialSearch ||
      canonical.phase === CombatExpeditionPhase.Search
        ? projectedSelfState.respawnAtSeconds
        : null,
    allies: others,
    enemies: projectedEnemies,
  }
}

function projectUnitKey(key: string, memberIndex: number): string {
  const idx =
    key === 'player'
      ? 0
      : key.startsWith('ally:')
        ? Number.parseInt(key.slice(5), 10)
        : -1
  if (Number.isNaN(idx) || idx < 0) return key
  return idx === memberIndex ? 'player' : `ally:${idx}`
}

function projectResult(canonical: CombatAdvanceResult, memberIndex: number): CombatAdvanceResult {
  const deaths: AllyMark[] = canonical.allyDeathMarks ? [...canonical.allyDeathMarks] : []
  if (canonical.playerDeathTimestamps) {
    for (const at of canonical.playerDeathTimestamps) deaths.push({ memberIndex: 0, atSeconds: at })
  }
  const respawns: AllyMark[] = canonical.allyRespawnMarks ? [...canonical.allyRespawnMarks] : []
  if (canonical.playerRespawnTimestamps) {
    for (const at of canonical.playerRespawnTimestamps) {
      respawns.push({ memberIndex: 0, atSeconds: at })
    }
  }
  return {
    ...canonical,
    events: canonical.events.map((frame) => ({
      ...frame,
      attackerId: projectUnitKey(frame.attackerId, memberIndex),
      targetId: projectUnitKey(frame.targetId, memberIndex),
    })),
    playerDeathTimestamps: deaths
      .filter((m) => m.memberIndex === memberIndex)
      .map((m) => m.atSeconds),
    playerRespawnTimestamps: respawns
      .filter((m) => m.memberIndex === memberIndex)
      .map((m) => m.atSeconds),
    allyDeathMarks: deaths
      .filter((m) => m.memberIndex !== memberIndex)
      .sort((a, b) => a.atSeconds - b.atSeconds),
    allyRespawnMarks: respawns
      .filter((m) => m.memberIndex !== memberIndex)
      .sort((a, b) => a.atSeconds - b.atSeconds),
  }
}

function projectStats(
  stats: readonly CombatUnitStatDocument[],
  memberIndex: number,
): CombatUnitStatDocument[] {
  return stats.map((row) => {
    const key = projectUnitKey(row.unitKey, memberIndex)
    return {
      ...row,
      unitKey: key,
      kind: key === 'player' ? 0 : key.startsWith('ally:') || key.startsWith('summon:') ? 1 : 2,
      damageDealtByElement: { ...row.damageDealtByElement },
      damageTakenByElement: { ...row.damageTakenByElement },
    }
  })
}

function createEmptyMemberState(
  frozen: ActionParticipantSnapshot,
  spec: SimActionParticipationSpec,
  atTicks: bigint,
  _fingerprint: string,
): PlayerState {
  return {
    playerId: frozen.playerId,
    displayName: frozen.displayName,
    avatar: 'player',
    lastSimulatedAtTicks: atTicks,
    realmLevel: frozen.realmLevel,
    experience: 0,
    foundation: 0,
    combatExperience: 0,
    lifetimeExperience: 0,
    ageSeconds: 0,
    completedActions: 0,
    normalKills: 0,
    eliteKills: 0,
    bossKills: 0,
    totalDefeats: 0,
    defeatedMonsterIds: new Set<string>(),
    traitIds: null,
    unlockedTraits: null,
    traitLevelMap: null,
    confirmedLinggen: null,
    heavenGateEntered: false,
    effectiveLinggen: { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 },
    genjiPoints: 0,
    jindanActivePathId: null,
    jindanPathGrades: null,
    coreAttributes: {
      staminaExp: 0,
      meridiansExp: 0,
      attackExp: 0,
      boneExp: 0,
      agilityExp: 0,
      consciousnessExp: 0,
    },
    abilitySlots: [],
    abilityExperiences: {},
    equipment: [],
    equippedItemIds: [],
    techniqueExperiences: {},
    abilityTriggers: {},
    consumableTriggers: {},
    hitpoints: frozen.initialHitpoints,
    maxHitpoints: frozen.stats.maxHitpoints,
    fabao: frozen.fabao && { ...frozen.fabao },
    manapoints: frozen.initialManapoints,
    maxManapoints: frozen.stats.maxManapoints,
    attackPower: 0,
    defense: 0,
    regenCarrySeconds: frozen.regenCarrySeconds,
    combatSkills: frozen.combatSkills ?? createEmptyCombatSkillState(),
    talismanCooldowns: {},
    combatBuffCarry: frozen.combatBuffs ? [...frozen.combatBuffs] : [],
    buffs: [],
    autoUseSlots: [],
    respawnPolicy: frozen.respawnPolicy,
    respawnTargetPlayerId: frozen.respawnTargetPlayerId,
    worldNodeId: spec.nodeId,
    nodeBuildingEffects: { ...EMPTY_BUILDING_EFFECTS, monsterWeakenRatio: spec.monsterWeakenRatio },
    loopEnabled: false,
    simulationCarrySeconds: 0,
    wallet: new Map<string, number>(),
  }
}

/** 对应 `PlayerAggregate.ApplyActionParticipationSettlement`。 */
export function applyActionParticipationSettlement(
  player: SimPlayerRuntime,
  settlement: ActionParticipationMemberSettlement,
  catalog: GameDataCatalog,
): {
  assetDeltas: SimulatorAssetDto[]
  events: SimEvent[]
  droppedEventCount: number
} {
  if (player.actions.length === 0 || !player.actions[0].participation) {
    throw new Error('会话结算与成员绑定不一致。')
  }
  const binding = player.actions[0].participation!
  if (binding.sessionId !== settlement.sessionId) {
    throw new Error('会话结算与成员绑定不一致。')
  }
  if (settlement.sequence <= binding.appliedSequence) {
    return { assetDeltas: [], events: [], droppedEventCount: 0 }
  }
  if (settlement.sequence !== binding.appliedSequence + 1) {
    throw new Error('会话个人结算序号不连续。')
  }

  const action = player.actions[0]
  const actionDef = catalog.actions.get(action.actionId)
  const actionName = player.report?.actionName ?? actionDef?.name ?? action.actionId
  player.ensureActionReport(action.id, action.actionId, actionName)

  for (let i = 0; i < settlement.stats.length; i++) {
    const entry = settlement.stats[i]
    let delta = entry.delta
    if (delta.combatExperience && delta.combatExperience > 0) {
      const combatExp = delta.combatExperience
      const amplified =
        delta.cultivationExperience && delta.cultivationExperience > 0
          ? delta.cultivationExperience
          : combatExp
      const cap = resolveExpCapWithLinggen(player.state, catalog)
      const credited = player.creditExperience(amplified, cap, combatExp)
      delta = {
        ...delta,
        experience: credited,
        foundation: amplified - credited,
        cultivationExperience: 0,
      }
    }
    if (delta.rootAspect && delta.rootExperience) {
      addCoreAspectExp(player.state, delta.rootAspect, delta.rootExperience)
    }
    if (delta.abilityId) {
      if (!player.learnedAbilities.has(delta.abilityId)) continue
      const before = player.state.abilityExperiences[delta.abilityId] ?? 0
      const after = before + (delta.abilityExperience ?? 0)
      player.state.abilityExperiences[delta.abilityId] = after
      const fromLevel = abilityLevelForExp(before)
      const toLevel = abilityLevelForExp(after)
      if (toLevel > fromLevel) {
        for (let s = 0; s < player.state.abilitySlots.length; s++) {
          const slot = player.state.abilitySlots[s]
          if (slot.abilityId === delta.abilityId && slot.level < toLevel) {
            player.state.abilitySlots[s] = { abilityId: slot.abilityId, level: toLevel }
          }
        }
      }
    }
    player.state.completedActions += delta.cycles ?? 0
    for (let k = 0; k < (delta.normalKills ?? 0); k++) player.state.normalKills += 1
    for (let k = 0; k < (delta.eliteKills ?? 0); k++) player.state.eliteKills += 1
    for (let k = 0; k < (delta.bossKills ?? 0); k++) player.state.bossKills += 1
    player.state.totalDefeats += delta.deaths ?? 0
    player.recordStats(entry.atUnixSeconds, delta)
  }

  player.state.hitpoints = settlement.hitpoints
  player.state.fabao = settlement.fabao && { ...settlement.fabao }
  player.state.manapoints = settlement.manapoints
  player.state.regenCarrySeconds = settlement.regenCarrySeconds
  player.state.combatSkills = settlement.skills
  player.state.combatBuffCarry = settlement.buffs

  if (settlement.consumableSlots) {
    const now = Math.max(
      ticksToUnixSeconds(settlement.toTicks),
      ticksToUnixSeconds(player.lastSimulatedAtTicks),
    )
    for (const clock of settlement.consumableSlots) {
      const isAbilitySlot = clock.group === SlotGroupAbility
      const itemDef = catalog.items.get(clock.itemId)
      const isTalisman =
        isAbilitySlot || itemDef?.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN
      if (isTalisman) {
        if (clock.cooldownUntilUnixSeconds > now) {
          const talismanCooldowns = (player.state.talismanCooldowns ??= {})
          const prev = talismanCooldowns[clock.itemId] ?? 0
          talismanCooldowns[clock.itemId] = Math.max(prev, clock.cooldownUntilUnixSeconds)
        } else if (
          player.state.talismanCooldowns &&
          !settlement.consumableSlots.some(
            (other) => other.itemId === clock.itemId && other.cooldownUntilUnixSeconds > now,
          )
        ) {
          delete player.state.talismanCooldowns[clock.itemId]
        }
      }
      if (isAbilitySlot) {
        continue
      }
      const idx = player.state.autoUseSlots.findIndex(
        (slot) =>
          slot.actionType === AutoUseBar.Combat &&
          slot.group === clock.group &&
          slot.slotIndex === clock.slotIndex &&
          slot.itemId === clock.itemId,
      )
      if (idx < 0) continue
      const slot = player.state.autoUseSlots[idx]
      const remaining = Math.max(0, clock.sustainedExpiresAtUnixSeconds - now)
      if (
        slot.cooldownUntilUnixSeconds === clock.cooldownUntilUnixSeconds &&
        slot.remainingDurationSeconds === remaining &&
        slot.consumableEffectPoints === clock.consumableEffectPoints
      ) {
        continue
      }
      player.state.autoUseSlots[idx] = {
        ...slot,
        cooldownUntilUnixSeconds: clock.cooldownUntilUnixSeconds,
        remainingDurationSeconds: remaining,
        consumableEffectPoints: remaining > 0 ? clock.consumableEffectPoints : 0,
      }
    }
  }

  action.expedition = settlement.expedition
  action.progressSeconds = settlement.progressSeconds
  action.completedRepeats = settlement.completedRepeats
  action.participation = {
    ...binding,
    appliedSequence: settlement.sequence,
  }

  const book = player.report!.combatStats
  book.clear()
  for (let i = 0; i < settlement.combatStats.length; i++) {
    book.importDoc(settlement.combatStats[i])
  }

  return {
    assetDeltas: settlement.assetDeltas,
    events: settlement.events,
    droppedEventCount: settlement.droppedEventCount,
  }
}
