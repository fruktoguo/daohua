import { isEquipmentStatOrder } from '../../equipmentStatOrder.ts';
import { equipmentPosition } from '../../qiwu.ts';
import type { GameDataCatalog } from './catalog.ts';
import {
  CASTING_ABILITY_CONDITION,
  CASTING_REMAINING_SECONDS_CONDITION,
  HOLD_BASIC_COMPARATOR,
} from '../../triggerCasting.ts';
import { EMPTY_GUID, tryParseGuid } from './math.ts';
import { abilityAttackConversion, abilityChannel } from './buffSpecs.ts';
import {
  ALL_TRAITS,
  AutoUseBar,
  BUFF_CHANNEL_BY_KEY,
  BUFF_CHANNELS,
  CombatElement,
  findMutuallyExclusiveTraitPair,
  isKnownJindanPath,
  isZongmenResidenceNodeId,
  ItemCategories,
  JINDAN_MAX_GRADE,
  parseCombatElement,
  SlotGroupAbility,
  SlotGroupGeneral,
  SlotGroupPotion,
} from './rules.ts';
import type {
  AbilityJson,
  SimulatorEnvironmentDto,
  SimulatorProfileDto,
  TriggerConditionJson,
} from './types.ts';

export class SimulatorValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SimulatorValidationError';
  }
}

const MAX_TRIGGERS_PER_LIST = 4;
const MAX_ENHANCEMENT_LEVEL = 20;

const UNIT_DEPS = new Set([
  'self',
  'target-enemy',
  'target',
  'ally-lowest-hp',
  'ally-highest-hp',
  'enemy-lowest-hp',
  'enemy-highest-hp',
]);
const SET_DEPS = new Set(['ally', 'enemy', 'allies', 'enemies']);
const NUMERIC_SET_CONDS = new Set([
  'alive-count',
  'dead-count',
  'total-count',
  'total-hp-percentage',
  'total-mana-percentage',
  'lowest-hp-percentage',
  'highest-hp-percentage',
]);
const BOOL_SET_CONDS = new Set(['has-player', 'has-elite', 'has-boss', 'has-summon']);
const NUMERIC_UNIT_CONDS = new Set([
  'current-hp',
  'missing-hp',
  'current-hp-percentage',
  'missing-hp-percentage',
  'current-mana',
  'missing-mana',
  'current-mana-percentage',
  'missing-mana-percentage',
  'buff-stacks',
  'debuff-count',
  'debuff-stacks',
]);
const BOOL_UNIT_CONDS = new Set([
  'is-player',
  'is-elite',
  'is-boss',
  'is-summon',
  'stun-status',
  'blind-status',
  'silence-status',
]);
const NUMERIC_COMPARATORS = new Set([
  'greater-than-equal',
  'less-than-equal',
  'greater-than',
  'less-than',
  'equal',
]);

export function normalizeMemberId(profile: SimulatorProfileDto, memberIndex: number): string {
  if (profile.sourcePlayerId === null || profile.sourcePlayerId === undefined) {
    return `51530000-0000-0000-0000-${String(memberIndex + 1).padStart(12, '0')}`;
  }
  const parsed = tryParseGuid(profile.sourcePlayerId);
  if (!parsed || parsed === EMPTY_GUID) {
    throw new SimulatorValidationError('预演档案源玩家标识无效。');
  }
  return parsed;
}

