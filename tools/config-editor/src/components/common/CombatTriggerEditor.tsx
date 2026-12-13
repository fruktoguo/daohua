// ==============================================================================
// 文件名称: CombatTriggerEditor.tsx
// 主要职责: 技能与消耗品默认触发条件编辑器，词表与 SkillTriggerEvaluator 对齐。
// ==============================================================================

import type { CombatTrigger } from '../../types/config';
import { useConfigContext } from '../../context/ConfigContext';
import {
  type EnumOption,
  TRIGGER_DEPENDENCIES,
  TRIGGER_CONDITIONS,
  TRIGGER_COMPARATORS,
  TRIGGER_BATTLE_DEPENDENCIES,
  TRIGGER_BATTLE_CONDITIONS,
  TRIGGER_SET_DEPENDENCIES,
  TRIGGER_SET_CONDITIONS,
  TRIGGER_UNIT_CONDITIONS,
  TRIGGER_BOOL_CONDITIONS
} from '../../types/enums';
import { EnumSelect } from './EnumSelect';
import { NumberInput } from './NumberInput';

/** 判断指定依赖对象是否允许读取技能读条与剩余读条时间（仅自身或当前单体目标可读）。 */
export function canReadCasting(dependency: string): boolean {
  return dependency === 'self' || dependency === 'target-enemy' || dependency === 'target';
}

/** 按依赖对象与可观测读条技能列表过滤合法触发条件词表。 */
export function resolveAllowedTriggerConditions(
  dependency: string,
  hasCastingAbilities: boolean
): EnumOption[] {
  if (TRIGGER_BATTLE_DEPENDENCIES.has(dependency)) {
    return TRIGGER_CONDITIONS.filter(option => TRIGGER_BATTLE_CONDITIONS.has(option.value));
  }
  if (TRIGGER_SET_DEPENDENCIES.has(dependency)) {
    return TRIGGER_CONDITIONS.filter(option => TRIGGER_SET_CONDITIONS.has(option.value));
  }
  return TRIGGER_CONDITIONS.filter(
    option =>
      TRIGGER_UNIT_CONDITIONS.has(option.value) &&
      (option.value !== 'casting-ability' || (canReadCasting(dependency) && hasCastingAbilities)) &&
      (option.value !== 'casting-remaining-seconds' || canReadCasting(dependency))
  );
}

/** 解析切换依赖对象后原条件不再合法时的回退条件。 */
export function resolveFallbackTriggerCondition(dependency: string): string {
  if (TRIGGER_BATTLE_DEPENDENCIES.has(dependency)) return 'elapsed-seconds';
  if (TRIGGER_SET_DEPENDENCIES.has(dependency)) return 'alive-count';
  return 'current-hp';
}

/** 单条触发条件切换依赖对象或条件字段时的归一化纯函数（保留 prev.logic）。 */
export function normalizeTriggerItem(
  prev: CombatTrigger,
  dependency: string,
  options: {
    requestedCondition?: string;
    castingOptions?: EnumOption[];
    allowBasicAttackHold?: boolean;
  } = {}
): CombatTrigger {
  const castingOptions = options.castingOptions ?? [];
  const allowBasicAttackHold = options.allowBasicAttackHold ?? false;
  const canHold = allowBasicAttackHold && canReadCasting(dependency) && dependency !== 'self';
  const isBooleanComparator = (value: string) => value.startsWith('is-');

  const allowedOptions = resolveAllowedTriggerConditions(dependency, castingOptions.length > 0);
  const candidateCondition = options.requestedCondition ?? prev.condition;
  const condition = allowedOptions.some(option => option.value === candidateCondition)
    ? candidateCondition
    : resolveFallbackTriggerCondition(dependency);
  const isBool = TRIGGER_BOOL_CONDITIONS.has(condition);

  let comparator = prev.comparator;
  if (isBool) {
    if (comparator === 'is-inactive-hold-basic') {
      comparator =
        condition === 'casting-ability' && canHold
          ? 'is-inactive-hold-basic'
          : 'is-inactive';
    } else if (comparator !== 'is-active' && comparator !== 'is-inactive') {
      comparator = 'is-active';
    }
  } else if (!comparator || isBooleanComparator(comparator)) {
    comparator = 'greater-than-equal';
  }

  const value = isBool
    ? 0
    : TRIGGER_BOOL_CONDITIONS.has(prev.condition) && prev.value === 0
      ? 1
      : prev.value;

  const normalized: CombatTrigger = {
    dependency,
    condition,
    comparator,
    value
  };
  if (prev.logic) {
    normalized.logic = prev.logic;
  }
  if (condition === 'casting-ability') {
    const nextAbilityId =
      prev.abilityId && castingOptions.some(option => option.value === prev.abilityId)
        ? prev.abilityId
        : castingOptions[0]?.value;
    if (nextAbilityId) normalized.abilityId = nextAbilityId;
  }
  if (condition === 'buff-stacks' && prev.buffId) {
    normalized.buffId = prev.buffId;
  }
  return normalized;
}

