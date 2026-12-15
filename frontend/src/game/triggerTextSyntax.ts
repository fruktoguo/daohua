/**
 * 战斗释放条件分享文本 DSL 的中英双语协议关键字与别名词表。
 *
 * 说明：
 * - 本文件仅定义跨玩家互通的分享文本语法协议常量与词法解析（支持中文主写法与英文规范写法/符号别名），
 *   不含任何界面提示或报错文案（所有用户可见错误提示统一走 i18n `combat.trigger.codec.*`）。
 */

import {
  CASTING_ABILITY_CONDITION,
  CASTING_REMAINING_SECONDS_CONDITION,
  HOLD_BASIC_COMPARATOR,
} from './triggerCasting.ts'
import type {
  CombatTriggerComparator,
  CombatTriggerCondition,
  CombatTriggerDependency,
  CombatTriggerLogic,
} from './types.ts'

export const DEPENDENCY_CANONICAL_LABEL: Record<CombatTriggerDependency, string> = {
  self: '自身',
  'target-enemy': '目标',
  target: '目标',
  allies: '友方',
  ally: '友方',
  enemies: '敌方',
  enemy: '敌方',
  battle: '战场',
  'ally-lowest-hp': '友方生命最低',
  'ally-highest-hp': '友方生命最高',
  'enemy-lowest-hp': '敌方生命最低',
  'enemy-highest-hp': '敌方生命最高',
}

export const DEPENDENCY_CANONICAL_LABEL_EN: Record<CombatTriggerDependency, string> = {
  self: 'Self',
  'target-enemy': 'Target',
  target: 'Target',
  allies: 'Allies',
  ally: 'Allies',
  enemies: 'Enemies',
  enemy: 'Enemies',
  battle: 'Battlefield',
  'ally-lowest-hp': 'Lowest-HP Ally',
  'ally-highest-hp': 'Highest-HP Ally',
  'enemy-lowest-hp': 'Lowest-HP Enemy',
  'enemy-highest-hp': 'Highest-HP Enemy',
}

const DEPENDENCY_ALIAS_PAIRS: ReadonlyArray<readonly [string, CombatTriggerDependency]> = [
  ['自身', 'self'],
  ['自己', 'self'],
  ['self', 'self'],
  ['目标', 'target-enemy'],
  ['当前目标', 'target-enemy'],
  ['敌方目标', 'target-enemy'],
  ['target', 'target-enemy'],
  ['target-enemy', 'target-enemy'],
  ['target enemy', 'target-enemy'],
  ['current target', 'target-enemy'],
  ['友方', 'allies'],
  ['我方', 'allies'],
  ['allies', 'allies'],
  ['ally', 'allies'],
  ['敌方', 'enemies'],
  ['敌人', 'enemies'],
  ['enemies', 'enemies'],
  ['enemy', 'enemies'],
  ['战场', 'battle'],
  ['battle', 'battle'],
  ['battlefield', 'battle'],
  ['友方生命最低', 'ally-lowest-hp'],
  ['ally-lowest-hp', 'ally-lowest-hp'],
  ['lowest-hp ally', 'ally-lowest-hp'],
  ['lowest hp ally', 'ally-lowest-hp'],
  ['ally lowest hp', 'ally-lowest-hp'],
  ['友方生命最高', 'ally-highest-hp'],
  ['ally-highest-hp', 'ally-highest-hp'],
  ['highest-hp ally', 'ally-highest-hp'],
  ['highest hp ally', 'ally-highest-hp'],
  ['ally highest hp', 'ally-highest-hp'],
  ['敌方生命最低', 'enemy-lowest-hp'],
  ['enemy-lowest-hp', 'enemy-lowest-hp'],
  ['lowest-hp enemy', 'enemy-lowest-hp'],
  ['lowest hp enemy', 'enemy-lowest-hp'],
  ['enemy lowest hp', 'enemy-lowest-hp'],
  ['敌方生命最高', 'enemy-highest-hp'],
  ['enemy-highest-hp', 'enemy-highest-hp'],
  ['highest-hp enemy', 'enemy-highest-hp'],
  ['highest hp enemy', 'enemy-highest-hp'],
  ['enemy highest hp', 'enemy-highest-hp'],
]

