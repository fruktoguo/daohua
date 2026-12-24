// 对称战斗（isSymmetric）的同刻同时生效波次缓冲区
// 严格对应 DaoHua.Ecs.SimultaneousCombatWave

import { BANNER, bannerEvent, onFabaoDamage, stun } from './fabaoCombat.ts'
import {
  CombatEncounterState,
  CombatantState,
  buffEffectValue,
  normalizeBuffStacks,
  type CombatEvent,
} from './combatModels.ts'
import {
  BATTLE_LIFETIME_SECONDS,
  BuffEffectChannel,
  BuffIds,
  EquipmentPassives,
  JIANJUE_MAX_STACKS,
  JIANJUE_PER_STACK_RATIO,
  TraitIds,
  containsTrait,
  isQingtianBuff,
  traitLevelScale,
} from './rules.ts'

/** 受击叠层：金背撼岳甲【坚决】每次受击 +1 层（上限 30 层），满 30 层同步授予【参天决意】。 */
export function addJianjueStacks(target: CombatantState, addedStacks: number): void {
  if (
    addedStacks <= 0 ||
    !target.isAlive ||
    ((target.stats.equipmentPassives ?? 0) & EquipmentPassives.Jianjue) === 0
  ) {
    return
  }
  const existing = target.buffs.find((b) => b.buffId === BuffIds.Jianjue)
  const cur = existing ? existing.stacks : 0
  const next = Math.min(JIANJUE_MAX_STACKS, cur + addedStacks)
  if (next > cur) {
    target.setBuff({
      buffId: BuffIds.Jianjue,
      expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
      stacks: next,
      name: '坚决',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: [
        { channel: BuffEffectChannel.DefensePostRatio, value: JIANJUE_PER_STACK_RATIO },
        { channel: BuffEffectChannel.MagicResistancePostRatio, value: JIANJUE_PER_STACK_RATIO },
      ],
      statRatios: null,
      sourceUnitId: null,
    })
  }
  if (next >= JIANJUE_MAX_STACKS && target.buffStacks(BuffIds.CantianJueyi) <= 0) {
    target.setBuff({
      buffId: BuffIds.CantianJueyi,
      expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
      stacks: 1,
      name: '参天决意',
      resetOnWave: true,
      missingHitpointsPerStack: 0,
      effects: null,
      statRatios: null,
      sourceUnitId: null,
    })
  }
}

const QINGTIAN_MAX_STACKS = 50
const QINGTIAN_RAGE_MAX_STACKS = 10
const QINGTIAN_EFFECTS = [
  { channel: BuffEffectChannel.DefensePostRatio, value: 0.01 },
  { channel: BuffEffectChannel.MagicResistancePostRatio, value: 0.01 },
]

function setQingtianBuff(unit: CombatantState, stacks: number, rage: boolean): void {
  unit.setBuff({
    buffId: rage ? BuffIds.QingtianRage : BuffIds.Qingtian,
    name: rage ? '擎天之怒' : '擎天',
    stacks,
    expiresAtSeconds: BATTLE_LIFETIME_SECONDS,
    resetOnWave: true,
    missingHitpointsPerStack: 0,
    effects: rage ? null : QINGTIAN_EFFECTS,
    statRatios: null,
    sourceUnitId: null,
  })
}

export function addQingtianStacks(target: CombatantState, addedStacks: number): void {
  if (!target.isAlive || !containsTrait(target.traits, TraitIds.Qingtianzhinu)) return
  const current = target.buffStacks(BuffIds.Qingtian)
  const next = Math.min(QINGTIAN_MAX_STACKS, current + addedStacks)
  if (next <= current) return
  setQingtianBuff(target, next, false)
  if (next === QINGTIAN_MAX_STACKS) setQingtianBuff(target, 1, true)
}

export function addQingtianRageStack(attacker: CombatantState, oldStacks: number): void {
  if (attacker.isAlive && oldStacks < QINGTIAN_RAGE_MAX_STACKS) setQingtianBuff(attacker, oldStacks + 1, true)
}

/** 普攻主段和擎天附伤共用一次受击资格，附伤不再给蓄意或坚决计层。 */
export interface BasicHitDamageSegment {
  qingtianHit: { counted: boolean }
  rage: boolean
}

