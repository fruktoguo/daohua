import type { CombatAbilityDefinition, CombatTrigger } from './types'
import { getT, useI18nStore } from '../i18n'
import { attackConversionPresentation } from './combatAbilityRules'
import {
  isExternalLocaleActive,
  localeComma,
  localeListSep,
  localeParens,
  localePeriod,
  localeSemicolon,
  resolveLocalizedEntityName,
  stripPerCasterBuffSuffix,
} from './entityNames.ts'
import {
  CHINESE_SECTION_UNITS,
  formatChineseSplitNumber,
  formatUnitNumber,
  parseNumericParts,
  type FormatChineseSplitOptions,
  type FormatUnitOptions,
  type ParsedNumericParts,
} from './unitNumberFormat'

export {
  CHINESE_SECTION_UNITS,
  formatChineseSplitNumber,
  formatUnitNumber,
  parseNumericParts,
  type FormatChineseSplitOptions,
  type FormatUnitOptions,
  type ParsedNumericParts,
}

/**
 * 功法加成属性条目结构（对齐装备复合加成展示风格）
 */
export interface AbilityBonusStat {
  key: string
  label: string
  tone: string
  value: string
}

/**
 * 技能效果浮动提示内容结构
 */
export interface EffectTooltipContent {
  /** 提示标题（如技能名称） */
  title: string
  badge?: string
  /** 技能详细描述（包含招式意境与效果叙述主句） */
  description: string
  /** 详细属性条目列表（每行一个描述） */
  lines: readonly string[]
  /** 复合加成属性条目（走装备 PillBonusLabel 同款展示风格） */
  bonuses?: readonly AbilityBonusStat[]
  /** 六维雷达图乘率字典（内功心法专用） */
  radarMultipliers?: Partial<Record<string, number>>
  /** 六维雷达图当前等级效率乘率（内功心法专用） */
  radarEfficiency?: number
}

/**
 * 伤害构成百分比（不带正负号，如 "60%"、"61.8%"）
 */
function abilityRatioPercent(ratio: number): string {
  return `${+((ratio * 100).toFixed(1))}%`
}

const TARGET_KEY_ALIASES: Record<string, string> = {
  allEnemies: 'all-enemies',
  allAllies: 'all-allies',
  lowestHitpointsAlly: 'lowest-hp-ally',
  randomAllUnits: 'random-all-units',
}

/**
 * 功法施法目标枚举（支持 camelCase 与 wire kebab-case）解析为本地化显示名称，
 * 供 describeAbility 主描述与 EffectTooltip 变招副卡共享。
 */
export function resolveAbilityTargetLabel(rawTargetType = 'enemy', maxTargets?: number): string {
  const t = getT()
  const normalizedTargetKey = TARGET_KEY_ALIASES[rawTargetType] ?? rawTargetType
  if (normalizedTargetKey === 'all-enemies' && maxTargets && maxTargets > 0) {
    return t('game.abilityTarget.upToEnemies', { n: formatNumber(maxTargets) })
  }
  return t(`game.abilityTarget.${normalizedTargetKey}`)
}

/**
 * 功法被动属性展示标签单一来源：describeAbility 与 EffectTooltip 的被动词条行共用，
 * 新增属性时只需在此补一个 case 与对应词条，避免两处文案漂移。
 */
export function abilityPassiveStatLabel(stat: string): string {
  const t = getT()
  switch (stat) {
    case 'totalDamageBonusPoints': return t('game.abilityStat.totalDamageBonusPoints')
    case 'basicAttackBonusPoints': return t('game.abilityStat.basicAttackBonusPoints')
    case 'skillBonusPoints': return t('game.abilityStat.skillBonusPoints')
    case 'physicalDamageBonusPoints': return t('game.abilityStat.physicalDamageBonusPoints')
    case 'spellDamageBonusPoints': return t('game.abilityStat.spellDamageBonusPoints')
    case 'physicalDamageReductionPoints': return t('game.abilityStat.physicalDamageReductionPoints')
    case 'spellDamageReductionPoints': return t('game.abilityStat.spellDamageReductionPoints')
    case 'talismanFormationDamageReductionPoints': return t('game.abilityStat.talismanFormationDamageReductionPoints')
    case 'actionSpeedPoints': return t('game.abilityStat.actionSpeedPoints')
    case 'attackSpeedPoints': return t('game.abilityStat.attackSpeedPoints')
    case 'criticalDamageBonusPoints': return t('game.abilityStat.criticalDamageBonusPoints')
    case 'threatBonusPoints': return t('game.abilityStat.threatBonusPoints')
    case 'healingBonusPoints': return t('game.abilityStat.healingBonusPoints')
    case 'damageAbsorptionPoints': return t('game.abilityStat.damageAbsorptionPoints')
    case 'damageReflectPoints': return t('game.abilityStat.damageReflectPoints')
    case 'talismanDamageBonusPoints': return t('game.abilityStat.talismanDamageBonusPoints')
    case 'formationDamageBonusPoints': return t('game.abilityStat.formationDamageBonusPoints')
    case 'cooldownReductionPoints': return t('game.abilityStat.cooldownReductionPoints')
    case 'cultivationExpBonusPoints': return t('game.abilityStat.cultivationExpBonusPoints')
    case 'combatExpBonusPoints': return t('game.abilityStat.combatExpBonusPoints')
    default: return stat
  }
}

/**
 * 根据功法技能定义与当前等级，生成用于 Tooltip 展示的结构化说明数据：
 * 主描述 = 配表韵文 + 完整效果叙述句（参照英雄联盟技能说明：全部机制融在一段
 * 连贯文本里，数值以 [[ ]] 胶囊内嵌高亮，而非拆散成配置项式的标签行）；
 * 词条行 = 等级、冷却、吟唱、灵力消耗等资源元数据。
 * @param ability 技能定义
 * @param level 当前技能等级
 * @returns Tooltip 数据结构
 */