export const DEPENDENCY_ALIASES: ReadonlyMap<string, CombatTriggerDependency> = new Map(DEPENDENCY_ALIAS_PAIRS)

const SORTED_DEPENDENCY_PHRASES = [...DEPENDENCY_ALIAS_PAIRS].sort((a, b) => b[0].length - a[0].length)

export const CONDITION_CANONICAL_LABEL: Record<CombatTriggerCondition, string> = {
  'current-hp': '当前生命',
  'current-mana': '当前灵力',
  'missing-hp': '生命缺口',
  'missing-mana': '灵力缺口',
  'current-hp-percentage': '生命百分比',
  'missing-hp-percentage': '生命缺口百分比',
  'current-mana-percentage': '灵力百分比',
  'missing-mana-percentage': '灵力缺口百分比',
  'buff-stacks': '状态',
  'debuff-count': '负面种类数',
  'debuff-stacks': '负面总层数',
  'casting-ability': '施放技能',
  'casting-remaining-seconds': '剩余读条时间',
  'stun-status': '定身',
  'blind-status': '致盲',
  'silence-status': '沉默',
  'alive-count': '存活数量',
  'dead-count': '阵亡数量',
  'total-count': '总数量',
  'total-hp-percentage': '总生命百分比',
  'total-mana-percentage': '总灵力百分比',
  'lowest-hp-percentage': '最低生命百分比',
  'highest-hp-percentage': '最高生命百分比',
  'is-player': '是玩家',
  'is-elite': '是精英',
  'is-boss': '是妖王',
  'is-summon': '是召唤物',
  'has-player': '有玩家',
  'has-elite': '有精英',
  'has-boss': '有妖王',
  'has-summon': '有召唤物',
  'elapsed-seconds': '战斗时间',
}

export const CONDITION_CANONICAL_LABEL_EN: Record<CombatTriggerCondition, string> = {
  'current-hp': 'Current HP',
  'current-mana': 'Current MP',
  'missing-hp': 'Missing HP',
  'missing-mana': 'Missing MP',
  'current-hp-percentage': 'HP %',
  'missing-hp-percentage': 'Missing HP %',
  'current-mana-percentage': 'MP %',
  'missing-mana-percentage': 'Missing MP %',
  'buff-stacks': 'Status',
  'debuff-count': 'Debuff Types',
  'debuff-stacks': 'Debuff Stacks',
  'casting-ability': 'Casting',
  'casting-remaining-seconds': 'Remaining Cast Time',
  'stun-status': 'Stun',
  'blind-status': 'Blind',
  'silence-status': 'Silence',
  'alive-count': 'Alive Count',
  'dead-count': 'Dead Count',
  'total-count': 'Total Count',
  'total-hp-percentage': 'Total HP %',
  'total-mana-percentage': 'Total MP %',
  'lowest-hp-percentage': 'Lowest HP %',
  'highest-hp-percentage': 'Highest HP %',
  'is-player': 'Is Player',
  'is-elite': 'Is Elite',
  'is-boss': 'Is Boss',
  'is-summon': 'Is Summon',
  'has-player': 'Has Player',
  'has-elite': 'Has Elite',
  'has-boss': 'Has Boss',
  'has-summon': 'Has Summon',
  'elapsed-seconds': 'Combat Time',
}