export function validateTrigger(
  trigger: TriggerConditionJson | unknown,
  knownBuffIds: ReadonlySet<string> | null = null,
  knownCastingAbilityIds: ReadonlySet<string> | null = null,
  allowBasicAttackHold = false,
): void {
  if (!trigger || typeof trigger !== 'object') {
    throw new SimulatorValidationError('触发条件对象无效。');
  }
  const t = trigger as TriggerConditionJson;
  if (t.logic !== undefined && t.logic !== null && t.logic !== 'and' && t.logic !== 'or') {
    throw new SimulatorValidationError('触发条件逻辑连接符必须为 and 或 or。');
  }
  const dependency = typeof t.dependency === 'string' ? t.dependency : null;
  if (
    !dependency ||
    (!UNIT_DEPS.has(dependency) && !SET_DEPS.has(dependency) && dependency !== 'battle')
  ) {
    throw new SimulatorValidationError('触发条件对象无效。');
  }
  const condition = typeof t.condition === 'string' ? t.condition : null;
  if (condition === CASTING_ABILITY_CONDITION) {
    if (dependency !== 'self' && dependency !== 'target-enemy' && dependency !== 'target') {
      throw new SimulatorValidationError('施放条件只可观察自身或目标。');
    }
    if (t.comparator !== 'is-active' && t.comparator !== 'is-inactive'
      && !(t.comparator === HOLD_BASIC_COMPARATOR && allowBasicAttackHold && dependency !== 'self')) {
      throw new SimulatorValidationError('仅主动技能的目标施放条件可配置停普攻。');
    }
    if (typeof t.abilityId !== 'string' || !t.abilityId.trim() || (knownCastingAbilityIds && !knownCastingAbilityIds.has(t.abilityId))) {
      throw new SimulatorValidationError('施放条件必须选择有读条的主动技能。');
    }
    return;
  }
  if (condition === CASTING_REMAINING_SECONDS_CONDITION) {
    if (dependency !== 'self' && dependency !== 'target-enemy' && dependency !== 'target') {
      throw new SimulatorValidationError('剩余读条时间条件只可观察自身或目标。');
    }
    const remComp = typeof t.comparator === 'string' ? t.comparator : null;
    if (!remComp || !NUMERIC_COMPARATORS.has(remComp)) {
      throw new SimulatorValidationError('触发条件比对方式与类型不匹配。');
    }
    if (typeof t.value !== 'number' || !Number.isFinite(t.value) || t.value < 0) {
      throw new SimulatorValidationError('触发条件阈值无效。');
    }
    return;
  }
  let conditionValid = false;
  let isBool = false;
  if (dependency === 'battle') {
    conditionValid = condition === 'elapsed-seconds';
    isBool = false;
  } else if (SET_DEPS.has(dependency)) {
    isBool = condition !== null && BOOL_SET_CONDS.has(condition);
    conditionValid = isBool || (condition !== null && NUMERIC_SET_CONDS.has(condition));
  } else {
    isBool = condition !== null && BOOL_UNIT_CONDS.has(condition);
    conditionValid = isBool || (condition !== null && NUMERIC_UNIT_CONDS.has(condition));
  }
  if (!conditionValid) {
    throw new SimulatorValidationError('触发条件类型对所选对象不可用。');
  }
  const comparator = typeof t.comparator === 'string' ? t.comparator : null;
  const comparatorValid = isBool
    ? comparator === 'is-active' || comparator === 'is-inactive'
    : comparator !== null && NUMERIC_COMPARATORS.has(comparator);
  if (!comparatorValid) {
    throw new SimulatorValidationError('触发条件比对方式与类型不匹配。');
  }
  if (!isBool && (typeof t.value !== 'number' || !Number.isFinite(t.value) || t.value < 0)) {
    throw new SimulatorValidationError('触发条件阈值无效。');
  }
  if (condition !== 'buff-stacks') return;
  const buffId = typeof t.buffId === 'string' ? t.buffId : null;
  if (!buffId || buffId.trim().length === 0) {
    throw new SimulatorValidationError('状态层数条件必须指定具体状态。');
  }
  if (knownBuffIds !== null && !knownBuffIds.has(buffId)) {
    throw new SimulatorValidationError(`触发条件引用了不存在的状态：${buffId}。`);
  }
}

export function validateTriggerList(
  triggers: unknown,
  knownBuffIds: ReadonlySet<string> | null = null,
  knownCastingAbilityIds: ReadonlySet<string> | null = null,
  allowBasicAttackHold = false,
): void {
  if (!Array.isArray(triggers)) {
    throw new SimulatorValidationError('触发条件必须是数组。');
  }
  if (triggers.length > MAX_TRIGGERS_PER_LIST) {
    throw new SimulatorValidationError(`触发条件最多 ${MAX_TRIGGERS_PER_LIST} 条。`);
  }
  for (const trigger of triggers) {
    validateTrigger(trigger, knownBuffIds, knownCastingAbilityIds, allowBasicAttackHold);
  }
}

function validateAbilityBuff(buffElement: Record<string, unknown>): void {
  const duration = typeof buffElement.durationSeconds === 'number' ? buffElement.durationSeconds : 0;
  for (const [k, v] of Object.entries(buffElement)) {
    if (!BUFF_CHANNEL_BY_KEY.has(k)) continue;
    if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
      throw new SimulatorValidationError('技能 Buff 数值无效。');
    }
  }
  for (const k of [
    'baseStacks',
    'missingHitpointsPerStack',
    'resistancePerStack',
    'resistanceStackRatio',
    'spellAttackStackPercent',
  ]) {
    const val = typeof buffElement[k] === 'number' ? (buffElement[k] as number) : 0;
    if (!Number.isFinite(val) || val < 0) {
      throw new SimulatorValidationError(`技能 Buff 的 ${k} 不能为负数。`);
    }
  }
  const stackPolicy = buffElement.stackPolicy;
  if (
    stackPolicy !== undefined &&
    stackPolicy !== null &&
    stackPolicy !== 'capped' &&
    stackPolicy !== 'perCaster' &&
    stackPolicy !== 'maxKeep' &&
    stackPolicy !== 'replace'
  ) {
    throw new SimulatorValidationError('技能 Buff 的 stackPolicy 无效。');
  }
  for (const boolKey of ['resetOnWave', 'noLevelGrowth', 'skipIfHasYixing'] as const) {
    if (buffElement[boolKey] !== undefined && typeof buffElement[boolKey] !== 'boolean') {
      throw new SimulatorValidationError(`技能 Buff 的 ${boolKey} 必须为布尔值。`);
    }
  }
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new SimulatorValidationError('技能 Buff 必须配置正持续时长。');
  }
}

function collectAbilityBuffElements(
  ability: AbilityJson,
  singleKey: string,
  arrayKey: string,
): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [];
  const arr = ability[arrayKey];
  if (Array.isArray(arr)) {
    for (const entry of arr) {
      if (!entry || typeof entry !== 'object') {
        throw new SimulatorValidationError(`技能 ${arrayKey} 列表元素必须为对象。`);
      }
      result.push(entry as Record<string, unknown>);
    }
  } else if (ability[singleKey] && typeof ability[singleKey] === 'object') {
    result.push(ability[singleKey] as Record<string, unknown>);
  }
  return result;
}