export function describeAbility(ability: CombatAbilityDefinition, level: number): EffectTooltipContent {
  const t = getT()
  const normalizedLevel = Math.max(1, level)
  const levelOffset = normalizedLevel - 1
  const localizedTitle = ability.abilityId
    ? resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name)
    : ability.name
  const rawDescKey = ability.abilityId ? `game.ability.${ability.abilityId}.description` : ''
  const translatedFlavor = rawDescKey ? t(rawDescKey) : ''
  const localizedFlavor = isExternalLocaleActive() && translatedFlavor && translatedFlavor !== rawDescKey
    ? translatedFlavor
    : ability.description
  if (ability.discipline === 'internal') {
    const lines = [
      t('game.abilityDesc.level', { n: normalizedLevel }),
    ]

    const bonuses: AbilityBonusStat[] = []

    if (ability.cultivationExpBonusPoints) {
      const val = ability.cultivationExpBonusPoints
      bonuses.push({
        key: 'cultivationExpBonusPoints',
        label: abilityPassiveStatLabel('cultivationExpBonusPoints'),
        tone: val >= 0 ? 'gold' : 'amber',
        value: `${val > 0 ? '+' : ''}${val}%`,
      })
    }

    if (ability.passive) {
      const passiveEffPerLevel = ability.passiveEfficiencyPerLevel ?? 0.05
      const passiveScale = Math.max(0, 1.0 + passiveEffPerLevel * levelOffset)
      const statTones: Record<string, string> = {
        totalDamageBonusPoints: 'gold',
        basicAttackBonusPoints: 'crimson',
        skillBonusPoints: 'indigo',
        physicalDamageBonusPoints: 'crimson',
        spellDamageBonusPoints: 'indigo',
        physicalDamageReductionPoints: 'emerald',
        spellDamageReductionPoints: 'violet',
        talismanFormationDamageReductionPoints: 'emerald',
        actionSpeedPoints: 'teal',
        attackSpeedPoints: 'teal',
        criticalDamageBonusPoints: 'gold',
        threatBonusPoints: 'crimson',
        healingBonusPoints: 'violet',
        damageAbsorptionPoints: 'emerald',
        damageReflectPoints: 'crimson',
        talismanDamageBonusPoints: 'amber',
        formationDamageBonusPoints: 'indigo',
        cooldownReductionPoints: 'teal',
        cultivationExpBonusPoints: 'gold',
        combatExpBonusPoints: 'amber',
      }
      for (const [stat, baseVal] of Object.entries(ability.passive)) {
        if (typeof baseVal === 'number' && baseVal !== 0) {
          const scaledVal = Math.round(baseVal * passiveScale * 100) / 100
          const isPoints = stat.endsWith('Points')
          bonuses.push({
            key: stat,
            label: abilityPassiveStatLabel(stat),
            tone: statTones[stat] ?? 'default',
            value: `${scaledVal > 0 ? '+' : ''}${scaledVal}${isPoints ? '%' : ''}`,
          })
        }
      }
    }

    // 六维属性随等级线性放大（eff = 1.0 + effPerLevel * levelOffset），数据载入 radarMultipliers 供雷达图组件渲染
    const effPerLevel = ability.rootExpEfficiencyPerLevel ?? 0.02
    const eff = Math.max(0, 1.0 + effPerLevel * levelOffset)

    // 内功核心机制说明：六维经验按倍率独立灌注（非均分）。
    // 展示值为当前参悟等级下的实际倍率（配表倍率 × eff），与服务端 share_i = experience × mult_i × eff 同式。
    // 六维顺序与玩家向名称对齐内视面板权威口径（insight.root.*）：体/脉/骨/力/识/身。
    // 配表键 attack 对应内视「力道」（insight.root.strength）。
    const DIM_ORDER = ['stamina', 'meridians', 'bone', 'attack', 'consciousness', 'agility'] as const
    const DIM_INSIGHT_KEY: Record<string, string> = {
      stamina: 'stamina', meridians: 'meridians', bone: 'bone',
      attack: 'strength', consciousness: 'consciousness', agility: 'agility',
    }
    const mults = ability.rootExpMultipliers ?? {}
    const formatMult = (value: number) => {
      const rounded = Math.round(value * 100) / 100
      return `${+rounded.toFixed(2)}`
    }
    const explicitDims: string[] = []
    let restCount = 0
    for (const dim of DIM_ORDER) {
      const base = mults[dim]
      if (base === undefined) {
        restCount++
        continue
      }
      const dimLabel = t(`insight.root.${DIM_INSIGHT_KEY[dim]}.name`)
      const actualMult = base * eff
      explicitDims.push(base === 0
        ? `[[${dimLabel} ${t('game.abilityDesc.internalExpZero')}]]`
        : `[[${dimLabel} ×${formatMult(actualMult)}]]`)
    }
    const allExplicit = restCount === 0
    const uniform = explicitDims.length === DIM_ORDER.length
      && DIM_ORDER.every(dim => mults[dim] === mults[DIM_ORDER[0]] && mults[dim] !== 0)
    let dimClause: string
    if (uniform) {
      dimClause = t('game.abilityDesc.internalExpUniform', { mult: formatMult((mults[DIM_ORDER[0]] ?? 1) * eff) })
    } else {
      const parts = [...explicitDims]
      if (!allExplicit) parts.push(t('game.abilityDesc.internalExpRest', { mult: formatMult(eff) }))
      dimClause = parts.join(localeListSep())
    }
    const mechanismSentence = `${t('game.abilityDesc.internalExpInfuse', { dims: dimClause })}${localeSemicolon()}${t('game.abilityDesc.internalExpPerLevel', { pct: +((effPerLevel * 100).toFixed(1)) })}${localePeriod()}`
    const internalDescription = localizedFlavor
      ? `${localizedFlavor}\n${mechanismSentence}`
      : mechanismSentence

    return {
      title: localizedTitle,
      badge: t('app.abilitiesPanel.slotInternalBadge'),
      description: internalDescription,
      lines,
      bonuses,
      radarMultipliers: ability.rootExpMultipliers,
      radarEfficiency: eff,
    }
  }

  // 等级成长与服务端 CastSkill 同式：全部数值项每级 +2.0% 线性成长。
  const levelGrowth = 1 + levelOffset * 0.02
  const damageRatio = (ability.damageRatio ?? 0) * levelGrowth
  const maxHpDamageRatio = (ability.maxHpDamageRatio ?? 0) * levelGrowth
  const shieldDamageRatio = (ability.shieldDamageRatio ?? 0) * levelGrowth
  const flatDamage = (ability.flatDamage ?? 0) * levelGrowth
  const healingRatio = (ability.healingRatio ?? 0) * levelGrowth
  const flatHealing = (ability.flatHealing ?? 0) * levelGrowth
  const shieldMaxHpRatio = (ability.shieldMaxHpRatio ?? 0) * levelGrowth
  // wire 上 targetType 已是 kebab 规范化词（enemy/all-enemies/self/all-allies/lowest-hp-ally），同时兼容原始配表 camelCase。
  const target = resolveAbilityTargetLabel(ability.targetType ?? 'enemy', ability.maxTargets)
  const categoryLabel = t(`combat.encounter.damageCategory.${ability.category}`)
  const elementWord = ability.element && ability.element !== 'none'
    ? t(`game.abilityDesc.elementWord.${ability.element}`)
    : ''
  const damageKind = elementWord
    ? t('game.abilityDesc.damageKindElement', { element: elementWord, category: categoryLabel })
    : t('game.abilityDesc.damageKindPlain', { category: categoryLabel })

  // 伤害/治疗构成表达式：嵌入叙述句，[[ ]] 由 ValueText 渲染为整组胶囊，
  // 标明所吃攻击属性（术法吃术法攻击、物理吃物理攻击），与服务端结算一致。
  const attackStat = t(`game.abilityDesc.attackStat.${ability.category === 'spell' ? 'spell' : 'physical'}`)
  const composition = (ratio: number, flat: number, extraMaxHpRatio = 0, extraShieldRatio = 0) => {
    const parts: string[] = []
    if (ratio !== 0) parts.push(`[[${abilityRatioPercent(ratio)}${attackStat}]]`)
    if (extraMaxHpRatio !== 0) {
      const prefix = parts.length > 0 ? '+' : ''
      parts.push(`[[${prefix}${abilityRatioPercent(extraMaxHpRatio)}${t('game.abilityDesc.maxHpStat')}]]`)
    }
    if (extraShieldRatio !== 0) {
      const prefix = parts.length > 0 ? '+' : ''
      parts.push(`[[${prefix}${abilityRatioPercent(extraShieldRatio)}${t('game.abilityDesc.consumedShieldStat')}]]`)
    }
    if (flat !== 0) parts.push(`[[+${formatNumber(flat)}]]`)
    return parts.length > 0 ? `${parts.join(' ')} ` : ''
  }
  const damageExpr = composition(damageRatio, flatDamage, maxHpDamageRatio, shieldDamageRatio)
  const healExpr = composition(healingRatio, flatHealing)

  // 效果叙述主句：按效果类型一次性写清目标、数值与伤害类别。
  const hitCount = ability.hitCount ?? 0
  const healing = ability.effectType === 'heal'
  // 支援类数值同样吃 levelGrowth：固定威胁与 Buff 点数项均按每级 +2% 放大；
  // 有层数派生的 Buff 例外——等级成长折入层数，每层效果量保持配置基础值。
  const threatGain = (ability.threatGain ?? 0) * levelGrowth
  const threatPoints = (ability.threatPoints ?? 0) * levelGrowth
  const buff = ability.buff
  const buffSpecs = ability.buffs && ability.buffs.length > 0 ? ability.buffs : buff ? [buff] : []
  const onHitSpecs = ability.onHitBuffs && ability.onHitBuffs.length > 0
    ? ability.onHitBuffs
    : ability.onHitBuff
    ? [ability.onHitBuff]
    : []
  const selfSpecs = ability.selfBuffs && ability.selfBuffs.length > 0
    ? ability.selfBuffs
    : ability.selfBuff
    ? [ability.selfBuff]
    : []

  /**
   * 层数派生构成：与服务端优先级一致（已损气血 > 法攻百分比 > 双抗百分比 > 固定初始层数）。
   * 未标 noLevelGrowth 时等级成长放大百分比/最终层数，不改变每层效果量；展示值随技能等级即时变化。
   */
  const stackComposition = (spec: NonNullable<typeof ability.buff>): string | null => {
    const effGrowth = spec.noLevelGrowth ? 1 : levelGrowth
    const base = spec.baseStacks ?? 1
    const missingPerStack = spec.missingHitpointsPerStack ?? 0
    if (missingPerStack > 0) {
      const effective = +(missingPerStack / effGrowth).toFixed(1)
      return t('game.abilityDesc.buffStackMissingComposition', { n: formatNumber(effective) })
    }
    const spellStackPercent = spec.spellAttackStackPercent ?? 0
    if (spellStackPercent > 0) {
      const scaledRatio = abilityRatioPercent(spellStackPercent * effGrowth)
      if (base !== 1) {
        return t('game.abilityDesc.buffStackFormulaPair', {
          ratio: scaledRatio,
          stat: t('game.abilityDesc.attackStat.spell'),
          base: formatNumber(base),
        })
      }
      return t('game.abilityDesc.buffStackSpellFormula', {
        ratio: scaledRatio,
      })
    }
    const resistancePerStack = spec.resistancePerStack ?? 0
    if (resistancePerStack > 0) {
      return t('game.abilityDesc.buffStackResistanceComposition', {
        ratio: abilityRatioPercent((spec.resistanceStackRatio ?? 1) * effGrowth),
      })
    }
    if (spec.baseStacks !== undefined) {
      const scaledBase = spec.noLevelGrowth ? base : Math.ceil(base * effGrowth - 1e-9)
      return t('game.abilityDesc.buffStackFixed', { n: formatNumber(scaledBase) })
    }
    return null
  }

  const buffLabel = (spec: NonNullable<typeof ability.buff>, index: number, totalCount: number): string => {
    const localizedName = spec.buffId
      ? resolveLocalizedEntityName(t, 'buff', spec.buffId, spec.name)
      : spec.name
    return `[[${localizedName || (totalCount === 1 ? t('game.abilityAside.buffTitle') : t('game.abilityAside.buffFallback', { index: index + 1 }))}]]`
  }

  /** 统一施加句：支持指定施加对象、单/多 Buff 展开、层数构成与最大持续时间。
   *  层数构成统一以「Buff 名（构成）」后置括号表达，避免前置胶囊碎片切断阅读流。 */
  const formatBuffSpecsClause = (
    specs: NonNullable<typeof ability.buff>[],
    targetLabel: string,
    templateKeys: { single: string; simple: string; multi: string }
  ): string => {
    let body: string
    if (specs.length === 1) {
      const spec = specs[0]
      const composition = stackComposition(spec)
      body = composition
        ? t(templateKeys.single, {
          target: targetLabel,
          composition,
          buff: buffLabel(spec, 0, 1),
        })
        : t(templateKeys.simple, { target: targetLabel, buff: buffLabel(spec, 0, 1) })
    } else {
      const tokens = specs.map((spec, index) => {
        const composition = stackComposition(spec)
        const label = buffLabel(spec, index, specs.length)
        return composition ? `${label}${localeParens(composition)}` : label
      })
      body = t(templateKeys.multi, {
        target: targetLabel,
        buffs: tokens.join(localeListSep()),
      })
    }
    const maxDuration = Math.max(0, ...specs.map(spec => spec.durationSeconds ?? 0))
    return maxDuration > 0
      ? `${body}${localeComma()}${t('game.abilityDesc.buffDuration', { n: formatNumber(maxDuration) })}`
      : body
  }

  const buffApplicationClause = (): string =>
    formatBuffSpecsClause(buffSpecs, target, {
      single: 'game.abilityDesc.buffApplySingle',
      simple: 'game.abilityDesc.buffApplySimple',
      multi: 'game.abilityDesc.buffApplyMulti',
    })

  const hasRanhunAttach = (ability.ranhunBaseStacks ?? 0) > 0 || (ability.ranhunSpellAttackRatio ?? 0) > 0
  const buildRanhunComp = () =>
    t('game.abilityDesc.buffStackFormulaPair', {
      ratio: abilityRatioPercent((ability.ranhunSpellAttackRatio ?? 0) * levelGrowth),
      stat: t('game.abilityDesc.attackStat.spell'),
      base: formatNumber((ability.ranhunBaseStacks ?? 0) * levelGrowth),
    })

  const clauses: string[] = []
  const conversion = attackConversionPresentation(ability.attackConversion, normalizedLevel)
  let ranhunHandledAsPrimary = false
  if (ability.abilityId === 'ability.guilanyin') {
    clauses.push(t('game.abilityDesc.guilanyin', { n: abilityRatioPercent(2.4 * levelGrowth) }))
  } else if (ability.abilityId === 'ability.zhaoyingya') {
    clauses.push(t('game.abilityDesc.zhaoyingya'))
  } else if (ability.abilityId === 'ability.huanchaojia') {
    clauses.push(t('game.abilityDesc.huanchaojia'))
  } else if (ability.abilityId === 'ability.wanjianguizong') {
    clauses.push(t('game.abilityDesc.wanjianguizong', { expr: damageExpr, damageKind }))
  } else if (conversion) {
    clauses.push(t('game.abilityDesc.attackConversion', {
      stacks: conversion.buff.stacks,
      pct: conversion.percent,
      from: t(`game.abilityDesc.attackStat.${conversion.from}`),
      to: t(`game.abilityDesc.attackStat.${conversion.to}`),
      duration: conversion.buff.durationSeconds,
    }))
  } else if (healing) {
    clauses.push(t('game.abilityDesc.effectHeal', { target, expr: healExpr }))
  } else if (damageExpr) {
    clauses.push(hitCount > 1
      ? t('game.abilityDesc.effectMultiHit', { target, count: hitCount, expr: damageExpr, damageKind })
      : ability.consumeAllShield
      ? t('game.abilityDesc.effectConsumeShieldDamage', { target, expr: damageExpr, damageKind })
      : t('game.abilityDesc.effectDamage', { target, expr: damageExpr, damageKind }))
  } else if (shieldMaxHpRatio > 0) {
    clauses.push(t('game.abilityDesc.effectShieldMaxHp', { ratio: abilityRatioPercent(shieldMaxHpRatio) }))
    if (buffSpecs.length > 0 && !ability.devourBuffId) {
      clauses.push(buffApplicationClause())
    }
  } else if (hasRanhunAttach) {
    clauses.push(
      `${t('game.abilityDesc.buffApplySingle', {
        target,
        composition: buildRanhunComp(),
        buff: `[[${t('combat.trigger.buff.ranhun')}]]`,
      })}${localeComma()}${t('game.abilityDesc.buffDuration', { n: '5' })}`
    )
    ranhunHandledAsPrimary = true
  } else if (threatGain > 0 || threatPoints > 0) {
    let clause = threatGain > 0
      ? t('game.abilityDesc.effectThreatGain', { n: formatNumber(threatGain) })
      : ''
    if (threatPoints > 0) {
      const ratio = t('game.abilityDesc.threatRatioClause', { n: abilityRatioPercent(threatPoints / 100) })
      clause = clause ? `${clause}${localeComma()}${ratio}` : ratio
    }
    if (buffSpecs.length > 0 && !ability.devourBuffId) {
      const apply = buffApplicationClause()
      clause = clause ? `${clause}${localeComma()}${apply}` : apply
    }
    clauses.push(clause || t('game.abilityDesc.effectThreat'))
  } else if (ability.devourBuffId) {
    // 吞噬转化技能无前置无条件施加，统一由下方 devourClause 呈现吞噬与层数覆盖语义。
  } else if (buffSpecs.length > 0) {
    clauses.push(buffApplicationClause())
  } else {
    clauses.push(t('game.abilityDesc.effectBuff', { target }))
  }
  // 机制附加子句：引导受击叠层、消耗层数增伤、连击中止条件与击杀连锁与主句连成同一段，不另起配置行。
  const channelingBuffs = ability.channelingAttackedBuffs && ability.channelingAttackedBuffs.length > 0
    ? ability.channelingAttackedBuffs
    : ability.channelingAttackedBuff
      ? [ability.channelingAttackedBuff]
      : []
  for (const chanBuff of channelingBuffs) {
    const chanLabel = buffLabel(chanBuff, 0, 1)
    clauses.push(t('game.abilityDesc.channelingAttackedBuffClause', {
      buff: chanLabel,
      n: formatNumber(chanBuff.durationSeconds ?? 5),
    }))
  }
  if ((ability.consumeBuffExtraDamagePerStack ?? 0) > 0 && ability.consumeBuffId) {
    const matchedChanBuff = channelingBuffs.find(spec => spec.buffId === ability.consumeBuffId)
    const cName = matchedChanBuff?.name
      ? resolveLocalizedEntityName(t, 'buff', ability.consumeBuffId, matchedChanBuff.name)
      : resolveTriggerBuffName(ability.consumeBuffId)
    clauses.push(t('game.abilityDesc.consumeBuffExtraDamageClause', {
      buff: `[[${cName}]]`,
      ratio: abilityRatioPercent(ability.consumeBuffExtraDamagePerStack!),
    }))
  }
  if (hitCount > 1) {
    clauses.push(t('game.abilityDesc.multiHitEnd'))
  }
  const chainCount = ability.chainOnKillCount ?? 0
  if (chainCount > 0) {
    clauses.push(t('game.abilityDesc.chainOnKill', { n: formatNumber(chainCount) }))
  }
  if (ability.friendlyDamageRatio !== undefined && ability.friendlyDamageRatio > 0) {
    clauses.push(t('game.abilityDesc.friendlyDamageClause', { ratio: abilityRatioPercent(ability.friendlyDamageRatio) }))
  }
  if (ability.devourBuffId) {
    const devourGrowth = formatNumber(+(((ability.devourStackRatio ?? 1) * levelGrowth) * 100).toFixed(1))
    let devourText = t('game.abilityDesc.devourClause', {
      buff: `[[${resolveTriggerBuffName(ability.devourBuffId)}]]`,
      ratio: `[[${devourGrowth}%]]`,
      self: buffSpecs.length > 0 ? buffLabel(buffSpecs[0], 0, 1) : t('game.abilityTarget.self'),
    })
    const devourDuration = buffSpecs[0]?.durationSeconds ?? 0
    if (devourDuration > 0) {
      devourText = `${devourText}${localeComma()}${t('game.abilityDesc.buffDuration', { n: formatNumber(devourDuration) })}`
    }
    clauses.push(devourText)
  }
  if (ability.yixingMorphName) {
    const morphKey = `game.ability.${ability.abilityId}.morphName`
    const translatedMorph = t(morphKey)
    const morphTitle = translatedMorph !== morphKey ? translatedMorph : ability.yixingMorphName
    clauses.push(t('game.abilityDesc.yixingMorphClause', {
      name: `[[${morphTitle}]]`,
    }))
  }
  if (hasRanhunAttach && !ranhunHandledAsPrimary) {
    const ranhunApply = t('game.abilityDesc.ranhunApplyClause', {
      composition: buildRanhunComp(),
      buff: `[[${t('combat.trigger.buff.ranhun')}]]`,
    })
    clauses.push(`${ranhunApply}${localeComma()}${t('game.abilityDesc.buffDuration', { n: '5' })}`)
  }
  if (onHitSpecs.length > 0) {
    clauses.push(formatBuffSpecsClause(onHitSpecs, t('game.abilityDesc.hitTargetRef'), {
      single: 'game.abilityDesc.onHitBuffSingle',
      simple: 'game.abilityDesc.onHitBuffSimple',
      multi: 'game.abilityDesc.onHitBuffMulti',
    }))
  }
  if (selfSpecs.length > 0) {
    const conditionalSpecs = selfSpecs.filter(s => s.skipIfHasYixing)
    const unconditionalSpecs = selfSpecs.filter(s => !s.skipIfHasYixing)
    if (unconditionalSpecs.length > 0) {
      clauses.push(formatBuffSpecsClause(unconditionalSpecs, t('game.abilityTarget.self'), {
        single: 'game.abilityDesc.selfBuffSingle',
        simple: 'game.abilityDesc.selfBuffSimple',
        multi: 'game.abilityDesc.selfBuffMulti',
      }))
    }
    for (const condSpec of conditionalSpecs) {
      const condDuration = condSpec.durationSeconds ?? 0
      const baseCond = t('game.abilityDesc.selfBuffIfNoYixing', {
        buff: buffLabel(condSpec, 0, 1),
      })
      clauses.push(condDuration > 0
        ? `${baseCond}${localeComma()}${t('game.abilityDesc.buffDuration', { n: formatNumber(condDuration) })}`
        : baseCond)
    }
  }
  if (ability.resetCooldownOnYixingKill) {
    clauses.push(t('game.abilityDesc.resetCooldownOnYixingKillClause'))
  }
  switch (ability.abilityId) {
    case 'ability.jieliuzhan': clauses.push(t('game.abilityDesc.jieliuzhan')); break
    case 'ability.lipihuashan': clauses.push(t('game.abilityDesc.lipihuashan')); break
    case 'ability.weihaijue': clauses.push(t('game.abilityDesc.weihaijue')); break
    case 'ability.sanhua': clauses.push(t('game.abilityDesc.sanhua')); break
    case 'ability.chenbeizhang': clauses.push(t('game.abilityDesc.chenbeizhang', { n: abilityRatioPercent(1.2 * levelGrowth) })); break
    case 'ability.zhuyingjue': clauses.push(t('game.abilityDesc.zhuyingjue')); break
    case 'ability.tunri': clauses.push(t('game.abilityDesc.tunri', { n: abilityRatioPercent(levelGrowth) })); break
  }
  const effectSentence = `${clauses.join(localeSemicolon())}${localePeriod()}`
  const description = localizedFlavor ? `${localizedFlavor}\n${effectSentence}` : effectSentence

  // 主卡片只保留四项基础战斗消耗与冷却行；涉及 Buff 的详细数值加成与机制统一由独立 Buff 副窗展示。
  const costLine = ability.abilityId === 'ability.tunri' ? t('game.abilityDesc.tunriCost')
    : (ability.hpCostMaxHpRatio ?? 0) > 0 && (ability.manaCost ?? 0) <= 0
    ? t('game.abilityDesc.hpCostMaxHp', { n: abilityRatioPercent(ability.hpCostMaxHpRatio!) })
    : t('game.abilityDesc.manaCost', { n: formatNumber(ability.manaCost ?? 0) })
  const lines = [
    t('game.abilityDesc.level', { n: normalizedLevel }),
    // 配表字段可缺省，服务端按 0 处理，前端同口径。
    (ability.cooldownMilliseconds ?? 0) > 0
      ? t('game.abilityDesc.cooldownTime', { n: ((ability.cooldownMilliseconds ?? 0) / 1000).toFixed(1) })
      : t('game.abilityDesc.cooldownNone'),
    ability.channel
      ? t('game.abilityDesc.channelTime', {
        n: (((ability.castMilliseconds ?? 0) * ability.channel.ticks) / 1000).toFixed(1),
        interval: ((ability.castMilliseconds ?? 0) / 1000).toFixed(1),
      })
      : t('game.abilityDesc.castTime', { n: ((ability.castMilliseconds ?? 0) / 1000).toFixed(1) }),
    costLine,
  ]
  return {
    title: localizedTitle,
    badge: formatAbilityCategory(ability.category, ability.element),
    description,
    lines,
  }
}