interface PendingDamageEntry {
  attacker: CombatantState
  target: CombatantState
  damage: number
  accumulateXuyi: boolean
  bypassShield: boolean
  basicHit: BasicHitDamageSegment | null
  directBasic: boolean
  healthCost: boolean
  elemental: boolean
  accumulateXueji: boolean
}

export type WaveHealRecordKind = 'heal' | 'hpDrain'

interface PendingHealEntry {
  source: CombatantState
  target: CombatantState
  recordKind: WaveHealRecordKind
  amount: number
  defId: string | null
  combatEventIndex: number
}

/** 欲速则不达留一裁决（与 combatEngine.ts 共享口径）。 */
export function limitDamageForHaste(
  attacker: CombatantState,
  hitpoints: number,
  damage: number,
): number {
  if (hitpoints > 1 && damage >= hitpoints && containsTrait(attacker.stats.traits, TraitIds.Haste)) {
    return hitpoints - 1
  }
  return damage
}

/**
 * 同刻同时生效波次缓冲区：
 * 阶段 1 基于波初冻结快照求值全部伤害/治疗/吸血/反伤/阵盘反击/Buff；
 * 阶段 2 在波末按「统一落伤 → 仍存活者结算护盾获取、治疗与吸血 → 灵力/威胁/Buff 与派生层数 → 刷新存活人数 → 回填事件资源」原子提交。
 */
export class SimultaneousCombatWave {
  readonly stuns: CombatantState[] = []
  readonly summons: Array<() => void> = []
  private readonly _localVirtualHp = new Map<CombatantState, number>()
  private readonly _localVirtualShield = new Map<CombatantState, number>()
  private readonly _localBlockConsumed = new Set<CombatantState>()
  private readonly _blockBuffConsumed = new Set<CombatantState>()
  private readonly _damages: PendingDamageEntry[] = []
  private readonly _heals: PendingHealEntry[] = []
  private readonly _manaDeltas = new Map<CombatantState, number>()
  private _guichao?: Array<{ unit: CombatantState; paid: number }>
  private readonly _shieldGains = new Map<CombatantState, number>()
  private readonly _shieldConsumed = new Set<CombatantState>()
  private readonly _threatDeltas = new Map<CombatantState, number>()
  private readonly _threatBonusDeltas = new Map<CombatantState, number>()
  private readonly _buffRemoveOps: Array<() => void> = []
  private readonly _buffOps: Array<() => void> = []
  private readonly _xuyiConsumed = new Set<CombatantState>()
  private readonly _shengjizhanfangGains = new Map<CombatantState, number>()
  private readonly _eventsStartIndex: number
  private _xuejiExternalGain = 0

  constructor(eventsStartIndex: number) {
    this._eventsStartIndex = eventsStartIndex
  }

  /** 切换至本波次下一名出手单位前重置本地虚拟气血与护盾。 */
  beginActor(): void {
    this._localVirtualHp.clear()
    this._localVirtualShield.clear()
    this._localBlockConsumed.clear()
  }

  /** 读取目标在当前出手者视角下的剩余气血。 */
  getLocalVirtualHp(target: CombatantState): number {
    return this._localVirtualHp.get(target) ?? target.hitpoints
  }

  /** 读取目标在当前出手者视角下的剩余护盾。 */
  getLocalVirtualShield(target: CombatantState): number {
    return this._localVirtualShield.get(target) ?? target.shield
  }

  /** 判断目标在当前出手者本次动作内是否仍存活。 */
  isLocallyAlive(target: CombatantState): boolean {
    return this.getLocalVirtualHp(target) > 1e-12
  }

  /** 登记一次同刻护盾获取（波末仅对仍存活目标落账）。 */
  addShieldGain(target: CombatantState, amount: number): void {
    if (!Number.isFinite(amount) || amount <= 1e-9) return
    this._shieldGains.set(target, (this._shieldGains.get(target) ?? 0) + amount)
  }

  /** 登记本波次单位主动引爆并消耗全部护盾（如「迸裂」）。 */
  consumeAllShield(unit: CombatantState): void {
    this._shieldConsumed.add(unit)
  }

