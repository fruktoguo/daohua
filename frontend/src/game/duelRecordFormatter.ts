import type { LogSegment } from '../logging/gameLogService'
import { getT } from '../i18n/index.ts'
import { isExternalLocaleActive, resolveAssetName, resolveEntityName, resolveLocalizedEntityName, stripPerCasterBuffSuffix } from './entityNames.ts'
import { formatUnitNumber } from './unitNumberFormat.ts'
import type {
  CombatAbilityDefinition,
  CombatEquipmentDefinition,
  DuelBattleRecordDto,
  DuelRecordEffectDto,
  ItemDefinition,
  TriggerBuffOption,
} from './types'

export interface DuelRecordCatalog {
  abilities: ReadonlyArray<CombatAbilityDefinition>
  items: ReadonlyArray<ItemDefinition>
  equipment?: ReadonlyArray<CombatEquipmentDefinition>
  buffs?: ReadonlyArray<TriggerBuffOption>
  traits?: Readonly<Record<string, { name: string }>>
}

export type DuelRecordTranslator = (key: string, params?: Record<string, string | number>) => string

export interface FormattedDuelAction {
  index: number
  atSeconds: number
  isAllyActor: boolean
  segments: LogSegment[]
}

const HIT_FLAG_DODGE = 1 << 1
const HIT_FLAG_CRIT = 1 << 2
const HIT_FLAG_BREAK = 1 << 3
const HIT_FLAG_PARRY = 1 << 4

const EFFECT_DAMAGE = 0
const EFFECT_HEAL = 1
const EFFECT_MANA_RESTORE = 2
const EFFECT_BUFF_GRANT = 3
const EFFECT_HP_DRAIN = 4
const EFFECT_MANA_DRAIN = 5
const EFFECT_REFLECT = 6
const EFFECT_TRAIT_BURST = 7
const EFFECT_FORMATION_STRIKE = 8
const EFFECT_UPKEEP_COST = 9
const EFFECT_DOWNED = 10

const ACTION_BASIC_ATTACK = 0
const ACTION_FORMATION = 3
const ACTION_TRAIT = 4
const ACTION_PERIODIC = 5

function formatRecordNumber(value: number, showDecimals = true): string {
  return formatUnitNumber(value, { showDecimals })
}

/** 解析斗法参战单位名称：过滤裸内部键（monster:/enemy./sideA:/sideB:/player:）并走多语言兜底。 */
export function resolveDuelUnitName(rawName: string | null | undefined, t: DuelRecordTranslator = getT()): string {
  const raw = rawName?.trim() ?? ''
  if (!raw) return t('common.unknownName.character')
  if (raw.startsWith('monster:') || raw.startsWith('enemy.')) {
    const clean = raw.startsWith('monster:') ? raw.slice(8) : raw
    const colonIdx = clean.indexOf(':')
    const baseEnemyId = colonIdx > 0 ? clean.slice(0, colonIdx) : clean
    return resolveLocalizedEntityName(t, 'enemy', baseEnemyId)
  }
  if (raw.startsWith('enemy:')) {
    return t('common.unknownName.enemy')
  }
  if (
    raw === 'player'
    || raw.startsWith('player:')
    || raw.startsWith('sideA:')
    || raw.startsWith('sideB:')
    || raw.startsWith('ally:')
  ) {
    return t('common.unknownName.character')
  }
  return resolveEntityName(t, 'character', '', raw)
}

function resolveUnitName(record: DuelBattleRecordDto, index: number, t: DuelRecordTranslator): string {
  return resolveDuelUnitName(record.u[index]?.n, t)
}

/**
 * 判断道号/单位名是否包含数字或 `[[` 标记：
 * 含数字或方括号的道号若直接混入纯文本段，会被 `<ValueText>` 误拆为数值胶囊或伪标记，
 * 因此仅对这类名称隔离为 `character` 引用段，纯汉字/字母常规名称维持原纯文本段。
 */
