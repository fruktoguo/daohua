import { getT } from '../i18n'
import { formatNumber } from './format'
import type { Buff, CombatBuffEntry } from './types'

const WAVE_PERMANENT_THRESHOLD_SECONDS = 900_000

/** 战内与内视共用队列采样锚点；离战时只有回复类状态继续倒计时。 */
export function combatBuffToBuff(entry: CombatBuffEntry, battleElapsedSeconds: number, serverNowUnixMilliseconds: number, freeze = false): Buff {
  const remaining = Math.max(0, entry.expiresAtSeconds - battleElapsedSeconds)
  const isPermanent =
    !Number.isFinite(entry.expiresAtSeconds) ||
    entry.expiresAtSeconds >= WAVE_PERMANENT_THRESHOLD_SECONDS ||
    remaining >= WAVE_PERMANENT_THRESHOLD_SECONDS
  const shouldFreeze = freeze && !entry.effects.some(effect => effect.value !== 0 && (
    effect.channel === 'hpRegen' || effect.channel === 'mpRegen' ||
    effect.channel === 'hpRegenPostRatio' || effect.channel === 'mpRegenPostRatio'))
  return {
    buffId: entry.buffId,
    name: entry.name,
    stacks: entry.stacks,
    expiresAtUnixSeconds: isPermanent ? 1e15 : serverNowUnixMilliseconds / 1000 + remaining,
    frozenRemainingSeconds: !isPermanent && shouldFreeze ? remaining : undefined,
    effects: entry.effects,
    statRatios: entry.statRatios ?? null,
  }
}

/** 战内同名状态优先；仅合并展示项，不再把效果加到已结算的面板上。 */
export function playerDisplayBuffs(buffs: Buff[], combatBuffs: CombatBuffEntry[] | null | undefined,
  elapsed: number, queueServerTimeMs: number, freeze: boolean): Buff[] {
  if (!combatBuffs?.length) return buffs
  const combatIds = new Set(combatBuffs.map(entry => entry.buffId))
  return [
    ...combatBuffs.map(entry => combatBuffToBuff(entry, elapsed, queueServerTimeMs, freeze)),
    ...buffs.filter(buff => !combatIds.has(buff.buffId)),
  ]
}

/**
 * Buff 数值效果通道名（wire `channel` 字符串，与配表键同名；总纲 §7.9.5.3）。
 * 服务端 `BuffEffectRegistry` 的前端镜像；新增通道时两端同步登记。
 */
export type BuffEffectChannel =
  | 'hpRegen'
  | 'mpRegen'
  | 'hpRegenPostRatio'
  | 'mpRegenPostRatio'
  | 'hpRegenPerSecond'
  | 'threatPerSecondMaxHpPoints'
  | 'attackSpeedPoints'
  | 'attackPower'
  | 'accuracy'
  | 'critical'
  | 'damageBonusPoints'
  | 'damageAbsorptionPoints'
  | 'resistancePoints'
  | 'threatPoints'
  | 'evasion'
  | 'evasionPostRatio'
  | 'actionSpeedPoints'
  | 'criticalDamagePoints'
  | 'healingBonusPoints'
  | 'fireSpellDamagePerSecond'
  | 'parryPostRatio'
  | 'decayStacksPerSecond'
  | 'attackPowerPostRatio'
  | 'criticalPostRatio'
  | 'defensePostRatio'
  | 'magicResistancePostRatio'
  | 'basicAttackBonusPoints'
  | 'breakPower'
  | 'damageReflectPoints'
  | 'physicalSpellDamageReductionPoints'
  | 'talismanFormationDamageReductionPoints'
  | 'skillBonusPoints'
  | 'spellAttackPower'
  | 'convertedAttackPower'
  | 'spellAttackPostRatio'
  | 'yehuoBurnPerSecond'
  | 'healingReceivedReductionPoints'
  | 'damageTakenBonusPoints'
  | 'freezeUnitClock'
  | 'maxHpDecayPerSecondRatio'
  | 'maxMpDrainPerSecondRatio'
  | 'basicAttackDamageTakenBonusPoints'
  | 'nextHitDamageBlockRatio'
  | 'nextHitDamageBlockMaxHpRatio'
  | 'delayedFlatHealOnExpire'
  | 'formationEffectPoints'

/** 单条效果载荷：通道 + 每层基础值（resistancePoints 实例型通道为总值）。 */
export interface BuffEffectEntry {
  channel: BuffEffectChannel
  value: number
}

