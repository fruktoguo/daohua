import { getJindanPathName, getTribulationCloudName } from '../../game/jindanCalculations'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useT } from '../../i18n'
import { useGameStore } from '../../game/gameStore'
import { marketStatsKey } from '../../network/apiClient'
import type {
  SimulatorAutoUseSlotDto,
  SimulatorCombatElementDamageDto,
  SimulatorCombatUnitStatDto,
  SimulatorDungeonSummaryDto,
  SimulatorEnvironmentDto,
  SimulatorMemberResultDto,
  SimulatorRunResultDto,
} from '../../game/simulator/simulatorTypes'
type SimulatorNodeEnvironmentDto = SimulatorEnvironmentDto['nodes'][number]
import {
  findCombatantInCatalog, resolveCatalogItemMetadata,
} from '../../game/ids'
import { isExternalLocaleActive, localeColon, localeParens, resolveAssetName, resolveEntityName, resolveLocalizedEntityName } from '../../game/entityNames'
import { formatNumber } from '../../game/format'
import { SourceReferenceView } from '../CombatStatsPanel'
import { getDungeonDifficultyMeta } from '../../game/dungeonRules'
import { FloatingInfoCard, FloatingPopover } from '../FloatingPopover'
import { ItemIcon, ItemReference, ItemTile, ItemTooltipTarget } from '../ItemDisplay'
import { LogTemplateText } from '../LogFeed'
import { isImeComposingKeyEvent } from '../Modal'
import { UnitNumber } from '../UnitNumber'
import {
  buildSimulatorEventRichLookup,
  formatSimulatorEventRichMessage,
} from '../../game/simulator/simulatorEventMarkup'

interface Props {
  results: SimulatorRunResultDto[]
  nodeName: (id: string) => string
  nodeEnvMap?: ReadonlyMap<string, SimulatorNodeEnvironmentDto>
  runSeed: string
  startedAtUnixSeconds: number
}

type GroupView = 'comparison' | 'details'
type DetailTab = 'overview' | 'combat' | 'yields' | 'logs'
type SortKey =
  | 'default'
  | 'repeats'
  | 'exp'
  | 'sixDim'
  | 'value'
  | 'deaths'
  | 'clearRate'
  | 'avgRunTime'
  | 'expPerEnergy'
  | 'valuePerEnergy'
type SortDir = 'asc' | 'desc'
type ElementKey = keyof SimulatorCombatElementDamageDto

const ASSET_SEP = '\u001F'

const VIRTUAL_UNLIMITED_STOCK_THRESHOLD = 900_000_000

/**
 * 依据资产守恒式 `consumed = gained - lost - netDelta` 统一还原单人（合并净增量）与组队（分项增量）
 * 下各无变体消耗品的真实消耗量，消除怪物掉落同款消耗品抵消与死亡遗失混入。
 */
export function computeConsumedByItem(
  member: Pick<SimulatorMemberResultDto, 'items' | 'itemsLost' | 'assetDeltas'> | null | undefined,
): Map<string, number> {
  const result = new Map<string, number>()
  if (!member) return result
  const gainedByItem = new Map<string, number>()
  const lostByItem = new Map<string, number>()
  const netDeltaByItem = new Map<string, number>()
  const candidateIds = new Set<string>()

  for (const item of member.items ?? []) {
    if (!item.variant && Number.isFinite(item.quantity) && item.quantity > 0) {
      gainedByItem.set(item.itemId, (gainedByItem.get(item.itemId) ?? 0) + item.quantity)
      candidateIds.add(item.itemId)
    }
  }
  for (const item of member.itemsLost ?? []) {
    if (!item.variant && Number.isFinite(item.quantity) && item.quantity > 0) {
      lostByItem.set(item.itemId, (lostByItem.get(item.itemId) ?? 0) + item.quantity)
      candidateIds.add(item.itemId)
    }
  }
  for (const delta of member.assetDeltas ?? []) {
    if (!delta.variant && Number.isFinite(delta.quantity) && delta.quantity !== 0) {
      netDeltaByItem.set(delta.itemId, (netDeltaByItem.get(delta.itemId) ?? 0) + delta.quantity)
      candidateIds.add(delta.itemId)
    }
  }

  for (const itemId of candidateIds) {
    const gained = gainedByItem.get(itemId) ?? 0
    const lost = lostByItem.get(itemId) ?? 0
    const netDelta = netDeltaByItem.get(itemId) ?? 0
    const consumed = Math.round((gained - lost - netDelta) * 1e6) / 1e6
    if (consumed > 0) {
      result.set(itemId, consumed)
    }
  }
  return result
}

/**
 * 聚合概览页要展示的消耗品/术法符箓槽位列表：
 * - 对 `slot.group === 'ability'`（「符法·天命」术法槽符箓）结合 `remainingConsumableBalances` 识别虚拟无限库存；
 * - 当推演结束时 `cdUntil === 0` 未进入 `combatAutoUseSlots`，但存在虚拟无限库存且实际产生了符箓消耗时，自动补入概览槽位条。
 */
export function resolveDisplayCombatSlots(
  member: Pick<SimulatorMemberResultDto, 'combatAutoUseSlots' | 'remainingConsumableBalances'> | null | undefined,
  consumedByItem: ReadonlyMap<string, number>,
): {
  slots: SimulatorAutoUseSlotDto[]
  remainingBalances: Map<string, number>
} {
  const remainingBalances = new Map<string, number>()
  if (!member) return { slots: [], remainingBalances }
  for (const bal of member.remainingConsumableBalances ?? []) {
    if (!bal.variant && Number.isFinite(bal.quantity)) {
      remainingBalances.set(bal.itemId, (remainingBalances.get(bal.itemId) ?? 0) + bal.quantity)
    }
  }
  const slots: SimulatorAutoUseSlotDto[] = [...(member.combatAutoUseSlots ?? [])]
  const slottedIds = new Set<string>()
  for (const slot of slots) {
    if (slot.itemId) slottedIds.add(slot.itemId)
  }
  for (const [itemId, balance] of remainingBalances.entries()) {
    if (
      balance >= VIRTUAL_UNLIMITED_STOCK_THRESHOLD &&
      (consumedByItem.get(itemId) ?? 0) > 0 &&
      !slottedIds.has(itemId)
    ) {
      slottedIds.add(itemId)
      slots.push({
        actionType: 'combat',
        slotIndex: slots.length,
        itemId,
        quantity: balance,
        enabled: true,
        remainingDurationSeconds: 0,
        cooldownUntilUnixSeconds: 0,
        group: 'ability',
      })
    }
  }
  return { slots, remainingBalances }
}

function isSpiritStoneAsset(itemId: string): boolean {
  return itemId === 'currency.spirit-stone' || itemId === 'item.lingshi'
}

function isDungeonResult(result: SimulatorRunResultDto): boolean {
  return Boolean(result.dungeonSummary || result.dungeonId)
}

function groupFailedWaves(summary: SimulatorDungeonSummaryDto | null | undefined): Array<{ wave: number; count: number }> {
  if (!summary || !summary.failedWaves) return []
  return Object.entries(summary.failedWaves)
    .map(([w, count]) => ({ wave: Number(w), count: Number(count) }))
    .filter(x => Number.isFinite(x.wave) && x.count > 0)
    .sort((a, b) => a.wave - b.wave)
}

const ROOT_KEYS: readonly (keyof SimulatorMemberResultDto['rootExp'])[] =
  ['stamina', 'meridians', 'attack', 'bone', 'agility', 'consciousness']
const ROOT_LABEL_KEYS: Record<string, string> = {
  stamina: 'combat.simulator.core.stamina',
  meridians: 'combat.simulator.core.meridians',
  attack: 'combat.simulator.core.attack',
  bone: 'combat.simulator.core.bone',
  agility: 'combat.simulator.core.agility',
  consciousness: 'combat.simulator.core.consciousness',
}

const ELEMENT_META: ReadonlyArray<{ key: ElementKey; labelKey: string; toneClass: string }> = [
  { key: 'metal', labelKey: 'combat.encounter.element.metal', toneClass: 'is-metal' },
  { key: 'wood', labelKey: 'combat.encounter.element.wood', toneClass: 'is-wood' },
  { key: 'water', labelKey: 'combat.encounter.element.water', toneClass: 'is-water' },
  { key: 'fire', labelKey: 'combat.encounter.element.fire', toneClass: 'is-fire' },
  { key: 'earth', labelKey: 'combat.encounter.element.earth', toneClass: 'is-earth' },
  { key: 'none', labelKey: 'combat.encounter.element.none', toneClass: 'is-none' },
]

function variantLevel(variant: string): number | null {
  if (!variant) return 0
  const raw = variant.startsWith('+') ? variant.slice(1) : variant
  if (!/^\d+$/.test(raw)) return null
  return Number(raw)
}

function totalRootExp(member: SimulatorMemberResultDto): number {
  const r = member.rootExp
  return r.stamina + r.meridians + r.attack + r.bone + r.agility + r.consciousness
}

export interface UnpricedValuationAsset {
  key: string
  itemId: string
  enhancementLevel?: number
}

export function computeMemberValuation(
  member: SimulatorMemberResultDto,
  marketStats: Record<string, { referencePrice?: number | null }> | undefined,
): { known: number; hasUnknown: boolean; unknownIds: string[]; unknownAssets: UnpricedValuationAsset[] } {
  let known = 0
  let hasUnknown = false
  const unknownIds: string[] = []
  const unknownAssets: UnpricedValuationAsset[] = []
  const seenUnknownAssetKeys = new Set<string>()
  const totals = new Map<string, number>()
  for (const delta of member.assetDeltas) {
    const key = `${delta.itemId}${ASSET_SEP}${delta.variant}`
    totals.set(key, (totals.get(key) ?? 0) + delta.quantity)
  }
  for (const [key, quantity] of totals) {
    if (quantity === 0) continue
    const sepIndex = key.indexOf(ASSET_SEP)
    const itemId = sepIndex >= 0 ? key.slice(0, sepIndex) : key
    const variant = sepIndex >= 0 ? key.slice(sepIndex + 1) : ''
    if (isSpiritStoneAsset(itemId)) { known += quantity; continue }
    const level = variantLevel(variant)
    const ref = level === null ? undefined
      : marketStats?.[marketStatsKey(itemId, level)]?.referencePrice
    if (ref != null && Number.isFinite(ref) && ref > 0) { known += ref * quantity; continue }
    hasUnknown = true
    if (!unknownIds.includes(itemId)) unknownIds.push(itemId)
    const enhancementLevel = level !== null && level > 0 ? level : undefined
    const assetKey = enhancementLevel !== undefined ? `${itemId}+${enhancementLevel}` : itemId
    if (!seenUnknownAssetKeys.has(assetKey)) {
      seenUnknownAssetKeys.add(assetKey)
      unknownAssets.push({ key: assetKey, itemId, enhancementLevel })
    }
  }
  return { known, hasUnknown, unknownIds, unknownAssets }
}

