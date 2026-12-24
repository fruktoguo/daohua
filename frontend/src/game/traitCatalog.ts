import type { TFunction } from '../i18n'
import type { TraitCatalogDto, TraitCatalogEntryDto, TraitSecondaryTagDto } from '../network/protocol'
import { TRAIT_DEFINITIONS, type EquippedTraitView, type TraitMeta } from './combatConstants'

export type TaggedTrait = TraitMeta & Pick<TraitCatalogEntryDto, 'mainTagIds' | 'secondaryTagIds'>
export type DisplayTraitMeta = TraitMeta & Partial<Pick<TaggedTrait, 'mainTagIds' | 'secondaryTagIds'>>

export interface TraitCatalog {
  revision: string
  maxBatchQuantity: number
  activeMainTagIds: readonly string[]
  secondaryTags: readonly TraitSecondaryTagDto[]
  secondaryTagNames: ReadonlyMap<string, string>
  traits: readonly TaggedTrait[]
  byId: ReadonlyMap<string, TaggedTrait>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isTagId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]*$/.test(value)
}

function isTagList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isTagId)
    && new Set(value).size === value.length
}

function isTraitEntry(value: unknown): value is TraitCatalogEntryDto {
  return isRecord(value) && typeof value.traitId === 'string' && value.traitId.startsWith('trait.')
    && typeof value.name === 'string' && value.name.length > 0
    && typeof value.quality === 'number' && Number.isSafeInteger(value.quality) && value.quality > 0
    && typeof value.cost === 'number' && Number.isSafeInteger(value.cost) && value.cost >= 0
    && typeof value.description === 'string'
    && isTagList(value.mainTagIds) && isTagList(value.secondaryTagIds)
}

function isSecondaryTag(value: unknown): value is TraitSecondaryTagDto {
  return isRecord(value) && isTagId(value.id) && typeof value.name === 'string' && value.name.trim().length > 0
}

function isCatalogDto(value: unknown): value is TraitCatalogDto {
  return isRecord(value) && typeof value.revision === 'string' && /^[a-f0-9]{64}$/.test(value.revision)
    && typeof value.maxBatchQuantity === 'number' && Number.isSafeInteger(value.maxBatchQuantity) && value.maxBatchQuantity > 0
    && isTagList(value.mainTagIds)
    && Array.isArray(value.secondaryTags) && value.secondaryTags.every(isSecondaryTag)
    && Array.isArray(value.traits) && value.traits.length > 0 && value.traits.every(isTraitEntry)
}

/** 目录权威决定基础信息及标签；本地战斗定义只补充丰富的等级描述与状态。 */
export function readTraitCatalog(value: unknown): TraitCatalog {
  if (!isCatalogDto(value)) throw new TypeError('TRAIT_CATALOG_INVALID_SHAPE')
  const mainTagIds = new Set(value.mainTagIds)
  const secondaryTagNames = new Map(value.secondaryTags.map(tag => [tag.id, tag.name]))
  const activeMain = new Set<string>()
  const activeSecondary = new Set<string>()
  const byId = new Map<string, TaggedTrait>()
  if (secondaryTagNames.size !== value.secondaryTags.length) throw new TypeError('TRAIT_CATALOG_DUPLICATE_TAG')
  const traits = value.traits.map(entry => {
    if (byId.has(entry.traitId) || entry.mainTagIds.some(tag => !mainTagIds.has(tag))
      || entry.secondaryTagIds.some(tag => !secondaryTagNames.has(tag))) throw new TypeError('TRAIT_CATALOG_INVALID_TAGS')
    const mirror = TRAIT_DEFINITIONS[entry.traitId]
    const def: TaggedTrait = {
      ...mirror,
      id: entry.traitId,
      name: entry.name,
      quality: entry.quality,
      cost: entry.cost,
      description: entry.description,
      flavor: mirror?.flavor ?? entry.description,
      mainTagIds: entry.mainTagIds,
      secondaryTagIds: entry.secondaryTagIds,
    }
    byId.set(def.id, def)
    entry.mainTagIds.forEach(tag => activeMain.add(tag))
    entry.secondaryTagIds.forEach(tag => activeSecondary.add(tag))
    return def
  })
  return {
    revision: value.revision,
    maxBatchQuantity: value.maxBatchQuantity,
    activeMainTagIds: value.mainTagIds.filter(tag => activeMain.has(tag)),
    secondaryTags: value.secondaryTags.filter(tag => activeSecondary.has(tag.id)),
    secondaryTagNames,
    traits,
    byId,
  }
}

