// 战斗准备、入场、恢复、收尾结算、奖励分配与持续消耗品规则
// 严格对应 DaoHua.Ecs.Systems.CombatActionRules

import { TrialBattle, trialBuff } from './jindanTrial.ts'
import { JINDAN_FAILURE_POINTS_PER_STACK } from '../../jindanConstants.ts'
import { PreparationRegen, recoveryBuffs, usesWallClock } from './consumableClock.ts'
import {
  resolveDungeonClearRewards,
  resolveDungeonMonster,
  resolveEncounterOrDungeon,
  type CombatEncounterDefinition,
  type CombatMonsterDefinition,
  type DungeonDefinition,
  type GameDataCatalog,
} from './catalog.ts'
import { summonName } from './fabaoCombat.ts'
import { combatConsumableSaved, decideInitialActions } from './combatEngine.ts'
import {
  CombatEncounterState,
  CombatOutcome,
  CombatantState,
  type CombatantSnapshot,
  type CombatantTemplate,
  scaleWaveMonsterStats,
} from './combatModels.ts'
import { selectEncounterWave } from './encounterWaveSelector.ts'
import {
  TICKS_PER_MILLISECOND,
  addSecondsExactTicks,
  clamp,
  createSeed,
  nextSeed,
  roundToEven,
  seedModulo,
  ticksDiffSeconds,
  ticksToUnixSeconds,
} from './math.ts'
import {
  advanceIdleSkillResources,
  captureCombatState,
  carryAllies,
  carryAlliesToSearch,
} from './resourceBoundaries.ts'
import {
  ALL_TRAITS,
  BuffEffectChannel, JINDAN_MAX_GRADE,
  BUFF_CHANNELS,
  BuffOutOfCombatPanel,
  CombatMonsterRank,
  CombatRespawnPolicy,
  DUNGEON_IN_BATTLE_RESPAWN_SECONDS,
  DUNGEON_INITIAL_SEARCH_SECONDS,
  DUNGEON_WAVE_TIMEOUT_SECONDS,
  PartyWipeRule,
  PercentCurveMode,
  abilityLevelForExp,
  calculateStorageBagDropChance,
  clampDungeonDifficulty,
  BROKEN_STORAGE_BAG_ITEM_ID,
  difficultyDropQuantityMultiplier,
  difficultyDropRateMultiplier,
  difficultyExperienceMultiplier,
  dungeonDifficultyDisplayName,
  dungeonEnergyCost,
  dungeonEnergyCostScale,
  dungeonRareDropRateMultiplier,
  dungeonTotalRewardMultiplier,
  isSoloActionCarry,
  isBattleEquipmentBuff,
  mergeBuffExpiry,
  parseConsumableEffects,
  percentMultiplier,
  trueFightBonusPoints,
  type BuffEffect,
} from './rules.ts'
import {
  ActionQueueStatus,
  AssetWallet,
  CORE_ASPECT_KINDS,
  CombatExpeditionPhase,
  PlayerSectionKind,
  SimEventTail,
  SimPlayerRuntime,
  addAssetDeltaMap,
  applyCombatBuffsToCombatant,
  applyCombatSkillsToCombatant,
  captureWaveAbilities,
  combatBuffsFromCombatant,
  combatSkillsFromCombatant,
  createEmptyCombatSkillState,
  formatTrimmedFixed,
  resolveExpCapWithLinggen,
  sumActiveBuffStacks,
  sumFrozenBuffStacks,
  sumUnmergedActiveBuffStacks,
  type ExpeditionAllyState,
  type ExpeditionEnemyState,
  type SimActionParticipationSpec,
  type SimActionState,
  type SimCombatExpeditionState,
  type SimCombatWaveAbility,
} from './simulationState.ts'
import {
  buildSkillSlotsFromAbilitySlots,
  evaluateTriggers,
  resolveConsumableTriggers,
} from './triggerEvaluator.ts'
import type {
  CombatBuffCarryState,
  ConsumableDefinition,
  ItemDefinition,
  TriggerConditionJson,
} from './types.ts'

/** 对应 `CombatActionRules.ResolveSoloWaveSkills`：恢复与冷消耗品求值共用同一份入波定格技能顺序。 */
export function resolveSoloWaveSkills(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  frozen: readonly SimCombatWaveAbility[] | null | undefined,
  traitIds: readonly string[] | null,
): ReturnType<typeof buildSkillSlotsFromAbilitySlots> {
  if (!frozen) {
    return buildSkillSlotsFromAbilitySlots(
      player.state.abilitySlots,
      catalog.abilities,
      player.state.abilityTriggers,
      traitIds,
    )
  }
  const slots = frozen.map((skill) => skill.slot)
  const triggerMap: Record<string, TriggerConditionJson[]> = {}
  for (let i = 0; i < frozen.length; i++) {
    const entry = frozen[i]
    if (entry.slot.abilityId && entry.triggers !== null) {
      triggerMap[entry.slot.abilityId] = entry.triggers
    }
  }
  return buildSkillSlotsFromAbilitySlots(slots, catalog.abilities, triggerMap, traitIds)
}

const DROP_QUANTITY_CHANNEL_SALT = BigInt.asIntN(64, 0x9e3779b97f4a7c15n)
const UNIVERSAL_RARE_DROP_ROLL_SALT = BigInt.asIntN(64, 0x5a17b4c83d9e2f1an)
const UNIVERSAL_RARE_DROP_ASSIGNMENT_SALT = BigInt.asIntN(64, 0x3d9e2f1a5a17b4c8n)
const DROP_ASSIGNMENT_CHANNEL_SALT = BigInt.asIntN(64, 0xc2b2ae3d27d4eb4fn)
const DUNGEON_MEMBER_SEED_SALT = BigInt.asIntN(64, 0x517cc1b727220a95n)
const DUNGEON_CLEAR_LOOT_SALT = BigInt.asIntN(64, 0xa0761d6478bd642fn)
const DUNGEON_RARE_ROLL_SALT = BigInt.asIntN(64, 0xe7037ed1a0b428dbn)
const SPIRIT_STONE_ITEM_ID = 'currency.spirit-stone'

export function tryGetDungeon(
  expedition: SimCombatExpeditionState | null | undefined,
  catalog: GameDataCatalog,
): DungeonDefinition | null {
  if (expedition?.dungeonId) {
    return catalog.dungeons.get(expedition.dungeonId) ?? null
  }
  return null
}

/** 在首次递减有限轮次前记录原始配置轮次，保证循环回收时精确还原初始次数。 */
function decrementFiniteRemainingRepeats(action: SimActionState): void {
  if (action.remainingRepeats > 0) {
    if (
      !(
        typeof action.repeatCount === 'number' &&
        Number.isFinite(action.repeatCount) &&
        action.repeatCount >= 1
      )
    ) {
      action.repeatCount = Math.trunc(action.remainingRepeats)
    }
    action.remainingRepeats -= 1
  }
}

/** 清理行动远征快照上残留的跨战单人双极携带与冻结战内 Buff，对齐 C# ClearCrossCombatCarry。 */
function clearExpeditionCrossCombatCarry(
  expedition: SimCombatExpeditionState | null | undefined,
): SimCombatExpeditionState | null {
  if (!expedition) return null
  const nextPlayerState =
    expedition.playerState &&
    Array.isArray(expedition.playerState.buffs) &&
    expedition.playerState.buffs.length > 0
      ? { ...expedition.playerState, buffs: [] }
      : expedition.playerState
  if (expedition.soloConversionCarry === null && nextPlayerState === expedition.playerState) {
    return expedition
  }
  return {
    ...expedition,
    soloConversionCarry: null as unknown as CombatBuffCarryState[] | undefined,
    playerState: nextPlayerState,
  }
}

/** 单人战斗行动离队统一收尾：清跨战携带 Buff 与双极锁、复苏濒死 1 HP，并激活后继 Pending 队首。 */
export function removeSoloCombatActionOnCompletion(
  player: SimPlayerRuntime,
  action: SimActionState,
): void {
  if (action.expedition && player.state.hitpoints <= 0) {
    player.state.hitpoints = 1
  }
  player.state.combatBuffCarry = []
  player.markDirty(PlayerSectionKind.Combat)
  action.expedition = clearExpeditionCrossCombatCarry(action.expedition)
  const idx = player.actions.indexOf(action)
  if (idx >= 0) {
    player.actions.splice(idx, 1)
    if (
      idx === 0 &&
      player.actions.length > 0 &&
      player.actions[0].status === ActionQueueStatus.Pending
    ) {
      player.actions[0].status = ActionQueueStatus.Running
    }
  }
}

/** 多行动队列队首轮转至队尾：清空跨战携带 Buff 与单人双极锁、复苏濒死 1 HP、激活新队首并提交一次版本号。 */
export function rotateSoloActionToTail(
  player: SimPlayerRuntime,
  action: SimActionState,
): boolean {
  const idx = player.actions.indexOf(action)
  if (idx < 0 || player.actions.length <= 1) return false
  if (idx === 0 && action.expedition) {
    if (player.state.hitpoints <= 0) {
      player.state.hitpoints = 1
    }
    player.state.combatBuffCarry = []
    player.markDirty(PlayerSectionKind.Combat)
    action.expedition = clearExpeditionCrossCombatCarry(action.expedition)
  }
  player.actions.splice(idx, 1)
  action.status = ActionQueueStatus.Pending
  player.actions.push(action)
  if (player.actions[0].status === ActionQueueStatus.Pending) {
    player.actions[0].status = ActionQueueStatus.Running
  }
  player.stateVersion += 1
  player.markDirty(PlayerSectionKind.ActionQueue)
  return true
}

export interface CombatEntryPreparation {
  battle: CombatEncounterState | null
  state: SimCombatExpeditionState
  assetDeltas: Map<string, number>
  blocked: boolean
}

export function resolveCombatEncounterForAction(
  player: SimPlayerRuntime,
  actionId: string,
  completedRepeats: number,
  catalog: GameDataCatalog,
): CombatEncounterDefinition {
  const def = catalog.actions.get(actionId)
  if (!def) {
    throw new Error(`未知行动: ${actionId}`)
  }
  let encounterId = def.combatEncounterId
  const node = catalog.worldNodes.get(player.state.worldNodeId)
  const pool = node ? node.encounterIds : []
  if (pool.length > 0) {
    const idx = pool.length === 1 ? 0 : seedModulo(createSeed(def.id, completedRepeats), pool.length)
    encounterId = pool[idx]
  }
  const encounter = encounterId ? catalog.encounters.get(encounterId) : undefined
  if (!encounter) {
    throw new Error(`战斗行动 ${def.id} 在节点 ${player.state.worldNodeId} 无可用遭遇。`)
  }
  return encounter
}

function inBattleRespawnSeconds(encounter: CombatEncounterDefinition): number {
  return encounter.onPartyWipe === PartyWipeRule.Retry ? encounter.playerRespawnSeconds : 0
}

function findAllyCarry(
  carried: readonly ExpeditionAllyState[] | null | undefined,
  memberIndex: number,
): ExpeditionAllyState | null {
  if (!carried) return null
  for (let i = 0; i < carried.length; i++) {
    if (carried[i].memberIndex === memberIndex) return carried[i]
  }
  return null
}

function buildAllyCarry(
  spec: SimActionParticipationSpec,
  selfIndex: number,
): ExpeditionAllyState[] {
  const allies: ExpeditionAllyState[] = []
  for (let i = 0; i < spec.members.length; i++) {
    if (i === selfIndex) continue
    const member = spec.members[i]
    allies.push({
      memberIndex: i,
      state: {
        hitpoints: member.initialHitpoints,
        manapoints: member.initialManapoints,
        nextAttackAtSeconds: 0,
        attackCount: 0,
        threat: 0,
        pendingSkillIndex: -1,
        threatBonusPoints: 0,
        bonusAbsorptionPoints: 0,
        skillCooldownUntil: null,
        skillCastCount: 0,
        buffs: null,
        respawnAtSeconds: null,
        respawnPolicy: CombatRespawnPolicy.Immediate,
        respawnTargetIndex: -1,
        respawnDeadlineSeconds: null,
        respawnWaitingUntilSeconds: null,
        traits: [],
        traitLevels: null,
      },
      pendingAction: null,
      pendingActionDurationSeconds: 0,
      combatSkills: member.combatSkills ?? createEmptyCombatSkillState(),
      combatBuffs: member.combatBuffs ?? [],
    })
  }
  return allies
}

function resetAllyCarry(
  spec: SimActionParticipationSpec,
  selfIndex: number,
  previous: readonly ExpeditionAllyState[] | null | undefined,
): ExpeditionAllyState[] {
  const allies: ExpeditionAllyState[] = []
  for (let i = 0; i < spec.members.length; i++) {
    if (i === selfIndex) continue
    const member = spec.members[i]
    allies.push({
      memberIndex: i,
      state: {
        hitpoints: member.stats.maxHitpoints,
        manapoints: member.stats.maxManapoints,
        nextAttackAtSeconds: 0,
        attackCount: 0,
        threat: 0,
        pendingSkillIndex: -1,
        threatBonusPoints: 0,
        bonusAbsorptionPoints: 0,
        skillCooldownUntil: null,
        skillCastCount: 0,
        buffs: null,
        respawnAtSeconds: null,
        respawnPolicy: CombatRespawnPolicy.Immediate,
        respawnTargetIndex: -1,
        respawnDeadlineSeconds: null,
        respawnWaitingUntilSeconds: null,
        traits: [],
        traitLevels: null,
      },
      pendingAction: null,
      pendingActionDurationSeconds: 0,
      combatSkills: createEmptyCombatSkillState(),
      combatBuffs: findAllyCarry(previous, i)?.combatBuffs ?? [],
    })
  }
  return allies
}

