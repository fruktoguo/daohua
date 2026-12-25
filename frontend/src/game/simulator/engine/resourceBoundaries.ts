// 资源时钟自然窗口、即时消耗品（药品/雷击符）、持久增益同步、自然回复与战态镜像捕获
// 严格对应 DaoHua.Ecs.Systems.ActionExecutionRules.Resources

import { deterministicRollNext } from './deterministicRoll.ts'
import { regenerateMana } from './fabaoMana.ts'
import { usesWallClock, type PreparationRegen } from './consumableClock.ts'
import { playerAttributesToCombatantStats } from './attributeResolver.ts'
import { resolveEncounterOrDungeon, resolveDungeonMonster, type GameDataCatalog } from './catalog.ts'
import { restoreCombatBattle, resolveSoloWaveSkills, tryGetCombatSustainedSlot } from './combatActionRules.ts'
import {
  addRanhunStacks,
  addShengjiZhanfangStacks,
  applyCombatDamage,
  applyRanhun,
  grantAbilityBuff,
  interruptDeadUnits,
  notifyUnitAttacked,
  chargeFabao,
  onManaSpent,
  resolveUnitElement,
  onUnitHpLost,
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
  CombatEncounterState,
  CombatOutcome,
  CombatantState,
  cleanseSnapshotDebuffs,
  normalizeBuffStacks,
  scaleWaveMonsterStats,
  syncDerivedBuffStacks,
  type CombatBuffState,
} from './combatModels.ts'
import {
  TICKS_PER_MILLISECOND,
  TICKS_PER_SECOND,
  addSecondsExactTicks,
  ticksDiffSeconds,
  ticksToUnixSeconds,
  createSeed,
} from './math.ts'
import {
  AutoUseBar,
  BATTLE_LIFETIME_SECONDS,
  BuffEffectChannel,
  BuffIds,
  CombatElement,
  PercentCurveMode,
  EquipmentPassives,
  TECHNIQUE_SUBCATEGORY_TALISMAN,
  TraitIds,
  canEquipTalismanInAbilitySlot,
  containsTrait,
  resolveBattleActionSpeed,
  mergeBuffExpiry,
  parseConsumableEffects,
  percentMultiplier,
  resolveJindanActiveGrade,
  jindanCapacity,
  traitLevelScale,
  trueFightBonusPoints,
  type CombatantStats,
} from './rules.ts'
import {
  ActionQueueStatus,
  AssetWallet,
  CombatExpeditionPhase,
  ConsumableScheduleMode,
  PlayerSectionKind,
  SimEventTail,
  SimPlayerRuntime,
  advanceIdleCombatSkills,
  assetKeyString,
  combatBuffsFromCombatant,
  combatSkillsFromCombatant,
  formatTrimmedFixed,
  sumUnmergedActiveBuffStacks,
  type CombatSkillStateModel,
  type ExpeditionAllyState,
  type ExpeditionEnemyState,
  type SimActionState,
  type SimCombatExpeditionState,
} from './simulationState.ts'
import {
  computeCastingRemainingSeconds,
  evaluateTriggers,
  hasCastingRemainingCondition,
  nextCastingRemainingWakeSeconds,
  readPendingCastingAbilityId,
  resolveConsumableTriggers,
} from './triggerEvaluator.ts'
import {
  BattleFact,
  EMPTY_WAKE_MASK,
  UnitChannel,
  resolveTriggerListWakeMask,
  unionWakeMask,
  wakeMaskWakesOn,
  type CombatFactDelta,
} from './triggerWake.ts'

export interface LiveCombatBattleEntry {
  action: SimActionState
  battle: CombatEncounterState
  waveNumber: number
  attributeRevision: number
}

/**
 * 外层推进循环内跨步复用的进行中战斗会话（对应 `SimulationEngine.LiveCombatBattle`）。
 */
export class LiveCombatBattle {
  current: LiveCombatBattleEntry | null = null

  private static matches(
    entry: LiveCombatBattleEntry,
    action: SimActionState,
    expedition: SimCombatExpeditionState | null,
  ): boolean {
    return (
      entry.action === action &&
      expedition !== null &&
      expedition.phase === CombatExpeditionPhase.Combat &&
      expedition.encounterId === entry.battle.encounterId &&
      expedition.seed === entry.battle.seed &&
      expedition.waveNumber === entry.waveNumber &&
      expedition.battleElapsedSeconds === entry.battle.elapsedSeconds
    )
  }

  tryReuse(
    action: SimActionState,
    expedition: SimCombatExpeditionState | null,
  ): LiveCombatBattleEntry | null {
    const cur = this.current
    if (cur && LiveCombatBattle.matches(cur, action, expedition)) {
      return cur
    }
    return null
  }

  adopt(
    action: SimActionState,
    battle: CombatEncounterState,
    expedition: SimCombatExpeditionState,
    attributeRevision: number,
  ): void {
    this.flush()
    this.current = {
      action,
      battle,
      waveNumber: expedition.waveNumber,
      attributeRevision,
    }
  }

  release(action: SimActionState): void {
    if (this.current && this.current.action === action) {
      this.current = null
    }
  }

  flush(): void {
    const cur = this.current
    if (!cur) return
    const doc = cur.action.expedition
    if (!LiveCombatBattle.matches(cur, cur.action, doc)) return
    const exported = captureCombatState(cur.battle, doc!)
    const playerState = exported.playerState
      ? {
          ...exported.playerState,
          hitpoints: doc!.playerHitpoints,
          manapoints: doc!.playerManapoints,
        }
      : null
    cur.action.expedition = {
      ...exported,
      playerHitpoints: doc!.playerHitpoints,
      playerManapoints: doc!.playerManapoints,
      playerState,
    }
  }
}

export function pendingActionText(unit: CombatantState): string | null {
  if (unit.pendingSkillIndex >= 0 && unit.pendingSkillIndex < unit.skills.length) {
    const id = unit.skills[unit.pendingSkillIndex].ability.id
    return typeof id === 'string' ? id : null
  }
  return null
}

export function pendingActionDurationOf(unit: CombatantState): number {
  if (unit.pendingActionDurationSeconds > 0) return unit.pendingActionDurationSeconds
  const speed = (cooldown: number) => percentMultiplier(resolveBattleActionSpeed(
    unit.effectiveStats.actionSpeedPoints, unit.traits, unit.traitLevels, cooldown,
  ), PercentCurveMode.NonLinear)
  if (unit.pendingSkillIndex >= 0 && unit.pendingSkillIndex < unit.skills.length) {
    const ability = unit.skills[unit.pendingSkillIndex].ability
    const raw = ability.castMilliseconds
    const castMs = typeof raw === 'number' && Number.isFinite(raw) ? raw : 0
    return (castMs / 1000) * speed(ability.cooldownMilliseconds ?? 0)
  }
  return (
    unit.stats.attackIntervalSeconds *
    percentMultiplier(
      unit.stats.attackSpeedPoints + unit.buffTotal(BuffEffectChannel.AttackSpeedPoints),
      PercentCurveMode.NonLinear,
    ) *
    speed(0)
  )
}

export function carryAllies(battle: CombatEncounterState): ExpeditionAllyState[] {
  const allies = battle.playerAllies.slice(0, battle.memberCount)
  const list: ExpeditionAllyState[] = []
  for (let i = 0; i < allies.length; i++) {
    if (i === battle.selfIndex) continue
    const ally = allies[i]
    list.push({
      memberIndex: i,
      state: CombatEncounterState.snapshot(ally),
      pendingAction: pendingActionText(ally),
      pendingActionDurationSeconds: pendingActionDurationOf(ally),
      combatSkills: combatSkillsFromCombatant(ally, battle.elapsedSeconds),
      combatBuffs: combatBuffsFromCombatant(ally, battle.elapsedSeconds),
    })
  }
  return list
}

export function carryAlliesToSearch(battle: CombatEncounterState): ExpeditionAllyState[] {
  const allies = battle.playerAllies.slice(0, battle.memberCount)
  const list: ExpeditionAllyState[] = []
  for (let i = 0; i < allies.length; i++) {
    if (i === battle.selfIndex) continue
    const ally = allies[i]
    let snapshot = CombatEncounterState.snapshot(ally)
    if (!ally.isAlive && Number.isFinite(ally.respawnAtSeconds)) {
      const remaining = Math.max(0, ally.respawnAtSeconds - battle.elapsedSeconds)
      snapshot = { ...snapshot, respawnAtSeconds: remaining }
    }
    list.push({
      memberIndex: i,
      state: snapshot,
      pendingAction: pendingActionText(ally),
      pendingActionDurationSeconds: pendingActionDurationOf(ally),
      combatSkills: combatSkillsFromCombatant(ally, battle.elapsedSeconds),
      combatBuffs: combatBuffsFromCombatant(ally, battle.elapsedSeconds),
    })
  }
  return list
}

export function captureCombatState(
  battle: CombatEncounterState,
  template: SimCombatExpeditionState,
): SimCombatExpeditionState {
  const enemies: ExpeditionEnemyState[] = new Array(battle.enemies.length)
  for (let i = 0; i < battle.enemies.length; i++) {
    const enemy = battle.enemies[i]
    enemies[i] = {
      enemyId: enemy.definitionId ?? enemy.id,
      state: CombatEncounterState.snapshot(enemy),
      pendingAction: pendingActionText(enemy),
      pendingActionDurationSeconds: pendingActionDurationOf(enemy),
    }
  }
  return {
    ...template,
    battleElapsedSeconds: battle.elapsedSeconds,
    playerHitpoints: battle.player.hitpoints,
    playerManapoints: battle.player.manapoints,
    playerNextAttackAtSeconds: battle.player.nextAttackAtSeconds,
    playerAttackCount: battle.player.attackCount,
    playerThreat: battle.player.threat,
    outcome: battle.outcome,
    recentEvents: template.recentEvents,
    playerRespawnAtSeconds: Number.isFinite(battle.playerRespawnAtSeconds)
      ? battle.playerRespawnAtSeconds
      : null,
    playerState: CombatEncounterState.snapshot(battle.player),
    selfIndex: battle.selfIndex,
    allies: battle.memberCount > 1 ? carryAllies(battle) : null,
    enemies,
  }
}

export interface ResourceBoundaryPlan {
  stepSeconds: number
  isNaturalBoundary: boolean
  changed: boolean
}

export interface AssetDeltaEntry {
  itemId: string
  variant: string
  quantityDelta: number
}

/** 获取当前队首行动所属自动使用栏位域（模拟器中只运行讨伐遭遇行动 -> 'combat'）。 */
function getHeadActionBarId(player: SimPlayerRuntime, catalog: GameDataCatalog): string | null {
  if (player.actions.length === 0) return null
  const def = catalog.actions.get(player.actions[0].actionId)
  if (!def) return null
  return 'combat'
}

