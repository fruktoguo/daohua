// 法宝供灵、整秒发动和实际损血反应；与 ECS 的 FabaoCombat、FabaoSummons 同步。
import type { FabaoState } from '../../fabaoTypes'
import { abilityChannel } from './buffSpecs.ts'
import { CombatantKind, CombatantState, type CombatEvent, isDebuff, isEnvironmentRuleBuff, type CombatBuffState, type CombatEncounterState } from './combatModels.ts'
import { trialBuff } from './jindanTrial.ts'
import { BATTLE_LIFETIME_SECONDS, BuffEffectChannel as Channel, BuffIds, CombatDamageKind, CombatElement, EMPTY_COMBAT_EFFECT_PROFILE, mergeBuffExpiry, resolveDamageElement, type CombatantStats } from './rules.ts'
import type { SimultaneousCombatWave } from './simultaneousWave.ts'

export const MIRROR = 'item.fabao-sanshengjing'
export const SWORDS = 'item.fabao-wanjianxia'
export const BANNER = 'item.fabao-shixuefan'
const SEAL = 'item.fabao-fantianyin'
const BELL = 'item.fabao-dangmoling'
export const FIRE_COVER = 'item.fabao-bihuozhao'
const ICE_ORB = 'item.fabao-xuanbingzhu'

export function chargeFabao(fabao: FabaoState | undefined, mana: number, maximum: number): number {
  if (!fabao?.fabaoItemId || fabao.fabaoThreshold < 0 || mana <= 0 || mana * 100 < maximum * fabao.fabaoThreshold) return 0
  const capacity = fabao.maxFabaoMana
  const remaining = capacity - fabao.fabaoMana
  if (remaining <= 0) return 0
  // 第二十拍按缺口实扣，避免小数容量因浮点尾差晚一拍发动。
  const amount = Math.min(mana, remaining <= capacity * (0.05 + 1e-12) ? remaining : capacity * 0.05)
  fabao.fabaoMana += amount
  return amount
}

export function onManaSpent(unit: CombatantState, amount: number, wave?: SimultaneousCombatWave | null): void {
  if (amount <= 0 || unit.fabao?.fabaoItemId !== SEAL || unit.fabaoPaidMana <= 0) return
  const paid = unit.fabaoPaidMana
  const shield = amount * (1.5 * paid / (paid + 5_000))
  if (wave) wave.addShieldGain(unit, shield)
  else unit.shield += shield
}

export function resolveUnitElement(unit: CombatantState, element: CombatElement): CombatElement {
  return unit.buffTotal(Channel.WaterDamageBonusPoints) > 0 ? CombatElement.Water : resolveDamageElement(unit.stats.traits, element)
}

function sustainedPower(paid: number): number {
  return 2 * paid / (paid + 10_000)
}

export function convertBurn(unit: CombatantState): void {
  if (!unit.buffTotal(Channel.FireDamageReductionPoints)) return
  const burn = unit.buffs.find(b => b.buffId === BuffIds.Ranhun)
  if (!burn) return
  const dew = unit.buffs.find(b => b.buffId === 'buff.ganlu')
  unit.removeBuffsWhere(b => b === burn)
  unit.setBuff({ ...trialBuff('buff.ganlu', '甘露', Math.max(Math.ceil(burn.stacks * sustainedPower(unit.fabaoPaidMana)), dew?.stacks ?? 0),
    [{channel: Channel.HpRegenPerSecond, value: 1}], mergeBuffExpiry(dew?.expiresAtSeconds, burn.expiresAtSeconds)),
    sourceUnitId: unit.id, resetOnWave: false })
}

function isChannel(unit: CombatantState, id: string): boolean {
  return unit.skills.some(s => abilityChannel(s.ability)?.buffId === id)
}