/** 可抽并集只遍历每个特质一次；目录刷新后已空的选择不自动回退到全池。 */
export function resolveAwakeningCandidates(catalog: TraitCatalog, mainTagIds: readonly string[]): readonly TaggedTrait[] | null {
  if (mainTagIds.length === 0) return catalog.traits
  const selected = new Set(mainTagIds)
  if (selected.size !== mainTagIds.length || mainTagIds.some(tag => !catalog.activeMainTagIds.includes(tag))) return null
  return catalog.traits.filter(trait => trait.mainTagIds.some(tag => selected.has(tag)))
}

export function traitMainTagLabel(t: TFunction, id: string): string {
  const key = `app.traitTags.main.${id}`
  const label = t(key)
  return label === key ? id : label
}

/** 完成目录加载后以服务端为准；尚未读目录的旧入口可先显示已有本地说明。 */
export function displayTraitDefinition(catalog: TraitCatalog | null, id: string): DisplayTraitMeta | undefined {
  return catalog ? catalog.byId.get(id) : TRAIT_DEFINITIONS[id]
}

export function hasUnknownStaticTrait(traits: readonly string[] | null | undefined): boolean {
  return Boolean(traits?.some(id => !TRAIT_DEFINITIONS[id]))
}

/** 结合服务端动态特质目录解析已装配特质视图，避免热增特质在名片与战斗单位检视面板被静态表静默丢弃。 */
export function resolveCatalogEquippedTraitViews(
  catalog: TraitCatalog | null,
  traits: readonly string[] | null | undefined,
  traitLevels: Readonly<Record<string, number>> | null | undefined,
): EquippedTraitView[] {
  if (!traits || traits.length === 0) return []
  const views: EquippedTraitView[] = []
  for (const id of traits) {
    const def = displayTraitDefinition(catalog, id)
    if (!def) continue
    const rawLevel = traitLevels?.[id]
    views.push({ id, level: rawLevel !== undefined ? Math.max(1, Math.floor(rawLevel)) : 1, def })
  }
  return views
}

/** 根据当前权威特质目录校验已选主/副标签，目录未就绪或标签已不在有效集合中时自动回退为 `'all'`。 */
export function normalizeTraitTagFilter(
  catalog: TraitCatalog | null,
  mainTag: string,
  secondaryTag: string,
): { mainTag: string; secondaryTag: string } {
  return {
    mainTag: catalog?.activeMainTagIds.includes(mainTag) ? mainTag : 'all',
    secondaryTag: catalog?.secondaryTags.some(tag => tag.id === secondaryTag) ? secondaryTag : 'all',
  }
}

/** 按主标签与副标签 AND 联合判定特质是否命中筛选；两者均为 `'all'` 时恒通过。 */
export function matchesTraitTags(
  trait: Partial<Pick<TaggedTrait, 'mainTagIds' | 'secondaryTagIds'>>,
  mainTag: string,
  secondaryTag: string,
): boolean {
  if (mainTag !== 'all' && !(trait.mainTagIds?.includes(mainTag) ?? false)) return false
  if (secondaryTag !== 'all' && !(trait.secondaryTagIds?.includes(secondaryTag) ?? false)) return false
  return true
}

export function traitSecondaryTagLabel(t: TFunction, tag: TraitSecondaryTagDto): string {
  const key = `app.traitTags.secondary.${tag.id}`
  const name = t(key)
  return name === key ? tag.name : name
}

/** 自选石可用于初次觉醒或追加经验，状态按已觉醒目录判定，与是否装配无关。 */
export function filterAwakeningTraits(
  traits: readonly TaggedTrait[], levels: ReadonlyMap<string, number>,
  { mainTag, secondaryTag, keyword, state }: { mainTag: string; secondaryTag: string; keyword: string; state: string },
): TaggedTrait[] {
  return traits.filter(trait => matchesTraitTags(trait, mainTag, secondaryTag)
    && (state === 'all' || levels.has(trait.id) === (state === 'awakened'))
    && (!keyword || trait.name.toLowerCase().includes(keyword) || trait.description.toLowerCase().includes(keyword)))
}