/**
 * 双形态「变招」独立技能描述构造器（如斩玉拥有移形时切换为踏云）
 * 生成与主技能窗完全同构的效果说明与基础属性行。
 */
export function describeMorphAbility(
  ability: CombatAbilityDefinition,
  level: number
): EffectTooltipContent | null {
  if (!ability.yixingMorphName) return null
  const t = getT()
  const normalizedLevel = Math.max(1, level)
  const levelGrowth = 1 + (normalizedLevel - 1) * 0.02
  const damageRatio = (ability.damageRatio ?? 0) * levelGrowth
  const flatDamage = (ability.flatDamage ?? 0) * levelGrowth
  const morphTarget = resolveAbilityTargetLabel(ability.yixingMorphTargetType ?? 'allEnemies')
  const categoryLabel = t(`combat.encounter.damageCategory.${ability.category}`)
  const elementWord = ability.element && ability.element !== 'none'
    ? t(`game.abilityDesc.elementWord.${ability.element}`)
    : ''
  const damageKind = elementWord
    ? t('game.abilityDesc.damageKindElement', { element: elementWord, category: categoryLabel })
    : t('game.abilityDesc.damageKindPlain', { category: categoryLabel })
  const attackStat = t(`game.abilityDesc.attackStat.${ability.category === 'spell' ? 'spell' : 'physical'}`)
  const parts: string[] = []
  if (damageRatio !== 0) parts.push(`[[${abilityRatioPercent(damageRatio)}${attackStat}]]`)
  if (flatDamage !== 0) parts.push(`[[+${formatNumber(flatDamage)}]]`)
  const damageExpr = parts.length > 0 ? `${parts.join(' ')} ` : ''
  const hitCount = ability.hitCount ?? 0
  const mainClause = hitCount > 1
    ? t('game.abilityDesc.effectMultiHit', { target: morphTarget, count: hitCount, expr: damageExpr, damageKind })
    : t('game.abilityDesc.effectDamage', { target: morphTarget, expr: damageExpr, damageKind })
  const description = `${mainClause}${localeSemicolon()}${t('game.abilityDesc.yixingMorphSkillConsumeClause')}${localePeriod()}`
  const lines = [
    t('game.abilityDesc.level', { n: normalizedLevel }),
    (ability.cooldownMilliseconds ?? 0) > 0
      ? t('game.abilityDesc.cooldownTime', { n: ((ability.cooldownMilliseconds ?? 0) / 1000).toFixed(1) })
      : t('game.abilityDesc.cooldownNone'),
    t('game.abilityDesc.castTime', { n: ((ability.castMilliseconds ?? 0) / 1000).toFixed(1) }),
    t('game.abilityDesc.manaCost', { n: formatNumber(ability.manaCost ?? 0) }),
  ]
  const morphKey = `game.ability.${ability.abilityId}.morphName`
  const translatedMorph = t(morphKey)
  const morphTitle = translatedMorph !== morphKey ? translatedMorph : ability.yixingMorphName
  return {
    title: morphTitle,
    badge: formatAbilityCategory(ability.category, ability.element),
    description,
    lines,
  }
}