function resetAllyCarryFullClean(
  spec: SimActionParticipationSpec,
  selfIndex: number,
): ExpeditionAllyState[] {
  const allies: ExpeditionAllyState[] = []
  for (let i = 0; i < spec.members.length; i++) {
    if (i === selfIndex) continue
    const member = spec.members[i]
    allies.push({
      memberIndex: i,
      state: {
        hitpoints: member.stats.maxHitpoints,
        manapoints: member.stats.maxManapoints,
        nextAttackAtSeconds: 0,
        attackCount: 0,
        threat: 0,
        pendingSkillIndex: -1,
        threatBonusPoints: 0,
        bonusAbsorptionPoints: 0,
        skillCooldownUntil: null,
        skillCastCount: 0,
        buffs: null,
        respawnAtSeconds: null,
        respawnPolicy: CombatRespawnPolicy.Immediate,
        respawnTargetIndex: -1,
        respawnDeadlineSeconds: null,
        respawnWaitingUntilSeconds: null,
        traits: [],
        traitLevels: null,
      },
      pendingAction: null,
      pendingActionDurationSeconds: 0,
      combatSkills: createEmptyCombatSkillState(),
      combatBuffs: [],
    })
  }
  return allies
}

export function createCombatSearchState(
  player: SimPlayerRuntime,
  encounter: CombatEncounterDefinition,
  phase: CombatExpeditionPhase,
  catalog: GameDataCatalog,
  completedRepeats: number,
  explicitSeed: bigint | null = null,
  waveNumber = 1,
  spec: SimActionParticipationSpec | null = null,
  allies: ExpeditionAllyState[] | null = null,
  soloConversionCarry?: CombatBuffCarryState[],
): SimCombatExpeditionState {
  const dungeon = catalog.dungeons.get(encounter.id) ?? null
  const searchSpeedPoints = spec
    ? spec.searchSpeedPoints
    : player.resolveAttributes(catalog).searchSpeedPoints
  const duration = dungeon
    ? phase === CombatExpeditionPhase.InitialSearch
      ? DUNGEON_INITIAL_SEARCH_SECONDS
      : Math.max(1.0, dungeon.waveRestSeconds)
    : phase === CombatExpeditionPhase.InitialSearch
      ? encounter.searchSeconds
      : encounter.respawnSeconds *
        percentMultiplier(encounter.trial ? 0 : searchSpeedPoints, PercentCurveMode.NonLinear)
  const seed = explicitSeed ?? spec?.seed ?? createSeed(encounter.id, completedRepeats)
  let selfIndex = 0
  if (spec) {
    selfIndex = spec.members.findIndex((m) => m.playerId === player.playerId)
    if (selfIndex < 0) selfIndex = 0
  }
  return {
    encounterId: encounter.id,
    phase,
    phaseElapsedSeconds: 0,
    phaseDurationSeconds: duration,
    seed,
    battleElapsedSeconds: 0,
    playerHitpoints: player.state.hitpoints,
    playerManapoints: player.state.manapoints,
    playerNextAttackAtSeconds: 0,
    playerAttackCount: 0,
    playerThreat: 0,
    outcome: CombatOutcome.Running,
    waveNumber,
    enemies: null,
    recentEvents: null,
    playerRespawnAtSeconds: null,
    playerState: null,
    ...(soloConversionCarry?.length ? { soloConversionCarry } : {}),
    originNodeId: dungeon ? dungeon.nodeId : spec ? spec.nodeId : player.state.worldNodeId,
    isPinned: !!encounter.trial || dungeon !== null || spec !== null,
    selfIndex,
    allies:
      spec === null || spec.members.length === 1
        ? null
        : allies ?? buildAllyCarry(spec, selfIndex),
    duelSeekFailed: false,
    dungeonId: dungeon ? dungeon.id : null,
    dungeonTotalWaves: dungeon ? dungeon.totalWaves : null,
  }
}

export function initializeCombatAction(
  player: SimPlayerRuntime,
  action: SimActionState,
  catalog: GameDataCatalog,
  atTicks: bigint,
  events: SimEventTail,
): void {
  if (action.expedition !== null) return
  const def = catalog.actions.get(action.actionId)
  if (!def) throw new Error(`未知行动: ${action.actionId}`)
  player.ensureActionReport(action.id, def.id, def.name)
  const spec = action.participation?.spec ?? null
  if (def.executionKind === 'dungeon') {
    const dungeon = catalog.dungeons.get(def.id)
    if (dungeon) {
      const dungeonEncounter = resolveEncounterOrDungeon(catalog, dungeon.id)!
      const diff = clampDungeonDifficulty(spec ? spec.difficulty : action.difficulty)
      action.expedition = {
        ...createCombatSearchState(
          player,
          dungeonEncounter,
          CombatExpeditionPhase.InitialSearch,
          catalog,
          action.completedRepeats,
          null,
          1,
          spec,
        ),
        dungeonId: dungeon.id,
        dungeonTotalWaves: dungeon.totalWaves,
        isPinned: true,
        originNodeId: dungeon.nodeId,
      }
      events.add({
        atTicks,
        code: 'combat.search.started',
        message: `准备挑战追忆副本：${dungeon.name}（${dungeonDifficultyDisplayName(diff)}）。`,
        actionId: def.id,
        itemDeltas: null,
      })
      return
    }
  }
  if (spec) {
    const pinned = resolveEncounterOrDungeon(catalog, spec.encounterId)
    if (!pinned) throw new Error(`参与会话遭遇 ${spec.encounterId} 不存在。`)
    action.expedition = createCombatSearchState(
      player,
      pinned,
      CombatExpeditionPhase.InitialSearch,
      catalog,
      action.completedRepeats,
      null,
      1,
      spec,
    )
    events.add({
      atTicks,
      code: 'combat.search.started',
      message: `参与搜寻：${pinned.name}。`,
      actionId: def.id,
      itemDeltas: null,
    })
    return
  }
  const encounter = resolveCombatEncounterForAction(
    player,
    def.id,
    action.completedRepeats,
    catalog,
  )
  action.expedition = createCombatSearchState(
    player,
    encounter,
    CombatExpeditionPhase.InitialSearch,
    catalog,
    action.completedRepeats,
  )
  events.add({
    atTicks,
    code: 'combat.search.started',
    message: `开始搜寻：${encounter.name}。`,
    actionId: def.id,
    itemDeltas: null,
  })
}

function advanceCombatSearchPhase(action: SimActionState, availableSeconds: number): number {
  const expedition = action.expedition
  if (!expedition) throw new Error('战斗搜寻状态缺失。')
  const remaining = Math.max(0, expedition.phaseDurationSeconds - expedition.phaseElapsedSeconds)
  const step = Math.min(availableSeconds, remaining)
  if (step <= 0 && remaining > 0 && !expedition.duelSeekFailed) {
    throw new Error('战斗搜寻阶段没有可推进的时间。')
  }
  action.expedition = {
    ...expedition,
    phaseElapsedSeconds: expedition.phaseElapsedSeconds + step,
  }
  action.progressSeconds = action.expedition.phaseElapsedSeconds
  return step
}

function resolveRespawnTargetIndex(
  spec: SimActionParticipationSpec,
  member: SimActionParticipationSpec['members'][number],
): number {
  if (
    member.respawnPolicy !== CombatRespawnPolicy.WaitTarget ||
    !member.respawnTargetPlayerId ||
    member.respawnTargetPlayerId.trim().length === 0
  ) {
    return -1
  }
  for (let i = 0; i < spec.members.length; i++) {
    if (spec.members[i].playerId === member.respawnTargetPlayerId) {
      return spec.members[i].playerId === member.playerId ? -1 : i
    }
  }
  return -1
}

function attachCombatStats(
  player: SimPlayerRuntime,
  battle: CombatEncounterState,
  spec: SimActionParticipationSpec | null,
  catalog: GameDataCatalog,
): void {
  const book = player.report?.combatStats ?? null
  battle.statsBook = book
  if (!book) return
  const selfIndex = battle.selfIndex
  for (let i = 0; i < battle.memberCount; i++) {
    book.register(
      i === selfIndex ? 'player' : `ally:${i}`,
      spec?.members[i].displayName ?? (i === selfIndex ? player.displayName : ''),
    )
  }
  for (let i = 0; i < battle.enemies.length; i++) {
    const defId = battle.enemies[i].definitionId
    if (defId) {
      const m = catalog.monsters.get(defId)
      book.register(`monster:${defId}`, m ? m.name : defId)
    }
  }
}

export function tryGetCombatSustainedSlot(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  index: number,
): {
  slot: (typeof player.state.autoUseSlots)[number]
  item: ItemDefinition
  consumable: ConsumableDefinition
} | null {
  const slot = player.state.autoUseSlots[index]
  if (
    !slot.enabled ||
    slot.itemId === null ||
    slot.group !== 'general' ||
    slot.actionType !== 'combat'
  ) {
    return null
  }
  const item = catalog.items.get(slot.itemId)
  if (
    !item ||
    !item.consumable ||
    !item.consumable.isContinuous ||
    !(item.consumable.durationSeconds > 0) ||
    item.consumable.durable ||
    !item.consumable.usableInBars.has('combat')
  ) {
    return null
  }
  return { slot, item, consumable: item.consumable }
}

export function hasDepletedCombatSustainedSlot(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  battle: CombatEncounterState,
  pendingBattleSeconds = 0,
): boolean {
  if (battle.outcome !== CombatOutcome.Running || !battle.player.isAlive) return false
  const pending = Math.max(0, pendingBattleSeconds)
  for (let index = 0; index < player.state.autoUseSlots.length; index++) {
    const match = tryGetCombatSustainedSlot(player, catalog, index)
    if (match && match.slot.remainingDurationSeconds - pending <= 1e-7) {
      return true
    }
  }
  return false
}

export function rechargeCombatSustainedSlots(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  wallet: AssetWallet | null,
  atUnix: number,
  battle: CombatEncounterState,
  deltas: Map<string, number>,
  events: SimEventTail,
): boolean {
  if (battle.outcome !== CombatOutcome.Running || !battle.player.isAlive) return false
  let recharged = false
  for (let index = 0; index < player.state.autoUseSlots.length; index++) {
    const match = tryGetCombatSustainedSlot(player, catalog, index)
    if (!match) continue
    const { slot, item, consumable } = match
    if (slot.remainingDurationSeconds > 0) continue

    const triggerList = resolveConsumableTriggers(
      item.id,
      consumable,
      player.state.consumableTriggers,
    )
    if (triggerList.length > 0) {
      let triggerTarget: CombatantState | null = null
      for (let i = 0; i < battle.enemies.length; i++) {
        const e = battle.enemies[i]
        if (
          e.isAlive &&
          (triggerTarget === null || e.effectiveThreat > triggerTarget.effectiveThreat)
        ) {
          triggerTarget = e
        }
      }
      if (
        !evaluateTriggers(
          triggerList,
          battle.player,
          triggerTarget,
          battle.playerAllies,
          battle.enemies,
          battle.elapsedSeconds,
          battle.outcome === CombatOutcome.Running,
        )
      ) {
        continue
      }
    }
    const available =
      (wallet ? wallet.get(item.id, '') : 0) + (deltas.get(`${item.id}\0`) ?? 0)
    if (available < 1) continue
    const saved = combatConsumableSaved(battle, battle.player, slot.slotIndex, item.id)
    if (!saved) {
      addAssetDeltaMap(deltas, item.id, -1)
      player.recordStats(atUnix, { lostItem: item.id, lostQuantity: 1 })
    }
    player.state.autoUseSlots[index] = {
      ...slot,
      remainingDurationSeconds: consumable.durationSeconds,
      consumableEffectPoints: battle.player.stats.consumableEffectPoints,
    }
    player.markDirty(PlayerSectionKind.Settings)
    events.add({
      atTicks: BigInt(Math.round(atUnix * 1000)) * TICKS_PER_MILLISECOND,
      code: 'auto-use.activated',
      message: `自动使用 ${item.name}，可生效 ${formatTrimmedFixed(consumable.durationSeconds, 6)} 秒。`,
      actionId: null,
      itemDeltas: saved ? null : { [item.id]: -1 },
    })
    recharged = true
  }
  return recharged
}