export function validateAbility(ability: AbilityJson): void {
  const discipline = typeof ability.discipline === 'string' ? ability.discipline : 'spell';
  if (discipline !== 'internal' && discipline !== 'spell') {
    throw new SimulatorValidationError('功法类别（discipline）必须为 internal 或 spell。');
  }
  if (discipline === 'internal') {
    if (ability.attackConversion !== undefined) {
      throw new SimulatorValidationError('内功不得配置双极转换。');
    }
    if (ability.manaCost !== undefined || ability.manaCostFactor !== undefined) {
      throw new SimulatorValidationError('内功心法不得配置 manaCost 或 manaCostFactor。');
    }
    if (
      ability.rootExpEfficiencyPerLevel !== undefined &&
      (typeof ability.rootExpEfficiencyPerLevel !== 'number' ||
        !Number.isFinite(ability.rootExpEfficiencyPerLevel) ||
        ability.rootExpEfficiencyPerLevel < 0)
    ) {
      throw new SimulatorValidationError('内功参悟效率必须为非负数。');
    }
    if (ability.rootExpMultipliers !== undefined) {
      if (!ability.rootExpMultipliers || typeof ability.rootExpMultipliers !== 'object' || Array.isArray(ability.rootExpMultipliers)) {
        throw new SimulatorValidationError('内功六维乘率必须为对象。');
      }
      const validRoots = new Set(['stamina', 'meridians', 'attack', 'bone', 'agility', 'consciousness']);
      for (const [k, v] of Object.entries(ability.rootExpMultipliers)) {
        if (!validRoots.has(k.toLowerCase())) {
          throw new SimulatorValidationError(`内功六维乘率维度无效: ${k}`);
        }
        if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
          throw new SimulatorValidationError(`内功维度 ${k} 乘率必须为非负数。`);
        }
      }
    }
    if (ability.cultivationExpBonusPoints !== undefined && !Number.isFinite(ability.cultivationExpBonusPoints)) {
      throw new SimulatorValidationError('内功修为增减点必须为有限数值。');
    }
    if (
      ability.passiveEfficiencyPerLevel !== undefined &&
      (typeof ability.passiveEfficiencyPerLevel !== 'number' ||
        !Number.isFinite(ability.passiveEfficiencyPerLevel) ||
        ability.passiveEfficiencyPerLevel < 0)
    ) {
      throw new SimulatorValidationError('内功被动面板成长效率必须为非负有限数。');
    }
    if (ability.passive !== undefined) {
      if (!ability.passive || typeof ability.passive !== 'object' || Array.isArray(ability.passive)) {
        throw new SimulatorValidationError('内功被动面板加成必须为对象。');
      }
      for (const [, v] of Object.entries(ability.passive)) {
        if (v !== undefined && (typeof v !== 'number' || !Number.isFinite(v))) {
          throw new SimulatorValidationError('内功被动面板加成数值必须为有限数。');
        }
      }
    }
    return;
  }
  const healing = ability.effectType === 'heal';
  const ratio = healing
    ? typeof ability.healingRatio === 'number'
      ? ability.healingRatio
      : 0
    : typeof ability.damageRatio === 'number'
      ? ability.damageRatio
      : 0;
  const flat = healing
    ? typeof ability.flatHealing === 'number'
      ? ability.flatHealing
      : 0
    : typeof ability.flatDamage === 'number'
      ? ability.flatDamage
      : 0;
  const cast = typeof ability.castMilliseconds === 'number' ? ability.castMilliseconds : 0;
  const cooldown =
    typeof ability.cooldownMilliseconds === 'number' ? ability.cooldownMilliseconds : 0;
  const target = typeof ability.targetType === 'string' ? ability.targetType : null;
  const supportive =
    target === 'self' || target === 'lowestHitpointsAlly' || target === 'allAllies';
  const buffElements = collectAbilityBuffElements(ability, 'buff', 'buffs');
  const onHitBuffElements = collectAbilityBuffElements(ability, 'onHitBuff', 'onHitBuffs');
  const selfBuffElements = collectAbilityBuffElements(ability, 'selfBuff', 'selfBuffs');
  const threatGain = typeof ability.threatGain === 'number' ? ability.threatGain : 0;
  const threatPoints = typeof ability.threatPoints === 'number' ? ability.threatPoints : 0;
  const ranhunBase = typeof ability.ranhunBaseStacks === 'number' ? ability.ranhunBaseStacks : 0;
  const ranhunRatio =
    typeof ability.ranhunSpellAttackRatio === 'number' ? ability.ranhunSpellAttackRatio : 0;
  const maxHpDamageRatio =
    typeof ability.maxHpDamageRatio === 'number' ? ability.maxHpDamageRatio : 0;
  const shieldDamageRatio =
    typeof ability.shieldDamageRatio === 'number' ? ability.shieldDamageRatio : 0;
  const shieldMaxHpRatio =
    typeof ability.shieldMaxHpRatio === 'number' ? ability.shieldMaxHpRatio : 0;
  const hpCostRatio =
    typeof ability.hpCostMaxHpRatio === 'number' ? ability.hpCostMaxHpRatio : 0;
  const channelingBuffElements = collectAbilityBuffElements(
    ability,
    'channelingAttackedBuff',
    'channelingAttackedBuffs',
  );
  const consumeExtraDamage =
    typeof ability.consumeBuffExtraDamagePerStack === 'number'
      ? ability.consumeBuffExtraDamagePerStack
      : 0;
  const convertsAttack = ability.attackConversion !== undefined;
  if (convertsAttack && (
    abilityAttackConversion(ability) === null || target !== 'self' || healing ||
    ratio !== 0 || flat !== 0 || buffElements.length > 0 || shieldMaxHpRatio > 0 ||
    maxHpDamageRatio > 0 || shieldDamageRatio > 0 || ranhunBase > 0 || ranhunRatio > 0 ||
    onHitBuffElements.length > 0 || selfBuffElements.length > 0 || channelingBuffElements.length > 0 ||
    ability.channel !== undefined
  )) {
    throw new SimulatorValidationError('双极转换仅支持阴或阳自身支援，不能混配其他效果。');
  }
  const supportTarget = ability.id === 'ability.huanchaojia' || ability.id === 'ability.zhaoyingya' ? 'self'
    : ability.id === 'ability.guilanyin' ? 'lowestHitpointsAlly' : null;
  const offensive = maxHpDamageRatio > 0 || shieldDamageRatio > 0 || ranhunBase > 0 || ranhunRatio > 0 || onHitBuffElements.length > 0;
  if (supportTarget && (target !== supportTarget || healing || ratio + flat > 0 || offensive)) {
    throw new SimulatorValidationError('召唤或归澜印的支援目标无效，或混配了进攻与治疗效果。');
  }
  const hasEffect =
    supportTarget !== null ||
    ratio + flat > 0 ||
    healing ||
    convertsAttack ||
    (!supportive && offensive) ||
    (supportive && (threatGain > 0 || threatPoints > 0 || shieldMaxHpRatio > 0 || buffElements.length > 0));
  const invalidManaCost =
    ability.manaCost !== undefined &&
    (typeof ability.manaCost !== 'number' || !Number.isFinite(ability.manaCost) || ability.manaCost < 0);
  const invalidManaCostFactor =
    ability.manaCostFactor !== undefined &&
    (typeof ability.manaCostFactor !== 'number' || !Number.isFinite(ability.manaCostFactor) || ability.manaCostFactor < 0);
  const manaCost = typeof ability.manaCost === 'number' ? ability.manaCost : 0;
  const manaCostFactor = typeof ability.manaCostFactor === 'number' ? ability.manaCostFactor : 0;
  if (
    !Number.isFinite(ratio) ||
    ratio < 0 ||
    !Number.isFinite(flat) ||
    flat < 0 ||
    !Number.isFinite(maxHpDamageRatio) ||
    maxHpDamageRatio < 0 ||
    !Number.isFinite(shieldDamageRatio) ||
    shieldDamageRatio < 0 ||
    !Number.isFinite(shieldMaxHpRatio) ||
    shieldMaxHpRatio < 0 ||
    !Number.isFinite(hpCostRatio) ||
    hpCostRatio < 0 ||
    hpCostRatio >= 1 ||
    !Number.isFinite(ranhunBase) ||
    ranhunBase < 0 ||
    !Number.isFinite(ranhunRatio) ||
    ranhunRatio < 0 ||
    !Number.isFinite(consumeExtraDamage) ||
    consumeExtraDamage < 0 ||
    !hasEffect ||
    !Number.isFinite(cast) ||
    cast < 0 ||
    !Number.isFinite(cooldown) ||
    cooldown < 0 ||
    cast + cooldown <= 0 ||
    invalidManaCost ||
    invalidManaCostFactor ||
    manaCost < 0 ||
    !Number.isFinite(manaCostFactor) ||
    manaCostFactor < 0
  ) {
    throw new SimulatorValidationError('技能未配置可执行效果或有效施放周期。');
  }
  const validHealTargets = new Set(['self', 'lowestHitpointsAlly', 'allAllies']);
  const validOffensiveTargets = new Set(['self', 'lowestHitpointsAlly', 'allAllies', 'targetEnemy', 'allEnemies', 'randomAllUnits']);
  if (target !== null && !(healing ? validHealTargets.has(target) : validOffensiveTargets.has(target))) {
    throw new SimulatorValidationError('技能目标类型无效。');
  }
  // 全场随机友伤倍率（§7.8.2-3）、引导（§7.8.4）与吞噬（§7.8.5）参数校验，与服务端 ValidateAbility 同口径。
  const friendlyRatio = typeof ability.friendlyDamageRatio === 'number' ? ability.friendlyDamageRatio : 0;
  if (
    !Number.isFinite(friendlyRatio) ||
    friendlyRatio < 0 ||
    (ability.friendlyDamageRatio !== undefined && target !== 'randomAllUnits')
  ) {
    throw new SimulatorValidationError('友伤倍率仅限全场随机技能且必须为非负有限数。');
  }
  if (ability.channel !== undefined && (abilityChannel(ability) === null || cast <= 0 || healing)) {
    throw new SimulatorValidationError('引导技能必须声明 ticks ≥ 2 与 buffId，且单跳间隔为正的非治疗技能。');
  }
  if (ability.devourBuffId !== undefined) {
    const devourRatio = typeof ability.devourStackRatio === 'number' ? ability.devourStackRatio : 0;
    if (
      typeof ability.devourBuffId !== 'string' ||
      ability.devourBuffId.trim() === '' ||
      target !== 'self' ||
      buffElements.length === 0 ||
      !Number.isFinite(devourRatio) ||
      devourRatio <= 0
    ) {
      throw new SimulatorValidationError('吞噬技能必须为自身增益技能并声明正的 devourStackRatio。');
    }
  }
  if (ability.category !== 'physical' && ability.category !== 'spell') {
    throw new SimulatorValidationError('技能伤害类别或五行属性无效。');
  }
  // element parse check
  const el = parseCombatElement(typeof ability.element === 'string' ? ability.element : 'none');
  if (el === CombatElement.None && ability.element && ability.element.toLowerCase() !== 'none') {
    throw new SimulatorValidationError('技能伤害类别或五行属性无效。');
  }
  for (const spec of buffElements) validateAbilityBuff(spec);
  for (const spec of onHitBuffElements) validateAbilityBuff(spec);
  for (const spec of selfBuffElements) validateAbilityBuff(spec);
  for (const spec of channelingBuffElements) validateAbilityBuff(spec);
  if (Array.isArray(ability.defaultTriggers)) {
    for (const trigger of ability.defaultTriggers) validateTrigger(trigger, null, null, true);
  }
}