/** 对应 `ActionExecutionRules.ApplyResourceAttributes`。 */
export function applyResourceAttributesRuntime(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
) {
  const attrs = player.resolveAttributes(catalog)
  const r = player.state
  r.maxHitpoints = attrs.maxHitpoints
  r.maxManapoints = attrs.maxManapoints
  r.attackPower = attrs.physicalAttack
  r.defense = attrs.armor
  const head = player.actions[0]
  if (head && head.participation !== null && !player.isParticipationSessionContainer) {
    return attrs
  }
  const spec = head?.participation?.spec
  const selfIdx = head?.expedition?.selfIndex ?? -1
  const sessionMember =
    spec && selfIdx >= 0 && selfIdx < spec.members.length ? spec.members[selfIdx] : null
  const capHp = sessionMember ? sessionMember.stats.maxHitpoints : r.maxHitpoints
  const capMp = sessionMember ? sessionMember.stats.maxManapoints : r.maxManapoints
  if (r.hitpoints > capHp) r.hitpoints = capHp
  if (r.manapoints > capMp) r.manapoints = capMp
  if (r.fabao) {
    const storage = sessionMember?.fabao ?? r.fabao
    if (storage.fabaoItemId) r.fabao.fabaoMana = Math.min(r.fabao.fabaoMana, storage.maxFabaoMana)
    const grade = resolveJindanActiveGrade(r.jindanActivePathId, r.jindanPathGrades)
    r.fabao.maxJindanMana = sessionMember?.fabao?.maxJindanMana ?? jindanCapacity(capMp, grade, r.realmLevel)
    r.fabao.jindanMana = Math.min(r.fabao.jindanMana, r.fabao.maxJindanMana)
  }
  return attrs
}

/** 同步耐久消耗品造成的 `player.state.wallet` 查询（兼容 SimWallet 与 PlayerState.wallet）。 */
export function syncWalletToStateMap(state: SimPlayerRuntime['state'], wallet: AssetWallet): void {
  state.wallet = wallet.balances
}

/** 裁剪已到期的符箓冷却条目（<= nowUnix 或非有限值），若有条目被移除则返回 true。 */
export function pruneExpiredTalismanCooldowns(
  cooldowns: Record<string, number> | null | undefined,
  nowUnix: number,
): boolean {
  if (!cooldowns) return false
  let pruned = false
  for (const key of Object.keys(cooldowns)) {
    const until = cooldowns[key]
    if (!Number.isFinite(until) || until <= nowUnix) {
      delete cooldowns[key]
      pruned = true
    }
  }
  return pruned
}

function resolveAbilityTalismanWave(player: SimPlayerRuntime): {
  allowAbilityTalismans: boolean
  frozenAbilities: SimCombatExpeditionState['playerWaveAbilities']
  firstAbilitySlot: number
  abilitySlotCount: number
} {
  const head = player.actions[0]
  const inActiveCombatWave =
    head !== undefined &&
    head.expedition?.phase === CombatExpeditionPhase.Combat &&
    head.expedition.playerState !== null
  const frozenAbilities = inActiveCombatWave ? (head.expedition!.playerWaveAbilities ?? null) : null
  const activeTraitsForSlotCheck = inActiveCombatWave
    ? head.expedition!.playerState!.traits
    : player.state.traitIds
  const allowAbilityTalismans = canEquipTalismanInAbilitySlot(activeTraitsForSlotCheck)
  const firstAbilitySlot = frozenAbilities !== null ? 0 : 1
  const abilitySlotCount =
    frozenAbilities !== null ? frozenAbilities.length : player.state.abilitySlots.length
  return { allowAbilityTalismans, frozenAbilities, firstAbilitySlot, abilitySlotCount }
}

/** 对应 `ActionExecutionRules.PrepareResourceBoundaryCore`。 */
export function prepareResourceBoundaryCore(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  wallet: AssetWallet,
  computeTargetTicks: bigint,
  events: SimEventTail,
  live: LiveCombatBattle | null,
  consumableSchedule: ConsumableScheduleMode = ConsumableScheduleMode.EventDriven,
): { plan: ResourceBoundaryPlan; instantDeltas: AssetDeltaEntry[] } {
  const nowTicks = player.lastSimulatedAtTicks
  const nowUnix = ticksToUnixSeconds(nowTicks)
  let nextBuffExpiry = Number.POSITIVE_INFINITY
  let changed = false
  if (pruneExpiredTalismanCooldowns(player.state.talismanCooldowns, nowUnix)) {
    player.markDirty(PlayerSectionKind.Combat)
    changed = true
  }
  const activeBuffs = player.state.buffs
  if (activeBuffs.length > 0) {
    for (let i = 0; i < activeBuffs.length; i++) {
      if (activeBuffs[i].expiresAtUnixSeconds < nextBuffExpiry) {
        nextBuffExpiry = activeBuffs[i].expiresAtUnixSeconds
      }
    }
    if (nextBuffExpiry <= nowUnix) {
      if (player.expireBuffs(nowUnix)) changed = true
      nextBuffExpiry = Number.POSITIVE_INFINITY
      for (let i = 0; i < activeBuffs.length; i++) {
        if (activeBuffs[i].expiresAtUnixSeconds < nextBuffExpiry) {
          nextBuffExpiry = activeBuffs[i].expiresAtUnixSeconds
        }
      }
    }
  }
  syncWalletToStateMap(player.state, wallet)
  const barId = getHeadActionBarId(player, catalog)
  if (player.syncDurableConsumableBuffs(catalog, barId)) changed = true
  applyResourceAttributesRuntime(player, catalog)

  const instantDeltas =
    consumableSchedule === ConsumableScheduleMode.EventDriven
      ? []
      : activateInstantConsumables(player, catalog, wallet, nowTicks, events, live)
  if (instantDeltas.length > 0) changed = true

  const waitsForSession =
    player.actions.length > 0 &&
    player.actions[0].participation !== null &&
    !player.isParticipationSessionContainer
  let naturalStep = waitsForSession
    ? Number.POSITIVE_INFINITY
    : 5 - player.state.regenCarrySeconds
  const storage = player.state.fabao
  if (!waitsForSession && storage && storage.fabaoThreshold >= 0 && storage.fabaoMana < storage.maxFabaoMana
      && player.actions[0]?.expedition?.phase !== CombatExpeditionPhase.Combat) {
    const carry = player.state.regenCarrySeconds
    naturalStep = Math.min(naturalStep, Math.floor(carry + 1e-9) + 1 - carry)
  }
  if (Number.isFinite(nextBuffExpiry)) {
    naturalStep = Math.min(naturalStep, secondsUntilUnixBoundary(nowTicks, nowUnix, nextBuffExpiry))
  }
  const totalSec = Number(computeTargetTicks - nowTicks) / Number(TICKS_PER_SECOND)
  let step = Math.min(totalSec, naturalStep)
  const inSoloActiveCombat =
    !waitsForSession &&
    !player.isParticipationSessionContainer &&
    !(player.state as { queuePaused?: boolean }).queuePaused &&
    player.actions.length > 0 &&
    player.actions[0].participation === null &&
    player.actions[0].status !== ActionQueueStatus.Blocked &&
    player.actions[0].expedition?.phase === CombatExpeditionPhase.Combat
  const slots = player.state.autoUseSlots
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i]
    if (!slot.enabled) continue
    const effectiveCooldownUntil =
      slot.itemId && slot.actionType.toLowerCase() === AutoUseBar.Combat
        ? Math.max(
            slot.cooldownUntilUnixSeconds,
            player.state.talismanCooldowns?.[slot.itemId] ?? 0,
          )
        : slot.cooldownUntilUnixSeconds
    if (effectiveCooldownUntil > nowUnix) {
      const untilCooldown = secondsUntilUnixBoundary(
        nowTicks,
        nowUnix,
        effectiveCooldownUntil,
      )
      naturalStep = Math.min(naturalStep, untilCooldown)
      step = Math.min(step, untilCooldown)
    }
    if (inSoloActiveCombat && tryGetCombatSustainedSlot(player, catalog, i) !== null) {
      if (slot.remainingDurationSeconds > 1e-9) {
        // 至少推进到能改变 100ns tick 刻度的最小正步长（1e-7s），避免亚 tick 尾差舍入成 0 步。
        const untilDeplete = Math.max(slot.remainingDurationSeconds, 1e-7)
        naturalStep = Math.min(naturalStep, untilDeplete)
        step = Math.min(step, untilDeplete)
      } else {
        const exp = player.actions[0].expedition
        if (
          exp &&
          exp.playerHitpoints <= 0 &&
          exp.playerRespawnAtSeconds !== null &&
          Number.isFinite(exp.playerRespawnAtSeconds) &&
          exp.playerRespawnAtSeconds > exp.battleElapsedSeconds + 1e-9
        ) {
          // 躺尸期间耗尽的持续槽被存活守卫挂起：在原地复活起身点精确切窗立即补能，对齐在线调度与离线整窗。
          const untilRespawn = Math.max(exp.playerRespawnAtSeconds - exp.battleElapsedSeconds, 1e-7)
          naturalStep = Math.min(naturalStep, untilRespawn)
          step = Math.min(step, untilRespawn)
        }
      }
    }
  }
  const talismanWave = resolveAbilityTalismanWave(player)
  if (talismanWave.allowAbilityTalismans) {
    for (let i = talismanWave.firstAbilitySlot; i < talismanWave.abilitySlotCount; i++) {
      const talismanId =
        talismanWave.frozenAbilities != null
          ? talismanWave.frozenAbilities[i]?.slot.abilityId
          : player.state.abilitySlots[i]?.abilityId
      if (!talismanId || !talismanId.startsWith('item.')) continue
      const talismanCdUntil = player.state.talismanCooldowns?.[talismanId] ?? 0
      if (talismanCdUntil > nowUnix) {
        const untilTalismanCd = secondsUntilUnixBoundary(nowTicks, nowUnix, talismanCdUntil)
        naturalStep = Math.min(naturalStep, untilTalismanCd)
        step = Math.min(step, untilTalismanCd)
      }
    }
  }
  const participation = player.actions[0]?.participation
  if (
    participation &&
    Number.isFinite(participation.endsAtUnixSeconds) &&
    participation.endsAtUnixSeconds > nowUnix
  ) {
    const untilSessionEnd = secondsUntilUnixBoundary(
      nowTicks,
      nowUnix,
      participation.endsAtUnixSeconds,
    )
    naturalStep = Math.min(naturalStep, untilSessionEnd)
    step = Math.min(step, untilSessionEnd)
  }
  // computeTarget 严格在 now 之后但 step 因亚 tick 残差舍入回 nowTicks 时，至少推进 1 tick。
  if (totalSec > 0 && addSecondsExactTicks(nowTicks, step) <= nowTicks) {
    step = Math.min(totalSec, 1e-7)
  }
  return {
    plan: {
      stepSeconds: step,
      isNaturalBoundary: naturalStep <= step + 1e-9,
      changed,
    },
    instantDeltas,
  }
}

