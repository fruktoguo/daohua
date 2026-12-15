/**
 * 战斗释放条件紧凑可读文本编解码器（支持单条与整套 100% 无损往返与中英双语互通）。
 *
 * 设计原则：
 * 1. 人类一眼可读，适合玩家在传音聊天与攻略论坛直接分享传播；
 * 2. 每行一条（解析同时兼容分号 `;` / `；` 单行拼接），首条不带逻辑词，后续行以 `且 ` / `或 `（外语态 `AND ` / `OR `）开头；
 * 3. 状态与技能中文态优先使用唯一中文名（同名冲突附带 `名称|ID`），外语态统一附带 `名称|ID` 并配合 `aliases` 支持跨语言双向无损粘贴；
 * 4. 校验期严格对齐领域层对象-条件-比对矩阵、停普攻权限、目录词表与条数上限，并通过 i18n 返回精确到行号的本地化错误提示。
 */

import { getT, type TFunction } from '../i18n/index.ts'
import { isExternalLocaleActive } from './entityNames.ts'
import {
  CASTING_ABILITY_CONDITION,
  CASTING_REMAINING_SECONDS_CONDITION,
  HOLD_BASIC_COMPARATOR,
} from './triggerCasting.ts'
import {
  CONDITION_CANONICAL_LABEL,
  CONDITION_CANONICAL_LABEL_EN,
  DEPENDENCY_CANONICAL_LABEL,
  DEPENDENCY_CANONICAL_LABEL_EN,
  FORMAT_TOKENS,
  FORMAT_TOKENS_EN,
  isUnconditionalTriggerText,
  matchNumericComparisonSyntax,
  NUMERIC_COMPARATOR_SYMBOL,
  parseBoolComparatorToken,
  parseCastingComparatorToken,
  parseConditionSyntax,
  parseDependencySyntax,
  resolveConditionAlias,
  stripTriggerLogicPrefix,
} from './triggerTextSyntax.ts'
import type {
  CombatTrigger,
  CombatTriggerComparator,
  CombatTriggerCondition,
  CombatTriggerDependency,
} from './types.ts'

/** 文本编解码所依赖的实体目录项（状态/Buff 或可观察读条技能，可选附带跨语言名称别名）。 */
export interface TriggerNamedEntity {
  readonly id: string
  readonly name: string
  readonly aliases?: readonly string[]
}

/** 文本编解码上下文（传入当前激活词表、停普攻权限、条数上限与可选翻译函数）。 */
export interface TriggerTextCodecContext {
  readonly buffs: readonly TriggerNamedEntity[]
  readonly castingAbilities: readonly TriggerNamedEntity[]
  readonly allowBasicAttackHold?: boolean
  readonly maxTriggers?: number
  readonly t?: TFunction
}

/** 单条条件解析结果。 */
export type ParseSingleTriggerResult =
  | { readonly ok: true; readonly trigger: CombatTrigger }
  | { readonly ok: false; readonly error: string }

/** 整套条件解析结果。 */
export type ParseTriggerListResult =
  | { readonly ok: true; readonly triggers: CombatTrigger[] }
  | { readonly ok: false; readonly error: string }

const UNIT_DEPS = new Set<string>([
  'self', 'target-enemy', 'target',
  'ally-lowest-hp', 'ally-highest-hp', 'enemy-lowest-hp', 'enemy-highest-hp',
])
const SET_DEPS = new Set<string>(['ally', 'allies', 'enemy', 'enemies'])
const NUMERIC_UNIT_CONDS = new Set<string>([
  'current-hp', 'missing-hp', 'current-hp-percentage', 'missing-hp-percentage',
  'current-mana', 'missing-mana', 'current-mana-percentage', 'missing-mana-percentage',
  'buff-stacks', 'debuff-count', 'debuff-stacks',
])
const BOOL_UNIT_CONDS = new Set<string>([
  'is-player', 'is-elite', 'is-boss', 'is-summon',
  'stun-status', 'blind-status', 'silence-status',
])
const NUMERIC_SET_CONDS = new Set<string>([
  'alive-count', 'dead-count', 'total-count',
  'total-hp-percentage', 'total-mana-percentage', 'lowest-hp-percentage', 'highest-hp-percentage',
])
const BOOL_SET_CONDS = new Set<string>(['has-player', 'has-elite', 'has-boss', 'has-summon'])

