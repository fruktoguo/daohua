import * as i18n from '../i18n/index.ts'
import type { TFunction } from '../i18n/index.ts'
import * as zhLocale from '../i18n/locales/zh-CN.ts'

const zhDict = Reflect.get(zhLocale, 'zhCN') as (typeof zhLocale)['zhCN'] | undefined

/** 服务端宗门驻地默认中文名（与 social.zongmen.residenceLabel 同源，供外语态识别映射） */
export const DEFAULT_ZONGMEN_RESIDENCE_ZH = zhDict?.social.zongmen.residenceLabel ?? ''

/** 宗门驻地默认英文名（与 en-US social.zongmen.residenceLabel 同源，供跨语言双向识别映射） */
export const DEFAULT_ZONGMEN_RESIDENCE_EN = 'Sect Grounds'

/** 服务端个人洞府默认中文名（与 social.dongfu.residenceLabel 同源，供外语态识别映射） */
export const DEFAULT_DONGFU_RESIDENCE_ZH = zhDict?.social.dongfu.residenceLabel ?? ''

/** 个人洞府默认英文名（供跨语言双向识别映射） */
export const DEFAULT_DONGFU_RESIDENCE_EN = 'Personal Cave'

/** 判断给定地点名称是否为默认宗门驻地占位文案（支持中英文双向匹配） */
export function isDefaultZongmenResidenceLabel(label: string | null | undefined): boolean {
  const trimmed = label?.trim()
  if (!trimmed) return false
  return (
    (Boolean(DEFAULT_ZONGMEN_RESIDENCE_ZH) && trimmed === DEFAULT_ZONGMEN_RESIDENCE_ZH)
    || trimmed.toLowerCase() === DEFAULT_ZONGMEN_RESIDENCE_EN.toLowerCase()
  )
}

/** 判断给定地点名称是否为默认个人洞府占位文案（支持中英文双向匹配） */
export function isDefaultDongfuResidenceLabel(label: string | null | undefined): boolean {
  const trimmed = label?.trim()
  if (!trimmed) return false
  return (
    (Boolean(DEFAULT_DONGFU_RESIDENCE_ZH) && trimmed === DEFAULT_DONGFU_RESIDENCE_ZH)
    || trimmed.toLowerCase() === DEFAULT_DONGFU_RESIDENCE_EN.toLowerCase()
  )
}

export function isExternalLocaleActive(): boolean {
  const store = (i18n as { useI18nStore?: { getState?: () => { loadedLocale?: string } } }).useI18nStore
  const loaded = store?.getState?.()?.loadedLocale
  return Boolean(loaded && loaded !== 'zh-CN')
}

/** 根据当前已加载语言返回键值分隔冒号（中文全角 `：` / 外语半角 `: `） */
export function localeColon(): string {
  return isExternalLocaleActive() ? ': ' : '：'
}

/** 根据当前已加载语言包裹括号文本（中文全角 `（...）` / 外语半角 ` (...)`） */
export function localeParens(text: string | number): string {
  return isExternalLocaleActive() ? ` (${text})` : `（${text}）`
}

/** 根据当前已加载语言返回并列顿号（中文 `、` / 外语 `, `） */
export function localeListSep(): string {
  return isExternalLocaleActive() ? ', ' : '、'
}

/** 根据当前已加载语言返回句内逗号（中文 `，` / 外语 `, `） */
export function localeComma(): string {
  return isExternalLocaleActive() ? ', ' : '，'
}

/** 根据当前已加载语言返回分句分号（中文 `；` / 外语 `; `） */
export function localeSemicolon(): string {
  return isExternalLocaleActive() ? '; ' : '；'
}

/** 根据当前已加载语言返回句末句号（中文 `。` / 外语 `.`） */
export function localePeriod(): string {
  return isExternalLocaleActive() ? '.' : '。'
}

// 不把玩家可读的英文名或带点号的名称误判为键；只识别已知词典命名空间。
const TRANSLATION_KEY = /^(?:app|combat|common|game|insight|market|shop|social)(?:\.[\w-]+){2,}$/

/** 从跨边界传入的候选名称中取首个可显示值。ID 自身和附带强化等级的 ID 都不是名称。 */
export function readableEntityName(id: string, ...candidates: (string | null | undefined)[]): string | undefined {
  for (const candidate of candidates) {
    const name = candidate?.trim()
    if (!name || name === id || TRANSLATION_KEY.test(name)) continue
    if (id && name.startsWith(`${id} +`) && /^\d+$/.test(name.slice(id.length + 2))) continue
    return name
  }
  return undefined
}

