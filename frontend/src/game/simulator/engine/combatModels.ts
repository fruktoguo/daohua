// 战斗单位、遭遇与单位统计簿运行时模型（严格对应 Domain.Combat.CombatModels / CombatUnitStatsBook / CombatTraitListeners）

import type { SkillSlotDefinition } from './catalog.ts'
import {
  BATTLE_LIFETIME_SECONDS,
  BUFF_CHANNEL_BY_KEY,
  BUFF_CHANNELS,
  BuffEffectChannel,
  BuffEffectStackMode,
  BuffEffectTickGroup,
  BuffIds,
  CombatDamageKind,
  CombatElement,
  CombatMonsterRank,
  CombatRespawnPolicy,
  EquipmentPassives,
  PercentCurveMode,
  TraitIds,
  UNSEEN_BUFF_DURATION_SECONDS,
  containsTrait,
  isAttackConversionBuff,
  isQingtianBuff,
  mergeBuffExpiry,
  percentMultiplier,
  postSoftRatio,
  scaleDungeonMonsterStats,
  traitLevelScale,
  weakenMonsterStats,
  type BuffEffect,
  type CombatantStats,
} from './rules.ts'
import type { SlotWakeMask } from './triggerWake.ts'

export const CombatSide = {
  SideA: 0,
  SideB: 1,
} as const
export type CombatSide = (typeof CombatSide)[keyof typeof CombatSide]

export const CombatantKind = {
  Player: 0,
  Monster: 1,
  Summon: 2,
} as const
export type CombatantKind = (typeof CombatantKind)[keyof typeof CombatantKind]

export const CombatOutcome = {
  Running: 0,
  PlayerWon: 1,
  EnemyWon: 2,
  Draw: 3,
} as const
export type CombatOutcome = (typeof CombatOutcome)[keyof typeof CombatOutcome]

export const CombatStatUnitKind = {
  Self: 0,
  Ally: 1,
  Monster: 2,
} as const
export type CombatStatUnitKind = (typeof CombatStatUnitKind)[keyof typeof CombatStatUnitKind]

export const BASE_THREAT = 100
export const RESPAWN_RETRY_STEP_SECONDS = 1

/** 将任意 Buff 层数规范化为非负整数（向下取整并吸收浮点下偏），确保全系统 Buff 永不出现小数层数。 */
export function normalizeBuffStacks(stacks: number): number {
  return Number.isFinite(stacks) && stacks > 0 ? Math.floor(stacks + 1e-9) : 0
}

function normalizeBuff(buff: CombatBuffState): CombatBuffState {
  const normalized = normalizeBuffStacks(buff.stacks)
  return normalized === buff.stacks ? buff : { ...buff, stacks: normalized }
}

export interface CombatBuffState {
  buffId: string
  expiresAtSeconds: number
  stacks: number
  name: string
  resetOnWave: boolean
  missingHitpointsPerStack: number
  effects: BuffEffect[] | null
  statRatios: Record<string, number> | null
  sourceUnitId: string | null
}

export function buffEffectValue(buff: CombatBuffState, channel: BuffEffectChannel): number {
  if (!buff.effects) return 0
  let sum = 0
  for (let i = 0; i < buff.effects.length; i++) {
    if (buff.effects[i].channel === channel) sum += buff.effects[i].value
  }
  return sum
}

export function baseBuffId(buffId: string | null | undefined): string {
  if (!buffId) return ''
  const colon = buffId.indexOf(':')
  return colon > 0 ? buffId.slice(0, colon) : buffId
}

export function isEnvironmentRuleBuff(buffId: string): boolean {
  const baseId = baseBuffId(buffId)
  return (
    baseId === BuffIds.JieyunDecay ||
    baseId === BuffIds.KurongJieqi ||
    baseId === BuffIds.ShilingLeiyu ||
    baseId === BuffIds.ChangshengReturn
  )
}

/** 判定一条战内 Buff 是否属于可驱散负面状态（Debuff，严格对应 Domain.Combat.CombatDebuffRules.IsDebuff）。 */
export function isDebuff(buff: CombatBuffState | null | undefined): boolean {
  if (!buff || buff.stacks <= 0 || !buff.buffId || buff.buffId.trim().length === 0) return false
  const baseId = baseBuffId(buff.buffId)
  if (
    baseId === BuffIds.JieyunDecay ||
    baseId === BuffIds.KurongJieqi ||
    baseId === BuffIds.ShilingLeiyu ||
    baseId === BuffIds.ChangshengReturn ||
    isAttackConversionBuff(baseId) ||
    baseId === BuffIds.Xueji ||
    baseId === BuffIds.Haste
  ) {
    return false
  }
  if (
    baseId === BuffIds.Mabi ||
    baseId === BuffIds.Yehuo ||
    baseId === BuffIds.Leiyin ||
    baseId === BuffIds.Guiji ||
    baseId === BuffIds.Suiyun ||
    baseId === BuffIds.Ranhun ||
    baseId === 'buff.zhaohaijue' ||
    baseId === 'buff.liejiahou' ||
    baseId === 'buff.shanqing'
  ) {
    return true
  }
  if (!Number.isFinite(buff.expiresAtSeconds) || buff.expiresAtSeconds >= BATTLE_LIFETIME_SECONDS) {
    return false
  }
  const effects = buff.effects
  if (!effects) return false
  for (let i = 0; i < effects.length; i++) {
    const e = effects[i]
    switch (e.channel) {
      case BuffEffectChannel.FireSpellDamagePerSecond:
      case BuffEffectChannel.YehuoBurnPerSecond:
      case BuffEffectChannel.HealingReceivedReductionPoints:
      case BuffEffectChannel.DamageTakenBonusPoints:
      case BuffEffectChannel.PauseAction:
      case BuffEffectChannel.FreezeUnitClock:
      case BuffEffectChannel.BasicAttackDamageTakenBonusPoints:
        if (e.value > 0) return true
        break
      case BuffEffectChannel.ActionSpeedPoints:
      case BuffEffectChannel.AttackSpeedPoints:
      case BuffEffectChannel.EvasionPostRatio:
      case BuffEffectChannel.ParryPostRatio:
      case BuffEffectChannel.ResistancePoints:
      case BuffEffectChannel.DamageAbsorptionPoints:
      case BuffEffectChannel.DamageBonusPoints:
      case BuffEffectChannel.HealingBonusPoints:
      case BuffEffectChannel.DefensePostRatio:
      case BuffEffectChannel.MagicResistancePostRatio:
        if (e.value < 0) return true
        break
    }
  }
  return false
}

export interface CombatantTemplate {
  stats: CombatantStats
  skills?: SkillSlotDefinition[] | null
  definitionId?: string | null
  rank?: CombatMonsterRank | null
  isSummon?: boolean
  kind?: CombatantKind
}

export interface CombatantSnapshot {
  fabao?: import('../../fabaoTypes').FabaoState
  fabaoPaidMana?: number
  fabaoBellCarry?: number
  mirrorMana?: number
  tunriMana?: number
  summons?: { id: string; stats: CombatantStats; sourceId: string; expires: number; sideIndex: number; state: CombatantSnapshot }[]
  hitpoints: number
  manapoints: number
  shield?: number
  nextAttackAtSeconds: number
  pendingActionDurationSeconds?: number
  attackCount: number
  threat: number
  pendingSkillIndex: number
  threatBonusPoints: number
  bonusAbsorptionPoints: number
  skillCooldownUntil: number[] | null
  skillCastCount: number
  buffs: CombatBuffState[] | null
  respawnAtSeconds: number | null
  respawnPolicy: CombatRespawnPolicy
  respawnTargetIndex: number
  respawnDeadlineSeconds: number | null
  respawnWaitingUntilSeconds: number | null
  traits: string[]
  traitLevels: Record<string, number> | null
  lastTianleiTriggerAtSeconds?: number | null
  lastXueshaTriggerAtSeconds?: number | null
  lastZhenyueTriggerAtSeconds?: number | null
  lastShanshenbuTriggerAtSeconds?: number | null
  lastDirectDamageAtSeconds?: number | null
  lastEleiTriggerAtSeconds?: number | null
  starfallTriggered?: boolean
}

export interface CombatEvent {
  atSeconds: number
  attackerId: string
  targetId: string
  damage: number
  hit: boolean
  damageKind: CombatDamageKind
  targetHitpointsAfter: number
  critical: boolean
  break: boolean
  parried: boolean
  abilityId: string | null
  abilityNameOverride?: string | null
  healing: number
  attackerManapointsAfter: number | null
  targetManapointsAfter: number | null
  attackerShieldAfter?: number | null
  targetShieldAfter?: number | null
}

export interface AllyMark {
  memberIndex: number
  atSeconds: number
}

export interface CombatAdvanceResult {
  encounterId: string
  fromSeconds: number
  toSeconds: number
  outcome: CombatOutcome
  events: CombatEvent[]
  sequence: number
  playerDeathTimestamps: number[] | null
  playerRespawnTimestamps: number[] | null
  allyDeathMarks: AllyMark[] | null
  allyRespawnMarks: AllyMark[] | null
}

const CHANNEL_COUNT = BUFF_CHANNELS.length
const CHANNEL_INFO_LIST = BUFF_CHANNELS.map((c) => BUFF_CHANNEL_BY_KEY.get(c.configKey)!)

export class CombatantState {
  fabao?: import('../../fabaoTypes').FabaoState
  fabaoPaidMana = 0
  fabaoBellCarry = 0
  mirrorMana = 0
  tunriMana = 0
  summons?: CombatantState[]
  summonerIndex = -1
  summonSourceId = ''
  summonExpiresAtSeconds = 0
  trial?: import('./jindanTrial.ts').TrialBattle
  readonly id: string
  readonly side: CombatSide
  sideIndex = 0
  entityId = -1
  definitionId: string | null = null
  rank: CombatMonsterRank | null = null
  kind: CombatantKind
  stats: CombatantStats
  traits: string[]
  traitLevels: Record<string, number> | null
  readonly skills: SkillSlotDefinition[]
  private _buffs: CombatBuffState[] = []
  externalBuffStacks: ((buffId: string | null) => number) | null = null