/**
 * 伤害大类与五行标签格式化：统一走 i18n 键（combat.encounter.*），
 * 未知值回退原始 wire 值，避免维护本地中文字典。
 */
export function formatAbilityCategory(category?: string, element?: string): string {
  const t = getT()
  let cat = t('combat.encounter.damageCategory.physical')
  if (category) {
    const catKey = `combat.encounter.damageCategory.${category}`
    const translated = t(catKey)
    cat = translated !== catKey ? translated : category
  }
  let elem = ''
  if (element && element !== 'none') {
    const elemKey = `combat.encounter.element.${element}`
    const translated = t(elemKey)
    elem = ` · ${translated !== elemKey ? translated : element}`
  }
  return `${cat}${elem}`
}

/** Intl.NumberFormat 按语言环境缓存，避免高频渲染路径重复构造格式化器 */
const numberFormatters = new Map<string, Intl.NumberFormat>()

/**
 * 精确千分位数字格式化（按当前语言环境缓存）
 */
export function formatExactNumber(value: number): string {
  const locale = useI18nStore.getState().locale
  let formatter = numberFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale)
    numberFormatters.set(locale, formatter)
  }
  return formatter.format(value)
}

/**
 * 通用数字格式化：
 * 默认使用基础单位大数换算（万、亿、兆...），数字最多6位，小数点后最多2位四舍五入
 */