const UNKNOWN_NAME_KEYS = {
  ability: 'common.unknownName.ability',
  action: 'common.unknownName.action',
  buff: 'common.unknownName.buff',
  building: 'common.unknownName.building',
  character: 'common.unknownName.character',
  enemy: 'common.unknownName.enemy',
  entity: 'common.unknownName.entity',
  equipment: 'common.unknownName.equipment',
  item: 'common.unknownName.item',
  location: 'common.unknownName.location',
  mechanic: 'common.unknownName.mechanic',
  trait: 'common.unknownName.trait',
} as const

export type EntityNameKind = keyof typeof UNKNOWN_NAME_KEYS

/** 根据实体类别与 ID 推导对应的标准 i18n 名称词条键 */
/** 剥离 perCaster 叠层策略在运行态追加的 `:<casterId>` 实例后缀（保留 `ability-buff:<abilityId>` 前缀） */
export function stripPerCasterBuffSuffix(id: string): string {
  if (!id) return id
  if (id.startsWith('ability-buff:')) {
    const secondColon = id.indexOf(':', 13)
    return secondColon > 13 ? id.slice(0, secondColon) : id
  }
  const colonIndex = id.indexOf(':')
  return colonIndex > 0 ? id.slice(0, colonIndex) : id
}

function entityI18nNameKey(kind: EntityNameKind | 'encounter' | 'dungeon', id: string): string | undefined {
  if (!id) return undefined
  switch (kind) {
    case 'item':
    case 'equipment':
      return `game.item.${id}.label`
    case 'ability':
      return `game.ability.${id}.name`
    case 'action':
      return `game.action.${id}.name`
    case 'building':
      return `game.building.${id}.name`
    case 'encounter':
      return `game.encounter.${id}.name`
    case 'dungeon':
      return `game.dungeon.${id}.name`
    case 'enemy': {
      const cloudMatch = /^tribulation\.cloud-([1-9])$/.exec(id)
      if (cloudMatch) return `insight.jindan.cloudName.w${cloudMatch[1]}`
      return `game.monster.${id}.name`
    }
    case 'location':
      return id.startsWith('map.') ? `game.map.${id}.name` : `game.node.${id}.name`
    case 'buff': {
      const baseId = stripPerCasterBuffSuffix(id)
      if (baseId.startsWith('ability-buff:')) {
        const raw = baseId.slice(13)
        return raw.startsWith('item.') || raw.startsWith('equipment.')
          ? `game.item.${raw}.label`
          : `game.ability.${raw}.name`
      }
      return `combat.trigger.buff.${baseId.startsWith('buff.') ? baseId.slice(5) : baseId}`
    }
    case 'trait':
      return `game.trait.${id}.name`
    case 'mechanic':
      switch (id) {
        case 'break': return 'combat.stats.duelRecordMechanicBreak'
        case 'parry': return 'combat.stats.duelRecordMechanicParry'
        case 'crit': return 'combat.stats.duelRecordMechanicCrit'
        case 'dodge': return 'combat.stats.duelRecordMechanicDodge'
        default: return `game.mechanic.${id}.name`
      }
    default:
      return undefined
  }
}

export function resolveEntityName(t: TFunction, kind: EntityNameKind, id: string, ...candidates: (string | null | undefined)[]): string {
  return readableEntityName(id, ...candidates) ?? t(UNKNOWN_NAME_KEYS[kind])
}

/**
 * 多语言实体名解析：外语包激活时优先按 (kind, id) 命中当前语言词典（避免服务端中文目录名覆盖译文），
 * 中文态或外语缺键时无缝回退候选目录名与分类兜底。
 */