const CONDITION_ALIAS_PAIRS: ReadonlyArray<readonly [string, CombatTriggerCondition]> = [
  ['当前生命', 'current-hp'],
  ['生命', 'current-hp'],
  ['current-hp', 'current-hp'],
  ['current hp', 'current-hp'],
  ['hp', 'current-hp'],
  ['当前灵力', 'current-mana'],
  ['灵力', 'current-mana'],
  ['current-mana', 'current-mana'],
  ['current mp', 'current-mana'],
  ['current mana', 'current-mana'],
  ['mp', 'current-mana'],
  ['mana', 'current-mana'],
  ['生命缺口', 'missing-hp'],
  ['缺失生命', 'missing-hp'],
  ['missing-hp', 'missing-hp'],
  ['missing hp', 'missing-hp'],
  ['灵力缺口', 'missing-mana'],
  ['缺失灵力', 'missing-mana'],
  ['missing-mana', 'missing-mana'],
  ['missing mp', 'missing-mana'],
  ['missing mana', 'missing-mana'],
  ['生命百分比', 'current-hp-percentage'],
  ['气血百分比', 'current-hp-percentage'],
  ['生命比例', 'current-hp-percentage'],
  ['current-hp-percentage', 'current-hp-percentage'],
  ['current hp percentage', 'current-hp-percentage'],
  ['current hp %', 'current-hp-percentage'],
  ['current hp%', 'current-hp-percentage'],
  ['hp percentage', 'current-hp-percentage'],
  ['hp %', 'current-hp-percentage'],
  ['hp%', 'current-hp-percentage'],
  ['生命缺口百分比', 'missing-hp-percentage'],
  ['缺失生命百分比', 'missing-hp-percentage'],
  ['missing-hp-percentage', 'missing-hp-percentage'],
  ['missing hp percentage', 'missing-hp-percentage'],
  ['missing hp %', 'missing-hp-percentage'],
  ['missing hp%', 'missing-hp-percentage'],
  ['灵力百分比', 'current-mana-percentage'],
  ['灵力比例', 'current-mana-percentage'],
  ['current-mana-percentage', 'current-mana-percentage'],
  ['current mana percentage', 'current-mana-percentage'],
  ['current mp percentage', 'current-mana-percentage'],
  ['current mp %', 'current-mana-percentage'],
  ['current mana %', 'current-mana-percentage'],
  ['mp percentage', 'current-mana-percentage'],
  ['mana percentage', 'current-mana-percentage'],
  ['mp %', 'current-mana-percentage'],
  ['mp%', 'current-mana-percentage'],
  ['mana %', 'current-mana-percentage'],
  ['mana%', 'current-mana-percentage'],
  ['灵力缺口百分比', 'missing-mana-percentage'],
  ['缺失灵力百分比', 'missing-mana-percentage'],
  ['missing-mana-percentage', 'missing-mana-percentage'],
  ['missing mana percentage', 'missing-mana-percentage'],
  ['missing mp percentage', 'missing-mana-percentage'],
  ['missing mp %', 'missing-mana-percentage'],
  ['missing mp%', 'missing-mana-percentage'],
  ['missing mana %', 'missing-mana-percentage'],
  ['missing mana%', 'missing-mana-percentage'],
  ['状态', 'buff-stacks'],
  ['状态层数', 'buff-stacks'],
  ['buff', 'buff-stacks'],
  ['buff-stacks', 'buff-stacks'],
  ['status', 'buff-stacks'],
  ['buff stacks', 'buff-stacks'],
  ['status stacks', 'buff-stacks'],
  ['负面种类数', 'debuff-count'],
  ['负面状态种类', 'debuff-count'],
  ['负面状态种类数', 'debuff-count'],
  ['负面状态数', 'debuff-count'],
  ['负面数量', 'debuff-count'],
  ['debuff-count', 'debuff-count'],
  ['debuff count', 'debuff-count'],
  ['debuff types', 'debuff-count'],
  ['负面总层数', 'debuff-stacks'],
  ['负面状态总层数', 'debuff-stacks'],
  ['负面层数', 'debuff-stacks'],
  ['debuff-stacks', 'debuff-stacks'],
  ['debuff stacks', 'debuff-stacks'],
  ['total debuff stacks', 'debuff-stacks'],
  ['施放技能', CASTING_ABILITY_CONDITION],
  ['正在施放', CASTING_ABILITY_CONDITION],
  ['读条技能', CASTING_ABILITY_CONDITION],
  [CASTING_ABILITY_CONDITION, CASTING_ABILITY_CONDITION],
  ['casting', CASTING_ABILITY_CONDITION],
  ['casting skill', CASTING_ABILITY_CONDITION],
  ['casting ability', CASTING_ABILITY_CONDITION],
  ['剩余读条时间', CASTING_REMAINING_SECONDS_CONDITION],
  ['剩余读条', CASTING_REMAINING_SECONDS_CONDITION],
  ['读条剩余', CASTING_REMAINING_SECONDS_CONDITION],
  ['读条剩余时间', CASTING_REMAINING_SECONDS_CONDITION],
  [CASTING_REMAINING_SECONDS_CONDITION, CASTING_REMAINING_SECONDS_CONDITION],
  ['remaining cast time', CASTING_REMAINING_SECONDS_CONDITION],
  ['remaining cast', CASTING_REMAINING_SECONDS_CONDITION],
  ['cast remaining', CASTING_REMAINING_SECONDS_CONDITION],
  ['cast time remaining', CASTING_REMAINING_SECONDS_CONDITION],
  ['定身', 'stun-status'],
  ['眩晕', 'stun-status'],
  ['stun-status', 'stun-status'],
  ['stun', 'stun-status'],
  ['stunned', 'stun-status'],
  ['致盲', 'blind-status'],
  ['blind-status', 'blind-status'],
  ['blind', 'blind-status'],
  ['blinded', 'blind-status'],
  ['沉默', 'silence-status'],
  ['silence-status', 'silence-status'],
  ['silence', 'silence-status'],
  ['silenced', 'silence-status'],
  ['存活数量', 'alive-count'],
  ['存活数', 'alive-count'],
  ['alive-count', 'alive-count'],
  ['alive count', 'alive-count'],
  ['阵亡数量', 'dead-count'],
  ['阵亡数', 'dead-count'],
  ['dead-count', 'dead-count'],
  ['dead count', 'dead-count'],
  ['总数量', 'total-count'],
  ['总数', 'total-count'],
  ['total-count', 'total-count'],
  ['total count', 'total-count'],
  ['总生命百分比', 'total-hp-percentage'],
  ['total-hp-percentage', 'total-hp-percentage'],
  ['total hp percentage', 'total-hp-percentage'],
  ['total hp %', 'total-hp-percentage'],
  ['total hp%', 'total-hp-percentage'],
  ['总灵力百分比', 'total-mana-percentage'],
  ['total-mana-percentage', 'total-mana-percentage'],
  ['total mana percentage', 'total-mana-percentage'],
  ['total mp percentage', 'total-mana-percentage'],
  ['total mp %', 'total-mana-percentage'],
  ['total mp%', 'total-mana-percentage'],
  ['total mana %', 'total-mana-percentage'],
  ['最低生命百分比', 'lowest-hp-percentage'],
  ['lowest-hp-percentage', 'lowest-hp-percentage'],
  ['lowest hp percentage', 'lowest-hp-percentage'],
  ['lowest hp %', 'lowest-hp-percentage'],
  ['lowest hp%', 'lowest-hp-percentage'],
  ['最高生命百分比', 'highest-hp-percentage'],
  ['highest-hp-percentage', 'highest-hp-percentage'],
  ['highest hp percentage', 'highest-hp-percentage'],
  ['highest hp %', 'highest-hp-percentage'],
  ['highest hp%', 'highest-hp-percentage'],
  ['是玩家', 'is-player'],
  ['is-player', 'is-player'],
  ['is player', 'is-player'],
  ['是精英', 'is-elite'],
  ['is-elite', 'is-elite'],
  ['is elite', 'is-elite'],
  ['是妖王', 'is-boss'],
  ['is-boss', 'is-boss'],
  ['is boss', 'is-boss'],
  ['是召唤物', 'is-summon'],
  ['is-summon', 'is-summon'],
  ['is summon', 'is-summon'],
  ['有玩家', 'has-player'],
  ['has-player', 'has-player'],
  ['has player', 'has-player'],
  ['有精英', 'has-elite'],
  ['has-elite', 'has-elite'],
  ['has elite', 'has-elite'],
  ['有妖王', 'has-boss'],
  ['has-boss', 'has-boss'],
  ['has boss', 'has-boss'],
  ['有召唤物', 'has-summon'],
  ['has-summon', 'has-summon'],
  ['has summon', 'has-summon'],
  ['战斗时间', 'elapsed-seconds'],
  ['已战斗时间', 'elapsed-seconds'],
  ['elapsed-seconds', 'elapsed-seconds'],
  ['combat time', 'elapsed-seconds'],
  ['elapsed time', 'elapsed-seconds'],
  ['elapsed seconds', 'elapsed-seconds'],
]