export function dispelOne(unit: CombatantState): boolean {
  let best: CombatBuffState | undefined
  for (const b of unit.buffs) {
    if (b.stacks <= 0 || b.expiresAtSeconds >= BATTLE_LIFETIME_SECONDS || !b.buffId.startsWith('buff.') ||
      isEnvironmentRuleBuff(b.buffId) || isDebuff(b) || isChannel(unit, b.buffId)) continue
    if (!best || b.stacks > best.stacks || (b.stacks === best.stacks && b.expiresAtSeconds > best.expiresAtSeconds)) best = b
  }
  if (!best) return false
  unit.removeBuffsWhere(b => b === best)
  return true
}

export function stopFabao(unit: CombatantState): void {
  unit.fabaoPaidMana = 0
  unit.fabaoBellCarry = 0
  unit.removeBuffsWhere(b => b.buffId.startsWith('item.fabao-'))
}

/** 只把本次扣除的余额交给一次性法宝，持续态另存上一次实付以响应下一拍供灵。 */
export function tickFabao(encounter: CombatEncounterState, unit: CombatantState): { id: typeof MIRROR | typeof SWORDS; paid: number } | undefined {
  const f = unit.fabao!
  const id = f.fabaoItemId
  const cost = chargeFabao(f, unit.manapoints, unit.stats.maxManapoints)
  unit.manapoints -= cost
  onManaSpent(unit, cost)
  if (!f.fabaoEnabled) {
    stopFabao(unit)
    return
  }
  if (id === 'item.fabao-zijinhulu') {
    if (unit.hitpoints < unit.stats.maxHitpoints * 0.5) {
      unit.shield += f.fabaoMana
      f.fabaoMana = 0
    }
    return
  }
  if (id === MIRROR || id === SWORDS) {
    if (f.fabaoMana < f.maxFabaoMana || !encounter.opponentsOf(unit).some(u => u.isAlive)) return
    const paid = f.fabaoMana
    f.fabaoMana = 0
    return { id, paid }
  }
  const paid = f.maxFabaoMana * 0.06
  // 满槽持续供灵应维持 95 拍，消除小数容量反复加减形成的尾差。
  const epsilon = f.maxFabaoMana * 1e-12
  if (f.fabaoMana + epsilon < paid) {
    stopFabao(unit)
    return
  }
  const balance = f.fabaoMana - paid
  f.fabaoMana = Math.abs(balance) <= epsilon ? 0 : balance
  const previous = unit.fabaoPaidMana
  unit.fabaoPaidMana = paid
  if (previous !== paid) activateSustained(unit, id, paid)
  if (id !== BELL) return
  if (previous) {
    unit.fabaoBellCarry += paid
    if (unit.fabaoBellCarry < 30_000) return
    unit.fabaoBellCarry %= 30_000
  } else unit.fabaoBellCarry = 0
  for (const ally of encounter.alliesOf(unit)) if (ally.isAlive) ally.cleanseDebuffs(1, false)
  for (const enemy of encounter.opponentsOf(unit)) if (enemy.isAlive) dispelOne(enemy)
}

function activateSustained(unit: CombatantState, id: string, paid: number): void {
  const name = activeNames[id]
  if (!name) throw new Error(`未知法宝：${id}`)
  const stacks = id === FIRE_COVER ? Math.ceil(100 * sustainedPower(paid))
    : id === ICE_ORB ? Math.ceil(30 * sustainedPower(paid)) : 1
  const effects = id === FIRE_COVER ? [{ channel: Channel.FireDamageReductionPoints, value: 1 }]
    : id === ICE_ORB ? [{ channel: Channel.WaterDamageBonusPoints, value: 1 }] : []
  unit.setBuff(trialBuff(id, name, stacks, effects, BATTLE_LIFETIME_SECONDS))
  if (id === FIRE_COVER) convertBurn(unit)
}

const activeNames: Record<string, string> = { [FIRE_COVER]: '避火罩', [ICE_ORB]: '玄冰珠', [BELL]: '荡魔铃', [BANNER]: '嗜血幡', [SEAL]: '翻天印' }