function injectCombatOnlyActiveBuffs(
  player: SimPlayerRuntime,
  unit: CombatantState,
  entryUnix: number,
  battleElapsedSeconds: number,
): void {
  const activeList = player.state.buffs
  for (let i = 0; i < activeList.length; i++) {
    const active = activeList[i]
    const remaining = active.expiresAtUnixSeconds - entryUnix
    if (remaining <= 0 || !active.effects || active.effects.length === 0) continue
    let combatOnly: BuffEffect[] | null = null
    for (let e = 0; e < active.effects.length; e++) {
      const effect = active.effects[e]
      if (BUFF_CHANNELS[effect.channel].outOfCombatPanel === BuffOutOfCombatPanel.None) {
        ;(combatOnly ??= []).push(effect)
      }
    }
    if (combatOnly === null) continue
    const proposedExpiresAt = Number.isFinite(remaining)
      ? battleElapsedSeconds + remaining
      : Number.POSITIVE_INFINITY
    let mergedExpiresAt = proposedExpiresAt
    for (let b = 0; b < unit.buffs.length; b++) {
      if (unit.buffs[b].buffId === active.buffId) {
        mergedExpiresAt = mergeBuffExpiry(unit.buffs[b].expiresAtSeconds, proposedExpiresAt)
        break
      }
    }
    unit.setBuff({
      buffId: active.buffId,
      expiresAtSeconds: mergedExpiresAt,
      stacks: active.stacks,
      name: active.name,
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: combatOnly,
      statRatios: null,
      sourceUnitId: null,
    })
  }
}