/** 永驻/不可到达边界阈值（对齐 `DateTimeOffset.MaxValue.ToUnixTimeMilliseconds() / 1000d - 1`）。 */
export const MAX_UNIX_BOUNDARY_SECONDS = 253_402_300_799.999 - 1

/**
 * 计算从 `nowTicks` 到目标 Unix 秒边界需要推进的最小正秒数（严格对应 `ActionExecutionRules.SecondsUntilUnixBoundary`）。
 * 下游过期、冷却与散场均按 `ticksToUnixSeconds`（整毫秒截断）比较；
 * 若 `addSecondsExactTicks` 后毫秒截断值仍小于 `targetUnix`（如真实 Unix 秒 ~1.79e9 下的 IEEE-754 ULP 负偏或亚毫秒起点），
 * 推进至首个 `ticksToUnixSeconds(candidateTicks) >= targetUnix` 的整毫秒刻度，消除双步分裂与亚毫秒空转。
 */
export function secondsUntilUnixBoundary(
  nowTicks: bigint,
  nowUnix: number,
  targetUnix: number,
): number {
  if (!Number.isFinite(targetUnix) || targetUnix <= nowUnix) return 0
  if (targetUnix >= MAX_UNIX_BOUNDARY_SECONDS) return Number.POSITIVE_INFINITY
  let candidateTicks = addSecondsExactTicks(nowTicks, targetUnix - nowUnix)
  while (candidateTicks <= nowTicks || ticksToUnixSeconds(candidateTicks) < targetUnix) {
    const nextMs = candidateTicks / TICKS_PER_MILLISECOND + 1n
    candidateTicks = nextMs * TICKS_PER_MILLISECOND
  }
  return ticksDiffSeconds(nowTicks, candidateTicks)
}

/** 对应 `ActionExecutionRules.AdvanceIdleSkillResources`。 */
export function advanceIdleSkillResources(
  player: SimPlayerRuntime,
  stepSeconds: number,
): boolean {
  const head = player.actions[0]
  if (head && head.participation !== null && !player.isParticipationSessionContainer) {
    return false
  }
  const expedition = head?.expedition ?? null
  if (expedition?.phase === CombatExpeditionPhase.Combat) return false
  let changed = false
  if (expedition?.allies && expedition.allies.length > 0) {
    const allies = expedition.allies
    const updated: ExpeditionAllyState[] = new Array(allies.length)
    for (let i = 0; i < allies.length; i++) {
      const ally = allies[i]
      const allySkills: CombatSkillStateModel = ally.combatSkills
      const hasSkills = allySkills.cooldowns.length > 0 || allySkills.castingAbilityId !== null
      if (hasSkills) {
        updated[i] = {
          ...ally,
          combatSkills: advanceIdleCombatSkills(allySkills, stepSeconds),
        }
        changed = true
      } else {
        updated[i] = ally
      }
    }
    if (changed && head) {
      head.expedition = { ...expedition, allies: updated }
    }
  }
  const skills = player.state.combatSkills
  if (skills.cooldowns.length === 0 && skills.castingAbilityId === null) {
    return changed
  }
  player.state.combatSkills = advanceIdleCombatSkills(skills, stepSeconds)
  player.markDirty(PlayerSectionKind.Combat)
  return true
}

/** 对应 `ActionExecutionRules.CompleteResourceRegeneration`。 */
export function completeResourceRegeneration(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  stepSeconds: number,
  regenerateAllies = true,
  bonus?: PreparationRegen,
): boolean {
  const head = player.actions[0]
  if (head && head.participation !== null && !player.isParticipationSessionContainer) {
    return false
  }
  const before = player.state.regenCarrySeconds
  player.state.regenCarrySeconds += stepSeconds
  // 搜寻与入战重合时战斗时钟尚未跳动，仍须结算搜寻的最后一拍。
  const entering = head?.expedition?.phase === CombatExpeditionPhase.Combat &&
    head.expedition.battleElapsedSeconds <= 1e-12 && head.expedition.entryPreCombatManapoints != null
  const ownsMana = entering || (head?.expedition?.phase !== CombatExpeditionPhase.Combat && head?.expedition?.phase !== CombatExpeditionPhase.Duel)
  const storage = ownsMana ? player.state.fabao : undefined
  const oldReserve = storage?.jindanMana
  const oldCharge = storage?.fabaoMana
  if (player.state.regenCarrySeconds < 5 - 1e-7) {
    if (!storage || player.state.hitpoints <= 0 || Math.floor(before + 1e-9) === Math.floor(player.state.regenCarrySeconds + 1e-9)) return false
    const cost = chargeFabao(storage, player.state.manapoints, player.state.maxManapoints)
    if (cost <= 0) return false
    player.state.manapoints -= cost
    if (head?.expedition) head.expedition = { ...head.expedition, playerManapoints: player.state.manapoints }
    return true
  }
  player.state.regenCarrySeconds = 0

  const participationSpec = head?.participation?.spec ?? null
  const selfIdx = head?.expedition?.selfIndex ?? -1
  const participant =
    participationSpec && selfIdx >= 0 && selfIdx < participationSpec.members.length
      ? participationSpec.members[selfIdx]
      : null

  let maxHitpoints: number
  let maxManapoints: number
  let hpRegen: number
  let mpRegen: number
  if (participant) {
    maxHitpoints = participant.stats.maxHitpoints
    maxManapoints = participant.stats.maxManapoints
    hpRegen = participant.stats.hpRegen
    mpRegen = participant.stats.mpRegen
  } else {
    const attributes = applyResourceAttributesRuntime(player, catalog)
    maxHitpoints = attributes.maxHitpoints
    maxManapoints = attributes.maxManapoints
    hpRegen = attributes.hpRegen
    mpRegen = attributes.mpRegen
  }

  if (bonus) {
    hpRegen = (hpRegen + bonus.hpFlat) * (1 + bonus.hpPost)
    mpRegen = (mpRegen + bonus.mpFlat) * (1 + bonus.mpPost)
  }
  const hitpoints = player.state.hitpoints
  const manapoints = player.state.manapoints
  const statsBook =
    head?.expedition && player.report ? player.report.combatStats : null

  const entryExpedition =
    !participationSpec &&
    head?.expedition &&
    head.expedition.phase === CombatExpeditionPhase.Combat &&
    head.expedition.battleElapsedSeconds <= 1e-12 &&
    head.expedition.entryPreCombatHitpoints != null &&
    head.expedition.entryPreCombatManapoints != null
      ? head.expedition
      : null
  const baseHp = entryExpedition ? entryExpedition.entryPreCombatHitpoints! : hitpoints
  const baseMp = entryExpedition ? entryExpedition.entryPreCombatManapoints! : manapoints
  const nextBaseHp = baseHp > 0 ? Math.min(maxHitpoints, baseHp + hpRegen) : baseHp
  let nextBaseMp = !ownsMana && player.state.fabao?.maxJindanMana
    ? baseMp : regenerateMana(storage, baseMp, maxManapoints, mpRegen)
  if (storage && baseHp > 0) {
    const available = entering ? Math.min(nextBaseMp, manapoints + nextBaseMp - baseMp) : nextBaseMp
    nextBaseMp -= chargeFabao(storage, available, maxManapoints)
  }
  const hpDelta = nextBaseHp - baseHp
  const mpDelta = nextBaseMp - baseMp
  if (entryExpedition && head) {
    head.expedition = {
      ...entryExpedition,
      entryPreCombatHitpoints: null,
      entryPreCombatManapoints: null,
    }
  } else {
    player.state.hitpoints = nextBaseHp
    player.state.manapoints = nextBaseMp
  }
  if (hpDelta > 0 && statsBook) {
    statsBook.recordHealingKey('player', player.displayName, true, hpDelta)
  }
  if ((hpDelta !== 0 || mpDelta !== 0) && head?.expedition) {
    const expedition = head.expedition
    const inCombat = expedition.phase === CombatExpeditionPhase.Combat
    const nextExpeditionHp = inCombat
      ? (expedition.playerHitpoints > 0
          ? Math.max(0, Math.min(maxHitpoints, expedition.playerHitpoints + hpDelta))
          : expedition.playerHitpoints)
      : player.state.hitpoints
    const nextExpeditionMp = inCombat
      ? Math.max(0, Math.min(maxManapoints, expedition.playerManapoints + mpDelta))
      : player.state.manapoints
    if (inCombat) {
      player.state.hitpoints = nextExpeditionHp
      player.state.manapoints = nextExpeditionMp
    }
    if (
      expedition.playerHitpoints !== nextExpeditionHp ||
      expedition.playerManapoints !== nextExpeditionMp
    ) {
      head.expedition = {
        ...expedition,
        playerHitpoints: nextExpeditionHp,
        playerManapoints: nextExpeditionMp,
      }
    }
  }

  let anyAllyChange = false
  if (
    regenerateAllies &&
    participationSpec &&
    head?.expedition &&
    head.expedition.phase !== CombatExpeditionPhase.Combat &&
    head.expedition.allies &&
    head.expedition.allies.length > 0
  ) {
    const regenAllies = head.expedition.allies
    const updated: ExpeditionAllyState[] = new Array(regenAllies.length)
    for (let i = 0; i < regenAllies.length; i++) {
      const ally = regenAllies[i]
      if (ally.memberIndex >= participationSpec.members.length) {
        updated[i] = ally
        continue
      }
      const member = participationSpec.members[ally.memberIndex]
      const memberStats = member.stats
      const allyHp =
        ally.state.hitpoints > 0
          ? Math.min(memberStats.maxHitpoints, ally.state.hitpoints + memberStats.hpRegen)
          : ally.state.hitpoints
      const allyMp = Math.min(memberStats.maxManapoints, ally.state.manapoints + memberStats.mpRegen)
      if (allyHp > ally.state.hitpoints && statsBook) {
        statsBook.recordHealingKey(
          `ally:${ally.memberIndex}`,
          member.displayName,
          true,
          allyHp - ally.state.hitpoints,
        )
      }
      if (allyHp !== ally.state.hitpoints || allyMp !== ally.state.manapoints) {
        updated[i] = {
          ...ally,
          state: { ...ally.state, hitpoints: allyHp, manapoints: allyMp },
        }
        anyAllyChange = true
      } else {
        updated[i] = ally
      }
    }
    if (anyAllyChange && head.expedition) {
      head.expedition = { ...head.expedition, allies: updated }
    }
  }
  if (player.state.hitpoints === hitpoints && player.state.manapoints === manapoints
    && storage?.jindanMana === oldReserve && storage?.fabaoMana === oldCharge) {
    return anyAllyChange
  }
  player.markDirty(PlayerSectionKind.Combat)
  return true
}