export function formatNumber(
  value: number | bigint | string,
  options?: FormatUnitOptions
): string {
  return formatUnitNumber(value, options)
}

/**
 * 功法装配槽与待选网格右下角消耗角标格式化：
 * - 内功心法无施放消耗，不显示角标（返回 null）；
 * - 零灵力消耗且带最大气血比例消耗（如「迸裂」）显示气血百分比；
 * - 其余主动技能走紧凑大数换算格式化灵力消耗。
 */
export function formatAbilityCornerCost(
  ability: CombatAbilityDefinition,
  t: (key: string, params?: Record<string, string | number>) => string,
): string | null {
  if (ability.discipline === 'internal') return null
  const mana = Math.round(ability.manaCost ?? 0)
  if (mana <= 0 && (ability.hpCostMaxHpRatio ?? 0) > 0) {
    return t('app.combatPanel.hpCostCorner', {
      pct: formatNumber((ability.hpCostMaxHpRatio ?? 0) * 100, { maxDecimals: 1 }),
    })
  }
  return t('app.combatPanel.manaCost', { mana: formatNumber(mana, { showDecimals: false }) })
}

/**
 * 道行（原身家）数值格式化：小于 1 万时保留最多 2 位有效小数（如 606.55、599.9、113），
 * 达到 1 万及以上自动走中文万进制缩写。
 */