export function resolveLocalizedEntityName(
  t: TFunction,
  kind: EntityNameKind | 'encounter' | 'dungeon',
  id: string,
  ...candidates: (string | null | undefined)[]
): string {
  const key = entityI18nNameKey(kind, id)
  const hasTranslationFn = (i18n as { hasTranslation?: (k: string) => boolean }).hasTranslation
  let i18nCandidate = key && (!hasTranslationFn || hasTranslationFn(key)) ? t(key) : undefined
  if (!i18nCandidate && kind === 'location' && id.startsWith('node.zongmen.')) {
    i18nCandidate = t('social.zongmen.residenceLabel')
  }
  if (!i18nCandidate && kind === 'location' && id.startsWith('node.dongfu.')) {
    i18nCandidate = t('social.dongfu.residenceLabel')
  }
  if (!i18nCandidate && kind === 'encounter' && id) {
    const tribMatch = /^tribulation\.jindan\.([a-z0-9-]+)$/.exec(id)
    if (tribMatch) {
      const pathKey = `insight.jindan.pathName.${tribMatch[1]}`
      if (!hasTranslationFn || (hasTranslationFn(pathKey) && hasTranslationFn('insight.jindan.encounterTitleFormat'))) {
        const resolvedPath = t(pathKey)
        if (resolvedPath !== pathKey) {
          i18nCandidate = t('insight.jindan.encounterTitleFormat', { name: resolvedPath })
        }
      }
    }
  }
  if (!i18nCandidate && kind === 'buff' && id && !id.startsWith('ability-buff:')) {
    const baseId = stripPerCasterBuffSuffix(id)
    const altKey = `combat.trigger.buff.${baseId}`
    if (!hasTranslationFn || hasTranslationFn(altKey)) i18nCandidate = t(altKey)
  }
  const fallbackKind: EntityNameKind = kind === 'encounter' || kind === 'dungeon' ? 'location' : kind
  const normalizedCandidates = kind === 'location'
    ? candidates.map(c => (
        isDefaultZongmenResidenceLabel(c)
          ? t('social.zongmen.residenceLabel')
          : isDefaultDongfuResidenceLabel(c)
            ? t('social.dongfu.residenceLabel')
            : c
      ))
    : candidates
  const isStaticLocation = kind === 'location' && Boolean(id) && !id.startsWith('node.zongmen.') && !id.startsWith('node.dongfu.')
  if (isExternalLocaleActive()) {
    return resolveEntityName(t, fallbackKind, id, i18nCandidate, ...normalizedCandidates)
  }
  if (isStaticLocation && Boolean(i18nCandidate)) {
    const zhCandidates = normalizedCandidates.filter(c => Boolean(c && /[\u4e00-\u9fff]/.test(c)))
    const otherCandidates = normalizedCandidates.filter(c => !c || !/[\u4e00-\u9fff]/.test(c))
    return resolveEntityName(t, fallbackKind, id, ...zhCandidates, i18nCandidate, ...otherCandidates)
  }
  return resolveEntityName(t, fallbackKind, id, ...normalizedCandidates, i18nCandidate)
}

/** 物品与装备共享词条空间；外语态优先当前语言词典，动态目录缺失时也能由内置词典恢复真实名称。 */
export function resolveAssetName(t: TFunction, id: string, ...candidates: (string | null | undefined)[]): string {
  const kind: EntityNameKind = id.startsWith('equipment.')
    ? 'equipment'
    : id.startsWith('ability.')
      ? 'ability'
      : id.startsWith('building.')
        ? 'building'
        : 'item'
  return resolveLocalizedEntityName(t, kind, id, ...candidates)
}

/** 解析带可选强化等级后缀（+N）的物品/装备胶囊显示名：剥离候选文本中的重复 +N 后做多语言解析，再统一追加 ` +N`。 */
export function resolveEnhancedAssetDisplayLabel(
  t: TFunction,
  itemId: string,
  enhancementLevel: number | undefined,
  label: string | null | undefined,
  ...fallbacks: (string | null | undefined)[]
): string {
  const lvl = Math.max(0, Math.floor(enhancementLevel ?? 0))
  const rawOverrideLabel = readableEntityName(itemId, label)
  const overrideLabel =
    lvl > 0 && rawOverrideLabel
      ? rawOverrideLabel.replace(/\s*\+\d{1,2}\s*$/, '').trim() || undefined
      : rawOverrideLabel
  const baseLabel = resolveAssetName(t, itemId, overrideLabel, ...fallbacks)
  const hasTrailingLevel = lvl > 0 && new RegExp(`\\+${lvl}\\s*$`).test(baseLabel)
  return lvl > 0 && !hasTrailingLevel ? `${baseLabel} +${lvl}` : baseLabel
}

export interface MapOrNodeLookupNode {
  nodeId: string
  name: string
  description?: string
}

export interface MapOrNodeLookupMap<
  TNode extends MapOrNodeLookupNode = MapOrNodeLookupNode,
> {
  mapId: string
  name: string
  description?: string
  nodes: ReadonlyArray<TNode>
}

/**
 * 统一解析地点或大地图区域胶囊目标：
 * 1) 先匹配 `map.mapId === locationId`，返回 `{ map, node: null, targetNodeId: map.nodes[0]?.nodeId ?? null }`；
 * 2) 再匹配 `map.nodes` 中 `node.nodeId === locationId`，返回 `{ map, node, targetNodeId: node.nodeId }`；
 * 3) 未命中（如动态宗门驻地 `node.zongmen.*`）返回 `null`。
 */