function needsUnitNameIsolation(name: string): boolean {
  return /\d|\[\[/.test(name)
}

interface UnitTokenAllocator {
  bind(name: string): string
  pushText(segments: LogSegment[], rendered: string): void
}

function createUnitTokenAllocator(): UnitTokenAllocator {
  const tokens: string[] = []
  const names: string[] = []
  return {
    bind(name: string): string {
      if (!needsUnitNameIsolation(name)) return name
      const token = `\u0000DUEL_UNIT_${tokens.length}\u0000`
      tokens.push(token)
      names.push(name)
      return token
    },
    pushText(segments: LogSegment[], rendered: string): void {
      if (!rendered) return
      if (tokens.length === 0 || !rendered.includes('\u0000DUEL_UNIT_')) {
        segments.push({ type: 'text', value: rendered })
        return
      }
      const parts = rendered.split(/\u0000DUEL_UNIT_(\d+)\u0000/)
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        if (i % 2 === 0) {
          if (part) segments.push({ type: 'text', value: part })
        } else {
          const idx = Number(part)
          const label = names[idx] ?? ''
          if (label) {
            segments.push({ type: 'reference', kind: 'character', id: '', label })
          }
        }
      }
    },
  }
}

function resolveDefId(record: DuelBattleRecordDto, defIndex: number | null | undefined): string | null {
  if (defIndex === null || defIndex === undefined || defIndex < 0 || defIndex >= record.defs.length) return null
  return record.defs[defIndex] || null
}

function resolveElementLabel(element: number | undefined, t: DuelRecordTranslator): string {
  switch (element) {
    case 1: return t('combat.stats.duelRecordElementMetal')
    case 2: return t('combat.stats.duelRecordElementWood')
    case 3: return t('combat.stats.duelRecordElementWater')
    case 4: return t('combat.stats.duelRecordElementFire')
    case 5: return t('combat.stats.duelRecordElementEarth')
    default: return ''
  }
}

function resolveDamageTypeLabel(damageKind: number | undefined, element: number | undefined, t: DuelRecordTranslator): string {
  const elem = resolveElementLabel(element, t)
  switch (damageKind) {
    case 1: return `${elem}${t('combat.stats.duelRecordDamageTypeSpell')}`
    case 2: return t('combat.stats.duelRecordDamageTypeTrue')
    default: return `${elem}${t('combat.stats.duelRecordDamageTypePhysical')}`
  }
}

/** 观战事件只有来源标识，斗法记录还可按目录识别无前缀的实体。 */
export function combatSourceKind(id: string) {
  if (id.startsWith('item.') || id.startsWith('equipment.')) return 'item'
  if (id.startsWith('trait.')) return 'trait'
  if (id === 'status.shield' || id.startsWith('buff.') || id.startsWith('formation.') || id.startsWith('ability-buff:')) return 'buff'
  return 'ability'
}

function buildEntitySegment(
  defId: string,
  catalog: DuelRecordCatalog,
  t: DuelRecordTranslator,
  overrideLabel?: string | null,
): LogSegment {
  const baseDefId = stripPerCasterBuffSuffix(defId)
  const kind = combatSourceKind(baseDefId)
  const ability = catalog.abilities.find(a => a.abilityId === defId)
  if (ability) {
    const localizedOverride = overrideLabel
      ? (isExternalLocaleActive() && ability.yixingMorphName
          ? t(`game.ability.${defId}.morphName`)
          : overrideLabel)
      : undefined
    const safeOverride = localizedOverride && !localizedOverride.startsWith('game.ability.')
      ? localizedOverride
      : (!isExternalLocaleActive() ? overrideLabel : undefined)
    return {
      type: 'reference',
      kind: 'ability',
      id: defId,
      label: safeOverride || resolveLocalizedEntityName(t, 'ability', defId, ability.name),
    }
  }
  const safeOverride = !isExternalLocaleActive() ? (overrideLabel || undefined) : undefined
  const item = catalog.items.find(i => i.itemId === defId)
  const equipment = catalog.equipment?.find(eq => eq.equipmentId === defId)
  if (item || equipment || kind === 'item') {
    return {
      type: 'reference',
      kind: 'item',
      id: defId,
      label: safeOverride || resolveAssetName(t, defId, item?.name, equipment?.name),
    }
  }
  const trait = catalog.traits?.[defId]
  if (trait || kind === 'trait') {
    return {
      type: 'reference',
      kind: 'trait',
      id: defId,
      label: safeOverride || resolveLocalizedEntityName(t, 'trait', defId, trait?.name),
    }
  }
  const buff = catalog.buffs?.find(b => b.buffId === baseDefId || b.buffId === defId)
  if (buff || kind === 'buff') {
    let fallbackLabel: string | undefined
    if (baseDefId.startsWith('ability-buff:')) {
      const raw = baseDefId.slice(13)
      fallbackLabel = (raw.startsWith('item.') || raw.startsWith('equipment.'))
        ? resolveAssetName(t, raw, catalog.items.find(i => i.itemId === raw)?.name, catalog.equipment?.find(eq => eq.equipmentId === raw)?.name)
        : resolveLocalizedEntityName(t, 'ability', raw, catalog.abilities.find(a => a.abilityId === raw)?.name)
    }
    return {
      type: 'reference',
      kind: 'buff',
      id: baseDefId,
      label: safeOverride || resolveLocalizedEntityName(t, 'buff', baseDefId, buff?.name, fallbackLabel),
    }
  }
  return {
    type: 'reference',
    kind: 'ability',
    id: defId,
    label: safeOverride || resolveLocalizedEntityName(t, 'ability', defId),
  }
}

function appendMechanicSegments(segments: LogSegment[], flags: number, t: DuelRecordTranslator): void {
  if ((flags & HIT_FLAG_BREAK) !== 0) {
    segments.push({ type: 'text', value: ' ' })
    segments.push({ type: 'reference', kind: 'mechanic', id: 'break', label: t('combat.stats.duelRecordMechanicBreak') })
  }
  if ((flags & HIT_FLAG_PARRY) !== 0) {
    segments.push({ type: 'text', value: ' ' })
    segments.push({ type: 'reference', kind: 'mechanic', id: 'parry', label: t('combat.stats.duelRecordMechanicParry') })
  }
  if ((flags & HIT_FLAG_CRIT) !== 0) {
    segments.push({ type: 'text', value: ' ' })
    segments.push({ type: 'reference', kind: 'mechanic', id: 'crit', label: t('combat.stats.duelRecordMechanicCrit') })
  }
}

function appendEffectClause(
  segments: LogSegment[],
  record: DuelBattleRecordDto,
  effect: DuelRecordEffectDto,
  catalog: DuelRecordCatalog,
  t: DuelRecordTranslator,
  actDefId?: string | null,
): void {
  const units = createUnitTokenAllocator()
  const targetName = units.bind(resolveUnitName(record, effect.tg, t))
  const sourceName = units.bind(resolveUnitName(record, effect.s, t))
  const flags = effect.fl ?? 0
  const val = formatRecordNumber(effect.v ?? 0)
  const defId = resolveDefId(record, effect.df)

  switch (effect.ek) {
    case EFFECT_DAMAGE: {
      const isNestedPassiveDamage = Boolean(defId && defId !== actDefId)
      if ((flags & HIT_FLAG_DODGE) !== 0) {
        if (isNestedPassiveDamage && defId) {
          units.pushText(segments, t('combat.stats.duelRecordFormationStrikeSource', { source: sourceName }))
          segments.push(buildEntitySegment(defId, catalog, t))
          segments.push({ type: 'text', value: ' ' })
        }
        units.pushText(segments, t('combat.stats.duelRecordDodgedBy', { target: targetName }))
        segments.push({ type: 'reference', kind: 'mechanic', id: 'dodge', label: t('combat.stats.duelRecordMechanicDodge') })
        return
      }
      const dmgType = resolveDamageTypeLabel(effect.dk, effect.el, t)
      if (isNestedPassiveDamage && defId) {
        units.pushText(segments, t('combat.stats.duelRecordFormationStrikeSource', { source: sourceName }))
        segments.push(buildEntitySegment(defId, catalog, t))
        units.pushText(segments, t('combat.stats.duelRecordFormationStrikeTarget', { target: targetName, value: val, damageType: dmgType }))
        appendMechanicSegments(segments, flags, t)
        return
      }
      units.pushText(segments, t('combat.stats.duelRecordDealtDamage', { target: targetName, value: val, damageType: dmgType }))
      appendMechanicSegments(segments, flags, t)
      return
    }
    case EFFECT_HEAL: {
      units.pushText(
        segments,
        effect.s === effect.tg
          ? t('combat.stats.duelRecordHealSelf', { value: val })
          : t('combat.stats.duelRecordHealOther', { target: targetName, value: val }),
      )
      return
    }
    case EFFECT_MANA_RESTORE: {
      units.pushText(
        segments,
        effect.s === effect.tg
          ? t('combat.stats.duelRecordManaSelf', { value: val })
          : t('combat.stats.duelRecordManaOther', { target: targetName, value: val }),
      )
      return
    }
    case EFFECT_BUFF_GRANT: {
      units.pushText(
        segments,
        effect.s === effect.tg
          ? t('combat.stats.duelRecordBuffSelf')
          : t('combat.stats.duelRecordBuffOther', { target: targetName }),
      )
      if (defId) {
        segments.push(buildEntitySegment(defId, catalog, t))
      }
      if ((effect.v ?? 0) > 1) {
        segments.push({ type: 'text', value: ` ×${formatRecordNumber(effect.v ?? 0, false)}` })
      }
      return
    }
    case EFFECT_HP_DRAIN: {
      units.pushText(segments, t('combat.stats.duelRecordHpDrain', { source: sourceName, value: val }))
      return
    }
    case EFFECT_MANA_DRAIN: {
      units.pushText(segments, t('combat.stats.duelRecordManaDrain', { target: targetName, value: val }))
      return
    }
    case EFFECT_REFLECT: {
      const dmgType = resolveDamageTypeLabel(effect.dk, effect.el, t)
      units.pushText(segments, t('combat.stats.duelRecordReflect', { source: sourceName, target: targetName, value: val, damageType: dmgType }))
      return
    }
    case EFFECT_TRAIT_BURST: {
      const dmgType = resolveDamageTypeLabel(effect.dk, effect.el, t)
      if (defId) {
        segments.push(buildEntitySegment(defId, catalog, t))
        units.pushText(segments, t('combat.stats.duelRecordTraitBurstPrefix', { target: targetName, value: val, damageType: dmgType }))
      } else {
        units.pushText(segments, t('combat.stats.duelRecordTraitBurstFallback', { target: targetName, value: val, damageType: dmgType }))
      }
      return
    }
    case EFFECT_FORMATION_STRIKE: {
      const dmgType = resolveDamageTypeLabel(effect.dk, effect.el, t)
      units.pushText(segments, t('combat.stats.duelRecordFormationStrikeSource', { source: sourceName }))
      if (defId) {
        segments.push(buildEntitySegment(defId, catalog, t))
      }
      units.pushText(segments, t('combat.stats.duelRecordFormationStrikeTarget', { target: targetName, value: val, damageType: dmgType }))
      return
    }
    case EFFECT_UPKEEP_COST: {
      if (defId) {
        segments.push(buildEntitySegment(defId, catalog, t))
        segments.push({
          type: 'text',
          value: !defId.includes('xuesha') && !defId.includes('xueqihuadun')
            ? t('combat.stats.duelRecordUpkeepMana', { value: val })
            : t('combat.stats.duelRecordUpkeepHp', { value: val }),
        })
      } else {
        segments.push({ type: 'text', value: t('combat.stats.duelRecordUpkeepFallback', { value: val }) })
      }
      return
    }
    case EFFECT_DOWNED: {
      units.pushText(segments, t('combat.stats.duelRecordDowned', { target: targetName }))
      return
    }
  }
}

/**
 * 将单场紧凑斗法记录格式化为带图元引用的前端渲染条目列表。
 * 绝不丢失实体 ID 标识：技能/物品/阵法/特质/状态/机制一律生成 reference 段。
 */
export function formatDuelBattleRecord(
  record: DuelBattleRecordDto,
  catalog: DuelRecordCatalog,
  t: DuelRecordTranslator,
): FormattedDuelAction[] {
  return record.acts.map((act, index) => {
    const actorUnits = createUnitTokenAllocator()
    const actorName = actorUnits.bind(resolveUnitName(record, act.a, t))
    const defId = resolveDefId(record, act.d)
    const overrideName = resolveDefId(record, act.o)
    const segments: LogSegment[] = []

    if (act.k === ACTION_BASIC_ATTACK) {
      actorUnits.pushText(segments, t('combat.stats.duelRecordVerbBasic', { actor: actorName }))
    } else if (act.k === ACTION_PERIODIC) {
      actorUnits.pushText(segments, `${actorName} ${t('combat.stats.duelRecordPeriodicAction')}`)
    } else if (defId) {
      const verbKey = act.k === ACTION_TRAIT
        ? 'combat.stats.duelRecordVerbTrigger'
        : act.k === ACTION_FORMATION
          ? 'combat.stats.duelRecordVerbActivate'
          : 'combat.stats.duelRecordVerbUse'
      actorUnits.pushText(segments, t(verbKey, { actor: actorName }))
      segments.push(buildEntitySegment(defId, catalog, t, overrideName))
    } else {
      actorUnits.pushText(segments, actorName)
    }

    if (act.fx.length > 0) {
      segments.push({ type: 'text', value: t('combat.stats.duelRecordSentenceComma') })
      for (let i = 0; i < act.fx.length; i++) {
        if (i > 0) segments.push({ type: 'text', value: t('combat.stats.duelRecordClauseJoin') })
        const current = act.fx[i]
        const currentDefId = resolveDefId(record, current.df)
        const isPrimaryActionDamage = !currentDefId || currentDefId === defId
        if (current.ek === EFFECT_DAMAGE && isPrimaryActionDamage && ((current.fl ?? 0) & HIT_FLAG_DODGE) === 0) {
          const sameGroupTargets: number[] = [current.tg]
          let sameCount = 1
          while (i + sameCount < act.fx.length) {
            const next = act.fx[i + sameCount]
            if (
              next.ek === EFFECT_DAMAGE
              && next.s === current.s
              && (next.df ?? -1) === (current.df ?? -1)
              && !sameGroupTargets.includes(next.tg)
              && (next.dk ?? 0) === (current.dk ?? 0)
              && (next.el ?? 0) === (current.el ?? 0)
              && (next.fl ?? 0) === (current.fl ?? 0)
              && Math.abs((next.v ?? 0) - (current.v ?? 0)) < 1e-6
            ) {
              sameGroupTargets.push(next.tg)
              sameCount++
            } else {
              break
            }
          }
          if (sameCount > 1) {
            const groupUnits = createUnitTokenAllocator()
            const targetNames = sameGroupTargets
              .map(idx => groupUnits.bind(resolveUnitName(record, idx, t)))
              .join(t('combat.stats.duelRecordListSep'))
            const dmgType = resolveDamageTypeLabel(current.dk, current.el, t)
            groupUnits.pushText(
              segments,
              t('combat.stats.duelRecordDealtDamage', {
                target: targetNames,
                value: formatRecordNumber(current.v ?? 0),
                damageType: dmgType,
              }),
            )
            appendMechanicSegments(segments, current.fl ?? 0, t)
            i += sameCount - 1
            continue
          }
        }
        appendEffectClause(segments, record, current, catalog, t, defId)
      }
    }

    segments.push({ type: 'text', value: t('combat.stats.duelRecordSentenceEnd') })
    return {
      index: index + 1,
      atSeconds: act.t,
      isAllyActor: Boolean(record.u[act.a]?.ally),
      segments,
    }
  })
}
