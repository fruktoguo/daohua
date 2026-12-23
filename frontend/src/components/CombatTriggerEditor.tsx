import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { FloatingPopover } from './FloatingPopover'
import { dismissFloatingHint, showFloatingHint } from './FloatingHint'
import { isHealingSkill, triggerConflict } from '../game/operationHints'
import { ItemIcon } from './ItemDisplay'
import { isImeComposingKeyEvent, isTopEscPopover, Modal, popEscPopover, pushEscPopover } from './Modal'
import { resolveLocalizedEntityName } from '../game/entityNames'
import { describeCombatTrigger, describeCombatTriggerList, formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { SHIELD_STATUS_ID } from '../game/triggerStates'
import {
  CASTING_ABILITY_CONDITION,
  CASTING_REMAINING_SECONDS_CONDITION,
  HOLD_BASIC_COMPARATOR,
  canObserveCasting,
} from '../game/triggerCasting'
import {
  formatCombatTriggersText,
  formatSingleCombatTriggerText,
  parseCombatTriggersText,
  parseSingleCombatTriggerText,
  type TriggerTextCodecContext,
} from '../game/triggerTextCodec'
import {
  DEFAULT_TRIGGER_SPEC,
  type CombatTrigger,
  type CombatTriggerComparator,
  type CombatTriggerCondition,
  type CombatTriggerDependency,
  type CombatTriggerLogic,
} from '../game/types'
import { useT } from '../i18n'
import { zhCN } from '../i18n/locales/zh-CN'

/** 集合对象依赖列表（群体聚合与存在性词表的作用域） */
const SET_DEPENDENCIES: readonly CombatTriggerDependency[] = ['ally', 'enemy', 'allies', 'enemies']
/** 单体身份与群体存在性布尔条件列表（比较方式为 is-active / is-inactive） */
const BOOL_CONDITIONS: readonly CombatTriggerCondition[] = [
  'is-player', 'is-elite', 'is-boss', 'is-summon',
  'has-player', 'has-elite', 'has-boss', 'has-summon',
  'stun-status', 'blind-status', 'silence-status',
  CASTING_ABILITY_CONDITION,
]

/**
 * 触发条件下拉选项定义
 */
interface TriggerSelectOption {
  id: string
  label: string
  subtitle?: string
  disabled?: boolean
  abilityId?: string
}

/** 写入系统剪贴板（兼容不支持异步 Clipboard API 的非安全上下文，自动降级 execCommand）。 */
async function writeClipboardText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // 降级到 textarea 选区复制
    }
  }
  if (typeof document === 'undefined') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    area.style.pointerEvents = 'none'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

/** 读取系统剪贴板文本；若无权限或浏览器不支持则返回 null 交由内联输入框兜底。 */
async function readClipboardText(): Promise<string | null> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText) {
    try {
      return await navigator.clipboard.readText()
    } catch {
      return null
    }
  }
  return null
}

/** 规范化触发条件列表：首条清除 logic，后续条仅 'or' 保留 logic='or'，'and' 省略与服务端规约对齐。 */
function normalizeTriggersForStorage(list: readonly CombatTrigger[]): CombatTrigger[] {
  return list.map((trigger, index) => {
    const cleaned: CombatTrigger = {
      ...trigger,
      value: Number.isFinite(trigger.value) ? trigger.value : 0,
    }
    if (index === 0 || cleaned.logic !== 'or') {
      delete cleaned.logic
    } else {
      cleaned.logic = 'or'
    }
    return cleaned
  })
}

/**
 * 触发条件原位微标签下拉选择框
 *
 * 采用微标签结构（上方 9px 语义标题，下方 12px 粗体当前值 + 翻转微光小箭头），
 * 搭配 FloatingPopover 原位悬浮浮层，取代臃肿正方形与全屏二级 Modal，
 * 极大提升信息密度与交互流畅感。
 */
function TriggerSelectField({
  label,
  value,
  options,
  onSelect,
  className = '',
  searchLabel,
  placeholder,
}: {
  label: string
  value: string
  options: readonly TriggerSelectOption[]
  onSelect: (value: string) => void
  className?: string
  searchLabel?: string
  placeholder?: string
}): React.JSX.Element {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const buttonRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const selected = options.find(option => option.id === value)
  const displayLabel = selected?.label ?? (value || placeholder)
  const keyword = query.trim().toLowerCase()
  const visibleOptions = keyword
    ? options.filter(option => option.label.toLowerCase().includes(keyword) || option.id.toLowerCase().includes(keyword))
    : options
  const closeToAnchor = () => {
    setOpen(false)
    buttonRef.current?.focus({ preventScroll: true })
  }
  useEffect(() => {
    if (!open || !searchLabel) return undefined
    const escToken = pushEscPopover()
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposingKeyEvent(e) || !isTopEscPopover(escToken)) return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      setOpen(false)
      buttonRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      popEscPopover(escToken)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open, searchLabel])
  const handleSearchEscape = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return
    event.stopPropagation()
    if (isImeComposingKeyEvent(event.nativeEvent)) return
    event.preventDefault()
    closeToAnchor()
  }
  const handleDropdownKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    handleSearchEscape(event)
    if (event.key !== 'Tab') return
    const first = searchRef.current
    if (!first) return
    const buttons = event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    const end = buttons[buttons.length - 1] ?? first
    if (event.shiftKey ? event.target === first : event.target === end) {
      event.preventDefault()
      const next = event.shiftKey ? end : first
      next.focus()
    }
  }

  return (
    <div className={`combat-trigger-field ${className}`.trim()}>
      <FloatingPopover
        open={open}
        onOpenChange={next => {
          setOpen(next)
          if (next) setQuery('')
        }}
        trigger="click"
        placement="bottom-start"
        gap={4}
        displayContents
        className="combat-trigger-popover"
        interactive
        closeOnContentClick={!searchLabel}
        closeOnEsc={!searchLabel}
        content={
          <div
            aria-label={searchLabel ? label : undefined}
            className={`combat-trigger-dropdown${searchLabel ? ' is-searchable' : ''}`}
            onKeyDown={searchLabel ? handleDropdownKeyDown : undefined}
            role={searchLabel ? 'dialog' : undefined}
          >
            <div className="combat-trigger-dropdown-title">{label}</div>
            {searchLabel && (
              <input
                aria-label={searchLabel}
                autoComplete="off"
                autoFocus
                className="combat-trigger-dropdown-search"
                onChange={event => setQuery(event.target.value)}
                placeholder={searchLabel}
                ref={searchRef}
                type="search"
                value={query}
              />
            )}
            {searchLabel && visibleOptions.length === 0 && (
              <span className="combat-trigger-dropdown-empty" role="status">{t('combat.trigger.noMatchingOptions')}</span>
            )}
            <div className="combat-trigger-dropdown-options" role="listbox" aria-label={label}>
              {visibleOptions.map(option => (
                <button
                  key={option.id}
                  type="button"
                  role="option"
                  aria-selected={option.id === value}
                  disabled={option.disabled}
                  className={`combat-trigger-dropdown-item${option.id === value ? ' is-selected' : ''}`}
                  onClick={() => {
                    onSelect(option.id)
                    closeToAnchor()
                  }}
                >
                  <span className="combat-trigger-item-main">
                    {option.abilityId && <ItemIcon itemId={option.abilityId} />}
                    <span className="combat-trigger-item-label">{option.label}</span>
                  </span>
                  {option.subtitle && (
                    <span className="combat-trigger-item-sub">{option.subtitle}</span>
                  )}
                </button>
              ))}
            </div>
          </div>
        }
      >
        <button
          ref={buttonRef}
          onKeyDown={searchLabel && open ? handleSearchEscape : undefined}
          type="button"
          className={`combat-trigger-field-btn${open ? ' is-active' : ''}`}
          aria-haspopup={searchLabel ? 'dialog' : 'listbox'}
          aria-expanded={open}
          aria-label={label}
        >
          <span className="combat-trigger-field-label">{label}</span>
          <span className="combat-trigger-field-main">
            {selected?.abilityId && <ItemIcon itemId={selected.abilityId} />}
            <span className="combat-trigger-field-text" title={displayLabel}>
              {displayLabel}
            </span>
            <span className={`combat-trigger-field-arrow${open ? ' is-open' : ''}`} aria-hidden="true">
              ▾
            </span>
          </span>
        </button>
      </FloatingPopover>
    </div>
  )
}