function mergeShengjiZhanfangSnapshotBuff(
  buffs: readonly CombatBuffState[] | null,
  unit: CombatantState,
  nominalHealAmount: number,
): CombatBuffState[] | null {
  if (
    !Number.isFinite(nominalHealAmount) ||
    nominalHealAmount <= 1e-9 ||
    !unit.isAlive ||
    !containsTrait(unit.stats.traits, TraitIds.Shengjizhanfang)
  ) {
    return buffs ? [...buffs] : null
  }
  const gain = normalizeBuffStacks(
    nominalHealAmount * traitLevelScale(unit.stats.traitLevels, TraitIds.Shengjizhanfang),
  )
  if (gain <= 0) return buffs as CombatBuffState[] | null
  const merged = buffs ? buffs.map((b) => ({ ...b })) : []
  const idx = merged.findIndex((b) => b.buffId === BuffIds.Shengjizhanfang)
  const nextStacks = (idx >= 0 ? merged[idx].stacks : 0) + gain
  const state: CombatBuffState = {
    buffId: BuffIds.Shengjizhanfang,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks: nextStacks,
    name: '生机绽放',
    resetOnWave: false,
    missingHitpointsPerStack: 0,
    effects: null,
    statRatios: null,
    sourceUnitId: null,
  }
  if (idx >= 0) merged[idx] = state
  else merged.push(state)
  return merged
}

function syncLiveBattleToEvalDocs(player: SimPlayerRuntime, battle: CombatEncounterState): void {
  player.state.hitpoints = battle.player.hitpoints
  player.state.manapoints = battle.player.manapoints
  const head = player.actions[0]
  if (head?.expedition?.phase === CombatExpeditionPhase.Combat) {
    head.expedition = captureCombatState(battle, head.expedition)
  }
}

export function syncConsumableResourcesToBattle(
  player: SimPlayerRuntime,
  action: SimActionState,
  liveBattle: CombatEncounterState | null,
  combatMaxHitpoints?: number,
  combatMaxManapoints?: number,
  shield?: number,
): void {
  if (liveBattle) {
    const caster = liveBattle.player
    caster.hitpoints = Math.max(0, Math.min(player.state.hitpoints, caster.stats.maxHitpoints))
    caster.manapoints = Math.max(0, Math.min(player.state.manapoints, caster.stats.maxManapoints))
    caster.syncDerivedStacks()
    return
  }
  const snap = action.expedition
  if (!snap || snap.phase !== CombatExpeditionPhase.Combat) return
  const effectiveMaxHp = combatMaxHitpoints ?? player.state.maxHitpoints
  const effectiveMaxMp = combatMaxManapoints ?? player.state.maxManapoints
  const clampedHp = Math.max(0, Math.min(player.state.hitpoints, effectiveMaxHp))
  const clampedMp = Math.max(0, Math.min(player.state.manapoints, effectiveMaxMp))
  action.expedition = {
    ...snap,
    playerHitpoints: clampedHp,
    playerManapoints: clampedMp,
    playerState: snap.playerState
      ? {
          ...snap.playerState,
          hitpoints: clampedHp,
          manapoints: clampedMp,
          shield: shield ?? snap.playerState.shield,
          buffs: syncDerivedBuffStacks(snap.playerState.buffs, effectiveMaxHp, clampedHp),
        }
      : null,
  }
}

function buildConsumableEvalUnits(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  nowUnix?: number,
  liveBattle?: CombatEncounterState | null,
): {
  caster: CombatantState
  target: CombatantState | null
  allies: CombatantState[]
  enemies: CombatantState[]
} {
  const head = player.actions[0]
  const combatPlayerState =
    head?.expedition?.phase === CombatExpeditionPhase.Combat ? head.expedition.playerState : null
  const castingVisible = head?.expedition?.phase === CombatExpeditionPhase.Combat
    && head.expedition.outcome === CombatOutcome.Running
  const casterStats = combatPlayerState
    ? player.resolveAttributesForCombat(
        catalog,
        combatPlayerState.traits,
        combatPlayerState.traitLevels,
      )
    : playerAttributesToCombatantStats(player.resolveAttributes(catalog), player.state.combatExperience)
  const caster = new CombatantState('player', casterStats)
  if (combatPlayerState) {
    caster.fabao = player.state.fabao
    caster.fabaoPaidMana = combatPlayerState.fabaoPaidMana ?? 0
  }
  caster.hitpoints = player.state.hitpoints
  caster.manapoints = player.state.manapoints
  caster.shield = combatPlayerState?.shield ?? 0
  caster.bonusAbsorptionPoints = combatPlayerState?.bonusAbsorptionPoints ?? 0
  const battleBuffs = head?.expedition?.playerState?.buffs
  if (battleBuffs) caster.replaceBuffs(battleBuffs)
  if (castingVisible && combatPlayerState && combatPlayerState.pendingSkillIndex >= 0) {
    const skills = liveBattle?.player.skills
      ?? resolveSoloWaveSkills(player, catalog, head.expedition!.playerWaveAbilities, combatPlayerState.traits)
    caster.projectedCastingAbilityId = readPendingCastingAbilityId(skills, combatPlayerState.pendingSkillIndex)
    const elapsedSec = liveBattle?.elapsedSeconds ?? head.expedition!.battleElapsedSeconds
    const remaining = computeCastingRemainingSeconds(
      skills,
      combatPlayerState.pendingSkillIndex,
      combatPlayerState.nextAttackAtSeconds,
      combatPlayerState.pendingActionDurationSeconds ?? 0,
      caster.buffs,
      caster.effectiveStats.actionSpeedPoints,
      elapsedSec,
    )
    if (Number.isFinite(remaining)) {
      caster.projectedCastingRemainingSeconds = remaining
    }
  }
  const activeBuffs = player.state.buffs
  caster.externalBuffStacks = (buffId) =>
    sumUnmergedActiveBuffStacks(caster.buffs, activeBuffs, buffId, nowUnix)
  const allies = [caster]
  const enemies: CombatantState[] = []
  const dungeon =
    head?.expedition?.dungeonId ? catalog.dungeons.get(head.expedition.dungeonId) ?? null : null
  const weaken = dungeon ? 0 : player.state.nodeBuildingEffects.monsterWeakenRatio
  const spec = head?.participation?.spec ?? null
  const difficulty = spec?.difficulty ?? head?.difficulty ?? 0
  const trueFightPoints = trueFightBonusPoints(
    spec === null && !player.isParticipationSessionContainer, combatPlayerState,
  )
  const maxPartyRealmLevel =
    spec && spec.members.length > 0
      ? Math.max(...spec.members.map((m) => m.realmLevel))
      : player.state.realmLevel
  if (
    head?.expedition?.phase === CombatExpeditionPhase.Combat &&
    head.expedition.enemies &&
    head.expedition.enemies.length > 0
  ) {
    const waveEnemies = head.expedition.enemies
    for (let i = 0; i < waveEnemies.length; i++) {
      const enemy = waveEnemies[i]
      const monster = dungeon
        ? resolveDungeonMonster(catalog, dungeon, enemy.enemyId, difficulty, maxPartyRealmLevel)
        : catalog.monsters.get(enemy.enemyId)
      if (!monster) continue
      const unitStats = scaleWaveMonsterStats(monster.stats, difficulty, dungeon !== null, weaken, trueFightPoints)
      const unit = new CombatantState(`enemy:${i}`, unitStats, monster.skills)
      unit.hitpoints = enemy.state.hitpoints
      unit.manapoints = enemy.state.manapoints
      unit.shield = enemy.state.shield ?? 0
      unit.threat = enemy.state.threat
      unit.threatBonusPoints = enemy.state.threatBonusPoints
      unit.bonusAbsorptionPoints = enemy.state.bonusAbsorptionPoints
      unit.nextAttackAtSeconds = enemy.state.nextAttackAtSeconds
      unit.pendingActionDurationSeconds = enemy.state.pendingActionDurationSeconds ?? 0
      unit.pendingSkillIndex =
        enemy.state.hitpoints > 0 &&
        enemy.state.pendingSkillIndex >= 0 &&
        enemy.state.pendingSkillIndex < monster.skills.length
          ? enemy.state.pendingSkillIndex
          : -1
      if (castingVisible && enemy.state.pendingSkillIndex >= 0 && enemy.pendingAction
        && catalog.triggerCastingAbilityIds.has(enemy.pendingAction)) unit.projectedCastingAbilityId = enemy.pendingAction
      unit.definitionId = enemy.enemyId
      unit.rank = monster.rank
      if (enemy.state.buffs && enemy.state.buffs.length > 0) {
        unit.replaceBuffs(enemy.state.buffs)
      }
      enemies.push(unit)
    }
  }
  let best: CombatantState | null = null
  for (let i = 0; i < enemies.length; i++) {
    if (enemies[i].isAlive && (best === null || enemies[i].effectiveThreat > best.effectiveThreat)) {
      best = enemies[i]
    }
  }
  return { caster, target: best, allies, enemies }
}

/**
 * 扫描单人战斗中启用且就绪的战斗消耗品与术法槽符箓，计算「剩余读条时间」条件最早阈值跨越唤醒时刻（战斗时钟秒）。
 * 严格对应 C# ActionExecutionRules.NextSoloConsumableCastingWakeSeconds。
 */