export function injectSustainedCombatBuffs(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  battle: CombatEncounterState,
): void {
  for (let index = 0; index < player.state.autoUseSlots.length; index++) {
    const match = tryGetCombatSustainedSlot(player, catalog, index)
    if (!match) continue
    const { slot, item } = match
    if (slot.remainingDurationSeconds <= 0) continue
    const rawItem = catalog.rawItems.get(item.id)
    const rawCons = rawItem?.consumable as Record<string, unknown> | undefined
    const rawBuffs = rawCons && Array.isArray(rawCons.buffs)
      ? (rawCons.buffs as Record<string, unknown>[])
      : null
    if (!rawBuffs) continue

    const baseTeamWide = item.subCategory === 'formation'
    for (const buff of rawBuffs) {
      const teamWide = baseTeamWide && buff.teamWide !== false
      const buffId = String(buff.buffId)
      const effects = parseConsumableEffects(buff, battle.player.stats.consumableEffectPoints, true)
      const name = typeof buff.name === 'string' ? buff.name : buffId
      for (let u = 0; u < battle.playerAllies.length; u++) {
        const unit = battle.playerAllies[u]
        if (!teamWide && unit !== battle.player) continue
        const expiresAtSeconds = battle.elapsedSeconds + slot.remainingDurationSeconds
        const existing = unit.buffs.find((current) => current.buffId === buffId)
        if (existing && existing.expiresAtSeconds >= expiresAtSeconds) continue
        unit.setBuff({
          buffId,
          expiresAtSeconds,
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

export function drainCombatSustainedSlots(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  seconds: number,
  atTicks: bigint,
  actionId: string,
  events: SimEventTail,
  preparing = false,
): PreparationRegen | undefined {
  if (seconds <= 0) return
  let regen: PreparationRegen | undefined
  for (let index = 0; index < player.state.autoUseSlots.length; index++) {
    const match = tryGetCombatSustainedSlot(player, catalog, index)
    if (!match) continue
    const { slot, item } = match
    if (slot.remainingDurationSeconds <= 0) continue
    let remaining = slot.remainingDurationSeconds - seconds
    if (preparing) {
      const buffs = recoveryBuffs(catalog, item.id, player.resolveAttributes(catalog).consumableEffectPoints)
      if (!buffs.length) continue
      // 同刻先回复再耗尽；早于窗口末端耗尽的效果不计入该跳。
      if (remaining >= -1e-7) {
        regen ??= new PreparationRegen()
        for (const buff of buffs) regen.add(buff.buffId, buff.effects)
      }
    }
    // 亚 tick（<= 1e-7s = 100ns）尾差无法被 tick 时钟推进，直接归零触发耗尽与续用，避免断档不续充。
    if (remaining <= 1e-7) remaining = 0
    player.state.autoUseSlots[index] = {
      ...slot,
      remainingDurationSeconds: remaining,
      consumableEffectPoints: remaining > 0 ? slot.consumableEffectPoints : 0,
    }
    player.markDirty(PlayerSectionKind.Settings)
    if (remaining > 0) continue
    events.add({
      atTicks,
      code: 'auto-use.depleted',
      message: `${item.name} 的持续时间已耗尽。`,
      actionId,
      itemDeltas: null,
    })
  }
  return regen
}

export function prepareCombatEntry(
  player: SimPlayerRuntime,
  action: SimActionState,
  encounter: CombatEncounterDefinition,
  completedSearch: SimCombatExpeditionState,
  catalog: GameDataCatalog,
  wallet: AssetWallet | null,
  entryAtTicks: bigint,
  events: SimEventTail,
): CombatEntryPreparation {
  const def = catalog.actions.get(action.actionId)
  if (!def) throw new Error(`未知行动: ${action.actionId}`)
  const spec = action.participation?.spec ?? null
  const dungeon = tryGetDungeon(completedSearch, catalog)
  const difficulty = spec ? spec.difficulty : action.difficulty
  if (dungeon && completedSearch.waveNumber === 1) {
    const dungeonDiff = clampDungeonDifficulty(difficulty)
    const energyCost = dungeonEnergyCost(dungeonDiff)
    events.add({
      atTicks: entryAtTicks,
      code: 'dungeon.started',
      message: `消耗 ${energyCost} 点体力，踏入 ${dungeon.name}（${dungeonDifficultyDisplayName(dungeonDiff)}）！`,
      actionId: def.id,
      itemDeltas: null,
    })
  }
  let wave: CombatMonsterDefinition[]
  if (encounter.trial) {
    wave = [catalog.monsters.get('tribulation.cloud-' + completedSearch.waveNumber)!]
  } else if (dungeon) {
    const maxPartyRealmLevel =
      spec && spec.members.length > 0
        ? Math.max(...spec.members.map((m) => m.realmLevel))
        : player.state.realmLevel
    const waveDef = dungeon.waves[completedSearch.waveNumber - 1]
    if (!waveDef) {
      throw new Error(`追忆副本 ${dungeon.id} 波次 ${completedSearch.waveNumber} 超出范围。`)
    }
    wave = waveDef.enemyIds.map((eid) =>
      resolveDungeonMonster(catalog, dungeon, eid, difficulty, maxPartyRealmLevel),
    )
  } else {
    wave = selectEncounterWave(
      encounter,
      catalog.monsters,
      completedSearch.seed,
      completedSearch.waveNumber,
    )
  }
  const weaken = dungeon ? 0 : player.state.nodeBuildingEffects.monsterWeakenRatio
  const soloStats = spec === null ? player.resolveAttributesForCombat(catalog) : null
  const trueFightPoints = trueFightBonusPoints(!player.isParticipationSessionContainer, soloStats)
  const enemyTemplates: CombatantTemplate[] = wave.map((monster) => {
    const stats = encounter.trial ? monster.stats : scaleWaveMonsterStats(monster.stats, difficulty, dungeon !== null, weaken, trueFightPoints)
    return {
      stats,
      skills: monster.skills,
      definitionId: monster.id,
      rank: monster.rank,
    }
  })
  const respawnSeconds = dungeon ? DUNGEON_IN_BATTLE_RESPAWN_SECONDS : inBattleRespawnSeconds(encounter)
  const wipeEndsBattle = dungeon !== null
  let battle: CombatEncounterState

  if (spec) {
    const selfIndex = completedSearch.selfIndex
    const allyTemplates: CombatantTemplate[] = spec.members.map((m) => ({
      stats: m.stats,
      skills: m.skills,
    }))
    battle = CombatEncounterState.createAllied(
      encounter.id,
      completedSearch.seed,
      allyTemplates,
      selfIndex,
      enemyTemplates,
      respawnSeconds,
      wipeEndsBattle,
    )
    const carried = completedSearch.allies
    const entryAtUnix = ticksToUnixSeconds(entryAtTicks)
    const sessionElapsed = Math.max(0, entryAtUnix - spec.startedAtUnixSeconds)

    for (let i = 0; i < spec.members.length; i++) {
      const member = spec.members[i]
      const unit = battle.playerAllies[i]
      unit.fabao = member.fabao && { ...member.fabao }
      unit.respawnPolicy = member.respawnPolicy
      unit.respawnTargetIndex = resolveRespawnTargetIndex(spec, member)
      if (i === selfIndex) {
        unit.hitpoints = clamp(player.state.hitpoints, 0, member.stats.maxHitpoints)
        unit.manapoints = clamp(player.state.manapoints, 0, member.stats.maxManapoints)
        applyCombatSkillsToCombatant(player.state.combatSkills, unit)
        applyCombatBuffsToCombatant(player.state.combatBuffCarry, unit, battle.elapsedSeconds)
      } else {
        const carry = findAllyCarry(carried, i)
        unit.hitpoints = clamp(
          carry?.state.hitpoints ?? member.initialHitpoints,
          0,
          member.stats.maxHitpoints,
        )
        unit.manapoints = clamp(
          carry?.state.manapoints ?? member.initialManapoints,
          0,
          member.stats.maxManapoints,
        )
        const cSkills = carry?.combatSkills ?? member.combatSkills
        if (cSkills) applyCombatSkillsToCombatant(cSkills, unit)
        const cBuffs = carry?.combatBuffs ?? member.combatBuffs
        if (cBuffs) applyCombatBuffsToCombatant(cBuffs, unit, battle.elapsedSeconds)
      }

      if (!unit.isAlive && respawnSeconds > 0) {
        const carryRemaining =
          i === selfIndex
            ? completedSearch.playerRespawnAtSeconds
            : findAllyCarry(carried, i)?.state.respawnAtSeconds ?? null
        if (carryRemaining !== null && carryRemaining <= 0) {
          unit.hitpoints = member.stats.maxHitpoints
          unit.syncDerivedStacks()
          unit.respawnAtSeconds = Number.POSITIVE_INFINITY
          unit.respawnDeadlineSeconds = Number.POSITIVE_INFINITY
          if (i === selfIndex) player.state.hitpoints = member.stats.maxHitpoints
        } else {
          unit.respawnAtSeconds =
            battle.elapsedSeconds +
            (carryRemaining !== null && carryRemaining > 0
              ? Math.min(carryRemaining, respawnSeconds)
              : respawnSeconds)
          unit.respawnDeadlineSeconds = battle.elapsedSeconds + respawnSeconds * 2
        }
      }

      const extBuffs = member.externalBuffs
      unit.externalBuffStacks = (buffId) => sumFrozenBuffStacks(extBuffs, buffId)

      if (member.sustainedBuffs) {
        for (const frozen of member.sustainedBuffs) {
          if (frozen.teamWide) continue
          const sustainedRemaining = frozen.remainingSeconds - (usesWallClock(frozen.effects) ? sessionElapsed : 0)
          if (sustainedRemaining <= 0) continue
          unit.setBuff({
            buffId: frozen.buffId,
            expiresAtSeconds: battle.elapsedSeconds + sustainedRemaining,
            stacks: frozen.stacks,
            name: frozen.name,
            resetOnWave: true,
            missingHitpointsPerStack: 0,
            effects: frozen.effects,
            statRatios: frozen.statRatios,
            sourceUnitId: null,
          })
        }
      }
    }

    for (let srcIdx = 0; srcIdx < spec.members.length; srcIdx++) {
      const sustained = spec.members[srcIdx].sustainedBuffs
      if (!sustained) continue
      for (const frozen of sustained) {
        if (!frozen.teamWide) continue
        const sustainedRemaining = frozen.remainingSeconds - (usesWallClock(frozen.effects) ? sessionElapsed : 0)
        if (sustainedRemaining <= 0) continue
        for (let unitIdx = 0; unitIdx < battle.playerAllies.length; unitIdx++) {
          battle.playerAllies[unitIdx].setBuff({
            buffId: frozen.buffId,
            expiresAtSeconds: battle.elapsedSeconds + sustainedRemaining,
            stacks: frozen.stacks,
            name: frozen.name,
            resetOnWave: true,
            missingHitpointsPerStack: 0,
            effects: frozen.effects,
            statRatios: frozen.statRatios,
            sourceUnitId: null,
          })
        }
      }
    }
  } else {
    const activeBuffs = player.state.buffs
    const playerSkills = buildSkillSlotsFromAbilitySlots(
      player.state.abilitySlots,
      catalog.abilities,
      player.state.abilityTriggers,
      soloStats!.traits,
    )
    battle = CombatEncounterState.create(
      encounter.id,
      completedSearch.seed,
      {
        stats: soloStats!,
        skills: playerSkills,
      },
      enemyTemplates,
      respawnSeconds,
      wipeEndsBattle,
    )
    battle.player.hitpoints = clamp(player.state.hitpoints, 0, player.state.maxHitpoints)
    battle.player.manapoints = clamp(player.state.manapoints, 0, player.state.maxManapoints)
    const entryUnix = ticksToUnixSeconds(entryAtTicks)
    battle.player.externalBuffStacks = (buffId) =>
      sumUnmergedActiveBuffStacks(battle.player.buffs, activeBuffs, buffId, entryUnix + battle.elapsedSeconds)
    applyCombatSkillsToCombatant(player.state.combatSkills, battle.player)
    applyCombatBuffsToCombatant(player.state.combatBuffCarry.filter(b => !isSoloActionCarry(b.buffId)),
      battle.player, battle.elapsedSeconds)
    if (completedSearch.soloConversionCarry)
      applyCombatBuffsToCombatant(completedSearch.soloConversionCarry, battle.player, battle.elapsedSeconds)
    injectCombatOnlyActiveBuffs(player, battle.player, entryUnix, battle.elapsedSeconds)
  }

  if (dungeon) {
    battle.maxBattleSeconds = DUNGEON_WAVE_TIMEOUT_SECONDS
  }
  for (let i = 0; i < wave.length; i++) {
    battle.enemies[i].definitionId = wave[i].id
  }
  attachCombatStats(player, battle, spec, catalog)

  const assetDeltas = new Map<string, number>()
  const waveNames = wave.map((m) => m.name).join('、')
  const preEntryHp = spec === null ? battle.player.hitpoints : null
  const preEntryMp = spec === null ? battle.player.manapoints : null

  if (battle.player.hitpoints <= 0 && spec === null) {
    action.status = ActionQueueStatus.Blocked
    action.expedition = completedSearch
    events.add({
      atTicks: entryAtTicks,
      code: 'combat.downed',
      message: `气血衰竭，无法迎战：${waveNames}。`,
      actionId: def.id,
      itemDeltas: null,
    })
    if (
      player.state.loopEnabled &&
      player.actions.length > 1 &&
      !player.actions.every(a => a.status === ActionQueueStatus.Blocked)
    ) {
      rotateSoloActionToTail(player, action)
    }
    return { battle: null, state: completedSearch, assetDeltas, blocked: true }
  }

  if (battle.player.hitpoints <= 0 && spec !== null && respawnSeconds > 0) {
    const carryRemaining = completedSearch.playerRespawnAtSeconds
    if (carryRemaining !== null && carryRemaining <= 0) {
      battle.player.hitpoints = player.state.maxHitpoints
      battle.player.syncDerivedStacks()
      battle.player.respawnAtSeconds = Number.POSITIVE_INFINITY
      battle.player.respawnDeadlineSeconds = Number.POSITIVE_INFINITY
      player.state.hitpoints = player.state.maxHitpoints
    } else {
      battle.player.respawnAtSeconds =
        battle.elapsedSeconds +
        (carryRemaining !== null && carryRemaining > 0
          ? Math.min(carryRemaining, respawnSeconds)
          : respawnSeconds)
      battle.player.respawnDeadlineSeconds = battle.elapsedSeconds + respawnSeconds * 2
      events.add({
        atTicks: entryAtTicks,
        code: 'combat.downed',
        message: `你以倒地状态随队迎战：${waveNames}。`,
        actionId: def.id,
        itemDeltas: null,
      })
    }
  }

  const atUnix = ticksToUnixSeconds(entryAtTicks)
  if (spec === null) {
    rechargeCombatSustainedSlots(player, catalog, wallet, atUnix, battle, assetDeltas, events)
    injectSustainedCombatBuffs(player, catalog, battle)
  }
  if (encounter.trial) {
    new TrialBattle(battle, encounter.trial.pathId, completedSearch.waveNumber,
      catalog.expectedAttributes.at(player.state.realmLevel).hp)
    const stacks = encounter.trial.failureStacks
    if (stacks > 0) battle.player.setBuff(trialBuff('buff.jindan.lijie', '历劫', stacks, [
      { channel: BuffEffectChannel.DamageBonusPoints, value: JINDAN_FAILURE_POINTS_PER_STACK },
      { channel: BuffEffectChannel.DamageAbsorptionPoints, value: JINDAN_FAILURE_POINTS_PER_STACK },
    ]))
  }
  battle.player.fabao = player.state.fabao
  battle.initializeTraitListeners()
  decideInitialActions(battle)
  if (spec === null) {
    player.state.hitpoints = battle.player.hitpoints
    player.state.manapoints = battle.player.manapoints
    player.state.combatSkills = combatSkillsFromCombatant(battle.player, battle.elapsedSeconds)
    player.markDirty(PlayerSectionKind.Combat)
  }
  const combatState = captureCombatState(battle, {
    ...completedSearch,
    phase: CombatExpeditionPhase.Combat,
    phaseElapsedSeconds: 0,
    phaseDurationSeconds: 0,
    outcome: CombatOutcome.Running,
    duelSeekFailed: false,
    playerWaveAbilities: spec === null ? captureWaveAbilities(player.state) : null,
    recentEvents: null,
    entryPreCombatHitpoints: preEntryHp,
    entryPreCombatManapoints: preEntryMp,
  })
  delete combatState.soloConversionCarry
  action.progressSeconds = 0
  action.expedition = combatState
  player.recordStats(atUnix, { encounters: 1 })
  events.add({
    atTicks: entryAtTicks,
    code: 'combat.started',
    message: encounter.trial ? '第 ' + completedSearch.waveNumber + ' 重天劫：' + waveNames : dungeon
      ? `追忆第 ${completedSearch.waveNumber}/${dungeon.totalWaves} 波：遭遇 ${waveNames}。`
      : `遭遇妖兽：${waveNames}。`,
    actionId: def.id,
    itemDeltas: null,
  })
  return { battle, state: combatState, assetDeltas, blocked: false }
}

export function restoreCombatBattle(
  player: SimPlayerRuntime,
  action: SimActionState,
  encounter: CombatEncounterDefinition,
  catalog: GameDataCatalog,
): CombatEncounterState {
  const expedition = action.expedition!
  const waveEnemies = expedition.enemies!
  const dungeon = tryGetDungeon(expedition, catalog)
  const weaken = dungeon ? 0 : player.state.nodeBuildingEffects.monsterWeakenRatio
  const spec = action.participation?.spec ?? null
  const difficulty = spec ? spec.difficulty : action.difficulty
  const trueFightPoints = trueFightBonusPoints(
    spec === null && !player.isParticipationSessionContainer, expedition.playerState,
  )
  const restoreMaxRealmLevel =
    spec && spec.members.length > 0
      ? Math.max(...spec.members.map((m) => m.realmLevel))
      : player.state.realmLevel
  const templates: CombatantTemplate[] = waveEnemies.map((enemy) => {
    const monster = dungeon
      ? resolveDungeonMonster(catalog, dungeon, enemy.enemyId, difficulty, restoreMaxRealmLevel)
      : catalog.monsters.get(enemy.enemyId)!
    const stats = encounter.trial ? monster.stats : scaleWaveMonsterStats(monster.stats, difficulty, dungeon !== null, weaken, trueFightPoints)
    return {
      stats,
      skills: monster.skills,
      definitionId: monster.id,
      rank: monster.rank,
    }
  })
  const respawnSeconds = dungeon ? DUNGEON_IN_BATTLE_RESPAWN_SECONDS : inBattleRespawnSeconds(encounter)
  const wipeEndsBattle = dungeon !== null

  const selfSnapshot: CombatantSnapshot = expedition.playerState ?? {
    hitpoints: expedition.playerHitpoints,
    manapoints: expedition.playerManapoints,
    nextAttackAtSeconds: expedition.playerNextAttackAtSeconds,
    attackCount: expedition.playerAttackCount,
    threat: expedition.playerThreat,
    pendingSkillIndex: -1,
    threatBonusPoints: 0,
    bonusAbsorptionPoints: 0,
    skillCooldownUntil: null,
    skillCastCount: 0,
    buffs: null,
    respawnAtSeconds: null,
    respawnPolicy: CombatRespawnPolicy.Immediate,
    respawnTargetIndex: -1,
    respawnDeadlineSeconds: null,
    respawnWaitingUntilSeconds: null,
    traits: [],
    traitLevels: null,
  }

  let battleState: CombatEncounterState
  if (spec) {
    const selfIndex = expedition.selfIndex
    const allyTemplates: CombatantTemplate[] = new Array(spec.members.length)
    const allySnapshots: CombatantSnapshot[] = new Array(spec.members.length)
    let allyAttacks = 0
    for (let i = 0; i < spec.members.length; i++) {
      allyTemplates[i] = { stats: spec.members[i].stats, skills: spec.members[i].skills }
      let snap =
        i === selfIndex
          ? { ...selfSnapshot, respawnAtSeconds: expedition.playerRespawnAtSeconds }
          : findAllyCarry(expedition.allies, i)?.state ?? null
      if (!snap) throw new Error(`组队远征缺少成员 ${i} 的战斗快照。`)
      if (snap.hitpoints > 0) {
        snap = { ...snap, respawnAtSeconds: null }
      } else if (
        snap.respawnAtSeconds !== null &&
        snap.respawnAtSeconds < expedition.battleElapsedSeconds
      ) {
        snap = { ...snap, respawnAtSeconds: expedition.battleElapsedSeconds }
      }
      allySnapshots[i] = snap
      allyAttacks += snap.attackCount
    }
    let enemyAttacks = 0
    const enemySnaps: CombatantSnapshot[] = new Array(waveEnemies.length)
    for (let i = 0; i < waveEnemies.length; i++) {
      enemySnaps[i] = waveEnemies[i].state
      enemyAttacks += waveEnemies[i].state.attackCount
    }
    battleState = CombatEncounterState.restoreAllied(
      encounter.id,
      expedition.seed,
      allyTemplates,
      allySnapshots,
      selfIndex,
      templates,
      enemySnaps,
      expedition.battleElapsedSeconds,
      expedition.outcome,
      allyAttacks + enemyAttacks,
      respawnSeconds,
      wipeEndsBattle,
    )
    for (let i = 0; i < spec.members.length; i++) {
      const extBuffs = spec.members[i].externalBuffs
      battleState.playerAllies[i].externalBuffStacks = (buffId) =>
        sumFrozenBuffStacks(extBuffs, buffId)
    }
  } else {
    let enemyAttacks = 0
    const enemySnaps: CombatantSnapshot[] = new Array(waveEnemies.length)
    for (let i = 0; i < waveEnemies.length; i++) {
      enemySnaps[i] = waveEnemies[i].state
      enemyAttacks += waveEnemies[i].state.attackCount
    }
    const playerTemplate: CombatantTemplate = {
      stats: player.resolveAttributesForCombat(catalog, selfSnapshot.traits, selfSnapshot.traitLevels),
      skills: resolveSoloWaveSkills(player, catalog, expedition.playerWaveAbilities, selfSnapshot.traits),
    }
    battleState = CombatEncounterState.restore(
      encounter.id,
      expedition.seed,
      playerTemplate,
      selfSnapshot,
      templates,
      enemySnaps,
      expedition.battleElapsedSeconds,
      expedition.outcome,
      expedition.playerAttackCount + enemyAttacks,
      respawnSeconds,
      expedition.playerRespawnAtSeconds ?? Number.POSITIVE_INFINITY,
      wipeEndsBattle,
    )
    const activeBuffs = player.state.buffs
    battleState.player.externalBuffStacks = (buffId) =>
      sumUnmergedActiveBuffStacks(battleState.player.buffs, activeBuffs, buffId)
  }

  if (dungeon) {
    battleState.maxBattleSeconds = DUNGEON_WAVE_TIMEOUT_SECONDS
  }
  for (let i = 0; i < waveEnemies.length; i++) {
    battleState.enemies[i].definitionId = waveEnemies[i].enemyId
  }
  battleState.player.fabao = player.state.fabao
  attachCombatStats(player, battleState, spec, catalog)
  return battleState
}

export function advanceCombatPreparationCore(
  player: SimPlayerRuntime,
  action: SimActionState,
  catalog: GameDataCatalog,
  wallet: AssetWallet | null,
  fromTicks: bigint,
  targetTicks: bigint,
  stateRef: {
    remainingSeconds: number
    idleSkillChanged: boolean
    preparationRegen?: PreparationRegen
  },
  deltas: Map<string, number>,
  events: SimEventTail,
): CombatEncounterState | null {
  const def = catalog.actions.get(action.actionId)
  if (!def) throw new Error(`未知行动: ${action.actionId}`)
  const totalSec = ticksDiffSeconds(fromTicks, targetTicks)
  let expedition = action.expedition
  let encounter: CombatEncounterDefinition
  if (expedition === null) {
    initializeCombatAction(
      player,
      action,
      catalog,
      addSecondsExactTicks(fromTicks, totalSec - stateRef.remainingSeconds),
      events,
    )
    expedition = action.expedition!
    encounter = resolveEncounterOrDungeon(catalog, expedition.encounterId)!
  } else {
    const found = resolveEncounterOrDungeon(catalog, expedition.encounterId)
    if (!found) throw new Error(`远征状态引用的遭遇或追忆副本 ${expedition.encounterId} 不存在。`)
    encounter = found
  }

  function advancePreparationClock(step: number) {
    stateRef.remainingSeconds -= step
    if (!action.participation && step > 0) {
      const end = addSecondsExactTicks(fromTicks, totalSec - stateRef.remainingSeconds)
      stateRef.preparationRegen = drainCombatSustainedSlots(player, catalog, step, end, action.actionId, events, true)
    }
  }
  if (expedition.phase === CombatExpeditionPhase.Respawning) {
    const phaseRemaining = Math.max(0, expedition.phaseDurationSeconds - expedition.phaseElapsedSeconds)
    const step = Math.min(stateRef.remainingSeconds, phaseRemaining)
    advancePreparationClock(step)
    expedition = {
      ...expedition,
      phaseElapsedSeconds: expedition.phaseElapsedSeconds + step,
    }
    action.expedition = expedition
    action.progressSeconds = expedition.phaseElapsedSeconds
    if (action.progressSeconds + 1e-9 < expedition.phaseDurationSeconds) {
      if (step > 0 && advanceIdleSkillResources(player, step)) {
        stateRef.idleSkillChanged = true
      }
      return null
    }
    const respawnSpec = action.participation?.spec ?? null
    const respawnMember =
      respawnSpec && expedition.selfIndex < respawnSpec.members.length
        ? respawnSpec.members[expedition.selfIndex]
        : null
    player.state.hitpoints = respawnMember
      ? respawnMember.stats.maxHitpoints
      : player.state.maxHitpoints
    player.state.manapoints = respawnMember
      ? respawnMember.stats.maxManapoints
      : player.state.maxManapoints
    player.state.combatSkills = createEmptyCombatSkillState()
    player.state.talismanCooldowns = {}
    for (let i = 0; i < player.state.autoUseSlots.length; i++) {
      player.state.autoUseSlots[i] = {
        ...player.state.autoUseSlots[i],
        cooldownUntilUnixSeconds: 0,
      }
    }
    player.markDirty(PlayerSectionKind.Settings)
    player.markDirty(PlayerSectionKind.Combat)
    action.expedition = createCombatSearchState(
      player,
      encounter,
      CombatExpeditionPhase.Search,
      catalog,
      action.completedRepeats,
      nextSeed(expedition.seed),
      1,
      respawnSpec,
      respawnSpec
        ? resetAllyCarry(respawnSpec, expedition.selfIndex, expedition.allies)
        : null,
      expedition.soloConversionCarry,
    )
    action.progressSeconds = 0
    player.addCombatEvent(
      events,
      fromTicks,
      targetTicks,
      stateRef.remainingSeconds,
      'combat.respawned',
      '复活完成，气血与灵力恢复。',
      def.id,
    )
    return null
  }

  if (
    expedition.phase === CombatExpeditionPhase.InitialSearch ||
    expedition.phase === CombatExpeditionPhase.Search
  ) {
    const step = advanceCombatSearchPhase(action, stateRef.remainingSeconds)
    advancePreparationClock(step)
    if (step > 0 && advanceIdleSkillResources(player, step)) {
      stateRef.idleSkillChanged = true
    }
    const updated = action.expedition!
    if (updated.phaseElapsedSeconds + 1e-9 < updated.phaseDurationSeconds) return null

    const entryAtTicks = addSecondsExactTicks(fromTicks, totalSec - stateRef.remainingSeconds)
    const preparation = prepareCombatEntry(
      player,
      action,
      encounter,
      updated,
      catalog,
      wallet,
      entryAtTicks,
      events,
    )
    for (const [k, v] of preparation.assetDeltas) {
      deltas.set(k, (deltas.get(k) ?? 0) + v)
    }
    return preparation.battle
  }

  throw new Error(`战斗准备不能推进相位 ${expedition.phase}。`)
}

function abilityDisplayName(catalog: GameDataCatalog, abilityId: string): string {
  const ab = catalog.abilities.get(abilityId)
  if (ab && typeof ab.name === 'string' && ab.name.length > 0) return ab.name
  if (ab) return abilityId
  const tr = ALL_TRAITS.get(abilityId)
  if (tr) return tr.name
  const it = catalog.items.get(abilityId)
  if (it) return it.name
  const eq = catalog.rawEquipments.get(abilityId)
  if (eq && typeof eq.name === 'string' && eq.name.length > 0) return eq.name
  if (abilityId === 'buff.cantian-jueyi') return '参天决意'
  if (abilityId === 'buff.jieyun-decay') return '劫气消散'
  if (abilityId === 'buff.kurong-jieqi') return '枯荣劫气'
  if (abilityId === 'buff.changsheng-return') return '长生返元'
  if (abilityId === 'jindan.changsheng') return '长生劫'
  if (abilityId === 'buff.yehuo') return '业火'
  return abilityId
}

function formatCombatantLabel(
  combatantId: string,
  waveEnemies: readonly ExpeditionEnemyState[],
  spec: SimActionParticipationSpec | null,
  catalog: GameDataCatalog,
): string {
  if (combatantId === 'player') return '你'
  if (combatantId.startsWith('summon:')) return summonName(combatantId)
  if (combatantId.startsWith('ally:')) {
    const idx = Number.parseInt(combatantId.slice(5), 10)
    if (spec && Number.isInteger(idx) && idx >= 0 && idx < spec.members.length) {
      return spec.members[idx].displayName
    }
  }
  if (combatantId.startsWith('enemy:')) {
    const idx = Number.parseInt(combatantId.slice(6), 10)
    if (Number.isInteger(idx) && idx >= 0 && idx < waveEnemies.length) {
      const defId = waveEnemies[idx].enemyId
      const name = catalog.monsters.get(defId)?.name ?? defId
      return `{{enemy:${defId}|${name}}}`
    }
  }
  return combatantId
}

function formatWaveMonsterNames(
  waveEnemies: readonly ExpeditionEnemyState[],
  catalog: GameDataCatalog,
): string {
  if (waveEnemies.length === 1) {
    const id = waveEnemies[0].enemyId
    return catalog.monsters.get(id)?.name ?? id
  }
  return waveEnemies.map((e) => catalog.monsters.get(e.enemyId)?.name ?? e.enemyId).join('、')
}

function appendCastClause(
  clauses: string[],
  targetLabel: string,
  hit: boolean,
  damage: number,
  healing: number,
  critical: boolean,
  broken: boolean,
  parried: boolean,
): void {
  if (!hit) {
    clauses.push(`被${targetLabel} {{mechanic:dodge|闪避}}`)
    return
  }
  if (damage > 0) {
    let mechanics = ''
    if (broken) mechanics += ' {{mechanic:break|破招}}'
    if (parried) mechanics += ' {{mechanic:parry|化解}}'
    if (critical) mechanics += ' {{mechanic:crit|暴击}}'
    clauses.push(`对${targetLabel}造成 ${formatTrimmedFixed(damage, 2)} 点伤害${mechanics}`)
  }
  if (healing > 0) {
    const critSuffix = critical ? ' {{mechanic:crit|暴击}}' : ''
    clauses.push(`为${targetLabel}回复 ${formatTrimmedFixed(healing, 2)} 点气血${critSuffix}`)
  }
}

function buildCastMessage(
  attackerLabel: string,
  abilityId: string,
  catalog: GameDataCatalog,
  clauses: string[],
  abilityNameOverride?: string | null,
): string {
  const displayName =
    abilityNameOverride && abilityNameOverride.trim().length > 0
      ? abilityNameOverride
      : abilityDisplayName(catalog, abilityId)
  const prefix = ALL_TRAITS.has(abilityId)
    ? `${attackerLabel}触发 ${abilityDisplayName(catalog, abilityId)}`
    : !catalog.abilities.has(abilityId) && catalog.items.has(abilityId)
      ? `${attackerLabel}施放 {{item:${abilityId}|${displayName}}}`
      : !catalog.abilities.has(abilityId) && catalog.rawEquipments.has(abilityId)
        ? `${attackerLabel}触发 {{item:${abilityId}|${displayName}}}`
        : !catalog.abilities.has(abilityId) && catalog.triggerBuffIds.has(abilityId)
          ? `${attackerLabel}触发 {{buff:${abilityId}|${displayName}}}`
          : `${attackerLabel}施放 {{ability:${abilityId}|${displayName}}}`
  if (clauses.length === 0) {
    return `${prefix}。`
  }
  if (clauses.length === 1) {
    return `${prefix}，${clauses[0]}。`
  }
  return `${prefix}，\n${clauses.join('\n')}。`
}

interface DownedMark {
  at: number
  memberIndex: number
  respawn: boolean
}

function rollDropAssignment(spec: SimActionParticipationSpec, seed: bigint): number {
  const roll = Number(BigInt.asUintN(64, nextSeed(seed)) % 1_000_000n) / 1_000_000
  let total = 0
  for (let i = 0; i < spec.members.length; i++) {
    total += spec.assignmentWeights[i]
  }
  if (total <= 1e-12) {
    return Math.min(spec.members.length - 1, Math.floor(roll * spec.members.length))
  }
  const threshold = roll * total
  let cumulative = 0
  for (let i = 0; i < spec.members.length; i++) {
    cumulative += spec.assignmentWeights[i]
    if (threshold < cumulative) return i
  }
  return spec.members.length - 1
}

function distributeRootExp(
  player: SimPlayerRuntime,
  amount: number,
  catalog: GameDataCatalog,
  atUnixSeconds: number,
): void {
  let internalAbility = null
  let level = 1
  if (player.state.abilitySlots.length > 0) {
    const slot0 = player.state.abilitySlots[0]
    if (slot0.abilityId) {
      const ab = catalog.abilities.get(slot0.abilityId)
      if (ab && ab.discipline === 'internal') {
        internalAbility = ab
        level = Math.max(1, slot0.level)
        const exp = player.state.abilityExperiences[slot0.abilityId] ?? 0
        if (exp > 0) {
          level = Math.max(level, abilityLevelForExp(exp))
        }
      }
    }
  }
  if (!internalAbility) {
    for (const aspect of CORE_ASPECT_KINDS) {
      player.grantRootExperience(aspect, amount, catalog, atUnixSeconds)
    }
    return
  }

  let effPerLevel =
    typeof internalAbility.rootExpEfficiencyPerLevel === 'number'
      ? internalAbility.rootExpEfficiencyPerLevel
      : 0
  if (effPerLevel <= 0) effPerLevel = 0.02
  const eff = Math.max(0, 1.0 + effPerLevel * (Math.max(1, level) - 1))

  if (
    internalAbility.rootExpMultipliers &&
    typeof internalAbility.rootExpMultipliers === 'object'
  ) {
    const mults = internalAbility.rootExpMultipliers
    for (const aspect of CORE_ASPECT_KINDS) {
      const key = aspect.toLowerCase()
      const mVal = mults[key]
      const mult = typeof mVal === 'number' && Number.isFinite(mVal) ? mVal : 1.0
      const share = amount * mult * eff
      if (share > 0) {
        player.grantRootExperience(aspect, share, catalog, atUnixSeconds)
      }
    }
    return
  }

  const rootAttr =
    typeof internalAbility.rootAttribute === 'string'
      ? internalAbility.rootAttribute.toLowerCase()
      : null
  const matched = CORE_ASPECT_KINDS.find((a) => a.toLowerCase() === rootAttr)
  const targets = matched ? [matched] : CORE_ASPECT_KINDS
  for (const aspect of targets) {
    player.grantRootExperience(aspect, amount * eff, catalog, atUnixSeconds)
  }
}

// 与服务端 WildExperienceRatioFor 一致，仅用于野外讨伐，按参战人数从 1 人起排列。
const WILD_EXPERIENCE_RATIOS = [1, 0.8, 0.7, 0.65, 0.6] as const

function applyCombatRewards(
  player: SimPlayerRuntime,
  monster: CombatMonsterDefinition,
  seed: bigint,
  pvpEnabled: boolean,
  killAtUnixSeconds: number,
  catalog: GameDataCatalog,
  deltas: Map<string, number>,
  spec: SimActionParticipationSpec | null,
  selfIndex: number,
  difficulty: number,
  trueFightPoints: number,
): void {
  const attributes =
    monster.experience > 0 || spec === null ? player.resolveAttributes(catalog) : null
  if (monster.experience > 0) {
    const diffExpMult = difficultyExperienceMultiplier(difficulty)
    const ratio = spec === null ? 1 : WILD_EXPERIENCE_RATIOS[spec.members.length - 1] * (1 - spec.levelMaluses[selfIndex])
    const experience = monster.experience * ratio * diffExpMult
    const rawExp = experience
    const cultivationBonus =
      attributes!.cultivationExpBonusPoints + attributes!.combatExpBonusPoints + trueFightPoints
    const cultivationExp =
      cultivationBonus !== 0
        ? Math.max(0, experience * (1 + cultivationBonus / 100))
        : experience
    const expCap = resolveExpCapWithLinggen(player.state, catalog)
    const creditedExp = player.creditExperience(cultivationExp, expCap, experience)
    player.recordStats(killAtUnixSeconds, {
      experience: creditedExp,
      foundation: cultivationExp - creditedExp,
      combatExperience: experience,
      cultivationExperience: cultivationExp,
    })
    distributeRootExp(player, rawExp, catalog, killAtUnixSeconds)
  }

  const baseDropBonus = spec
    ? 1 + spec.totalDropBonusPoints / 100
    : Math.max(0, 1 + attributes!.dropBonusPoints / 100)
  const dropBonus = pvpEnabled
    ? baseDropBonus *
      percentMultiplier(catalog.duel.dropChanceBonusPercent, PercentCurveMode.Linear)
    : baseDropBonus
  const diffDropRateMult = difficultyDropRateMultiplier(difficulty)
  const diffDropQtyMult = difficultyDropQuantityMultiplier(difficulty)

  for (const drop of monster.dropTable) {
    if (!drop.itemId || drop.minQuantity <= 0 || drop.maxQuantity < drop.minQuantity || drop.dropChance <= 0) {
      continue
    }
    const roll = Number(BigInt.asUintN(64, nextSeed(seed)) % 1_000_000n) / 1_000_000
    const quantityRoll =
      Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DROP_QUANTITY_CHANNEL_SALT))) % 1_000_000n) /
      1_000_000
    seed = nextSeed(seed)

    let effectiveDropChance = drop.dropChance
    let minQty = drop.minQuantity
    let maxQty = drop.maxQuantity
    if (drop.dropChance >= 1.0 - 1e-9) {
      minQty = Math.ceil(minQty * diffDropQtyMult)
      maxQty = Math.ceil(maxQty * diffDropQtyMult)
      if (maxQty < minQty) maxQty = minQty
    } else {
      effectiveDropChance = effectiveDropChance * diffDropRateMult
    }

    if (roll > Math.min(1, effectiveDropChance * dropBonus)) continue
    let quantity = Math.floor(minQty + (maxQty - minQty + 1) * quantityRoll)
    quantity = clamp(quantity, minQty, maxQty)
    if (
      spec !== null &&
      rollDropAssignment(spec, BigInt.asIntN(64, seed ^ DROP_ASSIGNMENT_CHANNEL_SALT)) !==
        selfIndex
    ) {
      continue
    }

    addAssetDeltaMap(deltas, drop.itemId, quantity)
    player.recordStats(killAtUnixSeconds, { gainedItem: drop.itemId, gainedQuantity: quantity })
  }

  const rareDropChance = calculateStorageBagDropChance(monster.level, monster.rank)
  if (rareDropChance > 0) {
    const rareRoll =
      Number(
        BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ UNIVERSAL_RARE_DROP_ROLL_SALT))) %
          1_000_000n,
      ) / 1_000_000
    const effectiveRareChance = rareDropChance * diffDropRateMult
    if (rareRoll <= Math.min(1, effectiveRareChance * dropBonus)) {
      const bagItemId = BROKEN_STORAGE_BAG_ITEM_ID
      const bagQty = 1.0
      if (
        spec === null ||
        rollDropAssignment(
          spec,
          BigInt.asIntN(64, seed ^ UNIVERSAL_RARE_DROP_ASSIGNMENT_SALT),
        ) === selfIndex
      ) {
        addAssetDeltaMap(deltas, bagItemId, bagQty)
        player.recordStats(killAtUnixSeconds, { gainedItem: bagItemId, gainedQuantity: bagQty })
      }
    }
  }
}