/** 规范化对象依赖（把历史单数别名收敛到标准键）。 */
function normalizeDep(dep: CombatTriggerDependency): CombatTriggerDependency {
  if (dep === 'target') return 'target-enemy'
  if (dep === 'ally') return 'allies'
  if (dep === 'enemy') return 'enemies'
  return dep
}

/** 将数值格式化为无千分位逗号的紧凑精确数字串，确保往返无损。 */
function formatExactTriggerNumber(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0'
  const rounded = Number(value.toPrecision(12))
  return String(rounded)
}

/** 将实体引用编码为 `[名称]`，外语态或重名/未知时附带 `|ID` 消歧确保跨语言无损往返。 */
function formatEntityToken(
  id: string | null | undefined,
  entities: readonly TriggerNamedEntity[],
  externalLocale: boolean,
): string {
  if (!id) return ''
  const matched = entities.find(e => e.id === id)
  if (!matched) return id
  const name = matched.name.trim()
  if (!name || name.includes('[') || name.includes(']') || name.includes('|')) {
    return id
  }
  const sameNameCount = entities.filter(e => e.name.trim() === name).length
  return externalLocale || sameNameCount > 1 ? `${name}|${id}` : name
}

/**
 * 将单条触发条件序列化为紧凑可读文本（不含前导逻辑词「且/或」或「AND/OR」）。
 */
export function formatSingleCombatTriggerText(
  trigger: CombatTrigger,
  ctx: Pick<TriggerTextCodecContext, 'buffs' | 'castingAbilities'>,
): string {
  const external = isExternalLocaleActive()
  const normDep = normalizeDep(trigger.dependency)
  const depLabel = (external ? DEPENDENCY_CANONICAL_LABEL_EN[normDep] : DEPENDENCY_CANONICAL_LABEL[normDep]) ?? trigger.dependency
  const condLabel = (external ? CONDITION_CANONICAL_LABEL_EN[trigger.condition] : CONDITION_CANONICAL_LABEL[trigger.condition]) ?? trigger.condition

  if (trigger.condition === CASTING_ABILITY_CONDITION) {
    const token = formatEntityToken(trigger.abilityId, ctx.castingAbilities, external)
    const compLabel = trigger.comparator === 'is-active'
      ? (external ? FORMAT_TOKENS_EN.castingActive : FORMAT_TOKENS.castingActive)
      : trigger.comparator === HOLD_BASIC_COMPARATOR
        ? (external ? FORMAT_TOKENS_EN.castingHoldBasic : FORMAT_TOKENS.castingHoldBasic)
        : (external ? FORMAT_TOKENS_EN.castingInactive : FORMAT_TOKENS.castingInactive)
    return `${depLabel} ${condLabel}[${token}] ${compLabel}`
  }

  if (trigger.condition === 'buff-stacks') {
    const token = formatEntityToken(trigger.buffId, ctx.buffs, external)
    const compSym = NUMERIC_COMPARATOR_SYMBOL[trigger.comparator] ?? trigger.comparator
    const numStr = formatExactTriggerNumber(trigger.value)
    const stackUnit = external
      ? (Number(numStr) === 1 ? FORMAT_TOKENS_EN.stackUnitSingular : FORMAT_TOKENS_EN.stackUnitPlural)
      : FORMAT_TOKENS.stackUnit
    return `${depLabel} ${condLabel}[${token}] ${compSym} ${numStr}${stackUnit}`
  }

  if (trigger.condition.startsWith('is-')) {
    const yesNo = trigger.comparator === 'is-active'
      ? (external ? FORMAT_TOKENS_EN.boolYes : FORMAT_TOKENS.boolYes)
      : (external ? FORMAT_TOKENS_EN.boolNo : FORMAT_TOKENS.boolNo)
    return `${depLabel} ${condLabel} ${yesNo}`
  }

  if (trigger.condition.startsWith('has-')) {
    const haveNone = trigger.comparator === 'is-active'
      ? (external ? FORMAT_TOKENS_EN.boolHave : FORMAT_TOKENS.boolHave)
      : (external ? FORMAT_TOKENS_EN.boolNone : FORMAT_TOKENS.boolNone)
    return `${depLabel} ${condLabel} ${haveNone}`
  }

  if (trigger.condition === 'stun-status' || trigger.condition === 'blind-status' || trigger.condition === 'silence-status') {
    const activeLabel = trigger.comparator === 'is-active'
      ? (external ? FORMAT_TOKENS_EN.statusActive : FORMAT_TOKENS.statusActive)
      : (external ? FORMAT_TOKENS_EN.statusInactive : FORMAT_TOKENS.statusInactive)
    return `${depLabel} ${condLabel} ${activeLabel}`
  }

  const compSym = NUMERIC_COMPARATOR_SYMBOL[trigger.comparator] ?? trigger.comparator
  const numText = formatExactTriggerNumber(trigger.value)
  const unit = trigger.condition.includes('percentage')
    ? (external ? FORMAT_TOKENS_EN.percentUnit : FORMAT_TOKENS.percentUnit)
    : trigger.condition === 'elapsed-seconds' || trigger.condition === CASTING_REMAINING_SECONDS_CONDITION
      ? (external ? FORMAT_TOKENS_EN.secondUnit : FORMAT_TOKENS.secondUnit)
      : ''
  return `${depLabel} ${condLabel} ${compSym} ${numText}${unit}`
}

