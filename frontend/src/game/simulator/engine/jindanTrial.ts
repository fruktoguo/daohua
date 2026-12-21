import type { CombatMonsterDefinition, GameDataCatalog } from './catalog.ts'
import { baseBuffId, isDebuff, type CombatantState, type CombatBuffState, type CombatEncounterState } from './combatModels.ts'
import { accumulateTraitModifiers, BuffEffectChannel as Channel, BuffIds, CombatDamageKind, CombatElement, CombatMonsterRank, createCombatantStats, CRITICAL_DAMAGE_BASE_POINTS, JINDAN_MAX_GRADE, JINDAN_PATH_MAP, TraitIds, type BuffEffect } from './rules.ts'

export interface JindanTrial {
  pathId: string
  startWave: number
  failureStacks: number
}

export function validTrial(value: JindanTrial): boolean {
  return JINDAN_PATH_MAP.has(value.pathId) && Number.isInteger(value.startWave) && value.startWave >= 1 &&
    value.startWave <= JINDAN_MAX_GRADE && Number.isSafeInteger(value.failureStacks) && value.failureStacks >= 0
}

// 对齐 JindanTribulationRules.Clouds。阶段按血线升序，技能序号从零开始。
type Phase = [number, number[], number?]
interface Cloud { name: string; hp: number; scale: number; traits: string[]; phases: Phase[] }
const clouds: Cloud[] = [
  { name: '震雷', hp: 7.5, scale: 1, traits: ['trait.qiganchongying', TraitIds.FirstSight], phases: [[1,[0]]] },
  { name: '罡风', hp: 11, scale: 1.3, traits: ['trait.fengxingbu', TraitIds.Shanshenbu], phases: [[.5,[0],40],[1,[0]]] },
  { name: '离火', hp: 16, scale: 1.6, traits: [TraitIds.Huoshen, TraitIds.Ranhun], phases: [[.3,[1]],[.6,[0,1]],[1,[0]]] },
  { name: '庚金', hp: 22.5, scale: 1.9, traits: ['trait.tongjiaotiezhu','trait.ningshenfayan'], phases: [[.25,[1,1,0],30],[.5,[1,1,0]],[1,[0,1]]] },
  { name: '紫霄', hp: 30, scale: 2.3, traits: ['trait.taiyinfahun',TraitIds.Daoguanzhiwang], phases: [[.3,[2]],[.7,[1,2]],[1,[0,1]]] },
  { name: '阴阳', hp: 40, scale: 2.7, traits: ['trait.lieyangkuangzhangu','trait.minghaishihunti'], phases: [[.25,[2,2,1]],[.6,[1,2]],[1,[0,1,2]]] },
  { name: '太乙', hp: 55, scale: 3.2, traits: ['trait.panshijingang','trait.daoxinanhe',TraitIds.Daoguanzhiwang], phases: [[.35,[3,2]],[.7,[1,2,0]],[1,[0,1,2]]] },
  { name: '玄阴', hp: 75, scale: 3.8, traits: ['trait.xuanyinlingqiao','trait.jiuyoushiling',TraitIds.DuelKing], phases: [[.3,[3,3,2]],[.65,[2,3,1]],[1,[0,1,2]]] },
  { name: '寂灭', hp: 100, scale: 4.5, traits: ['trait.tianshekuanggu',TraitIds.DuelKing,TraitIds.Daoguanzhiwang,TraitIds.Cangfeng], phases: [[.3,[4,3]],[.5,[2,3]],[.75,[1,2,3]],[1,[0,1,2]]] },
]