  /** 登记一次同刻伤害并返回按当前出手者虚拟护盾与气血裁决的伤害与实伤。 */
  recordDamage(
    attacker: CombatantState,
    target: CombatantState,
    damage: number,
    accumulateXuyi: boolean,
    bypassShield = false,
    basicHit: BasicHitDamageSegment | null = null,
    isDirectHit = true,
    accumulateXueji = true,
    elemental = true,
    healthCost = false,
    directBasic = false,
  ): { damage: number; actual: number } {
    const virtualHp = this.getLocalVirtualHp(target)
    if (virtualHp <= 1e-12) return { damage: 0, actual: 0 }
    let remaining = Math.max(0, damage)
    // 单次直接打击按比例抵挡（如天罡护体符），位于护盾结算前；仅直接打击触发且首次生效即消耗状态。
    if (isDirectHit && remaining > 0 && !this._localBlockConsumed.has(target)) {
      const blockRatio = target.buffTotal(BuffEffectChannel.NextHitDamageBlockRatio)
      if (blockRatio > 0) {
        const capRatio = target.buffTotal(BuffEffectChannel.NextHitDamageBlockMaxHpRatio)
        const maxBlock = capRatio > 0 ? target.stats.maxHitpoints * capRatio : Number.POSITIVE_INFINITY
        const blocked = Math.min(remaining * Math.min(1, blockRatio), maxBlock)
        remaining = Math.max(0, remaining - blocked)
        this._localBlockConsumed.add(target)
        this._blockBuffConsumed.add(target)
      }
    }
    let shieldAbsorbed = 0
    if (!bypassShield) {
      const virtualShield = this.getLocalVirtualShield(target)
      if (virtualShield > 0 && remaining > 0) {
        shieldAbsorbed = Math.min(virtualShield, remaining)
        this._localVirtualShield.set(target, Math.max(0, virtualShield - shieldAbsorbed))
        remaining -= shieldAbsorbed
      }
    }
    const limitedHp = remaining > 0 ? limitDamageForHaste(attacker, virtualHp, remaining) : 0
    const nextVirtualHp = Math.max(0, virtualHp - limitedHp)
    const actual = virtualHp - nextVirtualHp
    this._localVirtualHp.set(target, nextVirtualHp)
    const totalDealt = shieldAbsorbed + limitedHp
    this._damages.push({ attacker, target, damage: totalDealt, accumulateXuyi, bypassShield, basicHit, directBasic, accumulateXueji, elemental, healthCost })
    return { damage: totalDealt, actual }
  }

  /** 登记一次同刻治疗/吸血（波末扣伤后仅对存活目标按缺血上限落账）。 */
  recordHeal(
    source: CombatantState,
    target: CombatantState,
    amount: number,
    defId: string | null = null,
    combatEventIndex = -1,
    recordKind: WaveHealRecordKind = 'heal',
  ): void {
    if (!Number.isFinite(amount) || amount <= 1e-9) return
    this._heals.push({ source, target, recordKind, amount, defId, combatEventIndex })
  }

  /** 登记灵力净变动。 */
  addManaDelta(unit: CombatantState, delta: number): void {
    if (delta === 0) return
    this._manaDeltas.set(unit, (this._manaDeltas.get(unit) ?? 0) + delta)
  }

  recordGuichao(unit: CombatantState, paid: number): void {
    ;(this._guichao ??= []).push({ unit, paid })
  }

  /** 读取单位在波初快照上的可用灵力（叠加本波已发生的灵力变动）。 */
  getEffectiveMana(unit: CombatantState): number {
    const next = unit.manapoints + (this._manaDeltas.get(unit) ?? 0)
    return Math.max(0, Math.min(unit.stats.maxManapoints, next))
  }

  /** 登记基础威胁变动。 */
  addThreatDelta(unit: CombatantState, delta: number): void {
    if (delta === 0) return
    this._threatDeltas.set(unit, (this._threatDeltas.get(unit) ?? 0) + delta)
  }

  /** 登记威胁增幅点数变动。 */
  addThreatBonusDelta(unit: CombatantState, delta: number): void {
    if (delta === 0) return
    this._threatBonusDeltas.set(unit, (this._threatBonusDeltas.get(unit) ?? 0) + delta)
  }