/**
 * 将整套触发条件序列化为多行紧凑分享文本（空列表返回空串）。
 * 第 1 条无前导词，第 2~N 条中文态以 `且 ` / `或 ` 开头，外语态以 `AND ` / `OR ` 开头。
 */
export function formatCombatTriggersText(
  triggers: readonly CombatTrigger[],
  ctx: Pick<TriggerTextCodecContext, 'buffs' | 'castingAbilities'>,
): string {
  if (triggers.length === 0) return ''
  const external = isExternalLocaleActive()
  const andPrefix = external ? FORMAT_TOKENS_EN.logicAndPrefix : FORMAT_TOKENS.logicAndPrefix
  const orPrefix = external ? FORMAT_TOKENS_EN.logicOrPrefix : FORMAT_TOKENS.logicOrPrefix
  return triggers
    .map((trigger, index) => {
      const body = formatSingleCombatTriggerText(trigger, ctx)
      if (index === 0) return body
      const prefix = trigger.logic === 'or' ? orPrefix : andPrefix
      return `${prefix}${body}`
    })
    .join('\n')
}

interface SplitClause {
  readonly lineNumber: number
  readonly raw: string
}

/** 将多行或分号分隔的输入拆为带原始行号的非空子句列表。 */
function splitClauses(text: string): SplitClause[] {
  const result: SplitClause[] = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const parts = lines[i].split(/[;\uFF1B]/)
    for (const part of parts) {
      const trimmed = part.trim()
      if (trimmed.length > 0) {
        result.push({ lineNumber: i + 1, raw: trimmed })
      }
    }
  }
  return result
}