export function resolveMapOrNodeTarget<
  TMap extends MapOrNodeLookupMap<MapOrNodeLookupNode>,
>(
  maps: ReadonlyArray<TMap>,
  locationId: string | null | undefined,
  isNodePerceived?: (node: TMap['nodes'][number]) => boolean,
): {
  map: TMap
  node: TMap['nodes'][number] | null
  targetNodeId: string | null
  isPerceived: boolean
} | null {
  const id = locationId?.trim() ?? ''
  if (!id) return null
  for (const map of maps) {
    if (map.mapId === id) {
      const firstPerceivedNode: TMap['nodes'][number] | null = isNodePerceived
        ? (map.nodes.find(isNodePerceived) ?? null)
        : (map.nodes[0] ?? null)
      return {
        map,
        node: null,
        targetNodeId: firstPerceivedNode?.nodeId ?? (isNodePerceived ? null : (map.nodes[0]?.nodeId ?? null)),
        isPerceived: map.nodes.length === 0 || firstPerceivedNode !== null,
      }
    }
  }
  for (const map of maps) {
    const found: TMap['nodes'][number] | null = map.nodes.find(entry => entry.nodeId === id) ?? null
    if (found) {
      return {
        map,
        node: found,
        targetNodeId: found.nodeId,
        isPerceived: isNodePerceived ? isNodePerceived(found) : true,
      }
    }
  }
  return null
}

/** 解析地图或节点的本地化描述（兼容 `game.map.<mapId>.description` 与 `game.node.<nodeId>.description`）。 */
export function resolveLocalizedLocationDescription(
  t: TFunction,
  map: { mapId: string; description?: string },
  node: { nodeId: string; description?: string } | null,
): string | undefined {
  const hasTranslationFn = (i18n as { hasTranslation?: (k: string) => boolean }).hasTranslation
  if (node) {
    const key = `game.node.${node.nodeId}.description`
    const hasKey = hasTranslationFn ? hasTranslationFn(key) : false
    if (isExternalLocaleActive() && hasKey) return t(key)
    return node.description || (hasKey ? t(key) : undefined)
  }
  const mapKey = `game.map.${map.mapId}.description`
  const hasMapKey = hasTranslationFn ? hasTranslationFn(mapKey) : false
  if (isExternalLocaleActive() && hasMapKey) return t(mapKey)
  return map.description || (hasMapKey ? t(mapKey) : undefined)
}

export interface PartyLinkMapLookup {
  mapId: string
  name: string
  nodes: ReadonlyArray<{ nodeId: string; name: string }>
}

export interface PartyLinkDisplayInput {
  name?: string | null
  activityKind?: string | null
  nodeId?: string | null
}

/** 传音队伍卡片展示文案解析：统一处理宗门驻地、地图节点多语言回退及空队名/空或未知活动类型兜底。 */
export function resolvePartyLinkDisplay(
  t: TFunction,
  link: PartyLinkDisplayInput,
  maps: readonly PartyLinkMapLookup[],
): { partyTitle: string; activityLabel: string; nodeName: string } {
  let nodeName = t('social.field.anyNode')
  if (link.nodeId) {
    if (link.nodeId.startsWith('node.zongmen.')) {
      nodeName = t('social.zongmen.residenceLabel')
    } else if (link.nodeId.startsWith('node.dongfu.')) {
      nodeName = t('social.dongfu.residenceLabel')
    } else {
      let matched = false
      for (const map of maps) {
        const node = map.nodes.find(item => item.nodeId === link.nodeId)
        if (node) {
          const mapTitle = resolveLocalizedEntityName(t, 'location', map.mapId, map.name)
          const nodeTitle = resolveLocalizedEntityName(t, 'location', node.nodeId, node.name)
          nodeName = `${mapTitle} · ${nodeTitle}`
          matched = true
          break
        }
      }
      if (!matched) {
        nodeName = resolveLocalizedEntityName(t, 'location', link.nodeId)
      }
    }
  }
  const partyTitle = link.name?.trim() ? link.name : t('social.invitation.unnamed')
  const activityKind = link.activityKind?.trim() ? link.activityKind.trim() : 'any'
  const hasTranslationFn = (i18n as { hasTranslation?: (k: string) => boolean }).hasTranslation
  const activityLabel = !hasTranslationFn || hasTranslationFn(`social.activity.${activityKind}`)
    ? t(`social.activity.${activityKind}`)
    : t('social.activity.any')
  return { partyTitle, activityLabel, nodeName }
}