export function formatValuation(value: number | null | undefined): string {
  const num = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
  const rounded = Math.round(num * 100) / 100
  if (rounded < 10000) return String(rounded)
  return formatUnitNumber(rounded)
}

/**
 * 战斗属性与收益预览的整数显示约定：等价于 `formatUnitNumber(value, { showDecimals: false })`，
 * 原始值向零取整（<1万绝不显示小数），≥1万自动按万/亿单位紧凑缩写（如 18500 → 1.85万）。
 */
export function formatInteger(value: number | bigint | string): string {
  return formatUnitNumber(value, { showDecimals: false })
}

/** formatProgressText 的展示选项 */
export interface FormatProgressOptions {
  /** 是否展示百分比后缀，默认 true */
  showPercent?: boolean
  /** 百分比小数位，默认 0 */
  percentDecimals?: number
  /** 圆满/完成时的替代文本（当 max <= 0 时默认展示） */
  completedText?: string
}

/**
 * 通用进度描述文本生成器
 * 示例：
 * - 5000, 10000 -> "5000/1万 (50%)"
 * - 660000, 1000000 -> "66万/100万 (66%)"
 * - 0, 0 -> "已圆满 (100%)"
 */
export function formatProgressText(
  current: number,
  max: number,
  options?: FormatProgressOptions
): string {
  if (max <= 0) {
    return options?.completedText ?? getT()('common.progressComplete')
  }
  const curStr = formatNumber(Math.max(0, current))
  const maxStr = formatNumber(max)
  const decimals = options?.percentDecimals ?? 0
  const pct = Math.min(100, Math.max(0, (current / max) * 100.0)).toFixed(decimals)
  return options?.showPercent === false ? `${curStr}/${maxStr}` : `${curStr}/${maxStr} (${pct}%)`
}

