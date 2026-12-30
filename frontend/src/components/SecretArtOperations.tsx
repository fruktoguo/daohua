import { resolveQiwu } from '../game/qiwu'
import { fabaoKey, isFabao, resolvePresetFabaoKey } from '../game/fabaoAssets'
import { ActionLoadoutSelect, useActionLoadout } from './ActionLoadoutSelect'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { computeDisassemblyReturns, ROOT_ASPECT_LABEL_KEYS } from '../game/actionCalculations'
import {
  calculateSecretArtYields,
  calculateTechniqueProgress,
  CONVERT_ACTION_ID,
  CONVERT_BASE_DURATION,
  DISASSEMBLE_ACTION_ID,
  disassembleDurationSeconds,
  disassembleSuccessRate,
  LIQUEFY_ACTION_ID,
  liquefyDurationSeconds,
  liquefySuccessRate,
  resolveEquippedTraitLevels,
  resolveTechniqueExpBonusRatioByTraits,
  resolveTechniqueTraitSpeedBonuses,
  TECHNIQUE_SPEED_RATIO_PER_LEVEL,
} from '../game/combatConstants'
import { resolveAssetName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { useGameStore, useGameStoreWhenVisible } from '../game/gameStore'
import { mergeWornAndQueueOccupiedCounts, previewSustainedSlots, resolvePresetCandidateEquipment } from '../game/loadoutPresets'
import { resolveEffectiveConsumableSpeedBonuses } from '../game/sustainedConsumables'
import {
  findEquipmentInCatalog,
  findItemInCatalog,
  getOccupiedEquipmentCounts,
  parseEnhancementVariant,
  resolveCatalogItemLevel,
  resolveInventoryItemUnitPrice,
  resolveItemCategoryLabel,
  resolveItemSubCategory,
} from '../game/ids'
import type { ActionDefinition, CombatEquipmentDefinition, InventoryItem, ItemDefinition } from '../game/types'
import { useT, type TFunction } from '../i18n'
import { gameClient } from '../network/gameClient'
import { MAX_ACTION_REPEATS } from '../network/protocol'
import { ItemReference } from './ItemDisplay'
import { ItemGridPicker, ItemUseSlot, itemPickerEntryKey, type ItemPickerEntry } from './ItemGridPicker'
import { QuantitySelector } from './QuantitySelector'
import { SecretArtDurationPreview } from './SecretArtDurationPreview'
import { UnitNumber } from './UnitNumber'

export type SecretArtOperation = 'liquefy' | 'disassemble' | 'convert'
export { computeDisassemblyReturns }

/**
 * 收集当前秘法操作（化灵 / 分解 / 转化）的待选物品，适配为通用 ItemPickerEntry
 */
export function collectSecretArtCandidates(
  operation: SecretArtOperation,
  inventory: readonly InventoryItem[],
  items: readonly ItemDefinition[],
  equipment: readonly CombatEquipmentDefinition[],
  occupiedCounts: Map<string, number>,
  actions: readonly ActionDefinition[],
  t: TFunction,
): ItemPickerEntry[] {
  const candidates: ItemPickerEntry[] = []

  for (const inv of inventory) {
    if (inv.amount <= 0) continue
    if (inv.variant && !inv.variant.startsWith('+')) continue

    const eqDef = findEquipmentInCatalog(equipment, inv.itemId)
    const level = parseEnhancementVariant(inv.variant)
    const occupied = eqDef || isFabao(inv.itemId) ? (occupiedCounts.get(`${inv.itemId}#${level}`) ?? 0) : 0
    const available = inv.amount - occupied
    if (available <= 0) continue

    const itemDef = findItemInCatalog(items, inv.itemId)

    if (operation === 'liquefy') {
      if (inv.itemId.startsWith('currency.') || itemDef?.category === 'currency') continue
      const unitPrice = resolveInventoryItemUnitPrice(inv.itemId, inv.variant, items, equipment)
      if (unitPrice <= 0) continue
    } else if (operation === 'disassemble') {
      if (!eqDef && !isFabao(inv.itemId) && inv.variant) continue
      const returns = computeDisassemblyReturns(inv.itemId, actions, items, equipment)
      if (returns.length === 0) continue
    } else {
      if (!inv.itemId.startsWith('item.fragment.') || inv.variant) continue
    }

    const baseName = resolveAssetName(t, inv.itemId, itemDef?.name, eqDef?.name, inv.name)
    const displayName = level > 0 ? `${baseName} +${level}` : baseName

    candidates.push({
      itemId: inv.itemId,
      name: displayName,
      amount: available,
      tier: itemDef?.tier ?? eqDef?.tier ?? 1,
      category: resolveItemCategoryLabel(resolveItemSubCategory(inv.itemId, itemDef, eqDef, inv.subCategory), t),
      description: itemDef?.description ?? eqDef?.description ?? inv.description ?? '',
      definition: itemDef,
      equipmentDefinition: eqDef,
      variant: inv.variant ?? null,
      enhancementLevel: level,
    })
  }

  return candidates.sort((a, b) =>
    (b.tier - a.tier) ||
    a.itemId.localeCompare(b.itemId) ||
    ((a.enhancementLevel ?? 0) - (b.enhancementLevel ?? 0)) ||
    a.name.localeCompare(b.name)
  )
}

export const SecretArtOperations = memo(function SecretArtOperations({
  operation,
  hidden = false,
}: {
  operation: SecretArtOperation
  hidden?: boolean
}): React.JSX.Element {
  const t = useT()
  const inventory = useGameStoreWhenVisible(hidden, state => state.inventory)
  const items = useGameStoreWhenVisible(hidden, state => state.items)
  const equipment = useGameStoreWhenVisible(hidden, state => state.equipment)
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
  const actions = useGameStoreWhenVisible(hidden, state => state.actions)
  const buildingSpeed = useGameStoreWhenVisible(hidden, state => state.world?.buildingEffects?.enhancementSpeedRatio ?? 0)
  const heavenGateEntered = useGameStoreWhenVisible(hidden, state => Boolean(state.stats?.heavenGateEntered))
  const heavenGateMetal = useGameStoreWhenVisible(hidden, state => state.stats?.heavenGateConfirmed?.metal ?? 0)
  const currentSlots = useGameStoreWhenVisible(hidden, state => state.queue?.autoUseSlots?.enhancement)
  const equippedTraitIds = useGameStoreWhenVisible(hidden, state => state.stats?.traitIds)
  const unlockedTraits = useGameStoreWhenVisible(hidden, state => state.stats?.unlockedTraits)
  const playerId = useGameStore(state => state.playerId)

  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [repeats, setRepeats] = useState<number>(1)
  const loadout = useActionLoadout('secret-art', hidden)
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null)
  const prevPlayerIdRef = useRef(playerId)

  useEffect(() => {
    if (hidden) setPickerAnchor(null)
  }, [hidden])

  useEffect(() => {
    if (prevPlayerIdRef.current === playerId) return
    prevPlayerIdRef.current = playerId
    setPickerAnchor(null)
    setSelectedKey(null)
    setRepeats(1)
  }, [playerId])

  const currentActionId = operation === 'liquefy'
    ? LIQUEFY_ACTION_ID
    : operation === 'disassemble'
      ? DISASSEMBLE_ACTION_ID
      : CONVERT_ACTION_ID

  const activeEntryId = useGameStoreWhenVisible(
    hidden,
    state => state.queue?.entries?.find(e => e.actionId === currentActionId)?.entryId ?? null,
  )
  const queueLength = useGameStoreWhenVisible(hidden, state => state.queue?.entries?.length ?? 0)
  const isActive = activeEntryId !== null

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
      selectedPreset && equipment
        ? resolvePresetCandidateEquipment({
            preset: selectedPreset,
            currentEquipment: combatEquipment,
            equipmentCatalog: equipment,
            inventory,
            queueLockedCounts,
            realmLevel,
            techniqueLevels: presetTechniqueLevels,
          })
        : combatEquipment,
    [combatEquipment, equipment, inventory, presetTechniqueLevels, queueLockedCounts, realmLevel, selectedPreset],
  )
  const wornFabao = resolvePresetFabaoKey(currentFabao, selectedPreset?.config, inventory, queueLockedCounts, realmLevel)
  const disposalLocks = useGameStoreWhenVisible(hidden, state => getOccupiedEquipmentCounts(undefined, state.queue.entries, wornFabao))
  const occupied = useMemo(
    () =>
      hidden
        ? new Map<string, number>()
        : mergeWornAndQueueOccupiedCounts(wornAtSelection, disposalLocks),
    [hidden, disposalLocks, wornAtSelection],
  )
  const candidates = useMemo(
    () => (hidden ? [] : collectSecretArtCandidates(operation, inventory, items, equipment, occupied, actions, t)),
    [actions, equipment, hidden, inventory, items, occupied, operation, t],
  )

  const selected = useMemo(() => {
    if (selectedKey) {
      const found = candidates.find(item => itemPickerEntryKey(item.itemId, item.variant) === selectedKey)
      if (found) return found
    }
    return null
  }, [candidates, selectedKey])

  // 感悟经验与化灵/分解耗时按目标物品自身显式 level 结算（与服务端 ResolveItemLevel 同口径，缺省 1，强化 +N 不计入）
  const itemLevel = resolveCatalogItemLevel(selected?.equipmentDefinition, selected?.definition)

  const baseDuration = operation === 'liquefy'
    ? liquefyDurationSeconds(itemLevel)
    : operation === 'disassemble'
      ? disassembleDurationSeconds(itemLevel)
      : CONVERT_BASE_DURATION

  // 秘法技艺等级与加速（统称秘法速度，与增强曲线同源立方公式）
  const toolSpeedRatio = useMemo(() => {
    let ratio = 0
    for (const eq of wornAtSelection ?? []) {
      const bonus = findEquipmentInCatalog(equipment, eq.itemId)?.techniqueBonus
      if (bonus && bonus.technique === 'enhancement' && Number.isFinite(bonus.speedRatio) && bonus.speedRatio > 0) {
        const level = eq.enhancementLevel ?? 0
        ratio += bonus.speedRatio * Math.pow(1.05, level)
      }
    }
    return ratio
  }, [wornAtSelection, equipment])

  const linggenSpeedRatio = useMemo(() => {
    if (!heavenGateEntered) return 0
    return 0.25 * (Math.max(0, Math.min(100, heavenGateMetal)) / 100)
  }, [heavenGateEntered, heavenGateMetal])

  const { consumableEffectPoints } = resolveQiwu(wornAtSelection, equipment, realmLevel)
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
  const consumableSpeed = useMemo(
    () => resolveEffectiveConsumableSpeedBonuses(enhancementAutoUseSlots, items, inventory, 'enhancement', consumableEffectPoints),
    [enhancementAutoUseSlots, items, inventory, consumableEffectPoints],
  )

  const durationAfterBuilding = buildingSpeed > 0 ? baseDuration / (1 + buildingSpeed) : baseDuration
  const actualDuration = durationAfterBuilding / (
    1 +
    TECHNIQUE_SPEED_RATIO_PER_LEVEL * techniqueLevel +
    toolSpeedRatio +
    linggenSpeedRatio +
    enhancementTraitSpeed.totalRatio +
    consumableSpeed.totalRatio
  )

  // 产出收益实时解析
  const recycleUnitPrice = useMemo(() => {
    if (!selected || operation !== 'liquefy') return 0
    return resolveInventoryItemUnitPrice(selected.itemId, selected.variant, items, equipment)
  }, [equipment, items, operation, selected])
  const liquefyUnitPrice = recycleUnitPrice * 3

  const disassemblyReturns = useMemo(() => {
    if (!selected || operation !== 'disassemble') return []
    return computeDisassemblyReturns(selected.itemId, actions, items, equipment)
  }, [actions, equipment, items, operation, selected])

  const tomeId = useMemo(() => {
    if (!selected || operation !== 'convert') return null
    return 'item.tome.' + selected.itemId.slice('item.fragment.'.length)
  }, [operation, selected])

  const convertFallbackStones = useMemo(() => {
    if (!selected || operation !== 'convert') return 0
    return Math.round(resolveInventoryItemUnitPrice(selected.itemId, selected.variant, items, equipment) * 2)
  }, [equipment, items, operation, selected])

  // 书卷使用目录下发的固定概率，只有其他物品按等级差折算。
  const liquefyChance = operation === 'liquefy' ? liquefySuccessRate(itemLevel, techniqueLevel) : 1
  const disassembleChance = operation === 'disassemble'
    ? selected?.definition?.disassembleSuccessChance ?? disassembleSuccessRate(itemLevel, techniqueLevel)
    : 1

  const yields = useMemo(() => {
    const base = calculateSecretArtYields(itemLevel, baseDuration)
    const techExp = enhancementExpBonusRatio > 0
      ? Math.max(1, Math.round(base.techniqueExp * (1 + enhancementExpBonusRatio)))
      : base.techniqueExp
    return {
      consciousnessExp: base.consciousnessExp,
      techniqueExp: techExp,
      foundationGain: Math.max(1, Math.round(techExp * 0.6)),
      ganwuGain: Math.max(1, Math.round(techExp * 0.6)),
    }
  }, [itemLevel, baseDuration, enhancementExpBonusRatio])

  const submitAction = (startImmediately: boolean) => {
    if (!selected) return
    const enhancementLevel = Math.floor(selected.enhancementLevel ?? 0)
    gameClient.sendCommand('action.enqueue', {
      actionId: currentActionId,
      ...loadout.payload,
      repeatCount: repeats,
      targetItemId: selected.itemId,
      ...(enhancementLevel > 0 ? { parameters: { initialLevel: enhancementLevel } } : {}),
      priority: startImmediately,
    })
  }

  const stop = () => {
    if (!activeEntryId) return
    gameClient.sendCommand('action.remove', {
      actionInstanceId: activeEntryId,
    })
  }

  const opCap = operation[0].toUpperCase() + operation.slice(1)

  return (
    <div className="enhancement-layout">
      {/* 左侧：目标槽位与重复次数配置 */}
      <div className="settings-group">
        <h3 className="settings-group-title">
          <span>{t(`app.secretArt.targetSlot${opCap}`)}</span>
          {isActive && (
            <span className="enhancement-active-badge">
              <span className="enhancement-active-dot" />
              {t('app.secretArt.active')}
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
            <span className="setting-label">{t('app.enhancement.repeats')}</span>
            <QuantitySelector
              allowInfinity
              ariaLabel={t('app.enhancement.repeatsAria')}
              disabled={!selected}
              max={MAX_ACTION_REPEATS}
              min={1}
              onChange={setRepeats}
              presets={[1, 10, 100]}
              value={repeats}
            />
          </div>
        </div>

        <ActionLoadoutSelect hidden={hidden} id={loadout.id} onSelect={loadout.setId} />
        <div className="enhancement-action-row">
          {isActive ? (
            <div className="action-modal-button-group">
              <button
                className="action-modal-submit"
                disabled={!selected}
                onClick={() => submitAction(false)}
                type="button"
              >
                {t(`app.secretArt.enqueue${opCap}`)}
              </button>
              <button
                className="action-modal-submit action-modal-submit--danger"
                onClick={stop}
                type="button"
              >
                {t(`app.secretArt.stop${opCap}`)}
              </button>
            </div>
          ) : queueLength > 0 ? (
            <div className="action-modal-button-group">
              <button
                className="action-modal-submit action-modal-submit--secondary"
                disabled={!selected}
                onClick={() => submitAction(true)}
                type="button"
              >
                {t(`app.secretArt.start${opCap}`)}
              </button>
              <button
                className="action-modal-submit"
                disabled={!selected}
                onClick={() => submitAction(false)}
                type="button"
              >
                {t(`app.secretArt.enqueue${opCap}`)}
              </button>
            </div>
          ) : (
            <button
              className="action-modal-submit"
              disabled={!selected}
              onClick={() => submitAction(true)}
              type="button"
            >
              {t(`app.secretArt.start${opCap}`)}
            </button>
          )}
        </div>
      </div>

      {/* 右侧：规范四段式固定预览（消耗 / 产出 / 感悟 / 单次耗时） */}
      <div className="settings-group">
        <h3 className="settings-group-title">{t('app.secretArt.previewTitle')}</h3>
        <p className="setting-desc">{t(`app.secretArt.${operation}Desc`)}</p>

        {!selected ? (
          <p className="setting-desc">{t(`app.secretArt.previewEmpty${opCap}`)}</p>
        ) : (
          <dl className="action-detail-list">
            {/* 1. 消耗 */}
            <div>
              <dt>{t('app.secretArt.previewSectionCost')}</dt>
              <dd>
                <ItemReference amount={1} enhancementLevel={selected.enhancementLevel} itemId={selected.itemId} />
              </dd>
            </div>

            {/* 2. 产出 */}
            <div>
              <dt>{t('app.secretArt.previewSectionYield')}</dt>
              <dd>
                {operation === 'liquefy' && (
                  <div className="secret-art-convert-yields">
                    <div className="convert-yield-row">
                      <ItemReference amount={liquefyUnitPrice} itemId="currency.spirit-stone" />
                      <span className="yield-chance-tag">
                        {formatNumber(liquefyChance * 100, { showDecimals: false })}%
                      </span>
                    </div>
                    {liquefyChance < 1 && (
                      <div className="convert-yield-row">
                        <span className="setting-desc">{t('app.secretArt.liquefyFailNote')}</span>
                        <span className="yield-chance-tag yield-chance-tag--rare">
                          {formatNumber((1 - liquefyChance) * 100, { showDecimals: false })}%
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {operation === 'disassemble' && (
                  disassemblyReturns.length > 0 ? (
                    <div className="secret-art-convert-yields">
                      <div className="convert-yield-row">
                        <div className="secret-art-returns-list">
                          {disassemblyReturns.map(mat => (
                            <ItemReference key={mat.itemId} amount={mat.amount} itemId={mat.itemId} />
                          ))}
                        </div>
                        <span className="yield-chance-tag">
                          {formatNumber(disassembleChance * 100, { showDecimals: false })}%
                        </span>
                      </div>
                      {disassembleChance < 1 && (
                        <div className="convert-yield-row">
                          <span className="setting-desc">{t('app.secretArt.disassembleFailNote')}</span>
                          <span className="yield-chance-tag yield-chance-tag--rare">
                            {formatNumber((1 - disassembleChance) * 100, { showDecimals: false })}%
                          </span>
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className="setting-desc">{t('app.secretArt.noReturns')}</span>
                  )
                )}
                {operation === 'convert' && (
                  <div className="secret-art-convert-yields">
                    {tomeId && (
                      <div className="convert-yield-row">
                        <ItemReference amount={1} itemId={tomeId} />
                        <span className="yield-chance-tag yield-chance-tag--rare">5%</span>
                      </div>
                    )}
                    <div className="convert-yield-row">
                      <ItemReference amount={convertFallbackStones} itemId="currency.spirit-stone" />
                      <span className="yield-chance-tag">95%</span>
                    </div>
                  </div>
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
                actualDuration={actualDuration}
                baseDuration={baseDuration}
                buildingSpeedRatio={buildingSpeed}
                consumableSpeedItems={consumableSpeed.items}
                equipmentCatalog={equipment}
                linggenSpeedRatio={linggenSpeedRatio}
                techniqueLevel={techniqueLevel}
                traitSpeedEntries={enhancementTraitSpeed.entries}
                wornEquipment={wornAtSelection}
              />
            </div>
          </dl>
        )}
      </div>

      {/* 浮动物品选择器 */}
      <ItemGridPicker
        allowEmpty={false}
        anchor={pickerAnchor}
        items={candidates}
        onClose={() => setPickerAnchor(null)}
        onSelect={(itemId, entry) => {
          setSelectedKey(itemId === null ? null : itemPickerEntryKey(itemId, entry?.variant))
          setPickerAnchor(null)
        }}
        open={pickerAnchor !== null}
        title={t(`app.secretArt.targetPicker${opCap}`)}
        value={selected ? itemPickerEntryKey(selected.itemId, selected.variant) : null}
      />
    </div>
  )
})