/** 解析实体引用（支持 `名称|ID`、纯 `ID`、唯一主名称或跨语言 `aliases`），重名或不存在时返回明确错误。 */
function resolveEntityReference(
  rawRef: string,
  entities: readonly TriggerNamedEntity[],
  entityLabel: string,
  t: TFunction,
): { ok: true; id: string } | { ok: false; error: string } {
  const trimmed = rawRef.trim()
  if (!trimmed) {
    return { ok: false, error: t('combat.trigger.codec.entityMissing', { entity: entityLabel }) }
  }

  const pipeIdx = trimmed.lastIndexOf('|')
  if (pipeIdx >= 0) {
    const explicitId = trimmed.slice(pipeIdx + 1).trim()
    if (!explicitId) {
      return { ok: false, error: t('combat.trigger.codec.entityEmptyId', { entity: entityLabel }) }
    }
    const hit = entities.find(e => e.id === explicitId)
    if (!hit) {
      return { ok: false, error: t('combat.trigger.codec.entityNotFoundById', { id: explicitId, entity: entityLabel }) }
    }
    return { ok: true, id: hit.id }
  }

  const byId = entities.find(e => e.id === trimmed)
  if (byId) return { ok: true, id: byId.id }

  const byName = entities.filter(e => e.name.trim() === trimmed)
  if (byName.length === 1) return { ok: true, id: byName[0].id }
  if (byName.length > 1) {
    const hints = byName.slice(0, 3).map(e => `${e.name}|${e.id}`).join(', ')
    return {
      ok: false,
      error: t('combat.trigger.codec.entityAmbiguous', { name: trimmed, entity: entityLabel, hints }),
    }
  }

  const lower = trimmed.toLowerCase()
  const byAlias = entities.filter(
    e =>
      e.name.trim().toLowerCase() === lower ||
      (e.aliases?.some(alias => alias.trim().toLowerCase() === lower) ?? false),
  )
  if (byAlias.length === 1) return { ok: true, id: byAlias[0].id }
  if (byAlias.length > 1) {
    const hints = byAlias.slice(0, 3).map(e => `${e.name}|${e.id}`).join(', ')
    return {
      ok: false,
      error: t('combat.trigger.codec.entityAmbiguous', { name: trimmed, entity: entityLabel, hints }),
    }
  }

  return { ok: false, error: t('combat.trigger.codec.entityNotFoundByName', { name: trimmed, entity: entityLabel }) }
}

/** 将目标与条件标识格式化为当前激活语言的本地化可读名称（消除英文报错混入硬编码中文）。 */
function localizeDependencyErrorLabel(dep: CombatTriggerDependency, t: TFunction): string {
  const norm = normalizeDep(dep)
  const key = `game.trigger.dependency.${norm}`
  const translated = t(key)
  return translated && translated !== key ? translated : norm
}

function localizeConditionErrorLabel(condition: CombatTriggerCondition, fallbackToken: string, t: TFunction): string {
  const key = `game.trigger.condition.${condition}`
  const translated = t(key)
  return translated && translated !== key ? translated : fallbackToken
}

/** 解析数值比较符与非负有限阈值。 */
function parseNumericComparison(
  rest: string,
  t: TFunction,
): { ok: true; comparator: CombatTriggerComparator; value: number } | { ok: false; error: string } {
  const matched = matchNumericComparisonSyntax(rest)
  if (matched.kind === 'missing-op') {
    return {
      ok: false,
      error: t('combat.trigger.codec.missingComparator', {
        raw: matched.raw || t('combat.trigger.codec.emptyValue'),
      }),
    }
  }
  if (matched.kind === 'bad-number') {
    return {
      ok: false,
      error: t('combat.trigger.codec.invalidThresholdFormat', {
        raw: matched.rawNum || t('combat.trigger.codec.emptyValue'),
      }),
    }
  }
  if (!Number.isFinite(matched.value) || matched.value < 0) {
    return {
      ok: false,
      error: t('combat.trigger.codec.negativeThreshold', { raw: matched.rawNum }),
    }
  }
  return { ok: true, comparator: matched.comparator, value: matched.value }
}