export function validateRespawnTargets(
  members: readonly SimulatorProfileDto[],
  memberIds: string[],
): void {
  for (let i = 0; i < members.length; i++) {
    const profile = members[i];
    if (profile.respawnPolicy < 0 || profile.respawnPolicy > 2) {
      throw new SimulatorValidationError('预演档案复活策略无效。');
    }
    let target: string | null = null;
    if (profile.respawnTargetPlayerId !== null && profile.respawnTargetPlayerId !== undefined) {
      const parsed = tryParseGuid(profile.respawnTargetPlayerId);
      if (!parsed || parsed === EMPTY_GUID) {
        throw new SimulatorValidationError('预演档案复活目标无效。');
      }
      target = parsed;
    }
    if (profile.respawnPolicy !== 2) continue;
    if (target === null) {
      throw new SimulatorValidationError('指定队友存活复活策略必须指定复活目标。');
    }
    const targetIndex = memberIds.indexOf(target);
    if (targetIndex < 0) {
      throw new SimulatorValidationError('复活目标不在当前推演阵容中。');
    }
    if (targetIndex === i) {
      throw new SimulatorValidationError('复活目标必须是阵容中的另一名成员。');
    }
  }
}

export function validateEnvironment(
  environment: SimulatorEnvironmentDto,
  gameData: GameDataCatalog,
): void {
  if (!Array.isArray(environment.nodes)) {
    throw new SimulatorValidationError('环境快照节点列表缺失。');
  }
  if (!Number.isFinite(environment.capturedAtUnixSeconds)) {
    throw new SimulatorValidationError('环境快照捕获时间无效。');
  }
  const seen = new Set<string>();
  for (const node of environment.nodes) {
    if (!node || !node.nodeId || node.nodeId.trim().length === 0 || seen.has(node.nodeId)) {
      throw new SimulatorValidationError('环境快照节点标识为空或重复。');
    }
    seen.add(node.nodeId);
    const isStatic = gameData.worldNodes.has(node.nodeId);
    const isResidence = isZongmenResidenceNodeId(node.nodeId);
    if (!isStatic && !isResidence) {
      throw new SimulatorValidationError(`环境快照节点不存在：${node.nodeId}。`);
    }
    if (!Array.isArray(node.buildings) || !node.effects || !Array.isArray(node.usages)) {
      throw new SimulatorValidationError(`环境快照节点 ${node.nodeId} 条目缺字段。`);
    }
    for (const b of node.buildings) {
      if (!b || !b.buildingId || !gameData.buildings.has(b.buildingId)) {
        throw new SimulatorValidationError(`环境快照节点 ${node.nodeId} 引用了不存在的建筑。`);
      }
      if (b.level < 0 || b.targetLevel < 0 || !Number.isFinite(b.startedAtUnixSeconds)) {
        throw new SimulatorValidationError(`环境快照节点 ${node.nodeId} 建筑状态无效。`);
      }
    }
    for (const u of node.usages) {
      if (
        !u ||
        !u.buildingId ||
        !gameData.buildings.has(u.buildingId) ||
        !Number.isFinite(u.activeUsers) ||
        u.activeUsers < 0 ||
        u.capacity < 0 ||
        !Number.isFinite(u.efficiency) ||
        u.efficiency < 0
      ) {
        throw new SimulatorValidationError(`环境快照节点 ${node.nodeId} 建筑拥挤条目无效。`);
      }
    }
    for (const val of Object.values(node.effects)) {
      if (val !== undefined && !Number.isFinite(val)) {
        throw new SimulatorValidationError(`环境快照节点 ${node.nodeId} 建筑效果存在非法数值。`);
      }
    }
  }
}