  hitpoints: number
  manapoints: number
  shield = 0
  nextAttackAtSeconds: number
  /** 动作排定时的总时长；未开始出手规划时为 0。 */
  pendingActionDurationSeconds = 0
  attackCount = 0
  threat: number = BASE_THREAT
  threatBonusPoints = 0
  bonusAbsorptionPoints = 0
  pendingSkillIndex = -1
  /** 仅即时消耗品求值替身携带；战斗单位以待施放槽为准。 */
  projectedCastingAbilityId: string | null = null
  /** 仅即时消耗品求值替身携带的剩余读条时间投影（秒）；null 表示按战斗单位实际待施放槽实时计算。 */
  projectedCastingRemainingSeconds: number | null = null
  basicAttackHoldAbilityIds: string[] | null = null
  skillCooldownUntil: number[] | null = null
  skillWakeMasks: SlotWakeMask[] | null = null
  skillWakePending: SlotWakeMask[] | null = null
  skillTriggerVerdicts: (boolean | null)[] | null = null
  skillVerdictTargets: (CombatantState | null)[] | null = null
  skillCastCount = 0
  lastTianleiTriggerAtSeconds = -1
  lastXueshaTriggerAtSeconds = -1
  lastZhenyueTriggerAtSeconds = -1
  lastShanshenbuTriggerAtSeconds = -1
  lastDirectDamageAtSeconds = -1
  lastEleiTriggerAtSeconds = -1
  starfallTriggered = false
  respawnAtSeconds = Number.POSITIVE_INFINITY
  respawnPolicy: CombatRespawnPolicy = CombatRespawnPolicy.Immediate
  respawnTargetIndex = -1
  respawnDeadlineSeconds = Number.POSITIVE_INFINITY
  respawnWaitingUntilSeconds = Number.POSITIVE_INFINITY

  private _buffTotals: Float64Array | null = null
  private _conversion: CombatBuffState | null = null
  private _buffRegenPending = false
  private _buffTick1sPending = false
  private _effectiveStatsCache: CombatantStats | null = null

  constructor(
    id: string,
    stats: CombatantStats,
    skills?: SkillSlotDefinition[] | null,
    side?: CombatSide,
    kind?: CombatantKind,
  ) {
    this.id = id
    this.side =
      side ??
      (id.startsWith('enemy:') || id.startsWith('sideB:') ? CombatSide.SideB : CombatSide.SideA)
    this.kind =
      kind ??
      (id.startsWith('player') ||
      id.startsWith('ally:') ||
      id.startsWith('sideA:') ||
      id.startsWith('sideB:')
        ? CombatantKind.Player
        : CombatantKind.Monster)
    this.traits = stats.traits ? [...stats.traits] : []
    this.traitLevels = stats.traitLevels ? { ...stats.traitLevels } : null
    this.stats = {
      ...stats,
      traits: this.traits,
      traitLevels: this.traitLevels,
    }
    this.hitpoints = stats.maxHitpoints
    this.manapoints = stats.maxManapoints
    this.nextAttackAtSeconds = stats.attackIntervalSeconds
    this.skills = skills ? [...skills] : []
    if (!this.isSummon) {
      const mask = stats.equipmentPassives ?? 0
      if (mask & EquipmentPassives.Guichao) this.initEquipmentBuff(BuffIds.Guichao, '归潮')
      if (mask & EquipmentPassives.Mingmie) this.initEquipmentBuff(BuffIds.Mingmie, '明灭')
    }
  }

  private initEquipmentBuff(buffId: string, name: string): void {
    this.setBuff({ buffId, name, stacks: 0, resetOnWave: true, expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
      missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null })
  }

  /** 只有入场装备才有常驻标记；用实付后的余灵判定，不计吟唱期间的供灵和抽取。 */
  markGuichao(paid: number): void {
    if (!((this.stats.equipmentPassives ?? 0) & EquipmentPassives.Guichao)) return
    const mark = this.buffs.find(b => b.buffId === BuffIds.Guichao)
    const stacks = paid > 0 && this.manapoints <= this.stats.maxManapoints * 0.3 ? 1 : 0
    if (mark && mark.stacks !== stacks) this.setBuff({ ...mark, stacks })
  }

  completeGuichao(paid: number, at: number): void {
    if (!this.isAlive || !((this.stats.equipmentPassives ?? 0) & EquipmentPassives.Guichao) ||
        !this.buffStacks(BuffIds.Guichao)) return
    this.markGuichao(0)
    if (this.buffs.some(b => b.buffId === BuffIds.GuichaoCooldown && b.expiresAtSeconds > at + 1e-9)) return
    const max = this.stats.maxManapoints
    const after = Math.min(max, this.manapoints + Math.min(paid * 0.2, max * 0.05))
    if (after <= this.manapoints) return
    this.manapoints = after
    this.setBuff({ buffId: BuffIds.GuichaoCooldown, name: '归潮冷却', stacks: 1, expiresAtSeconds: at + 10,
      resetOnWave: false, missingHitpointsPerStack: 0, effects: null, statRatios: null, sourceUnitId: null })
  }

  lightMingmie(): void {
    if (!this.isAlive || !((this.stats.equipmentPassives ?? 0) & EquipmentPassives.Mingmie)) return
    const mark = this.buffs.find(b => b.buffId === BuffIds.Mingmie)
    if (mark && mark.stacks < 3) this.setBuff({ ...mark, stacks: mark.stacks + 1 })
  }

  clearMingmie(): void {
    const mark = this.buffs.find(b => b.buffId === BuffIds.Mingmie)
    if (mark && mark.stacks > 0) this.setBuff({ ...mark, stacks: 0 })
  }

  get isPlayer(): boolean {
    return this.kind === CombatantKind.Player
  }

  get isMonster(): boolean {
    return this.kind === CombatantKind.Monster
  }

  get isSummon(): boolean {
    return this.kind === CombatantKind.Summon
  }

  get buffs(): readonly CombatBuffState[] {
    return this._buffs
  }

  get isAlive(): boolean {
    return this.hitpoints > 1e-12
  }

  get isTimeFrozen(): boolean {
    return this._buffs.length > 0 && this.buffTotal(BuffEffectChannel.FreezeUnitClock) > 0
  }

  shiftTimersForTimeFreeze(beforeSeconds: number, dt: number): void {
    if (dt <= 0 || !Number.isFinite(dt)) return
    if (Number.isFinite(this.nextAttackAtSeconds)) {
      this.nextAttackAtSeconds += dt
    }
    if (this.skillCooldownUntil) {
      for (let i = 0; i < this.skillCooldownUntil.length; i++) {
        if (
          this.skillCooldownUntil[i] > beforeSeconds - 1e-12 &&
          Number.isFinite(this.skillCooldownUntil[i])
        ) {
          this.skillCooldownUntil[i] += dt
        }
      }
    }
    if (Number.isFinite(this.respawnAtSeconds)) this.respawnAtSeconds += dt
    if (Number.isFinite(this.respawnDeadlineSeconds)) this.respawnDeadlineSeconds += dt
    if (Number.isFinite(this.respawnWaitingUntilSeconds)) this.respawnWaitingUntilSeconds += dt
    if (this.lastTianleiTriggerAtSeconds >= 0) this.lastTianleiTriggerAtSeconds += dt
    if (this.lastXueshaTriggerAtSeconds >= 0) this.lastXueshaTriggerAtSeconds += dt
    if (this.lastZhenyueTriggerAtSeconds >= 0) this.lastZhenyueTriggerAtSeconds += dt
    if (this.lastShanshenbuTriggerAtSeconds >= 0) this.lastShanshenbuTriggerAtSeconds += dt
    if (this.lastDirectDamageAtSeconds >= 0) this.lastDirectDamageAtSeconds += dt
    if (this.lastEleiTriggerAtSeconds >= 0) this.lastEleiTriggerAtSeconds += dt
    for (let i = 0; i < this._buffs.length; i++) {
      const buff = this._buffs[i]
      if (
        buffEffectValue(buff, BuffEffectChannel.FreezeUnitClock) > 0 ||
        isEnvironmentRuleBuff(buff.buffId)
      ) {
        continue
      }
      if (Number.isFinite(buff.expiresAtSeconds) && buff.expiresAtSeconds < 900_000) {
        this._buffs[i] = { ...buff, expiresAtSeconds: buff.expiresAtSeconds + dt }
      }
    }
  }

  get effectiveThreat(): number {
    return (
      this.threat *
      Math.max(
        0,
        1 +
          (this.stats.threatBonusPoints +
            this.threatBonusPoints +
            this.buffTotal(BuffEffectChannel.ThreatPoints)) /
            100,
      )
    )
  }

  invalidateBuffAggregates(): void {
    this._buffTotals = null
    this._effectiveStatsCache = null
    if (this.skillWakePending) {
      const buffChannel = 1 << 2 // 与 triggerWake.UnitChannel.Buff 对齐，防止循环依赖
      for (let i = 0; i < this.skillWakePending.length; i++) {
        const cur = this.skillWakePending[i]
        this.skillWakePending[i] = {
          ...cur,
          self: cur.self | buffChannel,
          allySide: cur.allySide | buffChannel,
          enemySide: cur.enemySide | buffChannel,
        }
      }
    }
  }

  setBuff(buff: CombatBuffState): void {
    const normalized = normalizeBuff(buff)
    const idx = this._buffs.findIndex((b) => b.buffId === normalized.buffId)
    if (idx < 0) this._buffs.push(normalized)
    else this._buffs[idx] = normalized
    this.invalidateBuffAggregates()
  }

  addBuff(buff: CombatBuffState): void {
    this._buffs.push(normalizeBuff(buff))
    this.invalidateBuffAggregates()
  }

  removeBuffsWhere(predicate: (buff: CombatBuffState) => boolean): void {
    let write = 0
    for (let i = 0; i < this._buffs.length; i++) {
      if (!predicate(this._buffs[i])) {
        this._buffs[write++] = this._buffs[i]
      }
    }
    if (write < this._buffs.length) {
      this._buffs.length = write
      this.invalidateBuffAggregates()
    }
  }

  replaceBuffs(buffs: readonly CombatBuffState[] | null | undefined): void {
    this._buffs.length = 0
    if (buffs) {
      for (let i = 0; i < buffs.length; i++) {
        this._buffs.push({ ...buffs[i], stacks: normalizeBuffStacks(buffs[i].stacks) })
      }
    }
    this.invalidateBuffAggregates()
  }