/** 解析单条条件正文（不含行首逻辑词）。 */
function parseClauseBody(
  body: string,
  ctx: TriggerTextCodecContext,
  t: TFunction,
): { ok: true; trigger: CombatTrigger } | { ok: false; error: string } {
  const depParsed = parseDependencySyntax(body)
  if (!depParsed) {
    const firstWord = body.split(/\s+/)[0] ?? body
    return { ok: false, error: t('combat.trigger.codec.unknownDependency', { token: firstWord }) }
  }
  const { dep, rest } = depParsed
  if (!rest) return { ok: false, error: t('combat.trigger.codec.missingCondition') }

  // 1. 先检查带括号实体的条件：状态[...] / Status[...] / Buff Stacks[...] / 施放技能[...] / Casting[...]
  const bracketMatch =
    /^([^[\u3010\u300C>=<\u2265\u2264]+?)\s*(?:\[([^\]]*)\]|\u3010([^\u3011]*)\u3011|\u300C([^\u300D]*)\u300D)(?:\s+|$)(.*)$/.exec(
      rest,
    )
  if (bracketMatch) {
    const condRaw = bracketMatch[1].trim()
    const refRaw = (bracketMatch[2] ?? bracketMatch[3] ?? bracketMatch[4] ?? '').trim()
    const tail = bracketMatch[5].trim()
    const cond = resolveConditionAlias(condRaw)

    if (cond === CASTING_ABILITY_CONDITION) {
      if (dep !== 'self' && dep !== 'target-enemy') {
        return { ok: false, error: t('combat.trigger.codec.castingScopeOnly') }
      }
      const entity = resolveEntityReference(
        refRaw,
        ctx.castingAbilities,
        t('combat.trigger.codec.entityCastingAbility'),
        t,
      )
      if (!entity.ok) return entity
      const comparator = parseCastingComparatorToken(tail)
      if (!comparator) {
        return {
          ok: false,
          error: t('combat.trigger.codec.invalidCastingComparator', {
            raw: tail || t('combat.trigger.codec.emptyValue'),
          }),
        }
      }
      if (comparator === HOLD_BASIC_COMPARATOR && (!ctx.allowBasicAttackHold || dep === 'self')) {
        return { ok: false, error: t('combat.trigger.codec.castingHoldOnlyActiveTarget') }
      }
      return {
        ok: true,
        trigger: {
          dependency: dep,
          condition: CASTING_ABILITY_CONDITION,
          comparator,
          value: 0,
          abilityId: entity.id,
        },
      }
    }

    if (cond === 'buff-stacks') {
      if (!UNIT_DEPS.has(dep)) {
        return { ok: false, error: t('combat.trigger.codec.buffUnitScopeOnly') }
      }
      const entity = resolveEntityReference(refRaw, ctx.buffs, t('combat.trigger.codec.entityBuff'), t)
      if (!entity.ok) return entity
      const num = parseNumericComparison(tail, t)
      if (!num.ok) return num
      return {
        ok: true,
        trigger: {
          dependency: dep,
          condition: 'buff-stacks',
          comparator: num.comparator,
          value: num.value,
          buffId: entity.id,
        },
      }
    }

    return { ok: false, error: t('combat.trigger.codec.unsupportedBracketSyntax', { cond: condRaw }) }
  }

  // 2. 常规条件：支持中英文单词与多词短语（如 Remaining Cast Time、HP %）
  const condParsed = parseConditionSyntax(rest)
  if (!condParsed) {
    return { ok: false, error: t('combat.trigger.codec.cannotParseCondition', { raw: rest }) }
  }
  const { condToken, condition, tail } = condParsed
  if (!condition) {
    return { ok: false, error: t('combat.trigger.codec.unknownCondition', { cond: condToken }) }
  }
  if (condition === 'buff-stacks') {
    return { ok: false, error: t('combat.trigger.codec.buffNeedBracket') }
  }
  if (condition === CASTING_ABILITY_CONDITION) {
    return { ok: false, error: t('combat.trigger.codec.castingNeedBracket') }
  }

  // 校验对象与条件类型的作用域矩阵
  if (condition === CASTING_REMAINING_SECONDS_CONDITION) {
    if (dep !== 'self' && dep !== 'target-enemy') {
      return { ok: false, error: t('combat.trigger.codec.castingRemainingScopeOnly') }
    }
    const num = parseNumericComparison(tail, t)
    if (!num.ok) return num
    return {
      ok: true,
      trigger: {
        dependency: dep,
        condition: CASTING_REMAINING_SECONDS_CONDITION,
        comparator: num.comparator,
        value: num.value,
      },
    }
  }

  let isBool = false
  if (dep === 'battle') {
    if (condition !== 'elapsed-seconds') {
      return {
        ok: false,
        error: t('combat.trigger.codec.battleOnlyElapsed', {
          cond: localizeConditionErrorLabel(condition, condToken, t),
        }),
      }
    }
  } else if (SET_DEPS.has(dep)) {
    if (BOOL_SET_CONDS.has(condition)) isBool = true
    else if (!NUMERIC_SET_CONDS.has(condition)) {
      return {
        ok: false,
        error: t('combat.trigger.codec.setUnsupportedCondition', {
          dep: localizeDependencyErrorLabel(dep, t),
          cond: localizeConditionErrorLabel(condition, condToken, t),
        }),
      }
    }
  } else if (UNIT_DEPS.has(dep)) {
    if (BOOL_UNIT_CONDS.has(condition)) isBool = true
    else if (!NUMERIC_UNIT_CONDS.has(condition)) {
      return {
        ok: false,
        error: t('combat.trigger.codec.unitUnsupportedCondition', {
          dep: localizeDependencyErrorLabel(dep, t),
          cond: localizeConditionErrorLabel(condition, condToken, t),
        }),
      }
    }
  }

  if (isBool) {
    const comparator = parseBoolComparatorToken(tail)
    if (!comparator) {
      return {
        ok: false,
        error: t('combat.trigger.codec.invalidBoolComparator', {
          cond: localizeConditionErrorLabel(condition, condToken, t),
          raw: tail || t('combat.trigger.codec.emptyValue'),
        }),
      }
    }
    return {
      ok: true,
      trigger: {
        dependency: dep,
        condition,
        comparator,
        value: 1,
      },
    }
  }

  const num = parseNumericComparison(tail, t)
  if (!num.ok) return num
  return {
    ok: true,
    trigger: {
      dependency: dep,
      condition,
      comparator: num.comparator,
      value: num.value,
    },
  }
}