export const CONDITION_ALIASES: ReadonlyMap<string, CombatTriggerCondition> = new Map(CONDITION_ALIAS_PAIRS)

const SORTED_CONDITION_PHRASES = [...CONDITION_ALIAS_PAIRS].sort((a, b) => b[0].length - a[0].length)

export const NUMERIC_COMPARATOR_SYMBOL: Record<string, string> = {
  'greater-than-equal': '>=',
  'less-than-equal': '<=',
  'greater-than': '>',
  'less-than': '<',
  equal: '=',
}

export const FORMAT_TOKENS = {
  logicAndPrefix: '且 ',
  logicOrPrefix: '或 ',
  castingActive: '正在施放',
  castingInactive: '未在施放',
  castingHoldBasic: '未施放(停普攻)',
  stackUnit: '层',
  secondUnit: '秒',
  percentUnit: '%',
  boolYes: '是',
  boolNo: '否',
  boolHave: '有',
  boolNone: '无',
  statusActive: '已生效',
  statusInactive: '未生效',
} as const

export const FORMAT_TOKENS_EN = {
  logicAndPrefix: 'AND ',
  logicOrPrefix: 'OR ',
  castingActive: 'casting',
  castingInactive: 'not casting',
  castingHoldBasic: 'hold basic',
  stackUnitSingular: ' stack',
  stackUnitPlural: ' stacks',
  secondUnit: 's',
  percentUnit: '%',
  boolYes: 'yes',
  boolNo: 'no',
  boolHave: 'yes',
  boolNone: 'no',
  statusActive: 'active',
  statusInactive: 'inactive',
} as const