  private ensureBuffTotals(): Float64Array {
    if (this._buffTotals !== null) return this._buffTotals
    const totals = new Float64Array(CHANNEL_COUNT)
    this._conversion = null
    let regenPending = false
    let tick1sPending = false
    for (let i = 0; i < this._buffs.length; i++) {
      const buff = this._buffs[i]
      if (buff.stacks > 0 && buff.buffId === BuffIds.Shengjizhanfang) tick1sPending = true
      if (buff.stacks > 0 && isAttackConversionBuff(buff.buffId)) this._conversion = buff
      const effects = buff.effects
      if (!effects) continue
      for (let j = 0; j < effects.length; j++) {
        const eff = effects[j]
        const info = CHANNEL_INFO_LIST[eff.channel]
        if (!info) continue
        const stackMult =
          info.stackMode === BuffEffectStackMode.PerStack &&
          !(eff.channel === BuffEffectChannel.EvasionPostRatio && buff.buffId === BuffIds.Yixing)
            ? buff.stacks
            : 1.0
        totals[eff.channel] += eff.value * stackMult
        if (eff.value === 0) continue
        if (info.tickGroup === BuffEffectTickGroup.Regen5s) regenPending = true
        else if (info.tickGroup === BuffEffectTickGroup.Tick1s) tick1sPending = true
      }
    }
    this._buffRegenPending = regenPending
    this._buffTick1sPending = tick1sPending
    this._buffTotals = totals
    return totals
  }

  buffTotal(channel: BuffEffectChannel): number {
    return this.ensureBuffTotals()[channel]
  }

  get buffRegenTickPending(): boolean {
    this.ensureBuffTotals()
    return this._buffRegenPending
  }

  get buffSecondTickPending(): boolean {
    this.ensureBuffTotals()
    return this._buffTick1sPending
  }

  /** 只改受击侧的抗性、减免和战报分类，不改变攻方的威力与增伤。 */
  incomingDamageKind(kind: CombatDamageKind): CombatDamageKind {
    return kind === CombatDamageKind.Spell && containsTrait(this.traits, TraitIds.Shiyingzhuangjia)
      ? CombatDamageKind.Physical : kind
  }

  get effectiveStats(): CombatantStats {
    if (this._effectiveStatsCache !== null) return this._effectiveStatsCache
    const armor = containsTrait(this.traits, TraitIds.Shiyingzhuangjia)
    const wuyue = containsTrait(this.traits, TraitIds.Shenhuawuyue)
    if (this._buffs.length === 0 && !armor && !wuyue) return this.stats
    const armorScale = armor ? traitLevelScale(this.stats.traitLevels, TraitIds.Shiyingzhuangjia) : 0
    const totals = this.ensureBuffTotals()
    const resistanceTotal = totals[BuffEffectChannel.ResistancePoints]
    const resistance =
      resistanceTotal === 0 ? 1 : percentMultiplier(resistanceTotal, PercentCurveMode.Linear)
    // 来源只读常规值及其自身修正。额外值仅并入目标，再吃目标修正，不回流。
    const yin = this._conversion?.buffId === BuffIds.ShuangjiYin
    const yang = this._conversion?.buffId === BuffIds.ShuangjiYang
    const stacks = this._conversion?.stacks ?? 0
    const physical = this.stats.attackPower + totals[BuffEffectChannel.AttackPower]
    const spell = this.stats.spellAttack + totals[BuffEffectChannel.SpellAttackPower]
    const physicalRatio = postSoftRatio(totals[BuffEffectChannel.AttackPowerPostRatio])
    const spellRatio = postSoftRatio(totals[BuffEffectChannel.SpellAttackPostRatio])
    // 上限已在常驻面板减半，扣除量恰为现上限。双攻只取派生前的来源。
    const wuyueArmor = wuyue
      ? (Math.max(0, physical * physicalRatio) + Math.max(0, spell * spellRatio) +
          this.stats.maxHitpoints * 0.2 + this.stats.maxManapoints * 0.1) *
        traitLevelScale(this.stats.traitLevels, TraitIds.Shenhuawuyue)
      : 0
    const extraPhysical = totals[BuffEffectChannel.ConvertedAttackPower] +
      (yang ? normalizeBuffStacks(spell * spellRatio * stacks / 200) : 0)
    const extraSpell = yin ? normalizeBuffStacks(physical * physicalRatio * stacks / 200) : 0
    const magic = Math.max(0, this.stats.magicResistance * resistance *
      postSoftRatio(totals[BuffEffectChannel.MagicResistancePostRatio]))
    const next: CombatantStats = {
      ...this.stats,
      waterDamageBonusPoints: this.stats.waterDamageBonusPoints + totals[BuffEffectChannel.WaterDamageBonusPoints],
      fireDamageReductionPoints: this.stats.fireDamageReductionPoints + totals[BuffEffectChannel.FireDamageReductionPoints],
      attackPower: wuyue || yin ? 0 : Math.max(0, (physical + extraPhysical) * physicalRatio),
      accuracy: Math.max(0, this.stats.accuracy + totals[BuffEffectChannel.Accuracy]),
      critical: Math.max(
        0,
        (this.stats.critical + totals[BuffEffectChannel.Critical]) *
          postSoftRatio(totals[BuffEffectChannel.CriticalPostRatio]),
      ),
      actionSpeedPoints: this.stats.actionSpeedPoints + totals[BuffEffectChannel.ActionSpeedPoints],
      criticalDamagePoints:
        this.stats.criticalDamagePoints + totals[BuffEffectChannel.CriticalDamagePoints],
      basicAttackBonusPoints:
        this.stats.basicAttackBonusPoints + totals[BuffEffectChannel.BasicAttackBonusPoints],
      skillBonusPoints:
        this.stats.skillBonusPoints + totals[BuffEffectChannel.SkillBonusPoints],
      spellAttack: wuyue || yang ? 0 : Math.max(0, (spell + extraSpell) * spellRatio),
      breakPower: Math.max(0, this.stats.breakPower + totals[BuffEffectChannel.BreakPower]),
      effects: {
        ...this.stats.effects,
        healingBonusPoints:
          this.stats.effects.healingBonusPoints + totals[BuffEffectChannel.HealingBonusPoints],
        damageReflectPoints: Math.max(
          0,
          this.stats.effects.damageReflectPoints + totals[BuffEffectChannel.DamageReflectPoints],
        ),
      },
      defense: Math.max(
        0,
        (this.stats.defense + (magic * armorScale + wuyueArmor)) * resistance * postSoftRatio(totals[BuffEffectChannel.DefensePostRatio]),
      ),
      magicResistance: armor ? 0 : magic,
      physicalDamageReductionPoints: this.stats.physicalDamageReductionPoints + this.stats.spellDamageReductionPoints * armorScale,
      spellDamageReductionPoints: armor ? 0 : this.stats.spellDamageReductionPoints,
      fixedPhysicalDamageReduction: this.stats.fixedPhysicalDamageReduction + this.stats.fixedSpellDamageReduction * armorScale,
      fixedSpellDamageReduction: armor ? 0 : this.stats.fixedSpellDamageReduction,
      evasion: Math.max(
        0,
        (this.stats.evasion + totals[BuffEffectChannel.Evasion]) *
          postSoftRatio(totals[BuffEffectChannel.EvasionPostRatio]),
      ),
      parryResolve: Math.max(
        0,
        this.stats.parryResolve * postSoftRatio(totals[BuffEffectChannel.ParryPostRatio]),
      ),
    }
    this._effectiveStatsCache = next
    return next
  }

  refreshStats(stats: CombatantStats): void {
    if (!((stats.equipmentPassives ?? 0) & EquipmentPassives.Mingmie)) this.clearMingmie()
    this.stats = {
      ...stats,
      traits: this.traits,
      traitLevels: this.traitLevels,
    }
    if (this.hitpoints > stats.maxHitpoints) this.hitpoints = stats.maxHitpoints
    if (this.manapoints > stats.maxManapoints) this.manapoints = stats.maxManapoints
    this.invalidateBuffAggregates()
    this.syncDerivedStacks()
  }

  restoreTraits(traits: string[], traitLevels: Record<string, number> | null): void {
    this.traits = [...traits]
    this.traitLevels = traitLevels ? { ...traitLevels } : null
    this.stats = {
      ...this.stats,
      traits: this.traits,
      traitLevels: this.traitLevels,
    }
    this.invalidateBuffAggregates()
  }

  buffStacks(buffId: string | null): number {
    let total = 0
    for (let i = 0; i < this._buffs.length; i++) {
      const curId = this._buffs[i].buffId
      if (
        buffId === null ||
        curId === buffId ||
        (curId.length > buffId.length &&
          curId.charCodeAt(buffId.length) === 58 /* ':' */ &&
          curId.startsWith(buffId))
      ) {
        total += this._buffs[i].stacks
      }
    }
    return total + (this.externalBuffStacks ? this.externalBuffStacks(buffId) : 0)
  }

  consumeOneBuffStack(buffId: string): boolean {
    for (let i = 0; i < this._buffs.length; i++) {
      const current = this._buffs[i]
      if (current.buffId !== buffId) continue
      if (current.stacks <= 1 + 1e-12) {
        this._buffs.splice(i, 1)
      } else {
        this._buffs[i] = { ...current, stacks: current.stacks - 1 }
      }
      this.invalidateBuffAggregates()
      return true
    }
    return false
  }

  /** 每秒自动递减层数通道结算（如势不可挡每秒减 1 层，归零后移除） */
  decayBuffStacksPerSecond(): boolean {
    if (this._buffs.length === 0) return false
    let changed = false
    for (let i = this._buffs.length - 1; i >= 0; i--) {
      const current = this._buffs[i]
      let decay = 0
      if (current.effects) {
        for (let j = 0; j < current.effects.length; j++) {
          if (current.effects[j].channel === BuffEffectChannel.DecayStacksPerSecond) {
            decay += current.effects[j].value
          }
        }
      }
      if (decay <= 0) continue
      const nextStacks = normalizeBuffStacks(current.stacks - decay)
      if (nextStacks <= 1e-12) {
        this._buffs.splice(i, 1)
      } else {
        this._buffs[i] = { ...current, stacks: nextStacks }
      }
      changed = true
    }
    if (changed) this.invalidateBuffAggregates()
    return changed
  }