function summarizeMember(
  result: SimulatorRunResultDto,
  memberIndex: number,
  marketStats: Record<string, { referencePrice?: number | null }> | undefined,
) {
  const m = result.members[memberIndex] ?? result.members[0]
  const hours = result.simulatedSeconds > 0 ? result.simulatedSeconds / 3600 : 0
  const completedRepeats = m?.completedRepeats ?? 0
  const exp = m?.lifetimeExperience ?? 0
  const sixDim = m ? totalRootExp(m) : 0
  const valuation = m
    ? computeMemberValuation(m, marketStats)
    : { known: 0, hasUnknown: false, unknownIds: [], unknownAssets: [] }
  const ds = result.dungeonSummary
  const completedRuns = ds?.completedRuns ?? 0
  const clearedRuns = ds?.clearedRuns ?? 0
  const failedRuns = ds?.failedRuns ?? 0
  const clearRate = completedRuns > 0 ? clearedRuns / completedRuns : 0
  const energyCostPerRun = ds?.energyPerRun ?? 0
  const totalEnergySpent = ds?.totalEnergySpent ?? 0
  const avgRunSeconds = completedRuns > 0 ? result.simulatedSeconds / completedRuns : 0
  const clearedRunsPerHour = hours > 0 ? clearedRuns / hours : 0
  const expPerEnergy = totalEnergySpent > 0 ? exp / totalEnergySpent : 0
  const sixDimPerEnergy = totalEnergySpent > 0 ? sixDim / totalEnergySpent : 0
  const valuePerEnergy = totalEnergySpent > 0 ? valuation.known / totalEnergySpent : 0
  return {
    member: m,
    hours,
    completedRepeats,
    repeatsPerHour: hours > 0 ? completedRepeats / hours : 0,
    expPerHour: hours > 0 ? exp / hours : 0,
    sixDimPerHour: hours > 0 ? sixDim / hours : 0,
    valuePerHour: hours > 0 ? valuation.known / hours : 0,
    deaths: m?.deaths ?? 0,
    encounters: m?.encounters ?? 0,
    valuation,
    completedRuns,
    clearedRuns,
    failedRuns,
    clearRate,
    energyCostPerRun,
    totalEnergySpent,
    avgRunSeconds,
    clearedRunsPerHour,
    expPerEnergy,
    sixDimPerEnergy,
    valuePerEnergy,
    failedWaveGroups: groupFailedWaves(ds),
  }
}

interface ResultPickerOption {
  index: number
  label: string
  mapName: string
  valuePerHour: number
  searchText: string
}