/** 数值展示格式（决定 value 的换算与符号呈现）。 */
export type BuffChannelFormat =
  | 'flat' // +N 固定值
  | 'percentPoint' // Linear 点数 → 正值 +v%、负值双曲软着陆 -|v|/(100+|v|)
  | 'linearSignedPoint' // 速率/威胁线性有符号点数 → signedPercent(v/100)
  | 'percentRaw' // 比率原值 → signedPercent(v)
  | 'softPercentRaw' // 普通数值百分比乘区：正值 +v、负值双曲软着陆 -|v|/(1+|v|)
  | 'absorption' // NonLinear 减伤：正值 +x/(100+x)、负值线性易伤 -|x|%
  | 'resistance' // 正值 1+x/100、负值 -|x|/(100+|x|)
  | 'threatPerSecond' // +x.x%（每秒威胁）
  | 'perSecondRatio' // 每秒百分比（如 -1.0%/秒）
  | 'healingReduction' // NonLinear 受疗削减：x/(100+x) → -p%
  | 'freezeFlag' // 通用时间冻结开关（展示「时间静止」）
  | 'unsignedPercentRaw' // 无符号百分比原值（如 0.8 → 80%，2 → 200%）

/** 通道展示注册表条目：效果行 pill 的全部呈现元数据。 */
export interface BuffChannelDisplay {
  /** 效果行属性名词条键（market.effect.badge* 命名约定）。 */
  labelKey: string
  /** 属性小图标标识。 */
  glyph: string
  /** 正值 / 负值色调。 */
  positiveTone: string
  negativeTone: string
  /** 数值格式。 */
  format: BuffChannelFormat
  /** 展示是否按层数放大（层数承载数值的通道，与服务端结算同口径）。 */
  perStack: boolean
}

/**
 * Buff 效果通道展示注册表（单一真源）：凡引用 Buff 效果的悬浮行、图鉴描述、
 * 战场方块色调与模拟器统计一律经本表渲染，不在消费点逐字段 if-else。
 */
