import { clamp, equalsIgnoreCase } from './math.ts'

// ---------- 百分比曲线与伤害/元素枚举 ----------

export const PercentCurveMode = {
  Linear: 0,
  NonLinear: 1,
} as const
export type PercentCurveMode = (typeof PercentCurveMode)[keyof typeof PercentCurveMode]

/** 点数转乘区倍率（100 点 = 100%）。 */
export function percentMultiplier(points: number, mode: PercentCurveMode): number {
  if (!Number.isFinite(points)) {
    throw new Error('百分比点数必须有限。')
  }
  if (mode === PercentCurveMode.Linear) {
    return points >= 0 ? 1 + points / 100 : 100 / (100 - points)
  }
  return points >= 0 ? 100 / (100 + points) : 1 - points / 100
}

export const CombatDamageKind = {
  Physical: 0,
  Spell: 1,
  True: 2,
} as const
export type CombatDamageKind = (typeof CombatDamageKind)[keyof typeof CombatDamageKind]

export const CombatElement = {
  None: 0,
  Metal: 1,
  Wood: 2,
  Water: 3,
  Fire: 4,
  Earth: 5,
} as const
export type CombatElement = (typeof CombatElement)[keyof typeof CombatElement]

export function parseCombatElement(value: string | null | undefined): CombatElement {
  if (!value) return CombatElement.None
  switch (value.toLowerCase()) {
    case 'metal': return CombatElement.Metal
    case 'wood': return CombatElement.Wood
    case 'water': return CombatElement.Water
    case 'fire': return CombatElement.Fire
    case 'earth': return CombatElement.Earth
    default: return CombatElement.None
  }
}

export function parseDamageKind(value: string | null | undefined): CombatDamageKind {
  if (equalsIgnoreCase(value, 'spell')) return CombatDamageKind.Spell
  if (equalsIgnoreCase(value, 'true')) return CombatDamageKind.True
  return CombatDamageKind.Physical
}

export const TECHNIQUE_SUBCATEGORY_TALISMAN = 'talisman'

export const CombatMonsterRank = {
  Minion: 0,
  Elite: 1,
  Boss: 2,
} as const
export type CombatMonsterRank = (typeof CombatMonsterRank)[keyof typeof CombatMonsterRank]

export const PartyWipeRule = {
  Retry: 0,
  Abort: 1,
} as const
export type PartyWipeRule = (typeof PartyWipeRule)[keyof typeof PartyWipeRule]

export const AutoUseBar = {
  Combat: 'combat',
  Formation: 'formation',
  Alchemy: 'alchemy',
  Enhancement: 'enhancement',
  Forging: 'forging',
  Talisman: 'talisman',
  Exploration: 'exploration',
} as const

export const SlotGroupGeneral = 'general'
export const SlotGroupPotion = 'potion'
export const SlotGroupAbility = 'ability'

export const ItemCategories = {
  Material: 'material',
  Equipment: 'equipment',
  Consumable: 'consumable',
  Pill: 'pill',
  Manual: 'manual',
  Currency: 'currency',
  StorageBag: 'storage-bag',
} as const

export const CombatRespawnPolicy = {
  Immediate: 0,
  WaitAll: 1,
  WaitTarget: 2,
} as const
export type CombatRespawnPolicy = (typeof CombatRespawnPolicy)[keyof typeof CombatRespawnPolicy]

// ---------- Buff 效果通道注册表 ----------

export const BuffEffectStackMode = {
  PerStack: 0,
  Instance: 1,
} as const
export type BuffEffectStackMode = (typeof BuffEffectStackMode)[keyof typeof BuffEffectStackMode]

export const BuffEffectTickGroup = {
  None: 0,
  Regen5s: 1,
  Tick1s: 2,
} as const
export type BuffEffectTickGroup = (typeof BuffEffectTickGroup)[keyof typeof BuffEffectTickGroup]

export const BuffOutOfCombatPanel = {
  None: 0,
  HpRegenFlat: 1,
  MpRegenFlat: 2,
  HpRegenPost: 3,
  MpRegenPost: 4,
  AttackSpeedPoints: 5,
  DamageAbsorptionPoints: 6,
} as const
export type BuffOutOfCombatPanel = (typeof BuffOutOfCombatPanel)[keyof typeof BuffOutOfCombatPanel]

export const BuffEffectChannel = {
  HpRegen: 0,
  MpRegen: 1,
  HpRegenPostRatio: 2,
  MpRegenPostRatio: 3,
  HpRegenPerSecond: 4,
  ThreatPerSecondMaxHpPoints: 5,
  AttackSpeedPoints: 6,
  AttackPower: 7,
  Accuracy: 8,
  Critical: 9,
  DamageBonusPoints: 10,
  DamageAbsorptionPoints: 11,
  ResistancePoints: 12,
  ThreatPoints: 13,
  Evasion: 14,
  EvasionPostRatio: 15,
  ActionSpeedPoints: 16,
  CriticalDamagePoints: 17,
  HealingBonusPoints: 18,
  FireSpellDamagePerSecond: 19,
  ParryPostRatio: 20,
  DecayStacksPerSecond: 21,
  AttackPowerPostRatio: 22,
  CriticalPostRatio: 23,
  DefensePostRatio: 24,
  MagicResistancePostRatio: 25,
  BasicAttackBonusPoints: 26,
  BreakPower: 27,
  DamageReflectPoints: 28,
  TalismanFormationDamageReductionPoints: 29,
  SkillBonusPoints: 30,
  SpellAttackPower: 31,
  ConvertedAttackPower: 32,
  SpellAttackPostRatio: 33,
  YehuoBurnPerSecond: 34,
  HealingReceivedReductionPoints: 35,
  DamageTakenBonusPoints: 36,
  FreezeUnitClock: 37,
  MaxHpDecayPerSecondRatio: 38,
  MaxMpDrainPerSecondRatio: 39,
  BasicAttackDamageTakenBonusPoints: 40,
  NextHitDamageBlockRatio: 41,
  NextHitDamageBlockMaxHpRatio: 42,
  DelayedFlatHealOnExpire: 43,
  WaterDamageBonusPoints: 44,
  FireDamageReductionPoints: 45,
  PauseAction: 46,
  FormationEffectPoints: 47,
  PhysicalSpellDamageReductionPoints: 48,
} as const
export type BuffEffectChannel = (typeof BuffEffectChannel)[keyof typeof BuffEffectChannel]

export interface BuffEffect {
  channel: number
  value: number
}

export type BuffEffectEntry = BuffEffect

export interface BuffEffectChannelInfo {
  readonly channel: BuffEffectChannel
  readonly configKey: string
  readonly stackMode: BuffEffectStackMode
  readonly growsWithLevel: boolean
  readonly tickGroup: BuffEffectTickGroup
  readonly outOfCombatPanel: BuffOutOfCombatPanel
}