/** 归一化触发条件列表：确保首条（index === 0）或非 'or' 连接符时剥离 logic 字段。 */
export function sanitizeTriggerList(list: CombatTrigger[]): CombatTrigger[] {
  return list.map((item, index) => {
    const next: CombatTrigger = { ...item };
    if (index === 0 || next.logic !== 'or') {
      delete next.logic;
    }
    return next;
  });
}

interface CombatTriggerEditorProps {
  allowBasicAttackHold?: boolean;
  label: string;
  description?: string;
  triggers?: CombatTrigger[] | null;
  onChange: (triggers: CombatTrigger[] | undefined) => void;
  className?: string;
}

/** 配表触发条件编辑器，按所选对象和条目类别显示可用的比较及引用。 */
export function CombatTriggerEditor({
  allowBasicAttackHold = false,
  label,
  description,
  triggers = [],
  onChange,
  className = ''
}: CombatTriggerEditorProps) {
  const currentTriggers = triggers || [];
  const { configs } = useConfigContext();
  const castingOptions = (configs?.['abilities.json'] ?? [])
    .filter(ability => ability.discipline !== 'internal' && Number.isFinite(ability.castMilliseconds) && (ability.castMilliseconds ?? 0) > 0)
    .map(ability => ({ value: ability.id, label: ability.name, en: ability.id }));
  const canHold = (dependency: string) => allowBasicAttackHold && canReadCasting(dependency) && dependency !== 'self';
  const isBooleanComparator = (value: string) => value.startsWith('is-');

  const resolveAllowedConditions = (dependency: string) =>
    resolveAllowedTriggerConditions(dependency, castingOptions.length > 0);

  const resolveFallbackCondition = (dependency: string): string =>
    resolveFallbackTriggerCondition(dependency);

  const normalizeTrigger = (
    prev: CombatTrigger,
    dependency: string,
    requestedCondition?: string
  ): CombatTrigger =>
    normalizeTriggerItem(prev, dependency, {
      requestedCondition,
      castingOptions,
      allowBasicAttackHold
    });

  const emitChange = (list: CombatTrigger[]) => {
    const sanitized = sanitizeTriggerList(list);
    onChange(sanitized.length > 0 ? sanitized : undefined);
  };

  const replaceTrigger = (index: number, nextItem: CombatTrigger) => {
    const next = [...currentTriggers];
    next[index] = nextItem;
    emitChange(next);
  };

  const handleAdd = () => {
    const next: CombatTrigger[] = [
      ...currentTriggers,
      {
        dependency: 'target-enemy',
        condition: 'current-hp',
        comparator: 'greater-than-equal',
        value: 1
      }
    ];
    emitChange(next);
  };

  const handleUpdate = (index: number, patch: Partial<CombatTrigger>) => {
    const next = [...currentTriggers];
    const merged: CombatTrigger = { ...next[index], ...patch };
    if (merged.condition !== 'buff-stacks' || !merged.buffId) delete merged.buffId;
    if (merged.condition !== 'casting-ability' || !merged.abilityId) delete merged.abilityId;
    next[index] = merged;
    emitChange(next);
  };

  const handleRemove = (index: number) => {
    const next = currentTriggers.filter((_, i) => i !== index);
    emitChange(next);
  };

  return (
    <div className={`p-4 bg-zinc-900/60 border border-zinc-800/80 rounded-xl flex flex-col gap-3 ${className}`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <label className="text-xs font-semibold text-zinc-200 tracking-tight">{label}</label>
          <span className="px-2 py-0.5 text-[10px] font-mono font-medium rounded-full bg-zinc-800 text-zinc-400">
            {currentTriggers.length} 条条件
          </span>
        </div>
        {description && <span className="text-[11px] text-zinc-500">{description}</span>}
      </div>

      <div className="flex flex-col gap-2.5">
        {currentTriggers.map((trig, idx) => (
          <div
            key={idx}
            className="p-3.5 bg-zinc-900/90 border border-zinc-800 rounded-lg flex flex-col gap-2.5 text-xs hover:border-zinc-700 transition-colors"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-semibold text-zinc-300 flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-indigo-400" />
                  <span>条件 #{idx + 1}</span>
                </span>
                {idx > 0 && (
                  <div
                    role="group"
                    aria-label={`条件 #${idx + 1} 与上一条的逻辑关系`}
                    className="inline-flex items-center rounded-md bg-zinc-950 p-0.5 border border-zinc-800"
                  >
                    <button
                      type="button"
                      aria-pressed={trig.logic !== 'or'}
                      onClick={() => handleUpdate(idx, { logic: 'and' })}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                        trig.logic !== 'or'
                          ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/30'
                          : 'text-zinc-500 hover:text-zinc-300 border border-transparent'
                      }`}
                    >
                      且 (AND)
                    </button>
                    <button
                      type="button"
                      aria-pressed={trig.logic === 'or'}
                      onClick={() => handleUpdate(idx, { logic: 'or' })}
                      className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors ${
                        trig.logic === 'or'
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : 'text-zinc-500 hover:text-zinc-300 border border-transparent'
                      }`}
                    >
                      或 (OR)
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => handleRemove(idx)}
                className="text-zinc-500 hover:text-rose-400 p-1 hover:bg-zinc-800 rounded transition-colors text-sm leading-none"
              >
                ✕
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <EnumSelect
                label="依赖目标 (Dependency)"
                value={trig.dependency === 'target' ? 'target-enemy' : trig.dependency}
                options={TRIGGER_DEPENDENCIES}
                onChange={v => {
                  const dependency = v || 'self';
                  replaceTrigger(idx, normalizeTrigger(trig, dependency));
                }}
                allowClear={false}
              />

              <EnumSelect
                label="条件字段 (Condition)"
                value={trig.condition}
                options={resolveAllowedConditions(trig.dependency)}
                onChange={v => {
                  const condition = v || resolveFallbackCondition(trig.dependency);
                  replaceTrigger(idx, normalizeTrigger(trig, trig.dependency, condition));
                }}
                allowClear={false}
              />

              <EnumSelect
                label="比较方式 (Comparator)"
                value={trig.comparator}
                options={TRIGGER_BOOL_CONDITIONS.has(trig.condition)
                  ? TRIGGER_COMPARATORS.filter(option => isBooleanComparator(option.value)
                    && (option.value !== 'is-inactive-hold-basic' || (trig.condition === 'casting-ability' && canHold(trig.dependency))))
                  : TRIGGER_COMPARATORS.filter(option => !isBooleanComparator(option.value))}
                onChange={v => {
                  const comparator = v || 'greater-than-equal';
                  handleUpdate(idx, { comparator });
                }}
                allowClear={false}
              />

              {trig.condition === 'casting-ability' ? <EnumSelect
                label="具体技能"
                value={trig.abilityId}
                options={castingOptions}
                onChange={abilityId => handleUpdate(idx, { abilityId })}
                allowClear={false}
              /> : <NumberInput
                label="阈值 (Value)"
                value={trig.value}
                onChange={v => handleUpdate(idx, { value: v ?? 0 })}
                step={trig.condition === 'casting-remaining-seconds' || trig.condition === 'elapsed-seconds' ? 0.1 : 1}
                min={0}
                unit={trig.condition === 'casting-remaining-seconds' || trig.condition === 'elapsed-seconds' ? '秒' : undefined}
              />}
            </div>

            {trig.condition === 'buff-stacks' && (
              <div className="flex flex-col gap-1.5">
                <label className="text-[11px] text-zinc-400 font-medium">Buff ID（buff-stacks 条件必填）</label>
                <input
                  type="text"
                  value={trig.buffId || ''}
                  onChange={e => handleUpdate(idx, { buffId: e.target.value || undefined })}
                  placeholder="例如 buff.pozhen-melody"
                  className="bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-md px-2.5 py-1 text-xs text-zinc-100 font-mono outline-none"
                />
              </div>
            )}
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={handleAdd}
        className="w-full py-2 bg-zinc-900/40 hover:bg-zinc-800/80 border border-dashed border-zinc-700 text-xs font-medium text-zinc-400 hover:text-indigo-300 rounded-lg transition-all duration-150 flex items-center justify-center gap-1.5"
      >
        <span>+ 添加触发条件</span>
      </button>
    </div>
  );
}
