/**
 * 战斗模拟器战报事件富文本胶囊升级辅助模块。
 *
 * 设计边界：
 * 1. 纯无副作用文本升级层，不改动模拟器引擎产出的原始 SimulatorEventDto.message，保护黄金向量冻结基线；
 * 2. 对已含 `{{kind:id|label}}` 标记的片段保持幂等透传（如 `combat.skill`），绝不重复包裹；
 * 3. 将纯文本事件（`action.completed`、`combat.*`、`dungeon.*`、`auto-use.*`）中的物品、装备、怪物、遭遇、秘境、行动、状态与暴击/闪避机制升级为标准富文本引用胶囊。
 */
import { zhCN } from '../../i18n/locales/zh-CN.ts'
import type { SimulatorCombatUnitStatDto, SimulatorEventDto } from './simulatorTypes.ts'

export type SimulatorRichRefKind =
  | 'item'
  | 'enemy'
  | 'encounter'
  | 'dungeon'
  | 'action'
  | 'ability'
  | 'buff'
  | 'mechanic'

export interface SimulatorMonsterEntityLike {
  enemyId?: string
  monsterId?: string
  id?: string
  name: string
}

export interface SimulatorNamedEntityInput {
  items?: ReadonlyArray<{ itemId?: string; id?: string; name: string }>
  equipment?: ReadonlyArray<{ equipmentId?: string; id?: string; name: string }>
  abilities?: ReadonlyArray<{ abilityId?: string; id?: string; name: string }>
  encounters?: ReadonlyArray<{
    encounterId?: string
    id?: string
    name: string
    enemy?: SimulatorMonsterEntityLike | null
    randomSpawns?: ReadonlyArray<{ enemy?: SimulatorMonsterEntityLike | null }>
    eliteEnemies?: ReadonlyArray<SimulatorMonsterEntityLike>
    bossEnemies?: ReadonlyArray<SimulatorMonsterEntityLike>
    enemies?: ReadonlyArray<SimulatorMonsterEntityLike>
  }>
  maps?: ReadonlyArray<{
    mapId?: string
    id?: string
    name: string
    nodes?: ReadonlyArray<{
      nodeId?: string
      id?: string
      name: string
      monsters?: ReadonlyArray<SimulatorMonsterEntityLike>
      eliteEnemies?: ReadonlyArray<SimulatorMonsterEntityLike>
      bossEnemies?: ReadonlyArray<SimulatorMonsterEntityLike>
      nearbyMonsters?: ReadonlyArray<SimulatorMonsterEntityLike>
    }>
  }>
  dungeons?: ReadonlyArray<{ dungeonId?: string; id?: string; name: string }>
  actions?: ReadonlyArray<{ actionId?: string; id?: string; name: string }>
  buffs?: ReadonlyArray<{ buffId?: string; id?: string; name: string }>
  combatStats?: ReadonlyArray<Pick<SimulatorCombatUnitStatDto, 'unitKey' | 'displayName'>>
}

interface CandidateRef {
  kind: SimulatorRichRefKind
  id: string
  name: string
}

export interface SimulatorEventRichLookup {
  itemsById: ReadonlyMap<string, string>
  itemsByName: ReadonlyMap<string, string>
  enemiesByName: ReadonlyMap<string, string>
  encountersByName: ReadonlyMap<string, string>
  dungeonsByName: ReadonlyMap<string, string>
  actionsByName: ReadonlyMap<string, string>
  abilitiesByName: ReadonlyMap<string, string>
  buffsByName: ReadonlyMap<string, string>
  itemEntries: readonly CandidateRef[]
  combatEntries: readonly CandidateRef[]
  genericEntries: readonly CandidateRef[]
}

const EXISTING_TAG_SPLIT_RE = /(\{\{[^{}]+\}\})/g
const ASCII_ALNUM_RE = /[A-Za-z0-9]/
const ASCII_WORD_CHAR_RE = /[A-Za-z0-9_]/

function hasValidAsciiWordBoundary(
  text: string,
  start: number,
  matchLen: number,
  candidateName: string,
): boolean {
  if (matchLen <= 0) return false
  if (ASCII_ALNUM_RE.test(candidateName[0]) && start > 0 && ASCII_WORD_CHAR_RE.test(text[start - 1])) {
    return false
  }
  const lastChar = candidateName[candidateName.length - 1]
  const end = start + matchLen
  if (ASCII_ALNUM_RE.test(lastChar) && end < text.length && ASCII_WORD_CHAR_RE.test(text[end])) {
    return false
  }
  return true
}