function creditDungeonExperience(
  player: SimPlayerRuntime,
  attributes: ReturnType<SimPlayerRuntime['resolveAttributes']>,
  experience: number,
  atUnixSeconds: number,
  catalog: GameDataCatalog,
  trueFightPoints = 0,
): void {
  if (experience <= 0) return
  const cultivationBonus = attributes.cultivationExpBonusPoints + attributes.combatExpBonusPoints + trueFightPoints
  const cultivationExp =
    cultivationBonus !== 0
      ? Math.max(0, experience * (1 + cultivationBonus / 100))
      : experience
  const expCap = resolveExpCapWithLinggen(player.state, catalog)
  const creditedExp = player.creditExperience(cultivationExp, expCap, experience)
  player.recordStats(atUnixSeconds, {
    experience: creditedExp,
    foundation: cultivationExp - creditedExp,
    combatExperience: experience,
    cultivationExperience: cultivationExp,
  })
  distributeRootExp(player, experience, catalog, atUnixSeconds)
}

function applyDungeonMonsterRewards(
  player: SimPlayerRuntime,
  monster: CombatMonsterDefinition,
  seed: bigint,
  killAtUnixSeconds: number,
  catalog: GameDataCatalog,
  deltas: Map<string, number>,
  spec: SimActionParticipationSpec | null,
  selfIndex: number,
  difficulty: number,
  trueFightPoints: number,
): void {
  const attributes = player.resolveAttributes(catalog)
  const totalMult = dungeonTotalRewardMultiplier(difficulty)
  const levelMalus = spec !== null ? spec.levelMaluses[selfIndex] : 0
  if (monster.experience > 0) {
    const experience = monster.experience * totalMult * (1.0 - levelMalus)
    creditDungeonExperience(player, attributes, experience, killAtUnixSeconds, catalog, trueFightPoints)
  }

  const dropBonus = Math.max(
    0,
    1 + (spec !== null ? spec.members[selfIndex].dropBonusPoints : attributes.dropBonusPoints) / 100,
  )
  const rareRateMult = dungeonRareDropRateMultiplier(difficulty)
  for (const drop of monster.dropTable) {
    if (!drop.itemId || drop.minQuantity <= 0 || drop.maxQuantity < drop.minQuantity || drop.dropChance <= 0) {
      continue
    }
    const roll = Number(BigInt.asUintN(64, nextSeed(seed)) % 1_000_000n) / 1_000_000
    const quantityRoll =
      Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DROP_QUANTITY_CHANNEL_SALT))) % 1_000_000n) /
      1_000_000
    seed = nextSeed(seed)

    if (drop.dropChance >= 1.0 - 1e-9) {
      const baseQty = clamp(
        Math.floor(drop.minQuantity + (drop.maxQuantity - drop.minQuantity + 1) * quantityRoll),
        drop.minQuantity,
        drop.maxQuantity,
      )
      const scaled = baseQty * totalMult
      const floorQty = Math.floor(scaled)
      const frac = scaled - floorQty
      const extraRoll =
        Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DUNGEON_RARE_ROLL_SALT))) % 1_000_000n) /
        1_000_000
      const quantity = floorQty + (extraRoll < frac ? 1.0 : 0.0)
      if (quantity <= 0) continue
      addAssetDeltaMap(deltas, drop.itemId, quantity)
      player.recordStats(killAtUnixSeconds, { gainedItem: drop.itemId, gainedQuantity: quantity })
    } else {
      const effectiveChance = Math.min(1.0, drop.dropChance * rareRateMult * dropBonus)
      if (roll > effectiveChance) continue
      const quantity = clamp(
        Math.floor(drop.minQuantity + (drop.maxQuantity - drop.minQuantity + 1) * quantityRoll),
        drop.minQuantity,
        drop.maxQuantity,
      )
      addAssetDeltaMap(deltas, drop.itemId, quantity)
      player.recordStats(killAtUnixSeconds, { gainedItem: drop.itemId, gainedQuantity: quantity })
    }
  }
}