export function nextSoloConsumableCastingWakeSeconds(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  wallet: AssetWallet,
  battle: CombatEncounterState,
  nowUnix: number,
  pendingSpends: ReadonlyMap<string, number> | null = null,
): number {
  if (battle.outcome !== CombatOutcome.Running || !battle.player.isAlive) {
    return Number.POSITIVE_INFINITY
  }
  if (player.actions.length === 0 || player.actions[0].participation !== null) {
    return Number.POSITIVE_INFINITY
  }
  const slots = player.state.autoUseSlots
  const { allowAbilityTalismans, frozenAbilities, firstAbilitySlot, abilitySlotCount } =
    resolveAbilityTalismanWave(player)
  const totalCandidateCount =
    slots.length + (allowAbilityTalismans ? Math.max(0, abilitySlotCount - firstAbilitySlot) : 0)
  if (totalCandidateCount === 0) return Number.POSITIVE_INFINITY

  let primaryTarget: CombatantState | null = null
  let targetResolved = false
  let next = Number.POSITIVE_INFINITY
  for (let i = 0; i < totalCandidateCount; i++) {
    const isAbilityTalismanSlot = i >= slots.length
    let slotItemId: string | null = null
    let abilitySlotIdx = -1
    let isSustainedSlot = false
    if (!isAbilityTalismanSlot) {
      const slot = slots[i]
      if (!slot.enabled || !slot.itemId || slot.actionType.toLowerCase() !== AutoUseBar.Combat) {
        continue
      }
      slotItemId = slot.itemId
      const checkItem = catalog.items.get(slotItemId)
      const checkDef = checkItem?.consumable
      if (!checkDef || checkDef.durable || !checkDef.usableInBars.has(AutoUseBar.Combat)) {
        continue
      }
      if (checkDef.isContinuous) {
        if (slot.remainingDurationSeconds > 1e-9) continue
        isSustainedSlot = true
      } else {
        const cd = Math.max(
          slot.cooldownUntilUnixSeconds,
          player.state.talismanCooldowns?.[slotItemId] ?? 0,
        )
        if (cd > nowUnix) continue
      }
    } else {
      abilitySlotIdx = i - slots.length + firstAbilitySlot
      const aid =
        frozenAbilities != null
          ? frozenAbilities[abilitySlotIdx]?.slot.abilityId
          : player.state.abilitySlots[abilitySlotIdx]?.abilityId
      if (!aid || !aid.startsWith('item.')) continue
      slotItemId = aid
      if ((player.state.talismanCooldowns?.[slotItemId] ?? 0) > nowUnix) continue
    }

    const item = catalog.items.get(slotItemId)
    const definition = item?.consumable
    if (!item || !definition || definition.durable || !definition.usableInBars.has(AutoUseBar.Combat)) {
      continue
    }
    if (
      isAbilityTalismanSlot &&
      (definition.isContinuous || item.displaySubCategory !== TECHNIQUE_SUBCATEGORY_TALISMAN)
    ) {
      continue
    }
    if (isSustainedSlot && definition.durationSeconds <= 0) continue

    const triggers =
      abilitySlotIdx >= 0 && frozenAbilities != null
        ? (frozenAbilities[abilitySlotIdx]?.triggers ?? definition.triggers ?? [])
        : resolveConsumableTriggers(item.id, definition, player.state.consumableTriggers)
    if (!hasCastingRemainingCondition(triggers)) continue

    const pending = pendingSpends?.get(assetKeyString(item.id, '')) ?? 0
    if (wallet.get(item.id) + pending < 1) continue

    if (!targetResolved) {
      targetResolved = true
      for (let e = 0; e < battle.enemies.length; e++) {
        if (
          battle.enemies[e].isAlive &&
          (primaryTarget === null || battle.enemies[e].effectiveThreat > primaryTarget.effectiveThreat)
        ) {
          primaryTarget = battle.enemies[e]
        }
      }
    }
    const candidate = nextCastingRemainingWakeSeconds(
      triggers,
      battle.player,
      primaryTarget,
      battle.elapsedSeconds,
      true,
    )
    if (candidate < next) next = candidate
  }
  return next
}

function applyStrikeDamageToBattle(
  player: SimPlayerRuntime,
  action: SimActionState,
  targetIndex: number,
  damage: number,
  liveBattle: CombatEncounterState | null,
  attacker: CombatantState,
  target: CombatantState,
  element: number,
): number {
  if (liveBattle && targetIndex < liveBattle.enemies.length) {
    const unit = liveBattle.enemies[targetIndex]
    const settled = applyCombatDamage(liveBattle, liveBattle.player, unit, damage)
    applyRanhun(
      liveBattle.player,
      unit,
      element as CombatElement,
      settled.actual,
      liveBattle.elapsedSeconds,
    )
    if (!liveBattle.enemies.some((e) => e.isAlive)) {
      liveBattle.outcome = CombatOutcome.PlayerWon
      settleWaveEndShields(liveBattle, null)
      player.state.hitpoints = Math.max(0, Math.min(liveBattle.player.hitpoints, player.state.maxHitpoints))
      syncLiveBattleToEvalDocs(player, liveBattle)
    }
    return settled.damage
  }
  const snap = action.expedition
  if (!snap || snap.phase !== CombatExpeditionPhase.Combat || !snap.enemies || targetIndex >= snap.enemies.length) {
    return 0
  }
  const updated = snap.enemies.slice()
  const enemy = updated[targetIndex]
  const res = applyCombatDamage(null, attacker, target, damage)
  applyRanhun(attacker, target, element as CombatElement, res.actual, snap.battleElapsedSeconds)
  const killedTarget = target.hitpoints <= 0
  updated[targetIndex] = {
    ...enemy,
    pendingAction: killedTarget ? null : enemy.pendingAction,
    pendingActionDurationSeconds: killedTarget ? 0 : enemy.pendingActionDurationSeconds,
    state: {
      ...enemy.state,
      hitpoints: target.hitpoints,
      shield: target.shield,
      pendingSkillIndex: killedTarget ? -1 : enemy.state.pendingSkillIndex,
      buffs: target.buffs.map((b) => ({ ...b })),
    },
  }
  let allDead = true
  for (let i = 0; i < updated.length; i++) {
    if (updated[i].state.hitpoints > 0) {
      allDead = false
      break
    }
  }
  let nextPlayerHitpoints = snap.playerHitpoints
  let nextPlayerState = snap.playerState
  if (allDead && snap.playerState) {
    const ps = snap.playerState
    // 血气化盾波末回血不再吃治疗增幅，按剩余护盾 1:1 转化并按额定盾值叠加生机绽放层数。
    const shieldValue =
      (ps.shield ?? 0) > 1e-9 &&
      ps.hitpoints > 1e-12 &&
      containsTrait(attacker.stats.traits, TraitIds.Xueqihuadun)
        ? (ps.shield ?? 0)
        : 0
    const capped =
      shieldValue > 0
        ? Math.min(attacker.stats.maxHitpoints, ps.hitpoints + shieldValue)
        : ps.hitpoints
    const shieldHeal = Math.max(0, capped - ps.hitpoints)
    if (shieldHeal > 0 && player.report) {
      player.report.combatStats.recordHealingKey('player', player.displayName, false, shieldHeal, TraitIds.Xueqihuadun)
    }
    const clamped = Math.max(0, Math.min(capped, player.state.maxHitpoints))
    if (clamped > player.state.hitpoints) {
      player.state.hitpoints = clamped
    }
    let nextBuffs = syncDerivedBuffStacks(ps.buffs, attacker.stats.maxHitpoints, capped)
    if (shieldValue > 1e-9) {
      nextBuffs = mergeShengjiZhanfangSnapshotBuff(nextBuffs, attacker, shieldValue)
    }
    nextPlayerHitpoints = capped
    nextPlayerState = {
      ...ps,
      hitpoints: capped,
      shield: 0,
      buffs: nextBuffs,
    }
  }
  action.expedition = {
    ...snap,
    enemies: updated,
    outcome: allDead ? CombatOutcome.PlayerWon : snap.outcome,
    playerHitpoints: nextPlayerHitpoints,
    playerState: nextPlayerState,
  }
  return res.damage
}

function applySnapshotChannelingAttacked(
  action: SimActionState,
  targetIndex: number,
  evalCaster: CombatantState,
  evalTarget: CombatantState,
): void {
  const snap = action.expedition
  if (
    !snap ||
    snap.phase !== CombatExpeditionPhase.Combat ||
    !snap.enemies ||
    targetIndex >= snap.enemies.length ||
    !evalTarget.isAlive
  ) {
    return
  }
  notifyUnitAttacked(null, evalCaster, evalTarget, snap.battleElapsedSeconds)
  const updated = snap.enemies.slice()
  const enemy = updated[targetIndex]
  updated[targetIndex] = {
    ...enemy,
    state: {
      ...enemy.state,
      buffs: evalTarget.buffs.map((b) => ({ ...b })),
    },
  }
  action.expedition = { ...snap, enemies: updated }
}

function applyStrikeTargetEffects(
  action: SimActionState,
  targetIndex: number,
  ranhunStacks: number,
  onHitBuff: Record<string, unknown> | null,
  itemId: string,
  liveBattle: CombatEncounterState | null,
  evalCaster: CombatantState,
  evalTarget: CombatantState,
): void {
  if (liveBattle && targetIndex < liveBattle.enemies.length) {
    const unit = liveBattle.enemies[targetIndex]
    if (ranhunStacks > 0 && unit.isAlive) {
      addRanhunStacks(liveBattle.player, unit, ranhunStacks, liveBattle.elapsedSeconds, liveBattle)
    }
    if (onHitBuff !== null && unit.isAlive) {
      grantAbilityBuff(
        onHitBuff,
        liveBattle.player,
        unit,
        liveBattle.elapsedSeconds,
        1.0,
        itemId,
        liveBattle,
        false,
      )
    }
    notifyUnitAttacked(liveBattle, liveBattle.player, unit, liveBattle.elapsedSeconds)
    return
  }
  const snap = action.expedition
  if (!snap || snap.phase !== CombatExpeditionPhase.Combat || !snap.enemies || targetIndex >= snap.enemies.length) {
    return
  }
  if (ranhunStacks > 0 && evalTarget.isAlive) {
    addRanhunStacks(evalCaster, evalTarget, ranhunStacks, snap.battleElapsedSeconds)
  }
  if (onHitBuff !== null && evalTarget.isAlive) {
    grantAbilityBuff(
      onHitBuff,
      evalCaster,
      evalTarget,
      snap.battleElapsedSeconds,
      1.0,
      itemId,
      null,
      false,
    )
  }
  if (evalTarget.isAlive) {
    notifyUnitAttacked(null, evalCaster, evalTarget, snap.battleElapsedSeconds)
  }
  const updated = snap.enemies.slice()
  const enemy = updated[targetIndex]
  updated[targetIndex] = {
    ...enemy,
    state: {
      ...enemy.state,
      buffs: evalTarget.buffs.map((b) => ({ ...b })),
    },
  }
  action.expedition = { ...snap, enemies: updated }
}

