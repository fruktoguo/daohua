import { resolveQiwu } from '../game/qiwu'
import { describeFabao } from '../game/fabaoPreview'
import { fabaoKey, isFabao, resolvePresetFabaoKey } from '../game/fabaoAssets'
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getItemAmount, ROOT_ASPECT_LABEL_KEYS } from '../game/actionCalculations'
import {
  ENHANCE_ACTION_ID,
  ENHANCE_MAX_LEVEL,
  ENHANCE_MIN_PROTECT_LEVEL,
  SPIRIT_STONE_ITEM_ID,
  TECHNIQUE_SPEED_RATIO_PER_LEVEL,
  calculateEnhancementYields,
  calculateTechniqueProgress,
  enhanceBaseDurationSeconds,
  enhanceSpiritStoneCost,
  enhanceSuccessRate,
  resolveEnhancementBlessingPreview,
  resolveEquippedTraitLevels,
  resolveTechniqueExpBonusRatioByTraits,
  resolveTechniqueTraitSpeedBonuses,
} from '../game/combatConstants'
import { resolveAssetName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { mergeWornAndQueueOccupiedCounts, previewSustainedSlots, resolvePresetCandidateEquipment } from '../game/loadoutPresets'
import {
  resolveEffectiveConsumableSpeedBonuses,
  resolveEffectiveEnhancementSuccessBonuses,
  resolveEquippedEnhancementToolBonuses,
} from '../game/sustainedConsumables'
import { useEnhancementStats } from '../game/enhancementRecordStore'
import { useGameStore, useGameStoreWhenVisible } from '../game/gameStore'
import { useUiStore } from '../uiStore'
import { enhancementBatchProgress, findEquipmentInCatalog, findItemInCatalog, getOccupiedEquipmentCounts, parseEnhancementVariant, resolveCatalogItemLevel, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import type { CombatEquipmentDefinition, InventoryItem, ItemDefinition } from '../game/types'
import { useT, type TFunction } from '../i18n'
import { gameClient } from '../network/gameClient'
import { MAX_ACTION_REPEATS } from '../network/protocol'
import { ChoiceMenu } from './CatalogPicker'
import { ActionLoadoutSelect, useActionLoadout } from './ActionLoadoutSelect'
import { FloatingInfoCard, FloatingPopover } from './FloatingPopover'
import { ActionDetailItem, ItemReference } from './ItemDisplay'
import { ItemGridPicker, ItemUseSlot, itemPickerEntryKey, type ItemPickerEntry } from './ItemGridPicker'
import { QuantitySelector } from './QuantitySelector'
import { UnitNumber } from './UnitNumber'
import { SecretArtDurationPreview } from './SecretArtDurationPreview'
import { SecretArtOperations } from './SecretArtOperations'

/**
 * 装备强化候选条目：仅取背包内未穿戴的装备——按 (itemId, 强化等级) 扣除已穿戴件数，
 * 剩余数量 > 0 的有效变体行分别作为独立候选条目进入选择器（避免不同强化等级被误聚合成单项）。
 * 装备中、挂售中均不可选。包括 tool-* 技艺工具在内的全身装备均可强化。
 */
function collectEquipmentCandidates(
  inventory: readonly InventoryItem[],
  occupiedCounts: ReadonlyMap<string, number>,
  equipmentCatalog: readonly CombatEquipmentDefinition[],
  itemCatalog: readonly ItemDefinition[],
  t: TFunction,
): ItemPickerEntry[] {
  const heldCounts = new Map<string, { itemId: string; level: number; amount: number }>()
  for (const inv of inventory) {
    const eqDef = findEquipmentInCatalog(equipmentCatalog, inv.itemId)
    if (!eqDef && !isFabao(inv.itemId)) continue
    const level = parseEnhancementVariant(inv.variant)
    const key = `${inv.itemId}#${level}`
    const existing = heldCounts.get(key)
    if (existing) {
      existing.amount += inv.amount
    } else {
      heldCounts.set(key, { itemId: inv.itemId, level, amount: inv.amount })
    }
  }

  const candidates: ItemPickerEntry[] = []
  for (const [key, held] of heldCounts) {
    const occupied = occupiedCounts.get(key) ?? 0
    const available = held.amount - occupied
    if (available <= 0) continue

    const eqDef = findEquipmentInCatalog(equipmentCatalog, held.itemId)
    const itemDef = findItemInCatalog(itemCatalog, held.itemId)
    if (!eqDef && !itemDef) continue
    const baseName = resolveAssetName(t, held.itemId, itemDef?.name, eqDef?.name)
    candidates.push({
      itemId: held.itemId,
      name: held.level > 0 ? `${baseName} +${held.level}` : baseName,
      amount: available,
      tier: itemDef?.tier ?? eqDef!.tier,
      category: resolveItemCategoryLabel(resolveItemSubCategory(held.itemId, itemDef, eqDef), t),
      description: itemDef?.description ?? eqDef?.description ?? '',
      definition: itemDef,
      equipmentDefinition: eqDef,
      variant: held.level > 0 ? `+${held.level}` : null,
      enhancementLevel: held.level,
    })
  }
  candidates.sort((a, b) =>
    (b.tier - a.tier) ||
    a.itemId.localeCompare(b.itemId) ||
    ((a.enhancementLevel ?? 0) - (b.enhancementLevel ?? 0)) ||
    a.name.localeCompare(b.name)
  )
  return candidates
}

/**
 * 强化方案术语悬停说明 (TermHint)
 *
 * 将「保护材料」「起护等级」等机制长句收进名词本体上的 Hover 机制卡：
 * 行内只留名词（虚线下划线提示可查），避免说明文本在窄栏折行撑高左栏。
 */
function TermHint({ hint, term }: { hint: string; term: string }): React.JSX.Element {
  return (
    <FloatingPopover
      closeDelay={80}
      content={<FloatingInfoCard description={hint} title={term} />}
      gap={6}
      interactive={false}
      openDelay={80}
      placement="top"
      size="small"
      triggerClassName="enhancement-term-trigger"
    >
      <span className="setting-label enhancement-term">{term}</span>
    </FloatingPopover>
  )
}

/**
 * 装备强化页面 (EnhancementPage)
 *
 * 目标选择（背包 +N 变体与已装备槽位归并）→ 强化至目标等级 → 护符勾选 →
 * 目标件数与整批尝试次数，右侧实时镜像服务端公式预览：费用、成功率、成败产物、技艺经验与
 * 单轮耗时。成功率/耗时仅为前端预览镜像，权威结算以服务端为准。
 */
const EquipmentEnhancementPanel = memo(function EquipmentEnhancementPanel({ hidden = false }: { hidden?: boolean }): React.JSX.Element {
  const t = useT()
  const inventory = useGameStoreWhenVisible(hidden, state => state.inventory)
  const items = useGameStoreWhenVisible(hidden, state => state.items)
  const equipmentCatalog = useGameStoreWhenVisible(hidden, state => state.equipment)
  const combatEquipment = useGameStoreWhenVisible(hidden, state => state.combat?.equipment)
  const currentFabao = useGameStoreWhenVisible(hidden, state => fabaoKey(state.fabao))
  const presets = useGameStoreWhenVisible(hidden, state => state.combat?.presets)
  const realmLevel = useGameStoreWhenVisible(hidden, state => state.stats?.realmLevel ?? 1) ?? 1
  const queueLockedCounts = useGameStoreWhenVisible(
    hidden,
    state => getOccupiedEquipmentCounts(undefined, state.queue?.entries),
  )
  const techniqueLevel = useGameStoreWhenVisible(
    hidden,
    state => calculateTechniqueProgress(state.combat?.techniqueExperiences?.enhancement ?? 0).level,
  )
  const buildingEnhancementSpeed = useGameStoreWhenVisible(hidden, state => state.world?.buildingEffects?.enhancementSpeedRatio ?? 0)
  const activeEnhanceEntryId = useGameStoreWhenVisible(
    hidden,
    state => state.queue.entries.find(e => e.actionId === ENHANCE_ACTION_ID)?.entryId,
  )
  const batchProgress = useGameStoreWhenVisible(
    hidden,
    state => enhancementBatchProgress(state.queue.entries.find(e => e.actionId === ENHANCE_ACTION_ID)),
  )
  const queueLength = useGameStoreWhenVisible(hidden, state => state.queue?.entries?.length ?? 0)
  const currentSlots = useGameStoreWhenVisible(hidden, state => state.queue?.autoUseSlots?.enhancement)
  const heavenGateEntered = useGameStoreWhenVisible(hidden, state => Boolean(state.stats?.heavenGateEntered))
  const heavenGateMetal = useGameStoreWhenVisible(hidden, state => state.stats?.heavenGateConfirmed?.metal ?? 0)
  const equippedTraitIds = useGameStoreWhenVisible(hidden, state => state.stats?.traitIds)
  const unlockedTraits = useGameStoreWhenVisible(hidden, state => state.stats?.unlockedTraits)
  const playerId = useGameStore(state => state.playerId)

  const isEnhancing = activeEnhanceEntryId !== undefined

  const [userSelectedKey, setUserSelectedKey] = useState<string | null>(null)
  const [userTargetLevel, setUserTargetLevel] = useState(1)
  const [userProtectLevel, setUserProtectLevel] = useState(ENHANCE_MIN_PROTECT_LEVEL)
  const [userUseProtection, setUserUseProtection] = useState(false)
  const [userProtectionItemId, setUserProtectionItemId] = useState<string | null>(null)
  const [batchCount, setBatchCount] = useState(1)
  const [userRepeats, setUserRepeats] = useState(-1)
  const loadout = useActionLoadout('enhance', hidden)
  const selectedPreset = useMemo(
    () => (loadout.id ? (presets?.find(p => p.id === loadout.id) ?? null) : null),
    [loadout.id, presets],
  )
  const enhancementAutoUseSlots = useMemo(
    () => previewSustainedSlots('enhancement', currentSlots, selectedPreset),
    [currentSlots, selectedPreset],
  )
  const presetTechLevelsSig = useGameStoreWhenVisible(hidden, state => {
    if (!selectedPreset) return ''
    const exps = state.combat?.techniqueExperiences
    if (!exps) return ''
    return Object.keys(exps)
      .sort()
      .map(k => `${k}:${calculateTechniqueProgress(exps[k] ?? 0).level}`)
      .join('|')
  })
  const presetTechniqueLevels = useMemo(() => {
    if (!presetTechLevelsSig) return undefined
    const levels: Record<string, number> = {}
    for (const part of presetTechLevelsSig.split('|')) {
      const idx = part.indexOf(':')
      if (idx > 0) {
        levels[part.slice(0, idx)] = Number(part.slice(idx + 1)) || 0
      }
    }
    return levels
  }, [presetTechLevelsSig])
  const wornAtSelection = useMemo(
    () =>
      selectedPreset && equipmentCatalog
        ? resolvePresetCandidateEquipment({
            preset: selectedPreset,
            currentEquipment: combatEquipment,
            equipmentCatalog,
            inventory,
            queueLockedCounts,
            realmLevel,
            techniqueLevels: presetTechniqueLevels,
          })
        : combatEquipment,
    [combatEquipment, equipmentCatalog, inventory, presetTechniqueLevels, queueLockedCounts, realmLevel, selectedPreset],
  )
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null)

  useEffect(() => {
    if (hidden) setPickerAnchor(null)
  }, [hidden])

  const wornFabao = resolvePresetFabaoKey(currentFabao, selectedPreset?.config, inventory, queueLockedCounts, realmLevel)
  const disposalLocks = useGameStoreWhenVisible(hidden, state => getOccupiedEquipmentCounts(undefined, state.queue.entries, wornFabao))
  const occupiedCounts = useMemo(
    () =>
      hidden
        ? new Map<string, number>()
        : mergeWornAndQueueOccupiedCounts(wornAtSelection, disposalLocks),
    [hidden, disposalLocks, wornAtSelection],
  )
  const candidates = useMemo(
    () => (hidden ? [] : collectEquipmentCandidates(inventory, occupiedCounts, equipmentCatalog, items, t)),
    [hidden, occupiedCounts, equipmentCatalog, inventory, items, t],
  )
  const userSelected = candidates.find(c => itemPickerEntryKey(c.itemId, c.variant) === userSelectedKey) ?? null
  const selected = userSelected

  const currentLevel = Math.floor(selected?.enhancementLevel ?? 0)
  const nextLevel = Math.min(ENHANCE_MAX_LEVEL, currentLevel + 1)
  const maxedOut = selected !== null && currentLevel >= ENHANCE_MAX_LEVEL
  const validBatch = batchCount >= 1 && batchCount <= MAX_ACTION_REPEATS
  const canSubmit = !!selected && !maxedOut && validBatch

  // 页面设置只用于新建行动；已有强化行动仍由队列条目独立持有其参数。
  const targetLevel = userTargetLevel
  const useProtection = userUseProtection
  const protectionItemId = userProtectionItemId
  const protectLevel = userProtectLevel
  const repeats = userRepeats

  // 单件跟随本件升降级；批量不能把成品自动选作下一批的起始装备。
  const lastSelectedRef = useRef<{ itemId: string; level: number } | null>(null)
  const prevPlayerIdRef = useRef(playerId)

  useEffect(() => {
    if (prevPlayerIdRef.current === playerId) return
    prevPlayerIdRef.current = playerId
    lastSelectedRef.current = null
    setPickerAnchor(null)
    setUserSelectedKey(null)
    setUserTargetLevel(1)
    setUserProtectLevel(ENHANCE_MIN_PROTECT_LEVEL)
    setUserUseProtection(false)
    setUserProtectionItemId(null)
    setBatchCount(1)
    setUserRepeats(-1)
  }, [playerId])

  useEffect(() => {
    if (hidden) return
    if (userSelected) {
      lastSelectedRef.current = { itemId: userSelected.itemId, level: currentLevel }
    } else if (userSelectedKey) {
      if (batchCount === 1 && lastSelectedRef.current && !isFabao(lastSelectedRef.current.itemId)) {
        const sameItemCandidates = candidates.filter(c => c.itemId === lastSelectedRef.current!.itemId)
        if (sameItemCandidates.length > 0) {
          const nextCandidate = sameItemCandidates.find(c => (c.enhancementLevel ?? 0) >= lastSelectedRef.current!.level)
            ?? sameItemCandidates[0]
          setUserSelectedKey(itemPickerEntryKey(nextCandidate.itemId, nextCandidate.variant))
          return
        }
      }
      setUserSelectedKey(null)
    }
  }, [batchCount, candidates, currentLevel, hidden, userSelected, userSelectedKey])

  useEffect(() => {
    if (hidden) return
    setUserTargetLevel(prev => Math.min(ENHANCE_MAX_LEVEL, Math.max(nextLevel, prev)))
  }, [hidden, nextLevel, userSelectedKey])

  useEffect(() => {
    setUserProtectLevel(prev => Math.min(Math.max(ENHANCE_MIN_PROTECT_LEVEL, prev), Math.max(ENHANCE_MIN_PROTECT_LEVEL, userTargetLevel)))
  }, [userTargetLevel])

  const spiritOwned = getItemAmount(inventory, SPIRIT_STONE_ITEM_ID)

  // 保护材料候选：装备配了 enhanceProtectionItems 白名单则从列表任选，
  // 未配置时回退为同装备无强化基础件（每轮消耗 1 件代护）。
  const protectionOptions = useMemo(() => {
    const configured = selected?.equipmentDefinition?.enhanceProtectionItems
    return configured && configured.length > 0 ? configured : (selected ? [selected.itemId] : [])
  }, [selected])
  useEffect(() => {
    if (hidden) return
    setUserProtectionItemId(prev => (prev && protectionOptions.includes(prev) ? prev : (protectionOptions[0] ?? null)))
  }, [hidden, protectionOptions])
  // 保护材料仅限背包内未穿戴且未被强化队列锁定的 0 级可用件
  const getAvailableProtectionAmount = useCallback((id: string) => {
    const rawAmount = getItemAmount(inventory, id)
    const eqDef = findEquipmentInCatalog(equipmentCatalog, id)
    if (!eqDef && !isFabao(id)) return rawAmount
    const occupied = occupiedCounts.get(`${id}#0`) ?? 0
    return Math.max(0, rawAmount - occupied)
  }, [occupiedCounts, equipmentCatalog, inventory])
  const protectionOwned = protectionItemId ? getAvailableProtectionAmount(protectionItemId) : 0
  // 保护材料即目标装备且当前为 +0 时，本体与代护件共用同一资产键，需持有 ≥2。
  const protectionRequired = protectionItemId !== null && protectionItemId === selected?.itemId && currentLevel === 0 ? 2 : 1
  const isProtectedThisRound = useProtection && protectionItemId !== null && currentLevel >= protectLevel && protectionOwned >= protectionRequired

  const protectionName = (id: string) =>
    resolveAssetName(t, id, findItemInCatalog(items, id)?.name, findEquipmentInCatalog(equipmentCatalog, id)?.name)

  // 淬灵砧等已装备强化工具的速度加成：techniqueBonus.technique === 'enhancement' 的
  // speedRatio 与技艺等级加成并入同一除数（服务端 TimedActionDuration 同口径）。
  const toolSpeedRatio = useMemo(() => {
    let ratio = 0
    for (const eq of wornAtSelection ?? []) {
      const bonus = findEquipmentInCatalog(equipmentCatalog, eq.itemId)?.techniqueBonus
      if (bonus && bonus.technique === 'enhancement' && Number.isFinite(bonus.speedRatio) && bonus.speedRatio > 0) {
        const level = eq.enhancementLevel ?? 0
        ratio += bonus.speedRatio * Math.pow(1.05, level)
      }
    }
    return ratio
  }, [wornAtSelection, equipmentCatalog])
  // 金灵根对装备强化速度的加成（100 点 = +25%）
  const linggenSpeedRatio = useMemo(() => {
    if (!heavenGateEntered) return 0
    return 0.25 * (Math.max(0, Math.min(100, heavenGateMetal)) / 100)
  }, [heavenGateEntered, heavenGateMetal])

  const { consumableEffectPoints } = resolveQiwu(wornAtSelection, equipmentCatalog, realmLevel)
  const effectiveTraitIds = selectedPreset ? selectedPreset.config.traitIds : equippedTraitIds
  const equippedTraitLevels = useMemo(
    () => resolveEquippedTraitLevels(effectiveTraitIds, unlockedTraits),
    [effectiveTraitIds, unlockedTraits],
  )
  const enhancementTraitSpeed = useMemo(
    () => resolveTechniqueTraitSpeedBonuses(equippedTraitLevels, 'enhancement'),
    [equippedTraitLevels],
  )
  const enhancementExpBonusRatio = useMemo(
    () => resolveTechniqueExpBonusRatioByTraits(equippedTraitLevels, 'enhancement'),
    [equippedTraitLevels],
  )
  const blessingPreview = useMemo(
    () => resolveEnhancementBlessingPreview(equippedTraitLevels),
    [equippedTraitLevels],
  )

  // 强化感悟经验按装备自身显式 level 结算（与服务端 ResolveItemLevel 同口径，缺省 1）；温故知新放大技艺经验与伴生底蕴
  const itemLevel = resolveCatalogItemLevel(selected?.equipmentDefinition, selected?.definition)
  const yields = useMemo(() => {
    const base = calculateEnhancementYields(itemLevel, nextLevel)
    const techExp = enhancementExpBonusRatio > 0
      ? Math.max(1, Math.round(base.techniqueExp * (1 + enhancementExpBonusRatio)))
      : base.techniqueExp
    return {
      consciousnessExp: base.consciousnessExp,
      techniqueExp: techExp,
      foundationGain: Math.max(1, Math.round(techExp * 0.6)),
      ganwuGain: Math.max(1, Math.round(techExp * 0.6)),
    }
  }, [itemLevel, nextLevel, enhancementExpBonusRatio])

  const consumableBonuses = useMemo(
    () => resolveEffectiveEnhancementSuccessBonuses(enhancementAutoUseSlots, items, inventory, consumableEffectPoints),
    [enhancementAutoUseSlots, items, inventory, consumableEffectPoints],
  )
  const consumableSpeed = useMemo(
    () => resolveEffectiveConsumableSpeedBonuses(enhancementAutoUseSlots, items, inventory, 'enhancement', consumableEffectPoints),
    [enhancementAutoUseSlots, items, inventory, consumableEffectPoints],
  )
  const toolSuccessBonuses = useMemo(
    () => resolveEquippedEnhancementToolBonuses(wornAtSelection, equipmentCatalog),
    [wornAtSelection, equipmentCatalog],
  )
  const successBonusSummary = useMemo(() => ({
    totalBonus: toolSuccessBonuses.totalBonus + consumableBonuses.totalBonus,
    items: [...toolSuccessBonuses.items, ...consumableBonuses.items],
  }), [toolSuccessBonuses, consumableBonuses])
  const preview = useMemo(() => {
    const successRate = enhanceSuccessRate(nextLevel, techniqueLevel, successBonusSummary.totalBonus)
    const spiritCost = enhanceSpiritStoneCost(nextLevel, blessingPreview.spiritStoneMultiplier)
    const buildingSpeed = buildingEnhancementSpeed
    const baseDuration = enhanceBaseDurationSeconds(nextLevel)
    const durationAfterBuilding = buildingSpeed > 0 ? baseDuration / (1 + buildingSpeed) : baseDuration
    const actualDuration = durationAfterBuilding / (
      1 +
      TECHNIQUE_SPEED_RATIO_PER_LEVEL * techniqueLevel +
      toolSpeedRatio +
      linggenSpeedRatio +
      enhancementTraitSpeed.totalRatio +
      consumableSpeed.totalRatio
    )
    return { successRate, spiritCost, baseDuration, actualDuration }
  }, [nextLevel, techniqueLevel, successBonusSummary.totalBonus, toolSpeedRatio, linggenSpeedRatio, buildingEnhancementSpeed, enhancementTraitSpeed.totalRatio, consumableSpeed.totalRatio, blessingPreview.spiritStoneMultiplier])

  const enhancementStats = useEnhancementStats(playerId, selected?.itemId)
  const historyRows = useMemo(() => {
    if (!selected?.itemId) return []
    const rows: Array<{ level: number; attempts: number; successes: number; successRate: number }> = []
    for (let lvl = ENHANCE_MAX_LEVEL; lvl >= 1; lvl--) {
      const stat = enhancementStats[lvl]
      if (stat && stat.attempts > 0) {
        rows.push({
          level: lvl,
          attempts: stat.attempts,
          successes: stat.successes,
          successRate: stat.successRate,
        })
      }
    }
    return rows
  }, [enhancementStats, selected?.itemId])

  const submit = (startImmediately: boolean) => {
    if (!selected || !canSubmit) return
    // 整批共用 repeatCount 次尝试，达标件数另由 batchCount 指定。
    // 勾选保护材料有效时经 auxItemId 下发；优先插队经 priority 下发（直接插入队首挂起原行动，不丢弃后续队列）。
    gameClient.sendCommand('action.enqueue', {
      actionId: ENHANCE_ACTION_ID,
      ...loadout.payload,
      repeatCount: repeats,
      targetItemId: selected.itemId,
      ...(useProtection && protectionItemId ? { auxItemId: protectionItemId } : {}),
      parameters: {
        targetLevel,
        initialLevel: currentLevel,
        batchCount,
        protectLevel: useProtection ? protectLevel : 0,
      },
      priority: startImmediately,
    })
  }
  const stopEnhancement = useCallback(() => {
    if (!activeEnhanceEntryId) return
    gameClient.sendCommand('action.remove', { actionInstanceId: activeEnhanceEntryId })
  }, [activeEnhanceEntryId])


  return (
    <div className="enhancement-layout">
      <div className="settings-group">
        <h3 className="settings-group-title">
          <span>{t('app.enhancement.targetSlot')}</span>
          {isEnhancing && (
            <span className="enhancement-active-badge">
              {batchProgress ? t('app.enhancement.batchProgress', { progress: batchProgress }) : t('app.enhancement.enhancing')}
            </span>
          )}
        </h3>
        <div className="enhancement-target">
          <ItemUseSlot
            item={selected}
            onClick={event => {
              const anchor = event.currentTarget
              setPickerAnchor(prev => (prev ? null : anchor))
            }}
          />
          <div className="enhancement-target-config">
            {selected && isFabao(selected.itemId)
              ? <TermHint term={t('insight.fabao.preview', { level: targetLevel })}
                  hint={describeFabao(t, selected.itemId, itemLevel, targetLevel).join(' ')} />
              : <span className="setting-label">{t('app.enhancement.targetLevel')}</span>}
            <QuantitySelector
              ariaLabel={t('app.enhancement.targetLevelAria')}
              disabled={!selected || maxedOut}
              max={ENHANCE_MAX_LEVEL}
              maxShortcut
              min={nextLevel}
              onChange={setUserTargetLevel}
              value={targetLevel}
            />
          </div>
        </div>
        <div className="setting-row">
          <TermHint
            hint={t('app.enhancement.protectionHint')}
            term={t('app.enhancement.protectionSlot')}
          />
          <label className="enhancement-charm-toggle">
            <input
              checked={useProtection}
              disabled={!selected || (!useProtection && protectionOwned < 1)}
              onChange={event => setUserUseProtection(event.target.checked)}
              type="checkbox"
            />
            {protectionItemId !== null
              ? <ItemReference amount={protectionOwned} itemId={protectionItemId} />
              : protectionOptions.length === 0 && (
                <span className="enhancement-empty-note">{t('app.enhancement.protectionUnavailable')}</span>
              )}
          </label>
        </div>
        {useProtection && (
          <div className="setting-row">
            <TermHint
              hint={t('app.enhancement.protectLevelHint')}
              term={t('app.enhancement.protectLevel')}
            />
            <QuantitySelector
              ariaLabel={t('app.enhancement.protectLevelAria')}
              disabled={!useProtection || targetLevel <= ENHANCE_MIN_PROTECT_LEVEL}
              max={Math.max(ENHANCE_MIN_PROTECT_LEVEL, targetLevel)}
              min={ENHANCE_MIN_PROTECT_LEVEL}
              onChange={setUserProtectLevel}
              value={protectLevel}
            />
          </div>
        )}
        {useProtection && protectionOptions.length > 1 && (
          <div className="setting-row">
            <span className="setting-label">{t('app.enhancement.protectionMaterial')}</span>
            <ChoiceMenu
              label={t('app.enhancement.protectionMaterialAria')}
              onSelect={setUserProtectionItemId}
              options={protectionOptions.map(id => ({
                disabled: getAvailableProtectionAmount(id) < 1,
                id,
                label: protectionName(id),
                subtitle: t('app.enhancement.protectionOwned', { n: getAvailableProtectionAmount(id) }),
              }))}
              value={protectionItemId ?? ''}
            />
          </div>
        )}
        <div className="setting-row">
          <TermHint term={t('app.enhancement.batch')} hint={t('app.enhancement.batchHint')} />
          <QuantitySelector
            ariaLabel={t('app.enhancement.batchAria')}
            disabled={!selected || maxedOut}
            max={MAX_ACTION_REPEATS}
            onChange={setBatchCount}
            preserveInput
            presets={[1, 10]}
            value={batchCount}
          />
          {!validBatch && <span className="setting-desc" role="alert">{t('app.enhancement.batchInvalid', { max: MAX_ACTION_REPEATS })}</span>}
        </div>
        <div className="setting-row">
          <span className="setting-label">{t('app.enhancement.repeats')}</span>
          <QuantitySelector
            allowInfinity
            ariaLabel={t('app.enhancement.repeatsAria')}
            disabled={!selected || maxedOut}
            max={MAX_ACTION_REPEATS}
            onChange={setUserRepeats}
            presets={[1, 10, 100]}
            value={repeats}
          />
        </div>
        <ActionLoadoutSelect hidden={hidden} id={loadout.id} onSelect={loadout.setId} />
        {isEnhancing ? (
          <div className="action-modal-button-group">
            <button
              className="action-modal-submit"
              disabled={!canSubmit}
              onClick={() => submit(false)}
              type="button"
            >
              {t('app.enhancement.enqueue')}
            </button>
            <button
              className="action-modal-submit action-modal-submit--danger"
              onClick={stopEnhancement}
              type="button"
            >
              {t('app.enhancement.stop')}
            </button>
          </div>
        ) : maxedOut ? (
          <button
            className="action-modal-submit"
            disabled
            type="button"
          >
            {t('app.enhancement.successRateMaxed', { max: ENHANCE_MAX_LEVEL })}
          </button>
        ) : queueLength > 0 ? (
          <div className="action-modal-button-group">
            <button
              className="action-modal-submit action-modal-submit--secondary"
              disabled={!canSubmit}
              onClick={() => submit(true)}
              type="button"
            >
              {t('app.enhancement.startNow')}
            </button>
            <button
              className="action-modal-submit"
              disabled={!canSubmit}
              onClick={() => submit(false)}
              type="button"
            >
              {t('app.enhancement.enqueue')}
            </button>
          </div>
        ) : (
          <button
            className="action-modal-submit"
            disabled={!canSubmit}
            onClick={() => submit(true)}
            type="button"
          >
            {t('app.enhancement.startNow')}
          </button>
        )}
      </div>

      <div className="settings-group">
        <h3 className="settings-group-title">{t('app.enhancement.previewTitle')}</h3>
        {!selected ? (
          <p className="setting-desc">{t('app.enhancement.previewEmpty')}</p>
        ) : (
          <dl className="action-detail-list">
            {/* 1. 消耗 */}
            <div>
              <dt>{t('app.secretArt.previewSectionCost')}</dt>
              <dd>
                <ActionDetailItem amount={preview.spiritCost} current={spiritOwned} itemId={SPIRIT_STONE_ITEM_ID} />
                {isProtectedThisRound && protectionItemId !== null && (
                  <ActionDetailItem amount={protectionRequired} current={protectionOwned} itemId={protectionItemId} />
                )}
                {blessingPreview.active && (
                  <span className="enhancement-duration-note">{t('app.enhancement.blessingSpiritCostNote')}</span>
                )}
              </dd>
            </div>
            {/* 2. 产出 */}
            <div>
              <dt>{t('app.secretArt.previewSectionYield')}</dt>
              <dd className="enhancement-outcome">
                <div className="enhancement-level-flow">
                  <strong>{`+${currentLevel}`}</strong>
                  <span aria-hidden="true" className="enhancement-level-arrow">→</span>
                  <strong className="enhancement-level-next">{`+${nextLevel}`}</strong>
                  <strong className="enhancement-rate" style={{ marginLeft: 8 }}>
                    {`(${formatNumber(preview.successRate * 100, { maxDecimals: 2, roundMode: 'round' })}%)`}
                  </strong>
                </div>
                {successBonusSummary.items.length > 0 && (
                  <span className="enhancement-duration-note">
                    {(() => {
                      const [prefix, suffix = ''] = t('app.enhancement.successBonusNote', {
                        percent: formatNumber(successBonusSummary.totalBonus * 100, { maxDecimals: 2, roundMode: 'round' }),
                        sources: '\0',
                      }).split('\0')
                      return (
                        <>
                          {prefix}
                          {successBonusSummary.items.map((item, idx) => (
                            <Fragment key={`${item.itemId}-${idx}`}>
                              {idx > 0 ? ' / ' : null}
                              <ItemReference
                                itemId={item.itemId}
                                label={resolveAssetName(t, item.itemId, item.name)}
                              />
                              {` +${formatNumber(item.bonus * 100, { maxDecimals: 2, roundMode: 'round' })}%`}
                            </Fragment>
                          ))}
                          {suffix}
                        </>
                      )
                    })()}
                  </span>
                )}
                <span>{t('app.enhancement.outcomeSuccess', { level: nextLevel })}</span>
                <span>{isProtectedThisRound
                  ? t('app.enhancement.outcomeFailProtected', { level: Math.max(0, currentLevel - 1) })
                  : t('app.enhancement.outcomeFailReset')}</span>
                {blessingPreview.active && (
                  <>
                    <span className="enhancement-duration-note">
                      {t('app.enhancement.blessingDoubleHint', {
                        percent: formatNumber(blessingPreview.doubleUpgradeRate * 100, { maxDecimals: 2 }),
                        max: ENHANCE_MAX_LEVEL,
                      })}
                    </span>
                    {isProtectedThisRound && (
                      <span className="enhancement-duration-note">{t('app.enhancement.blessingProtectHint')}</span>
                    )}
                  </>
                )}
              </dd>
            </div>
            {/* 3. 感悟 */}
            <div>
              <dt>{t('app.action.insights')}</dt>
              <dd>
                <span className="action-stat-pill action-stat-pill--rootexp">
                  <span className="action-stat-pill-label">{t(ROOT_ASPECT_LABEL_KEYS.consciousness ?? 'combat.attr.divineSense')}</span>
                  <strong className="action-stat-pill-value">
                    <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={yields.consciousnessExp} />
                  </strong>
                </span>
                <span className="action-stat-pill action-stat-pill--technique">
                  <span className="action-stat-pill-label">{t('insight.technique.enhancement')}</span>
                  <strong className="action-stat-pill-value">
                    <UnitNumber disableTooltip maxDecimals={1} prefix="×" value={yields.techniqueExp} />
                  </strong>
                </span>
                <span className="action-stat-pill action-stat-pill--foundation">
                  <span className="action-stat-pill-label">{t('combat.report.foundation')}</span>
                  <strong className="action-stat-pill-value">
                    <UnitNumber disableTooltip maxDecimals={1} prefix="+" value={yields.foundationGain} />
                  </strong>
                </span>
                <span className="action-stat-pill action-stat-pill--ganwu">
                  <span className="action-stat-pill-label">{t('app.action.ganwuYieldLabel')}</span>
                  <strong className="action-stat-pill-value">
                    <UnitNumber disableTooltip maxDecimals={1} prefix="+" value={yields.ganwuGain} />
                  </strong>
                </span>
              </dd>
            </div>
            {/* 4. 单次耗时 */}
            <div>
              <dt>{t('app.secretArt.previewSectionDuration')}</dt>
              <SecretArtDurationPreview
                actualDuration={preview.actualDuration}
                baseDuration={preview.baseDuration}
                buildingSpeedRatio={buildingEnhancementSpeed}
                consumableSpeedItems={consumableSpeed.items}
                equipmentCatalog={equipmentCatalog}
                linggenSpeedRatio={linggenSpeedRatio}
                techniqueLevel={techniqueLevel}
                traitSpeedEntries={enhancementTraitSpeed.entries}
                wornEquipment={wornAtSelection}
              />
            </div>
          </dl>
        )}
      </div>

      <div className="settings-group enhancement-history-group">
        <h3 className="settings-group-title">{t('app.enhancement.historyTitle')}</h3>
        {!selected ? (
          <p className="setting-desc">{t('app.enhancement.previewEmpty')}</p>
        ) : historyRows.length > 0 ? (
          <div className="enhancement-history-list">
            {historyRows.map(row => (
              <div className="enhancement-history-row" key={row.level}>
                <span className="enhancement-history-level">+{row.level}</span>
                <span className="enhancement-history-counts">
                  <span className="enhancement-history-success">
                    {t('app.enhancement.historyCountSuccess', { n: formatNumber(row.successes) })}
                  </span>
                  <span className="enhancement-history-divider">/</span>
                  <span className="enhancement-history-total">
                    {t('app.enhancement.historyCountTotal', { n: formatNumber(row.attempts) })}
                  </span>
                </span>
                <span className="enhancement-history-rate">
                  {t('app.enhancement.historyRate', {
                    rate: formatNumber(row.successRate * 100, { maxDecimals: 2, roundMode: 'round' }),
                  })}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <p className="setting-desc">{t('app.enhancement.historyEmpty')}</p>
        )}
      </div>

      <ItemGridPicker
        allowEmpty={false}
        anchor={pickerAnchor}
        items={candidates}
        onClose={() => setPickerAnchor(null)}
        onSelect={(itemId, entry) => {
          setUserSelectedKey(itemId === null ? null : itemPickerEntryKey(itemId, entry?.variant))
          setPickerAnchor(null)
        }}
        open={pickerAnchor !== null}
        title={t('app.enhancement.targetPickerTitle')}
        value={userSelectedKey}
      />
    </div>
  )
})

/** 秘法工作台：根据当前子分类分流渲染装备强化（enhance）与三类即时物品操作（化灵/分解/转化）。 */
export const EnhancementPage = memo(function EnhancementPage({ hidden = false }: { hidden?: boolean } = {}): React.JSX.Element {
  const subTab = useUiStore(state => state.enhancementSubTab)
  if (subTab === 'enhance') {
    return <EquipmentEnhancementPanel hidden={hidden} />
  }
  return <SecretArtOperations hidden={hidden} key={subTab} operation={subTab} />
})