function pickEntityId(entry: {
  itemId?: string
  equipmentId?: string
  abilityId?: string
  encounterId?: string
  dungeonId?: string
  actionId?: string
  buffId?: string
  enemyId?: string
  monsterId?: string
  id?: string
}): string {
  return (
    entry.itemId
    ?? entry.equipmentId
    ?? entry.abilityId
    ?? entry.encounterId
    ?? entry.dungeonId
    ?? entry.actionId
    ?? entry.buffId
    ?? entry.enemyId
    ?? entry.monsterId
    ?? entry.id
    ?? ''
  ).trim()
}

function resolveBuiltinZhEntityName(kind: SimulatorRichRefKind, id: string): string | undefined {
  if (!id) return undefined
  const gameDict = zhCN.game as Record<string, unknown>
  switch (kind) {
    case 'item': {
      const items = gameDict.item as Record<string, { label?: string } | undefined> | undefined
      return items?.[id]?.label?.trim()
    }
    case 'ability': {
      const abilities = gameDict.ability as Record<string, { name?: string } | undefined> | undefined
      return abilities?.[id]?.name?.trim()
    }
    case 'enemy': {
      const monsters = gameDict.monster as Record<string, { name?: string } | undefined> | undefined
      return monsters?.[id]?.name?.trim()
    }
    case 'encounter': {
      const encounters = gameDict.encounter as Record<string, { name?: string } | undefined> | undefined
      return encounters?.[id]?.name?.trim()
    }
    case 'dungeon': {
      const dungeons = gameDict.dungeon as Record<string, { name?: string } | undefined> | undefined
      return dungeons?.[id]?.name?.trim()
    }
    case 'action': {
      const actions = gameDict.action as Record<string, { name?: string } | undefined> | undefined
      return actions?.[id]?.name?.trim()
    }
    case 'buff': {
      if (id.startsWith('ability-buff:')) {
        const raw = id.slice('ability-buff:'.length)
        const colonIdx = raw.indexOf(':')
        const cleanId = colonIdx > 0 ? raw.slice(0, colonIdx) : raw
        return cleanId.startsWith('item.') || cleanId.startsWith('equipment.')
          ? resolveBuiltinZhEntityName('item', cleanId)
          : resolveBuiltinZhEntityName('ability', cleanId)
      }
      const baseId = id.includes(':') ? id.slice(0, id.indexOf(':')) : id
      const shortKey = baseId.startsWith('buff.') ? baseId.slice('buff.'.length) : baseId
      const buffDict = zhCN.combat.trigger.buff as Record<string, string | undefined>
      return (buffDict[shortKey] ?? buffDict[baseId])?.trim()
    }
    default:
      return undefined
  }
}