export const BUFF_CHANNELS: Record<BuffEffectChannel, BuffChannelDisplay> = {
  hpRegen: { labelKey: 'market.effect.badgeHpRegen', glyph: 'hp-regen', positiveTone: 'emerald', negativeTone: 'crimson', format: 'flat', perStack: false },
  mpRegen: { labelKey: 'market.effect.badgeMpRegen', glyph: 'mp-regen', positiveTone: 'cyan', negativeTone: 'crimson', format: 'flat', perStack: false },
  hpRegenPostRatio: { labelKey: 'market.effect.badgeHpPostRatio', glyph: 'hp-regen', positiveTone: 'emerald', negativeTone: 'crimson', format: 'percentRaw', perStack: false },
  mpRegenPostRatio: { labelKey: 'market.effect.badgeMpPostRatio', glyph: 'mp-regen', positiveTone: 'cyan', negativeTone: 'crimson', format: 'percentRaw', perStack: false },
  hpRegenPerSecond: { labelKey: 'market.effect.badgeHpRegenPerSecond', glyph: 'hp-regen', positiveTone: 'emerald', negativeTone: 'crimson', format: 'flat', perStack: true },
  threatPerSecondMaxHpPoints: { labelKey: 'market.effect.badgeThreatSec', glyph: 'threat-bonus', positiveTone: 'amber', negativeTone: 'crimson', format: 'threatPerSecond', perStack: false },
  attackSpeedPoints: { labelKey: 'market.effect.badgeAttackSpeed', glyph: 'attack-speed', positiveTone: 'purple', negativeTone: 'crimson', format: 'linearSignedPoint', perStack: true },
  attackPower: { labelKey: 'market.effect.badgeAttackPower', glyph: 'phys-atk', positiveTone: 'gold', negativeTone: 'crimson', format: 'flat', perStack: true },
  accuracy: { labelKey: 'market.effect.badgeAccuracy', glyph: 'accuracy', positiveTone: 'jade', negativeTone: 'crimson', format: 'flat', perStack: true },
  critical: { labelKey: 'market.effect.badgeCritical', glyph: 'crit', positiveTone: 'gold', negativeTone: 'crimson', format: 'flat', perStack: true },
  damageBonusPoints: { labelKey: 'market.effect.badgeDamageBonus', glyph: 'phys-damage', positiveTone: 'gold', negativeTone: 'crimson', format: 'percentPoint', perStack: true },
  damageAbsorptionPoints: { labelKey: 'market.effect.badgeDamageAbsorption', glyph: 'total-damage', positiveTone: 'jade', negativeTone: 'crimson', format: 'absorption', perStack: true },
  resistancePoints: { labelKey: 'market.effect.badgeResistance', glyph: 'foundation', positiveTone: 'jade', negativeTone: 'crimson', format: 'resistance', perStack: false },
  threatPoints: { labelKey: 'market.effect.badgeThreat', glyph: 'threat-bonus', positiveTone: 'amber', negativeTone: 'crimson', format: 'linearSignedPoint', perStack: true },
  evasion: { labelKey: 'market.effect.badgeEvasion', glyph: 'evasion', positiveTone: 'cyan', negativeTone: 'crimson', format: 'flat', perStack: true },
  evasionPostRatio: { labelKey: 'market.effect.badgeEvasionPostRatio', glyph: 'evasion', positiveTone: 'cyan', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  actionSpeedPoints: { labelKey: 'market.effect.badgeActionSpeed', glyph: 'action-speed', positiveTone: 'purple', negativeTone: 'crimson', format: 'linearSignedPoint', perStack: true },
  criticalDamagePoints: { labelKey: 'market.effect.badgeCriticalDamage', glyph: 'crit', positiveTone: 'gold', negativeTone: 'crimson', format: 'percentPoint', perStack: true },
  healingBonusPoints: { labelKey: 'market.effect.badgeHealingBonus', glyph: 'hp-regen', positiveTone: 'emerald', negativeTone: 'crimson', format: 'percentPoint', perStack: true },
  fireSpellDamagePerSecond: { labelKey: 'market.effect.badgeFireDamagePerSecond', glyph: 'element-fire', positiveTone: 'crimson', negativeTone: 'crimson', format: 'flat', perStack: true },
  parryPostRatio: { labelKey: 'market.effect.badgeParry', glyph: 'parry-resolve', positiveTone: 'jade', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  decayStacksPerSecond: { labelKey: 'market.effect.badgeDecayStacksPerSecond', glyph: 'lifespan', positiveTone: 'amber', negativeTone: 'crimson', format: 'flat', perStack: false },
  attackPowerPostRatio: { labelKey: 'market.effect.badgeAttackPower', glyph: 'phys-atk', positiveTone: 'gold', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  criticalPostRatio: { labelKey: 'market.effect.badgeCritical', glyph: 'crit', positiveTone: 'gold', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  defensePostRatio: { labelKey: 'market.effect.badgeDefensePostRatio', glyph: 'armor', positiveTone: 'bronze', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  magicResistancePostRatio: { labelKey: 'market.effect.badgeMagicResistancePostRatio', glyph: 'magic-res', positiveTone: 'violet', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  basicAttackBonusPoints: { labelKey: 'market.effect.badgeBasicAttackBonus', glyph: 'phys-atk', positiveTone: 'gold', negativeTone: 'crimson', format: 'percentPoint', perStack: true },
  breakPower: { labelKey: 'market.effect.badgeBreakPower', glyph: 'parry-break', positiveTone: 'amber', negativeTone: 'crimson', format: 'flat', perStack: true },
  damageReflectPoints: { labelKey: 'market.effect.badgeDamageReflect', glyph: 'armor', positiveTone: 'amber', negativeTone: 'crimson', format: 'percentPoint', perStack: true },
  physicalSpellDamageReductionPoints: { labelKey: 'market.stat.physicalSpellDamageReduction', glyph: 'total-damage', positiveTone: 'cyan', negativeTone: 'crimson', format: 'absorption', perStack: true },
  talismanFormationDamageReductionPoints: { labelKey: 'market.effect.badgeTalismanFormationReduction', glyph: 'total-damage', positiveTone: 'cyan', negativeTone: 'crimson', format: 'absorption', perStack: true },
  skillBonusPoints: { labelKey: 'market.effect.badgeSkillBonus', glyph: 'skill-bonus', positiveTone: 'indigo', negativeTone: 'crimson', format: 'percentPoint', perStack: true },
  spellAttackPower: { labelKey: 'market.effect.badgeSpellAttack', glyph: 'spell-atk', positiveTone: 'violet', negativeTone: 'crimson', format: 'flat', perStack: true },
  convertedAttackPower: { labelKey: 'market.effect.badgeAttackPower', glyph: 'phys-atk', positiveTone: 'gold', negativeTone: 'crimson', format: 'flat', perStack: true },
  spellAttackPostRatio: { labelKey: 'market.effect.badgeSpellAttack', glyph: 'spell-atk', positiveTone: 'violet', negativeTone: 'crimson', format: 'softPercentRaw', perStack: true },
  yehuoBurnPerSecond: { labelKey: 'market.effect.badgeYehuoBurn', glyph: 'element-fire', positiveTone: 'crimson', negativeTone: 'crimson', format: 'perSecondRatio', perStack: true },
  healingReceivedReductionPoints: { labelKey: 'market.effect.badgeHealingReduction', glyph: 'hp-regen', positiveTone: 'crimson', negativeTone: 'emerald', format: 'healingReduction', perStack: true },
  damageTakenBonusPoints: { labelKey: 'market.effect.badgeDamageTakenBonus', glyph: 'total-damage', positiveTone: 'crimson', negativeTone: 'jade', format: 'percentPoint', perStack: true },
  freezeUnitClock: { labelKey: 'market.effect.badgeFreezeUnitClock', glyph: 'lifespan', positiveTone: 'indigo', negativeTone: 'indigo', format: 'freezeFlag', perStack: false },
  maxHpDecayPerSecondRatio: { labelKey: 'market.effect.badgeMaxHpDecay', glyph: 'hp-regen', positiveTone: 'crimson', negativeTone: 'crimson', format: 'perSecondRatio', perStack: false },
  maxMpDrainPerSecondRatio: { labelKey: 'market.effect.badgeMaxMpDrain', glyph: 'mp-regen', positiveTone: 'cyan', negativeTone: 'cyan', format: 'perSecondRatio', perStack: false },
  basicAttackDamageTakenBonusPoints: { labelKey: 'market.effect.badgeBasicAttackTakenBonus', glyph: 'phys-atk', positiveTone: 'crimson', negativeTone: 'jade', format: 'percentPoint', perStack: true },
  nextHitDamageBlockRatio: { labelKey: 'market.effect.badgeNextHitDamageBlock', glyph: 'armor', positiveTone: 'gold', negativeTone: 'crimson', format: 'unsignedPercentRaw', perStack: false },
  nextHitDamageBlockMaxHpRatio: { labelKey: 'market.effect.badgeNextHitDamageBlockCap', glyph: 'max-hp', positiveTone: 'amber', negativeTone: 'crimson', format: 'unsignedPercentRaw', perStack: false },
  formationEffectPoints: { labelKey: 'market.stat.formationEffect', glyph: 'realm', positiveTone: 'gold', negativeTone: 'crimson', format: 'linearSignedPoint', perStack: false },
  delayedFlatHealOnExpire: { labelKey: 'market.effect.badgeDelayedFlatHeal', glyph: 'hp-regen', positiveTone: 'emerald', negativeTone: 'crimson', format: 'flat', perStack: false },
}

/** wire 通道名 → 是否已登记（未登记通道不参与展示渲染）。 */
export function isBuffEffectChannel(channel: string): channel is BuffEffectChannel {
  return Object.prototype.hasOwnProperty.call(BUFF_CHANNELS, channel)
}

/** 以正数 value > 0 表示负面减益强度的效果通道集合（燃烧、业火、减疗、易伤、时间冻结、天象扣血/抽蓝）。 */
export const POSITIVE_VALUE_DEBUFF_CHANNELS: ReadonlySet<string> = new Set<BuffEffectChannel>([
  'fireSpellDamagePerSecond',
  'yehuoBurnPerSecond',
  'healingReceivedReductionPoints',
  'damageTakenBonusPoints',
  'freezeUnitClock',
  'maxHpDecayPerSecondRatio',
  'maxMpDrainPerSecondRatio',
  'basicAttackDamageTakenBonusPoints',
])

/** 判定单条 Buff 数值效果是否属于负面减益（Debuff）方向。 */
export function isHarmfulBuffEffect(effect: { channel: string; value: number }): boolean {
  if (effect.value < 0 && effect.channel !== 'threatPoints') return true
  return effect.value > 0 && POSITIVE_VALUE_DEBUFF_CHANNELS.has(effect.channel)
}

function signedPercent(value: number): string {
  const percent = +(value * 100).toFixed(1)
  return `${percent > 0 ? '+' : ''}${percent}%`
}

/**
 * 按通道格式化展示数值（层数承载数值先乘层数；isPerStack 的规格悬浮在单层时附「/层」后缀）。
 */
export function formatBuffChannelValue(
  info: BuffChannelDisplay,
  value: number,
  stacks: number,
  isPerStack = false,
): string {
  const scaled = info.perStack ? value * stacks : value
  const perStackSuffix = isPerStack && stacks <= 1 ? getT()('market.effect.perStackSuffix') : ''
  switch (info.format) {
    case 'flat':
      return `${scaled > 0 ? '+' : ''}${formatNumber(scaled)}${perStackSuffix}`
    case 'percentPoint': {
      const ratio = scaled >= 0 ? scaled / 100 : -Math.abs(scaled) / (100 + Math.abs(scaled))
      return `${signedPercent(ratio)}${perStackSuffix}`
    }
    case 'linearSignedPoint':
      return `${signedPercent(scaled / 100)}${perStackSuffix}`
    case 'percentRaw':
      return signedPercent(scaled)
    case 'softPercentRaw': {
      const ratio = scaled >= 0 ? scaled : -Math.abs(scaled) / (1 + Math.abs(scaled))
      return `${signedPercent(ratio)}${perStackSuffix}`
    }
    case 'absorption': {
      const percent = scaled >= 0
        ? +(scaled / (100 + scaled) * 100).toFixed(1)
        : +Math.abs(scaled).toFixed(1)
      return `${scaled > 0 ? '+' : '-'}${percent}%${perStackSuffix}`
    }
    case 'resistance': {
      const ratio = value >= 0 ? value / 100 : -Math.abs(value) / (100 + Math.abs(value))
      return signedPercent(ratio)
    }
    case 'threatPerSecond':
      return `+${(value / 100).toFixed(1)}%`
    case 'perSecondRatio': {
      const pct = +(scaled * 100).toFixed(1)
      return `${pct}%/s${perStackSuffix}`
    }
    case 'healingReduction': {
      const pct = scaled >= 0
        ? +(scaled / (100 + scaled) * 100).toFixed(1)
        : +Math.abs(scaled).toFixed(1)
      return `${scaled >= 0 ? '-' : '+'}${pct}%${perStackSuffix}`
    }
    case 'freezeFlag':
      return getT()('market.effect.freezeClockActive')
    case 'unsignedPercentRaw':
      return `${+(scaled * 100).toFixed(1)}%`
  }
}

/**
 * 配表功法 Buff 规格（平铺字段，catalog 原样透传）→ 效果载荷；按成长规则缩放
 * （GrowsWithLevel 通道乘 growth，双抗破防比率豁免——与服务端 BuffEffectParser 同式）。
 */
export function specToBuffEffects(
  spec: object,
  growth: number,
): BuffEffectEntry[] {
  const noGrowth = (spec as { noLevelGrowth?: boolean }).noLevelGrowth === true
  const effects: BuffEffectEntry[] = []
  for (const [key, raw] of Object.entries(spec)) {
    if (raw === undefined || raw === 0 || !isBuffEffectChannel(key)) continue
    // 双抗破防、终乘闪避/化解/攻暴/双抗后段乘区、每秒减层及显式 noLevelGrowth 豁免等级成长（与服务端同式）。
    const value =
      noGrowth ||
      key === 'resistancePoints' ||
      key === 'evasionPostRatio' ||
      key === 'parryPostRatio' ||
      key === 'decayStacksPerSecond' ||
      key === 'attackPowerPostRatio' ||
      key === 'criticalPostRatio' ||
      key === 'defensePostRatio' ||
      key === 'magicResistancePostRatio' ||
      key === 'basicAttackBonusPoints' ||
      key === 'breakPower' ||
      key === 'damageReflectPoints' ||
      key === 'physicalSpellDamageReductionPoints' ||
      key === 'talismanFormationDamageReductionPoints' ||
      key === 'skillBonusPoints' ||
      key === 'spellAttackPower' ||
      key === 'convertedAttackPower' ||
      key === 'spellAttackPostRatio' ||
      key === 'yehuoBurnPerSecond' ||
      key === 'healingReceivedReductionPoints' ||
      key === 'damageTakenBonusPoints' ||
      key === 'freezeUnitClock' ||
      key === 'maxHpDecayPerSecondRatio' ||
      key === 'maxMpDrainPerSecondRatio' ||
      key === 'basicAttackDamageTakenBonusPoints' ||
      key === 'nextHitDamageBlockRatio' ||
      key === 'nextHitDamageBlockMaxHpRatio' ||
      key === 'formationEffectPoints' ||
      key === 'delayedFlatHealOnExpire'
        ? raw
        : raw * growth
    effects.push({ channel: key, value })
  }
  return effects
}