/** 对应 `ActionExecutionRules.ActivateInstantConsumables`。 */
export function activateInstantConsumables(
  player: SimPlayerRuntime,
  catalog: GameDataCatalog,
  wallet: AssetWallet,
  atTicks: bigint,
  events: SimEventTail,
  live: LiveCombatBattle | null = null,
  liveState: CombatEncounterState | null = null,
  pendingSpends: ReadonlyMap<string, number> | null = null,
  wakeDelta: CombatFactDelta | null = null,
): AssetDeltaEntry[] {
  if (player.actions.length === 0) return []
  const head = player.actions[0]
  if (head.participation !== null) return []

  const slots = player.state.autoUseSlots
  let anyEnabled = false
  for (let i = 0; i < slots.length; i++) {
    if (slots[i].enabled) {
      anyEnabled = true
      break
    }
  }
  const {
    allowAbilityTalismans,
    frozenAbilities,
    firstAbilitySlot,
    abilitySlotCount,
  } = resolveAbilityTalismanWave(player)
  let anyAbilityTalisman = false
  if (allowAbilityTalismans) {
    for (let i = firstAbilitySlot; i < abilitySlotCount; i++) {
      const aid =
        frozenAbilities != null
          ? frozenAbilities[i]?.slot.abilityId
          : player.state.abilitySlots[i]?.abilityId
      if (aid && aid.startsWith('item.')) {
        anyAbilityTalisman = true
        break
      }
    }
  }
  if (!anyEnabled && !anyAbilityTalisman) return []

  let liveBattle: CombatEncounterState | null = liveState
  if (!liveBattle && live && head.expedition) {
    const entry = live.tryReuse(head, head.expedition)
    if (entry) liveBattle = entry.battle
  }
  // 同一窗口内倒地或复活后，行动快照的气血可能滞后；战内按实时存活状态判定。
  if (liveBattle ? !liveBattle.player.isAlive || liveBattle.player.isTimeFrozen : player.state.hitpoints <= 0) return []
  const actionBarId = getHeadActionBarId(player, catalog)
  const deltas: AssetDeltaEntry[] = []
  const now = ticksToUnixSeconds(atTicks)

  let evalCaster: CombatantState | null = null
  let evalTarget: CombatantState | null = null
  let evalAllies: CombatantState[] | null = null
  let evalEnemies: CombatantState[] | null = null
  let liveSynced = false

  const ensureLiveSynced = () => {
    if (liveSynced) return
    liveSynced = true
    if (liveBattle) syncLiveBattleToEvalDocs(player, liveBattle)
    else live?.flush()
  }

  const ensureEvalContext = () => {
    if (evalCaster !== null) return
    ensureLiveSynced()
    const ctx = buildConsumableEvalUnits(player, catalog, now, liveBattle)
    evalCaster = ctx.caster
    evalTarget = ctx.target
    evalAllies = ctx.allies
    evalEnemies = ctx.enemies
  }

  const totalCandidateCount =
    slots.length + (anyAbilityTalisman ? Math.max(0, abilitySlotCount - firstAbilitySlot) : 0)
  for (let i = 0; i < totalCandidateCount; i++) {
    const isAbilityTalismanSlot = i >= slots.length
    let abilitySlotIdx = -1
    let slot = slots[0]
    let slotItemId: string | null = null
    let slotCooldownUntil = 0
    if (!isAbilityTalismanSlot) {
      slot = slots[i]
      if (
        !slot.enabled ||
        slot.itemId === null ||
        actionBarId === null ||
        slot.actionType.toLowerCase() !== actionBarId.toLowerCase()
      ) {
        continue
      }
      slotCooldownUntil =
        actionBarId.toLowerCase() === AutoUseBar.Combat
          ? Math.max(
              slot.cooldownUntilUnixSeconds,
              player.state.talismanCooldowns?.[slot.itemId] ?? 0,
            )
          : slot.cooldownUntilUnixSeconds
      if (slotCooldownUntil > now) {
        continue
      }
      slotItemId = slot.itemId
    } else {
      if (!actionBarId || actionBarId.toLowerCase() !== AutoUseBar.Combat) continue
      abilitySlotIdx = firstAbilitySlot + (i - slots.length)
      slotItemId =
        (frozenAbilities != null
          ? frozenAbilities[abilitySlotIdx]?.slot.abilityId
          : player.state.abilitySlots[abilitySlotIdx]?.abilityId) ?? null
      if (!slotItemId || !slotItemId.startsWith('item.')) continue
      slotCooldownUntil = player.state.talismanCooldowns?.[slotItemId] ?? 0
      if (slotCooldownUntil > now) continue
    }
    const item = catalog.items.get(slotItemId)
    if (!item || !item.consumable || item.consumable.isContinuous || item.consumable.durable) {
      continue
    }
    if (isAbilityTalismanSlot && item.displaySubCategory !== TECHNIQUE_SUBCATEGORY_TALISMAN) {
      continue
    }
    const definition = item.consumable
    if (!definition.usableInBars.has(actionBarId)) continue
    const rawItem = catalog.rawItems.get(item.id)
    const rawCons = rawItem?.consumable as Record<string, unknown> | undefined
    if (!rawCons) continue

    const triggers =
      abilitySlotIdx >= 0 && frozenAbilities != null
        ? (frozenAbilities[abilitySlotIdx]?.triggers ?? definition.triggers ?? [])
        : resolveConsumableTriggers(
            item.id,
            definition,
            player.state.consumableTriggers,
          )
    if (wakeDelta !== null) {
      const baseMask = resolveTriggerListWakeMask(triggers, false)
      const withMana =
        definition.strike !== null || definition.manaCostRatio > 0
          ? unionWakeMask(baseMask, { ...EMPTY_WAKE_MASK, self: UnitChannel.Mana })
          : baseMask
      const withHp =
        definition.strike !== null && definition.strike.hitpointCostRatio > 0
          ? unionWakeMask(withMana, { ...EMPTY_WAKE_MASK, self: UnitChannel.Hp })
          : withMana
      const mask = unionWakeMask(withHp, {
        ...EMPTY_WAKE_MASK,
        self: UnitChannel.Alive,
        facts: BattleFact.External,
      })
      const selfIdx = liveBattle?.selfIndex ?? 0
      if (!wakeMaskWakesOn(mask, wakeDelta, selfIdx)) continue
    }

    if (triggers.length > 0) {
      ensureEvalContext()
      const elapsedSec = head.expedition?.battleElapsedSeconds ?? 0
      if (!evaluateTriggers(triggers, evalCaster!, evalTarget, evalAllies!, evalEnemies!, elapsedSec)) {
        continue
      }
    }

    let consumed = 0
    for (let j = 0; j < deltas.length; j++) {
      if (deltas[j].itemId === item.id && deltas[j].variant === '') {
        consumed += deltas[j].quantityDelta
      }
    }
    if (pendingSpends) {
      const pending = pendingSpends.get(assetKeyString(item.id, ''))
      if (pending !== undefined) consumed += pending
    }
    if (wallet.get(item.id, '') + consumed < 1) continue

    const hp = typeof rawCons.hitpointRestore === 'number' ? rawCons.hitpointRestore : 0
    const hpRegenRatio =
      typeof rawCons.hitpointRestoreRegenRatio === 'number' ? rawCons.hitpointRestoreRegenRatio : 0
    const mp = typeof rawCons.manapointRestore === 'number' ? rawCons.manapointRestore : 0
    const shieldMaxHpRatio =
      typeof rawCons.shieldMaxHpRatio === 'number' ? rawCons.shieldMaxHpRatio : 0
    const hasCleanse = definition.cleanseAllDebuffs || definition.cleanseDebuffCount > 0
    const rawBuffs = Array.isArray(rawCons.buffs)
      ? (rawCons.buffs as Record<string, unknown>[])
      : null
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
    if (definition.cooldownSeconds <= 0) {
      throw new Error('自动即时消耗品必须配置正冷却。')
    }
    if (!rawBuffs && hp === 0 && hpRegenRatio === 0 && mp === 0 && shieldMaxHpRatio === 0 && !hasCleanse && definition.strike === null) continue
    if (
      (shieldMaxHpRatio > 0 || hasCleanse || hasCombatOnlyBlockBuff) &&
      (!rawBuffs || hasCombatOnlyBlockBuff) &&
      hp === 0 &&
      hpRegenRatio === 0 &&
      mp === 0 &&
      definition.strike === null
    ) {
      const combatRunning =
        liveBattle !== null
          ? liveBattle.outcome === CombatOutcome.Running
          : head.expedition?.phase === CombatExpeditionPhase.Combat &&
            head.expedition.outcome === CombatOutcome.Running
      if (!combatRunning) continue
    }

    const inColdCombatSnapshot =
      liveBattle === null && head.expedition?.phase === CombatExpeditionPhase.Combat
    if (
      evalCaster === null &&
      (definition.strike !== null ||
        definition.manaCostRatio > 0 ||
        definition.currentManaCostRatio > 0 ||
        hpRegenRatio > 0 ||
        shieldMaxHpRatio > 0 ||
        (inColdCombatSnapshot && (hp > 0 || mp > 0)) ||
        item.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN)
    ) {
      ensureEvalContext()
    } else if (evalCaster === null) {
      ensureLiveSynced()
    }
    type ActiveCaster = NonNullable<typeof liveBattle>['player']
    const currentEvalCaster = evalCaster as ActiveCaster | null
    const stats = currentEvalCaster?.stats ?? player.resolveAttributes(catalog)
    const invokeFormations = item.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN &&
      ((liveBattle?.player.stats.equipmentPassives ?? currentEvalCaster?.stats.equipmentPassives ?? 0) & EquipmentPassives.FuyinZhuzhen) !== 0
    if (invokeFormations && !liveBattle && head.expedition?.phase === CombatExpeditionPhase.Combat) {
      const encounter = resolveEncounterOrDungeon(catalog, head.expedition.encounterId)
      if (!encounter) throw new Error(`远征状态引用的遭遇或追忆副本 ${head.expedition.encounterId} 不存在。`)
      liveBattle = restoreCombatBattle(player, head, encounter, catalog)
    }
    const scale = 1 + (stats.consumableEffectPoints ?? 0) / 100
    const cooldown = resolveConsumableCooldownSeconds(item, definition, currentEvalCaster?.stats.traits,
      currentEvalCaster?.stats.traitLevels, stats.consumableCooldownReductionPoints)
    // 本地模拟行动使用稳定的字符串 ID，按行动、物品、槽位和使用时刻隔离免耗判定。
    const spendItem = () => {
      const slotIndex = isAbilityTalismanSlot ? abilitySlotIdx : slot.slotIndex
      if (stats.consumableSavePoints > 0 && deterministicRollNext(createSeed(head.id, 0) ^ createSeed(item.id, 0),
        BigInt(slotIndex), now, 0x11a9) < stats.consumableSavePoints / 100) return null
      deltas.push({ itemId: item.id, variant: '', quantityDelta: -1 })
      player.recordStats(now, { lostItem: item.id, lostQuantity: 1 })
      return { [item.id]: -1 }
    }
    const commitSlotCooldown = () => {
      const nextCooldownUntil = now + cooldown
      if (actionBarId !== null) {
        const barLower = actionBarId.toLowerCase()
        const uniqueEffect = definition.uniqueEffectType
        let mutatedSlots = false
        for (let sIdx = 0; sIdx < slots.length; sIdx++) {
          const other = slots[sIdx]
          if (!other.itemId || other.actionType.toLowerCase() !== barLower) continue
          const sameItem = other.itemId === item.id
          const otherConsumable =
            !sameItem && uniqueEffect > 0
              ? catalog.items.get(other.itemId)?.consumable
              : null
          const sameUniqueEffect =
            uniqueEffect > 0 && otherConsumable?.uniqueEffectType === uniqueEffect
          if (!sameItem && !sameUniqueEffect) continue
          if (nextCooldownUntil > other.cooldownUntilUnixSeconds) {
            slots[sIdx] = { ...other, cooldownUntilUnixSeconds: nextCooldownUntil }
            mutatedSlots = true
          }
        }
        if (mutatedSlots) {
          player.markDirty(PlayerSectionKind.Settings)
        }
      }
      if (isAbilityTalismanSlot || item.displaySubCategory === TECHNIQUE_SUBCATEGORY_TALISMAN) {
        const map = (player.state.talismanCooldowns ??= {})
        const prev = map[item.id] ?? 0
        map[item.id] = Math.max(prev, nextCooldownUntil)
        player.markDirty(PlayerSectionKind.Combat)
      }
    }

    if (definition.strike !== null) {
      const strike = definition.strike
      ensureEvalContext()
      const manaCost = resolveConsumableManaCost(item, strike.manaCostRatio, evalCaster!.stats)
      if (player.state.manapoints < manaCost - 1e-9) continue
      const hpCost = resolveConsumableHitpointCost(strike.hitpointCostRatio, player.state.hitpoints)
      if (player.state.hitpoints < hpCost - 1e-9) continue
      const isAoE = strike.targetType === 'allEnemies'
      if (isAoE) {
        let anyAliveEnemy = false
        for (let e = 0; e < evalEnemies!.length; e++) {
          if (evalEnemies![e].isAlive) {
            anyAliveEnemy = true
            break
          }
        }
        if (!anyAliveEnemy) continue
      } else {
        if (evalTarget === null || evalEnemies!.indexOf(evalTarget) < 0) continue
      }

      const hpBeforeStrikeCost = player.state.hitpoints
      const mpBeforeStrikeCost = player.state.manapoints
      player.state.manapoints = Math.max(0, mpBeforeStrikeCost - manaCost)
      player.state.hitpoints = Math.max(0, player.state.hitpoints - hpCost)
      const hpSpentStrikeCost = hpBeforeStrikeCost - player.state.hitpoints
      const strikeCaster = evalCaster as ActiveCaster | null
      const payer = liveBattle?.player ?? strikeCaster
      if (payer && manaCost > 0) onManaSpent(payer, mpBeforeStrikeCost - player.state.manapoints)
      syncConsumableResourcesToBattle(player, head, liveBattle, strikeCaster?.stats.maxHitpoints, strikeCaster?.stats.maxManapoints, payer?.shield)
      if (hpSpentStrikeCost > 0 && liveBattle) {
        onUnitHpLost(liveBattle, liveBattle.player, hpSpentStrikeCost, liveBattle.elapsedSeconds, true)
        interruptDeadUnits(liveBattle)
        if (liveBattle.enemies.every((e) => !e.isAlive) && liveBattle.outcome === CombatOutcome.Running) {
          liveBattle.outcome = CombatOutcome.PlayerWon
          settleWaveEndShields(liveBattle, null)
        }
      }
      if (hpCost > 0 && strikeCaster) {
        strikeCaster.hitpoints = player.state.hitpoints
        strikeCaster.manapoints = player.state.manapoints
        strikeCaster.syncDerivedStacks()
      }

      const hasDirectDamage =
        strike.manaDamageRatio > 0 ||
        strike.hitpointDamageRatio > 0 ||
        strike.spellAttackRatio > 0 ||
        strike.physicalAttackRatio > 0 ||
        strike.flatDamage > 0
      const ranhunStacks = resolveConsumableRanhunStacks(item, strike, evalCaster!.effectiveStats)
      const strikeElement = resolveUnitElement(
        evalCaster!,
        strike.element as CombatElement,
      )
      const rawPower = hasDirectDamage
        ? resolveConsumableStrikePower(item, strike, evalCaster!.effectiveStats)
        : 0
      const strikeStats: CombatantStats = {
        ...evalCaster!.effectiveStats,
        attackPower: rawPower,
        damageKind: strike.damageKind as CombatantStats['damageKind'],
        element: strikeElement,
        totalDamageBonusPoints:
          evalCaster!.stats.totalDamageBonusPoints +
          evalCaster!.buffTotal(BuffEffectChannel.DamageBonusPoints),
      }
      let totalDamage = 0
      let anyHit = false
      let anyCrit = false
      const seed = liveBattle?.seed ?? head.expedition?.seed ?? 0n
      const rollBase =
        (liveBattle?.player.attackCount ?? head.expedition?.playerAttackCount ?? 0) +
        (liveBattle?.sequence ?? 0)
      for (let eIdx = 0; eIdx < evalEnemies!.length; eIdx++) {
        const evalFoe = evalEnemies![eIdx]
        if (!evalFoe.isAlive) continue
        if (!isAoE && evalFoe !== evalTarget) continue
        let strikeHit = true
        if (hasDirectDamage) {
          const liveTargetForFormula =
            liveBattle && eIdx < liveBattle.enemies.length ? liveBattle.enemies[eIdx] : evalFoe
          const strikeAttacker = liveBattle?.player ?? evalCaster!
          strikeHit = rollTalismanHit(seed, 0n, rollBase + eIdx, strikeAttacker, liveTargetForFormula)
          if (strikeHit) {
            anyHit = true
            const isCrit = rollTalismanCrit(
              seed,
              0n,
              rollBase + eIdx,
              strikeAttacker,
              liveTargetForFormula,
            )
            if (isCrit) anyCrit = true
            const isTalisman = item.displaySubCategory === 'talisman'
            let dmg = resolveStrikeDamage(strikeStats, liveTargetForFormula, isCrit, isTalisman)
            dmg = applyStrikeDamageToBattle(
              player,
              head,
              eIdx,
              dmg,
              liveBattle,
              evalCaster!,
              evalFoe,
              strikeElement,
            )
            totalDamage += dmg
            const strikeDefId = evalFoe.definitionId
            if (strikeDefId && player.report) {
              const book = player.report.combatStats
              book.register('player', player.displayName)
              const strikeMonster = catalog.monsters.get(strikeDefId)
              book.register(`monster:${strikeDefId}`, strikeMonster ? strikeMonster.name : strikeDefId)
              book.recordHitKey(
                'player',
                `monster:${strikeDefId}`,
                liveTargetForFormula.incomingDamageKind(strikeStats.damageKind),
                dmg,
                Math.max(0, rawPower - dmg),
                strikeElement,
                item.id,
              )
            }
          }
        }
        if (strikeHit && (ranhunStacks > 0 || strike.onHitBuff !== null)) {
          applyStrikeTargetEffects(
            head,
            eIdx,
            ranhunStacks,
            strike.onHitBuff,
            item.id,
            liveBattle,
            evalCaster!,
            evalFoe,
          )
        } else if (liveBattle && eIdx < liveBattle.enemies.length) {
          notifyUnitAttacked(
            liveBattle,
            liveBattle.player,
            liveBattle.enemies[eIdx],
            liveBattle.elapsedSeconds,
          )
        } else if (!liveBattle) {
          applySnapshotChannelingAttacked(head, eIdx, evalCaster!, evalFoe)
        }
      }
      if (liveBattle) {
        if (invokeFormations) {
          const targets = isAoE ? liveBattle.enemies : [liveBattle.enemies[evalEnemies!.indexOf(evalTarget!)]]
          onTalismanUsed(liveBattle, liveBattle.player, targets)
        }
        interruptDeadUnits(liveBattle)
        syncLiveBattleToEvalDocs(player, liveBattle)
      }
      commitSlotCooldown()
      player.markDirty(PlayerSectionKind.Combat)
      player.markDirty(PlayerSectionKind.ActionQueue)
      const itemDeltas = spendItem()
      evalCaster = null
      liveSynced = false
      const strikeMsg = hasDirectDamage
        ? anyHit
          ? `自动使用 ${item.name}，造成 ${formatTrimmedFixed(totalDamage, 2)} 点伤害${anyCrit ? '（暴击）' : ''}。`
          : `自动使用 ${item.name}，被目标闪避。`
        : ranhunStacks > 0
          ? `自动使用 ${item.name}，施加 ${formatTrimmedFixed(ranhunStacks, 2)} 层燃烧。`
          : `自动使用 ${item.name}。`
      events.add({
        atTicks,
        code: 'auto-use.activated',
        message: strikeMsg,
        actionId: null,
        itemDeltas,
      })
      continue
    }

    let targetCombatUnit: ActiveCaster | null =
      liveBattle?.player ??
      (head.expedition?.phase === CombatExpeditionPhase.Combat
        ? (evalCaster as ActiveCaster | null)
        : null)

    if (definition.manaCostRatio > 0 || definition.currentManaCostRatio > 0) {
      ensureEvalContext()
      targetCombatUnit =
        liveBattle?.player ??
        (head.expedition?.phase === CombatExpeditionPhase.Combat
          ? (evalCaster as ActiveCaster | null)
          : null)
      const fixedManaCost =
        definition.manaCostRatio > 0
          ? resolveConsumableManaCost(
              item,
              definition.manaCostRatio,
              (targetCombatUnit ?? evalCaster!).stats,
            )
          : 0
      const availableMana = targetCombatUnit ? targetCombatUnit.manapoints : player.state.manapoints
      if (fixedManaCost > 0 && availableMana < fixedManaCost - 1e-9) continue
      const currentManaCost =
        definition.currentManaCostRatio > 0
          ? Math.max(0, availableMana) * definition.currentManaCostRatio
          : 0
      const totalManaCost = fixedManaCost + currentManaCost
      if (totalManaCost > 0) {
        const nextMana = Math.max(0, availableMana - totalManaCost)
        if (targetCombatUnit) {
          targetCombatUnit.manapoints = nextMana
          onManaSpent(targetCombatUnit, availableMana - nextMana)
        }
        player.state.manapoints = nextMana
      }
    }

    const totalHpRestore = resolveConsumableHitpointRestore(hp, hpRegenRatio, targetCombatUnit ?? evalCaster) * scale
    let healed = 0
    if (targetCombatUnit) {
      const hpBefore = targetCombatUnit.hitpoints
      targetCombatUnit.hitpoints = Math.min(
        targetCombatUnit.stats.maxHitpoints,
        targetCombatUnit.hitpoints + totalHpRestore,
      )
      targetCombatUnit.manapoints = Math.min(
        targetCombatUnit.stats.maxManapoints,
        targetCombatUnit.manapoints + mp * scale,
      )
      targetCombatUnit.syncDerivedStacks()
      healed = targetCombatUnit.hitpoints - hpBefore
      player.state.hitpoints = targetCombatUnit.hitpoints
      player.state.manapoints = targetCombatUnit.manapoints
    } else {
      const hpBefore = player.state.hitpoints
      player.state.hitpoints = Math.min(player.state.maxHitpoints, player.state.hitpoints + totalHpRestore)
      player.state.manapoints = Math.min(player.state.maxManapoints, player.state.manapoints + mp * scale)
      healed = player.state.hitpoints - hpBefore
    }
    if (healed > 0) {
      const def = catalog.actions.get(head.actionId)
      player.ensureActionReport(head.id, head.actionId, def ? def.name : head.actionId)
      if (player.report) {
        player.report.combatStats.recordHealingKey(
          'player',
          player.displayName,
          false,
          healed,
          item.id,
        )
      }
    }
    const postHealCaster = targetCombatUnit ?? (evalCaster as ActiveCaster | null)
    syncConsumableResourcesToBattle(
      player,
      head,
      liveBattle,
      targetCombatUnit?.stats.maxHitpoints,
      targetCombatUnit?.stats.maxManapoints,
      targetCombatUnit?.shield,
    )
    if (totalHpRestore > 1e-9 && targetCombatUnit) {
      if (liveBattle && liveBattle.outcome === CombatOutcome.Running) {
        addShengjiZhanfangStacks(liveBattle, liveBattle.player, totalHpRestore)
      } else if (
        !liveBattle &&
        head.expedition?.phase === CombatExpeditionPhase.Combat &&
        head.expedition.outcome === CombatOutcome.Running &&
        head.expedition.playerState
      ) {
        const mergedBuffs = mergeShengjiZhanfangSnapshotBuff(
          head.expedition.playerState.buffs,
          targetCombatUnit,
          totalHpRestore,
        )
        if (mergedBuffs !== head.expedition.playerState.buffs) {
          head.expedition = {
            ...head.expedition,
            playerState: { ...head.expedition.playerState, buffs: mergedBuffs },
          }
          player.markDirty(PlayerSectionKind.ActionQueue)
        }
      }
    }
    const shieldGain =
      shieldMaxHpRatio > 0 && postHealCaster !== null ? postHealCaster.stats.maxHitpoints * shieldMaxHpRatio * scale : 0
    if (shieldGain > 0) {
      if (liveBattle && liveBattle.outcome === CombatOutcome.Running && liveBattle.player.isAlive) {
        liveBattle.player.shield += shieldGain
      }
      if (
        head.expedition?.phase === CombatExpeditionPhase.Combat &&
        head.expedition.outcome === CombatOutcome.Running &&
        head.expedition.playerState
      ) {
        head.expedition = {
          ...head.expedition,
          playerState: {
            ...head.expedition.playerState,
            shield: (head.expedition.playerState.shield ?? 0) + shieldGain,
          },
        }
        player.markDirty(PlayerSectionKind.ActionQueue)
      }
    }
    let cleansedNames: string[] | null = null
    if (hasCleanse) {
      if (liveBattle && liveBattle.outcome === CombatOutcome.Running && liveBattle.player.isAlive) {
        cleansedNames = liveBattle.player.cleanseDebuffs(
          definition.cleanseDebuffCount,
          definition.cleanseAllDebuffs,
        )
        if (cleansedNames.length > 0 && head.expedition?.playerState) {
          head.expedition = {
            ...head.expedition,
            playerState: {
              ...head.expedition.playerState,
              buffs: liveBattle.player.buffs.map((b) => ({ ...b })),
            },
          }
          player.markDirty(PlayerSectionKind.ActionQueue)
        }
      } else if (
        head.expedition?.phase === CombatExpeditionPhase.Combat &&
        head.expedition.outcome === CombatOutcome.Running &&
        head.expedition.playerState
      ) {
        const res = cleanseSnapshotDebuffs(
          head.expedition.playerState.buffs,
          definition.cleanseDebuffCount,
          definition.cleanseAllDebuffs,
        )
        cleansedNames = res.removedNames
        if (res.removedNames.length > 0) {
          head.expedition = {
            ...head.expedition,
            playerState: {
              ...head.expedition.playerState,
              buffs: res.nextBuffs,
            },
          }
          player.markDirty(PlayerSectionKind.ActionQueue)
        }
      }
    }
    if (rawBuffs) {
      for (const buff of rawBuffs) {
        // 纯战斗符咒由战斗携带态跨波，不能同时写入按绝对时间到期的战外池。
        const effects = parseConsumableEffects(buff, stats.consumableEffectPoints)
        if (!usesWallClock(effects, buff.clockScope)) continue
        const buffId = String(buff.buffId)
        const duration = typeof buff.durationSeconds === 'number' ? buff.durationSeconds : 0
        const name = typeof buff.name === 'string' ? buff.name : buffId
        const proposedActiveExp = now + duration
        const existingActive = player.state.buffs.find((current) => current.buffId === buffId)
        const mergedActiveExp =
          existingActive && Number.isFinite(existingActive.expiresAtUnixSeconds)
            ? Math.max(existingActive.expiresAtUnixSeconds, proposedActiveExp)
            : proposedActiveExp
        for (let k = player.state.buffs.length - 1; k >= 0; k--) {
          if (player.state.buffs[k].buffId === buffId) player.state.buffs.splice(k, 1)
        }
        player.state.buffs.push({
          buffId,
          expiresAtUnixSeconds: mergedActiveExp,
          stacks: 1,
          name,
          sourceItemId: item.id,
          effects,
          statRatios: null,
        })
      }
      if (head.expedition?.phase === CombatExpeditionPhase.Combat) {
        const battleExp = head.expedition
        const battleBuffs: CombatBuffState[] = []
        for (const buff of rawBuffs) {
          const duration = typeof buff.durationSeconds === 'number' ? buff.durationSeconds : 0
          if (duration <= 0) continue
          const buffId = String(buff.buffId)
          const name = typeof buff.name === 'string' ? buff.name : buffId
          const effects = parseConsumableEffects(buff, stats.consumableEffectPoints)
          battleBuffs.push({
            buffId,
            expiresAtSeconds: battleExp.battleElapsedSeconds + duration,
            stacks: 1,
            name,
            resetOnWave: usesWallClock(effects, buff.clockScope) || buff.resetOnWave === true ||
              (typeof buff.nextHitDamageBlockRatio === 'number' && buff.nextHitDamageBlockRatio > 0),
            missingHitpointsPerStack: 0,
            effects,
            statRatios: null,
            sourceUnitId: null,
          })
        }
        if (battleBuffs.length > 0) {
          if (liveBattle) {
            const liveUnit = liveBattle.player
            for (const bb of battleBuffs) {
              const proposedExp =
                liveBattle.elapsedSeconds + (bb.expiresAtSeconds - battleExp.battleElapsedSeconds)
              const existingBattleBuff = liveUnit.buffs.find((b) => b.buffId === bb.buffId)
              liveUnit.setBuff({
                ...bb,
                expiresAtSeconds: mergeBuffExpiry(existingBattleBuff?.expiresAtSeconds, proposedExp),
              })
            }
          }
          if (head.expedition.playerState) {
            const ps = head.expedition.playerState
            const merged = ps.buffs && ps.buffs.length > 0 ? ps.buffs.slice() : []
            for (const bb of battleBuffs) {
              const prev = merged.find((current) => current.buffId === bb.buffId)
              const mergedExp = mergeBuffExpiry(prev?.expiresAtSeconds, bb.expiresAtSeconds)
              for (let k = merged.length - 1; k >= 0; k--) {
                if (merged[k].buffId === bb.buffId) merged.splice(k, 1)
              }
              merged.push({ ...bb, expiresAtSeconds: mergedExp })
            }
            head.expedition = {
              ...head.expedition,
              playerState: { ...ps, buffs: merged },
            }
            player.markDirty(PlayerSectionKind.ActionQueue)
          }
        }
      }
    }
    if (invokeFormations && liveBattle) {
      onTalismanUsed(liveBattle, liveBattle.player)
      syncLiveBattleToEvalDocs(player, liveBattle)
    }
    commitSlotCooldown()
    player.markDirty(PlayerSectionKind.Buffs)
    player.markDirty(PlayerSectionKind.Combat)
    const itemDeltas = spendItem()
    evalCaster = null
    liveSynced = false
    const potionMsg =
      hpRegenRatio > 0 && healed > 0
        ? `自动使用 ${item.name}，恢复 ${formatTrimmedFixed(healed, 2)} 点气血。`
        : shieldGain > 0
          ? `自动使用 ${item.name}，获得 ${formatTrimmedFixed(shieldGain, 2)} 点护盾。`
          : cleansedNames && cleansedNames.length > 0
            ? `自动使用 ${item.name}，解除 ${cleansedNames.join('、')}。`
            : `自动使用 ${item.name}。`
    events.add({
      atTicks,
      code: 'auto-use.activated',
      message: potionMsg,
      actionId: null,
      itemDeltas,
    })
  }
  return deltas
}