function sortCandidatesLongestFirst(entries: CandidateRef[]): CandidateRef[] {
  return entries.sort((a, b) => {
    if (b.name.length !== a.name.length) return b.name.length - a.name.length
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

function buildSortedRefs(kind: SimulatorRichRefKind, map: ReadonlyMap<string, string>): CandidateRef[] {
  const list: CandidateRef[] = []
  for (const [name, id] of map) {
    if (name.length > 0 && id.length > 0) {
      list.push({ kind, id, name })
    }
  }
  return sortCandidatesLongestFirst(list)
}

/** 构建模拟器日志富文本实体反查索引（按名称长度降序优先匹配，防止短词截断长词）。 */
export function buildSimulatorEventRichLookup(source: SimulatorNamedEntityInput): SimulatorEventRichLookup {
  const itemsById = new Map<string, string>()
  const itemsByName = new Map<string, string>()
  const enemiesByName = new Map<string, string>()
  const encountersByName = new Map<string, string>()
  const dungeonsByName = new Map<string, string>()
  const actionsByName = new Map<string, string>()
  const abilitiesByName = new Map<string, string>()
  const buffsByName = new Map<string, string>([['燃烧', 'buff.ranhun']])

  const registerNamed = (map: Map<string, string>, kind: SimulatorRichRefKind, id: string, rawName?: string) => {
    if (!id) return
    const trimmed = (rawName ?? '').trim()
    if (trimmed && !map.has(trimmed)) map.set(trimmed, id)
    const zhName = resolveBuiltinZhEntityName(kind, id)
    if (zhName && !map.has(zhName)) map.set(zhName, id)
  }

  const registerItem = (id: string, rawName: string) => {
    if (!id) return
    const name = rawName.trim()
    const zhName = resolveBuiltinZhEntityName('item', id)
    const preferred = name || zhName || ''
    if (preferred && !itemsById.has(id)) itemsById.set(id, preferred)
    registerNamed(itemsByName, 'item', id, name)
  }

  const registerMonster = (mon?: SimulatorMonsterEntityLike | null) => {
    if (!mon) return
    const enemyId = pickEntityId(mon)
    registerNamed(enemiesByName, 'enemy', enemyId, mon.name)
  }

  for (const item of source.items ?? []) registerItem(pickEntityId(item), item.name)
  for (const eq of source.equipment ?? []) registerItem(pickEntityId(eq), eq.name)
  for (const ab of source.abilities ?? []) {
    registerNamed(abilitiesByName, 'ability', pickEntityId(ab), ab.name)
  }
  for (const enc of source.encounters ?? []) {
    registerNamed(encountersByName, 'encounter', pickEntityId(enc), enc.name)
    registerMonster(enc.enemy)
    for (const spawn of enc.randomSpawns ?? []) registerMonster(spawn?.enemy)
    for (const elite of enc.eliteEnemies ?? []) registerMonster(elite)
    for (const boss of enc.bossEnemies ?? []) registerMonster(boss)
    for (const enemy of enc.enemies ?? []) registerMonster(enemy)
  }
  for (const map of source.maps ?? []) {
    for (const node of map.nodes ?? []) {
      for (const mon of node.monsters ?? []) registerMonster(mon)
      for (const elite of node.eliteEnemies ?? []) registerMonster(elite)
      for (const boss of node.bossEnemies ?? []) registerMonster(boss)
      for (const mon of node.nearbyMonsters ?? []) registerMonster(mon)
    }
  }
  for (const stat of source.combatStats ?? []) {
    if (stat.unitKey.startsWith('monster:')) {
      const enemyId = stat.unitKey.slice('monster:'.length).trim()
      registerNamed(enemiesByName, 'enemy', enemyId, stat.displayName)
    }
  }
  for (const dungeon of source.dungeons ?? []) {
    const id = pickEntityId(dungeon)
    registerNamed(dungeonsByName, 'dungeon', id, dungeon.name)
  }
  for (const act of source.actions ?? []) {
    registerNamed(actionsByName, 'action', pickEntityId(act), act.name)
  }
  for (const buff of source.buffs ?? []) {
    registerNamed(buffsByName, 'buff', pickEntityId(buff), buff.name)
  }

  const itemEntries = buildSortedRefs('item', itemsByName)
  const enemyEntries = buildSortedRefs('enemy', enemiesByName)
  const encounterEntries = buildSortedRefs('encounter', encountersByName)
  const dungeonEntries = buildSortedRefs('dungeon', dungeonsByName)
  const actionEntries = buildSortedRefs('action', actionsByName)
  const abilityEntries = buildSortedRefs('ability', abilitiesByName)
  const buffEntries = buildSortedRefs('buff', buffsByName)

  const mergeUniqueByName = (groups: ReadonlyArray<readonly CandidateRef[]>): CandidateRef[] => {
    const seen = new Set<string>()
    const merged: CandidateRef[] = []
    for (const group of groups) {
      for (const ref of group) {
        if (seen.has(ref.name)) continue
        seen.add(ref.name)
        merged.push(ref)
      }
    }
    return sortCandidatesLongestFirst(merged)
  }

  return {
    itemsById,
    itemsByName,
    enemiesByName,
    encountersByName,
    dungeonsByName,
    actionsByName,
    abilitiesByName,
    buffsByName,
    itemEntries: mergeUniqueByName([itemEntries, buffEntries]),
    combatEntries: mergeUniqueByName([dungeonEntries, enemyEntries, encounterEntries, itemEntries, buffEntries]),
    genericEntries: mergeUniqueByName([dungeonEntries, enemyEntries, itemEntries, abilityEntries, encounterEntries, actionEntries, buffEntries]),
  }
}

function formatTrimmedDeltaQuantity(value: number): string {
  if (!Number.isFinite(value)) return '0'
  if (Number.isInteger(value)) return String(value)
  return Number(value.toFixed(6)).toString()
}

function applyMechanicsMarkup(segment: string): string {
  return segment
    .replace(/（暴击）/g, '（{{mechanic:crit|暴击}}）')
    .replace(/\(暴击\)/g, '({{mechanic:crit|暴击}})')
    .replace(/被目标闪避/g, '被目标{{mechanic:dodge|闪避}}')
    .replace(/层燃烧/g, '层{{buff:buff.ranhun|燃烧}}')
}

function replacePlainSegmentWithCandidates(text: string, candidates: readonly CandidateRef[]): string {
  if (!text || candidates.length === 0) return applyMechanicsMarkup(text)
  const withMechanics = applyMechanicsMarkup(text)
  const parts = withMechanics.split(EXISTING_TAG_SPLIT_RE)
  const out: string[] = []
  for (let p = 0; p < parts.length; p++) {
    const chunk = parts[p]
    if (!chunk) continue
    if (chunk.startsWith('{{') && chunk.endsWith('}}')) {
      out.push(chunk)
      continue
    }
    let cursor = 0
    while (cursor < chunk.length) {
      let bestIndex = -1
      let bestRef: CandidateRef | null = null
      for (let i = 0; i < candidates.length; i++) {
        const candidate = candidates[i]
        let searchFrom = cursor
        let idx = -1
        while (searchFrom < chunk.length) {
          const found = chunk.indexOf(candidate.name, searchFrom)
          if (found === -1) break
          if (hasValidAsciiWordBoundary(chunk, found, candidate.name.length, candidate.name)) {
            idx = found
            break
          }
          searchFrom = found + 1
        }
        if (idx === -1) continue
        if (
          bestIndex === -1
          || idx < bestIndex
          || (idx === bestIndex && bestRef !== null && candidate.name.length > bestRef.name.length)
        ) {
          bestIndex = idx
          bestRef = candidate
          if (bestIndex === cursor) break
        }
      }
      if (bestIndex === -1 || bestRef === null) {
        out.push(chunk.slice(cursor))
        break
      }
      if (bestIndex > cursor) {
        out.push(chunk.slice(cursor, bestIndex))
      }
      out.push(`{{${bestRef.kind}:${bestRef.id}|${bestRef.name}}}`)
      cursor = bestIndex + bestRef.name.length
    }
  }
  return out.join('')
}

/**
 * 将单条模拟器战报事件升级为支持悬浮图鉴卡片的 `{{kind:id|label}}` 富文本模板。
 */
export function formatSimulatorEventRichMessage(
  ev: SimulatorEventDto,
  lookup: SimulatorEventRichLookup,
): string {
  const raw = ev.message ?? ''
  if (!raw) return raw

  if (ev.code === 'action.completed' && !raw.includes('{{')) {
    const actionId =
      (ev.actionId ?? '').trim()
      || lookup.dungeonsByName.get(raw.trim())
      || lookup.actionsByName.get(raw.trim())
      || ''
    const actionRefKind: SimulatorRichRefKind = actionId.startsWith('dungeon.') ? 'dungeon' : 'action'
    let result = actionId ? `完成行动 {{${actionRefKind}:${actionId}|${raw}}}` : `完成行动 ${raw}`
    const deltas = ev.itemDeltas
    if (deltas) {
      const keys = Object.keys(deltas)
        .filter(k => typeof deltas[k] === 'number' && deltas[k] !== 0)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      if (keys.length > 0) {
        const itemsMarkup = keys
          .map(itemId => `{{item:${itemId}|${lookup.itemsById.get(itemId) ?? itemId}|${formatTrimmedDeltaQuantity(deltas[itemId])}}}`)
          .join('、')
        result += `，获得 ${itemsMarkup}`
      }
    }
    return result
  }

  const candidates = ev.code.startsWith('auto-use.')
    ? lookup.itemEntries
    : ev.code.startsWith('combat.') || ev.code.startsWith('dungeon.')
      ? lookup.combatEntries
      : lookup.genericEntries

  const segments = raw.split(EXISTING_TAG_SPLIT_RE)
  let transformed = ''
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    if (!seg) continue
    if (seg.startsWith('{{') && seg.endsWith('}}')) {
      transformed += seg
    } else {
      transformed += replacePlainSegmentWithCandidates(seg, candidates)
    }
  }
  return transformed
}