/** 判断整段文本是否表示「无条件」（兼容中英文 `无条件` / `无` / `none` / `unconditional`）。 */
export function isUnconditionalTriggerText(trimmed: string): boolean {
  const lower = trimmed.trim().toLowerCase()
  return !lower || lower === '无条件' || lower === '无' || lower === 'none' || lower === 'unconditional'
}

/** 提取行首可选逻辑连接词（且/AND/&&/& 或 或/OR/||/|）。 */
export function stripTriggerLogicPrefix(raw: string): { logic: CombatTriggerLogic | null; rest: string } {
  const match = /^(?:(且|并且|and|&&|&)|(或|或者|or|\|\||\|))(?:\s+|$)/i.exec(raw)
  if (!match) return { logic: null, rest: raw }
  const logic: CombatTriggerLogic = match[2] ? 'or' : 'and'
  return { logic, rest: raw.slice(match[0].length).trim() }
}

/** 归一化连续空白并转小写，供多词短语匹配。 */
function collapseSpacesLower(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** 解析条件别名（兼容多词英文短语如 `Buff Stacks`、`Casting Skill`）。 */
export function resolveConditionAlias(raw: string): CombatTriggerCondition | undefined {
  const collapsed = collapseSpacesLower(raw)
  return CONDITION_ALIASES.get(collapsed) ?? CONDITION_ALIASES.get(raw.trim())
}

/**
 * 从子句起始位置解析目标依赖（优先最长多词短语匹配，如 `Lowest-HP Ally`，要求后接空白）。
 */
export function parseDependencySyntax(input: string): { dep: CombatTriggerDependency; rest: string } | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  for (const [phrase, dep] of SORTED_DEPENDENCY_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    const re = new RegExp(`^${escaped}(?:\\s+)(.*)$`, 'i')
    const match = re.exec(trimmed)
    if (match) {
      return { dep, rest: match[1].trim() }
    }
  }
  return null
}

/**
 * 从目标之后的剩余文本解析非括号条件类型（优先最长多词短语匹配，如 `Remaining Cast Time`、`HP %`）。
 */
export function parseConditionSyntax(
  rest: string,
): { condToken: string; condition: CombatTriggerCondition | undefined; tail: string } | null {
  const trimmed = rest.trim()
  if (!trimmed) return null
  for (const [phrase, condition] of SORTED_CONDITION_PHRASES) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    const re = new RegExp(`^(${escaped})(?=$|\\s|[>=<\\u2265\\u2264[\\u3010\\u300C])\\s*(.*)$`, 'i')
    const match = re.exec(trimmed)
    if (match) {
      return { condToken: match[1].trim(), condition, tail: match[2].trim() }
    }
  }
  const fallback = /^([^\s>=<\u2265\u2264]+)\s*(.*)$/.exec(trimmed)
  if (!fallback) return null
  const condToken = fallback[1].trim()
  return {
    condToken,
    condition: resolveConditionAlias(condToken),
    tail: fallback[2].trim(),
  }
}