/**
 * 解析单条触发条件文本（用于单行粘贴替换）：
 * - 自动忽略首部可选的 `且`/`或` 或 `AND`/`OR` 前缀；
 * - 若文本为空或包含多条条件，返回清晰错误提示。
 */
export function parseSingleCombatTriggerText(
  text: string,
  ctx: TriggerTextCodecContext,
): ParseSingleTriggerResult {
  const t = ctx.t ?? getT()
  const clauses = splitClauses(text)
  if (clauses.length === 0) {
    return { ok: false, error: t('combat.trigger.codec.singleEmpty') }
  }
  if (clauses.length > 1) {
    return { ok: false, error: t('combat.trigger.codec.singleMultiple', { count: clauses.length }) }
  }
  const { rest } = stripTriggerLogicPrefix(clauses[0].raw)
  if (!rest) return { ok: false, error: t('combat.trigger.codec.incompleteClause') }
  return parseClauseBody(rest, ctx, t)
}

/**
 * 解析整套触发条件文本（用于完整文本编辑框与一键粘贴替换全部）：
 * - 空文本或「无条件」/「Unconditional」解析为空数组 `[]`；
 * - 校验每条格式、词表、停普攻归属及最大条数限制，出错时定位至具体行号。
 */
export function parseCombatTriggersText(
  text: string,
  ctx: TriggerTextCodecContext,
): ParseTriggerListResult {
  const t = ctx.t ?? getT()
  const trimmedAll = text.trim()
  if (isUnconditionalTriggerText(trimmedAll)) {
    return { ok: true, triggers: [] }
  }
  const clauses = splitClauses(trimmedAll)
  const maxTriggers = ctx.maxTriggers ?? 4
  if (clauses.length > maxTriggers) {
    return {
      ok: false,
      error: t('combat.trigger.codec.exceedMaxTriggers', { max: maxTriggers, count: clauses.length }),
    }
  }
  const triggers: CombatTrigger[] = []
  for (let i = 0; i < clauses.length; i++) {
    const clause = clauses[i]
    const { logic, rest } = stripTriggerLogicPrefix(clause.raw)
    if (!rest) {
      return { ok: false, error: t('combat.trigger.codec.lineMissingBody', { line: clause.lineNumber }) }
    }
    const parsed = parseClauseBody(rest, ctx, t)
    if (!parsed.ok) {
      return { ok: false, error: t('combat.trigger.codec.lineError', { line: clause.lineNumber, error: parsed.error }) }
    }
    const trigger: CombatTrigger = i > 0 && logic === 'or'
      ? { ...parsed.trigger, logic: 'or' }
      : { ...parsed.trigger }
    triggers.push(trigger)
  }
  return { ok: true, triggers }
}