export const BUFF_CHANNELS: readonly BuffEffectChannelInfo[] = [
  { channel: BuffEffectChannel.HpRegen, configKey: 'hpRegen', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Regen5s, outOfCombatPanel: BuffOutOfCombatPanel.HpRegenFlat },
  { channel: BuffEffectChannel.MpRegen, configKey: 'mpRegen', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Regen5s, outOfCombatPanel: BuffOutOfCombatPanel.MpRegenFlat },
  { channel: BuffEffectChannel.HpRegenPostRatio, configKey: 'hpRegenPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Regen5s, outOfCombatPanel: BuffOutOfCombatPanel.HpRegenPost },
  { channel: BuffEffectChannel.MpRegenPostRatio, configKey: 'mpRegenPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Regen5s, outOfCombatPanel: BuffOutOfCombatPanel.MpRegenPost },
  { channel: BuffEffectChannel.HpRegenPerSecond, configKey: 'hpRegenPerSecond', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.ThreatPerSecondMaxHpPoints, configKey: 'threatPerSecondMaxHpPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.AttackSpeedPoints, configKey: 'attackSpeedPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.AttackSpeedPoints },
  { channel: BuffEffectChannel.AttackPower, configKey: 'attackPower', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.Accuracy, configKey: 'accuracy', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.Critical, configKey: 'critical', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DamageBonusPoints, configKey: 'damageBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DamageAbsorptionPoints, configKey: 'damageAbsorptionPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.DamageAbsorptionPoints },
  { channel: BuffEffectChannel.ResistancePoints, configKey: 'resistancePoints', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.ThreatPoints, configKey: 'threatPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.Evasion, configKey: 'evasion', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.EvasionPostRatio, configKey: 'evasionPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.ActionSpeedPoints, configKey: 'actionSpeedPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.CriticalDamagePoints, configKey: 'criticalDamagePoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.HealingBonusPoints, configKey: 'healingBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.FireSpellDamagePerSecond, configKey: 'fireSpellDamagePerSecond', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: true, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.ParryPostRatio, configKey: 'parryPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DecayStacksPerSecond, configKey: 'decayStacksPerSecond', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.AttackPowerPostRatio, configKey: 'attackPowerPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.CriticalPostRatio, configKey: 'criticalPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DefensePostRatio, configKey: 'defensePostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.MagicResistancePostRatio, configKey: 'magicResistancePostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.BasicAttackBonusPoints, configKey: 'basicAttackBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.BreakPower, configKey: 'breakPower', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DamageReflectPoints, configKey: 'damageReflectPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.TalismanFormationDamageReductionPoints, configKey: 'talismanFormationDamageReductionPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.SkillBonusPoints, configKey: 'skillBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.SpellAttackPower, configKey: 'spellAttackPower', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.ConvertedAttackPower, configKey: 'convertedAttackPower', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.SpellAttackPostRatio, configKey: 'spellAttackPostRatio', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.YehuoBurnPerSecond, configKey: 'yehuoBurnPerSecond', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.HealingReceivedReductionPoints, configKey: 'healingReceivedReductionPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DamageTakenBonusPoints, configKey: 'damageTakenBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.FreezeUnitClock, configKey: 'freezeUnitClock', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.MaxHpDecayPerSecondRatio, configKey: 'maxHpDecayPerSecondRatio', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.MaxMpDrainPerSecondRatio, configKey: 'maxMpDrainPerSecondRatio', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.Tick1s, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.BasicAttackDamageTakenBonusPoints, configKey: 'basicAttackDamageTakenBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.NextHitDamageBlockRatio, configKey: 'nextHitDamageBlockRatio', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.NextHitDamageBlockMaxHpRatio, configKey: 'nextHitDamageBlockMaxHpRatio', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.DelayedFlatHealOnExpire, configKey: 'delayedFlatHealOnExpire', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.WaterDamageBonusPoints, configKey: 'waterDamageBonusPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.FireDamageReductionPoints, configKey: 'fireDamageReductionPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.PauseAction, configKey: 'pauseAction', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.FormationEffectPoints, configKey: 'formationEffectPoints', stackMode: BuffEffectStackMode.Instance, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
  { channel: BuffEffectChannel.PhysicalSpellDamageReductionPoints, configKey: 'physicalSpellDamageReductionPoints', stackMode: BuffEffectStackMode.PerStack, growsWithLevel: false, tickGroup: BuffEffectTickGroup.None, outOfCombatPanel: BuffOutOfCombatPanel.None },
]

export const BUFF_CHANNEL_BY_KEY = new Map<string, BuffEffectChannelInfo>(
  BUFF_CHANNELS.map((info) => [info.configKey, info]),
)

/** 奇物只放大一次正向幅度；无静态通道的阵盘单独携带本场有效的增效点数。 */
export function parseConsumableEffects(buff: Record<string, unknown>, points = 0, sustained = false): BuffEffect[] | null {
  const effects = parseBuffEffects(buff, 1)
  if (!points) return effects
  if (!effects) return sustained ? [{ channel: BuffEffectChannel.FormationEffectPoints, value: points }] : null
  const c = BuffEffectChannel
  for (const effect of effects) {
    if (effect.value <= 0 || effect.channel === c.FreezeUnitClock || effect.channel === c.PauseAction
      || effect.channel === c.DecayStacksPerSecond || effect.channel === c.NextHitDamageBlockMaxHpRatio
      || effect.channel === c.MaxHpDecayPerSecondRatio || effect.channel === c.MaxMpDrainPerSecondRatio
      || effect.channel === c.FormationEffectPoints) continue
    effect.value *= 1 + points / 100
    if (effect.channel === c.NextHitDamageBlockRatio) effect.value = Math.min(1, effect.value)
  }
  return effects
}

export function parseBuffEffects(buffObj: Record<string, unknown>, effectGrowth: number): BuffEffect[] | null {
  let effects: BuffEffect[] | null = null
  for (const [key, val] of Object.entries(buffObj)) {
    const info = BUFF_CHANNEL_BY_KEY.get(key)
    if (!info || typeof val !== 'number' || !Number.isFinite(val)) continue
    const scaled = info.growsWithLevel ? val * effectGrowth : val
    if (!effects) effects = []
    effects.push({ channel: info.channel, value: scaled })
  }
  return effects
}

// ---------- 成长曲线与难度公式 ----------

export const CRITICAL_DAMAGE_BASE_POINTS = 50
export const COMBAT_GROWTH_MAX_LEVEL = 127

export function growthProgress(level: number): number {
  return Math.pow((clamp(level, 1, COMBAT_GROWTH_MAX_LEVEL) - 1) / (COMBAT_GROWTH_MAX_LEVEL - 1), 2)
}

export function growthSpeedPoints(level: number): number {
  return 100 * (1 / (1 - 0.5 * growthProgress(level)) - 1)
}

export function growthCooldownReductionPoints(level: number): number {
  return 100 * (1 / (1 - 0.75 * growthProgress(level)) - 1)
}

export function growthSkillBonusPoints(tier: number): number {
  return 30 * (tier - 1)
}

export function growthCriticalDamagePoints(level: number): number {
  return CRITICAL_DAMAGE_BASE_POINTS + 350 * growthProgress(level)
}

export function growthBasicAttackBonusPoints(level: number): number {
  return 100 * growthProgress(level)
}

export function abilityLevelGrowth(level: number): number {
  return 1 + (level - 1) * 0.02
}

export { abilityLevelForExp } from '../../experienceCurves.ts'

export function clampDifficulty(difficulty: number): number {
  return Math.max(0, Math.min(5, Math.trunc(difficulty)))
}

export function difficultyAttributeMultiplier(difficulty: number): number {
  return Math.pow(1.25, clampDifficulty(difficulty))
}

export function difficultyExperienceMultiplier(difficulty: number): number {
  return 1.0 + 0.6 * clampDifficulty(difficulty)
}

export function difficultyDropRateMultiplier(difficulty: number): number {
  return 1.0 + 0.25 * clampDifficulty(difficulty)
}

export function difficultyDropQuantityMultiplier(difficulty: number): number {
  return 1.0 + 0.25 * clampDifficulty(difficulty)
}

// ---------- 追忆副本 11 档难度阶梯与双轴数值缩放（严格对应 Domain.Combat.DungeonDifficultyRules） ----------

export const DUNGEON_INITIAL_SEARCH_SECONDS = 5.0
export const DUNGEON_IN_BATTLE_RESPAWN_SECONDS = 15.0
export const DUNGEON_WAVE_TIMEOUT_SECONDS = 600.0
export const DUNGEON_MIN_DIFFICULTY = 0
export const DUNGEON_MAX_DIFFICULTY = 10
export const DUNGEON_REALITY_MIN_DIFFICULTY = 3
export const DUNGEON_MAX_MONSTER_LEVEL = 127
export const DUNGEON_BASE_ENERGY_COST = 30.0

export const DUNGEON_ENERGY_COSTS: readonly number[] = [
  30, 40, 50, 60, 80, 100, 120, 150, 180, 210, 240,
]

export const DUNGEON_DIFFICULTY_NAMES: readonly string[] = [
  '虚境·普通',
  '虚境·困难',
  '虚境·地狱',
  '现世·凡阶',
  '现世·黄阶',
  '现世·玄阶',
  '现世·地阶',
  '现世·天阶',
  '现世·灵阶',
  '现世·圣阶',
  '现世·帝阶',
]

export function clampDungeonDifficulty(difficulty: number): number {
  return Math.max(DUNGEON_MIN_DIFFICULTY, Math.min(DUNGEON_MAX_DIFFICULTY, Math.trunc(difficulty)))
}

export function isDungeonDifficultyValid(difficulty: number): boolean {
  return (
    Number.isInteger(difficulty) &&
    difficulty >= DUNGEON_MIN_DIFFICULTY &&
    difficulty <= DUNGEON_MAX_DIFFICULTY
  )
}

export function isDungeonReality(difficulty: number): boolean {
  return clampDungeonDifficulty(difficulty) >= DUNGEON_REALITY_MIN_DIFFICULTY
}

export function dungeonEnergyCost(difficulty: number): number {
  return DUNGEON_ENERGY_COSTS[clampDungeonDifficulty(difficulty)]
}

export function dungeonDifficultyDisplayName(difficulty: number): string {
  return DUNGEON_DIFFICULTY_NAMES[clampDungeonDifficulty(difficulty)]
}

export function dungeonEnergyCostScale(difficulty: number): number {
  return dungeonEnergyCost(difficulty) / DUNGEON_BASE_ENERGY_COST
}

export function dungeonEnergyEfficiencyMultiplier(difficulty: number): number {
  return 1.0 + 0.15 * clampDungeonDifficulty(difficulty)
}

export function dungeonTotalRewardMultiplier(difficulty: number): number {
  return dungeonEnergyCostScale(difficulty) * dungeonEnergyEfficiencyMultiplier(difficulty)
}

export function dungeonRareDropRateMultiplier(difficulty: number): number {
  return 1.0 + 0.25 * clampDungeonDifficulty(difficulty)
}

export function dungeonHitpointMultiplier(difficulty: number): number {
  return Math.pow(1.30, clampDungeonDifficulty(difficulty))
}

export function dungeonStatMultiplier(difficulty: number): number {
  return Math.pow(1.15, clampDungeonDifficulty(difficulty))
}

export function resolveDungeonTargetBaseLevel(
  minDungeonMonsterLevel: number,
  maxPartyRealmLevel: number,
  difficulty: number,
): number {
  const floor = clamp(Math.trunc(minDungeonMonsterLevel), 1, DUNGEON_MAX_MONSTER_LEVEL)
  if (!isDungeonReality(difficulty)) return floor
  return clamp(Math.max(Math.trunc(maxPartyRealmLevel), floor), 1, DUNGEON_MAX_MONSTER_LEVEL)
}

export function resolveDungeonDynamicMonsterLevel(
  originalMonsterLevel: number,
  minDungeonMonsterLevel: number,
  maxPartyRealmLevel: number,
  difficulty: number,
): number {
  const orig = clamp(Math.trunc(originalMonsterLevel), 1, DUNGEON_MAX_MONSTER_LEVEL)
  if (!isDungeonReality(difficulty)) return orig
  const floor = clamp(Math.trunc(minDungeonMonsterLevel), 1, DUNGEON_MAX_MONSTER_LEVEL)
  const targetBase = resolveDungeonTargetBaseLevel(floor, maxPartyRealmLevel, difficulty)
  const delta = Math.max(0, orig - floor)
  return clamp(targetBase + delta, 1, DUNGEON_MAX_MONSTER_LEVEL)
}

export function scaleDungeonMonsterStats(
  baseStats: CombatantStats,
  difficulty: number,
): CombatantStats {
  const clamped = clampDungeonDifficulty(difficulty)
  if (clamped === 0) return ceilCombatantStats(baseStats)
  const hpMult = dungeonHitpointMultiplier(clamped)
  const statMult = dungeonStatMultiplier(clamped)
  return {
    ...baseStats,
    maxHitpoints: Math.ceil(baseStats.maxHitpoints * hpMult),
    attackPower: Math.ceil(baseStats.attackPower * statMult),
    defense: Math.ceil(baseStats.defense * statMult),
    spellAttack: Math.ceil(baseStats.spellAttack * statMult),
    maxManapoints: Math.ceil(baseStats.maxManapoints * statMult),
    magicResistance: Math.ceil(baseStats.magicResistance * statMult),
    accuracy: Math.ceil(baseStats.accuracy * statMult),
    evasion: Math.ceil(baseStats.evasion * statMult),
    critical: Math.ceil(baseStats.critical * statMult),
    criticalResistance: Math.ceil(baseStats.criticalResistance * statMult),
    criticalDamagePoints: Math.ceil(baseStats.criticalDamagePoints * statMult),
    breakPower: Math.ceil(baseStats.breakPower * statMult),
    parryResolve: Math.ceil(baseStats.parryResolve * statMult),
    physicalDamageBonusPoints: Math.ceil(baseStats.physicalDamageBonusPoints * statMult),
    spellDamageBonusPoints: Math.ceil(baseStats.spellDamageBonusPoints * statMult),
    totalDamageBonusPoints: Math.ceil(baseStats.totalDamageBonusPoints * statMult),
    basicAttackBonusPoints: Math.ceil(baseStats.basicAttackBonusPoints * statMult),
    skillBonusPoints: Math.ceil(baseStats.skillBonusPoints * statMult),
    talismanDamageBonusPoints: Math.ceil(baseStats.talismanDamageBonusPoints * statMult),
    formationDamageBonusPoints: Math.ceil(baseStats.formationDamageBonusPoints * statMult),
    physicalDamageReductionPoints: Math.ceil(baseStats.physicalDamageReductionPoints * statMult),
    spellDamageReductionPoints: Math.ceil(baseStats.spellDamageReductionPoints * statMult),
    damageAbsorptionPoints: Math.ceil(baseStats.damageAbsorptionPoints * statMult),
    fixedDamageBonus: Math.ceil(baseStats.fixedDamageBonus * statMult),
    fixedDamageReduction: Math.ceil(baseStats.fixedDamageReduction * statMult),
    fixedPhysicalDamageBonus: Math.ceil(baseStats.fixedPhysicalDamageBonus * statMult),
    fixedPhysicalDamageReduction: Math.ceil(baseStats.fixedPhysicalDamageReduction * statMult),
    fixedSpellDamageBonus: Math.ceil(baseStats.fixedSpellDamageBonus * statMult),
    fixedSpellDamageReduction: Math.ceil(baseStats.fixedSpellDamageReduction * statMult),
    attackSpeedPoints: Math.ceil(baseStats.attackSpeedPoints * statMult),
    actionSpeedPoints: Math.ceil(baseStats.actionSpeedPoints * statMult),
    cooldownReductionPoints: Math.ceil(baseStats.cooldownReductionPoints * statMult),
    threatBonusPoints: Math.ceil(baseStats.threatBonusPoints * statMult),
    hpRegen: Math.ceil(baseStats.hpRegen * statMult),
    mpRegen: Math.ceil(baseStats.mpRegen * statMult),
    combatExperience: Math.ceil(baseStats.combatExperience * statMult),
  }
}

export interface CombatEffectProfile {
  hpDrainPoints: number
  mpDrainPoints: number
  damageReflectPoints: number
  healingBonusPoints: number
  threatOnTakenPoints: number
}

export const EMPTY_COMBAT_EFFECT_PROFILE: CombatEffectProfile = {
  hpDrainPoints: 0,
  mpDrainPoints: 0,
  damageReflectPoints: 0,
  healingBonusPoints: 0,
  threatOnTakenPoints: 0,
}

export interface CombatantStats {
  maxHitpoints: number
  attackPower: number
  defense: number
  attackIntervalSeconds: number
  accuracy: number
  evasion: number
  damageKind: CombatDamageKind
  spellAttack: number
  maxManapoints: number
  magicResistance: number
  /** 出手方等级对应的期望护甲，物法共用，不受战内双抗增减影响。 */
  resistanceBase: number
  critical: number
  criticalResistance: number
  criticalDamagePoints: number
  breakPower: number
  parryResolve: number
  element: CombatElement
  physicalDamageBonusPoints: number
  spellDamageBonusPoints: number
  metalDamageBonusPoints: number
  woodDamageBonusPoints: number
  waterDamageBonusPoints: number
  fireDamageBonusPoints: number
  earthDamageBonusPoints: number
  totalDamageBonusPoints: number
  basicAttackBonusPoints: number
  skillBonusPoints: number
  talismanDamageBonusPoints: number
  formationDamageBonusPoints: number

  consumableCooldownReductionPoints: number
  consumableEffectPoints: number
  consumableSavePoints: number
  physicalDamageReductionPoints: number
  spellDamageReductionPoints: number
  metalDamageReductionPoints: number
  woodDamageReductionPoints: number
  waterDamageReductionPoints: number
  fireDamageReductionPoints: number
  earthDamageReductionPoints: number
  damageAbsorptionPoints: number
  fixedDamageBonus: number
  fixedDamageReduction: number
  fixedPhysicalDamageBonus: number
  fixedPhysicalDamageReduction: number
  fixedSpellDamageBonus: number
  fixedSpellDamageReduction: number
  attackSpeedPoints: number
  actionSpeedPoints: number
  cooldownReductionPoints: number
  threatBonusPoints: number
  hpRegen: number
  mpRegen: number
  effects: CombatEffectProfile
  traits: string[] | null
  traitLevels: Record<string, number> | null
  combatExperience: number
  equipmentPassives?: number
}

export function createCombatantStats(
  maxHitpoints: number,
  attackPower: number,
  defense: number,
  attackIntervalSeconds: number,
  accuracy: number,
  evasion: number,
  damageKind: CombatDamageKind = CombatDamageKind.Physical,
  overrides?: Partial<CombatantStats>,
): CombatantStats {
  return {
    maxHitpoints,
    attackPower,
    defense,
    attackIntervalSeconds,
    accuracy,
    evasion,
    damageKind,
    spellAttack: 0,
    maxManapoints: 0,
    magicResistance: 0,
    resistanceBase: 1,
    critical: 0,
    criticalResistance: 0,
    criticalDamagePoints: CRITICAL_DAMAGE_BASE_POINTS,
    breakPower: 0,
    parryResolve: 0,
    element: CombatElement.None,
    physicalDamageBonusPoints: 0,
    spellDamageBonusPoints: 0,
    metalDamageBonusPoints: 0,
    woodDamageBonusPoints: 0,
    waterDamageBonusPoints: 0,
    fireDamageBonusPoints: 0,
    earthDamageBonusPoints: 0,
    totalDamageBonusPoints: 0,
    basicAttackBonusPoints: 0,
    skillBonusPoints: 0,
    talismanDamageBonusPoints: 0,
    formationDamageBonusPoints: 0,
    consumableCooldownReductionPoints: 0,
    consumableEffectPoints: 0,
    consumableSavePoints: 0,
    physicalDamageReductionPoints: 0,
    spellDamageReductionPoints: 0,
    metalDamageReductionPoints: 0,
    woodDamageReductionPoints: 0,
    waterDamageReductionPoints: 0,
    fireDamageReductionPoints: 0,
    earthDamageReductionPoints: 0,
    damageAbsorptionPoints: 0,
    fixedDamageBonus: 0,
    fixedDamageReduction: 0,
    fixedPhysicalDamageBonus: 0,
    fixedPhysicalDamageReduction: 0,
    fixedSpellDamageBonus: 0,
    fixedSpellDamageReduction: 0,
    attackSpeedPoints: 0,
    actionSpeedPoints: 0,
    cooldownReductionPoints: 0,
    threatBonusPoints: 0,
    hpRegen: 0,
    mpRegen: 0,
    effects: EMPTY_COMBAT_EFFECT_PROFILE,
    traits: null,
    traitLevels: null,
    combatExperience: 0,
    equipmentPassives: 0,
    ...overrides,
  }
}

export function ceilCombatantStats(stats: CombatantStats): CombatantStats {
  return {
    ...stats,
    maxHitpoints: Math.ceil(stats.maxHitpoints),
    attackPower: Math.ceil(stats.attackPower),
    defense: Math.ceil(stats.defense),
    spellAttack: Math.ceil(stats.spellAttack),
    maxManapoints: Math.ceil(stats.maxManapoints),
    magicResistance: Math.ceil(stats.magicResistance),
    accuracy: Math.ceil(stats.accuracy),
    evasion: Math.ceil(stats.evasion),
    critical: Math.ceil(stats.critical),
    criticalResistance: Math.ceil(stats.criticalResistance),
    criticalDamagePoints: Math.ceil(stats.criticalDamagePoints),
    breakPower: Math.ceil(stats.breakPower),
    parryResolve: Math.ceil(stats.parryResolve),
    physicalDamageBonusPoints: Math.ceil(stats.physicalDamageBonusPoints),
    spellDamageBonusPoints: Math.ceil(stats.spellDamageBonusPoints),
    totalDamageBonusPoints: Math.ceil(stats.totalDamageBonusPoints),
    basicAttackBonusPoints: Math.ceil(stats.basicAttackBonusPoints),
    skillBonusPoints: Math.ceil(stats.skillBonusPoints),
    talismanDamageBonusPoints: Math.ceil(stats.talismanDamageBonusPoints),
    formationDamageBonusPoints: Math.ceil(stats.formationDamageBonusPoints),
    physicalDamageReductionPoints: Math.ceil(stats.physicalDamageReductionPoints),
    spellDamageReductionPoints: Math.ceil(stats.spellDamageReductionPoints),
    damageAbsorptionPoints: Math.ceil(stats.damageAbsorptionPoints),
    fixedDamageBonus: Math.ceil(stats.fixedDamageBonus),
    fixedDamageReduction: Math.ceil(stats.fixedDamageReduction),
    fixedPhysicalDamageBonus: Math.ceil(stats.fixedPhysicalDamageBonus),
    fixedPhysicalDamageReduction: Math.ceil(stats.fixedPhysicalDamageReduction),
    fixedSpellDamageBonus: Math.ceil(stats.fixedSpellDamageBonus),
    fixedSpellDamageReduction: Math.ceil(stats.fixedSpellDamageReduction),
    attackSpeedPoints: Math.ceil(stats.attackSpeedPoints),
    actionSpeedPoints: Math.ceil(stats.actionSpeedPoints),
    cooldownReductionPoints: Math.ceil(stats.cooldownReductionPoints),
    threatBonusPoints: Math.ceil(stats.threatBonusPoints),
    hpRegen: Math.ceil(stats.hpRegen),
    mpRegen: Math.ceil(stats.mpRegen),
    combatExperience: Math.ceil(stats.combatExperience),
  }
}

/** 节点建筑怪物削弱：`1 / (1 + max(0, weakenRatio))` 作用在 HP 与双攻双防（不含上限灵力）。 */
export function weakenMonsterStats(stats: CombatantStats, weakenRatio: number): CombatantStats {
  if (weakenRatio <= 0) return stats
  const factor = 1.0 / (1.0 + Math.max(0, weakenRatio))
  return {
    ...stats,
    maxHitpoints: stats.maxHitpoints * factor,
    attackPower: stats.attackPower * factor,
    spellAttack: stats.spellAttack * factor,
    defense: stats.defense * factor,
    magicResistance: stats.magicResistance * factor,
  }
}

// ---------- 特质规则（47 项注册表 + 机制函数） ----------

export const TraitIds = {
  Unseen: 'trait.bukandaowo',
  ThreatOnTaken: 'trait.liweifanfou',
  FirstSight: 'trait.chujian',
  Haste: 'trait.yusuzebuda',
  Outnumbered: 'trait.woyaodashige',
  DuelKing: 'trait.dantiaowang',
  Xuyi: 'trait.xuyi',
  Ranhun: 'trait.ranhun',
  Jianyuxin: 'trait.jianyuxin',
  Huoshen: 'trait.huoshen',
  Zhenfadashi: 'trait.zhenfadashi',
  Fufaji: 'trait.fufaji',
  Fufapozhen: 'trait.fufapozhen',
  Fufatiangang: 'trait.fufatiangang',
  Fufatianming: 'trait.fufatianming',
  Yangjianshu: 'trait.yangjianshu',
  Cangfeng: 'trait.cangfeng',
  Xueqihuadun: 'trait.xueqihuadun',
  Shanshenbu: 'trait.shanshenbu',
  Shengjizhanfang: 'trait.shengjizhanfang',
  Shiyingzhuangjia: 'trait.shiyingzhuangjia',
  Shenhuawuyue: 'trait.shenhuawuyue',
  Wobudaole: 'trait.wobudaole',
  Bietingzhiyindao: 'trait.bietingzhiyindao',
  Daoguanzhiwang: 'trait.daoguanzhiwang',
  Zhenzhengdezhandou: 'trait.zhenzhengdezhandou',
  Qingtianzhinu: 'trait.qingtianzhinu',
} as const

/** 普通属性后段百分比修饰软着陆（正乘 1+r，负除 1/(1-r)）。 */
export function postSoftRatio(ratio: number): number {
  return ratio >= 0 ? 1 + ratio : 1 / (1 - ratio)
}

/** 同源不固定时长 Buff 到期时间保高不降合并。 */
export function mergeBuffExpiry(
  existingExpiresAt: number | undefined | null,
  proposedExpiresAt: number,
): number {
  return existingExpiresAt !== undefined &&
    existingExpiresAt !== null &&
    existingExpiresAt < BATTLE_LIFETIME_SECONDS &&
    proposedExpiresAt < BATTLE_LIFETIME_SECONDS
    ? Math.max(existingExpiresAt, proposedExpiresAt)
    : proposedExpiresAt
}

/** 解析携带「火神」特质后的实际伤害五行属性（仅覆写/附加元素，不改变伤害大类）。 */
export function resolveDamageElement(
  traits: readonly string[] | null | undefined,
  baseElement: CombatElement,
): CombatElement {
  return containsTrait(traits, TraitIds.Huoshen) ? CombatElement.Fire : baseElement
}

/** 解析符箓冷却加速点数（符法·疾：基础 400 点即冷却减少 80%，每级 +5% 线性成长）。 */
export function talismanCooldownSpeedPoints(
  traits: readonly string[] | null | undefined,
  traitLevels?: Record<string, number> | null,
): number {
  if (!containsTrait(traits, TraitIds.Fufaji)) return 0
  const lv = traitLevels ? Math.max(1, traitLevels[TraitIds.Fufaji] ?? 1) : 1
  return 400.0 * (1.0 + 0.05 * (lv - 1))
}

/** 解析符箓灵力消耗倍率（符法·疾：消耗提升 300% 即变为 400%，负面代价锁定不变）。 */
export function talismanManaCostMultiplier(traits: readonly string[] | null | undefined): number {
  return containsTrait(traits, TraitIds.Fufaji) ? 4.0 : 1.0
}

/** 判断符箓是否可触发暴击（符法·破阵）。 */
export function canTalismanCrit(traits: readonly string[] | null | undefined): boolean {
  return containsTrait(traits, TraitIds.Fufapozhen)
}

/** 判断主动术法槽位是否允许装配符箓（符法·天命）。 */
export function canEquipTalismanInAbilitySlot(traits: readonly string[] | null | undefined): boolean {
  return containsTrait(traits, TraitIds.Fufatianming)
}

/** 解析「闪身步」内置触发冷却（基础 3.0s，随等级按反比例曲线缩短，20 级缩至 1.5s）。 */
export function shanshenbuCooldownSeconds(
  traits: readonly string[] | null | undefined,
  traitLevels?: Record<string, number> | null,
): number {
  if (!containsTrait(traits, TraitIds.Shanshenbu)) return Number.POSITIVE_INFINITY
  const rawLv = traitLevels ? (traitLevels[TraitIds.Shanshenbu] ?? 1) : 1
  const lv = clamp(Math.trunc(rawLv), 1, 20)
  return 3.0 / (1.0 + (lv - 1) / 19.0)
}

/** 解析「血气化盾」超出 20% 最大生命部分转化为护盾的比例（Lv1 为 100%，每级 +5%）。 */
export function xueqihuadunConversionRatio(
  traits: readonly string[] | null | undefined,
  traitLevels?: Record<string, number> | null,
): number {
  if (!containsTrait(traits, TraitIds.Xueqihuadun)) return 0
  const lv = traitLevels ? Math.max(1, traitLevels[TraitIds.Xueqihuadun] ?? 1) : 1
  return 1.0 + 0.05 * (lv - 1)
}

export const BuffIds = {
  Zhenhai: 'equipment.zhenhai',
  Qieying: 'equipment.qieying',
  Mingmie: 'equipment.mingmie',
  Xuyi: 'buff.xuyi',
  Shengjizhanfang: 'buff.shengjizhanfang',
  Ranhun: 'buff.ranhun',
  Yixing: 'buff.yixing',
  Unseen: 'buff.yinshen',
  FirstSight: 'buff.chujian',
  Haste: 'buff.yusuzebuda',
  Outnumbered: 'buff.woyaodashige',
  DuelKing: 'buff.dantiaowang',
  Jianyi: 'buff.jianyi',
  Tiangang: 'buff.tiangang',
  Mabi: 'buff.mabi',
  Shenxing: 'buff.shenxing',
  Jianjue: 'buff.jianjue',
  CantianJueyi: 'buff.cantian-jueyi',
  Tianshu: 'buff.tianshu',
  ShuangjiYin: 'buff.shuangji-yin',
  ShuangjiYang: 'buff.shuangji-yang',
  Qingtian: 'buff.qingtian',
  QingtianRage: 'buff.qingtian-zhinu',
  Yehuo: 'buff.yehuo',
  Leiyin: 'buff.leiyin',
  Yinguo: 'buff.yinguo',
  Guiji: 'buff.guiji',
  JieyunDecay: 'buff.jieyun-decay',
  Suiyun: 'buff.suiyun',
  Jilei: 'buff.jilei',
  KurongJieqi: 'buff.kurong-jieqi',
  ShilingLeiyu: 'buff.shiling-leiyu',
  ChangshengReturn: 'buff.changsheng-return',
  TiangangHuti: 'buff.tiangang-huti',
  XuejiFormation: 'formation.xueji',
  Xueji: 'buff.xueji',
} as const

/** 血祭阵盘物品标识与蓄能状态显示名（严格对应 Domain.Combat.CombatFormationRules）。 */
export const XUEJI_FORMATION_ITEM_ID = 'item.xueji-formation-disk'
export const XUEJI_STACK_BUFF_NAME = '血祭'

export function isAttackConversionBuff(buffId: string): boolean {
  return buffId === BuffIds.ShuangjiYin || buffId === BuffIds.ShuangjiYang
}

/** 仅随当前行动跨波，不能经玩家通用状态带入另一场。 */
export function isSoloActionCarry(buffId: string): boolean {
  return isAttackConversionBuff(buffId) || isBattleEquipmentBuff(buffId)
}

export function isBattleEquipmentBuff(buffId: string): boolean {
  return buffId === BuffIds.Zhenhai || buffId === BuffIds.Qieying || buffId === BuffIds.Mingmie
}

export function isQingtianBuff(buffId: string): boolean {
  return buffId === BuffIds.Qingtian || buffId === BuffIds.QingtianRage
}

// ---------- 追忆副本核心装备机制被动规则（严格对应 Domain.Combat.CombatEquipmentRules） ----------

export const EquipmentIds = {
  ChanghuPendant: 'equipment.changhu-pendant',
  GoldenApeCloak: 'equipment.golden-ape-cloak',
  StarfallCrown: 'equipment.starfall-crown',
  WuyinSpiritSword: 'equipment.wuyin-spirit-sword',
  CangwuTianshuStaff: 'equipment.cangwu-tianshu-staff',
  JingjiZhenhaiDun: 'equipment.jindan-39',
  JiaoleiTongxinPei: 'equipment.jindan-40',
  QieyingYexingJin: 'equipment.jindan-41',
  DanyuLiangyiNang: 'equipment.jindan-42',
  XuanhaiGuixuZhu: 'equipment.jindan-43',
  BuyeXiandengJie: 'equipment.jindan-44',
} as const

export const EquipmentPassives = {
  None: 0,
  Elei: 1 << 0,
  Jianjue: 1 << 1,
  Xingyun: 1 << 2,
  QingmingJianyi: 1 << 3,
  XuanshuYanfa: 1 << 4,
  Guichao: 1 << 5,
  Mingmie: 1 << 6,
  Zhenhai: 1 << 7,
  Tongxin: 1 << 8,
  Qieying: 1 << 9,
  FuyinZhuzhen: 1 << 10,
} as const

export const ELEI_COOLDOWN_SECONDS = 5.0
export const ELEI_AD_RATIO = 1.0
export const ELEI_AP_RATIO = 0.5
export const JIANJUE_MAX_STACKS = 30
export const JIANJUE_PER_STACK_RATIO = 0.01
export const CANTIAN_DEFENSE_RATIO = 0.2
export const CANTIAN_MAGIC_RESISTANCE_RATIO = 0.2
export const XINGYUN_TRIGGER_AT_SECONDS = 10.0
export const XINGYUN_AD_RATIO = 2.0
export const XINGYUN_AP_RATIO = 1.0
export const XINGYUN_BURN_AD_RATIO = 0.2
export const XINGYUN_BURN_AP_RATIO = 0.1
export const QINGMING_INITIAL_JIANYI_STACKS = 2
export const XUANSHU_MAX_STACKS = 10
export const XUANSHU_PER_STACK_SKILL_BONUS_POINTS = 5.0

export function passiveOfEquipment(itemId: string | null | undefined): number {
  switch (itemId) {
    case EquipmentIds.ChanghuPendant:
      return EquipmentPassives.Elei
    case EquipmentIds.GoldenApeCloak:
      return EquipmentPassives.Jianjue
    case EquipmentIds.StarfallCrown:
      return EquipmentPassives.Xingyun
    case EquipmentIds.WuyinSpiritSword:
      return EquipmentPassives.QingmingJianyi
    case EquipmentIds.CangwuTianshuStaff:
      return EquipmentPassives.XuanshuYanfa
    case EquipmentIds.JingjiZhenhaiDun:
      return EquipmentPassives.Zhenhai
    case EquipmentIds.JiaoleiTongxinPei:
      return EquipmentPassives.Tongxin
    case EquipmentIds.QieyingYexingJin:
      return EquipmentPassives.Qieying
    case EquipmentIds.DanyuLiangyiNang:
      return EquipmentPassives.FuyinZhuzhen
    case EquipmentIds.XuanhaiGuixuZhu:
      return EquipmentPassives.Guichao
    case EquipmentIds.BuyeXiandengJie:
      return EquipmentPassives.Mingmie
    default:
      return EquipmentPassives.None
  }
}

export function resolveEquipmentPassives(equippedItemIds: readonly string[] | null | undefined): number {
  if (!equippedItemIds || equippedItemIds.length === 0) return EquipmentPassives.None
  let mask = EquipmentPassives.None
  for (let i = 0; i < equippedItemIds.length; i++) {
    mask |= passiveOfEquipment(equippedItemIds[i])
  }
  return mask
}

export const BATTLE_LIFETIME_SECONDS = Number.MAX_VALUE
export const UNSEEN_BUFF_DURATION_SECONDS = 10
export const THREAT_ON_TAKEN_TRAIT_POINTS = 100

export interface TraitDefinition {
  readonly id: string
  readonly name: string
  readonly quality: number
  readonly cost: number
  readonly statRatios?: Record<string, number>
  readonly points?: Record<string, number>
}

const TRAIT_LIST: TraitDefinition[] = [
  // Q1 凡品
  { id: 'trait.tianshengmanli', name: '天生蛮力', quality: 1, cost: 2, statRatios: { physicalAttack: 0.05 } },
  { id: 'trait.qiganchongying', name: '气感充盈', quality: 1, cost: 2, statRatios: { spellAttack: 0.05 } },
  { id: 'trait.jinqiangguijan', name: '筋强骨健', quality: 1, cost: 2, statRatios: { maxHitpoints: 0.12 } },
  { id: 'trait.jingluoweitong', name: '经络微通', quality: 1, cost: 2, statRatios: { maxManapoints: 0.15 } },
  { id: 'trait.tiepihoujian', name: '铁皮厚茧', quality: 1, cost: 2, statRatios: { physicalArmor: 0.12 } },
  { id: 'trait.bihankangre', name: '避寒抗热', quality: 1, cost: 2, statRatios: { spellResistance: 0.12 } },
  { id: 'trait.qinglingxiaobu', name: '轻灵小步', quality: 1, cost: 2, statRatios: { evasion: 0.08, accuracy: 0.08 } },
  // Q2 黄品
  { id: 'trait.tianshengjiangu', name: '天生剑骨', quality: 2, cost: 5, statRatios: { physicalAttack: 0.125, criticalChance: 0.15 } },
  { id: 'trait.xuanyinlingqiao', name: '玄阴灵窍', quality: 2, cost: 5, statRatios: { spellAttack: 0.125, maxManapoints: 0.20 } },
  { id: 'trait.tongjiaotiezhu', name: '铜浇铁铸', quality: 2, cost: 5, statRatios: { maxHitpoints: 0.22, physicalArmor: 0.22 } },
  { id: 'trait.daoxinanhe', name: '道心安和', quality: 2, cost: 5, statRatios: { spellResistance: 0.22, criticalAvoidance: 0.20 } },
  { id: 'trait.fengxingbu', name: '风行步', quality: 2, cost: 5, statRatios: { evasion: 0.25, parry: 0.20 } },
  { id: 'trait.ningshenfayan', name: '凝神法眼', quality: 2, cost: 5, statRatios: { accuracy: 0.25, break: 0.20 } },
  { id: 'trait.tunamianchang', name: '吐纳绵长', quality: 2, cost: 5, statRatios: { hitpointRegen: 0.30, manapointRegen: 0.30 } },
  // Q3 玄品
  { id: 'trait.chunyangzhenmai', name: '纯阳真脉', quality: 3, cost: 10, statRatios: { physicalAttack: 0.275, break: 0.30 } },
  { id: 'trait.taiyinfahun', name: '太阴法魂', quality: 3, cost: 10, statRatios: { spellAttack: 0.275, criticalChance: 0.30 } },
  { id: 'trait.panshijingang', name: '磐石金刚', quality: 3, cost: 10, statRatios: { maxHitpoints: 0.40, physicalArmor: 0.40, spellResistance: 0.35 } },
  { id: 'trait.taxuewuying', name: '踏雪无影', quality: 3, cost: 10, statRatios: { evasion: 0.45, parry: 0.35, accuracy: 0.25 } },
  { id: 'trait.shengjiyongdong', name: '生机涌动', quality: 3, cost: 10, statRatios: { maxHitpoints: 0.35, hitpointRegen: 0.65, manapointRegen: 0.65 } },
  // Q4 地品
  { id: 'trait.houtukunyushen', name: '厚土坤舆身', quality: 4, cost: 15, statRatios: { physicalArmor: 0.70, spellResistance: 0.70, maxHitpoints: 0.55, physicalAttack: -30 / 85, spellAttack: -30 / 85 } },
  { id: 'trait.lieyangkuangzhangu', name: '烈阳狂战骨', quality: 4, cost: 15, statRatios: { physicalAttack: 0.425, criticalChance: 0.35, break: 0.35, maxHitpoints: -0.15 } },
  { id: 'trait.minghaishihunti', name: '冥海噬魂体', quality: 4, cost: 15, statRatios: { spellAttack: 0.425, maxManapoints: 0.50, criticalChance: 0.30, physicalArmor: -0.20 } },
  { id: 'trait.kurongchangqingjue', name: '枯荣长青诀', quality: 4, cost: 15, statRatios: { hitpointRegen: 1.10, manapointRegen: 1.10, maxHitpoints: 0.50 }, points: { totalDamageBonusPoints: -15 } },
  // Q5 天品
  { id: 'trait.yaodutongyuan', name: '药毒同源', quality: 5, cost: 20, statRatios: { hitpointRegen: 1.60, manapointRegen: 1.60, maxHitpoints: 0.75 }, points: { totalDamageBonusPoints: -25 } },
  { id: 'trait.wanjianguiyi', name: '万剑归一', quality: 5, cost: 20, statRatios: { physicalAttack: 0.6, criticalChance: 0.50, break: 0.45, maxHitpoints: -0.25 }, points: { physicalDamageReductionPoints: -15, spellDamageReductionPoints: -15 } },
  { id: 'trait.jiuyoushiling', name: '九幽噬灵', quality: 5, cost: 20, statRatios: { spellAttack: 0.6, maxManapoints: 0.75, criticalChance: 0.40, physicalArmor: -0.30, evasion: -0.25 } },
  { id: 'trait.budongmingwang', name: '不动明王', quality: 5, cost: 20, statRatios: { physicalArmor: 1.10, spellResistance: 1.10, maxHitpoints: 0.85, physicalAttack: -60 / 70, spellAttack: -60 / 70 } },
  { id: 'trait.tianshekuanggu', name: '天煞狂骨', quality: 5, cost: 20, statRatios: { physicalAttack: 0.45, spellAttack: 0.45, criticalChance: 0.60, hitpointRegen: -0.50, criticalAvoidance: -0.25 } },
  // 机制特质
  { id: TraitIds.Unseen, name: '看不到我', quality: 3, cost: 8 },
  { id: TraitIds.ThreatOnTaken, name: '力微饭否', quality: 3, cost: 8, points: { threatOnTakenPoints: THREAT_ON_TAKEN_TRAIT_POINTS } },
  { id: TraitIds.FirstSight, name: '初见', quality: 3, cost: 8 },
  { id: TraitIds.Haste, name: '欲速则不达', quality: 4, cost: 10 },
  { id: TraitIds.Outnumbered, name: '我要打十个', quality: 4, cost: 12 },
  { id: TraitIds.DuelKing, name: '单挑王', quality: 5, cost: 16 },
  { id: TraitIds.Xuyi, name: '蓄意', quality: 6, cost: 25 },
  { id: TraitIds.Ranhun, name: '燃魂', quality: 5, cost: 16 },
  { id: TraitIds.Jianyuxin, name: '剑与心', quality: 5, cost: 12, statRatios: { physicalAttack: 0.05, spellAttack: 0.05 } },
  { id: TraitIds.Huoshen, name: '火神', quality: 5, cost: 12, points: { fireDamageBonusPoints: 10 } },
  { id: TraitIds.Zhenfadashi, name: '阵法大师', quality: 5, cost: 16, points: { formationDamageBonusPoints: 200, skillBonusPoints: -500, basicAttackBonusPoints: -500 } },
  { id: TraitIds.Fufaji, name: '符法·疾', quality: 5, cost: 16, points: { skillBonusPoints: -500, basicAttackBonusPoints: -500 } },
  { id: TraitIds.Fufapozhen, name: '符法·破阵', quality: 4, cost: 12, statRatios: { criticalChance: 0.10 }, points: { criticalDamageBonusPoints: 10 } },
  { id: TraitIds.Fufatiangang, name: '符法·天罡', quality: 3, cost: 8, points: { talismanDamageBonusPoints: 30 } },
  { id: TraitIds.Fufatianming, name: '符法·天命', quality: 5, cost: 16, points: { talismanDamageBonusPoints: 10 } },
  { id: TraitIds.Yangjianshu, name: '养剑术', quality: 5, cost: 16 },
  { id: TraitIds.Cangfeng, name: '藏锋', quality: 4, cost: 8, points: { skillBonusPoints: 10 } },
  { id: TraitIds.Xueqihuadun, name: '血气化盾', quality: 6, cost: 20 },
  { id: TraitIds.Shanshenbu, name: '闪身步', quality: 5, cost: 15 },
  { id: TraitIds.Shengjizhanfang, name: '生机绽放', quality: 6, cost: 20 },
  { id: TraitIds.Shiyingzhuangjia, name: '适应装甲', quality: 5, cost: 12 },
  { id: TraitIds.Shenhuawuyue, name: '身化五岳', quality: 6, cost: 20 },
  { id: TraitIds.Wobudaole, name: '我不导了', quality: 5, cost: 15 },
  { id: TraitIds.Bietingzhiyindao, name: '别停止引导', quality: 5, cost: 15 },
  { id: TraitIds.Daoguanzhiwang, name: '导管之王', quality: 5, cost: 15 },
  { id: TraitIds.Zhenzhengdezhandou, name: '真正的战斗', quality: 5, cost: 10 },
  { id: TraitIds.Qingtianzhinu, name: '擎天之怒', quality: 6, cost: 25 },
  // 技艺特质（非战斗向，对战斗面板零贡献，与 CombatTraitRules 保持全量同构）
  { id: 'trait.xunhuo', name: '循火', quality: 1, cost: 2 },
  { id: 'trait.tingchui', name: '听锤', quality: 1, cost: 2 },
  { id: 'trait.wenhao', name: '稳毫', quality: 1, cost: 2 },
  { id: 'trait.bianzhen', name: '辨阵', quality: 1, cost: 2 },
  { id: 'trait.shicao', name: '识草', quality: 1, cost: 2 },
  { id: 'trait.xunkuang', name: '寻矿', quality: 1, cost: 2 },
  { id: 'trait.wencui', name: '稳淬', quality: 1, cost: 2 },
  { id: 'trait.luhuochunshu', name: '炉火纯熟', quality: 2, cost: 5 },
  { id: 'trait.fuzhentongxiu', name: '符阵同修', quality: 2, cost: 5 },
  { id: 'trait.shanyeshulu', name: '山野熟路', quality: 2, cost: 5 },
  { id: 'trait.baigongxianshu', name: '百工娴熟', quality: 3, cost: 10 },
  { id: 'trait.wenguzhixin', name: '温故知新', quality: 3, cost: 10 },
  { id: 'trait.baiyitongming', name: '百艺通明', quality: 4, cost: 15 },
  { id: 'trait.manggongchuxihuo', name: '慢工出细活', quality: 4, cost: 12 },
  { id: 'trait.liushuixian', name: '流水线', quality: 5, cost: 16 },
  { id: 'trait.wanjizhishendecifu', name: '万机之神的赐福', quality: 6, cost: 20 },
]

export const ALL_TRAITS = new Map<string, TraitDefinition>(TRAIT_LIST.map((t) => [t.id, t]))

export const PIPELINE_TRAIT_ID = 'trait.liushuixian'
export const SLOW_CRAFT_TRAIT_ID = 'trait.manggongchuxihuo'
const EXCLUSIVE_TRAIT_PAIRS: readonly [string, string][] = [
  [PIPELINE_TRAIT_ID, SLOW_CRAFT_TRAIT_ID],
  [TraitIds.Wobudaole, TraitIds.Bietingzhiyindao],
]

export function areMutuallyExclusiveTraits(firstId: string, secondId: string): boolean {
  return EXCLUSIVE_TRAIT_PAIRS.some(([left, right]) =>
    (firstId === left && secondId === right) || (firstId === right && secondId === left),
  )
}

export function findMutuallyExclusiveTraitPair(
  traitIds: readonly string[] | null | undefined,
): [string, string] | null {
  return EXCLUSIVE_TRAIT_PAIRS.find(
    ([left, right]) => containsTrait(traitIds, left) && containsTrait(traitIds, right),
  ) ?? null
}

export function containsTrait(traits: readonly string[] | null | undefined, traitId: string): boolean {
  if (!traits) return false
  for (let i = 0; i < traits.length; i++) {
    if (traits[i] === traitId) return true
  }
  return false
}

export function traitLevelScale(traitLevels: Record<string, number> | null | undefined, traitId: string): number {
  const lv = traitLevels ? (traitLevels[traitId] ?? 1) : 1
  return 1.0 + 0.05 * (Math.max(1, lv) - 1)
}

/** 排程与动作进度投影共用；快引导只认配表基础冷却。 */
export function resolveBattleActionSpeed(
  points: number,
  traits: readonly string[] | null | undefined,
  levels: Record<string, number> | null | undefined,
  baseCooldownMilliseconds: number,
): number {
  if (baseCooldownMilliseconds > 0 && containsTrait(traits, TraitIds.Wobudaole)) {
    return points + 500 * traitLevelScale(levels, TraitIds.Wobudaole)
  }
  return containsTrait(traits, TraitIds.Bietingzhiyindao)
    ? points - 200 * traitLevelScale(levels, TraitIds.Bietingzhiyindao)
    : points
}

/** 无参战会话的单人妖兽波次：同一冻结资格决定生命倍率和击杀修为点数。 */
export function trueFightBonusPoints(
  solo: boolean,
  snapshot: Pick<CombatantStats, 'traits' | 'traitLevels'> | null,
): number {
  return solo && snapshot && containsTrait(snapshot.traits, TraitIds.Zhenzhengdezhandou)
    ? 100 * traitLevelScale(snapshot.traitLevels, TraitIds.Zhenzhengdezhandou)
    : 0
}

export function accumulateTraitModifiers(
  traitIds: readonly string[] | null | undefined,
  traitLevels: Record<string, number> | null | undefined,
  statRatios: Map<string, number>,
  points: Map<string, number>,
): void {
  if (!traitIds || traitIds.length === 0) return
  for (let i = 0; i < traitIds.length; i++) {
    const id = traitIds[i]
    const def = ALL_TRAITS.get(id)
    if (!def) continue
    const level = traitLevels ? (traitLevels[id] ?? 1) : 1
    const scale = 1.0 + 0.05 * (Math.max(1, level) - 1)
    if (def.statRatios) {
      for (const [k, v] of Object.entries(def.statRatios)) {
        const finalV = v > 0 ? v * scale : v
        statRatios.set(k, (statRatios.get(k) ?? 0) + finalV)
      }
    }
    if (def.points) {
      for (const [k, v] of Object.entries(def.points)) {
        const finalV = k === 'threatOnTakenPoints' || v > 0 ? v * scale : v
        points.set(k, (points.get(k) ?? 0) + finalV)
      }
    }
  }
}

export function resolveThreatOnTakenPoints(
  traits: readonly string[] | null | undefined,
  traitLevels: Record<string, number> | null | undefined,
): number {
  if (!containsTrait(traits, TraitIds.ThreatOnTaken)) return 0
  const level = traitLevels ? (traitLevels[TraitIds.ThreatOnTaken] ?? 1) : 1
  return THREAT_ON_TAKEN_TRAIT_POINTS * (1.0 + 0.05 * (Math.max(1, level) - 1))
}

// ---------- 开天门与灵根规则 ----------

export interface LinggenValues {
  metal: number
  wood: number
  water: number
  fire: number
  earth: number
}

export const EMPTY_LINGGEN: LinggenValues = { metal: 0, wood: 0, water: 0, fire: 0, earth: 0 }

export function linggenEffectiveCount(l: LinggenValues): number {
  let c = 0
  if (l.metal > 0) c++
  if (l.wood > 0) c++
  if (l.water > 0) c++
  if (l.fire > 0) c++
  if (l.earth > 0) c++
  return c
}

export function linggenIsEmpty(l: LinggenValues): boolean {
  return l.metal <= 0 && l.wood <= 0 && l.water <= 0 && l.fire <= 0 && l.earth <= 0
}

export function linggenOf(l: LinggenValues, element: CombatElement): number {
  switch (element) {
    case CombatElement.Metal:
      return l.metal
    case CombatElement.Wood:
      return l.wood
    case CombatElement.Water:
      return l.water
    case CombatElement.Fire:
      return l.fire
    case CombatElement.Earth:
      return l.earth
    default:
      return 0
  }
}

export function resolveLinggenCultivationMultiplier(values: LinggenValues, entered: boolean): number {
  if (!entered) return 1
  const effective = linggenEffectiveCount(values)
  return effective <= 0 ? 1 : 1 + 0.5 * (Math.min(effective, 5) - 1)
}

export function resolveLinggenDamagePoints(pts: number): number {
  return clamp(pts, 0, 100) * 0.25
}

export function resolveFireCriticalChanceRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveFireCriticalDamageBonusPoints(pts: number): number {
  return 25.0 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveWaterMaxManapointsRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveWaterParryRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveWaterRegenRatio(pts: number): number {
  return 1.00 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveWaterSearchSpeedPoints(pts: number): number {
  return 20.0 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveWoodMaxHitpointsRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveWoodHealingBonusPoints(pts: number): number {
  return 50.0 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveMetalAttackRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveMetalBreakRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveMetalAccuracyRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveEarthDefenseRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveEarthCriticalAvoidanceRatio(pts: number): number {
  return 0.50 * (clamp(pts, 0, 100) / 100.0)
}

export function resolveEarthFixedDamageReduction(pts: number): number {
  const safe = clamp(Math.trunc(pts), 0, 100)
  return safe <= 0 ? 0 : 1.0 + safe * 0.09
}

// ---------- 金丹十五道途规则（严格对应 Domain.Player.JindanRules） ----------

export const JINDAN_MAX_GRADE = 9
export const JINDAN_HONGJUN_PATH_ID = 'jindan.hongjun'

export interface JindanPathDefinition {
  readonly id: string
  readonly name: string
  readonly pulse: 'offense' | 'swift' | 'defense' | 'mystic'
  readonly primaryStatKey?: string
  readonly secondaryStatKey?: string
  readonly independentRatioPerGrade?: number
  readonly primaryPointKey?: string
  readonly secondaryPointKey?: string
  readonly pointPerGrade?: number
  readonly isTraitCapacityPath?: boolean
}

export const JINDAN_PATHS: readonly JindanPathDefinition[] = [
  // 攻伐脉（5）
  { id: 'jindan.qisha', name: '七杀', pulse: 'offense', primaryPointKey: 'physicalDamageBonusPoints', pointPerGrade: 10 },
  { id: 'jindan.taixu', name: '太虚', pulse: 'offense', primaryPointKey: 'spellDamageBonusPoints', pointPerGrade: 10 },
  { id: 'jindan.wanfa', name: '万法', pulse: 'offense', primaryPointKey: 'skillBonusPoints', pointPerGrade: 10 },
  { id: 'jindan.wuji', name: '无极', pulse: 'offense', primaryPointKey: 'totalDamageBonusPoints', pointPerGrade: 8 },
  { id: 'jindan.tianzhu', name: '天诛', pulse: 'offense', primaryStatKey: 'criticalChance', independentRatioPerGrade: 0.05, primaryPointKey: 'criticalDamageBonusPoints', pointPerGrade: 5 },
  // 疾行脉（2）
  { id: 'jindan.liuguang', name: '流光', pulse: 'swift', primaryPointKey: 'actionSpeedPoints', pointPerGrade: 8 },
  { id: 'jindan.qianren', name: '千刃', pulse: 'swift', primaryPointKey: 'basicAttackBonusPoints', secondaryPointKey: 'attackSpeedPoints', pointPerGrade: 10 },
  // 镇守脉（6）
  { id: 'jindan.xumi', name: '须弥', pulse: 'defense', primaryStatKey: 'physicalArmor', secondaryStatKey: 'spellResistance', independentRatioPerGrade: 0.04 },
  { id: 'jindan.buxiu', name: '不朽', pulse: 'defense', primaryPointKey: 'damageAbsorptionPoints', pointPerGrade: 8 },
  { id: 'jindan.taxu', name: '踏虚', pulse: 'defense', primaryStatKey: 'evasion', independentRatioPerGrade: 0.06 },
  { id: 'jindan.changsheng', name: '长生', pulse: 'defense', primaryStatKey: 'maxHitpoints', independentRatioPerGrade: 0.05 },
  { id: 'jindan.qinghua', name: '青华', pulse: 'defense', primaryPointKey: 'healingBonusPoints', pointPerGrade: 12 },
  { id: 'jindan.tianshang', name: '天殇', pulse: 'defense', primaryPointKey: 'damageReflectPoints', pointPerGrade: 10 },
  // 奇道脉（2）
  { id: 'jindan.cangming', name: '沧溟', pulse: 'mystic', primaryStatKey: 'maxManapoints', independentRatioPerGrade: 0.06 },
  { id: 'jindan.hongjun', name: '鸿钧', pulse: 'mystic', isTraitCapacityPath: true },
]

export const JINDAN_PATH_MAP = new Map<string, JindanPathDefinition>(
  JINDAN_PATHS.map((p) => [p.id, p]),
)

export function isKnownJindanPath(pathId: string | null | undefined): boolean {
  return typeof pathId === 'string' && JINDAN_PATH_MAP.has(pathId)
}

/** 常驻储灵从元婴起翻倍；结婴关的婴体容量另计。 */
export function jindanCapacity(maxMp: number, grade: number, realmLevel: number): number {
  return grade > 0 ? maxMp * (1 + (grade - 1) * 0.25) * (realmLevel >= 55 ? 2 : 1) : 0
}

export function resolveJindanActiveGrade(
  activePathId: string | null | undefined,
  pathGrades: Record<string, number> | null | undefined,
): number {
  if (!activePathId || !pathGrades) return 0
  const raw = pathGrades[activePathId]
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return 0
  return clamp(Math.trunc(raw), 1, JINDAN_MAX_GRADE)
}

export function resolveJindanExtraTraitCapacity(
  activePathId: string | null | undefined,
  activeGrade: number,
): number {
  if (activePathId !== JINDAN_HONGJUN_PATH_ID || activeGrade < 1) return 0
  const g = clamp(Math.trunc(activeGrade), 1, JINDAN_MAX_GRADE)
  return g >= JINDAN_MAX_GRADE ? 20 : g * 2
}

/**
 * 将当前激活金丹的属性贡献写入特殊点数池，并返回独立乘区 `"jindan"` 层比率映射（无基础属性独立乘区时返回 null）。
 */
export function accumulateJindanAttributes(
  activePathId: string | null | undefined,
  activeGrade: number,
  points: Map<string, number>,
): Map<string, number> | null {
  if (!activePathId || activeGrade < 1) return null
  const def = JINDAN_PATH_MAP.get(activePathId)
  if (!def) return null
  const g = clamp(Math.trunc(activeGrade), 1, JINDAN_MAX_GRADE)

  if (def.primaryPointKey && def.pointPerGrade) {
    points.set(def.primaryPointKey, (points.get(def.primaryPointKey) ?? 0) + def.pointPerGrade * g)
  }
  if (def.secondaryPointKey && def.pointPerGrade) {
    points.set(def.secondaryPointKey, (points.get(def.secondaryPointKey) ?? 0) + def.pointPerGrade * g)
  }

  if (!def.primaryStatKey || !def.independentRatioPerGrade) return null
  const layer = new Map<string, number>()
  layer.set(def.primaryStatKey, def.independentRatioPerGrade * g)
  if (def.secondaryStatKey) {
    layer.set(def.secondaryStatKey, def.independentRatioPerGrade * g)
  }
  return layer
}

// ---------- 通用稀有掉落与宗门节点校验 ----------

export const BROKEN_STORAGE_BAG_ITEM_ID = 'item.storage-bag.broken'

export function calculateStorageBagDropChance(level: number, rank: CombatMonsterRank): number {
  const levelFactor = Math.pow(1.05, Math.max(0, level - 1))
  const rankMult = rank === CombatMonsterRank.Elite ? 5.0 : rank === CombatMonsterRank.Boss ? 20.0 : 1.0
  return 0.0003 * levelFactor * rankMult
}

const RESIDENCE_PREFIX = 'node.zongmen.'
const HEX32 = /^[0-9a-fA-F]{32}$/

export function isZongmenResidenceNodeId(nodeId: string | null | undefined): boolean {
  if (!nodeId || !nodeId.startsWith(RESIDENCE_PREFIX)) return false
  return HEX32.test(nodeId.slice(RESIDENCE_PREFIX.length))
}