  /**
   * 延迟 Buff 变更至波末分两阶段应用：
   * `remove` 阶段先消费针对波初快照的清除/扣层，`grant` 阶段再落账本波新增叠层，严格消除遍历顺序依赖。
   */
  deferBuffOp(op: () => void, phase: 'remove' | 'grant' = 'grant'): void {
    if (phase === 'remove') this._buffRemoveOps.push(op)
    else this._buffOps.push(op)
  }

  /** 同刻波次内每名单位至多消费一次「蓄意」爆发。 */
  tryConsumeXuyi(attacker: CombatantState): boolean {
    if (this._xuyiConsumed.has(attacker)) return false
    this._xuyiConsumed.add(attacker)
    return true
  }

  /** 登记本波次直接治疗为施法者产生的「生机绽放」新增层数，波末统一落给仍存活者。 */
  addShengjiZhanfangGain(caster: CombatantState, stacks: number): void {
    if (!Number.isFinite(stacks) || stacks <= 0) return
    this._shengjizhanfangGains.set(caster, (this._shengjizhanfangGains.get(caster) ?? 0) + stacks)
  }

  /** 登记同刻波次内非伤害路径产生的实际掉血层数，波末一并计入血祭阵。 */
  addXuejiGain(stacks: number): void {
    if (!Number.isFinite(stacks) || stacks <= 0) return
    this._xuejiExternalGain += stacks
  }