/** 对应 `ActionExecutionRules.AdvanceBlockedAction` & `TryStartActionCore`（讨伐专用准入）。 */
export function tryStartActionCore(
  player: SimPlayerRuntime,
  action: SimActionState,
  catalog: GameDataCatalog,
  _wallet: AssetWallet,
  atTicks: bigint,
  _deltas: Map<string, number> | null,
  events: SimEventTail,
): boolean {
  const def = catalog.actions.get(action.actionId)
  if (!def) return false
  const nodeId = player.state.worldNodeId
  const availableHere =
    (!def.allowedNodeIds || def.allowedNodeIds.size === 0 || def.allowedNodeIds.has(nodeId)) &&
    (!def.excludedNodeIds || def.excludedNodeIds.size === 0 || !def.excludedNodeIds.has(nodeId))
  if (!availableHere) {
    if (action.status !== ActionQueueStatus.Blocked) {
      action.status = ActionQueueStatus.Blocked
      events.add({
        atTicks,
        code: 'action.blocked',
        message: '条件不足，行动受阻。',
        actionId: def.id,
        itemDeltas: null,
      })
    }
    return false
  }
  player.ensureActionReport(action.id, def.id, def.name)
  action.status = ActionQueueStatus.Running
  return true
}

export function advanceBlockedAction(
  player: SimPlayerRuntime,
  action: SimActionState,
  catalog: GameDataCatalog,
  wallet: AssetWallet,
  atTicks: bigint,
  deltas: Map<string, number> | null,
  events: SimEventTail,
): boolean {
  const def = catalog.actions.get(action.actionId)
  if (def && player.state.hitpoints <= 0) {
    player.state.hitpoints = 1
    player.markDirty(PlayerSectionKind.Combat)
  }
  if (tryStartActionCore(player, action, catalog, wallet, atTicks, deltas, events)) {
    return true
  }
  return false
}