export function actionPaused(unit: CombatantState): boolean {
  return unit.buffTotal(Channel.PauseAction) > 0
}

export function requireDecision(encounter: CombatEncounterState, unit: CombatantState): void {
  unit.nextAttackAtSeconds = encounter.elapsedSeconds
  unit.setBuff(trialBuff('action.replan', '待出手', 1, [], BATTLE_LIFETIME_SECONDS))
}

function pause(unit: CombatantState, id: string, name: string, until: number): void {
  const current = unit.buffs.find(b => b.buffId === id)
  unit.setBuff(trialBuff(id, name, 1, [{ channel: Channel.PauseAction, value: 1 }], Math.max(until, current?.expiresAtSeconds ?? 0)))
}

export function stun(encounter: CombatEncounterState, target: CombatantState): void {
  if (!target.isAlive) return
  target.pendingSkillIndex = -1
  target.pendingActionDurationSeconds = 0
  target.tunriMana = 0
  target.markGuichao(0)
  target.removeBuffsWhere(b => isChannel(target, b.buffId))
  requireDecision(encounter, target)
  pause(target, 'buff.xuanyun', '眩晕', encounter.elapsedSeconds + 1)
}

export function healingReceivedMultiplier(recipient: CombatantState | null): number {
  if (recipient === null || recipient.buffs.length === 0) return 1.0
  const reduction = recipient.buffTotal(Channel.HealingReceivedReductionPoints)
  return reduction > 0 ? 100.0 / (100.0 + reduction) : 1.0
}

export function onFabaoDamage(encounter: CombatEncounterState, attacker: CombatantState, target: CombatantState,
  actual: number, elemental: boolean, wave?: SimultaneousCombatWave): void {
  if (actual <= 0) return
  if (elemental && target.isAlive && attacker.buffTotal(Channel.WaterDamageBonusPoints) > 0 && !target.buffStacks('buff.bingdong')) {
    const stacks = target.buffStacks('buff.jiansu')
    if (stacks >= 50) {
      target.removeBuffsWhere(b => b.buffId === 'buff.jiansu')
      pause(target, 'buff.bingdong', '冰冻', encounter.elapsedSeconds + 2)
    } else {
      const next = Math.min(50, stacks + Math.ceil(sustainedPower(attacker.fabaoPaidMana)))
      target.setBuff(trialBuff('buff.jiansu', '减速', next, [{ channel: Channel.ActionSpeedPoints, value: -1 }], encounter.elapsedSeconds + 5))
    }
  }
  for (const side of [encounter.sideA, encounter.sideB]) {
    for (const holder of side) {
      if (holder.fabao?.fabaoItemId !== BANNER || !holder.isAlive || holder.fabaoPaidMana <= 0) continue
      const paid = holder.fabaoPaidMana
      const amount = actual * (0.15 * paid / (paid + 5_000)) * healingReceivedMultiplier(holder)
      if (wave) {
        wave.recordHeal(holder, holder, amount, BANNER)
        continue
      }
      const heal = Math.min(amount, holder.stats.maxHitpoints - holder.hitpoints)
      if (heal <= 0) continue
      holder.hitpoints += heal
      holder.syncDerivedStacks()
      encounter.statsBook?.recordHealingUnit(holder, false, heal, BANNER)
      ;(encounter.derivedEvents ??= []).push(bannerEvent(encounter, holder, heal))
    }
  }
}

export function bannerEvent(encounter: CombatEncounterState, holder: CombatantState, heal: number): CombatEvent {
  return { atSeconds: encounter.elapsedSeconds, attackerId: holder.id, targetId: holder.id,
    damage: 0, hit: true, damageKind: CombatDamageKind.True, targetHitpointsAfter: holder.hitpoints,
    critical: false, break: false, parried: false, abilityId: BANNER, healing: heal,
    attackerManapointsAfter: null, targetManapointsAfter: null, attackerShieldAfter: holder.shield, targetShieldAfter: holder.shield }
}