  syncDerivedStacks(): void {
    if (this._buffs.length === 0) return
    if (!this.isAlive) this.clearMingmie()
    if (!this.isAlive) this.removeBuffsWhere((buff) => isQingtianBuff(buff.buffId))
    const missing = Math.max(0, this.stats.maxHitpoints - this.hitpoints)
    for (let i = 0; i < this._buffs.length; i++) {
      const buff = this._buffs[i]
      if (buff.missingHitpointsPerStack <= 0) continue
      const stacks = Math.floor(missing / buff.missingHitpointsPerStack + 1e-9)
      if (buff.stacks === stacks) continue
      this._buffs[i] = { ...buff, stacks }
      this.invalidateBuffAggregates()
    }
  }

  /** 统计目标当前携带的可驱散负面状态种类数（同一 perCaster 基础 ID 计 1 种）。 */
  countDebuffs(): number {
    if (this._buffs.length === 0) return 0
    const seen = new Set<string>()
    for (let i = 0; i < this._buffs.length; i++) {
      const buff = this._buffs[i]
      if (!isDebuff(buff)) continue
      seen.add(baseBuffId(buff.buffId))
    }
    return seen.size
  }

  /** 统计目标当前携带的可驱散负面状态总层数（排除天象环境状态）。 */
  countTotalDebuffStacks(): number {
    if (this._buffs.length === 0) return 0
    let total = 0
    for (let i = 0; i < this._buffs.length; i++) {
      const buff = this._buffs[i]
      if (!isDebuff(buff)) continue
      total += buff.stacks
    }
    return total
  }

  /**
   * 净化自身可驱散负面状态：全解模式移除全部负面；定额模式按「层数最高 → 剩余时长最长 → 列表先见」确定性移除。
   */
  cleanseDebuffs(maxCount: number, cleanseAll: boolean): string[] {
    const removed: string[] = []
    if (this._buffs.length === 0 || (!cleanseAll && maxCount <= 0)) return removed
    if (cleanseAll) {
      for (let i = this._buffs.length - 1; i >= 0; i--) {
        if (!isDebuff(this._buffs[i])) continue
        removed.push(this._buffs[i].name)
        this._buffs.splice(i, 1)
      }
      if (removed.length > 1) removed.reverse()
      if (removed.length > 0) this.invalidateBuffAggregates()
      return removed
    }
    for (let step = 0; step < maxCount; step++) {
      let bestIdx = -1
      let bestStacks = -1
      let bestExpires = Number.NEGATIVE_INFINITY
      for (let i = 0; i < this._buffs.length; i++) {
        const buff = this._buffs[i]
        if (!isDebuff(buff)) continue
        if (
          bestIdx < 0 ||
          buff.stacks > bestStacks + 1e-12 ||
          (Math.abs(buff.stacks - bestStacks) <= 1e-12 && buff.expiresAtSeconds > bestExpires + 1e-12)
        ) {
          bestIdx = i
          bestStacks = buff.stacks
          bestExpires = buff.expiresAtSeconds
        }
      }
      if (bestIdx < 0) break
      removed.push(this._buffs[bestIdx].name)
      this._buffs.splice(bestIdx, 1)
    }
    if (removed.length > 0) this.invalidateBuffAggregates()
    return removed
  }
}

/** 在离线快照 Buff 列表上执行与 CombatantState.cleanseDebuffs 同口径的负面净化。 */
export function cleanseSnapshotDebuffs(
  buffs: readonly CombatBuffState[] | null | undefined,
  maxCount: number,
  cleanseAll: boolean,
): { nextBuffs: CombatBuffState[] | null; removedNames: string[] } {
  const removedNames: string[] = []
  if (!buffs || buffs.length === 0 || (!cleanseAll && maxCount <= 0)) {
    return { nextBuffs: (buffs as CombatBuffState[] | null) ?? null, removedNames }
  }
  const list = buffs.slice()
  if (cleanseAll) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!isDebuff(list[i])) continue
      removedNames.push(list[i].name)
      list.splice(i, 1)
    }
    if (removedNames.length > 1) removedNames.reverse()
    return { nextBuffs: removedNames.length > 0 ? list : (buffs as CombatBuffState[]), removedNames }
  }
  for (let step = 0; step < maxCount; step++) {
    let bestIdx = -1
    let bestStacks = -1
    let bestExpires = Number.NEGATIVE_INFINITY
    for (let i = 0; i < list.length; i++) {
      const buff = list[i]
      if (!isDebuff(buff)) continue
      if (
        bestIdx < 0 ||
        buff.stacks > bestStacks + 1e-12 ||
        (Math.abs(buff.stacks - bestStacks) <= 1e-12 && buff.expiresAtSeconds > bestExpires + 1e-12)
      ) {
        bestIdx = i
        bestStacks = buff.stacks
        bestExpires = buff.expiresAtSeconds
      }
    }
    if (bestIdx < 0) break
    removedNames.push(list[bestIdx].name)
    list.splice(bestIdx, 1)
  }
  return { nextBuffs: removedNames.length > 0 ? list : (buffs as CombatBuffState[]), removedNames }
}

export function syncDerivedBuffStacks(
  buffs: readonly CombatBuffState[] | null | undefined,
  maxHitpoints: number,
  hitpoints: number,
): CombatBuffState[] | null {
  if (!buffs) return null
  if (buffs.length === 0) return buffs as CombatBuffState[]
  const missing = Math.max(0, maxHitpoints - hitpoints)
  let updated: CombatBuffState[] | null = null
  for (let i = 0; i < buffs.length; i++) {
    const buff = buffs[i]
    if (buff.missingHitpointsPerStack <= 0) continue
    const stacks = Math.floor(missing / buff.missingHitpointsPerStack + 1e-9)
    if (buff.stacks === stacks) continue
    if (!updated) updated = buffs.slice()
    updated[i] = { ...buff, stacks }
  }
  return updated ?? (buffs as CombatBuffState[])
}

export function sumBuffEffect(
  buffs: readonly CombatBuffState[] | null | undefined,
  channel: BuffEffectChannel,
): number {
  let total = 0
  if (!buffs) return total
  const info = CHANNEL_INFO_LIST[channel]
  for (let i = 0; i < buffs.length; i++) {
    const effects = buffs[i].effects
    if (!effects) continue
    for (let j = 0; j < effects.length; j++) {
      if (effects[j].channel !== channel) continue
      const stackMult =
        info.stackMode === BuffEffectStackMode.PerStack &&
        !(channel === BuffEffectChannel.EvasionPostRatio && buffs[i].buffId === BuffIds.Yixing)
          ? buffs[i].stacks
          : 1.0
      total += effects[j].value * stackMult
    }
  }
  return total
}

export function computeEffectiveThreat(
  threat: number,
  statsThreatBonusPoints: number,
  threatBonusPoints: number,
  buffs: readonly CombatBuffState[] | null | undefined,
): number {
  return (
    threat *
    Math.max(
      0,
      1 +
        (statsThreatBonusPoints +
          threatBonusPoints +
          sumBuffEffect(buffs, BuffEffectChannel.ThreatPoints)) /
          100,
    )
  )
}

export function applyBattleStartTraits(unit: CombatantState): void {
  const traits = unit.stats.traits
  const traitLevels = unit.stats.traitLevels
  if (containsTrait(traits, TraitIds.FirstSight)) {
    unit.addBuff({
      buffId: 'buff.chujian',
      expiresAtSeconds: 2,
      stacks: 1,
      name: '初见',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [
        {
          channel: BuffEffectChannel.EvasionPostRatio,
          value: 6 * traitLevelScale(traitLevels, TraitIds.FirstSight),
        },
      ],
      statRatios: null,
      sourceUnitId: null,
    })
  }
  if (containsTrait(traits, TraitIds.Haste)) {
    unit.addBuff({
      buffId: 'buff.yusuzebuda',
      expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
      stacks: 1,
      name: '欲速则不达',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [
        {
          channel: BuffEffectChannel.ActionSpeedPoints,
          value: 100 * traitLevelScale(traitLevels, TraitIds.Haste),
        },
        { channel: BuffEffectChannel.DamageBonusPoints, value: -100 },
        { channel: BuffEffectChannel.HealingBonusPoints, value: -100 },
      ],
      statRatios: null,
      sourceUnitId: null,
    })
  }
  if (containsTrait(traits, TraitIds.Unseen)) {
    const lv =
      traitLevels && Object.prototype.hasOwnProperty.call(traitLevels, TraitIds.Unseen)
        ? Math.max(1, traitLevels[TraitIds.Unseen])
        : 1
    const duration = UNSEEN_BUFF_DURATION_SECONDS * (1.0 + 0.05 * (lv - 1))
    const existing = unit.buffs.find((b) => b.buffId === BuffIds.Unseen)
    unit.setBuff({
      buffId: BuffIds.Unseen,
      expiresAtSeconds: mergeBuffExpiry(existing?.expiresAtSeconds, duration),
      stacks: 1,
      name: '隐身',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [{ channel: BuffEffectChannel.ThreatPoints, value: -100 }],
      statRatios: null,
      sourceUnitId: null,
    })
  }
}

interface TraitCheckerBinding {
  order: number
  unit: CombatantState
  opponents: readonly CombatantState[]
  allies: readonly CombatantState[]
  onChanged: (
    unit: CombatantState,
    ownAliveCount: number,
    opponentAliveCount: number,
  ) => void
}

function countAliveUnits(units: readonly CombatantState[]): number {
  let c = 0
  for (let i = 0; i < units.length; i++) {
    if (units[i].isAlive) c++
  }
  return c
}

function syncOutnumberedBuff(
  unit: CombatantState,
  _ownAliveCount: number,
  opponentAliveCount: number,
): void {
  const stacks = Math.max(0, opponentAliveCount - 1)
  if (stacks <= 0) {
    unit.removeBuffsWhere((b) => b.buffId === BuffIds.Outnumbered)
    return
  }
  const scale = traitLevelScale(unit.stats.traitLevels, TraitIds.Outnumbered)
  const val = 10 * scale
  unit.setBuff({
    buffId: BuffIds.Outnumbered,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks,
    name: '我要打十个',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [
      { channel: BuffEffectChannel.DamageBonusPoints, value: val },
      { channel: BuffEffectChannel.DamageAbsorptionPoints, value: val },
    ],
    statRatios: null,
    sourceUnitId: null,
  })
}