/**
 * 触发条件数值输入微标签控件
 *
 * 尺寸与 TriggerSelectField 严格同构（40px 统一高度与修仙暗金质感），
 * 内嵌等宽数字输入与动态单位徽标（%、层、点、秒）。
 */
function TriggerValueField({
  label,
  value,
  unit,
  min = 0,
  max,
  step = 1,
  onChange,
  className = '',
}: {
  label: string
  value: number
  unit?: string
  min?: number
  max?: number
  step?: number
  onChange: (value: number) => void
  className?: string
}): React.JSX.Element {
  const inputId = useId()

  return (
    <div className={`combat-trigger-field combat-trigger-field--value ${className}`.trim()}>
      <label className="combat-trigger-field-label" htmlFor={inputId}>
        {label}
      </label>
      <div className="combat-trigger-input-wrap">
        <input
          id={inputId}
          type="number"
          inputMode="decimal"
          className="combat-trigger-number-input"
          value={Number.isFinite(value) ? value : 0}
          onChange={event => onChange(Number(event.target.value) || 0)}
          min={min}
          max={max}
          step={step}
        />
        {unit && <span className="combat-trigger-unit-badge">{unit}</span>}
      </div>
    </div>
  )
}

/**
 * 战斗技能触发条件编辑器 Props
 */
interface CombatTriggerEditorProps {
  entityId?: string
  traits?: readonly string[]
  /** 仅主动功法能在目标读条时暂停普攻。 */
  allowBasicAttackHold?: boolean
  /** 弹窗展开状态 */
  open: boolean
  /** 弹窗标题（通常为正在编辑的技能或物品名称） */
  title: string
  /** 初始触发条件列表 */
  initialTriggers?: CombatTrigger[]
  /** 出厂默认触发条件（用于「重置为默认」按钮） */
  defaultTriggers?: CombatTrigger[] | null
  /** 提供时，「恢复默认」移除本地覆盖并回到配表，不复制此时的配表值。 */
  onUseDefaults?: () => void
  /** 可选顶部模式说明（如配装编辑器区分「不修改/跟随当前」与「配装独立条件」） */
  modeHint?: string
  /** 顶部模式说明色调 */
  modeHintTone?: 'follow' | 'custom'
  /** 可选「不修改（跟随当前）」按钮文案（配装编辑模式专用） */
  followCurrentLabel?: string
  /** 是否当前已处于「不修改（跟随当前）」状态 */
  isFollowingCurrent?: boolean
  /** 点击「不修改（跟随当前）」回调（清除配装独立覆盖并关闭弹窗） */
  onFollowCurrent?: () => void
  /** 关闭弹窗回调 */
  onClose: () => void
  /** 保存触发条件回调（null 表示清空所有条件，默认总是释放） */
  onSave: (triggers: CombatTrigger[] | null) => void
}

/** 深拷贝触发条件数组，避免直接变异外部 props 状态 */
function cloneTriggers(triggers: CombatTrigger[] | undefined): CombatTrigger[] {
  return normalizeTriggersForStorage((triggers ?? []).map(trigger => ({ ...trigger })))
}

function collectZhBuffAliases(buffId: string, rawName?: string): string[] {
  const out = new Set<string>()
  if (rawName?.trim()) out.add(rawName.trim())
  const baseId = buffId.replace(/@[^@]+$/, '')
  const zhBuffTable = zhCN.combat.trigger.buff as Record<string, string | undefined>
  const zhAbilities = zhCN.game.ability as Record<string, { name?: string } | undefined>
  const zhItems = zhCN.game.item as Record<string, { label?: string } | undefined>
  if (baseId.startsWith('ability-buff:')) {
    const raw = baseId.slice(13)
    const candidate = raw.startsWith('item.') || raw.startsWith('equipment.')
      ? zhItems[raw]?.label
      : zhAbilities[raw]?.name
    if (candidate?.trim()) out.add(candidate.trim())
  } else {
    const shortKey = baseId.startsWith('buff.') ? baseId.slice(5) : baseId
    const a = zhBuffTable[shortKey]
    const b = zhBuffTable[baseId]
    if (a?.trim()) out.add(a.trim())
    if (b?.trim()) out.add(b.trim())
  }
  return [...out]
}

function collectZhAbilityAliases(abilityId: string, rawName?: string): string[] {
  const out = new Set<string>()
  if (rawName?.trim()) out.add(rawName.trim())
  const zhAbilities = zhCN.game.ability as Record<string, { name?: string } | undefined>
  const zhItems = zhCN.game.item as Record<string, { label?: string } | undefined>
  const candidate = zhAbilities[abilityId]?.name ?? zhItems[abilityId]?.label
  if (candidate?.trim()) out.add(candidate.trim())
  return [...out]
}

/**
 * 战斗技能触发条件编辑器模态窗外层门控壳：
 * 关闭态立即返回 null，保持零 Store 订阅与零词表计算开销。
 */