// 触发条件枚举 -> 展示文案统一走 i18n；组合语序由模板键承载（中英语序不同）。
/**
 * 解析触发条件关联的 Buff / 状态名称
 */
export function resolveTriggerBuffName(buffId: string | null | undefined): string {
  const t = getT()
  if (!buffId) return t('combat.trigger.unspecifiedBuff')
  const cleanId = stripPerCasterBuffSuffix(buffId)
  if (cleanId.startsWith('ability-buff:')) {
    const raw = cleanId.slice(13)
    const targetKey = (raw.startsWith('item.') || raw.startsWith('equipment.')) ? `game.item.${raw}.label` : `game.ability.${raw}.name`
    const resolved = t(targetKey)
    if (resolved && resolved !== targetKey) return resolved
  }
  const stripped = cleanId.startsWith('buff.') ? cleanId.slice(5) : cleanId
  const direct = t(`combat.trigger.buff.${stripped}`)
  if (direct && !direct.startsWith('combat.trigger.buff.')) return direct
  const full = t(`combat.trigger.buff.${cleanId}`)
  if (full && !full.startsWith('combat.trigger.buff.')) return full
  return t('common.unknownName.buff')
}

/**
 * 战斗触发条件转展示文案（如「当自身生命百分比不高于 50% 时」、「当目标凝神茶状态层数大于 0 时」）
 * @param trigger 触发条件对象
 * @param referenceName 关联状态或技能的目录显示名；没有目录时才查词典
 */