function applyDungeonClearRewards(
  player: SimPlayerRuntime,
  dungeon: DungeonDefinition,
  difficulty: number,
  maxPartyRealmLevel: number,
  seed: bigint,
  clearAtUnixSeconds: number,
  catalog: GameDataCatalog,
  deltas: Map<string, number>,
  spec: SimActionParticipationSpec | null,
  selfIndex: number,
): void {
  const attributes = player.resolveAttributes(catalog)
  const totalMult = dungeonTotalRewardMultiplier(difficulty)
  const levelMalus = spec !== null ? spec.levelMaluses[selfIndex] : 0
  const baseRewards = resolveDungeonClearRewards(catalog, dungeon, difficulty, maxPartyRealmLevel)

  if (baseRewards.experience > 0) {
    const clearExp = baseRewards.experience * totalMult * (1.0 - levelMalus)
    creditDungeonExperience(player, attributes, clearExp, clearAtUnixSeconds, catalog)
  }

  if (baseRewards.spiritStones > 0) {
    const stones = roundToEven(baseRewards.spiritStones * totalMult)
    if (stones > 0) {
      addAssetDeltaMap(deltas, SPIRIT_STONE_ITEM_ID, stones)
      player.recordStats(clearAtUnixSeconds, {
        gainedItem: SPIRIT_STONE_ITEM_ID,
        gainedQuantity: stones,
      })
    }
  }

  const energyScale = dungeonEnergyCostScale(difficulty)
  const rareRateMult = dungeonRareDropRateMultiplier(difficulty)
  for (const entry of dungeon.clearLootTable) {
    if (difficulty < entry.minDifficulty || !entry.itemId) continue
    seed = nextSeed(seed)

    if (entry.kind === 'guaranteed' || entry.dropChance >= 1.0 - 1e-9) {
      const qtyRoll =
        Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DROP_QUANTITY_CHANNEL_SALT))) % 1_000_000n) /
        1_000_000
      const baseQty = clamp(
        Math.floor(entry.minQuantity + (entry.maxQuantity - entry.minQuantity + 1) * qtyRoll),
        entry.minQuantity,
        entry.maxQuantity,
      )
      const scaled = baseQty * totalMult
      const floorQty = Math.floor(scaled)
      const frac = scaled - floorQty
      const fracRoll =
        Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DUNGEON_RARE_ROLL_SALT))) % 1_000_000n) /
        1_000_000
      const finalQty = floorQty + (fracRoll < frac ? 1.0 : 0.0)
      if (finalQty <= 0) continue
      addAssetDeltaMap(deltas, entry.itemId, finalQty)
      player.recordStats(clearAtUnixSeconds, { gainedItem: entry.itemId, gainedQuantity: finalQty })
    } else {
      const effectiveChance = Math.min(1.0, entry.dropChance * rareRateMult)
      const guaranteedRolls = Math.floor(energyScale)
      const extraChance = energyScale - guaranteedRolls
      const extraRoll =
        Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DUNGEON_RARE_ROLL_SALT))) % 1_000_000n) /
        1_000_000
      const totalRolls = guaranteedRolls + (extraRoll < extraChance ? 1 : 0)
      let totalWon = 0
      for (let r = 0; r < totalRolls; r++) {
        seed = nextSeed(seed)
        const hitRoll = Number(BigInt.asUintN(64, nextSeed(seed)) % 1_000_000n) / 1_000_000
        if (hitRoll > effectiveChance) continue
        const qtyRoll =
          Number(BigInt.asUintN(64, nextSeed(BigInt.asIntN(64, seed ^ DROP_QUANTITY_CHANNEL_SALT))) % 1_000_000n) /
          1_000_000
        const qty = clamp(
          Math.floor(entry.minQuantity + (entry.maxQuantity - entry.minQuantity + 1) * qtyRoll),
          entry.minQuantity,
          entry.maxQuantity,
        )
        totalWon += qty
      }
      if (totalWon <= 0) continue
      addAssetDeltaMap(deltas, entry.itemId, totalWon)
      player.recordStats(clearAtUnixSeconds, { gainedItem: entry.itemId, gainedQuantity: totalWon })
    }
  }
}