export function CombatTriggerEditor(props: CombatTriggerEditorProps): React.JSX.Element | null {
  if (!props.open) return null
  return <CombatTriggerEditorOpen {...props} />
}

/**
 * 战斗技能触发条件编辑器展开态主体
 */
function CombatTriggerEditorOpen({
  entityId,
  traits,
  allowBasicAttackHold = false,
  open,
  title,
  initialTriggers,
  defaultTriggers,
  onUseDefaults,
  modeHint,
  modeHintTone = 'follow',
  followCurrentLabel,
  isFollowingCurrent = false,
  onFollowCurrent,
  onClose,
  onSave,
}: CombatTriggerEditorProps): React.JSX.Element {
  const t = useT()
  const titleId = useId()
  const textAreaId = useId()
  const [triggers, setTriggers] = useState<CombatTrigger[]>(() => cloneTriggers(initialTriggers))
  // 同一功法可能同时出现在已装槽与列表；弹窗接管焦点前记住实际入口。
  const [origin] = useState(() => typeof document === 'undefined' ? null : document.activeElement?.closest<HTMLElement>('[data-condition-id]'))
  // 条数上限与 Buff 词表均由服务端下发（领域层单源），前端不硬编码。
  const triggerSpec = useGameStore(state => state.triggerSpec ?? DEFAULT_TRIGGER_SPEC)
  const triggerBuffs = useGameStore(state => state.triggerBuffs)
  const abilities = useGameStore(state => state.abilities)
  const maxTriggers = triggerSpec.maxTriggersPerList
  const editor = useRef<HTMLDivElement>(null)
  const edited = useRef(false)
  // 仅检查本次编辑；不因打开已有配置、刷新目录而弹出提醒。
  function checkRules(rules: CombatTrigger[], root: HTMLElement | null) {
    if (root) dismissFloatingHint(root)
    const row = (i: number) => root?.querySelectorAll<HTMLElement>('.combat-trigger-card')[i] ?? root
    const conflict = triggerConflict(rules, triggerSpec.equalTolerance)
    if (conflict) {
      const [a, b] = conflict
      showFloatingHint('triggerConflict', t('hints.conflict', { a: a + 1, b: b + 1 }), row(b), 'danger')
      return
    }
    if (!allowBasicAttackHold) return
    const self = rules.findIndex(rule => rule.dependency === 'self' && (rule.condition === CASTING_REMAINING_SECONDS_CONDITION
      || (rule.condition === CASTING_ABILITY_CONDITION && rule.comparator === 'is-active')))
    if (self >= 0) {
      showFloatingHint('selfCastingTrigger', rules[self].condition === CASTING_ABILITY_CONDITION ? t('hints.selfCast') : t('hints.selfTime'), row(self), 'danger')
      return
    }
    const hold = rules.findIndex(rule => rule.comparator === HOLD_BASIC_COMPARATOR)
    if (hold >= 0) showFloatingHint('holdBasic', t('hints.hold'), row(hold), 'info')
  }
  useEffect(() => {
    if (!edited.current) return
    edited.current = false
    checkRules(triggers, editor.current)
  }, [triggers])

  function saveRules(rules: CombatTrigger[] | null) {
    onSave(rules)
    onClose()
    if (!entityId || (!rules?.length && !initialTriggers?.length && !defaultTriggers?.length && !triggers.length)) return
    const anchor = origin?.dataset.conditionId === entityId && origin.getClientRects().length ? origin
      : Array.from(document.querySelectorAll<HTMLElement>(`[data-condition-id="${CSS.escape(entityId)}"]`))
        .reverse().find(el => el.getClientRects().length > 0) ?? null
    if (anchor) dismissFloatingHint(anchor)
    if (rules?.length) {
      if (textDirty) checkRules(rules, anchor)
      return
    }
    const ability = abilities.find(a => a.abilityId === entityId)
    const icon = <ItemIcon itemId={entityId} />
    if (ability) {
      if (isHealingSkill(ability, traits)) {
        const name = resolveLocalizedEntityName(t, 'ability', entityId, ability.name)
        showFloatingHint('unconditionalHeal', <>{icon} {t('hints.heal', { name })}</>, anchor)
      }
      return
    }
    const item = useGameStore.getState().items.find(it => it.itemId === entityId)
    if (!item || item.isContinuous) return
    const hp = item.hitpointRestore > 0 || (item.hitpointRestoreRegenRatio ?? 0) > 0 || item.buffEffects?.some(b => (b.hpRegen ?? 0) > 0)
    const mp = item.manapointRestore > 0 || item.buffEffects?.some(b => (b.mpRegen ?? 0) > 0)
    if (!hp && !mp) return
    const resource = hp ? (mp ? t('hints.both') : t('hints.hp')) : t('hints.mp')
    const name = resolveLocalizedEntityName(t, 'item', entityId, item.name)
    showFloatingHint('unconditionalMedicine', <>{icon} {t('hints.medicine', { name, resource })}</>, anchor)
  }

  const [textPanelOpen, setTextPanelOpen] = useState(false)
  const [textDraft, setTextDraft] = useState('')
  const [textDirty, setTextDirty] = useState(false)
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error'; message: string } | null>(null)
  const [inlinePasteIndex, setInlinePasteIndex] = useState<number | null>(null)
  const [inlinePasteValue, setInlinePasteValue] = useState('')
  const [inlinePasteError, setInlinePasteError] = useState<string | null>(null)
  const textAreaRef = useRef<HTMLTextAreaElement>(null)
  const feedbackTimerRef = useRef<number | null>(null)

  const buffOptions = useMemo(() => triggerBuffs.map(buff => ({
    id: buff.buffId,
    label: resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name),
    subtitle: buff.buffId === SHIELD_STATUS_ID ? t('combat.trigger.shieldPresence') : undefined,
  })), [t, triggerBuffs])
  const castingOptions = useMemo(() => abilities.filter(canObserveCasting).map(ability => ({
    id: ability.abilityId,
    abilityId: ability.abilityId,
    label: resolveLocalizedEntityName(t, 'ability', ability.abilityId, ability.name),
    rawName: ability.name,
  })), [abilities, t])

  const codecContext = useMemo<TriggerTextCodecContext>(() => ({
    buffs: triggerBuffs.map(buff => ({
      id: buff.buffId,
      name: resolveLocalizedEntityName(t, 'buff', buff.buffId, buff.name),
      aliases: collectZhBuffAliases(buff.buffId, buff.name),
    })),
    castingAbilities: castingOptions.map(ability => ({
      id: ability.id,
      name: ability.label,
      aliases: collectZhAbilityAliases(ability.id, ability.rawName),
    })),
    allowBasicAttackHold,
    maxTriggers,
    t,
  }), [allowBasicAttackHold, castingOptions, maxTriggers, t, triggerBuffs])

  const serializedTriggersText = useMemo(
    () => formatCombatTriggersText(triggers, codecContext),
    [codecContext, triggers],
  )

  const parsedTextDraft = useMemo(
    () => parseCombatTriggersText(textDraft, codecContext),
    [codecContext, textDraft],
  )

  const showFeedback = (tone: 'success' | 'error', message: string) => {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current)
      feedbackTimerRef.current = null
    }
    setFeedback({ tone, message })
    if (tone === 'success') {
      feedbackTimerRef.current = window.setTimeout(() => {
        setFeedback(null)
        feedbackTimerRef.current = null
      }, 2600)
    }
  }

  useEffect(() => () => {
    if (feedbackTimerRef.current !== null) window.clearTimeout(feedbackTimerRef.current)
  }, [])

  const hasInlinePaste = inlinePasteIndex !== null
  useEffect(() => {
    if (!hasInlinePaste) return undefined
    const escToken = pushEscPopover()
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposingKeyEvent(e) || !isTopEscPopover(escToken)) return
      e.preventDefault()
      e.stopPropagation()
      e.stopImmediatePropagation()
      setInlinePasteIndex(null)
      setInlinePasteValue('')
      setInlinePasteError(null)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      popEscPopover(escToken)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [hasInlinePaste])

  const initialTriggersRef = useRef(initialTriggers)
  initialTriggersRef.current = initialTriggers
  useEffect(() => {
    if (open) {
      const cloned = cloneTriggers(initialTriggersRef.current)
      setTriggers(cloned)
      setTextDirty(false)
      setFeedback(null)
      setInlinePasteIndex(null)
      setInlinePasteValue('')
      setInlinePasteError(null)
    }
  }, [open])

  // 当图形表单变更且文本框未处于用户手动脏稿状态时，自动同步文本框展示内容
  useEffect(() => {
    if (!textDirty) {
      setTextDraft(serializedTriggersText)
    }
  }, [serializedTriggersText, textDirty])

  const defaultBuffId = triggerBuffs[0]?.buffId ?? null

  const normalizeDep = (dep: CombatTrigger['dependency']): CombatTrigger['dependency'] => (
    dep === 'target' ? 'target-enemy'
      : dep === 'ally' ? 'allies'
      : dep === 'enemy' ? 'enemies'
      : dep
  )

  const applyFormTriggers = (updater: (current: CombatTrigger[]) => CombatTrigger[]) => {
    edited.current = true
    setTriggers(current => normalizeTriggersForStorage(updater(current)))
    setTextDirty(false)
  }

  const updateTrigger = (index: number, patch: Partial<CombatTrigger>) => {
    applyFormTriggers(current => current.map((trigger, triggerIndex) => {
      if (triggerIndex !== index) return trigger
      const next = { ...trigger, ...patch }

      // 对象切换时收敛条件类型
      if (patch.dependency !== undefined) {
        const prevDep = normalizeDep(trigger.dependency)
        const nextDep = normalizeDep(patch.dependency)
        next.dependency = nextDep
        if (nextDep !== prevDep) {
          const prevIsUnit = prevDep !== 'battle' && !SET_DEPENDENCIES.includes(prevDep)
          const nextIsUnit = nextDep !== 'battle' && !SET_DEPENDENCIES.includes(nextDep)
          if (trigger.condition === CASTING_ABILITY_CONDITION
            && (nextDep === 'self' || nextDep === 'target-enemy')) {
            if (nextDep === 'self' && next.comparator === HOLD_BASIC_COMPARATOR) next.comparator = 'is-inactive'
            return next
          }
          if (trigger.condition === CASTING_REMAINING_SECONDS_CONDITION
            && (nextDep === 'self' || nextDep === 'target-enemy')) {
            return next
          }
          if (prevIsUnit && nextIsUnit
            && trigger.condition !== CASTING_ABILITY_CONDITION
            && trigger.condition !== CASTING_REMAINING_SECONDS_CONDITION) {
            return next
          }
          next.abilityId = undefined
          if (nextDep === 'battle') {
            next.condition = 'elapsed-seconds'
            next.comparator = 'greater-than-equal'
            next.value = 10
            next.buffId = null
          } else if (SET_DEPENDENCIES.includes(nextDep)) {
            next.condition = 'lowest-hp-percentage'
            next.comparator = 'less-than-equal'
            next.value = 75
            next.buffId = null
          } else {
            next.condition = 'current-hp-percentage'
            next.comparator = 'less-than-equal'
            next.value = 50
            next.buffId = null
          }
          return next
        }
      }

      // 条件切换时收敛比较方式与阈值
      if (patch.condition !== undefined && patch.condition !== trigger.condition) {
        next.abilityId = undefined
        if (BOOL_CONDITIONS.includes(patch.condition)) {
          next.comparator = 'is-active'
          next.value = patch.condition === CASTING_ABILITY_CONDITION ? 0 : 1
          next.buffId = null
        } else if (patch.condition === CASTING_REMAINING_SECONDS_CONDITION) {
          next.comparator = 'less-than-equal'
          next.value = 1.5
          next.buffId = null
        } else if (patch.condition === 'buff-stacks') {
          next.comparator = 'equal'
          next.value = 0
          next.buffId = next.buffId ?? defaultBuffId
        } else if (patch.condition === 'elapsed-seconds') {
          next.comparator = 'greater-than-equal'
          next.value = 10
          next.buffId = null
        } else if (patch.condition.endsWith('-count')) {
          next.comparator = 'greater-than-equal'
          next.value = 2
          next.buffId = null
        } else {
          next.comparator = patch.condition.includes('percentage') ? 'less-than-equal' : 'greater-than-equal'
          next.value = patch.condition.includes('percentage') ? 50 : 1
          next.buffId = null
        }
      }
      return next
    }))
  }

  const updateLogic = (index: number, logic: CombatTriggerLogic) => {
    if (index <= 0) return
    applyFormTriggers(current => current.map((trigger, triggerIndex) => (
      triggerIndex === index
        ? (logic === 'or' ? { ...trigger, logic: 'or' } : { ...trigger, logic: undefined })
        : trigger
    )))
  }

  const resolveTriggerReferenceName = (trigger: CombatTrigger): string | undefined => (
    trigger.condition === CASTING_ABILITY_CONDITION
      ? castingOptions.find(ability => ability.id === trigger.abilityId)?.label
      : buffOptions.find(buff => buff.id === trigger.buffId)?.label
  )

  // 格式化当前条件的自然语言总结文本（含 AND 优先于 OR 的智能分组括号）
  const ruleDescriptions = useMemo(() => triggers.map(trigger => describeCombatTrigger(
    trigger,
    resolveTriggerReferenceName(trigger),
  )), [buffOptions, castingOptions, triggers])

  const summary = useMemo(
    () => describeCombatTriggerList(triggers, resolveTriggerReferenceName),
    [buffOptions, castingOptions, triggers],
  )

  const castingSelectionMissing = triggers.some(rule => rule.condition === CASTING_ABILITY_CONDITION
    && !castingOptions.some(option => option.id === rule.abilityId))

  const handleCopyAll = async () => {
    const payload = triggers.length === 0 ? t('combat.trigger.unconditionalToken') : serializedTriggersText
    const copied = await writeClipboardText(payload)
    if (copied) showFeedback('success', t('combat.trigger.copiedAll'))
    else showFeedback('error', t('combat.trigger.clipboardWriteFailed'))
  }

  const handlePasteAll = async () => {
    const raw = await readClipboardText()
    if (raw === null) {
      setTextPanelOpen(true)
      showFeedback('error', t('combat.trigger.clipboardReadFallbackAll'))
      window.setTimeout(() => textAreaRef.current?.focus(), 0)
      return
    }
    const parsed = parseCombatTriggersText(raw, codecContext)
    if (!parsed.ok) {
      setTextPanelOpen(true)
      setTextDraft(raw)
      setTextDirty(true)
      showFeedback('error', parsed.error)
      return
    }
    applyFormTriggers(() => parsed.triggers)
    showFeedback('success', t('combat.trigger.pastedAll', { count: formatNumber(parsed.triggers.length) }))
  }

  const handleApplyTextDraft = () => {
    if (!parsedTextDraft.ok) {
      showFeedback('error', parsedTextDraft.error)
      return
    }
    applyFormTriggers(() => parsedTextDraft.triggers)
    showFeedback('success', t('combat.trigger.appliedText', { count: formatNumber(parsedTextDraft.triggers.length) }))
  }

  const handleCopySingle = async (index: number) => {
    const rule = triggers[index]
    if (!rule) return
    const text = formatSingleCombatTriggerText(rule, codecContext)
    const copied = await writeClipboardText(text)
    if (copied) showFeedback('success', t('combat.trigger.copiedSingle', { n: formatNumber(index + 1) }))
    else showFeedback('error', t('combat.trigger.clipboardWriteFailed'))
  }

  const applySingleReplacement = (index: number, raw: string): boolean => {
    const parsed = parseSingleCombatTriggerText(raw, codecContext)
    if (!parsed.ok) {
      setInlinePasteIndex(index)
      setInlinePasteValue(raw)
      setInlinePasteError(parsed.error)
      return false
    }
    applyFormTriggers(current => current.map((item, itemIndex) => {
      if (itemIndex !== index) return item
      const preservedLogic = itemIndex > 0 && item.logic === 'or' ? 'or' as const : undefined
      return preservedLogic ? { ...parsed.trigger, logic: preservedLogic } : { ...parsed.trigger }
    }))
    setInlinePasteIndex(null)
    setInlinePasteValue('')
    setInlinePasteError(null)
    showFeedback('success', t('combat.trigger.pastedSingle', { n: formatNumber(index + 1) }))
    return true
  }

  const handlePasteSingle = async (index: number) => {
    const raw = await readClipboardText()
    if (raw === null) {
      setInlinePasteIndex(index)
      setInlinePasteValue('')
      setInlinePasteError(t('combat.trigger.clipboardReadFallbackSingle'))
      return
    }
    applySingleReplacement(index, raw)
  }

  return (
    <Modal open={open} labelledBy={titleId} onClose={onClose} size="large" className="combat-trigger-modal">
      <div className="combat-trigger-editor" ref={editor}>
        <header className="modal-header">
          <div>
            <h2 id={titleId}>{title}</h2>
            <p className="combat-trigger-hint">
              {t('game.trigger.editor.hint', { max: formatNumber(maxTriggers) })}
            </p>
            {modeHint && (
              <p className={`combat-trigger-mode-hint combat-trigger-mode-hint--${modeHintTone}`}>
                {modeHint}
              </p>
            )}
          </div>
        </header>

        <div className="combat-trigger-summary-bar">
          <span className="combat-trigger-summary-tag">{t('combat.trigger.ruleOverview')}</span>
          <span
            className="combat-trigger-summary-text"
            title={summary || t('combat.trigger.unconditionalSummary')}
          >
            {summary || t('combat.trigger.unconditionalSummary')}
          </span>
          <div className="combat-trigger-summary-tools">
            <button
              className="combat-trigger-tool-btn"
              onClick={() => void handleCopyAll()}
              type="button"
            >{t('combat.trigger.copyAll')}</button>
            <button
              className="combat-trigger-tool-btn"
              onClick={() => void handlePasteAll()}
              type="button"
            >{t('combat.trigger.pasteAll')}</button>
            <button
              aria-expanded={textPanelOpen}
              className={`combat-trigger-tool-btn${textPanelOpen ? ' is-active' : ''}`}
              onClick={() => setTextPanelOpen(prev => !prev)}
              type="button"
            >
              {t('combat.trigger.textEditToggle')}
              <span className="combat-trigger-tool-caret" aria-hidden="true">{textPanelOpen ? '▴' : '▾'}</span>
            </button>
          </div>
        </div>

        {feedback && (
          <div
            className={`combat-trigger-feedback combat-trigger-feedback--${feedback.tone}`}
            role={feedback.tone === 'error' ? 'alert' : 'status'}
          >
            {feedback.message}
          </div>
        )}

        {textPanelOpen && (
          <section className="combat-trigger-text-panel" aria-label={t('combat.trigger.textPanelAria')}>
            <div className="combat-trigger-text-head">
              <label className="combat-trigger-text-label" htmlFor={textAreaId}>
                {t('combat.trigger.textPanelTitle')}
              </label>
              <span className="combat-trigger-text-hint">
                {t('combat.trigger.textPanelHint')}
              </span>
            </div>
            <textarea
              id={textAreaId}
              ref={textAreaRef}
              className={`combat-trigger-textarea${!parsedTextDraft.ok ? ' is-invalid' : ''}`}
              rows={Math.max(3, Math.min(6, triggers.length + 1))}
              spellCheck={false}
              placeholder={t('combat.trigger.textPlaceholder')}
              value={textDraft}
              onChange={event => {
                setTextDraft(event.target.value)
                setTextDirty(true)
              }}
              onKeyDown={event => {
                if (isImeComposingKeyEvent(event.nativeEvent)) return
                if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                  event.preventDefault()
                  handleApplyTextDraft()
                }
              }}
            />
            <div className="combat-trigger-text-footer">
              <span
                className={`combat-trigger-text-status${parsedTextDraft.ok ? ' is-valid' : ' is-invalid'}`}
                role={parsedTextDraft.ok ? 'status' : 'alert'}
              >
                {parsedTextDraft.ok
                  ? (textDirty
                      ? t('combat.trigger.textReadyApply', { count: formatNumber(parsedTextDraft.triggers.length) })
                      : t('combat.trigger.textSynced', { count: formatNumber(parsedTextDraft.triggers.length) }))
                  : parsedTextDraft.error}
              </span>
              <div className="combat-trigger-text-actions">
                {textDirty && (
                  <button
                    className="combat-trigger-tool-btn"
                    onClick={() => {
                      setTextDraft(serializedTriggersText)
                      setTextDirty(false)
                    }}
                    type="button"
                  >{t('combat.trigger.revertText')}</button>
                )}
                <button
                  className="combat-trigger-tool-btn combat-trigger-tool-btn--primary"
                  disabled={!parsedTextDraft.ok || !textDirty}
                  onClick={handleApplyTextDraft}
                  type="button"
                >{t('combat.trigger.applyText')}</button>
              </div>
            </div>
          </section>
        )}

        <div className="combat-trigger-list">
          {triggers.length === 0 && (
            <p className="combat-trigger-empty">{t('game.trigger.editor.empty')}</p>
          )}
          {triggers.map((trigger, index) => {
            const percentage = trigger.condition.includes('percentage')
            const isBuff = trigger.condition === 'buff-stacks'
            const isDebuffCount = trigger.condition === 'debuff-count'
            const isDebuffStacks = trigger.condition === 'debuff-stacks'
            const isCasting = trigger.condition === CASTING_ABILITY_CONDITION
            const isCastingRemaining = trigger.condition === CASTING_REMAINING_SECONDS_CONDITION
            const isBool = BOOL_CONDITIONS.includes(trigger.condition)
            const isTime = trigger.condition === 'elapsed-seconds' || isCastingRemaining
            const isCount = trigger.condition.endsWith('-count')
            const unit = percentage
              ? '%'
              : isBuff || isDebuffStacks
                ? t('combat.trigger.buffStackUnit')
                : isTime
                  ? t('combat.trigger.secondUnit')
                  : isDebuffCount
                    ? t('combat.trigger.debuffCountUnit')
                    : isCount
                      ? t('combat.trigger.unitUnit')
                      : t('combat.trigger.pointUnit')

            // 规范化当前 dependency，保证选中回显匹配
            const depValue = normalizeDep(trigger.dependency)
            const rowLogic: CombatTriggerLogic = index > 0 && trigger.logic === 'or' ? 'or' : 'and'

            // 二级条件候选列表（根据一级对象智能联动）
            let conditionOptions: readonly TriggerSelectOption[]
            if (depValue === 'battle') {
              conditionOptions = [
                { id: 'elapsed-seconds', label: t('game.trigger.condition.elapsed-seconds'), subtitle: t('combat.trigger.subtitle.elapsedSeconds') },
              ]
            } else if (SET_DEPENDENCIES.includes(depValue)) {
              conditionOptions = [
                { id: 'lowest-hp-percentage', label: t('game.trigger.condition.lowest-hp-percentage'), subtitle: t('combat.trigger.subtitle.lowestHpPercentage') },
                { id: 'highest-hp-percentage', label: t('game.trigger.condition.highest-hp-percentage'), subtitle: t('combat.trigger.subtitle.highestHpPercentage') },
                { id: 'total-hp-percentage', label: t('game.trigger.condition.total-hp-percentage'), subtitle: t('combat.trigger.subtitle.totalHpPercentage') },
                { id: 'total-mana-percentage', label: t('game.trigger.condition.total-mana-percentage'), subtitle: t('combat.trigger.subtitle.totalManaPercentage') },
                { id: 'alive-count', label: t('game.trigger.condition.alive-count'), subtitle: t('combat.trigger.subtitle.aliveCount') },
                { id: 'total-count', label: t('game.trigger.condition.total-count'), subtitle: t('combat.trigger.subtitle.totalCount') },
                { id: 'dead-count', label: t('game.trigger.condition.dead-count'), subtitle: t('combat.trigger.subtitle.deadCount') },
                { id: 'has-summon', label: t('game.trigger.condition.has-summon'), subtitle: t('combat.trigger.subtitle.hasSummon') },
                { id: 'has-elite', label: t('game.trigger.condition.has-elite'), subtitle: t('combat.trigger.subtitle.hasElite') },
                { id: 'has-boss', label: t('game.trigger.condition.has-boss'), subtitle: t('combat.trigger.subtitle.hasBoss') },
                { id: 'has-player', label: t('game.trigger.condition.has-player'), subtitle: t('combat.trigger.subtitle.hasPlayer') },
              ]
            } else {
              conditionOptions = [
                { id: 'current-hp-percentage', label: t('game.trigger.condition.current-hp-percentage') },
                { id: 'missing-hp-percentage', label: t('game.trigger.condition.missing-hp-percentage') },
                { id: 'current-mana-percentage', label: t('game.trigger.condition.current-mana-percentage') },
                { id: 'missing-mana-percentage', label: t('game.trigger.condition.missing-mana-percentage') },
                { id: 'current-hp', label: t('game.trigger.condition.current-hp') },
                { id: 'missing-hp', label: t('game.trigger.condition.missing-hp') },
                { id: 'current-mana', label: t('game.trigger.condition.current-mana') },
                { id: 'missing-mana', label: t('game.trigger.condition.missing-mana') },
                { id: 'buff-stacks', label: t('game.trigger.condition.buff-stacks'), subtitle: t('combat.trigger.subtitle.buffStacks') },
                { id: 'debuff-count', label: t('game.trigger.condition.debuff-count'), subtitle: t('combat.trigger.subtitle.debuffCount') },
                { id: 'debuff-stacks', label: t('game.trigger.condition.debuff-stacks'), subtitle: t('combat.trigger.subtitle.debuffStacks') },
                ...(depValue === 'self' || depValue === 'target-enemy'
                  ? [
                      { id: CASTING_ABILITY_CONDITION, label: t('game.trigger.condition.casting-ability') },
                      {
                        id: CASTING_REMAINING_SECONDS_CONDITION,
                        label: t('game.trigger.condition.casting-remaining-seconds'),
                        subtitle: t('combat.trigger.subtitle.castingRemainingSeconds'),
                      },
                    ]
                  : []),
                { id: 'stun-status', label: t('game.trigger.condition.stun-status'), subtitle: t('combat.trigger.subtitle.stunStatus') },
                { id: 'blind-status', label: t('game.trigger.condition.blind-status'), subtitle: t('combat.trigger.subtitle.blindStatus') },
                { id: 'silence-status', label: t('game.trigger.condition.silence-status'), subtitle: t('combat.trigger.subtitle.silenceStatus') },
                { id: 'is-summon', label: t('game.trigger.condition.is-summon'), subtitle: t('combat.trigger.subtitle.isSummon') },
                { id: 'is-elite', label: t('game.trigger.condition.is-elite'), subtitle: t('combat.trigger.subtitle.isElite') },
                { id: 'is-boss', label: t('game.trigger.condition.is-boss'), subtitle: t('combat.trigger.subtitle.isBoss') },
                { id: 'is-player', label: t('game.trigger.condition.is-player'), subtitle: t('combat.trigger.subtitle.isPlayer') },
              ]
            }

            // 比较器候选列表（布尔型 vs 数值型）
            let comparatorOptions: readonly TriggerSelectOption[]
            if (isCasting) {
              comparatorOptions = [
                { id: 'is-active', label: t('combat.trigger.castingActive') },
                { id: 'is-inactive', label: t('combat.trigger.castingInactive') },
                ...(allowBasicAttackHold && depValue === 'target-enemy'
                  ? [{ id: HOLD_BASIC_COMPARATOR, label: t('combat.trigger.castingHoldBasic'),
                      subtitle: t('combat.trigger.castingHoldHint') }]
                  : []),
              ]
            } else if (trigger.condition.startsWith('is-')) {
              comparatorOptions = [
                { id: 'is-active', label: t('combat.trigger.boolYes') },
                { id: 'is-inactive', label: t('combat.trigger.boolNo') },
              ]
            } else if (trigger.condition.startsWith('has-')) {
              comparatorOptions = [
                { id: 'is-active', label: t('combat.trigger.boolHave') },
                { id: 'is-inactive', label: t('combat.trigger.boolNone') },
              ]
            } else if (
              trigger.condition === 'stun-status'
              || trigger.condition === 'blind-status'
              || trigger.condition === 'silence-status'
            ) {
              comparatorOptions = [
                { id: 'is-active', label: t('game.trigger.comparator.is-active') },
                { id: 'is-inactive', label: t('game.trigger.comparator.is-inactive') },
              ]
            } else if (isBuff) {
              comparatorOptions = [
                { id: 'equal', label: t('game.trigger.comparator.equal') },
                { id: 'greater-than', label: t('game.trigger.comparator.greater-than') },
                { id: 'greater-than-equal', label: t('game.trigger.comparator.greater-than-equal') },
                { id: 'less-than-equal', label: t('game.trigger.comparator.less-than-equal') },
                { id: 'less-than', label: t('game.trigger.comparator.less-than') },
              ]
            } else {
              comparatorOptions = [
                { id: 'less-than-equal', label: t('game.trigger.comparator.less-than-equal') },
                { id: 'less-than', label: t('game.trigger.comparator.less-than') },
                { id: 'greater-than-equal', label: t('game.trigger.comparator.greater-than-equal') },
                { id: 'greater-than', label: t('game.trigger.comparator.greater-than') },
                { id: 'equal', label: t('game.trigger.comparator.equal') },
              ]
            }

            return (
              <Fragment key={index}>
                {index > 0 && (
                  <div className={`combat-trigger-logic-row${rowLogic === 'or' ? ' is-or' : ''}`}>
                    <span className="combat-trigger-logic-line" aria-hidden="true" />
                    <div
                      className="combat-trigger-logic-toggle"
                      role="group"
                      aria-label={t('combat.trigger.logicAria', { n: formatNumber(index + 1) })}
                    >
                      <button
                        aria-pressed={rowLogic === 'and'}
                        className={`combat-trigger-logic-btn${rowLogic === 'and' ? ' is-active' : ''}`}
                        onClick={() => updateLogic(index, 'and')}
                        type="button"
                      >{t('combat.trigger.logicAnd')}</button>
                      <button
                        aria-pressed={rowLogic === 'or'}
                        className={`combat-trigger-logic-btn combat-trigger-logic-btn--or${rowLogic === 'or' ? ' is-active' : ''}`}
                        onClick={() => updateLogic(index, 'or')}
                        type="button"
                      >{t('combat.trigger.logicOr')}</button>
                    </div>
                    <span className="combat-trigger-logic-line" aria-hidden="true" />
                  </div>
                )}

                <section className={`combat-trigger-card${rowLogic === 'or' ? ' is-or-start' : ''}`}>
                  <header className="combat-trigger-card-header">
                    <span className="combat-trigger-index">
                      {t('combat.trigger.indexLabel', { n: formatNumber(index + 1) })}
                    </span>
                    <span className="combat-trigger-preview" title={ruleDescriptions[index]}>
                      {ruleDescriptions[index]}
                    </span>
                    <div className="combat-trigger-card-actions">
                      <button
                        aria-label={t('combat.trigger.copySingleAria', { n: formatNumber(index + 1) })}
                        className="combat-trigger-card-action-btn"
                        onClick={() => void handleCopySingle(index)}
                        title={t('combat.trigger.copySingle')}
                        type="button"
                      >{t('combat.trigger.copySingle')}</button>
                      <button
                        aria-label={t('combat.trigger.pasteSingleAria', { n: formatNumber(index + 1) })}
                        className={`combat-trigger-card-action-btn${inlinePasteIndex === index ? ' is-active' : ''}`}
                        onClick={() => void handlePasteSingle(index)}
                        title={t('combat.trigger.pasteSingle')}
                        type="button"
                      >{t('combat.trigger.pasteSingle')}</button>
                      <button
                        aria-label={t('combat.trigger.removeAria', { n: formatNumber(index + 1) })}
                        className="combat-trigger-remove"
                        onClick={() => {
                          setInlinePasteIndex(prev => {
                            if (prev === null) return null
                            if (prev === index) {
                              setInlinePasteValue('')
                              setInlinePasteError(null)
                              return null
                            }
                            return prev > index ? prev - 1 : prev
                          })
                          applyFormTriggers(current => current.filter((_, triggerIndex) => triggerIndex !== index))
                        }}
                        type="button"
                      >×</button>
                    </div>
                  </header>

                  {inlinePasteIndex === index && (
                    <div className="combat-trigger-inline-paste">
                      <input
                        autoFocus
                        className="combat-trigger-inline-paste-input"
                        placeholder={t('combat.trigger.inlinePastePlaceholder')}
                        type="text"
                        value={inlinePasteValue}
                        onChange={event => {
                          setInlinePasteValue(event.target.value)
                          setInlinePasteError(null)
                        }}
                        onKeyDown={event => {
                          if (isImeComposingKeyEvent(event.nativeEvent)) return
                          if (event.key === 'Enter') {
                            event.preventDefault()
                            applySingleReplacement(index, inlinePasteValue)
                          } else if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setInlinePasteIndex(null)
                            setInlinePasteValue('')
                            setInlinePasteError(null)
                          }
                        }}
                      />
                      <button
                        className="combat-trigger-tool-btn combat-trigger-tool-btn--primary"
                        onClick={() => applySingleReplacement(index, inlinePasteValue)}
                        type="button"
                      >{t('combat.trigger.replaceSingle')}</button>
                      <button
                        className="combat-trigger-tool-btn"
                        onClick={() => {
                          setInlinePasteIndex(null)
                          setInlinePasteError(null)
                        }}
                        type="button"
                      >{t('combat.trigger.cancelInlinePaste')}</button>
                      {inlinePasteError && (
                        <span className="combat-trigger-inline-paste-error" role="alert">
                          {inlinePasteError}
                        </span>
                      )}
                    </div>
                  )}

                  <div className={`combat-trigger-fields${isBuff ? ' has-buff' : ''}${isBool ? ' is-bool' : ''}`}>
                    <TriggerSelectField
                      className="combat-trigger-field--dep"
                      label={t('combat.trigger.dependencyLabel')}
                      onSelect={value => updateTrigger(index, { dependency: value as CombatTriggerDependency })}
                      options={[
                        { id: 'self', label: t('game.trigger.dependency.self') },
                        { id: 'target-enemy', label: t('game.trigger.dependency.target-enemy'), subtitle: t('combat.trigger.subtitle.targetEnemy') },
                        { id: 'ally-lowest-hp', label: t('game.trigger.dependency.ally-lowest-hp'), subtitle: t('combat.trigger.subtitle.allyLowestHp') },
                        { id: 'ally-highest-hp', label: t('game.trigger.dependency.ally-highest-hp'), subtitle: t('combat.trigger.subtitle.allyHighestHp') },
                        { id: 'enemy-lowest-hp', label: t('game.trigger.dependency.enemy-lowest-hp'), subtitle: t('combat.trigger.subtitle.enemyLowestHp') },
                        { id: 'enemy-highest-hp', label: t('game.trigger.dependency.enemy-highest-hp'), subtitle: t('combat.trigger.subtitle.enemyHighestHp') },
                        { id: 'allies', label: t('game.trigger.dependency.allies'), subtitle: t('combat.trigger.subtitle.allies') },
                        { id: 'enemies', label: t('game.trigger.dependency.enemies'), subtitle: t('combat.trigger.subtitle.enemies') },
                        { id: 'battle', label: t('game.trigger.dependency.battle'), subtitle: t('combat.trigger.subtitle.battle') },
                      ]}
                      value={depValue}
                    />

                    <TriggerSelectField
                      className="combat-trigger-field--cond"
                      label={t('combat.trigger.conditionLabel')}
                      onSelect={value => updateTrigger(index, { condition: value as CombatTriggerCondition })}
                      options={conditionOptions}
                      value={trigger.condition}
                    />

                    {isBuff && (
                      <TriggerSelectField
                        className="combat-trigger-field--buff"
                        label={t('combat.trigger.buffLabel')}
                        onSelect={value => updateTrigger(index, { buffId: value || null })}
                        options={buffOptions}
                        searchLabel={t('combat.trigger.searchBuff')}
                        value={trigger.buffId ?? defaultBuffId ?? ''}
                      />
                    )}

                    {isCasting && (
                      <TriggerSelectField
                        label={t('combat.trigger.abilityLabel')}
                        onSelect={abilityId => updateTrigger(index, { abilityId })}
                        options={castingOptions}
                        placeholder={t('combat.trigger.unspecifiedAbility')}
                        searchLabel={t('combat.trigger.searchAbility')}
                        value={trigger.abilityId ?? ''}
                      />
                    )}

                    <TriggerSelectField
                      className="combat-trigger-field--comp"
                      label={t('combat.trigger.comparatorLabel')}
                      onSelect={value => updateTrigger(index, { comparator: value as CombatTriggerComparator })}
                      options={comparatorOptions}
                      value={trigger.comparator}
                    />

                    {!isBool && (
                      <TriggerValueField
                        className="combat-trigger-field--val"
                        label={percentage ? t('combat.trigger.thresholdPercent') : t('combat.trigger.threshold')}
                        value={trigger.value}
                        unit={unit}
                        min={0}
                        max={percentage ? 100 : undefined}
                        step={isCastingRemaining ? 0.1 : percentage ? 0.5 : 1}
                        onChange={value => updateTrigger(index, { value })}
                      />
                    )}
                  </div>
                </section>
              </Fragment>
            )
          })}
        </div>

        <footer className="combat-trigger-actions">
          <button
            disabled={triggers.length >= maxTriggers}
            onClick={() => applyFormTriggers(current => [
              ...current,
              {
                dependency: 'self',
                condition: 'current-hp-percentage',
                comparator: 'less-than-equal',
                value: 50,
              },
            ])}
            type="button"
          >{t('combat.trigger.addCondition')}</button>
          <button
            onClick={() => {
              saveRules(null)
            }}
            type="button"
          >{t('combat.trigger.clearAll')}</button>
          {onFollowCurrent && followCurrentLabel && (
            <button
              disabled={isFollowingCurrent}
              onClick={() => {
                onFollowCurrent()
                onClose()
              }}
              type="button"
            >{followCurrentLabel}</button>
          )}
          <button
            onClick={() => {
              if (!onUseDefaults) {
                applyFormTriggers(() => cloneTriggers(defaultTriggers ?? []))
                return
              }
              onUseDefaults()
              onClose()
            }}
            type="button"
          >{t('combat.trigger.resetDefault')}</button>
          <span>{t('combat.trigger.andHint', { count: formatNumber(triggers.length), max: formatNumber(maxTriggers) })}</span>
          <button
            className="primary"
            disabled={!textDirty && castingSelectionMissing}
            onClick={() => {
              let finalTriggers = triggers
              if (textDirty) {
                const parsed = parseCombatTriggersText(textDraft, codecContext)
                if (!parsed.ok) {
                  setTextPanelOpen(true)
                  showFeedback('error', parsed.error)
                  window.setTimeout(() => textAreaRef.current?.focus(), 0)
                  return
                }
                finalTriggers = normalizeTriggersForStorage(parsed.triggers)
                setTriggers(finalTriggers)
                setTextDirty(false)
              } else if (castingSelectionMissing) {
                return
              }
              saveRules(normalizeTriggersForStorage(finalTriggers))
            }}
            type="button"
          >{t('combat.trigger.save')}</button>
        </footer>
      </div>
    </Modal>
  )
}