function syncDuelKingBuff(
  unit: CombatantState,
  ownAliveCount: number,
  opponentAliveCount: number,
): void {
  if (!(ownAliveCount === 1 && opponentAliveCount === 1)) {
    unit.removeBuffsWhere((b) => b.buffId === BuffIds.DuelKing)
    return
  }
  const scale = traitLevelScale(unit.stats.traitLevels, TraitIds.DuelKing)
  const val = 20 * scale
  unit.setBuff({
    buffId: BuffIds.DuelKing,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    stacks: 1,
    name: '单挑王',
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: [
      { channel: BuffEffectChannel.DamageBonusPoints, value: val },
      { channel: BuffEffectChannel.DamageAbsorptionPoints, value: val },
      { channel: BuffEffectChannel.CriticalDamagePoints, value: val },
      { channel: BuffEffectChannel.ActionSpeedPoints, value: val },
    ],
    statRatios: null,
    sourceUnitId: null,
  })
}

export class CombatTraitListeners {
  private readonly encounter: CombatEncounterState
  private bindings: TraitCheckerBinding[] = []

  constructor(encounter: CombatEncounterState) {
    this.encounter = encounter
  }

  rebuild(): void {
    this.bindings = []
    this.registerSide(this.encounter.playerAllies, this.encounter.enemies)
    this.registerSide(this.encounter.enemies, this.encounter.playerAllies)
    this.bindings.sort((a, b) => a.order - b.order)
    this.aliveCountsChanged()
  }

  private registerSide(
    allies: readonly CombatantState[],
    opponents: readonly CombatantState[],
  ): void {
    for (let i = 0; i < allies.length; i++) {
      const unit = allies[i]
      if (containsTrait(unit.stats.traits, TraitIds.Outnumbered)) {
        this.bindings.push({
          order: 100,
          unit,
          allies,
          opponents,
          onChanged: syncOutnumberedBuff,
        })
      }
      if (containsTrait(unit.stats.traits, TraitIds.DuelKing)) {
        this.bindings.push({
          order: 200,
          unit,
          allies,
          opponents,
          onChanged: syncDuelKingBuff,
        })
      }
    }
  }

  aliveCountsChanged(): void {
    if (this.bindings.length === 0) return
    const allyAlive = countAliveUnits(this.encounter.playerAllies)
    const enemyAlive = countAliveUnits(this.encounter.enemies)
    for (let i = 0; i < this.bindings.length; i++) {
      const b = this.bindings[i]
      const ownAlive = b.allies === this.encounter.playerAllies ? allyAlive : enemyAlive
      const oppAlive = b.allies === this.encounter.playerAllies ? enemyAlive : allyAlive
      b.onChanged(b.unit, ownAlive, oppAlive)
    }
  }
}

export interface CombatElementDamageBreakdown {
  none: number
  metal: number
  wood: number
  water: number
  fire: number
  earth: number
}

function createEmptyElementDamage(): CombatElementDamageBreakdown {
  return { none: 0, metal: 0, wood: 0, water: 0, fire: 0, earth: 0 }
}

function elementKeyOf(element: CombatElement): keyof CombatElementDamageBreakdown {
  switch (element) {
    case CombatElement.Metal:
      return 'metal'
    case CombatElement.Wood:
      return 'wood'
    case CombatElement.Water:
      return 'water'
    case CombatElement.Fire:
      return 'fire'
    case CombatElement.Earth:
      return 'earth'
    default:
      return 'none'
  }
}

function mergeElementDamage(
  target: CombatElementDamageBreakdown,
  source: CombatElementDamageBreakdown | undefined,
): void {
  if (!source) return
  target.none += source.none
  target.metal += source.metal
  target.wood += source.wood
  target.water += source.water
  target.fire += source.fire
  target.earth += source.earth
}

export interface CombatUnitStatEntry {
  unitKey: string
  kind: CombatStatUnitKind
  displayName: string
  damageDealtPhysical: number
  damageDealtSpell: number
  damageDealtTrue: number
  damageTakenTrue: number
  damageTakenPhysical: number
  damageTakenSpell: number
  damageMitigatedPhysical: number
  damageMitigatedSpell: number
  healingRegen: number
  healingOther: number
  damageDealtByElement: CombatElementDamageBreakdown
  damageTakenByElement: CombatElementDamageBreakdown
  /** 输出侧伤害来源明细：键为来源定义 ID 或 `$` 固定键 */
  damageSources: Record<string, CombatDamageSourceTally>
  /** 治疗来源明细（仅非自动回复治疗） */
  healingSources: Record<string, number>
}

/** 按伤害类别累计一次来源输出（免分配展开：三段分支直写，缺省行取或建）。 */
function addDamageSource(
  entry: CombatUnitStatEntry,
  sourceKey: string,
  kind: CombatDamageKind,
  damage: number,
): void {
  if (damage <= 0 || sourceKey.length === 0) return
  let tally = entry.damageSources[sourceKey]
  if (!tally) {
    tally = { physical: 0, spell: 0, trueDamage: 0 }
    entry.damageSources[sourceKey] = tally
  }
  if (kind === CombatDamageKind.True) tally.trueDamage += damage
  else if (kind === CombatDamageKind.Spell) tally.spell += damage
  else tally.physical += damage
}

/** 累计一次来源治疗输出。 */
function addHealingSource(entry: CombatUnitStatEntry, sourceKey: string, amount: number): void {
  if (amount <= 0 || sourceKey.length === 0) return
  entry.healingSources[sourceKey] = (entry.healingSources[sourceKey] ?? 0) + amount
}

/** 战斗统计来源键固定值：无定义 ID 的内建机制以 `$` 前缀保留；其余来源直用配表定义 ID（严格对应 Domain.Combat.CombatStatSources）。 */
export const CombatStatSources = {
  BasicAttack: '$basic',
  Reflect: '$reflect',
  HpDrain: '$drain',
} as const

/** 单个伤害来源的累计输出：按物理·术法·真实三段分列。 */
export interface CombatDamageSourceTally {
  physical: number
  spell: number
  trueDamage: number
}

function statKindOf(unitKey: string): CombatStatUnitKind {
  if (unitKey === 'player') return CombatStatUnitKind.Self
  if (unitKey.startsWith('ally:') || unitKey.startsWith('summon:')) return CombatStatUnitKind.Ally
  return CombatStatUnitKind.Monster
}

export type CombatUnitStatDocument = CombatUnitStatEntry

export class CombatUnitStatsBook {
  private readonly _entries: CombatUnitStatEntry[] = []
  private readonly _byKey = new Map<string, CombatUnitStatEntry>()
  dirty = false

  get entries(): readonly CombatUnitStatEntry[] {
    return this._entries
  }

  clearDirty(): void {
    this.dirty = false
  }

  clear(): void {
    this._entries.length = 0
    this._byKey.clear()
    this.dirty = true
  }

  importDoc(doc: CombatUnitStatEntry): void {
    const e = this.register(doc.unitKey, doc.displayName)
    e.damageDealtPhysical += doc.damageDealtPhysical
    e.damageDealtSpell += doc.damageDealtSpell
    e.damageDealtTrue += doc.damageDealtTrue
    e.damageTakenTrue += doc.damageTakenTrue
    e.damageTakenPhysical += doc.damageTakenPhysical
    e.damageTakenSpell += doc.damageTakenSpell
    e.damageMitigatedPhysical += doc.damageMitigatedPhysical
    e.damageMitigatedSpell += doc.damageMitigatedSpell
    e.healingRegen += doc.healingRegen
    e.healingOther += doc.healingOther
    mergeElementDamage(e.damageDealtByElement, doc.damageDealtByElement)
    mergeElementDamage(e.damageTakenByElement, doc.damageTakenByElement)
    if (doc.damageSources) {
      for (const [key, src] of Object.entries(doc.damageSources)) {
        if (src.physical > 0) addDamageSource(e, key, CombatDamageKind.Physical, src.physical)
        if (src.spell > 0) addDamageSource(e, key, CombatDamageKind.Spell, src.spell)
        if (src.trueDamage > 0) addDamageSource(e, key, CombatDamageKind.True, src.trueDamage)
      }
    }
    if (doc.healingSources) {
      for (const [key, amount] of Object.entries(doc.healingSources)) addHealingSource(e, key, amount)
    }
    this.dirty = true
  }

  static keyOf(unit: CombatantState): string {
    return unit.isMonster && unit.definitionId !== null
      ? `monster:${unit.definitionId}`
      : unit.id
  }

  entry(unitKey: string): CombatUnitStatEntry {
    let e = this._byKey.get(unitKey)
    if (e) return e
    e = {
      unitKey,
      kind: statKindOf(unitKey),
      displayName: '',
      damageDealtPhysical: 0,
      damageDealtSpell: 0,
      damageDealtTrue: 0,
      damageTakenTrue: 0,
      damageTakenPhysical: 0,
      damageTakenSpell: 0,
      damageMitigatedPhysical: 0,
      damageMitigatedSpell: 0,
      healingRegen: 0,
      healingOther: 0,
      damageDealtByElement: createEmptyElementDamage(),
      damageTakenByElement: createEmptyElementDamage(),
      damageSources: {},
      healingSources: {},
    }
    this._byKey.set(unitKey, e)
    this._entries.push(e)
    this.dirty = true
    return e
  }

  register(unitKey: string, displayName: string): CombatUnitStatEntry {
    const e = this.entry(unitKey)
    if (e.displayName.length === 0 && displayName.length > 0) {
      e.displayName = displayName
      this.dirty = true
    }
    return e
  }

  recordHitUnit(
    attacker: CombatantState,
    target: CombatantState,
    kind: CombatDamageKind,
    damage: number,
    mitigated: number,
    element: CombatElement = CombatElement.None,
    damageSource: string = CombatStatSources.BasicAttack,
  ): void {
    this.recordHitKey(
      CombatUnitStatsBook.keyOf(attacker),
      CombatUnitStatsBook.keyOf(target),
      kind,
      damage,
      mitigated,
      element,
      damageSource,
    )
  }