  /** 波末原子提交全部同刻状态变更并回填事件资源快照。 */
  commit(
    encounter: CombatEncounterState,
    events: CombatEvent[],
    onXuejiGain?: (totalGain: number) => void,
  ): void {
    const xuyiGains = new Map<CombatantState, number>()
    const jianjueHits = new Map<CombatantState, number>()
    const qingtianHits = new Map<CombatantState, number>()
    const wasAliveBefore = new Map<CombatantState, boolean>()
    for (let i = 0; i < encounter.sideA.length; i++) {
      wasAliveBefore.set(encounter.sideA[i], encounter.sideA[i].isAlive)
    }
    for (let i = 0; i < encounter.sideB.length; i++) {
      wasAliveBefore.set(encounter.sideB[i], encounter.sideB[i].isAlive)
    }

    // 1. 统一应用本波主动消耗护盾与全部同刻伤害（护盾先吸收，溢出遵守欲速则不达留一与蓄意积累）
    for (const consumedUnit of this._shieldConsumed) {
      consumedUnit.shield = 0
    }
    let xuejiDamageGain = 0
    for (let i = 0; i < this._damages.length; i++) {
      const entry = this._damages[i]
      if (!entry.target.isAlive) continue
      let remaining = Math.max(0, entry.damage)
      let absorbed = 0
      if (!entry.bypassShield && entry.target.shield > 0 && remaining > 0) {
        absorbed = Math.min(entry.target.shield, remaining)
        entry.target.shield = Math.max(0, entry.target.shield - absorbed)
        remaining -= absorbed
      }
      const applied = remaining > 0 ? limitDamageForHaste(entry.attacker, entry.target.hitpoints, remaining) : 0
      const before = entry.target.hitpoints
      entry.target.hitpoints = Math.max(0, before - applied)
      const actual = before - entry.target.hitpoints
      if (entry.directBasic && actual > 0) entry.attacker.lightMingmie()
      if (!entry.healthCost) onFabaoDamage(encounter, entry.attacker, entry.target, actual, entry.elemental && !entry.basicHit?.rage, this)
      if (entry.accumulateXueji && actual > 0) {
        xuejiDamageGain += normalizeBuffStacks(actual)
      }
      if (!entry.target.isAlive) entry.target.shield = 0
      if (
        !entry.basicHit?.rage &&
        entry.attacker !== entry.target &&
        absorbed + applied > 0 &&
        ((entry.target.stats.equipmentPassives ?? 0) & EquipmentPassives.Jianjue) !== 0
      ) {
        jianjueHits.set(entry.target, (jianjueHits.get(entry.target) ?? 0) + 1)
      }
      if (
        entry.attacker.side !== entry.target.side &&
        (absorbed > 0 || actual > 0) &&
        containsTrait(entry.target.traits, TraitIds.Qingtianzhinu) &&
        !entry.basicHit?.qingtianHit.counted
      ) {
        if (entry.basicHit) entry.basicHit.qingtianHit.counted = true
        qingtianHits.set(entry.target, (qingtianHits.get(entry.target) ?? 0) + 1)
      }
      if (
        entry.accumulateXuyi &&
        actual > 0 &&
        containsTrait(entry.target.stats.traits, TraitIds.Xuyi)
      ) {
        const gain = normalizeBuffStacks(actual * traitLevelScale(entry.target.stats.traitLevels, TraitIds.Xuyi))
        if (gain > 0) {
          xuyiGains.set(entry.target, (xuyiGains.get(entry.target) ?? 0) + gain)
        }
      }
    }

    // 2. 仍存活单位结算护盾获取与同刻治疗/吸血
    for (const [unit, shieldGain] of this._shieldGains.entries()) {
      if (unit.isAlive && shieldGain > 0) {
        unit.shield += shieldGain
      }
    }

    const claimedHealEventIndices = new Set<number>()
    const droppedGhostEventIndices = new Set<number>()
    for (let i = 0; i < this._heals.length; i++) {
      const explicitIdx = this._heals[i].combatEventIndex
      if (explicitIdx >= 0 && explicitIdx < events.length) {
        claimedHealEventIndices.add(explicitIdx)
      }
    }

    for (let i = 0; i < this._heals.length; i++) {
      const heal = this._heals[i]
      let actualHealed = 0
      if (heal.target.isAlive) {
        actualHealed = Math.min(
          heal.target.stats.maxHitpoints - heal.target.hitpoints,
          Math.max(0, heal.amount),
        )
        if (actualHealed > 1e-9) {
          heal.target.hitpoints += actualHealed
          encounter.statsBook?.recordHealingUnit(heal.source, false, actualHealed, heal.defId ?? undefined)
        }
      }
      if (heal.defId === BANNER) {
        if (actualHealed > 0) events.push(bannerEvent(encounter, heal.target, actualHealed))
        continue
      }
      let matchedEventIndex = -1
      if (heal.combatEventIndex >= 0 && heal.combatEventIndex < events.length) {
        matchedEventIndex = heal.combatEventIndex
      } else {
        for (let eIdx = this._eventsStartIndex; eIdx < events.length; eIdx++) {
          if (claimedHealEventIndices.has(eIdx)) continue
          const ev = events[eIdx]
          if (
            ev.attackerId === heal.source.id &&
            (ev.targetId === heal.target.id || (heal.defId !== null && ev.abilityId === heal.defId)) &&
            Math.abs(ev.healing - heal.amount) <= 1e-9
          ) {
            matchedEventIndex = eIdx
            claimedHealEventIndices.add(eIdx)
            break
          }
        }
      }
      if (matchedEventIndex >= 0) {
        const matchedEv = events[matchedEventIndex]
        if (
          heal.recordKind === 'hpDrain' &&
          actualHealed <= 1e-9 &&
          matchedEv.attackerId === matchedEv.targetId &&
          matchedEv.damage <= 0
        ) {
          droppedGhostEventIndices.add(matchedEventIndex)
        } else {
          matchedEv.healing = actualHealed
          if (matchedEv.targetId === heal.target.id) {
            matchedEv.targetHitpointsAfter = heal.target.hitpoints
          }
        }
      }
    }

    if (droppedGhostEventIndices.size > 0) {
      let writeIdx = this._eventsStartIndex
      for (let readIdx = this._eventsStartIndex; readIdx < events.length; readIdx++) {
        if (droppedGhostEventIndices.has(readIdx)) continue
        if (writeIdx !== readIdx) events[writeIdx] = events[readIdx]
        writeIdx++
      }
      events.length = writeIdx
    }

    // 3. 统一应用灵力、威胁、延迟 Buff 与派生层数
    for (const [unit, delta] of this._manaDeltas.entries()) {
      unit.manapoints = Math.max(0, Math.min(unit.stats.maxManapoints, unit.manapoints + delta))
    }
    if (this._guichao) {
      for (const { unit, paid } of this._guichao) unit.completeGuichao(paid, encounter.elapsedSeconds)
    }
    for (const [unit, delta] of this._threatDeltas.entries()) {
      unit.threat = Math.max(0, unit.threat + delta)
    }
    for (const [unit, delta] of this._threatBonusDeltas.entries()) {
      unit.threatBonusPoints += delta
    }
    for (const unit of this._blockBuffConsumed) {
      unit.removeBuffsWhere((b) => buffEffectValue(b, BuffEffectChannel.NextHitDamageBlockRatio) > 0)
    }
    for (let i = 0; i < this._buffRemoveOps.length; i++) {
      this._buffRemoveOps[i]()
    }
    for (let i = 0; i < this._buffOps.length; i++) {
      this._buffOps[i]()
    }
    for (const [unit, gain] of xuyiGains.entries()) {
      if (!unit.isAlive || gain <= 0) continue
      const existing = unit.buffs.find((b) => b.buffId === BuffIds.Xuyi)
      unit.setBuff({
        buffId: BuffIds.Xuyi,
        expiresAtSeconds: Number.MAX_VALUE,
        stacks: (existing ? existing.stacks : 0) + gain,
        name: '蓄意',
        resetOnWave: true,
        missingHitpointsPerStack: 0,
        effects: null,
        statRatios: null,
        sourceUnitId: null,
      })
    }
    for (const [unit, gain] of this._shengjizhanfangGains.entries()) {
      if (!unit.isAlive || gain <= 0) continue
      const existing = unit.buffs.find((b) => b.buffId === BuffIds.Shengjizhanfang)
      unit.setBuff({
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
    for (const [unit, hits] of jianjueHits.entries()) {
      if (unit.isAlive && hits > 0) {
        addJianjueStacks(unit, hits)
      }
    }
    for (const [unit, hits] of qingtianHits) addQingtianStacks(unit, hits)

    let aliveChanged = false
    for (let i = 0; i < encounter.sideA.length; i++) {
      const u = encounter.sideA[i]
      if (!u.isAlive) {
        u.removeBuffsWhere((b) => isQingtianBuff(b.buffId) || b.buffId === BuffIds.Shengjizhanfang)
      }
      u.syncDerivedStacks()
      if (wasAliveBefore.get(u) !== u.isAlive) aliveChanged = true
    }
    for (let i = 0; i < encounter.sideB.length; i++) {
      const u = encounter.sideB[i]
      if (!u.isAlive) {
        u.removeBuffsWhere((b) => isQingtianBuff(b.buffId) || b.buffId === BuffIds.Shengjizhanfang)
      }
      u.syncDerivedStacks()
      if (wasAliveBefore.get(u) !== u.isAlive) aliveChanged = true
    }
    if (aliveChanged) encounter.notifyAliveCountsChanged()

    const totalXuejiGain = xuejiDamageGain + this._xuejiExternalGain
    if (totalXuejiGain > 0 && onXuejiGain) {
      onXuejiGain(totalXuejiGain)
    }

    // 4. 回填本波次事件的气血、灵力与护盾终态快照
    for (let i = this._eventsStartIndex; i < events.length; i++) {
      const ev = events[i]
      const attacker = encounter.findUnit(ev.attackerId)
      const target = encounter.findUnit(ev.targetId)
      if (target) ev.targetHitpointsAfter = target.hitpoints
      if (ev.attackerManapointsAfter !== null && attacker) {
        ev.attackerManapointsAfter = attacker.manapoints
      }
      if (ev.targetManapointsAfter !== null && target) {
        ev.targetManapointsAfter = target.manapoints
      }
      if (ev.attackerShieldAfter !== undefined && ev.attackerShieldAfter !== null && attacker) {
        ev.attackerShieldAfter = attacker.shield
      }
      if (ev.targetShieldAfter !== undefined && ev.targetShieldAfter !== null && target) {
        ev.targetShieldAfter = target.shield
      }
    }
    // 同刻出手与资源回填结束后才打断并替换旧召唤物。
    for (const target of this.stuns) stun(encounter, target)
    for (const enter of this.summons) enter()
  }
}