function summonPanel(owner: CombatantState, id: string): CombatantStats {
  const s = owner.effectiveStats
  const stats = { ...s, damageKind: CombatDamageKind.Physical, effects: EMPTY_COMBAT_EFFECT_PROFILE,
    traits: [], traitLevels: null, equipmentPassives: 0,
    attackSpeedPoints: s.attackSpeedPoints + owner.buffTotal(Channel.AttackSpeedPoints),
    totalDamageBonusPoints: s.totalDamageBonusPoints + owner.buffTotal(Channel.DamageBonusPoints),
    damageAbsorptionPoints: s.damageAbsorptionPoints + owner.bonusAbsorptionPoints + owner.buffTotal(Channel.DamageAbsorptionPoints),
    threatBonusPoints: s.threatBonusPoints + owner.threatBonusPoints + owner.buffTotal(Channel.ThreatPoints),
    hpRegen: (s.hpRegen + owner.buffTotal(Channel.HpRegen)) * (1 + owner.buffTotal(Channel.HpRegenPostRatio)),
    mpRegen: (s.mpRegen + owner.buffTotal(Channel.MpRegen)) * (1 + owner.buffTotal(Channel.MpRegenPostRatio)) }
  if (id === MIRROR) return stats
  if (id === 'ability.huanchaojia') return { ...stats, maxHitpoints: s.maxHitpoints * 0.4, defense: s.defense * 1.5, attackPower: s.attackPower * 0.25, element: CombatElement.Water }
  if (id === 'ability.zhaoyingya') return { ...stats, maxHitpoints: s.maxHitpoints * 0.2, defense: s.defense * 0.5, attackPower: s.spellAttack * 0.35, attackSpeedPoints: stats.attackSpeedPoints + 80, element: CombatElement.Metal }
  throw new Error(`未知召唤来源：${id}`)
}

export function summonName(key: string): string {
  if (key.includes(':ability.huanchaojia:')) return '潮甲蟹'
  if (key.includes(':ability.zhaoyingya:')) return '影鸦'
  return key.endsWith(':0') ? '分身1' : '分身2'
}

export function summon(encounter: CombatEncounterState, owner: CombatantState, id: string, wave: SimultaneousCombatWave | null,
  basicSeconds: (unit: CombatantState) => number, mirrorMana = 0): void {
  const stats = summonPanel(owner, id)
  const enter = () => {
    for (const old of [...owner.summons ?? []]) if (old.summonSourceId === id) encounter.removeSummon(old)
    for (let i = 0; i < (id === MIRROR ? 2 : 1); i++) {
      const key = `summon:${owner.side}:${owner.sideIndex}:${id}:${i}`
      const unit = new CombatantState(key, stats, [], owner.side, CombatantKind.Summon)
      unit.summonSourceId = id
      unit.mirrorMana = mirrorMana
      unit.summonExpiresAtSeconds = encounter.elapsedSeconds + 12
      if (id === 'ability.huanchaojia') unit.threat += 300
      unit.pendingActionDurationSeconds = basicSeconds(unit)
      unit.nextAttackAtSeconds = encounter.elapsedSeconds + unit.pendingActionDurationSeconds
      encounter.addSummon(owner, unit)
      encounter.statsBook?.register(key, summonName(key))
    }
    encounter.notifyAliveCountsChanged()
  }
  if (wave) wave.summons.push(enter)
  else enter()
}

export function expireSummons(encounter: CombatEncounterState, ending = false): void {
  let changed = false
  for (const side of [encounter.sideA, encounter.sideB]) {
    for (let i = side.length - 1; i >= 0 && side[i].summonSourceId; i--) {
      const unit = side[i]
      if (!ending && unit.isAlive && unit.summonExpiresAtSeconds > encounter.elapsedSeconds + 1e-12) continue
      changed ||= unit.isAlive
      encounter.removeSummon(unit)
    }
  }
  if (changed && !ending) encounter.notifyAliveCountsChanged()
}