export function buildCloud(catalog: GameDataCatalog, level: number, wave: number, path: string): CombatMonsterDefinition {
  const cloud = clouds[wave - 1]
  const a = catalog.expectedAttributes.at(level)
  const traits = [...cloud.traits]
  const hongjun = path === 'jindan.hongjun'
  if (hongjun) traits.push(...(wave > 6 ? [TraitIds.Huoshen,TraitIds.Ranhun,TraitIds.Shanshenbu]
    : wave > 3 ? [TraitIds.DuelKing,TraitIds.FirstSight] : [TraitIds.DuelKing]))
  const traitLevels = hongjun ? Object.fromEntries(traits.map(id => [id, 10])) : null
  const ratios = new Map<string, number>(), points = new Map<string, number>()
  accumulateTraitModifiers(traits, traitLevels, ratios, points)
  const ratio = (key: string) => 1 + (ratios.get(key) ?? 0)
  const point = (key: string) => points.get(key) ?? 0
  const wuji = path === 'jindan.wuji' ? 1.1 : 1
  const k = cloud.scale * wuji
  const attack = k * (path === 'jindan.buxiu' ? .5 : path === 'jindan.tianshang' ? .25 : 1)
  const fast = path === 'jindan.xumi' || path === 'jindan.taxu'
  const stats = createCombatantStats(
    a.hp * cloud.hp * wuji * ratio('maxHitpoints'), a.ad * attack * ratio('physicalAttack'),
    a.armor * k * (path === 'jindan.qisha' ? 1.25 : 1) * ratio('physicalArmor'), 1,
    a.acc * k * (path === 'jindan.taxu' ? .5 : 1) * ratio('accuracy'), a.eva * k * .5 * ratio('evasion'),
    CombatDamageKind.Spell, {
      spellAttack: a.ap * attack * ratio('spellAttack'), maxManapoints: a.mp * cloud.scale * ratio('maxManapoints'),
      magicResistance: a.mr * k * (path === 'jindan.taixu' ? 1.25 : 1) * ratio('spellResistance'),
      resistanceBase: a.armor,
      critical: a.crit * k * ratio('criticalChance'), criticalResistance: a.cavoid * k * .5 * ratio('criticalAvoidance'),
      criticalDamagePoints: CRITICAL_DAMAGE_BASE_POINTS + point('criticalDamageBonusPoints'),
      breakPower: a.breakPt * k * ratio('break'), parryResolve: a.parry * k * ratio('parry'), element: CombatElement.Wood,
      physicalDamageReductionPoints: point('physicalDamageReductionPoints') + (path === 'jindan.taixu' ? 400 : 0),
      spellDamageReductionPoints: point('spellDamageReductionPoints') + (path === 'jindan.qisha' ? 400 : 0),
      damageAbsorptionPoints: point('damageAbsorptionPoints') + (path === 'jindan.wuji' ? 50 : path === 'jindan.qinghua' ? 200 : 0),
      fireDamageBonusPoints: point('fireDamageBonusPoints'), totalDamageBonusPoints: point('totalDamageBonusPoints'),
      skillBonusPoints: point('skillBonusPoints'), cooldownReductionPoints: point('cooldownReductionPoints') + (fast ? 100 : 0),
      actionSpeedPoints: point('actionSpeedPoints') + (fast ? 100 : path === 'jindan.liuguang' ? 30 : path === 'jindan.tianshang' ? 900 : 0),
      traits, traitLevels, combatExperience: catalog.realmProgression.cumulativeExpFor(level),
    })
  const skills = ['yimu','binghuo','jiuxiao','dutian','jimie'].slice(0, Math.ceil(wave / 2)).map(key => {
    const abilityId = `ability.tribulation-${key}`
    const ability = catalog.abilities.get(abilityId)
    if (!ability) throw new Error(`缺少天劫技能：${abilityId}`)
    return { abilityId, ability, level: 1, triggers: [] }
  })
  return { id: `tribulation.cloud-${wave}`, name: cloud.name, level, rank: CombatMonsterRank.Boss, budgetCost: 1, stats, skills, dropTable: [], experience: 0 }
}

export function trialBuff(buffId: string, name: string, stacks: number, effects: BuffEffect[], expiresAtSeconds = 1_000_000): CombatBuffState {
  return { buffId, name, stacks, effects, expiresAtSeconds, resetOnWave: true, missingHitpointsPerStack: 0, statRatios: null, sourceUnitId: null }
}

/** 两侧共享一份波内状态；每重重新建立，绝不写回玩家档案。 */
export class TrialBattle {
  path: string
  player: CombatantState
  cloud: CombatantState
  phases: Phase[]
  phase?: Phase
  cursor = 0
  pulseDamage: number
  constructor(battle: CombatEncounterState, path: string, wave: number, hp: number) {
    this.path = path
    this.phases = clouds[wave - 1].phases
    this.player = battle.player
    this.cloud = battle.enemies[0]
    this.pulseDamage = hp * (1 + .25 * (wave - 1))
    this.player.trial = this.cloud.trial = this
    this.cloud.setBuff(trialBuff(BuffIds.JieyunDecay, '劫气消散', 1, [{ channel: Channel.MaxHpDecayPerSecondRatio, value: path === 'jindan.xumi' ? .02 : .01 }]))
    if (path === 'jindan.qinghua') this.player.setBuff(trialBuff(BuffIds.KurongJieqi, '枯荣劫气', 1, []))
    if (path === 'jindan.cangming') this.player.setBuff(trialBuff(BuffIds.ShilingLeiyu, '噬灵雷域', 1, []))
  }

  nextSkill(): number {
    const hp = this.cloud.hitpoints / this.cloud.stats.maxHitpoints
    const phase = this.phases.find(([max]) => hp <= max + 1e-9)!
    if (phase !== this.phase) {
      this.phase = phase
      this.cursor = 0
    }
    return phase[1][this.cursor++ % phase[1].length]
  }

  multiplier(target: CombatantState, critical: boolean, active: boolean, consumable = false): number {
    if (target === this.player) return this.path === 'jindan.cangming' && this.cloud.manapoints > 1e-9 &&
      target.manapoints < target.stats.maxManapoints * .1 ? 2 : 1
    if (this.path === 'jindan.wanfa' && !active) return .2
    if (this.path === 'jindan.qianren' && (active || consumable)) return .2
    if (this.path === 'jindan.tianzhu') return critical ? 1.2 : .2
    return 1
  }
}

export function refreshDebuffs(unit: CombatantState, at: number) {
  for (const buff of [...unit.buffs]) {
    if (!isDebuff(buff)) continue
    const id = baseBuffId(buff.buffId)
    const duration = id === 'buff.xuanyun' ? 1 : id === 'buff.bingdong' ? 2 : id === 'buff.jiansu' || id === BuffIds.Ranhun ? 5
      : id === BuffIds.Yehuo ? 10 : id === BuffIds.Leiyin ? 15 : id === BuffIds.Guiji ? 3 : 8
    unit.setBuff({ ...buff, stacks: Math.min(id === BuffIds.Guiji ? 1 : id === BuffIds.Suiyun ? 50 : 99, buff.stacks + 1),
      expiresAtSeconds: Math.max(buff.expiresAtSeconds, at + duration) })
  }
}