/** 解析数值比较运算符与可选单位后的数字串。 */
export function matchNumericComparisonSyntax(rest: string):
  | { kind: 'missing-op'; raw: string }
  | { kind: 'bad-number'; rawNum: string }
  | { kind: 'ok'; comparator: CombatTriggerComparator; rawNum: string; value: number } {
  const trimmed = rest.trim()
  const compMatch =
    /^(>=|<=|==|=|>|<|≥|≤|大于等于|小于等于|不小于|不大于|大于|小于|等于|is\s+at\s+least|is\s+at\s+most|is\s+greater\s+than|is\s+less\s+than|equals?)(?=$|\s|[+-]?\d|\.\d)\s*(.*)$/i.exec(
      trimmed,
    )
  if (!compMatch) return { kind: 'missing-op', raw: trimmed }
  const op = collapseSpacesLower(compMatch[1])
  let comparator: CombatTriggerComparator
  if (op === '>=' || op === '≥' || op === '大于等于' || op === '不小于' || op === 'is at least') {
    comparator = 'greater-than-equal'
  } else if (op === '<=' || op === '≤' || op === '小于等于' || op === '不大于' || op === 'is at most') {
    comparator = 'less-than-equal'
  } else if (op === '>' || op === '大于' || op === 'is greater than') {
    comparator = 'greater-than'
  } else if (op === '<' || op === '小于' || op === 'is less than') {
    comparator = 'less-than'
  } else {
    comparator = 'equal'
  }

  const rawNumPart = compMatch[2].trim()
  const numMatch =
    /^([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(%|秒|seconds?|secs?|s|层|stacks?|点|points?|pts?|个|units?|种|types?)?$/i.exec(
      rawNumPart,
    )
  if (!numMatch) return { kind: 'bad-number', rawNum: rawNumPart }
  return { kind: 'ok', comparator, rawNum: numMatch[1], value: Number(numMatch[1]) }
}

/** 解析施放技能条件的比对词元（支持中英双语规范词与常用别名）。 */
export function parseCastingComparatorToken(tail: string): CombatTriggerComparator | null {
  const norm = collapseSpacesLower(tail)
  if (
    norm === '正在施放' ||
    norm === '施放中' ||
    norm === '是' ||
    norm === 'is-active' ||
    norm === 'casting' ||
    norm === 'is casting' ||
    norm === 'yes' ||
    norm === 'active' ||
    norm === 'true'
  ) {
    return 'is-active'
  }
  if (
    norm === '未在施放' ||
    norm === '未施放' ||
    norm === '否' ||
    norm === 'is-inactive' ||
    norm === 'not casting' ||
    norm === 'is not casting' ||
    norm === 'no' ||
    norm === 'inactive' ||
    norm === 'false'
  ) {
    return 'is-inactive'
  }
  if (
    norm === '未施放(停普攻)' ||
    norm === '未施放（停普攻）' ||
    norm === '停普攻' ||
    norm === HOLD_BASIC_COMPARATOR ||
    norm === 'hold basic' ||
    norm === 'hold basic attack' ||
    norm === 'hold basic attacks' ||
    norm === 'not casting (hold basic)' ||
    norm === 'not casting (hold basic attack)' ||
    norm === 'not casting (hold basic attacks)'
  ) {
    return HOLD_BASIC_COMPARATOR
  }
  return null
}

/** 解析布尔类条件的比对词元（支持中英双语是/否/已生效/active/yes/no/present/none 等）。 */
export function parseBoolComparatorToken(tail: string): CombatTriggerComparator | null {
  const norm = collapseSpacesLower(tail)
  if (
    norm === '是' ||
    norm === '有' ||
    norm === '已生效' ||
    norm === 'true' ||
    norm === 'is-active' ||
    norm === 'yes' ||
    norm === 'active' ||
    norm === 'is active' ||
    norm === 'present'
  ) {
    return 'is-active'
  }
  if (
    norm === '否' ||
    norm === '无' ||
    norm === '未生效' ||
    norm === 'false' ||
    norm === 'is-inactive' ||
    norm === 'no' ||
    norm === 'inactive' ||
    norm === 'is inactive' ||
    norm === 'none' ||
    norm === 'absent'
  ) {
    return 'is-inactive'
  }
  return null
}