export function completeCombatAdvanceCore(
  player: SimPlayerRuntime,
  action: SimActionState,
  encounter: CombatEncounterDefinition,
  catalog: GameDataCatalog,
  battleState: CombatEncounterState,
  combatResult: import('./combatModels.ts').CombatAdvanceResult,
  fromTicks: bigint,
  targetTicks: bigint,
  stateRef: {
    remainingSeconds: number
    completedActions: number
    completedRepeats: number
  },
  deltas: Map<string, number>,
  events: SimEventTail,
  wallet: AssetWallet | null = null,
  sustainedDrainedUntil?: number,
): void {
  const def = catalog.actions.get(action.actionId)!
  const expedition = action.expedition!
  const waveEnemies = expedition.enemies!
  const battleFrom = combatResult.fromSeconds
  const totalSec = ticksDiffSeconds(fromTicks, targetTicks)
  const actionElapsedBeforeCombat = totalSec - stateRef.remainingSeconds
  const consumed = clamp(battleState.elapsedSeconds - battleFrom, 0, stateRef.remainingSeconds)
  const spec = action.participation?.spec ?? null
  const dungeon = tryGetDungeon(expedition, catalog)

  if (spec === null) {
    const sustainedAtTicks = addSecondsExactTicks(
      fromTicks,
      actionElapsedBeforeCombat + consumed,
    )
    const drainSeconds =
      sustainedDrainedUntil !== undefined
        ? clamp(battleState.elapsedSeconds - sustainedDrainedUntil, 0, consumed)
        : consumed
    drainCombatSustainedSlots(player, catalog, drainSeconds, sustainedAtTicks, def.id, events)
    const sustainedAtUnix = ticksToUnixSeconds(sustainedAtTicks)
    if (
      rechargeCombatSustainedSlots(
        player,
        catalog,
        wallet,
        sustainedAtUnix,
        battleState,
        deltas,
        events,
      )
    ) {
      injectSustainedCombatBuffs(player, catalog, battleState)
    }
  }

  player.state.combatSkills = combatSkillsFromCombatant(
    battleState.player,
    battleState.elapsedSeconds,
  )
  // 追忆连刷共用同一行动，通关或团灭后新一场不能带入上一场的装备状态。
  if (combatResult.outcome !== CombatOutcome.Running && expedition.dungeonTotalWaves != null &&
      (combatResult.outcome !== CombatOutcome.PlayerWon || expedition.waveNumber >= expedition.dungeonTotalWaves)) {
    for (const member of battleState.playerAllies) {
      member.removeBuffsWhere(b => isBattleEquipmentBuff(b.buffId))
    }
  }
  const carriedBuffs = combatBuffsFromCombatant(
    battleState.player,
    battleState.elapsedSeconds,
  )
  player.state.combatBuffCarry = spec === null ? carriedBuffs.filter(b => !isSoloActionCarry(b.buffId)) : carriedBuffs
  stateRef.remainingSeconds -= consumed
  player.state.hitpoints = battleState.player.hitpoints
  player.state.manapoints = battleState.player.manapoints
  player.markDirty(PlayerSectionKind.Combat)

  const updatedBattle: SimCombatExpeditionState = {
    ...expedition,
    battleElapsedSeconds: battleState.elapsedSeconds,
    playerHitpoints: battleState.player.hitpoints,
    playerManapoints: battleState.player.manapoints,
    playerNextAttackAtSeconds: battleState.player.nextAttackAtSeconds,
    playerAttackCount: battleState.player.attackCount,
    playerThreat: battleState.player.threat,
    playerRespawnAtSeconds: Number.isFinite(battleState.playerRespawnAtSeconds)
      ? battleState.playerRespawnAtSeconds
      : null,
    phaseElapsedSeconds: Math.min(
      expedition.phaseDurationSeconds,
      expedition.phaseElapsedSeconds + consumed,
    ),
    outcome: combatResult.outcome,
    recentEvents: combatResult.events.length === 0 ? null : combatResult.events,
    entryPreCombatHitpoints: null,
    entryPreCombatManapoints: null,
  }
  action.expedition = updatedBattle
  action.progressSeconds = updatedBattle.phaseElapsedSeconds

  let waveNames: string | null = null
  const getWaveNames = () => {
    if (waveNames === null) waveNames = formatWaveMonsterNames(waveEnemies, catalog)
    return waveNames
  }

  const deaths = combatResult.playerDeathTimestamps ?? []
  const respawns = combatResult.playerRespawnTimestamps ?? []
  const allyDeaths = combatResult.allyDeathMarks ?? []
  const allyRespawns = combatResult.allyRespawnMarks ?? []
  const selfIndex = expedition.selfIndex
  let downedEvents: DownedMark[] | null = null
  if (deaths.length + respawns.length + allyDeaths.length + allyRespawns.length > 0) {
    downedEvents = []
    for (const at of deaths) downedEvents.push({ at, memberIndex: selfIndex, respawn: false })
    for (const at of respawns) downedEvents.push({ at, memberIndex: selfIndex, respawn: true })
    for (const m of allyDeaths)
      downedEvents.push({ at: m.atSeconds, memberIndex: m.memberIndex, respawn: false })
    for (const m of allyRespawns)
      downedEvents.push({ at: m.atSeconds, memberIndex: m.memberIndex, respawn: true })
    downedEvents.sort((left, right) => {
      if (left.at !== right.at) return left.at < right.at ? -1 : 1
      if (left.respawn !== right.respawn) return left.respawn ? 1 : -1
      return left.memberIndex - right.memberIndex
    })
  }
  let downedCursor = 0
  const flushDowned = (uptoBattleSeconds: number) => {
    if (!downedEvents) return
    while (
      downedCursor < downedEvents.length &&
      downedEvents[downedCursor].at <= uptoBattleSeconds + 1e-9
    ) {
      const mark = downedEvents[downedCursor++]
      const atTicks = addSecondsExactTicks(
        fromTicks,
        actionElapsedBeforeCombat + Math.max(0, mark.at - battleFrom),
      )
      const isSelf = mark.memberIndex === selfIndex
      const name = spec ? spec.members[mark.memberIndex].displayName : `队友${mark.memberIndex + 1}`
      if (mark.respawn) {
        events.add({
          atTicks,
          code: 'combat.respawned',
          message: isSelf ? '原地起身：气血回满，战斗继续。' : `队友 ${name} 原地起身，气血回满。`,
          actionId: def.id,
          itemDeltas: null,
        })
      } else {
        if (isSelf) {
          player.state.totalDefeats += 1
          player.markDirty(PlayerSectionKind.Progression)
          player.recordStats(ticksToUnixSeconds(atTicks), { deaths: 1 })
        }
        events.add({
          atTicks,
          code: 'combat.lost',
          message: isSelf
            ? `阵亡：被 ${getWaveNames()} 击倒，原地调息等待复活。`
            : `队友 ${name} 阵亡，原地调息等待复活。`,
          actionId: def.id,
          itemDeltas: null,
        })
      }
    }
  }

  for (let i = 0; i < combatResult.events.length; i++) {
    const ce = combatResult.events[i]
    if (ce.attackerId === 'player' && ce.abilityId !== null) {
      const abAtTicks = addSecondsExactTicks(
        fromTicks,
        actionElapsedBeforeCombat + Math.max(0, ce.atSeconds - battleFrom),
      )
      player.grantAbilityUseExperience(ce.abilityId, ticksToUnixSeconds(abAtTicks))
    }
  }

  let emittedIndex = 0
  let keepFrom = Number.NEGATIVE_INFINITY
  let emittable = 0
  for (let i = combatResult.events.length - 1; i >= 0 && emittable < SimEventTail.TailCapacity; i--) {
    const frame = combatResult.events[i]
    if (frame.abilityId !== null && ++emittable === SimEventTail.TailCapacity) {
      keepFrom = frame.atSeconds
    }
  }

  let eventIndex = 0
  while (eventIndex < combatResult.events.length) {
    const combatEvent = combatResult.events[eventIndex]
    if (combatEvent.atSeconds < keepFrom) {
      events.fold(emittedIndex)
      emittedIndex = events.count
      flushDowned(combatEvent.atSeconds)
      emittedIndex = events.count
      eventIndex++
      continue
    }
    const abilityId = combatEvent.abilityId
    if (abilityId === null) {
      flushDowned(combatEvent.atSeconds)
      emittedIndex = events.count
      eventIndex++
      continue
    }
    let castEnd = eventIndex + 1
    while (
      castEnd < combatResult.events.length &&
      combatResult.events[castEnd].abilityId === abilityId &&
      combatResult.events[castEnd].attackerId === combatEvent.attackerId &&
      combatResult.events[castEnd].atSeconds === combatEvent.atSeconds
    ) {
      castEnd++
    }
    const eventAtTicks = addSecondsExactTicks(
      fromTicks,
      actionElapsedBeforeCombat + Math.max(0, combatEvent.atSeconds - battleFrom),
    )
    const clauses: string[] = []
    for (let i = eventIndex; i < castEnd; i++) {
      const frame = combatResult.events[i]
      appendCastClause(
        clauses,
        formatCombatantLabel(frame.targetId, waveEnemies, spec, catalog),
        frame.hit,
        frame.damage,
        frame.healing,
        frame.critical,
        frame.break,
        frame.parried,
      )
    }
    const msg = buildCastMessage(
      formatCombatantLabel(combatEvent.attackerId, waveEnemies, spec, catalog),
      abilityId,
      catalog,
      clauses,
      combatEvent.abilityNameOverride,
    )
    events.add({
      atTicks: eventAtTicks,
      code: 'combat.skill',
      message: msg,
      actionId: def.id,
      itemDeltas: null,
    })
    emittedIndex = events.count
    flushDowned(combatEvent.atSeconds)
    emittedIndex = events.count
    eventIndex = castEnd
  }
  flushDowned(Number.MAX_VALUE)

  if (combatResult.outcome === CombatOutcome.Running) return
  const soloConversionCarry = spec === null ? carriedBuffs.filter(b => isSoloActionCarry(b.buffId)) : undefined

  const dungeonDifficulty = dungeon
    ? clampDungeonDifficulty(spec ? spec.difficulty : action.difficulty)
    : 0
  const finishAtTicks = addSecondsExactTicks(fromTicks, totalSec - stateRef.remainingSeconds)
  const finishAtUnix = ticksToUnixSeconds(finishAtTicks)

  if (encounter.trial) {
    const { pathId } = encounter.trial
    const wave = updatedBattle.waveNumber
    const won = combatResult.outcome === CombatOutcome.PlayerWon
    player.addCombatEvent(events, fromTicks, targetTicks, stateRef.remainingSeconds,
      won ? 'jindan.tribulation.wave_cleared' : 'jindan.tribulation.failed',
      (won ? '度过' : '未能抵御') + '第 ' + wave + ' 重天劫。', def.id)
    if (won) {
      // 首次凝丹前仅积蓄劫力；已成丹才在下一重即时享受激活道途的新等级。
      const grades = player.state.jindanPathGrades
      if (grades && Object.values(grades).some(g => g > 0) && wave > (grades[pathId] ?? 0)) {
        grades[pathId] = wave
        player.markDirty(PlayerSectionKind.Progression)
      }
      player.recordStats(finishAtUnix, { bossKills: 1, cycles: wave === JINDAN_MAX_GRADE ? 1 : 0 })
      if (wave < JINDAN_MAX_GRADE) {
        action.expedition = createCombatSearchState(player, encounter, CombatExpeditionPhase.Search,
          catalog, 0, nextSeed(updatedBattle.seed), wave + 1, null, null, soloConversionCarry)
        return
      }
      action.completedRepeats++
      stateRef.completedRepeats++
    } else player.recordStats(finishAtUnix, { deaths: 1 })
    action.remainingRepeats = 0
    stateRef.completedActions++
    removeSoloCombatActionOnCompletion(player, action)
    return
  }

  if (combatResult.outcome !== CombatOutcome.PlayerWon) {
    if (battleState.playerRespawnSeconds <= 0) {
      player.state.totalDefeats += 1
      player.markDirty(PlayerSectionKind.Progression)
      player.recordStats(finishAtUnix, { deaths: 1 })
    }
    if (dungeon) {
      action.dungeonFailedRuns = (action.dungeonFailedRuns ?? 0) + 1
      if (battleState.timedOut) {
        action.dungeonTimedOutRuns = (action.dungeonTimedOutRuns ?? 0) + 1
      }
      const fw = (action.dungeonFailedWaves ??= {})
      fw[updatedBattle.waveNumber] = (fw[updatedBattle.waveNumber] ?? 0) + 1
      action.dungeonBestWaveCleared = Math.max(
        action.dungeonBestWaveCleared ?? 0,
        Math.max(0, updatedBattle.waveNumber - 1),
      )
      player.addCombatEvent(
        events,
        fromTicks,
        targetTicks,
        stateRef.remainingSeconds,
        'dungeon.failed',
        battleState.timedOut
          ? `追忆副本战斗超时（${DUNGEON_WAVE_TIMEOUT_SECONDS}s）：${dungeon.name}（${dungeonDifficultyDisplayName(dungeonDifficulty)}，第 ${updatedBattle.waveNumber}/${dungeon.totalWaves} 波），判定失败。`
          : `追忆副本挑战失败：${dungeon.name}（${dungeonDifficultyDisplayName(dungeonDifficulty)}，第 ${updatedBattle.waveNumber}/${dungeon.totalWaves} 波）。`,
        def.id,
      )
      if (action.dungeonRestartOnWipe) {
        decrementFiniteRemainingRepeats(action)
        if (action.remainingRepeats === 0) {
          if (player.state.hitpoints <= 0) player.state.hitpoints = 1
          player.state.combatBuffCarry = []
          player.markDirty(PlayerSectionKind.Combat)
          if (spec === null) {
            removeSoloCombatActionOnCompletion(player, action)
          } else {
            action.expedition = {
              ...updatedBattle,
              playerHitpoints: Math.max(1, player.state.hitpoints),
              playerRespawnAtSeconds: null,
              allies: updatedBattle.allies
                ? updatedBattle.allies.map(a => ({ ...a, combatBuffs: [] }))
                : null,
            }
          }
          return
        }
        const respawnMember =
          spec && expedition.selfIndex < spec.members.length
            ? spec.members[expedition.selfIndex]
            : null
        player.state.hitpoints = respawnMember
          ? respawnMember.stats.maxHitpoints
          : player.state.maxHitpoints
        player.state.manapoints = respawnMember
          ? respawnMember.stats.maxManapoints
          : player.state.maxManapoints
        player.state.combatSkills = createEmptyCombatSkillState()
        player.state.combatBuffCarry = []
        player.state.talismanCooldowns = {}
        let clearedSlotCooldown = false
        for (let i = 0; i < player.state.autoUseSlots.length; i += 1) {
          if (player.state.autoUseSlots[i].cooldownUntilUnixSeconds !== 0) {
            player.state.autoUseSlots[i] = {
              ...player.state.autoUseSlots[i],
              cooldownUntilUnixSeconds: 0,
            }
            clearedSlotCooldown = true
          }
        }
        if (clearedSlotCooldown) {
          player.markDirty(PlayerSectionKind.Settings)
        }
        player.markDirty(PlayerSectionKind.Combat)
        const nextRunSearch = createCombatSearchState(
          player,
          encounter,
          CombatExpeditionPhase.InitialSearch,
          catalog,
          action.completedRepeats,
          nextSeed(updatedBattle.seed),
          1,
          spec,
          spec ? resetAllyCarryFullClean(spec, expedition.selfIndex) : null,
        )
        action.expedition = {
          ...nextRunSearch,
          dungeonId: dungeon.id,
          dungeonTotalWaves: dungeon.totalWaves,
          recentEvents: updatedBattle.recentEvents,
          playerRespawnAtSeconds: null,
        }
        action.progressSeconds = 0
        player.addCombatEvent(
          events,
          fromTicks,
          targetTicks,
          stateRef.remainingSeconds,
          'dungeon.restarted',
          '重整旗鼓：全员恢复满状态，开启下一次挑战。',
          def.id,
        )
        return
      }
      if (player.state.hitpoints <= 0) {
        player.state.hitpoints = 1
      }
      player.state.combatBuffCarry = []
      player.markDirty(PlayerSectionKind.Combat)
      action.remainingRepeats = 0
      if (spec === null) {
        removeSoloCombatActionOnCompletion(player, action)
      } else {
        action.expedition = {
          ...updatedBattle,
          playerHitpoints: Math.max(1, player.state.hitpoints),
          playerRespawnAtSeconds: null,
          allies: updatedBattle.allies
            ? updatedBattle.allies.map(a => ({ ...a, combatBuffs: [] }))
            : null,
        }
      }
      return
    }
    const search = createCombatSearchState(
      player,
      encounter,
      CombatExpeditionPhase.Search,
      catalog,
      action.completedRepeats,
      updatedBattle.seed,
      1,
      spec,
      spec ? carryAllies(battleState) : null,
      soloConversionCarry,
    )
    action.expedition = {
      ...search,
      phase: CombatExpeditionPhase.Respawning,
      phaseDurationSeconds: encounter.playerRespawnSeconds,
      recentEvents: updatedBattle.recentEvents,
    }
    action.progressSeconds = 0
    player.addCombatEvent(
      events,
      fromTicks,
      targetTicks,
      stateRef.remainingSeconds,
      'combat.lost',
      `讨伐失败：${getWaveNames()}。`,
      def.id,
    )
    return
  }

  if (spec === null && !battleState.player.isAlive) {
    battleState.player.hitpoints = battleState.player.stats.maxHitpoints
    player.state.hitpoints = battleState.player.hitpoints
    battleState.player.respawnAtSeconds = Number.POSITIVE_INFINITY
    battleState.player.respawnDeadlineSeconds = Number.POSITIVE_INFINITY
    player.addCombatEvent(
      events,
      fromTicks,
      targetTicks,
      stateRef.remainingSeconds,
      'combat.respawned',
      '复活完成，气血与灵力恢复。',
      def.id,
    )
  }

  const killAtUnix = finishAtUnix
  let killSeed = updatedBattle.seed
  const trueFightPoints = trueFightBonusPoints(
    spec === null && !player.isParticipationSessionContainer, expedition.playerState,
  )

  if (dungeon) {
    const maxPartyRealmLevel =
      spec && spec.members.length > 0
        ? Math.max(...spec.members.map((m) => m.realmLevel))
        : player.state.realmLevel
    const memberSeedOffset = BigInt.asIntN(
      64,
      BigInt(expedition.selfIndex) * DUNGEON_MEMBER_SEED_SALT,
    )
    let dNormalKills = 0
    let dEliteKills = 0
    let dBossKills = 0
    for (const enemy of waveEnemies) {
      const monster = resolveDungeonMonster(
        catalog,
        dungeon,
        enemy.enemyId,
        dungeonDifficulty,
        maxPartyRealmLevel,
      )
      applyDungeonMonsterRewards(
        player,
        monster,
        BigInt.asIntN(64, killSeed ^ memberSeedOffset),
        killAtUnix,
        catalog,
        deltas,
        spec,
        expedition.selfIndex,
        dungeonDifficulty,
        trueFightPoints,
      )
      killSeed = nextSeed(killSeed)
      if (monster.rank === CombatMonsterRank.Elite) {
        player.state.eliteKills += 1
        dEliteKills += 1
      } else if (monster.rank === CombatMonsterRank.Boss) {
        player.state.bossKills += 1
        dBossKills += 1
      } else {
        player.state.normalKills += 1
        dNormalKills += 1
      }
      player.state.defeatedMonsterIds.add(enemy.enemyId)
    }

    action.dungeonBestWaveCleared = Math.max(
      action.dungeonBestWaveCleared ?? 0,
      updatedBattle.waveNumber,
    )
    const isFinalWave = updatedBattle.waveNumber >= dungeon.totalWaves
    player.recordStats(killAtUnix, {
      cycles: isFinalWave ? 1 : 0,
      normalKills: dNormalKills,
      eliteKills: dEliteKills,
      bossKills: dBossKills,
    })
    player.markDirty(PlayerSectionKind.Loadout)
    player.markDirty(PlayerSectionKind.Progression)
    player.markDirty(PlayerSectionKind.Combat)
    player.markDirty(PlayerSectionKind.ActionQueue)

    const remainingSelfOnDungeonWave =
      spec !== null &&
      !battleState.player.isAlive &&
      Number.isFinite(battleState.playerRespawnAtSeconds)
        ? Math.max(0, battleState.playerRespawnAtSeconds - battleState.elapsedSeconds)
        : null

    if (!isFinalWave) {
      player.addCombatEvent(
        events,
        fromTicks,
        targetTicks,
        stateRef.remainingSeconds,
        'combat.won',
        `击破追忆副本第 ${updatedBattle.waveNumber}/${dungeon.totalWaves} 波：${getWaveNames()}。`,
        def.id,
      )
      const nextWaveSearch = createCombatSearchState(
        player,
        encounter,
        CombatExpeditionPhase.Search,
        catalog,
        action.completedRepeats,
        nextSeed(updatedBattle.seed),
        updatedBattle.waveNumber + 1,
        spec,
        spec ? carryAlliesToSearch(battleState) : null,
        soloConversionCarry,
      )
      action.expedition = {
        ...nextWaveSearch,
        dungeonId: dungeon.id,
        dungeonTotalWaves: dungeon.totalWaves,
        recentEvents: updatedBattle.recentEvents,
        playerRespawnAtSeconds: remainingSelfOnDungeonWave,
      }
      return
    }

    applyDungeonClearRewards(
      player,
      dungeon,
      dungeonDifficulty,
      maxPartyRealmLevel,
      BigInt.asIntN(64, killSeed ^ memberSeedOffset ^ DUNGEON_CLEAR_LOOT_SALT),
      killAtUnix,
      catalog,
      deltas,
      spec,
      expedition.selfIndex,
    )
    stateRef.completedActions += 1
    stateRef.completedRepeats += 1
    action.completedRepeats += 1
    action.dungeonClearedRuns = (action.dungeonClearedRuns ?? 0) + 1
    if (action.remainingRepeats > 0) action.remainingRepeats -= 1
    player.state.completedActions += 1
    player.addCombatEvent(
      events,
      fromTicks,
      targetTicks,
      stateRef.remainingSeconds,
      'dungeon.cleared',
      `追忆副本通关：${dungeon.name}（${dungeonDifficultyDisplayName(dungeonDifficulty)}）！`,
      def.id,
    )

    if (action.remainingRepeats === 0) {
      player.state.combatBuffCarry = []
      player.markDirty(PlayerSectionKind.Combat)
      if (spec === null) {
        removeSoloCombatActionOnCompletion(player, action)
      } else if (action.expedition?.allies) {
        action.expedition = {
          ...action.expedition,
          allies: action.expedition.allies.map(a => ({ ...a, combatBuffs: [] })),
        }
      }
      return
    }

    const nextRunSearch = createCombatSearchState(
      player,
      encounter,
      CombatExpeditionPhase.InitialSearch,
      catalog,
      action.completedRepeats,
      nextSeed(updatedBattle.seed),
      1,
      spec,
      spec ? carryAlliesToSearch(battleState) : null,
      soloConversionCarry,
    )
    action.expedition = {
      ...nextRunSearch,
      dungeonId: dungeon.id,
      dungeonTotalWaves: dungeon.totalWaves,
      recentEvents: updatedBattle.recentEvents,
      playerRespawnAtSeconds: remainingSelfOnDungeonWave,
    }
    return
  }

  const pvpEnabled = action.pvpEnabled
  const difficulty = spec ? spec.difficulty : action.difficulty
  let normalKills = 0
  let eliteKills = 0
  let bossKills = 0

  for (const enemy of waveEnemies) {
    const monster = catalog.monsters.get(enemy.enemyId)!
    applyCombatRewards(
      player,
      monster,
      killSeed,
      pvpEnabled,
      killAtUnix,
      catalog,
      deltas,
      spec,
      expedition.selfIndex,
      difficulty,
      trueFightPoints,
    )
    killSeed = nextSeed(killSeed)
    if (monster.rank === CombatMonsterRank.Elite) {
      player.state.eliteKills += 1
      eliteKills += 1
    } else if (monster.rank === CombatMonsterRank.Boss) {
      player.state.bossKills += 1
      bossKills += 1
    } else {
      player.state.normalKills += 1
      normalKills += 1
    }
    player.state.defeatedMonsterIds.add(enemy.enemyId)
  }

  player.recordStats(killAtUnix, {
    cycles: 1,
    normalKills,
    eliteKills,
    bossKills,
  })
  player.markDirty(PlayerSectionKind.Loadout)
  player.markDirty(PlayerSectionKind.Progression)
  player.addCombatEvent(
    events,
    fromTicks,
    targetTicks,
    stateRef.remainingSeconds,
    'combat.won',
    `讨伐成功：${getWaveNames()}。`,
    def.id,
  )

  stateRef.completedActions += 1
  stateRef.completedRepeats += 1
  action.completedRepeats += 1
  decrementFiniteRemainingRepeats(action)
  player.state.completedActions += 1
  player.markDirty(PlayerSectionKind.Progression)
  player.markDirty(PlayerSectionKind.Combat)
  player.markDirty(PlayerSectionKind.ActionQueue)

  if (action.remainingRepeats === 0) {
    if (player.state.loopEnabled) {
      const willRotateMultiQueue =
        spec === null && player.actions.length > 1 && player.actions.indexOf(action) >= 0
      if (willRotateMultiQueue) {
        player.state.combatBuffCarry = []
        player.markDirty(PlayerSectionKind.Combat)
      }
      const remainingSelfOnRound =
        spec !== null &&
        !battleState.player.isAlive &&
        Number.isFinite(battleState.playerRespawnAtSeconds)
          ? Math.max(0, battleState.playerRespawnAtSeconds - battleState.elapsedSeconds)
          : null
      const nextRoundSearch = createCombatSearchState(
        player,
        encounter,
        CombatExpeditionPhase.Search,
        catalog,
        action.completedRepeats,
        nextSeed(updatedBattle.seed),
        1,
        spec,
        spec ? carryAlliesToSearch(battleState) : null,
        (willRotateMultiQueue ? null : soloConversionCarry) as unknown as CombatBuffCarryState[] | undefined,
      )
      action.expedition = {
        ...nextRoundSearch,
        recentEvents: updatedBattle.recentEvents,
        playerRespawnAtSeconds: remainingSelfOnRound,
      }
      // 对齐 C# FinishActionRound(loopable: true)：恢复配置轮次并在多行动队列下轮转至队尾。
      if (spec === null) {
        action.remainingRepeats =
          typeof action.repeatCount === 'number' &&
          Number.isFinite(action.repeatCount) &&
          action.repeatCount >= 1
            ? Math.trunc(action.repeatCount)
            : 1
        action.progressSeconds = 0
        if (willRotateMultiQueue) {
          rotateSoloActionToTail(player, action)
        }
      }
      return
    }
    if (spec === null) {
      removeSoloCombatActionOnCompletion(player, action)
    } else {
      player.state.combatBuffCarry = []
      player.markDirty(PlayerSectionKind.Combat)
      if (action.expedition?.allies) {
        action.expedition = {
          ...action.expedition,
          allies: action.expedition.allies.map(a => ({ ...a, combatBuffs: [] })),
        }
      }
    }
    return
  }

  const remainingSelfOnWave =
    spec !== null &&
    !battleState.player.isAlive &&
    Number.isFinite(battleState.playerRespawnAtSeconds)
      ? Math.max(0, battleState.playerRespawnAtSeconds - battleState.elapsedSeconds)
      : null

  const nextWaveSearch = createCombatSearchState(
    player,
    encounter,
    CombatExpeditionPhase.Search,
    catalog,
    action.completedRepeats,
    nextSeed(updatedBattle.seed),
    updatedBattle.waveNumber + 1,
    spec,
    spec ? carryAlliesToSearch(battleState) : null,
    soloConversionCarry,
  )
  action.expedition = {
    ...nextWaveSearch,
    recentEvents: updatedBattle.recentEvents,
    playerRespawnAtSeconds: remainingSelfOnWave,
  }
}

export { sumActiveBuffStacks, sumFrozenBuffStacks }