export function validateMember(
  profile: SimulatorProfileDto,
  memberIndex: number,
  gameData: GameDataCatalog,
): void {
  if (
    !profile ||
    !Number.isFinite(profile.capturedAtUnixSeconds) ||
    !Number.isFinite(profile.hitpoints) ||
    profile.hitpoints < 0 ||
    !Number.isFinite(profile.maxHitpoints) ||
    profile.maxHitpoints <= 0 ||
    !Number.isFinite(profile.manapoints) ||
    profile.manapoints < 0 ||
    !Number.isFinite(profile.maxManapoints) ||
    profile.maxManapoints < 0 ||
    !Number.isFinite(profile.regenCarrySeconds) ||
    profile.regenCarrySeconds < 0 ||
    !Number.isFinite(profile.experience) ||
    profile.experience < 0 ||
    !Number.isFinite(profile.foundation) ||
    profile.foundation < 0 ||
    !Number.isFinite(profile.combatExperience) ||
    profile.combatExperience < 0 ||
    !Number.isFinite(profile.lifetimeExperience) ||
    profile.lifetimeExperience < 0 ||
    !Number.isFinite(profile.ageSeconds) ||
    profile.ageSeconds < 0 ||
    !Number.isFinite(profile.completedActions) ||
    profile.completedActions < 0
  ) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员基础数值无效。`);
  }
  const config = profile.fabao
  if (!config || typeof config.fabaoItemId !== 'string' || typeof config.fabaoEnabled !== 'boolean' ||
      !Number.isInteger(config.fabaoEnhancementLevel) || config.fabaoEnhancementLevel < 0 || config.fabaoEnhancementLevel > MAX_ENHANCEMENT_LEVEL ||
      (config.fabaoItemId === '' && config.fabaoEnhancementLevel !== 0) ||
      (config.fabaoItemId !== '' && (profile.realmLevel < 43 || !config.fabaoItemId.startsWith('item.fabao-') || !gameData.items.has(config.fabaoItemId))) ||
      ![config.jindanThreshold, config.fabaoThreshold].every(n => n === -1 || (Number.isFinite(n) && n >= 0 && n <= 100))) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员法宝配置无效。`);
  }
  if (profile.realmLevel < 1) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员境界无效。`);
  }
  if (
    profile.genjiPoints !== undefined &&
    (typeof profile.genjiPoints !== 'number' ||
      !Number.isFinite(profile.genjiPoints) ||
      profile.genjiPoints < 0 ||
      Math.floor(profile.genjiPoints) !== profile.genjiPoints)
  ) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员根基点数无效。`);
  }
  if (profile.jindanPathGrades !== undefined && profile.jindanPathGrades !== null) {
    for (const [pathId, grade] of Object.entries(profile.jindanPathGrades)) {
      if (
        !isKnownJindanPath(pathId) ||
        typeof grade !== 'number' ||
        !Number.isInteger(grade) ||
        grade < 1 ||
        grade > JINDAN_MAX_GRADE
      ) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员金丹道途记录无效。`);
      }
    }
  }
  if (profile.jindanActivePathId !== undefined && profile.jindanActivePathId !== null) {
    if (!isKnownJindanPath(profile.jindanActivePathId)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员激活金丹道途无效。`);
    }
    const activeGrade = profile.jindanPathGrades?.[profile.jindanActivePathId] ?? 0;
    if (activeGrade < 1) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员激活金丹尚未证得品阶。`);
    }
  }
  if (
    !profile.coreAttributes ||
    !Array.isArray(profile.abilitySlots) ||
    !Array.isArray(profile.equipment) ||
    !profile.combatSkills ||
    !Array.isArray(profile.combatBuffCarry) ||
    !Array.isArray(profile.buffs) ||
    !Array.isArray(profile.combatAutoUseSlots) ||
    !Array.isArray(profile.assets)
  ) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员缺必需段。`);
  }

  if (profile.equipmentStatOrder !== undefined && !isEquipmentStatOrder(profile.equipmentStatOrder)) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员炼化顺位无效。`);
  }
  // Equipment
  const eqSlots = new Set<string>();
  for (const slot of profile.equipment) {
    if (!slot || !slot.itemId || slot.itemId.trim().length === 0) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员装备条目无效。`);
    }
    if (
      !Number.isFinite(slot.enhancementLevel) ||
      slot.enhancementLevel < 0 ||
      slot.enhancementLevel > MAX_ENHANCEMENT_LEVEL ||
      slot.enhancementLevel !== Math.floor(slot.enhancementLevel)
    ) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员装备强化等级无效。`);
    }
    const def = gameData.rawEquipments.get(slot.itemId);
    if (!def) {
      throw new SimulatorValidationError(
        `预演档案第 ${memberIndex + 1} 名成员装备了不存在的装备：${slot.itemId}。`,
      );
    }
    if ((def.slot === 'qiwu' || def.rankedFlatStats || def.rankedBaseStatRatios) && profile.realmLevel < Number(def.level)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员未达到装备所需境界。`);
    }
    const slotId = equipmentPosition(def as { slot: string; flatStats?: Record<string, number> });
    if (
      eqSlots.has(slotId) ||
      ((slotId === 'two-hand' && (eqSlots.has('weapon') || eqSlots.has('off-hand'))) ||
        ((slotId === 'weapon' || slotId === 'off-hand') && eqSlots.has('two-hand')))
    ) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员装备槽位冲突。`);
    }
    eqSlots.add(slotId);
  }

  // Abilities
  if (profile.abilitySlots.length > 16) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员功法槽位过多。`);
  }
  const allowAbilityTalismans = Boolean(profile.traitIds?.includes('trait.fufatianming'));
  const slotted = new Set<string>();
  const abilitySlotTalismans = new Set<string>();
  for (let slotIndex = 0; slotIndex < profile.abilitySlots.length; slotIndex++) {
    const slot = profile.abilitySlots[slotIndex];
    if (!slot) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员功法槽位无效。`);
    }
    if (!Number.isFinite(slot.level) || slot.level < 1 || slot.level !== Math.floor(slot.level)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员功法等级无效。`);
    }
    if (slot.abilityId === null || slot.abilityId === undefined) continue;
    if (slotIndex > 0 && slot.abilityId.startsWith('item.')) {
      if (!allowAbilityTalismans) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员未携带符法·天命，术法位不能装配符箓。`);
      }
      const talismanItem = gameData.items.get(slot.abilityId);
      if (
        !talismanItem ||
        talismanItem.category !== ItemCategories.Consumable ||
        talismanItem.displaySubCategory !== 'talisman' ||
        !talismanItem.consumable ||
        talismanItem.consumable.isContinuous ||
        talismanItem.consumable.durable ||
        !talismanItem.consumable.usableInBars.has(AutoUseBar.Combat) ||
        slotted.has(slot.abilityId)
      ) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员术法位符箓无效或重复装配。`);
      }
      slotted.add(slot.abilityId);
      abilitySlotTalismans.add(slot.abilityId);
      continue;
    }
    const ability = gameData.abilities.get(slot.abilityId);
    if (!ability || slotted.has(slot.abilityId)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员功法不存在或重复装配。`);
    }
    slotted.add(slot.abilityId);
    validateAbility(ability);
    const discipline = typeof ability.discipline === 'string' ? ability.discipline : 'spell';
    if ((slotIndex === 0) !== (discipline === 'internal')) {
      throw new SimulatorValidationError(
        slotIndex === 0
          ? `预演档案第 ${memberIndex + 1} 名成员内功位只能装配心法内功。`
          : `预演档案第 ${memberIndex + 1} 名成员术法位只能装配神通术法。`,
      );
    }
  }
  if (profile.abilityExperiences) {
    for (const [k, v] of Object.entries(profile.abilityExperiences)) {
      if (!k || k.trim().length === 0 || !gameData.abilities.has(k) || !Number.isFinite(v) || v < 0) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员功法经验条目无效。`);
      }
    }
  }
  if (profile.techniqueExperiences) {
    for (const [k, v] of Object.entries(profile.techniqueExperiences)) {
      if (!k || k.trim().length === 0 || !Number.isFinite(v) || v < 0) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员技艺经验条目无效。`);
      }
    }
  }

  // Traits
  const seenTraits = new Set<string>();
  for (const id of profile.traitIds ?? []) {
    if (!id || id.trim().length === 0 || !ALL_TRAITS.has(id) || seenTraits.has(id)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员特质不存在或重复。`);
    }
    seenTraits.add(id);
  }
  const exclusivePair = findMutuallyExclusiveTraitPair(profile.traitIds);
  if (exclusivePair) {
    const firstName = ALL_TRAITS.get(exclusivePair[0])?.name ?? exclusivePair[0];
    const secondName = ALL_TRAITS.get(exclusivePair[1])?.name ?? exclusivePair[1];
    throw new SimulatorValidationError(
      `预演档案第 ${memberIndex + 1} 名成员特质「${firstName}」与「${secondName}」互斥，无法同时装配。`,
    );
  }
  if (profile.unlockedTraits) {
    for (const tr of profile.unlockedTraits) {
      if (!tr || !tr.id || !ALL_TRAITS.has(tr.id)) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员觉醒特质不存在。`);
      }
      if (tr.level < 1 || tr.level > 20 || !Number.isFinite(tr.exp) || tr.exp < 0) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员特质等级无效。`);
      }
    }
  }

  // Triggers
  if (profile.abilityTriggers) {
    for (const [k, v] of Object.entries(profile.abilityTriggers)) {
      const ability = gameData.abilities.get(k);
      if (!ability) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员功法触发条件键无效。`);
      }
      validateTriggerList(v, gameData.triggerBuffIds, gameData.triggerCastingAbilityIds, ability.discipline !== 'internal');
    }
  }
  if (profile.consumableTriggers) {
    const entries = Object.entries(profile.consumableTriggers);
    if (entries.length > 64) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员消耗品触发条件最多配置 64 项。`);
    }
    for (const [k, v] of entries) {
      const item = gameData.items.get(k);
      if (!item || item.category !== ItemCategories.Consumable || !item.consumable || item.consumable.durable) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员消耗品触发条件键无效。`);
      }
      validateTriggerList(v, gameData.triggerBuffIds, gameData.triggerCastingAbilityIds);
    }
  }

  // Assets
  const seenAssets = new Set<string>();
  for (const asset of profile.assets) {
    if (!asset || !asset.itemId || asset.itemId.trim().length === 0) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员资产条目无效。`);
    }
    if (!Number.isFinite(asset.quantity) || asset.quantity < 0) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员资产数量无效。`);
    }
    const key = `${asset.itemId}\0${asset.variant ?? ''}`;
    if (seenAssets.has(key)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员资产存在重复条目。`);
    }
    seenAssets.add(key);
  }

  // AutoUseSlots
  const seenSlots = new Set<string>();
  const itemCounts = new Map<string, number>();
  const stackable = new Map<string, number>();
  for (const slot of profile.combatAutoUseSlots) {
    const isAbilityGroup = slot?.group === SlotGroupAbility;
    if (
      !slot ||
      slot.actionType !== AutoUseBar.Combat ||
      (slot.group !== SlotGroupGeneral && slot.group !== SlotGroupPotion && !isAbilityGroup) ||
      (isAbilityGroup
        ? slot.slotIndex < 1 || slot.slotIndex >= profile.abilitySlots.length
        : slot.slotIndex < 0 || slot.slotIndex >= 3)
    ) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员战斗消耗品槽位无效。`);
    }
    const slotKey = `${slot.group}\0${slot.slotIndex}`;
    if (seenSlots.has(slotKey)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员战斗消耗品槽位无效。`);
    }
    seenSlots.add(slotKey);
    if (
      !Number.isFinite(slot.quantity) ||
      slot.quantity <= 0 ||
      !Number.isFinite(slot.remainingDurationSeconds) ||
      slot.remainingDurationSeconds < 0 ||
      !Number.isFinite(slot.consumableEffectPoints ?? 0) ||
      (slot.consumableEffectPoints ?? 0) < 0 ||
      !Number.isFinite(slot.cooldownUntilUnixSeconds) ||
      slot.cooldownUntilUnixSeconds < 0
    ) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员战斗消耗品槽数量或时钟无效。`);
    }
    if (slot.itemId === null || slot.itemId === undefined) {
      if (slot.enabled || isAbilityGroup) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员空消耗品槽不能启用。`);
      }
      continue;
    }
    if (isAbilityGroup) {
      if (profile.abilitySlots[slot.slotIndex]?.abilityId !== slot.itemId) {
        throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员术法位符箓冷却条目失配。`);
      }
      continue;
    }
    if (abilitySlotTalismans.has(slot.itemId)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员符箓不能同时装配在术法槽与消耗品槽。`);
    }
    const item = gameData.items.get(slot.itemId);
    if (
      !item ||
      item.category !== ItemCategories.Consumable ||
      !item.consumable ||
      !item.consumable.usableInBars.has(AutoUseBar.Combat)
    ) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员消耗品槽物品不适用于战斗栏。`);
    }
    if (
      slot.group === SlotGroupPotion &&
      (item.displaySubCategory !== ItemCategories.Pill || item.consumable.isContinuous)
    ) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员药品栏只能装配药品类即时消耗品。`);
    }
    itemCounts.set(slot.itemId, (itemCounts.get(slot.itemId) ?? 0) + 1);
    stackable.set(slot.itemId, item.consumable.stackableSlotCount);
  }
  for (const [itemId, count] of itemCounts.entries()) {
    if (count > Math.max(1, stackable.get(itemId) ?? 0)) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员消耗品槽同物品槽数超限。`);
    }
  }

  // Buffs & Skills
  const validateProfileBuffEffects = (effects: unknown, errorMsg: string) => {
    if (effects === undefined || effects === null) return;
    if (!Array.isArray(effects)) {
      throw new SimulatorValidationError(errorMsg);
    }
    for (const eff of effects) {
      if (
        !eff ||
        typeof eff !== 'object' ||
        typeof (eff as { channel?: unknown }).channel !== 'number' ||
        !Number.isInteger((eff as { channel: number }).channel) ||
        (eff as { channel: number }).channel < 0 ||
        (eff as { channel: number }).channel >= BUFF_CHANNELS.length ||
        typeof (eff as { value?: unknown }).value !== 'number' ||
        !Number.isFinite((eff as { value: number }).value)
      ) {
        throw new SimulatorValidationError(errorMsg);
      }
    }
  };
  for (const buff of profile.buffs) {
    const buffErrMsg = `预演档案第 ${memberIndex + 1} 名成员战外增益条目无效。`;
    if (
      !buff ||
      !buff.buffId ||
      buff.buffId.trim().length === 0 ||
      !Number.isFinite(buff.expiresAtUnixSeconds) ||
      !Number.isFinite(buff.stacks) ||
      buff.stacks <= 0
    ) {
      throw new SimulatorValidationError(buffErrMsg);
    }
    validateProfileBuffEffects(buff.effects, buffErrMsg);
  }
  for (const carry of profile.combatBuffCarry) {
    const carryErrMsg = `预演档案第 ${memberIndex + 1} 名成员战内增益条目无效。`;
    if (
      !carry ||
      !carry.buffId ||
      carry.buffId.trim().length === 0 ||
      !Number.isFinite(carry.remainingSeconds) ||
      carry.remainingSeconds < 0 ||
      !Number.isFinite(carry.stacks) ||
      carry.stacks < 0
    ) {
      throw new SimulatorValidationError(carryErrMsg);
    }
    validateProfileBuffEffects(carry.effects, carryErrMsg);
  }
  if (!Array.isArray(profile.combatSkills.cooldowns)) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员技能冷却列表缺失。`);
  }
  for (const cd of profile.combatSkills.cooldowns) {
    if (!cd || !cd.abilityId || cd.abilityId.trim().length === 0 || !Number.isFinite(cd.remainingSeconds) || cd.remainingSeconds < 0) {
      throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员技能冷却条目无效。`);
    }
  }
  if (
    !Number.isFinite(profile.combatSkills.castRemainingSeconds) ||
    profile.combatSkills.castRemainingSeconds < 0 ||
    !Number.isFinite(profile.combatSkills.castCount) ||
    profile.combatSkills.castCount < 0
  ) {
    throw new SimulatorValidationError(`预演档案第 ${memberIndex + 1} 名成员吟唱状态无效。`);
  }
}