  recordHitKey(
    attackerKey: string,
    targetKey: string,
    kind: CombatDamageKind,
    damage: number,
    mitigated: number,
    element: CombatElement = CombatElement.None,
    damageSource: string = CombatStatSources.BasicAttack,
  ): void {
    if (damage <= 0 && mitigated <= 0) return
    const attacker = this.entry(attackerKey)
    const target = this.entry(targetKey)
    if (kind === CombatDamageKind.True) {
      attacker.damageDealtTrue += damage
      target.damageTakenTrue += damage
    } else if (kind === CombatDamageKind.Spell) {
      attacker.damageDealtSpell += damage
      target.damageTakenSpell += damage
      target.damageMitigatedSpell += mitigated
    } else {
      attacker.damageDealtPhysical += damage
      target.damageTakenPhysical += damage
      target.damageMitigatedPhysical += mitigated
    }
    if (damage > 0) {
      const elKey = elementKeyOf(element)
      attacker.damageDealtByElement[elKey] += damage
      target.damageTakenByElement[elKey] += damage
    }
    addDamageSource(attacker, damageSource, kind, damage)
    this.dirty = true
  }

  recordHealingUnit(unit: CombatantState, autoRegen: boolean, amount: number, healingSource?: string): void {
    this.recordHealingKey(CombatUnitStatsBook.keyOf(unit), '', autoRegen, amount, healingSource)
  }

  recordHealingKey(
    unitKey: string,
    displayName: string,
    autoRegen: boolean,
    amount: number,
    healingSource?: string,
  ): void {
    if (amount <= 0) return
    const e = displayName.length > 0 ? this.register(unitKey, displayName) : this.entry(unitKey)
    if (autoRegen) {
      e.healingRegen += amount
    } else {
      e.healingOther += amount
      if (healingSource) addHealingSource(e, healingSource, amount)
    }
    this.dirty = true
  }
}

export interface PendingCombatTrigger {
  attacker: CombatantState
  target: CombatantState
  hitContext: CombatHitContext
  events: CombatEvent[]
  mainEventIndex: number
}

export interface CombatHitContext {
  encounter: CombatEncounterState
  attacker: CombatantState
  target: CombatantState
  attackStats: CombatantStats
  abilityId: string | null
  doubleAccuracy?: boolean
  zeroDirectDamage?: boolean
  postFinalDamageMultiplier?: number
  /** 友伤（攻守同阵营含自伤）：只派发攻击方侧命中反应，不累积威胁。 */
  friendlyFire?: boolean
  side: bigint
  count: number
  atSeconds: number
  broken: boolean
  parried: boolean
  hit: boolean
  critical: boolean
  rawDamage: number
  damage: number
  actualDamage: number
}

export class CombatEncounterState {
  readonly encounterId: string
  readonly isSymmetric: boolean
  wakeTracking = false
  readonly seed: bigint
  elapsedSeconds = 0
  readonly playerAllies: CombatantState[]
  readonly memberCount: number
  private departedSummons?: Map<string, CombatantState>

  addSummon(owner: CombatantState, unit: CombatantState): void {
    const side = owner.side === CombatSide.SideA ? this.playerAllies : this.enemies
    unit.summonerIndex = owner.sideIndex
    unit.sideIndex = side.length
    side.push(unit)
    ;(owner.summons ??= []).push(unit)
  }

  removeSummon(unit: CombatantState): void {
    const side = unit.side === CombatSide.SideA ? this.playerAllies : this.enemies
    const owner = side[unit.summonerIndex]
    owner.summons = owner.summons!.filter(u => u !== unit)
    side.splice(unit.sideIndex, 1)
    for (let i = unit.sideIndex; i < side.length; i++) side[i].sideIndex = i
    unit.hitpoints = 0
    if (this.isSymmetric) (this.departedSummons ??= new Map()).set(unit.id, unit)
  }
  readonly selfIndex: number
  readonly enemies: CombatantState[]
  readonly traitListeners: CombatTraitListeners
  deferAliveCountNotifications = false
  private _pendingAliveCountNotification = false
  activeWave: unknown = null
  outcome: CombatOutcome = CombatOutcome.Running
  sequence = 0
  readonly playerRespawnSeconds: number
  readonly wipeEndsBattle: boolean
  maxBattleSeconds = Number.POSITIVE_INFINITY
  timedOut = false
  battleStartReactionsApplied = false
  waveEndShieldsSettled = false
  readonly pendingTriggers: PendingCombatTrigger[] = []
  statsBook: CombatUnitStatsBook | null = null
  /** 当前推进边界外挂的衍生事件暂存队列（例如血祭阵满额爆发）；无触发时保持 null。 */
  derivedEvents: CombatEvent[] | null = null

  /** 将暂存的衍生事件并入外部事件数组并清空暂存。 */
  drainDerivedEvents(target: CombatEvent[]): void {
    if (!this.derivedEvents || this.derivedEvents.length === 0) return
    for (let i = 0; i < this.derivedEvents.length; i++) {
      target.push(this.derivedEvents[i])
    }
    this.derivedEvents.length = 0
  }

  private constructor(
    encounterId: string,
    seed: bigint,
    playerAllies: CombatantState[],
    selfIndex: number,
    enemies: CombatantState[],
    playerRespawnSeconds: number,
    wipeEndsBattle = false,
    isSymmetric = false,
  ) {
    this.encounterId = encounterId
    this.seed = seed
    this.playerAllies = playerAllies
    this.memberCount = playerAllies.length
    this.selfIndex = selfIndex
    this.enemies = enemies
    this.playerRespawnSeconds = playerRespawnSeconds
    this.wipeEndsBattle = wipeEndsBattle
    this.isSymmetric = isSymmetric
    this.traitListeners = new CombatTraitListeners(this)
  }

  get sideA(): readonly CombatantState[] {
    return this.playerAllies
  }

  get sideB(): readonly CombatantState[] {
    return this.enemies
  }

  static opposite(side: CombatSide): CombatSide {
    return side === CombatSide.SideA ? CombatSide.SideB : CombatSide.SideA
  }

  unitsOf(side: CombatSide): readonly CombatantState[] {
    return side === CombatSide.SideA ? this.playerAllies : this.enemies
  }

  alliesOf(unit: CombatantState): readonly CombatantState[] {
    return this.unitsOf(unit.side)
  }

  opponentsOf(unit: CombatantState): readonly CombatantState[] {
    return this.unitsOf(CombatEncounterState.opposite(unit.side))
  }