export function describeCombatTrigger(trigger: CombatTrigger, referenceName?: string): string {
  const t = getT()
  const dependency = t(`game.trigger.dependency.${trigger.dependency}`)
  if (trigger.condition === 'casting-ability') {
    const ability = referenceName ?? (trigger.abilityId
      ? resolveLocalizedEntityName(t, 'ability', trigger.abilityId)
      : t('combat.trigger.unspecifiedAbility'))
    if (trigger.comparator === 'is-inactive-hold-basic') return t('game.trigger.template.castingHoldBasic', { dependency, ability })
    return t('game.trigger.template.casting', {
      dependency, ability,
      comparator: trigger.comparator === 'is-active' ? t('combat.trigger.castingActive') : t('combat.trigger.castingInactive'),
    })
  }
  const condition = t(`game.trigger.condition.${trigger.condition}`)
  const comparator = t(`game.trigger.comparator.${trigger.comparator}`)

  // 状态层数（Buff Stacks）条件：显式注入具体状态名称与层数判断
  if (trigger.condition === 'buff-stacks') {
    const buff = referenceName ?? resolveTriggerBuffName(trigger.buffId)
    return t('game.trigger.template.buffStack', {
      dependency,
      buff,
      comparator,
      value: formatNumber(trigger.value, { showDecimals: false }),
      unit: '',
    })
  }

  if (trigger.comparator === 'is-active' || trigger.comparator === 'is-inactive') {
    const active = trigger.comparator === 'is-active'
    if (trigger.condition.startsWith('is-')) {
      const role = condition.replace(/^(?:是|Is\s+)/i, '')
      return active
        ? t('game.trigger.template.roleIs', { dependency, role })
        : t('game.trigger.template.roleIsNot', { dependency, role })
    }
    if (trigger.condition.startsWith('has-')) {
      const role = condition.replace(/^(?:有|Has\s+)/i, '')
      return active
        ? t('game.trigger.template.roleHas', { dependency, role })
        : t('game.trigger.template.roleHasNot', { dependency, role })
    }
    return t('game.trigger.template.status', { dependency, condition, comparator })
  }
  const isPercentage = trigger.condition.includes('percentage')
  const unit = isPercentage
    ? '%'
    : trigger.condition === 'elapsed-seconds' || trigger.condition === 'casting-remaining-seconds'
      ? t('game.trigger.unit.seconds')
      : ''
  return t('game.trigger.template.value', {
    dependency,
    condition,
    comparator,
    value: formatNumber(trigger.value),
    unit,
  })
}

/**
 * 按「且（AND）优先于或（OR）」规则格式化整套触发条件的自然语言总览文本。
 * 纯 AND 或纯 OR 不添加多余括号；混合使用 AND 与 OR 时对包含 ≥2 条条件的 AND 分组包裹括号。
 */
export function describeCombatTriggerList(
  triggers: readonly CombatTrigger[],
  resolveReferenceName?: (trigger: CombatTrigger) => string | undefined,
): string {
  if (triggers.length === 0) return ''
  const t = getT()
  const groups: string[][] = []
  let currentGroup: string[] = []
  for (let i = 0; i < triggers.length; i++) {
    const trigger = triggers[i]
    if (i > 0 && trigger.logic === 'or') {
      groups.push(currentGroup)
      currentGroup = []
    }
    currentGroup.push(describeCombatTrigger(trigger, resolveReferenceName?.(trigger)))
  }
  if (currentGroup.length > 0) groups.push(currentGroup)
  const andJoin = ` ${t('combat.trigger.logicAnd')} `
  const orJoin = ` ${t('combat.trigger.logicOr')} `
  const hasMultipleGroups = groups.length > 1
  return groups
    .map(group => {
      const joined = group.join(andJoin)
      return hasMultipleGroups && group.length > 1 ? `(${joined})` : joined
    })
    .join(orJoin)
}

/**
 * 数值拆解信息对象（包含原始值、正负符号、紧凑数值、单位后缀、完整四位分段字符串等）
 */
export interface UnitNumberInfo {
  /** 原始传入数值 */
  raw: number | bigint | string
  /** 符号（"-" 或 ""） */
  sign: string
  /** 紧凑主数值（去除单位后缀） */
  compactNumber: string
  /** 单位后缀（如 "万", "亿"） */
  unit: string
  /** 紧凑展示文本（如 "-12.5万"） */
  compactText: string
  /** 中文万进制完整分段文本（如 "1234亿 5678万"） */
  splitText: string
  /** 标准千分位展示文本（如 "123,456"） */
  standardText: string
}

/**
 * 获取数值的完整拆解信息（用于 UnitNumber 组件的悬浮提示与阶梯渲染）
 * @param value 原始数值
 * @param options 格式化选项
 */
export function getUnitNumberInfo(
  value: number | bigint | string,
  options?: FormatUnitOptions
): UnitNumberInfo {
  const compactText = formatUnitNumber(value, options)
  const splitText = formatChineseSplitNumber(value, {
    showDecimals: options?.showDecimals,
    maxDecimals: options?.maxDecimals,
    roundMode: options?.roundMode,
    padDecimals: options?.padDecimals,
  })
  const num = typeof value === 'number' ? value : Number(value)
  const standardText = !isNaN(num) ? formatExactNumber(num) : String(value)

  // 提取单位和紧凑数值
  let unit = ''
  let compactNumber = compactText
  for (let i = CHINESE_SECTION_UNITS.length - 1; i >= 1; i--) {
    const sym = CHINESE_SECTION_UNITS[i]
    if (sym && compactText.endsWith(sym)) {
      unit = sym
      compactNumber = compactText.slice(0, -sym.length)
      break
    }
  }

  const sign = compactText.startsWith('-') ? '-' : ''

  return {
    raw: value,
    sign,
    compactNumber,
    unit,
    compactText,
    splitText,
    standardText,
  }
}

/**
 * 将剩余秒数格式化为本地化的时/分/秒短文本（如「1小时5分」「3分20秒」「42秒」）。
 * 复用 app.settings.time* 词条；用于斗法冷却与暂存区到期倒计时等非渲染热点路径。
 */
export function formatRemainingSeconds(seconds: number): string {
  const t = getT()
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  if (h > 0) return t('app.settings.timeHoursMinutes', { h, m })
  if (m > 0) return t('app.settings.timeMinutesSeconds', { m, s })
  return t('app.settings.timeSeconds', { s })
}