/** 详细页顶部支持搜索的地点×难度下拉框（复用 FloatingPopover Portal 防裁剪） */
const SearchableResultSelect = memo(function SearchableResultSelect({
  options,
  selectedIndex,
  onSelect,
}: {
  options: readonly ResultPickerOption[]
  selectedIndex: number
  onSelect: (index: number) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [triggerWidth, setTriggerWidth] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const current = options.find(o => o.index === selectedIndex) ?? options[0]
  const normalizedQuery = query.trim().toLowerCase()
  const filtered = useMemo(() => {
    if (!normalizedQuery) return options
    return options.filter(o => o.searchText.includes(normalizedQuery))
  }, [normalizedQuery, options])

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const id = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(id)
  }, [open])

  if (!current) return null

  return (
    <div className={`sim-result-select${open ? ' is-open' : ''}`} ref={rootRef}>
      <FloatingPopover
        className="sim-result-select-popover"
        open={open}
        onOpenChange={next => {
          setOpen(next)
          if (next && rootRef.current) setTriggerWidth(Math.ceil(rootRef.current.getBoundingClientRect().width))
        }}
        placement="bottom-start"
        gap={4}
        size="auto"
        content={({ close }) => (
          <div
            className="sim-result-select-menu"
            style={triggerWidth > 0 ? { minWidth: Math.max(triggerWidth, 260) } : undefined}
          >
            <div className="sim-result-search-wrap">
              <input
                ref={inputRef}
                type="text"
                className="sim-input sim-result-search-input"
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && filtered.length > 0) {
                    e.preventDefault()
                    onSelect(filtered[0].index)
                    close()
                  }
                }}
                placeholder={t('combat.simulator.searchResultPlaceholder')}
              />
            </div>
            <div className="sim-result-select-list" role="listbox">
              {filtered.length === 0 ? (
                <div className="sim-result-select-empty">{t('combat.simulator.noMatchedResults')}</div>
              ) : filtered.map(option => (
                <button
                  key={option.index}
                  type="button"
                  role="option"
                  aria-selected={option.index === selectedIndex}
                  className={`sim-result-select-option${option.index === selectedIndex ? ' is-selected' : ''}`}
                  onClick={() => {
                    onSelect(option.index)
                    close()
                  }}
                >
                  <span className="sim-result-option-main">
                    <span className="sim-result-option-label">{option.label}</span>
                    {option.mapName && <span className="sim-result-option-map">{option.mapName}</span>}
                  </span>
                  <span className="sim-result-option-val">
                    <UnitNumber value={option.valuePerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      >
        <button
          type="button"
          className="sim-result-select-trigger"
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <span className="sim-result-trigger-label">{current.label}</span>
          <span className="sim-result-trigger-val">
            <UnitNumber value={current.valuePerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
          </span>
          <span className="sim-result-trigger-count">{selectedIndex + 1}/{options.length}</span>
          <span className="sim-result-trigger-arrow" aria-hidden="true">▾</span>
        </button>
      </FloatingPopover>
    </div>
  )
})

export const SimulatorResults = memo(function SimulatorResults({
  results, nodeName, nodeEnvMap, runSeed, startedAtUnixSeconds,
}: Props) {
  const t = useT()
  const encounters = useGameStore(state => state.encounters)
  const maps = useGameStore(state => state.maps)
  const dungeons = useGameStore(state => state.dungeons)
  const abilities = useGameStore(state => state.abilities)
  const items = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)
  const actions = useGameStore(state => state.actions)
  const triggerBuffs = useGameStore(state => state.triggerBuffs)
  const marketStats = useGameStore(state => state.marketStats)

  const [groupView, setGroupView] = useState<GroupView>(results.length > 1 ? 'comparison' : 'details')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [selectedMemberIndex, setSelectedMemberIndex] = useState(0)
  const [detailTab, setDetailTab] = useState<DetailTab>('overview')
  const [sortKey, setSortKey] = useState<SortKey>('default')
  const [sortDir, setSortDir] = useState<SortDir>('desc')

  useEffect(() => {
    setGroupView(results.length > 1 ? 'comparison' : 'details')
    setSelectedIndex(0)
  }, [results])

  const safeIndex = Math.min(selectedIndex, Math.max(0, results.length - 1))
  const current = results[safeIndex]
  const safeMemberIndex = current ? Math.min(selectedMemberIndex, Math.max(0, current.members.length - 1)) : 0
  const currentMember = current?.members[safeMemberIndex]
  const richEventLookup = useMemo(
    () => buildSimulatorEventRichLookup({
      items,
      equipment: equipmentCatalog,
      abilities,
      encounters,
      maps,
      dungeons,
      actions,
      buffs: triggerBuffs,
      combatStats: currentMember?.combatStats,
    }),
    [abilities, actions, currentMember?.combatStats, dungeons, encounters, equipmentCatalog, items, maps, triggerBuffs],
  )

  const consumedByItem = useMemo(() => computeConsumedByItem(currentMember), [currentMember])
  const displayCombatSlotsInfo = useMemo(
    () => resolveDisplayCombatSlots(currentMember, consumedByItem),
    [consumedByItem, currentMember],
  )

  const nodeMapNameMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of maps ?? []) {
      for (const n of m.nodes ?? []) {
        map.set(n.nodeId, resolveLocalizedEntityName(t, 'location', m.mapId, m.name))
      }
    }
    return map
  }, [maps, t])

  const enemyName = useCallback((id: string, fallbackName?: string | null) => {
    const cleanId = id.startsWith('monster:') ? id.slice(8) : id
    const catalogMonster = findCombatantInCatalog(encounters, maps, cleanId)
    return resolveLocalizedEntityName(t, 'enemy', cleanId, catalogMonster?.name, fallbackName)
  }, [encounters, maps, t])

  const unitDisplayName = useCallback((u: SimulatorCombatUnitStatDto) =>
    u.unitKey.startsWith('monster:') || u.unitKey.startsWith('enemy.')
      ? enemyName(u.unitKey, u.displayName)
      : resolveEntityName(t, 'character', u.unitKey, u.displayName), [enemyName, t])

  const abilityName = useCallback((id: string | null) =>
    id
      ? (id.startsWith('item.')
          ? resolveAssetName(t, id, items.find(i => i.itemId === id)?.name)
          : resolveLocalizedEntityName(t, 'ability', id, abilities.find(a => a.abilityId === id)?.name))
      : '—', [abilities, items, t])

  const itemDisplayName = useCallback((id: string) =>
    resolveAssetName(
      t,
      id,
      items.find(i => i.itemId === id)?.name ?? equipmentCatalog.find(e => e.equipmentId === id)?.name,
    ), [equipmentCatalog, items, t])

  const isDungeonBatch = useMemo(() =>
    results.length > 0 && results.every(isDungeonResult), [results])

  const targetTitle = useCallback((result: SimulatorRunResultDto) => {
    if (result.trial) return t('combat.simulator.modeJindan') + ' · ' + getJindanPathName(result.trial.pathId)
    if (result.dungeonId) {
      const catalogDungeon = dungeons.find(d => d.dungeonId === result.dungeonId)
      return resolveLocalizedEntityName(t, 'dungeon', result.dungeonId, catalogDungeon?.name, result.dungeonSummary?.dungeonName)
    }
    if (result.dungeonSummary?.dungeonName) return result.dungeonSummary.dungeonName
    return nodeName(result.nodeId)
  }, [dungeons, nodeName, t])

  const resultDiffLabel = useCallback((result: SimulatorRunResultDto) => {
    if (result.trial) return result.members[0].completedRepeats > 0 ? t('combat.simulator.trialCleared')
      : t('combat.simulator.trialFailed', { wave: result.members[0].waveNumber })
    if (isDungeonResult(result)) {
      const meta = getDungeonDifficultyMeta(result.difficulty)
      return t('combat.dungeon.fullDifficultyLabel', {
        mode: t(`combat.dungeon.mode.${meta.mode}`),
        tier: t(`combat.dungeon.difficulty.${meta.key}`),
      })
    }
    return result.difficulty === 0 ? t('combat.simulator.difficultyDefault') : `T${result.difficulty}`
  }, [t])

  const nodeBonusLines = useCallback((nodeId: string, forDungeon = false): string[] => {
    const env = nodeEnvMap?.get(nodeId)
    if (!env) return []
    const parts: string[] = []
    if (env.effects.combatHitpointRegen) parts.push(t('combat.simulator.nodeHpRegen', { value: env.effects.combatHitpointRegen }))
    if (env.effects.combatManapointRegen) parts.push(t('combat.simulator.nodeMpRegen', { value: env.effects.combatManapointRegen }))
    if (env.effects.combatDamageReductionRatio) parts.push(`${t('combat.simulator.reduction')}${Math.round(env.effects.combatDamageReductionRatio * 100)}%`)
    if (!forDungeon && env.effects.monsterWeakenRatio) parts.push(`${t('combat.simulator.weaken')}${Math.round(env.effects.monsterWeakenRatio * 100)}%`)
    for (const u of env.usages) {
      if (u.efficiency < 1) parts.push(t('combat.simulator.crowdedEff', { pct: Math.round(u.efficiency * 100) }))
    }
    return parts
  }, [nodeEnvMap, t])

  const renderTargetHoverCard = useCallback((result: SimulatorRunResultDto) => {
    const dungeonMode = isDungeonResult(result)
    const lines = nodeBonusLines(result.nodeId, dungeonMode || !!result.trial)
    const displayLines = lines.length > 0 ? [...lines] : [t('combat.simulator.noBuildingBonus')]
    if (dungeonMode && result.dungeonSummary) {
      displayLines.unshift(t('combat.simulator.dungeonEnergyPerRunLine', { cost: result.dungeonSummary.energyPerRun }))
      if (nodeEnvMap?.get(result.nodeId)?.effects.monsterWeakenRatio) {
        displayLines.push(t('combat.simulator.dungeonIgnoreWeakenNote'))
      }
    }
    const mapName = nodeMapNameMap.get(result.nodeId)
    const subtitle = dungeonMode || result.trial
      ? (mapName ? `${nodeName(result.nodeId)} · ${mapName}` : nodeName(result.nodeId))
      : mapName
    return (
      <FloatingInfoCard
        title={targetTitle(result)}
        subtitle={subtitle}
        badge={lines.length > 0 ? t('combat.simulator.nodeBonusCount', { count: lines.length }) : undefined}
        badgeTone="gold"
        lines={displayLines}
      />
    )
  }, [nodeBonusLines, nodeEnvMap, nodeMapNameMap, nodeName, t, targetTitle])

  const rows = useMemo(() =>
    results.map((r, index) => ({
      index,
      result: r,
      summary: summarizeMember(r, 0, marketStats),
    })),
  [marketStats, results])

  const sortedRows = useMemo(() => {
    if (sortKey === 'default') return rows
    const list = [...rows]
    const sign = sortDir === 'asc' ? 1 : -1
    list.sort((a, b) => {
      let va = 0
      let vb = 0
      switch (sortKey) {
        case 'repeats': va = a.summary.repeatsPerHour; vb = b.summary.repeatsPerHour; break
        case 'exp': va = a.summary.expPerHour; vb = b.summary.expPerHour; break
        case 'sixDim': va = a.summary.sixDimPerHour; vb = b.summary.sixDimPerHour; break
        case 'value': va = a.summary.valuePerHour; vb = b.summary.valuePerHour; break
        case 'deaths':
          va = isDungeonBatch ? a.summary.failedRuns * 10000 + a.summary.deaths : a.summary.deaths
          vb = isDungeonBatch ? b.summary.failedRuns * 10000 + b.summary.deaths : b.summary.deaths
          break
        case 'clearRate': va = a.summary.clearRate; vb = b.summary.clearRate; break
        case 'avgRunTime': va = a.summary.avgRunSeconds; vb = b.summary.avgRunSeconds; break
        case 'expPerEnergy': va = a.summary.expPerEnergy; vb = b.summary.expPerEnergy; break
        case 'valuePerEnergy': va = a.summary.valuePerEnergy; vb = b.summary.valuePerEnergy; break
      }
      if (va !== vb) return (va - vb) * sign
      return a.index - b.index
    })
    return list
  }, [isDungeonBatch, rows, sortDir, sortKey])

  const toggleSort = useCallback((key: Exclude<SortKey, 'default'>) => {
    if (sortKey === key) {
      setSortDir(prev => prev === 'desc' ? 'asc' : 'desc')
    } else {
      setSortKey(key)
      setSortDir(key === 'deaths' || key === 'avgRunTime' ? 'asc' : 'desc')
    }
  }, [sortKey])

  const champions = useMemo(() => {
    if (rows.length === 0) return null
    if (isDungeonBatch) {
      let bestRev = rows[0]
      let bestExp = rows[0]
      let bestSix = rows[0]
      let bestSafe = rows[0]
      for (const row of rows) {
        if (row.summary.valuePerEnergy > bestRev.summary.valuePerEnergy
          || (row.summary.valuePerEnergy === bestRev.summary.valuePerEnergy && row.summary.valuePerHour > bestRev.summary.valuePerHour)) {
          bestRev = row
        }
        if (row.summary.expPerEnergy > bestExp.summary.expPerEnergy
          || (row.summary.expPerEnergy === bestExp.summary.expPerEnergy && row.summary.expPerHour > bestExp.summary.expPerHour)) {
          bestExp = row
        }
        if (row.summary.valuePerHour > bestSix.summary.valuePerHour) {
          bestSix = row
        }
        if (row.summary.clearRate > bestSafe.summary.clearRate
          || (row.summary.clearRate === bestSafe.summary.clearRate && row.summary.deaths < bestSafe.summary.deaths)
          || (row.summary.clearRate === bestSafe.summary.clearRate && row.summary.deaths === bestSafe.summary.deaths && row.summary.clearedRunsPerHour > bestSafe.summary.clearedRunsPerHour)) {
          bestSafe = row
        }
      }
      return { bestRev, bestExp, bestSix, bestSafe }
    }
    let bestRev = rows[0]
    let bestExp = rows[0]
    let bestSix = rows[0]
    let bestSafe = rows[0]
    for (const row of rows) {
      if (row.summary.valuePerHour > bestRev.summary.valuePerHour) bestRev = row
      if (row.summary.expPerHour > bestExp.summary.expPerHour) bestExp = row
      if (row.summary.sixDimPerHour > bestSix.summary.sixDimPerHour) bestSix = row
      if (row.summary.deaths < bestSafe.summary.deaths
        || (row.summary.deaths === bestSafe.summary.deaths && row.summary.repeatsPerHour > bestSafe.summary.repeatsPerHour)) {
        bestSafe = row
      }
    }
    return { bestRev, bestExp, bestSix, bestSafe }
  }, [isDungeonBatch, rows])

  const pickerOptions = useMemo<ResultPickerOption[]>(() =>
    rows.map(({ index, result, summary }) => {
      const tName = targetTitle(result)
      const dLabel = resultDiffLabel(result)
      const nName = nodeName(result.nodeId)
      const mName = isDungeonResult(result) ? nName : (nodeMapNameMap.get(result.nodeId) ?? '')
      const label = `${tName} · ${dLabel}`
      return {
        index,
        label,
        mapName: mName,
        valuePerHour: summary.valuePerHour,
        searchText: `${tName} ${nName} ${mName} ${dLabel}`.toLowerCase(),
      }
    }),
  [nodeMapNameMap, nodeName, resultDiffLabel, rows, targetTitle])

  if (results.length === 0 || !current) return null

  const currentHours = current.simulatedSeconds > 0 ? current.simulatedSeconds / 3600 : 0
  const simSecs = current.simulatedSeconds > 0 ? current.simulatedSeconds : 0
  const perSec = (value: number) => simSecs > 0 ? value / simSecs : 0

  const maxDealtPerSec = currentMember
    ? Math.max(1e-9, ...currentMember.combatStats.map(u =>
        perSec(u.damageDealtPhysical + u.damageDealtSpell + u.damageDealtTrue)))
    : 1
  const maxTakenPerSec = currentMember
    ? Math.max(1e-9, ...currentMember.combatStats.map(u =>
        perSec(u.damageTakenPhysical + u.damageTakenSpell + u.damageTakenTrue)))
    : 1

  const currentValuation = currentMember ? computeMemberValuation(currentMember, marketStats) : null

  const renderSortArrow = (key: Exclude<SortKey, 'default'>) => {
    if (sortKey !== key) return <span className="sim-sort-indicator is-idle" aria-hidden="true">⇅</span>
    return <span className="sim-sort-indicator is-active" aria-hidden="true">{sortDir === 'desc' ? '▼' : '▲'}</span>
  }

  const resolveAriaSort = (key: Exclude<SortKey, 'default'>): 'ascending' | 'descending' | 'none' => {
    if (sortKey !== key) return 'none'
    return sortDir === 'asc' ? 'ascending' : 'descending'
  }

  const handleSortHeaderKeyDown = (
    event: React.KeyboardEvent<HTMLTableCellElement>,
    key: Exclude<SortKey, 'default'>,
  ) => {
    if (isImeComposingKeyEvent(event.nativeEvent)) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      toggleSort(key)
    }
  }

  const renderElementPopoverContent = (
    unit: SimulatorCombatUnitStatDto,
    mode: 'dealt' | 'taken',
  ) => {
    const unitLabel = unitDisplayName(unit)
    const breakdown = mode === 'dealt' ? unit.damageDealtByElement : unit.damageTakenByElement
    const phys = mode === 'dealt' ? unit.damageDealtPhysical : unit.damageTakenPhysical
    const spell = mode === 'dealt' ? unit.damageDealtSpell : unit.damageTakenSpell
    const trueDmg = mode === 'dealt' ? unit.damageDealtTrue : unit.damageTakenTrue
    const total = phys + spell + trueDmg
    const itemsList = ELEMENT_META
      .map(meta => ({ ...meta, value: breakdown[meta.key] }))
      .filter(entry => entry.value > 0)
      .sort((a, b) => b.value - a.value)

    return (
      <div className="sim-elem-popover">
        <div className="sim-elem-popover-title">
          {t(mode === 'dealt' ? 'combat.simulator.elementBreakdownDealtTitle' : 'combat.simulator.elementBreakdownTakenTitle', { name: unitLabel })}
        </div>
        <div className="sim-elem-popover-cats">
          <span>{t('combat.encounter.damageCategory.physical')}: <UnitNumber value={perSec(phys)} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip /></span>
          <span>{t('combat.encounter.damageCategory.spell')}: <UnitNumber value={perSec(spell)} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip /></span>
          <span>{t('combat.encounter.damageCategory.true')}: <UnitNumber value={perSec(trueDmg)} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip /></span>
        </div>
        {total <= 0 || itemsList.length === 0 ? (
          <div className="sim-elem-popover-empty">{t('combat.simulator.noDamageRecorded')}</div>
        ) : (
          <div className="sim-elem-popover-list">
            {itemsList.map(entry => {
              const pct = (entry.value / total) * 100
              return (
                <div key={entry.key} className="sim-elem-row">
                  <span className={`sim-elem-name ${entry.toneClass}`}>{t(entry.labelKey)}</span>
                  <div className="sim-elem-bar-bg">
                    <div className={`sim-elem-bar-fill ${entry.toneClass}`} style={{ width: `${Math.min(100, pct)}%` }} />
                  </div>
                  <span className="sim-elem-pct">{pct.toFixed(1)}%</span>
                  <span className="sim-elem-rate">
                    <UnitNumber value={perSec(entry.value)} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip />
                  </span>
                </div>
              )
            })}
          </div>
        )}
        {mode === 'dealt' && (unit.damageSources?.length ?? 0) > 0 && (
          <div className="sim-elem-popover-sources">
            <div className="sim-elem-popover-sources-title">{t('combat.simulator.sourceBreakdownTitle')}</div>
            {[...(unit.damageSources ?? [])]
              .map(src => ({ src, sum: src.physical + src.spell + src.trueDamage }))
              .filter(entry => entry.sum > 0)
              .sort((a, b) => b.sum - a.sum)
              .map(({ src, sum }) => {
                const pct = total > 0 ? (sum / total) * 100 : 0
                return (
                  <div key={src.sourceKey} className="sim-elem-row">
                    <span className="sim-elem-name sim-source-name"><SourceReferenceView sourceKey={src.sourceKey} /></span>
                    <div className="sim-elem-bar-bg">
                      <div className="sim-elem-bar-fill is-source" style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                    <span className="sim-elem-pct">{pct.toFixed(1)}%</span>
                    <span className="sim-elem-rate">
                      <UnitNumber value={perSec(sum)} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip />
                    </span>
                  </div>
                )
              })}
          </div>
        )}
        <div className="sim-elem-popover-foot">
          {t('combat.simulator.totalDamageLabel')}: <UnitNumber value={total} maxDecimals={1} disableTooltip />
        </div>
      </div>
    )
  }

  return (
    <div className="sim-results-view">
      {/* 顶部视图双组切换：简要对比 vs 详细剖析 */}
      {!current.trial && <div className="sim-result-group-switcher">
        <button
          type="button"
          className={`sim-group-tab ${groupView === 'comparison' ? 'is-active' : ''}`}
          onClick={() => setGroupView('comparison')}
        >
          {t('combat.simulator.resultTabComparison')} ({results.length})
        </button>
        <button
          type="button"
          className={`sim-group-tab ${groupView === 'details' ? 'is-active' : ''}`}
          onClick={() => setGroupView('details')}
        >
          {t('combat.simulator.resultTabDetails')}
        </button>
      </div>}

      {!current.trial && groupView === 'comparison' ? (
        <div className="sim-tab-content sim-tab-content--dense">
          {champions && (
            isDungeonBatch ? (
              <div className="sim-champions-strip">
                <button
                  type="button"
                  className="sim-champ-row champ-revenue"
                  onClick={() => { setSelectedIndex(champions.bestRev.index); setGroupView('details') }}
                >
                  <span className="sim-champ-badge">{t('combat.simulator.champDungeonValuePerEnergyTitle')}</span>
                  <span className="sim-champ-title">
                    {targetTitle(champions.bestRev.result)} · {resultDiffLabel(champions.bestRev.result)}
                  </span>
                  <span className="sim-champ-val text-gold">
                    <UnitNumber value={champions.bestRev.summary.valuePerEnergy} maxDecimals={2} suffix={t('combat.simulator.perEnergyUnit')} tooltipLabel={t('combat.simulator.compare.valuePerEnergy')} />
                  </span>
                </button>
                <button
                  type="button"
                  className="sim-champ-row champ-exp"
                  onClick={() => { setSelectedIndex(champions.bestExp.index); setGroupView('details') }}
                >
                  <span className="sim-champ-badge">{t('combat.simulator.champDungeonExpPerEnergyTitle')}</span>
                  <span className="sim-champ-title">
                    {targetTitle(champions.bestExp.result)} · {resultDiffLabel(champions.bestExp.result)}
                  </span>
                  <span className="sim-champ-val text-cyan">
                    <UnitNumber value={champions.bestExp.summary.expPerEnergy} maxDecimals={1} suffix={t('combat.simulator.perEnergyUnit')} tooltipLabel={t('combat.simulator.compare.expPerEnergy')} />
                  </span>
                </button>
                <button
                  type="button"
                  className="sim-champ-row champ-sixdim"
                  onClick={() => { setSelectedIndex(champions.bestSix.index); setGroupView('details') }}
                >
                  <span className="sim-champ-badge">{t('combat.simulator.champDungeonTimeValueTitle')}</span>
                  <span className="sim-champ-title">
                    {targetTitle(champions.bestSix.result)} · {resultDiffLabel(champions.bestSix.result)}
                  </span>
                  <span className="sim-champ-val text-emerald">
                    <UnitNumber value={champions.bestSix.summary.valuePerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} tooltipLabel={t('combat.simulator.compare.valuePerHour')} />
                  </span>
                </button>
                <button
                  type="button"
                  className="sim-champ-row champ-safe"
                  onClick={() => { setSelectedIndex(champions.bestSafe.index); setGroupView('details') }}
                >
                  <span className="sim-champ-badge">{t('combat.simulator.champDungeonClearTitle')}</span>
                  <span className="sim-champ-title">
                    {targetTitle(champions.bestSafe.result)} · {resultDiffLabel(champions.bestSafe.result)}
                  </span>
                  <span className="sim-champ-val">
                    {Math.round(champions.bestSafe.summary.clearRate * 100)}%
                    <span className="sim-champ-inline-sep">·</span>
                    {champions.bestSafe.summary.clearedRuns}/{champions.bestSafe.summary.completedRuns}
                  </span>
                </button>
              </div>
            ) : (
            <div className="sim-champions-strip">
              <button
                type="button"
                className="sim-champ-row champ-revenue"
                onClick={() => { setSelectedIndex(champions.bestRev.index); setGroupView('details') }}
              >
                <span className="sim-champ-badge">{t('combat.simulator.champRevenueTitle')}</span>
                <span className="sim-champ-title">
                  {targetTitle(champions.bestRev.result)} · {resultDiffLabel(champions.bestRev.result)}
                </span>
                <span className="sim-champ-val text-gold">
                  <UnitNumber value={champions.bestRev.summary.valuePerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} tooltipLabel={t('combat.simulator.compare.valuePerHour')} />
                </span>
              </button>
              <button
                type="button"
                className="sim-champ-row champ-exp"
                onClick={() => { setSelectedIndex(champions.bestExp.index); setGroupView('details') }}
              >
                <span className="sim-champ-badge">{t('combat.simulator.champExpTitle')}</span>
                <span className="sim-champ-title">
                  {targetTitle(champions.bestExp.result)} · {resultDiffLabel(champions.bestExp.result)}
                </span>
                <span className="sim-champ-val text-cyan">
                  <UnitNumber value={champions.bestExp.summary.expPerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} tooltipLabel={t('combat.simulator.result.expPerHour')} />
                </span>
              </button>
              <button
                type="button"
                className="sim-champ-row champ-sixdim"
                onClick={() => { setSelectedIndex(champions.bestSix.index); setGroupView('details') }}
              >
                <span className="sim-champ-badge">{t('combat.simulator.champSixDimTitle')}</span>
                <span className="sim-champ-title">
                  {targetTitle(champions.bestSix.result)} · {resultDiffLabel(champions.bestSix.result)}
                </span>
                <span className="sim-champ-val text-emerald">
                  <UnitNumber value={champions.bestSix.summary.sixDimPerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} tooltipLabel={t('combat.simulator.compare.sixDimPerHour')} />
                </span>
              </button>
              <button
                type="button"
                className="sim-champ-row champ-safe"
                onClick={() => { setSelectedIndex(champions.bestSafe.index); setGroupView('details') }}
              >
                <span className="sim-champ-badge">{t('combat.simulator.champSafeTitle')}</span>
                <span className="sim-champ-title">
                  {targetTitle(champions.bestSafe.result)} · {resultDiffLabel(champions.bestSafe.result)}
                </span>
                <span className="sim-champ-val">
                  {t('combat.simulator.result.deaths')} <UnitNumber value={champions.bestSafe.summary.deaths} showDecimals={false} disableTooltip />
                  <span className="sim-champ-inline-sep">·</span>
                  <UnitNumber value={champions.bestSafe.summary.repeatsPerHour} maxDecimals={1} suffix={t('combat.report.encountersPerHour')} disableTooltip />
                </span>
              </button>
            </div>
            )
          )}

          <div className="sim-card sim-card--dense">
            <div className="sim-card-header">
              <span className="sim-card-title">{t('combat.simulator.resultTabComparison')}</span>
              <span className="sim-card-sub">
                {t('combat.simulator.seedTitle')}: {runSeed}
              </span>
            </div>
            <div className="sim-data-table-wrap sim-compare-table-desktop">
              {isDungeonBatch ? (
                <table className="sim-data-table sim-data-table--dense">
                  <thead>
                    <tr>
                      <th>{t('combat.simulator.compare.dungeon')}</th>
                      <th>{t('combat.simulator.difficultyLabel')}</th>
                      <th aria-sort={resolveAriaSort('clearRate')} className="sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('clearRate')} onKeyDown={event => handleSortHeaderKeyDown(event, 'clearRate')}>
                        <span>{t('combat.simulator.compare.clearRate')}{renderSortArrow('clearRate')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('avgRunTime')} className="sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('avgRunTime')} onKeyDown={event => handleSortHeaderKeyDown(event, 'avgRunTime')}>
                        <span>{t('combat.simulator.compare.avgRunTime')}{renderSortArrow('avgRunTime')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('expPerEnergy')} className="th-highlight-cyan sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('expPerEnergy')} onKeyDown={event => handleSortHeaderKeyDown(event, 'expPerEnergy')}>
                        <span>{t('combat.simulator.compare.expPerEnergy')}{renderSortArrow('expPerEnergy')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('valuePerEnergy')} className="th-highlight-gold sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('valuePerEnergy')} onKeyDown={event => handleSortHeaderKeyDown(event, 'valuePerEnergy')}>
                        <span>{t('combat.simulator.compare.valuePerEnergy')}{renderSortArrow('valuePerEnergy')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('value')} className="th-highlight-emerald sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('value')} onKeyDown={event => handleSortHeaderKeyDown(event, 'value')}>
                        <span>{t('combat.simulator.compare.valuePerHour')}{renderSortArrow('value')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('deaths')} className="sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('deaths')} onKeyDown={event => handleSortHeaderKeyDown(event, 'deaths')}>
                        <span>{t('combat.simulator.compare.wipesAndDeaths')}{renderSortArrow('deaths')}</span>
                      </th>
                      <th>{t('combat.simulator.compare.action')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.map(({ index, result, summary }) => {
                      const isRev = champions?.bestRev.index === index && rows.length > 1
                      const isExp = champions?.bestExp.index === index && rows.length > 1
                      const diffMeta = getDungeonDifficultyMeta(result.difficulty)
                      const failedWaveTooltip = summary.failedWaveGroups
                        .map(g => t('combat.simulator.dungeonFailedWaveTag', { wave: g.wave, count: g.count }))
                        .join(' · ')
                      return (
                        <tr key={index}>
                          <td>
                            <FloatingPopover
                              trigger="hover"
                              placement="top"
                              size="small"
                              interactive={false}
                              content={() => renderTargetHoverCard(result)}
                            >
                              <span className="sim-node-hover-target">
                                <strong>{targetTitle(result)}</strong>
                              </span>
                            </FloatingPopover>
                            {isRev && <span className="sim-tag-champ champ-tag-rev">{t('combat.simulator.champTagRev')}</span>}
                            {isExp && <span className="sim-tag-champ champ-tag-exp">{t('combat.simulator.champTagExp')}</span>}
                          </td>
                          <td>
                            <span className={`sim-difficulty-tag sim-dungeon-diff-tag is-tone-${diffMeta.styleTone}`}>
                              {resultDiffLabel(result)}
                            </span>
                            {summary.energyCostPerRun > 0 && (
                              <span className="sim-dungeon-cost-inline">
                                {t('combat.simulator.dungeonCostBadge', { cost: summary.energyCostPerRun })}
                              </span>
                            )}
                          </td>
                          <td className={`sim-num-cell ${summary.failedRuns > 0 ? (summary.clearedRuns > 0 ? 'text-gold' : 'text-crimson') : 'text-emerald'}`}>
                            <strong>{Math.round(summary.clearRate * 100)}%</strong>
                            <span className="sim-cell-sub-inline">({summary.clearedRuns}/{summary.completedRuns})</span>
                          </td>
                          <td className="sim-num-cell">
                            <span>{summary.avgRunSeconds.toFixed(1)}s</span>
                          </td>
                          <td className="td-highlight-cyan sim-num-cell">
                            <UnitNumber value={summary.expPerEnergy} maxDecimals={1} tooltipLabel={t('combat.simulator.compare.expPerEnergy')} />
                          </td>
                          <td className="td-highlight-gold sim-num-cell">
                            <UnitNumber value={summary.valuePerEnergy} maxDecimals={2} tooltipLabel={t('combat.simulator.compare.valuePerEnergy')} />
                          </td>
                          <td className="td-highlight-emerald sim-num-cell">
                            <UnitNumber value={summary.valuePerHour} maxDecimals={1} tooltipLabel={t('combat.simulator.compare.valuePerHour')} />
                          </td>
                          <td
                            className={`sim-num-cell ${summary.failedRuns > 0 || summary.deaths > 0 ? 'text-crimson' : 'text-emerald'}`}
                            title={failedWaveTooltip || undefined}
                          >
                            {t('combat.simulator.dungeonWipesInline', { wipes: summary.failedRuns, deaths: summary.deaths })}
                          </td>
                          <td>
                            <button
                              type="button"
                              className="sim-table-action-btn"
                              onClick={() => {
                                setSelectedIndex(index)
                                setGroupView('details')
                              }}
                            >
                              {t('combat.simulator.viewDetails')}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              ) : (
                <table className="sim-data-table sim-data-table--dense">
                  <thead>
                    <tr>
                      <th>{t('combat.simulator.compare.node')}</th>
                      <th>{t('combat.simulator.difficultyLabel')}</th>
                      <th aria-sort={resolveAriaSort('repeats')} className="sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('repeats')} onKeyDown={event => handleSortHeaderKeyDown(event, 'repeats')}>
                        <span>{t('combat.simulator.result.repeatsPerHour')}{renderSortArrow('repeats')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('exp')} className="th-highlight-cyan sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('exp')} onKeyDown={event => handleSortHeaderKeyDown(event, 'exp')}>
                        <span>{t('combat.simulator.result.expPerHour')}{renderSortArrow('exp')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('sixDim')} className="th-highlight-emerald sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('sixDim')} onKeyDown={event => handleSortHeaderKeyDown(event, 'sixDim')}>
                        <span>{t('combat.simulator.compare.sixDimPerHour')}{renderSortArrow('sixDim')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('value')} className="th-highlight-gold sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('value')} onKeyDown={event => handleSortHeaderKeyDown(event, 'value')}>
                        <span>{t('combat.simulator.compare.valuePerHour')}{renderSortArrow('value')}</span>
                      </th>
                      <th aria-sort={resolveAriaSort('deaths')} className="sim-th-sortable" tabIndex={0} title={t('combat.simulator.sortHint')} onClick={() => toggleSort('deaths')} onKeyDown={event => handleSortHeaderKeyDown(event, 'deaths')}>
                        <span>{t('combat.simulator.result.deaths')}{renderSortArrow('deaths')}</span>
                      </th>
                      <th>{t('combat.simulator.compare.action')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedRows.map(({ index, result, summary }) => {
                      const isRev = champions?.bestRev.index === index && rows.length > 1
                      const isExp = champions?.bestExp.index === index && rows.length > 1
                      return (
                        <tr key={index}>
                          <td>
                            <FloatingPopover
                              trigger="hover"
                              placement="top"
                              size="small"
                              interactive={false}
                              content={() => renderTargetHoverCard(result)}
                            >
                              <span className="sim-node-hover-target">
                                <strong>{targetTitle(result)}</strong>
                              </span>
                            </FloatingPopover>
                            {isRev && <span className="sim-tag-champ champ-tag-rev">{t('combat.simulator.champTagRev')}</span>}
                            {isExp && <span className="sim-tag-champ champ-tag-exp">{t('combat.simulator.champTagExp')}</span>}
                          </td>
                          <td><span className="sim-difficulty-tag">{resultDiffLabel(result)}</span></td>
                          <td className="sim-num-cell">
                            <UnitNumber value={summary.repeatsPerHour} maxDecimals={1} tooltipLabel={t('combat.simulator.result.repeatsPerHour')} />
                          </td>
                          <td className="td-highlight-cyan sim-num-cell">
                            <UnitNumber value={summary.expPerHour} maxDecimals={1} tooltipLabel={t('combat.simulator.result.expPerHour')} />
                          </td>
                          <td className="td-highlight-emerald sim-num-cell">
                            <UnitNumber value={summary.sixDimPerHour} maxDecimals={1} tooltipLabel={t('combat.simulator.compare.sixDimPerHour')} />
                          </td>
                          <td className="td-highlight-gold sim-num-cell">
                            <UnitNumber value={summary.valuePerHour} maxDecimals={1} tooltipLabel={t('combat.simulator.compare.valuePerHour')} />
                          </td>
                          <td className={`sim-num-cell ${summary.deaths > 0 ? 'text-crimson' : 'text-emerald'}`}>
                            <UnitNumber value={summary.deaths} showDecimals={false} tooltipLabel={t('combat.simulator.result.deaths')} />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="sim-table-action-btn"
                              onClick={() => {
                                setSelectedIndex(index)
                                setGroupView('details')
                              }}
                            >
                              {t('combat.simulator.viewDetails')}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {/* 手机端对比卡片列表（≤ 640px 取代超宽横滚表） */}
            <div className="sim-mobile-compare-list">
              <div className="sim-mobile-sort-bar">
                <label className="sim-mobile-sort-field">
                  <span className="sim-mobile-sort-label">{t('combat.simulator.mobileSortBy')}</span>
                  <select
                    className="sim-select sim-select--compact"
                    value={sortKey}
                    onChange={e => {
                      const nextKey = e.target.value as SortKey
                      setSortKey(nextKey)
                      if (nextKey !== 'default') {
                        setSortDir(nextKey === 'deaths' || nextKey === 'avgRunTime' ? 'asc' : 'desc')
                      }
                    }}
                  >
                    <option value="default">{t('combat.simulator.mobileSortDefault')}</option>
                    {isDungeonBatch ? (
                      <>
                        <option value="valuePerEnergy">{t('combat.simulator.compare.valuePerEnergy')}</option>
                        <option value="expPerEnergy">{t('combat.simulator.compare.expPerEnergy')}</option>
                        <option value="value">{t('combat.simulator.compare.valuePerHour')}</option>
                        <option value="clearRate">{t('combat.simulator.compare.clearRate')}</option>
                        <option value="avgRunTime">{t('combat.simulator.compare.avgRunTime')}</option>
                        <option value="deaths">{t('combat.simulator.compare.wipesAndDeaths')}</option>
                      </>
                    ) : (
                      <>
                        <option value="value">{t('combat.simulator.compare.valuePerHour')}</option>
                        <option value="exp">{t('combat.simulator.result.expPerHour')}</option>
                        <option value="sixDim">{t('combat.simulator.compare.sixDimPerHour')}</option>
                        <option value="repeats">{t('combat.simulator.result.repeatsPerHour')}</option>
                        <option value="deaths">{t('combat.simulator.result.deaths')}</option>
                      </>
                    )}
                  </select>
                </label>
                {sortKey !== 'default' && (
                  <button
                    type="button"
                    className="sim-batch-btn sim-mobile-sort-dir-btn"
                    onClick={() => setSortDir(prev => prev === 'desc' ? 'asc' : 'desc')}
                  >
                    {sortDir === 'desc' ? '▼' : '▲'}
                  </button>
                )}
              </div>

              <div className="sim-mobile-compare-cards">
                {sortedRows.map(({ index, result, summary }) => {
                  const isRev = champions?.bestRev.index === index && rows.length > 1
                  const isExp = champions?.bestExp.index === index && rows.length > 1
                  const diffMeta = isDungeonBatch ? getDungeonDifficultyMeta(result.difficulty) : null
                  return (
                    <button
                      key={index}
                      type="button"
                      className="sim-mobile-compare-card"
                      onClick={() => {
                        setSelectedIndex(index)
                        setGroupView('details')
                      }}
                    >
                      <div className="sim-mobile-compare-head">
                        <div className="sim-mobile-compare-title-row">
                          <strong className="sim-mobile-compare-name">{targetTitle(result)}</strong>
                          {isRev && <span className="sim-tag-champ champ-tag-rev">{t('combat.simulator.champTagRev')}</span>}
                          {isExp && <span className="sim-tag-champ champ-tag-exp">{t('combat.simulator.champTagExp')}</span>}
                        </div>
                        <div className="sim-mobile-compare-head-right">
                          <span className={`sim-difficulty-tag${diffMeta ? ` sim-dungeon-diff-tag is-tone-${diffMeta.styleTone}` : ''}`}>
                            {resultDiffLabel(result)}
                          </span>
                          {isDungeonBatch && summary.energyCostPerRun > 0 && (
                            <span className="sim-dungeon-cost-inline">
                              {t('combat.simulator.dungeonCostBadge', { cost: summary.energyCostPerRun })}
                            </span>
                          )}
                          <span className="sim-mobile-compare-arrow" aria-hidden="true">›</span>
                        </div>
                      </div>

                      {isDungeonBatch ? (
                        <div className="sim-mobile-compare-metrics">
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.compare.valuePerEnergy')}</span>
                            <span className="sim-mobile-metric-val text-gold">
                              <UnitNumber value={summary.valuePerEnergy} maxDecimals={2} disableTooltip />
                            </span>
                          </div>
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.compare.expPerEnergy')}</span>
                            <span className="sim-mobile-metric-val text-cyan">
                              <UnitNumber value={summary.expPerEnergy} maxDecimals={1} disableTooltip />
                            </span>
                          </div>
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.compare.clearRate')}</span>
                            <span className={`sim-mobile-metric-val ${summary.failedRuns > 0 ? (summary.clearedRuns > 0 ? 'text-gold' : 'text-crimson') : 'text-emerald'}`}>
                              {Math.round(summary.clearRate * 100)}%
                              <small className="sim-cell-sub-inline">({summary.clearedRuns}/{summary.completedRuns})</small>
                            </span>
                          </div>
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.compare.avgRunTime')}</span>
                            <span className="sim-mobile-metric-val">
                              {summary.avgRunSeconds.toFixed(1)}s
                              <small className={`sim-cell-sub-inline ${summary.failedRuns > 0 || summary.deaths > 0 ? 'text-crimson' : ''}`}>
                                {t('combat.simulator.dungeonWipesInline', { wipes: summary.failedRuns, deaths: summary.deaths })}
                              </small>
                            </span>
                          </div>
                        </div>
                      ) : (
                        <div className="sim-mobile-compare-metrics">
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.compare.valuePerHour')}</span>
                            <span className="sim-mobile-metric-val text-gold">
                              <UnitNumber value={summary.valuePerHour} maxDecimals={1} disableTooltip />
                            </span>
                          </div>
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.result.expPerHour')}</span>
                            <span className="sim-mobile-metric-val text-cyan">
                              <UnitNumber value={summary.expPerHour} maxDecimals={1} disableTooltip />
                            </span>
                          </div>
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">{t('combat.simulator.compare.sixDimPerHour')}</span>
                            <span className="sim-mobile-metric-val text-emerald">
                              <UnitNumber value={summary.sixDimPerHour} maxDecimals={1} disableTooltip />
                            </span>
                          </div>
                          <div className="sim-mobile-metric">
                            <span className="sim-mobile-metric-label">
                              {t('combat.simulator.result.repeatsPerHour')} / {t('combat.simulator.result.deaths')}
                            </span>
                            <span className="sim-mobile-metric-val">
                              <UnitNumber value={summary.repeatsPerHour} maxDecimals={1} disableTooltip />
                              <small className={`sim-cell-sub-inline ${summary.deaths > 0 ? 'text-crimson' : 'text-emerald'}`}>
                                · <UnitNumber value={summary.deaths} showDecimals={false} disableTooltip />
                              </small>
                            </span>
                          </div>
                        </div>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="sim-tab-content sim-tab-content--dense">
          {/* 顶部紧凑单行：支持搜索的地点下拉框 + 多成员切换 + 子 Tab */}
          <div className="sim-details-topbar">
            {results.length > 1 ? (
              <div className="sim-details-picker-group">
                <span className="sim-picker-label">
                  {isDungeonResult(current) ? t('combat.simulator.dungeonTargets') : t('combat.simulator.targets')}
                </span>
                <SearchableResultSelect
                  options={pickerOptions}
                  selectedIndex={safeIndex}
                  onSelect={setSelectedIndex}
                />
                <FloatingPopover
                  trigger="hover"
                  placement="top"
                  size="small"
                  interactive={false}
                  content={() => renderTargetHoverCard(current)}
                >
                  <span className="sim-node-bonus-hint">ⓘ</span>
                </FloatingPopover>
              </div>
            ) : (
              <div className="sim-details-picker-group">
                <FloatingPopover
                  trigger="hover"
                  placement="top"
                  size="small"
                  interactive={false}
                  content={() => renderTargetHoverCard(current)}
                >
                  <span className="sim-node-hover-target">
                    <strong>{targetTitle(current)} · {resultDiffLabel(current)}</strong>
                  </span>
                </FloatingPopover>
              </div>
            )}

            {current.members.length > 1 && (
              <div className="sim-details-picker-group">
                <span className="sim-picker-label">{t('combat.simulator.result.memberSwitch')}</span>
                <div className="sim-picker-pills">
                  {current.members.map((m, mi) => (
                    <button
                      key={mi}
                      type="button"
                      className={`sim-picker-pill ${mi === safeMemberIndex ? 'is-active' : ''}`}
                      onClick={() => setSelectedMemberIndex(mi)}
                    >
                      <span>{m.displayName}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="sim-nav-pills sim-nav-pills--compact">
              {(['overview', 'combat', 'yields', 'logs'] as const).map(tab => (
                <button
                  key={tab}
                  type="button"
                  className={`sim-nav-pill ${detailTab === tab ? 'is-active' : ''}`}
                  onClick={() => setDetailTab(tab)}
                >
                  {t(`combat.simulator.resultTab${tab[0].toUpperCase()}${tab.slice(1)}`)}
                </button>
              ))}
            </div>
          </div>

          {currentMember && detailTab === 'overview' && (
            <div className="sim-tab-content sim-tab-content--dense">
              <div className="sim-card sim-card--dense">
                <div className="sim-card-header">
                  <span className="sim-card-title">
                    <FloatingPopover
                      trigger="hover"
                      placement="top"
                      size="small"
                      interactive={false}
                      content={() => renderTargetHoverCard(current)}
                    >
                      <span className="sim-node-hover-target">{targetTitle(current)}</span>
                    </FloatingPopover>
                    {' · '}{resultDiffLabel(current)}{' · '}{currentMember.displayName}
                  </span>
                  <span className="sim-card-sub">
                    {t('combat.simulator.seedTitle')} {current.seed ?? runSeed}
                  </span>
                </div>
                <div className="sim-kpi-grid sim-kpi-grid--dense">
                  {current.trial ? <>
                    <div className="sim-kpi-row-item">
                      <span className="sim-kpi-label">{t('combat.simulator.trialStart')}</span>
                      <span className="sim-kpi-val-inline">{t('combat.simulator.trialWave', { wave: current.trial.startWave, cloud: getTribulationCloudName(current.trial.startWave) })}</span>
                    </div>
                    <div className="sim-kpi-row-item">
                      <span className="sim-kpi-label">{t('combat.simulator.trialStacks')}</span>
                      <span className="sim-kpi-val-inline"><UnitNumber value={current.trial.failureStacks} showDecimals={false} /></span>
                    </div>
                    <div className="sim-kpi-row-item">
                      <span className="sim-kpi-label">{t('combat.simulator.trialTime')}</span>
                      <span className="sim-kpi-val-inline"><UnitNumber value={current.simulatedSeconds} maxDecimals={2} suffix={t('combat.simulator.secondsUnit')} /></span>
                    </div>
                  </> : current.dungeonSummary ? (
                    <>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.dungeonKpiClearRate')}</span>
                        <span className={`sim-kpi-val-inline ${current.dungeonSummary.failedRuns > 0 ? (current.dungeonSummary.clearedRuns > 0 ? 'text-gold' : 'text-crimson') : 'text-emerald'}`}>
                          {Math.round((current.dungeonSummary.completedRuns > 0
                            ? current.dungeonSummary.clearedRuns / current.dungeonSummary.completedRuns
                            : 0) * 100)}%
                          <small>
                            {current.dungeonSummary.clearedRuns}/{current.dungeonSummary.completedRuns} {t('combat.simulator.runsUnit')}
                          </small>
                        </span>
                      </div>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.dungeonKpiAvgTime')}</span>
                        <span className="sim-kpi-val-inline">
                          {(current.dungeonSummary.completedRuns > 0
                            ? current.simulatedSeconds / current.dungeonSummary.completedRuns
                            : 0).toFixed(1)}s
                          <small>{t('combat.simulator.simulatedSeconds', { s: Math.round(current.simulatedSeconds) })}</small>
                        </span>
                      </div>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.dungeonKpiEnergy')}</span>
                        <span className="sim-kpi-val-inline">
                          <UnitNumber value={current.dungeonSummary.totalEnergySpent} showDecimals={false} tooltipLabel={t('combat.simulator.dungeonKpiEnergy')} />
                          <small>{t('combat.simulator.dungeonCostBadge', { cost: current.dungeonSummary.energyPerRun })}/{t('combat.simulator.runsUnit')}</small>
                        </span>
                      </div>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.dungeonKpiExpPerEnergy')}</span>
                        <span className="sim-kpi-val-inline text-cyan">
                          {current.dungeonSummary.totalEnergySpent > 0
                            ? <UnitNumber value={currentMember.lifetimeExperience / current.dungeonSummary.totalEnergySpent} maxDecimals={1} suffix={t('combat.simulator.perEnergyUnit')} tooltipLabel={t('combat.simulator.dungeonKpiExpPerEnergy')} />
                            : '—'}
                          <small>
                            {currentHours > 0
                              ? <UnitNumber value={currentMember.lifetimeExperience / currentHours} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
                              : '—'}
                          </small>
                        </span>
                      </div>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.dungeonKpiValuePerEnergy')}</span>
                        <span className="sim-kpi-val-inline text-gold">
                          {current.dungeonSummary.totalEnergySpent > 0 && currentValuation
                            ? <UnitNumber value={currentValuation.known / current.dungeonSummary.totalEnergySpent} maxDecimals={2} suffix={t('combat.simulator.perEnergyUnit')} tooltipLabel={t('combat.simulator.dungeonKpiValuePerEnergy')} />
                            : '—'}
                          <small>
                            {currentHours > 0 && currentValuation
                              ? <UnitNumber value={currentValuation.known / currentHours} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
                              : '—'}
                          </small>
                        </span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.result.encounters')}</span>
                        <span className="sim-kpi-val-inline">
                          <UnitNumber value={currentMember.encounters} showDecimals={false} tooltipLabel={t('combat.simulator.result.encounters')} />
                          <small>{t('combat.simulator.result.cycles')} <UnitNumber value={currentMember.cycles} showDecimals={false} disableTooltip /></small>
                        </span>
                      </div>
                      <div className="sim-kpi-row-item">
                        <span className="sim-kpi-label">{t('combat.simulator.result.repeatsPerHour')}</span>
                        <span className="sim-kpi-val-inline">
                          {currentHours > 0
                            ? <UnitNumber value={currentMember.completedRepeats / currentHours} maxDecimals={1} suffix={t('combat.report.encountersPerHour')} tooltipLabel={t('combat.simulator.result.repeatsPerHour')} />
                            : '—'}
                          <small>
                            {t('combat.simulator.result.repeats')}{' '}
                            <UnitNumber value={currentMember.completedRepeats} showDecimals={false} suffix={t('combat.simulator.encountersUnit')} disableTooltip />
                          </small>
                        </span>
                      </div>
                      <div className="sim-kpi-row-item" title={t('combat.simulator.realExpHint')}>
                        <span className="sim-kpi-label">{t('combat.simulator.realExpPerHourLabel')}</span>
                        <span className="sim-kpi-val-inline text-gold">
                          {currentHours > 0
                            ? <UnitNumber value={currentMember.lifetimeExperience / currentHours} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} tooltipLabel={t('combat.simulator.realExpPerHourLabel')} />
                            : '—'}
                          <small>{t('combat.simulator.realExpTotalLabel')} <UnitNumber value={currentMember.lifetimeExperience} maxDecimals={1} tooltipLabel={t('combat.simulator.realExpTotalLabel')} /></small>
                        </span>
                      </div>
                    </>
                  )}
                  <div className="sim-kpi-row-item">
                    <span className="sim-kpi-label">{t('combat.simulator.result.kills')}</span>
                    <span className="sim-kpi-val-inline">
                      <UnitNumber value={currentMember.normalKills + currentMember.eliteKills + currentMember.bossKills} showDecimals={false} tooltipLabel={t('combat.simulator.result.kills')} />
                      <small>{formatNumber(currentMember.normalKills, { showDecimals: false })}+{formatNumber(currentMember.eliteKills, { showDecimals: false })}+{formatNumber(currentMember.bossKills, { showDecimals: false })}</small>
                    </span>
                  </div>
                  <div className="sim-kpi-row-item">
                    <span className="sim-kpi-label">{t('combat.simulator.result.deaths')}</span>
                    <span className={`sim-kpi-val-inline ${currentMember.deaths > 0 ? 'text-crimson' : 'text-emerald'}`}>
                      <UnitNumber value={currentMember.deaths} showDecimals={false} disableTooltip />
                    </span>
                  </div>
                  {!current.trial && <div className="sim-kpi-row-item">
                    <span className="sim-kpi-label">{t('combat.simulator.result.combatExp')}</span>
                    <span className="sim-kpi-val-inline">
                      <UnitNumber value={currentMember.combatExperience} maxDecimals={1} tooltipLabel={t('combat.simulator.result.combatExp')} />
                      <small>
                        {currentHours > 0
                          ? <UnitNumber value={currentMember.combatExperience / currentHours} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
                          : '—'}
                      </small>
                    </span>
                  </div>}
                  <div className="sim-kpi-row-item">
                    <span className="sim-kpi-label">{t('combat.simulator.hp')} / {t('combat.simulator.mp')}</span>
                    <span className="sim-kpi-val-inline">
                      <UnitNumber value={currentMember.hitpoints} showDecimals={false} disableTooltip /> / <UnitNumber value={currentMember.manapoints} showDecimals={false} disableTooltip />
                      <small>
                        <UnitNumber value={currentMember.maxHitpoints} showDecimals={false} disableTooltip /> / <UnitNumber value={currentMember.maxManapoints} showDecimals={false} disableTooltip />
                      </small>
                    </span>
                  </div>
                  {!current.trial && <div className="sim-kpi-row-item">
                    <span className="sim-kpi-label">{t('combat.simulator.result.sixDimTotal')}</span>
                    <span className="sim-kpi-val-inline text-emerald">
                      <UnitNumber value={totalRootExp(currentMember)} maxDecimals={1} tooltipLabel={t('combat.simulator.result.sixDimTotal')} />
                      <small>
                        {currentHours > 0
                          ? <UnitNumber value={totalRootExp(currentMember) / currentHours} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
                          : '—'}
                      </small>
                    </span>
                  </div>}
                </div>

                {current.dungeonSummary && Object.keys(current.dungeonSummary.failedWaves).length > 0 && (
                  <div className="sim-inline-strip-section sim-failed-waves-strip">
                    <span className="wasm-sim-strip-label">{t('combat.simulator.dungeonFailedWavesLabel')}</span>
                    <div className="wasm-sim-root-values">
                      {groupFailedWaves(current.dungeonSummary).map(entry => (
                        <span key={entry.wave} className="wasm-sim-tag sim-failed-wave-pill">
                          {t('combat.simulator.dungeonFailedWaveTag', { wave: entry.wave, count: entry.count })}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {!current.trial && <div className="sim-inline-strip-section">
                  <span className="wasm-sim-strip-label">{t('combat.simulator.result.rootExp')}</span>
                  <div className="wasm-sim-root-values">
                    {ROOT_KEYS.map(k => (
                      <span key={k} className="wasm-sim-tag">
                        {t(ROOT_LABEL_KEYS[k])}{' '}
                        <UnitNumber value={currentMember.rootExp[k]} maxDecimals={1} tooltipLabel={t(ROOT_LABEL_KEYS[k])} />
                      </span>
                    ))}
                  </div>
                </div>}
              </div>

              {(currentMember.combatBuffCarry.length > 0 || (currentMember.combatSkills?.cooldowns ?? []).length > 0 || currentMember.combatAutoUseSlots.length > 0) && (
                <div className="sim-card sim-card--dense">
                  {currentMember.combatBuffCarry.length > 0 && (
                    <div className="sim-inline-strip-section">
                      <span className="wasm-sim-strip-label">{t('combat.simulator.result.buffs')}</span>
                      <div className="wasm-sim-item-chips">
                        {currentMember.combatBuffCarry.map((b, i) => (
                          <span key={i} className="wasm-sim-tag">
                            {resolveLocalizedEntityName(t, 'buff', b.buffId, b.name)}×{formatNumber(b.stacks, { showDecimals: false })} {b.remainingSeconds.toFixed(1)}s
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {(currentMember.combatSkills?.cooldowns ?? []).length > 0 && (
                    <div className="sim-inline-strip-section">
                      <span className="wasm-sim-strip-label">{t('combat.simulator.result.cooldowns')}</span>
                      <div className="wasm-sim-item-chips">
                        {(currentMember.combatSkills?.cooldowns ?? []).map((c, i) => (
                          <span key={i} className="wasm-sim-tag">
                            <ItemIcon itemId={c.abilityId} />{abilityName(c.abilityId)} {c.remainingSeconds.toFixed(1)}s
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {displayCombatSlotsInfo.slots.length > 0 && (
                    <div className="sim-inline-strip-section">
                      <span className="wasm-sim-strip-label">{t('combat.simulator.result.slots')}</span>
                      <div className="wasm-sim-item-chips">
                        {displayCombatSlotsInfo.slots.map((slot, i) => {
                          const remainingBal = slot.itemId
                            ? (displayCombatSlotsInfo.remainingBalances.get(slot.itemId) ?? 0)
                            : 0
                          const isVirtualUnlimited = Boolean(slot.enabled && slot.itemId) && (
                            slot.quantity >= VIRTUAL_UNLIMITED_STOCK_THRESHOLD ||
                            (slot.group === 'ability' && remainingBal >= VIRTUAL_UNLIMITED_STOCK_THRESHOLD)
                          )
                          const consumed = slot.itemId ? (consumedByItem.get(slot.itemId) ?? 0) : 0
                          return (
                            <span key={i} className="wasm-sim-tag">
                              {slot.itemId
                                ? isVirtualUnlimited
                                  ? (
                                      <ItemReference
                                        itemId={slot.itemId}
                                        valueContent={consumed > 0
                                          ? t('combat.simulator.result.slotUnlimitedConsumed', { count: formatNumber(consumed) })
                                          : t('combat.simulator.result.slotUnlimited')}
                                        className="wasm-sim-asset-inline"
                                      />
                                    )
                                  : <ItemReference itemId={slot.itemId} amount={slot.quantity} className="wasm-sim-asset-inline" />
                                : `#${slot.slotIndex} —`}
                              {slot.enabled ? '' : localeParens(t('combat.simulator.slotDisabled'))}
                            </span>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {currentMember && detailTab === 'combat' && (
            <div className="sim-tab-content sim-tab-content--dense">
              <div className="sim-combat-legend">
                <span><i className="combat-stats-seg combat-stats-seg--physical" />{t('combat.encounter.damageCategory.physical')}</span>
                <span><i className="combat-stats-seg combat-stats-seg--spell" />{t('combat.encounter.damageCategory.spell')}</span>
                <span><i className="combat-stats-seg combat-stats-seg--true" />{t('combat.encounter.damageCategory.true')}</span>
              </div>

              <div className="sim-two-column-tables">
                <div className="sim-column-table-box">
                  <h4 className="sim-table-box-title">{t('combat.simulator.damageTitle')}</h4>
                  <div className="sim-data-table-wrap">
                    <table className="sim-data-table sim-data-table--dense">
                      <thead>
                        <tr>
                          <th>{t('combat.simulator.result.unit')}</th>
                          <th>{t('combat.simulator.dealtPerSecond')}</th>
                          <th>{t('combat.simulator.healPerSecond')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentMember.combatStats.map((u, ui) => {
                          const physRate = perSec(u.damageDealtPhysical)
                          const spellRate = perSec(u.damageDealtSpell)
                          const trueRate = perSec(u.damageDealtTrue)
                          const dealtRate = physRate + spellRate + trueRate
                          const healRate = perSec(u.healingRegen + u.healingOther)
                          return (
                            <tr key={ui}>
                              <td className="sim-unit-name-cell">{unitDisplayName(u)}</td>
                              <td>
                                <FloatingPopover
                                  trigger="hover"
                                  placement="top"
                                  size="small"
                                  interactive={false}
                                  content={() => renderElementPopoverContent(u, 'dealt')}
                                >
                                  <div className="sim-dmg-cell sim-node-hover-target">
                                    <div className="sim-dmg-head">
                                      <strong className="sim-dmg-total">
                                        <UnitNumber value={dealtRate} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip />
                                      </strong>
                                      <span className="sim-dmg-split">
                                        {physRate > 0 && <em className="is-phys">{t('combat.simulator.physShort')} <UnitNumber value={physRate} maxDecimals={1} disableTooltip /></em>}
                                        {spellRate > 0 && <em className="is-spell">{t('combat.simulator.spellShort')} <UnitNumber value={spellRate} maxDecimals={1} disableTooltip /></em>}
                                        {trueRate > 0 && <em className="is-true">{t('combat.simulator.trueShort')} <UnitNumber value={trueRate} maxDecimals={1} disableTooltip /></em>}
                                      </span>
                                    </div>
                                    <div className="sim-dmg-stacked-bar">
                                      {physRate > 0 && <i className="combat-stats-seg combat-stats-seg--physical" style={{ width: `${Math.min(100, (physRate / maxDealtPerSec) * 100)}%` }} />}
                                      {spellRate > 0 && <i className="combat-stats-seg combat-stats-seg--spell" style={{ width: `${Math.min(100, (spellRate / maxDealtPerSec) * 100)}%` }} />}
                                      {trueRate > 0 && <i className="combat-stats-seg combat-stats-seg--true" style={{ width: `${Math.min(100, (trueRate / maxDealtPerSec) * 100)}%` }} />}
                                    </div>
                                  </div>
                                </FloatingPopover>
                              </td>
                              <td className="sim-num-cell">
                                <UnitNumber value={healRate} maxDecimals={1} suffix={t('combat.simulator.perSecond')} tooltipLabel={t('combat.simulator.healPerSecond')} />
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="sim-column-table-box">
                  <h4 className="sim-table-box-title">{t('combat.simulator.damageTakenTitle')}</h4>
                  <div className="sim-data-table-wrap">
                    <table className="sim-data-table sim-data-table--dense">
                      <thead>
                        <tr>
                          <th>{t('combat.simulator.result.unit')}</th>
                          <th>{t('combat.simulator.takenPerSecond')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentMember.combatStats.map((u, ui) => {
                          const physRate = perSec(u.damageTakenPhysical)
                          const spellRate = perSec(u.damageTakenSpell)
                          const trueRate = perSec(u.damageTakenTrue)
                          const takenRate = physRate + spellRate + trueRate
                          return (
                            <tr key={ui}>
                              <td className="sim-unit-name-cell">{unitDisplayName(u)}</td>
                              <td>
                                <FloatingPopover
                                  trigger="hover"
                                  placement="top"
                                  size="small"
                                  interactive={false}
                                  content={() => renderElementPopoverContent(u, 'taken')}
                                >
                                  <div className="sim-dmg-cell sim-node-hover-target">
                                    <div className="sim-dmg-head">
                                      <strong className="sim-dmg-total">
                                        <UnitNumber value={takenRate} maxDecimals={1} suffix={t('combat.simulator.perSecond')} disableTooltip />
                                      </strong>
                                      <span className="sim-dmg-split">
                                        {physRate > 0 && <em className="is-phys">{t('combat.simulator.physShort')} <UnitNumber value={physRate} maxDecimals={1} disableTooltip /></em>}
                                        {spellRate > 0 && <em className="is-spell">{t('combat.simulator.spellShort')} <UnitNumber value={spellRate} maxDecimals={1} disableTooltip /></em>}
                                        {trueRate > 0 && <em className="is-true">{t('combat.simulator.trueShort')} <UnitNumber value={trueRate} maxDecimals={1} disableTooltip /></em>}
                                      </span>
                                    </div>
                                    <div className="sim-dmg-stacked-bar">
                                      {physRate > 0 && <i className="combat-stats-seg combat-stats-seg--physical" style={{ width: `${Math.min(100, (physRate / maxTakenPerSec) * 100)}%` }} />}
                                      {spellRate > 0 && <i className="combat-stats-seg combat-stats-seg--spell" style={{ width: `${Math.min(100, (spellRate / maxTakenPerSec) * 100)}%` }} />}
                                      {trueRate > 0 && <i className="combat-stats-seg combat-stats-seg--true" style={{ width: `${Math.min(100, (trueRate / maxTakenPerSec) * 100)}%` }} />}
                                    </div>
                                  </div>
                                </FloatingPopover>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              {currentMember.enemies.length > 0 && (
                <div className="sim-card sim-card--dense">
                  <div className="sim-inline-strip-section">
                    <span className="wasm-sim-strip-label">{t('combat.simulator.result.enemies')}</span>
                    <div className="wasm-sim-item-chips">
                      {currentMember.enemies.map((e, i) => (
                        <span key={i} className="wasm-sim-tag">
                          <LogTemplateText template={`{{enemy:${e.enemyId}|${enemyName(e.enemyId)}}}`} />
                          {' '}{t('combat.simulator.hpShort')}<UnitNumber value={e.hitpoints} showDecimals={false} disableTooltip />
                          {' '}{t('combat.simulator.mpShort')}<UnitNumber value={e.manapoints} showDecimals={false} disableTooltip />
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {currentMember && detailTab === 'yields' && (
            <div className="sim-tab-content sim-tab-content--dense">
              {currentValuation && (
                <div className="wasm-sim-valuation sim-valuation-dense">
                  <span>
                    {currentValuation.hasUnknown ? t('combat.simulator.partialValue') : t('combat.simulator.netValue')}:{' '}
                    <strong><UnitNumber value={currentValuation.known} maxDecimals={1} tooltipLabel={t('combat.simulator.netValue')} /></strong>
                    {current.dungeonSummary && current.dungeonSummary.totalEnergySpent > 0 && (
                      <span className="text-gold sim-valuation-rate">
                        {' · '}<UnitNumber value={currentValuation.known / current.dungeonSummary.totalEnergySpent} maxDecimals={2} suffix={t('combat.simulator.perEnergyUnit')} tooltipLabel={t('combat.simulator.compare.valuePerEnergy')} />
                      </span>
                    )}
                    {currentHours > 0 && (
                      <span className="text-gold sim-valuation-rate">
                        {' · '}<UnitNumber value={currentValuation.known / currentHours} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} tooltipLabel={t('combat.simulator.compare.valuePerHour')} />
                      </span>
                    )}
                    <em className="wasm-sim-valuation-note">{localeParens(t('combat.simulator.currentMarket'))}</em>
                    {currentValuation.unknownAssets.length > 0 && (
                      <em className="wasm-sim-valuation-note">
                        {isExternalLocaleActive() ? ' (' : '（'}
                        {t('combat.simulator.unpriced')}{localeColon()}
                        {currentValuation.unknownAssets.map(asset =>
                          <ItemReference
                            key={asset.key}
                            itemId={asset.itemId}
                            enhancementLevel={asset.enhancementLevel}
                            className="wasm-sim-asset-inline"
                          />)}
                        {isExternalLocaleActive() ? ')' : '）'}
                      </em>
                    )}
                  </span>
                </div>
              )}

              <div className="sim-card sim-card--dense">
                <div className="sim-card-header">
                  <span className="sim-card-title">{t('combat.simulator.result.gained')}</span>
                  <span className="sim-card-sub">{currentMember.items.length}</span>
                </div>
                {currentMember.items.length === 0 ? (
                  <div className="sim-no-drops">{t('combat.simulator.noDropsHint')}</div>
                ) : (
                  <div className="sim-items-cards-grid sim-items-cards-grid--dense">
                    {currentMember.items.map((item, i) => {
                      const enhLv = variantLevel(item.variant) ?? 0
                      const itemDef = items.find(x => x.itemId === item.itemId)
                      const eqDef = equipmentCatalog.find(x => x.equipmentId === item.itemId)
                      const meta = resolveCatalogItemMetadata(item.itemId, {
                        itemDefinition: itemDef,
                        equipmentDefinition: eqDef,
                        name: itemDisplayName(item.itemId),
                        t,
                      })
                      const displayName = enhLv > 0 ? `${itemDisplayName(item.itemId)} +${enhLv}` : itemDisplayName(item.itemId)
                      const ratePerHour = currentHours > 0 ? item.quantity / currentHours : 0
                      return (
                        <div key={i} className="sim-item-row-card sim-item-row-card--dense">
                          <ItemTooltipTarget
                            itemId={item.itemId}
                            amount={item.quantity}
                            enhancementLevel={enhLv}
                            definition={itemDef}
                            equipmentDefinition={eqDef}
                            metadata={meta}
                          >
                            <ItemTile
                              itemId={item.itemId}
                              name={displayName}
                              category={meta.category}
                              className="inventory-cell"
                              enhancementLevel={enhLv}
                              level={meta.level}
                              rarity={meta.rarity}
                            />
                          </ItemTooltipTarget>
                          <div className="sim-item-card-details">
                            <span className="sim-item-full-name">{displayName}</span>
                            <div className="sim-item-stat-row">
                              <span className="sim-stat-sub">
                                <UnitNumber value={item.quantity} prefix="×" showDecimals={false} />
                              </span>
                              <span className="sim-stat-rate text-gold">
                                <UnitNumber value={ratePerHour} maxDecimals={1} suffix={t('combat.simulator.result.perHour')} disableTooltip />
                              </span>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              {currentMember.itemsLost.length > 0 && (
                <div className="sim-card sim-card--dense">
                  <div className="sim-inline-strip-section">
                    <span className="wasm-sim-strip-label">{t('combat.simulator.result.lost')}</span>
                    <div className="wasm-sim-item-chips">
                      {currentMember.itemsLost.map((item, i) => (
                        <ItemReference
                          key={i}
                          itemId={item.itemId}
                          enhancementLevel={variantLevel(item.variant) ?? 0}
                          amount={item.quantity}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {currentMember && detailTab === 'logs' && (
            <div className="sim-logs-container">
              <div className="sim-logs-content">
                <div className="sim-log-stream-header">
                  <span className="sim-log-stream-title">
                    {t('combat.simulator.result.events')}
                    {localeParens(`${currentMember.events.length}${currentMember.droppedEventCount > 0 ? ` +${currentMember.droppedEventCount}` : ''}`)}
                  </span>
                </div>
                <div className="sim-log-stream-body">
                  {currentMember.events.slice(-80).map((ev, i) => (
                    <div key={i} className="sim-log-line">
                      <span className="sim-log-time">{(ev.atUnixSeconds - startedAtUnixSeconds).toFixed(1)}s</span>
                      <span className="sim-log-text"><LogTemplateText template={formatSimulatorEventRichMessage(ev, richEventLookup)} /></span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
})