  findUnit(unitId: string | null | undefined): CombatantState | null {
    if (!unitId) return null
    for (let i = 0; i < this.playerAllies.length; i++) {
      if (this.playerAllies[i].id === unitId) return this.playerAllies[i]
    }
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].id === unitId) return this.enemies[i]
    }
    return this.departedSummons?.get(unitId) ?? null
  }

  get player(): CombatantState {
    return this.playerAllies[this.selfIndex]
  }

  get playerRespawnAtSeconds(): number {
    return this.player.respawnAtSeconds
  }

  set playerRespawnAtSeconds(val: number) {
    this.player.respawnAtSeconds = val
  }

  get isPlayerDowned(): boolean {
    return !this.player.isAlive && Number.isFinite(this.player.respawnAtSeconds)
  }

  get isAllAlliesDowned(): boolean {
    for (let i = 0; i < this.playerAllies.length; i++) {
      if (this.playerAllies[i].isAlive) return false
    }
    return true
  }

  get nextAllyRespawnAtSeconds(): number {
    let next = Number.POSITIVE_INFINITY
    for (let i = 0; i < this.playerAllies.length; i++) {
      if (!this.playerAllies[i].isAlive && this.playerAllies[i].respawnAtSeconds < next) {
        next = this.playerAllies[i].respawnAtSeconds
      }
    }
    return next
  }

  get primaryEnemy(): CombatantState | null {
    let primary: CombatantState | null = null
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i]
      if (e.isAlive && (primary === null || e.effectiveThreat > primary.effectiveThreat)) {
        primary = e
      }
    }
    return primary
  }

  initializeTraitListeners(): void {
    this.traitListeners.rebuild()
  }

  notifyAliveCountsChanged(): void {
    if (this.deferAliveCountNotifications) {
      this._pendingAliveCountNotification = true
      return
    }
    this.traitListeners.aliveCountsChanged()
  }

  flushAliveCountNotifications(): void {
    this.deferAliveCountNotifications = false
    if (!this._pendingAliveCountNotification) return
    this._pendingAliveCountNotification = false
    this.traitListeners.aliveCountsChanged()
  }

  canRespawn(allyIndex: number): { ok: boolean; retryAtSeconds: number } {
    const ally = this.playerAllies[allyIndex]
    if (ally.respawnDeadlineSeconds <= this.elapsedSeconds + 1e-12) {
      return { ok: true, retryAtSeconds: Number.POSITIVE_INFINITY }
    }
    if (ally.respawnPolicy === CombatRespawnPolicy.WaitAll) {
      if (this.allAlliesRespawnable(allyIndex)) {
        return { ok: true, retryAtSeconds: Number.POSITIVE_INFINITY }
      }
      return { ok: false, retryAtSeconds: this.nextAllyDecisionAt(allyIndex, ally) }
    }
    if (ally.respawnPolicy === CombatRespawnPolicy.WaitTarget) {
      if (
        ally.respawnTargetIndex < 0 ||
        ally.respawnTargetIndex >= this.playerAllies.length ||
        ally.respawnTargetIndex === allyIndex
      ) {
        return { ok: true, retryAtSeconds: Number.POSITIVE_INFINITY }
      }
      if (this.playerAllies[ally.respawnTargetIndex].isAlive) {
        return { ok: true, retryAtSeconds: Number.POSITIVE_INFINITY }
      }
      return { ok: false, retryAtSeconds: this.nextAllyDecisionAt(allyIndex, ally) }
    }
    return { ok: true, retryAtSeconds: Number.POSITIVE_INFINITY }
  }

  private allAlliesRespawnable(selfIndex: number): boolean {
    for (let i = 0; i < this.playerAllies.length; i++) {
      if (i === selfIndex) continue
      const other = this.playerAllies[i]
      if (other.isAlive) continue
      if (!Number.isFinite(other.respawnAtSeconds)) return false
    }
    return true
  }

  private nextAllyDecisionAt(selfIndex: number, ally: CombatantState): number {
    let next = Number.POSITIVE_INFINITY
    for (let i = 0; i < this.playerAllies.length; i++) {
      if (i === selfIndex) continue
      const other = this.playerAllies[i]
      if (other.isAlive) continue
      if (other.respawnAtSeconds < next) next = other.respawnAtSeconds
    }
    next = Math.min(next, ally.respawnDeadlineSeconds)
    return next > this.elapsedSeconds + 1e-12 ? next : this.elapsedSeconds + RESPAWN_RETRY_STEP_SECONDS
  }

  static create(
    encounterId: string,
    seed: bigint,
    player: CombatantTemplate,
    enemies: readonly CombatantTemplate[],
    playerRespawnSeconds = 0,
    wipeEndsBattle = false,
  ): CombatEncounterState {
    return CombatEncounterState.createAllied(
      encounterId,
      seed,
      [player],
      0,
      enemies,
      playerRespawnSeconds,
      wipeEndsBattle,
    )
  }

  static createAllied(
    encounterId: string,
    seed: bigint,
    allies: readonly CombatantTemplate[],
    selfIndex: number,
    enemies: readonly CombatantTemplate[],
    playerRespawnSeconds = 0,
    wipeEndsBattle = false,
  ): CombatEncounterState {
    const allyStates: CombatantState[] = new Array(allies.length)
    for (let i = 0; i < allies.length; i++) {
      const t = allies[i]
      const kind = t.kind ?? (t.isSummon ? CombatantKind.Summon : CombatantKind.Player)
      const u = new CombatantState(
        i === selfIndex ? 'player' : `ally:${i}`,
        t.stats,
        t.skills,
        CombatSide.SideA,
        kind,
      )
      u.sideIndex = i
      u.definitionId = t.definitionId ?? null
      u.rank = t.rank ?? null
      allyStates[i] = u
    }
    const enemyStates: CombatantState[] = new Array(enemies.length)
    for (let i = 0; i < enemies.length; i++) {
      const t = enemies[i]
      const kind = t.kind ?? (t.isSummon ? CombatantKind.Summon : CombatantKind.Monster)
      const u = new CombatantState(`enemy:${i}`, t.stats, t.skills, CombatSide.SideB, kind)
      u.sideIndex = i
      u.definitionId = t.definitionId ?? null
      u.rank = t.rank ?? null
      enemyStates[i] = u
    }
    for (let i = 0; i < allyStates.length; i++) applyBattleStartTraits(allyStates[i])
    for (let i = 0; i < enemyStates.length; i++) applyBattleStartTraits(enemyStates[i])
    const encounter = new CombatEncounterState(
      encounterId,
      seed,
      allyStates,
      selfIndex,
      enemyStates,
      playerRespawnSeconds,
      wipeEndsBattle,
      false,
    )
    encounter.initializeTraitListeners()
    return encounter
  }

  /** 创建双阵营完全对称遭遇（PVP 单人/多方斗法原生入口，镜像 Domain.CombatEncounterState.CreateSymmetric）。 */
  static createSymmetric(
    encounterId: string,
    seed: bigint,
    sideA: readonly CombatantTemplate[],
    sideB: readonly CombatantTemplate[],
  ): CombatEncounterState {
    const buildSide = (
      templates: readonly CombatantTemplate[],
      side: CombatSide,
      prefix: string,
    ): CombatantState[] => {
      const states: CombatantState[] = new Array(templates.length)
      for (let i = 0; i < templates.length; i++) {
        const t = templates[i]
        const kind = t.kind ?? (t.isSummon ? CombatantKind.Summon : CombatantKind.Player)
        const u = new CombatantState(`${prefix}:${i}`, t.stats, t.skills, side, kind)
        u.sideIndex = i
        u.definitionId = t.definitionId ?? null
        u.rank = t.rank ?? null
        states[i] = u
      }
      return states
    }
    const sideAStates = buildSide(sideA, CombatSide.SideA, 'sideA')
    const sideBStates = buildSide(sideB, CombatSide.SideB, 'sideB')
    for (let i = 0; i < sideAStates.length; i++) applyBattleStartTraits(sideAStates[i])
    for (let i = 0; i < sideBStates.length; i++) applyBattleStartTraits(sideBStates[i])
    const encounter = new CombatEncounterState(
      encounterId,
      seed,
      sideAStates,
      0,
      sideBStates,
      0,
      true,
      true,
    )
    encounter.initializeTraitListeners()
    return encounter
  }

  static snapshot(state: CombatantState): CombatantSnapshot {
    return {
      fabao: state.fabao && { ...state.fabao },
      fabaoPaidMana: state.fabaoPaidMana,
      fabaoBellCarry: state.fabaoBellCarry,
      mirrorMana: state.mirrorMana,
      tunriMana: state.tunriMana,
      summons: state.summons?.filter(u => u.isAlive).map(u => ({ id: u.id, stats: u.stats,
        sourceId: u.summonSourceId, expires: u.summonExpiresAtSeconds, sideIndex: u.sideIndex,
        state: CombatEncounterState.snapshot(u) })),
      hitpoints: state.hitpoints,
      manapoints: state.manapoints,
      shield: state.shield,
      nextAttackAtSeconds: state.nextAttackAtSeconds,
      pendingActionDurationSeconds: state.pendingActionDurationSeconds,
      attackCount: state.attackCount,
      threat: state.threat,
      pendingSkillIndex: state.pendingSkillIndex,
      threatBonusPoints: state.threatBonusPoints,
      bonusAbsorptionPoints: state.bonusAbsorptionPoints,
      skillCooldownUntil: state.skillCooldownUntil ? [...state.skillCooldownUntil] : null,
      skillCastCount: state.skillCastCount,
      buffs: state.buffs.length === 0 ? null : state.buffs.map((b) => ({ ...b })),
      respawnAtSeconds: Number.isFinite(state.respawnAtSeconds) ? state.respawnAtSeconds : null,
      respawnPolicy: state.respawnPolicy,
      respawnTargetIndex: state.respawnTargetIndex,
      respawnDeadlineSeconds: Number.isFinite(state.respawnDeadlineSeconds)
        ? state.respawnDeadlineSeconds
        : null,
      respawnWaitingUntilSeconds: Number.isFinite(state.respawnWaitingUntilSeconds)
        ? state.respawnWaitingUntilSeconds
        : null,
      traits: [...state.traits],
      traitLevels: state.traitLevels ? { ...state.traitLevels } : null,
      lastTianleiTriggerAtSeconds:
        state.lastTianleiTriggerAtSeconds >= 0 ? state.lastTianleiTriggerAtSeconds : null,
      lastXueshaTriggerAtSeconds:
        state.lastXueshaTriggerAtSeconds >= 0 ? state.lastXueshaTriggerAtSeconds : null,
      lastZhenyueTriggerAtSeconds:
        state.lastZhenyueTriggerAtSeconds >= 0 ? state.lastZhenyueTriggerAtSeconds : null,
      lastShanshenbuTriggerAtSeconds:
        state.lastShanshenbuTriggerAtSeconds >= 0 ? state.lastShanshenbuTriggerAtSeconds : null,
      lastDirectDamageAtSeconds:
        state.lastDirectDamageAtSeconds >= 0 ? state.lastDirectDamageAtSeconds : null,
      lastEleiTriggerAtSeconds:
        state.lastEleiTriggerAtSeconds >= 0 ? state.lastEleiTriggerAtSeconds : null,
      starfallTriggered: state.starfallTriggered,
    }
  }

  static applySnapshot(
    state: CombatantState,
    snap: CombatantSnapshot,
    maxHitpoints: number,
    maxManapoints: number,
  ): void {
    state.fabao = snap.fabao && { ...snap.fabao }
    state.fabaoPaidMana = snap.fabaoPaidMana ?? 0
    state.fabaoBellCarry = snap.fabaoBellCarry ?? 0
    state.mirrorMana = snap.mirrorMana ?? 0
    state.tunriMana = snap.tunriMana ?? 0
    state.hitpoints = Math.max(0, Math.min(snap.hitpoints, maxHitpoints))
    state.manapoints = Math.max(0, Math.min(snap.manapoints, maxManapoints))
    state.shield = state.hitpoints <= 1e-12 ? 0 : Math.max(0, snap.shield ?? 0)
    state.nextAttackAtSeconds = snap.nextAttackAtSeconds
    state.pendingActionDurationSeconds = snap.pendingActionDurationSeconds ?? 0
    state.attackCount = snap.attackCount
    state.threat = snap.threat
    state.threatBonusPoints = snap.threatBonusPoints
    state.bonusAbsorptionPoints = snap.bonusAbsorptionPoints
    state.pendingSkillIndex =
      snap.pendingSkillIndex >= 0 && snap.pendingSkillIndex < state.skills.length
        ? snap.pendingSkillIndex
        : -1
    if (state.skills.length > 0) {
      const restored = new Array<number>(state.skills.length).fill(0)
      if (snap.skillCooldownUntil) {
        const copyCount = Math.min(snap.skillCooldownUntil.length, state.skills.length)
        for (let i = 0; i < copyCount; i++) restored[i] = snap.skillCooldownUntil[i]
      }
      state.skillCooldownUntil = restored
    } else {
      state.skillCooldownUntil = null
    }
    state.skillCastCount = snap.skillCastCount
    state.lastTianleiTriggerAtSeconds = snap.lastTianleiTriggerAtSeconds ?? -1
    state.lastXueshaTriggerAtSeconds = snap.lastXueshaTriggerAtSeconds ?? -1
    state.lastZhenyueTriggerAtSeconds = snap.lastZhenyueTriggerAtSeconds ?? -1
    state.lastShanshenbuTriggerAtSeconds = snap.lastShanshenbuTriggerAtSeconds ?? -1
    state.lastDirectDamageAtSeconds = snap.lastDirectDamageAtSeconds ?? -1
    state.lastEleiTriggerAtSeconds = snap.lastEleiTriggerAtSeconds ?? -1
    state.starfallTriggered = snap.starfallTriggered === true
    state.respawnAtSeconds = snap.respawnAtSeconds ?? Number.POSITIVE_INFINITY
    state.respawnPolicy = snap.respawnPolicy
    state.respawnTargetIndex = snap.respawnTargetIndex
    state.respawnDeadlineSeconds = snap.respawnDeadlineSeconds ?? Number.POSITIVE_INFINITY
    state.respawnWaitingUntilSeconds = snap.respawnWaitingUntilSeconds ?? Number.POSITIVE_INFINITY
    state.replaceBuffs(snap.buffs)
    if (!state.isAlive || !((state.stats.equipmentPassives ?? 0) & EquipmentPassives.Mingmie)) state.clearMingmie()
    if (!state.isAlive) state.removeBuffsWhere((buff) => isQingtianBuff(buff.buffId))
    state.restoreTraits(snap.traits, snap.traitLevels)
  }

  static restore(
    encounterId: string,
    seed: bigint,
    player: CombatantTemplate,
    playerSnapshot: CombatantSnapshot,
    enemies: readonly CombatantTemplate[],
    enemySnapshots: readonly CombatantSnapshot[],
    elapsedSeconds: number,
    outcome: CombatOutcome,
    sequence = 0,
    playerRespawnSeconds = 0,
    playerRespawnAtSeconds = Number.POSITIVE_INFINITY,
    wipeEndsBattle = false,
  ): CombatEncounterState {
    const snap: CombatantSnapshot = {
      ...playerSnapshot,
      respawnAtSeconds: Number.isFinite(playerRespawnAtSeconds) ? playerRespawnAtSeconds : null,
    }
    return CombatEncounterState.restoreAllied(
      encounterId,
      seed,
      [player],
      [snap],
      0,
      enemies,
      enemySnapshots,
      elapsedSeconds,
      outcome,
      sequence,
      playerRespawnSeconds,
      wipeEndsBattle,
    )
  }

  static restoreAllied(
    encounterId: string,
    seed: bigint,
    allies: readonly CombatantTemplate[],
    allySnapshots: readonly CombatantSnapshot[],
    selfIndex: number,
    enemies: readonly CombatantTemplate[],
    enemySnapshots: readonly CombatantSnapshot[],
    elapsedSeconds: number,
    outcome: CombatOutcome,
    sequence = 0,
    playerRespawnSeconds = 0,
    wipeEndsBattle = false,
  ): CombatEncounterState {
    const encounter = CombatEncounterState.createAllied(
      encounterId,
      seed,
      allies,
      selfIndex,
      enemies,
      playerRespawnSeconds,
      wipeEndsBattle,
    )
    for (let i = 0; i < allies.length; i++) {
      CombatEncounterState.applySnapshot(
        encounter.playerAllies[i],
        allySnapshots[i],
        allies[i].stats.maxHitpoints,
        allies[i].stats.maxManapoints,
      )
    }
    for (let i = 0; i < enemies.length; i++) {
      CombatEncounterState.applySnapshot(
        encounter.enemies[i],
        enemySnapshots[i],
        enemies[i].stats.maxHitpoints,
        enemies[i].stats.maxManapoints,
      )
    }
    const summons = allySnapshots.flatMap((snap, owner) => (snap.summons ?? []).map(saved => ({ saved, owner })))
    for (const { saved, owner } of summons.sort((a, b) => a.saved.sideIndex - b.saved.sideIndex)) {
      const unit = new CombatantState(saved.id, saved.stats, [], CombatSide.SideA, CombatantKind.Summon)
      unit.summonSourceId = saved.sourceId
      unit.summonExpiresAtSeconds = saved.expires
      CombatEncounterState.applySnapshot(unit, saved.state, saved.stats.maxHitpoints, saved.stats.maxManapoints)
      encounter.addSummon(encounter.playerAllies[owner], unit)
    }
    encounter.elapsedSeconds = elapsedSeconds
    encounter.outcome = outcome
    encounter.sequence = sequence
    encounter.battleStartReactionsApplied = true
    encounter.waveEndShieldsSettled = outcome !== CombatOutcome.Running
    encounter.initializeTraitListeners()
    return encounter
  }
}

/** 入场、恢复和即时消耗品求值使用同一敌人上限，避免恢复时把强化妖兽当前气血钳低。 */
export function scaleWaveMonsterStats(
  baseStats: CombatantStats,
  difficulty: number,
  dungeon: boolean,
  weaken: number,
  trueFightPoints: number,
): CombatantStats {
  const stats = dungeon
    ? scaleDungeonMonsterStats(baseStats, difficulty)
    : weakenMonsterStats(scaleMonsterStats(baseStats, difficulty), weaken)
  return trueFightPoints > 0 ? { ...stats, maxHitpoints: stats.maxHitpoints * 4 } : stats
}

export function scaleMonsterStats(baseStats: CombatantStats, difficulty: number): CombatantStats {
  const clamped = Math.min(Math.max(Math.trunc(difficulty), 0), 5)
  const mult = Math.pow(1.25, clamped)
  if (mult === 1.0) {
    // 难度 0 也按 Math.Ceiling(x * 1) 执行与 C# 逐位对齐（防止浮点数尾差）
    return {
      ...baseStats,
      maxHitpoints: Math.ceil(baseStats.maxHitpoints),
      attackPower: Math.ceil(baseStats.attackPower),
      defense: Math.ceil(baseStats.defense),
      spellAttack: Math.ceil(baseStats.spellAttack),
      maxManapoints: Math.ceil(baseStats.maxManapoints),
      magicResistance: Math.ceil(baseStats.magicResistance),
      accuracy: Math.ceil(baseStats.accuracy),
      evasion: Math.ceil(baseStats.evasion),
      critical: Math.ceil(baseStats.critical),
      criticalResistance: Math.ceil(baseStats.criticalResistance),
      criticalDamagePoints: Math.ceil(baseStats.criticalDamagePoints),
      breakPower: Math.ceil(baseStats.breakPower),
      parryResolve: Math.ceil(baseStats.parryResolve),
      physicalDamageBonusPoints: Math.ceil(baseStats.physicalDamageBonusPoints),
      spellDamageBonusPoints: Math.ceil(baseStats.spellDamageBonusPoints),
      totalDamageBonusPoints: Math.ceil(baseStats.totalDamageBonusPoints),
      basicAttackBonusPoints: Math.ceil(baseStats.basicAttackBonusPoints),
      skillBonusPoints: Math.ceil(baseStats.skillBonusPoints),
      talismanDamageBonusPoints: Math.ceil(baseStats.talismanDamageBonusPoints),
      formationDamageBonusPoints: Math.ceil(baseStats.formationDamageBonusPoints),
      physicalDamageReductionPoints: Math.ceil(baseStats.physicalDamageReductionPoints),
      spellDamageReductionPoints: Math.ceil(baseStats.spellDamageReductionPoints),
      damageAbsorptionPoints: Math.ceil(baseStats.damageAbsorptionPoints),
      fixedDamageBonus: Math.ceil(baseStats.fixedDamageBonus),
      fixedDamageReduction: Math.ceil(baseStats.fixedDamageReduction),
      fixedPhysicalDamageBonus: Math.ceil(baseStats.fixedPhysicalDamageBonus),
      fixedPhysicalDamageReduction: Math.ceil(baseStats.fixedPhysicalDamageReduction),
      fixedSpellDamageBonus: Math.ceil(baseStats.fixedSpellDamageBonus),
      fixedSpellDamageReduction: Math.ceil(baseStats.fixedSpellDamageReduction),
      attackSpeedPoints: Math.ceil(baseStats.attackSpeedPoints),
      actionSpeedPoints: Math.ceil(baseStats.actionSpeedPoints),
      cooldownReductionPoints: Math.ceil(baseStats.cooldownReductionPoints),
      threatBonusPoints: Math.ceil(baseStats.threatBonusPoints),
      hpRegen: Math.ceil(baseStats.hpRegen),
      mpRegen: Math.ceil(baseStats.mpRegen),
      combatExperience: Math.ceil(baseStats.combatExperience),
    }
  }
  return {
    ...baseStats,
    maxHitpoints: Math.ceil(baseStats.maxHitpoints * mult),
    attackPower: Math.ceil(baseStats.attackPower * mult),
    defense: Math.ceil(baseStats.defense * mult),
    spellAttack: Math.ceil(baseStats.spellAttack * mult),
    maxManapoints: Math.ceil(baseStats.maxManapoints * mult),
    magicResistance: Math.ceil(baseStats.magicResistance * mult),
    accuracy: Math.ceil(baseStats.accuracy * mult),
    evasion: Math.ceil(baseStats.evasion * mult),
    critical: Math.ceil(baseStats.critical * mult),
    criticalResistance: Math.ceil(baseStats.criticalResistance * mult),
    criticalDamagePoints: Math.ceil(baseStats.criticalDamagePoints * mult),
    breakPower: Math.ceil(baseStats.breakPower * mult),
    parryResolve: Math.ceil(baseStats.parryResolve * mult),
    physicalDamageBonusPoints: Math.ceil(baseStats.physicalDamageBonusPoints * mult),
    spellDamageBonusPoints: Math.ceil(baseStats.spellDamageBonusPoints * mult),
    totalDamageBonusPoints: Math.ceil(baseStats.totalDamageBonusPoints * mult),
    basicAttackBonusPoints: Math.ceil(baseStats.basicAttackBonusPoints * mult),
    skillBonusPoints: Math.ceil(baseStats.skillBonusPoints * mult),
    talismanDamageBonusPoints: Math.ceil(baseStats.talismanDamageBonusPoints * mult),
    formationDamageBonusPoints: Math.ceil(baseStats.formationDamageBonusPoints * mult),
    physicalDamageReductionPoints: Math.ceil(baseStats.physicalDamageReductionPoints * mult),
    spellDamageReductionPoints: Math.ceil(baseStats.spellDamageReductionPoints * mult),
    damageAbsorptionPoints: Math.ceil(baseStats.damageAbsorptionPoints * mult),
    fixedDamageBonus: Math.ceil(baseStats.fixedDamageBonus * mult),
    fixedDamageReduction: Math.ceil(baseStats.fixedDamageReduction * mult),
    fixedPhysicalDamageBonus: Math.ceil(baseStats.fixedPhysicalDamageBonus * mult),
    fixedPhysicalDamageReduction: Math.ceil(baseStats.fixedPhysicalDamageReduction * mult),
    fixedSpellDamageBonus: Math.ceil(baseStats.fixedSpellDamageBonus * mult),
    fixedSpellDamageReduction: Math.ceil(baseStats.fixedSpellDamageReduction * mult),
    attackSpeedPoints: Math.ceil(baseStats.attackSpeedPoints * mult),
    actionSpeedPoints: Math.ceil(baseStats.actionSpeedPoints * mult),
    cooldownReductionPoints: Math.ceil(baseStats.cooldownReductionPoints * mult),
    threatBonusPoints: Math.ceil(baseStats.threatBonusPoints * mult),
    hpRegen: Math.ceil(baseStats.hpRegen * mult),
    mpRegen: Math.ceil(baseStats.mpRegen * mult),
    combatExperience: Math.ceil(baseStats.combatExperience * mult),
  }
}
