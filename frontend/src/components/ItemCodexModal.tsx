import { featureLevel, unlock } from '../game/featureGuide'
import '../styles/item-codex-modal.css'
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { resolveActionFoundationCost } from '../game/actionCalculations'
import { buildItemChatMarkup } from '../game/chatMarkup'
import { shareToChat } from '../game/chatShare'
import { calculateRealmProgress, serverExpToNextCap } from '../game/combatConstants'
import { getDungeonDifficultyMeta } from '../game/dungeonRules'
import { resolveAssetName } from '../game/entityNames'
import { formatNumber } from '../game/format'
import { useGameStore } from '../game/gameStore'
import { resolveEffectiveRootPoints } from '../game/genjiCalculations'
import {
  findEquipmentInCatalog,
  findItemInCatalog,
  parseEnhancementVariant,
  resolveCatalogItemMetadata,
  resolveItemCategoryLabel,
  resolveItemSubCategory,
} from '../game/ids'
import {
  formatDropChance,
  formatQuantityRange,
  resolveItemSources,
  resolveTechniqueDisplayName,
  type ItemSourceLocation,
} from '../game/itemSources'
import { resolveItemUsages, type ItemCraftingUsage } from '../game/itemUsages'
import { useMarketStore } from '../game/marketStore'
import { useSocialStore } from '../game/socialStore'
import { useT, type TFunction } from '../i18n'
import { useUiStore, type ItemCodexTab, type ItemCodexTarget } from '../uiStore'
import { BuildingReference } from './EntityReference'
import { Icon } from './Icon'
import { ItemIcon, ItemTile, ItemTooltipTarget, rarityToTone } from './ItemDisplay'
import { Modal } from './Modal'
import { MonsterTooltipTarget } from './MonsterDisplay'
import { UnitNumber } from './UnitNumber'

/** 技艺门类顺序与样式徽章色调 */
const TECHNIQUE_GROUPS: ReadonlyArray<{
  key: ItemCraftingUsage['techniqueKey']
  badgeTone: 'jade' | 'crimson' | 'amber' | 'purple' | 'qi'
}> = [
  { key: 'alchemy', badgeTone: 'jade' },
  { key: 'forging', badgeTone: 'crimson' },
  { key: 'talisman', badgeTone: 'amber' },
  { key: 'formation', badgeTone: 'purple' },
  { key: 'other', badgeTone: 'qi' },
]

function resolveBuildingGroupLabel(group: string, t: TFunction): string {
  if (group === 'production') return t('combat.nearby.groupProduction')
  if (group === 'combat') return t('combat.nearby.groupCombat')
  return t('combat.nearby.groupOther')
}

/**
 * 独立物品图鉴详情弹窗 (ItemCodexModal)
 *
 * 顶层唯一挂载：任意物品交互菜单点击「图鉴」即可唤起，不打断当前所在主页面。
 * 顶部展示物品品质、品类、等阶、当前持有数与描述，以及返回/坊市交易/分享快捷动作；
 * 主体左侧支持切换「来源」（全量无截断获取途径）与「用途」（动态倒排反推技艺配方/建筑/强化保护/分解返材），
 * 关联成品、原料、受护装备与储物袋均支持悬停预览并点击链式跳转。
 */
export const ItemCodexModal = memo(function ItemCodexModal(): React.JSX.Element | null {
  const target = useUiStore(state => state.itemCodexTarget)
  if (!target) return null
  return <ItemCodexModalBody target={target} />
})

const ItemCodexModalBody = memo(function ItemCodexModalBody({
  target,
}: {
  target: ItemCodexTarget
}): React.JSX.Element | null {
  const t = useT()
  const titleId = useId()
  const mainRef = useRef<HTMLElement>(null)
  const historyLength = useUiStore(state => state.itemCodexHistory.length)
  const openItemCodex = useUiStore(state => state.openItemCodex)
  const setItemCodexTab = useUiStore(state => state.setItemCodexTab)
  const goBackItemCodex = useUiStore(state => state.goBackItemCodex)
  const closeItemCodex = useUiStore(state => state.closeItemCodex)

  const level = useGameStore(featureLevel)
  const itemId = target.itemId
  const enhancementLevel = target.enhancementLevel ?? 0

  // 仅在弹窗打开时订阅目录与目标物品标量库存，彻底切断无关物品掉落对关闭态/打开态的整树重绘
  const items = useGameStore(state => state.items)
  const equipment = useGameStore(state => state.equipment)
  const actions = useGameStore(state => state.actions)
  const encounters = useGameStore(state => state.encounters)
  const dungeons = useGameStore(state => state.dungeons)
  const buildings = useGameStore(state => state.buildings)
  const maps = useGameStore(state => state.maps)
  // 隐藏节点感知按含根基加成的有效神识口径（与服务端同源），作为刷新依赖保证根基凝练后同步解锁
  const consciousnessLevel = useGameStore(state => resolveEffectiveRootPoints(state.combat?.consciousnessLevel ?? 0, state.stats?.genjiPoints ?? 0))
  const worldNodeId = useGameStore(state => state.world?.nodeId ?? null)
  const realmLevel = useGameStore(state => state.stats?.realmLevel)
  const expToNextLinggen = useGameStore(state => state.stats?.expToNextLinggen)
  const foundationCostExpBase = useMemo(
    () => calculateRealmProgress(0, realmLevel, serverExpToNextCap(expToNextLinggen, realmLevel)).expToNext ?? 0,
    [realmLevel, expToNextLinggen],
  )
  const heldAmount = useGameStore(useCallback(state => {
    if (!itemId) return 0
    let total = 0
    for (const entry of state.inventory) {
      if (entry.itemId !== itemId) continue
      if (enhancementLevel > 0 && parseEnhancementVariant(entry.variant) !== enhancementLevel) continue
      total += entry.amount
    }
    return total
  }, [itemId, enhancementLevel]))

  const itemDef = useMemo(
    () => (itemId ? findItemInCatalog(items, itemId) : undefined),
    [items, itemId]
  )
  const eqDef = useMemo(
    () => (itemId ? findEquipmentInCatalog(equipment, itemId) : undefined),
    [equipment, itemId]
  )

  const metadata = useMemo(
    () => (itemId
      ? resolveCatalogItemMetadata(itemId, {
          itemDefinition: itemDef,
          equipmentDefinition: eqDef,
          t,
        })
      : null),
    [itemId, itemDef, eqDef, t]
  )

  const sources = useMemo(
    () => (itemId ? resolveItemSources(itemId, { unlimited: true }) : null),
    // 依赖目录、神识感知与当前驻留地点，确保目录更新或隐藏节点解锁时同步刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemId, encounters, actions, dungeons, items, equipment, maps, consciousnessLevel, worldNodeId, t]
  )

  const usages = useMemo(
    () => (itemId ? resolveItemUsages(itemId) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemId, actions, buildings, equipment, items, encounters, t]
  )

  const sourcesCount =
    (sources?.generals.length ?? 0)
    + (sources?.monsters.length ?? 0)
    + (sources?.dungeons.length ?? 0)
    + (sources?.crafting.length ?? 0)
    + (sources?.gatherings.length ?? 0)
    + (sources?.packs.length ?? 0)
  const usagesCount = usages?.totalCount ?? 0

  // 未显式指定页签时：有来源默认展示来源，无来源但有用途时自动切至用途
  const activeTab: ItemCodexTab = target.tab
    ?? (sourcesCount === 0 && usagesCount > 0 ? 'usages' : 'sources')

  useLayoutEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0
  }, [itemId, enhancementLevel, activeTab])

  if (!metadata || !sources || !usages) {
    return null
  }

  const displayTitle = enhancementLevel > 0 ? `${metadata.label} +${enhancementLevel}` : metadata.label
  const subCategoryLabel = resolveItemCategoryLabel(
    resolveItemSubCategory(itemId, itemDef, eqDef, metadata.category),
    t
  )
  const badgeTone = rarityToTone(metadata.rarity)
  const tradable = eqDef !== undefined || itemDef?.isTradable === true

  const handleJumpItem = (nextItemId: string) => {
    openItemCodex(nextItemId, { pushHistory: true })
  }

  const handleJumpLocation = (nodeId: string) => {
    useUiStore.getState().navigateToMapNode(nodeId)
  }

  const renderLocationChips = (locations?: readonly ItemSourceLocation[]) => {
    if (!locations || locations.length === 0) return null
    return (
      <div className="item-codex-chips">
        {locations.map(loc => (
          <button
            className="item-codex-chip-btn item-codex-chip-btn--location"
            key={loc.nodeId}
            onClick={() => handleJumpLocation(loc.nodeId)}
            title={t('common.itemCodex.jumpToLocationTitle', { location: `${loc.mapName} · ${loc.nodeName}` })}
            type="button"
          >
            <Icon name="pin" size={11} />
            <span>{loc.nodeName}</span>
            {loc.mapName && loc.mapName !== loc.nodeName && (
              <span className="item-codex-loc-region">{loc.mapName}</span>
            )}
          </button>
        ))}
      </div>
    )
  }

  const handleGoMarket = () => {
    closeItemCodex()
    const ui = useUiStore.getState()
    ui.setSimulatorOpen(false)
    ui.closeAwakenResult()
    useSocialStore.getState().closePlayerCard()
    ui.setActiveTab('market')
    const market = useMarketStore.getState()
    market.setActiveTab('browse')
    market.setSelectedItemId(itemId, enhancementLevel > 0 ? enhancementLevel : null)
  }

  const handleShare = () => {
    closeItemCodex()
    shareToChat(buildItemChatMarkup(itemId, enhancementLevel))
  }

  // 按技艺门类归组配方用途
  const groupedCraftingUsages = TECHNIQUE_GROUPS.map(group => ({
    ...group,
    entries: usages.crafting.filter(entry => entry.techniqueKey === group.key),
  })).filter(group => group.entries.length > 0)

  return (
    <Modal
      className="item-codex-modal"
      labelledBy={titleId}
      onClose={closeItemCodex}
      open
      size="large"
    >
      <div className="item-codex-shell">
        {/* 顶部物品摘要 */}
        <header className="item-codex-header">
          <div className="item-codex-tile-wrap">
            <ItemTooltipTarget
              amount={heldAmount}
              definition={itemDef}
              disableActionMenu
              enhancementLevel={enhancementLevel}
              equipmentDefinition={eqDef}
              itemId={itemId}
              metadata={metadata}
            >
              <ItemTile
                amount={heldAmount > 0 ? heldAmount : undefined}
                category={subCategoryLabel}
                className="inventory-cell"
                enhancementLevel={enhancementLevel}
                itemId={itemId}
                level={metadata.level}
                name={displayTitle}
                rarity={metadata.rarity}
              />
            </ItemTooltipTarget>
          </div>

          <div className="item-codex-head-info">
            <div className="item-codex-title-row">
              <h2 className="item-codex-title" id={titleId}>{displayTitle}</h2>
              <span className={`daohua-floating-badge daohua-floating-badge--${badgeTone}`}>
                {metadata.rarityLabel}
              </span>
            </div>
            <div className="item-codex-meta-strip">
              <span className="item-codex-meta-chip">{subCategoryLabel}</span>
              {metadata.level !== undefined && (
                <span className="item-codex-meta-chip item-codex-meta-chip--gold">
                  Lv. {formatNumber(metadata.level)}
                </span>
              )}
              <span className="item-codex-meta-chip">
                {t('market.tooltip.held')} <UnitNumber disableTooltip value={heldAmount} />
              </span>
            </div>
            {metadata.description && (
              <p className="item-codex-desc">{metadata.description}</p>
            )}
          </div>

          <div className="item-codex-head-actions">
            {historyLength > 0 && (
              <button
                className="item-codex-action-btn"
                onClick={goBackItemCodex}
                type="button"
              >
                {t('common.itemCodex.back')}
              </button>
            )}
            {level >= unlock.market && tradable && (
              <button
                className="item-codex-action-btn item-codex-action-btn--jade"
                onClick={handleGoMarket}
                type="button"
              >
                {t('common.itemCodex.goMarket')}
              </button>
            )}
            <button
              className="item-codex-action-btn item-codex-action-btn--qi"
              onClick={handleShare}
              type="button"
            >
              <Icon name="chat" size={13} />
              {t('common.itemCodex.share')}
            </button>
          </div>
        </header>

        {/* 主体：左侧切换「来源 / 用途」+ 右侧详情 */}
        <div className="item-codex-body">
          <nav aria-label={t('common.itemCodex.navAria')} className="item-codex-sidebar">
            <button
              aria-pressed={activeTab === 'sources'}
              className={`item-codex-nav-btn${activeTab === 'sources' ? ' is-active' : ''}`}
              onClick={() => setItemCodexTab('sources')}
              type="button"
            >
              <span>{t('common.itemCodex.tabSources')}</span>
              <span className="item-codex-nav-count">{sourcesCount}</span>
            </button>
            <button
              aria-pressed={activeTab === 'usages'}
              className={`item-codex-nav-btn${activeTab === 'usages' ? ' is-active' : ''}`}
              onClick={() => setItemCodexTab('usages')}
              type="button"
            >
              <span>{t('common.itemCodex.tabUsages')}</span>
              <span className="item-codex-nav-count">{usagesCount}</span>
            </button>
          </nav>

          <main className="item-codex-main" ref={mainRef}>
            {activeTab === 'sources' ? (
              sourcesCount === 0 ? (
                <div className="item-codex-empty">{t('common.itemCodex.emptySources')}</div>
              ) : (
                <>
                  {/* 1. 通用获取途径 */}
                  {sources.generals.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge">
                          {t('game.itemSources.categoryGeneral')}
                        </span>
                        <span className="item-codex-section-count">{sources.generals.length}</span>
                      </div>
                      <div className="item-codex-list">
                        {sources.generals.map((gen, idx) => (
                          <div className="item-codex-general-card" key={idx}>
                            <div className="item-codex-general-head">
                              <span className="item-codex-general-tag">{gen.tag}</span>
                              <span className="item-codex-general-title">{gen.title}</span>
                            </div>
                            <div className="item-codex-general-desc">{gen.desc}</div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* 2. 妖兽掉落（全量无截断） */}
                  {sources.monsters.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--crimson">
                          {t('game.itemSources.categoryMonsters')}
                        </span>
                        <span className="item-codex-section-count">
                          {sources.monsters.length} {t('game.itemSources.unitMonster')}
                        </span>
                      </div>
                      <div className="item-codex-grid">
                        {sources.monsters.map((m, idx) => {
                          const rankClass =
                            m.rank === 'boss'
                              ? 'is-boss'
                              : m.rank === 'elite'
                              ? 'is-elite'
                              : ''
                          const hasLocations = Boolean(m.locations && m.locations.length > 0)
                          return (
                            <div
                              className={`item-codex-row${hasLocations ? ' item-codex-row--stacked' : ''}`}
                              key={`${m.enemyId}-${idx}`}
                            >
                              <div className="item-codex-row-top" style={hasLocations ? undefined : { width: '100%' }}>
                                <div className="item-codex-row-left">
                                  <MonsterTooltipTarget
                                    displayContents
                                    isBoss={m.rank === 'boss'}
                                    isElite={m.rank === 'elite'}
                                    monster={m.enemyId}
                                  >
                                    <span className={`item-codex-monster-name ${rankClass}`}>
                                      {m.enemyName}
                                    </span>
                                  </MonsterTooltipTarget>
                                  {m.level !== undefined && (
                                    <span className="item-codex-level">Lv.{m.level}</span>
                                  )}
                                </div>
                                <div className="item-codex-row-right">
                                  <span className="item-codex-rate">
                                    {formatDropChance(m.dropChance)}
                                  </span>
                                  <span className="item-codex-amount">
                                    {formatQuantityRange(m.minQuantity, m.maxQuantity)}
                                  </span>
                                </div>
                              </div>
                              {renderLocationChips(m.locations)}
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}

                  {/* 3. 追忆副本通关 */}
                  {sources.dungeons.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge">
                          {t('game.itemSources.categoryDungeon')}
                        </span>
                        <span className="item-codex-section-count">{sources.dungeons.length}</span>
                      </div>
                      <div className="item-codex-list">
                        {sources.dungeons.map((d, idx) => {
                          const diffMeta = getDungeonDifficultyMeta(d.minDifficulty)
                          const modeLabel = t(`combat.dungeon.mode.${diffMeta.mode}`)
                          const tierLabel = t(`combat.dungeon.difficulty.${diffMeta.key}`)
                          const diffLabel = `${modeLabel} · ${tierLabel}`
                          const rateText = d.kind === 'guaranteed'
                            ? t('game.itemSources.dungeonGuaranteed')
                            : t('game.itemSources.dungeonRareFrom', {
                                difficulty: diffLabel,
                                rate: formatDropChance(d.dropChance),
                              })
                          const hasLocations = Boolean(d.locations && d.locations.length > 0)
                          return (
                            <div
                              className={`item-codex-row${hasLocations ? ' item-codex-row--stacked' : ''}`}
                              key={`${d.dungeonId}-${idx}`}
                            >
                              <div className="item-codex-row-top" style={hasLocations ? undefined : { width: '100%' }}>
                                <div className="item-codex-row-left">
                                  <span className="item-codex-monster-name is-boss">{d.dungeonName}</span>
                                </div>
                                <div className="item-codex-row-right">
                                  <span className="item-codex-rate">{rateText}</span>
                                  <span className="item-codex-amount">
                                    {formatQuantityRange(d.minQuantity, d.maxQuantity)}
                                  </span>
                                </div>
                              </div>
                              {renderLocationChips(d.locations)}
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}

                  {/* 4. 技艺配方制造（附可链式跳转的原料清单） */}
                  {sources.crafting.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--qi">
                          {t('game.itemSources.categoryCrafting')}
                        </span>
                        <span className="item-codex-section-count">{sources.crafting.length}</span>
                      </div>
                      <div className="item-codex-list">
                        {sources.crafting.map((c, idx) => (
                          <div className="item-codex-row item-codex-row--stacked" key={`${c.actionId}-${idx}`}>
                            <div className="item-codex-row-top">
                              <div className="item-codex-row-left">
                                <span className="item-codex-entity-name" style={{ fontWeight: 600 }}>
                                  {c.actionName}
                                </span>
                                <span className="item-codex-subtext">
                                  {resolveTechniqueDisplayName(c.technique, t)}
                                  {c.level
                                    ? c.realmOnlyUnlock
                                      ? ` · ${t('common.itemCodex.realmLevelReq', { level: c.level })}`
                                      : ` Lv.${c.level}`
                                    : ''}
                                </span>
                              </div>
                              <div className="item-codex-row-right">
                                <span className="item-codex-amount">
                                  {t('common.itemCodex.yieldAmount', { amount: formatNumber(c.amount || 1, { showDecimals: false }) })}
                                </span>
                              </div>
                            </div>
                            {c.inputs && c.inputs.length > 0 && (
                              <div className="item-codex-chips">
                                {c.inputs.map(inp => {
                                  const matDef = findItemInCatalog(items, inp.itemId)
                                  const matEq = findEquipmentInCatalog(equipment, inp.itemId)
                                  const matName = resolveAssetName(t, inp.itemId, matDef?.name, matEq?.name)
                                  const dynamicCost = inp.foundationCostRatio && inp.foundationCostRatio > 0
                                    ? resolveActionFoundationCost(foundationCostExpBase, inp.foundationCostRatio)
                                    : 0
                                  const chipCostText = inp.foundationCostRatio && inp.foundationCostRatio > 0
                                    ? (dynamicCost > 0
                                        ? `×${formatNumber(dynamicCost, { showDecimals: false })} (${formatNumber(inp.foundationCostRatio * 100)}%)`
                                        : `${formatNumber(inp.foundationCostRatio * 100)}%`)
                                    : `×${formatNumber(inp.amount, { showDecimals: false })}`
                                  return (
                                    <ItemTooltipTarget
                                      definition={matDef}
                                      disableActionMenu
                                      equipmentDefinition={matEq}
                                      itemId={inp.itemId}
                                      key={inp.itemId}
                                    >
                                      <button
                                        className="item-codex-chip-btn"
                                        onClick={() => handleJumpItem(inp.itemId)}
                                        type="button"
                                      >
                                        <ItemIcon itemId={inp.itemId} />
                                        <span>{matName}</span>
                                        <span className="item-codex-cost">{chipCostText}</span>
                                      </button>
                                    </ItemTooltipTarget>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* 5. 天地采伐探索 */}
                  {sources.gatherings.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--jade">
                          {t('game.itemSources.categoryGathering')}
                        </span>
                        <span className="item-codex-section-count">{sources.gatherings.length}</span>
                      </div>
                      <div className="item-codex-grid">
                        {sources.gatherings.map((g, idx) => {
                          const hasLocations = Boolean(g.locations && g.locations.length > 0)
                          return (
                            <div
                              className={`item-codex-row${hasLocations ? ' item-codex-row--stacked' : ''}`}
                              key={`${g.actionId}-${idx}`}
                            >
                              <div className="item-codex-row-top" style={hasLocations ? undefined : { width: '100%' }}>
                                <div className="item-codex-row-left">
                                  <span className="item-codex-entity-name" style={{ fontWeight: 600 }}>
                                    {g.actionName}
                                  </span>
                                  {g.level !== undefined && (
                                    <span className="item-codex-level">Lv.{g.level}</span>
                                  )}
                                </div>
                                <div className="item-codex-row-right">
                                  <span className="item-codex-amount">× {formatNumber(g.amount || 1, { showDecimals: false })}</span>
                                </div>
                              </div>
                              {renderLocationChips(g.locations)}
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}

                  {/* 6. 储物袋/福袋开启 */}
                  {sources.packs.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--amber">
                          {t('game.itemSources.categoryPacks')}
                        </span>
                        <span className="item-codex-section-count">{sources.packs.length}</span>
                      </div>
                      <div className="item-codex-list">
                        {sources.packs.map((p, idx) => (
                          <div className="item-codex-row" key={`${p.packItemId}-${idx}`}>
                            <div className="item-codex-row-left">
                              <ItemTooltipTarget disableActionMenu itemId={p.packItemId}>
                                <button
                                  className="item-codex-entity-btn"
                                  onClick={() => handleJumpItem(p.packItemId)}
                                  type="button"
                                >
                                  <ItemIcon itemId={p.packItemId} />
                                  <span className="item-codex-entity-name">{p.packName}</span>
                                </button>
                              </ItemTooltipTarget>
                            </div>
                            <div className="item-codex-row-right">
                              <span className="item-codex-rate">{p.chanceText}</span>
                              <span className="item-codex-amount">
                                {p.quantityText.startsWith('×') ? p.quantityText : `× ${p.quantityText}`}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </>
              )
            ) : (
              usagesCount === 0 ? (
                <div className="item-codex-empty">{t('common.itemCodex.emptyUsages')}</div>
              ) : (
                <>
                  {/* 1. 通用/机制用途 */}
                  {usages.generals.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge">
                          {t('game.itemUsages.categoryGeneral')}
                        </span>
                        <span className="item-codex-section-count">{usages.generals.length}</span>
                      </div>
                      <div className="item-codex-list">
                        {usages.generals.map((gen, idx) => (
                          <div className="item-codex-general-card" key={idx}>
                            <div className="item-codex-general-head">
                              <span className="item-codex-general-tag">{gen.tag}</span>
                              <span className="item-codex-general-title">{gen.title}</span>
                            </div>
                            <div className="item-codex-general-desc">{gen.desc}</div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* 2. 技艺制造配方（按门类分组） */}
                  {groupedCraftingUsages.map(group => (
                    <section className="item-codex-section" key={group.key}>
                      <div className="item-codex-section-head">
                        <span className={`item-codex-section-badge item-codex-section-badge--${group.badgeTone}`}>
                          {t('common.itemCodex.craftingGroupTitle', {
                            technique: resolveTechniqueDisplayName(group.key === 'other' ? undefined : group.key, t),
                          })}
                        </span>
                        <span className="item-codex-section-count">
                          {t('common.itemCodex.recipeCount', { count: group.entries.length })}
                        </span>
                      </div>
                      <div className="item-codex-grid">
                        {group.entries.map(entry => {
                          const outItemDef = entry.outputItemId ? findItemInCatalog(items, entry.outputItemId) : undefined
                          const outEqDef = entry.outputItemId ? findEquipmentInCatalog(equipment, entry.outputItemId) : undefined
                          const dynamicUsageCost = entry.foundationCostRatio && entry.foundationCostRatio > 0
                            ? resolveActionFoundationCost(foundationCostExpBase, entry.foundationCostRatio)
                            : 0
                          const usageConsumeText = entry.foundationCostRatio && entry.foundationCostRatio > 0
                            ? (dynamicUsageCost > 0
                                ? `${t('common.itemCodex.consumeAmount', { amount: formatNumber(dynamicUsageCost, { showDecimals: false }) })} (${formatNumber(entry.foundationCostRatio * 100)}%)`
                                : t('app.changelog.ref.actionFoundationCost', { percent: formatNumber(entry.foundationCostRatio * 100) }))
                            : t('common.itemCodex.consumeAmount', { amount: formatNumber(entry.inputAmount, { showDecimals: false }) })
                          return (
                            <div className="item-codex-row" key={entry.actionId}>
                              <div className="item-codex-row-left">
                                {entry.outputItemId ? (
                                  <ItemTooltipTarget
                                    definition={outItemDef}
                                    disableActionMenu
                                    equipmentDefinition={outEqDef}
                                    itemId={entry.outputItemId}
                                  >
                                    <button
                                      className="item-codex-entity-btn"
                                      onClick={() => handleJumpItem(entry.outputItemId!)}
                                      type="button"
                                    >
                                      <ItemIcon itemId={entry.outputItemId} />
                                      <span className="item-codex-entity-name">{entry.outputItemName}</span>
                                    </button>
                                  </ItemTooltipTarget>
                                ) : (
                                  <span className="item-codex-entity-name">{entry.actionName}</span>
                                )}
                                <span className="item-codex-level">
                                  {entry.foundationCostRatio && entry.foundationCostRatio > 0
                                    ? t('common.itemCodex.realmLevelReq', { level: entry.requiredLevel })
                                    : `Lv.${entry.requiredLevel}`}
                                </span>
                              </div>
                              <div className="item-codex-row-right">
                                <span className="item-codex-cost">
                                  {usageConsumeText}
                                </span>
                                {entry.outputAmount > 1 && (
                                  <span className="item-codex-amount">
                                    → ×{formatNumber(entry.outputAmount, { showDecimals: false })}
                                  </span>
                                )}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  ))}

                  {/* 3. 建筑建造 / 升级 */}
                  {usages.buildings.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--jade">
                          {t('game.itemUsages.categoryBuilding')}
                        </span>
                        <span className="item-codex-section-count">{usages.buildings.length}</span>
                      </div>
                      <div className="item-codex-list">
                        {usages.buildings.map(b => (
                          <div className="item-codex-row item-codex-row--stacked" key={b.buildingId}>
                            <div className="item-codex-row-top">
                              <div className="item-codex-row-left">
                                <BuildingReference
                                  buildingId={b.buildingId}
                                  className="item-codex-entity-name"
                                  label={b.buildingName}
                                />
                                <span className="item-codex-subtext">
                                  {resolveBuildingGroupLabel(b.group, t)}
                                </span>
                                <span className="item-codex-level">Lv.{b.requiredRealmLevel}</span>
                              </div>
                              <div className="item-codex-row-right">
                                <span className="item-codex-cost">
                                  {t('common.itemCodex.buildingBaseCost', { amount: formatNumber(b.quantity, { showDecimals: false }) })}
                                </span>
                              </div>
                            </div>
                            {b.effect && (
                              <div className="item-codex-building-effect">{b.effect}</div>
                            )}
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  {/* 4. 装备强化保护 */}
                  {usages.enhanceProtection.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--amber">
                          {t('game.itemUsages.categoryEnhanceProtection')}
                        </span>
                        <span className="item-codex-section-count">{usages.enhanceProtection.length}</span>
                      </div>
                      <div className="item-codex-grid">
                        {usages.enhanceProtection.map(eq => {
                          const targetEq = findEquipmentInCatalog(equipment, eq.equipmentId)
                          return (
                            <div className="item-codex-row" key={eq.equipmentId}>
                              <div className="item-codex-row-left">
                                <ItemTooltipTarget
                                  disableActionMenu
                                  equipmentDefinition={targetEq}
                                  itemId={eq.equipmentId}
                                >
                                  <button
                                    className="item-codex-entity-btn"
                                    onClick={() => handleJumpItem(eq.equipmentId)}
                                    type="button"
                                  >
                                    <ItemIcon itemId={eq.equipmentId} />
                                    <span className="item-codex-entity-name">{eq.equipmentName}</span>
                                  </button>
                                </ItemTooltipTarget>
                              </div>
                              <div className="item-codex-row-right">
                                <span className="item-codex-subtext">
                                  {resolveItemCategoryLabel(eq.slot, t)}
                                </span>
                                <span className="item-codex-level">Lv.{eq.level}</span>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}

                  {/* 5. 装备/异材秘法分解产出 */}
                  {usages.disassembleMaterials.length > 0 && (
                    <section className="item-codex-section">
                      <div className="item-codex-section-head">
                        <span className="item-codex-section-badge item-codex-section-badge--purple">
                          {t(itemDef?.disassembleSuccessChance != null ? 'app.secretArt.disassemble' : eqDef ? 'game.itemUsages.categoryDisassemble' : 'game.itemUsages.categoryMaterialDisassemble')}
                        </span>
                        <span className="item-codex-section-count">{usages.disassembleMaterials.length}</span>
                      </div>
                      <div className="item-codex-row item-codex-row--stacked">
                        <div className="item-codex-building-effect">
                          {itemDef?.disassembleSuccessChance != null
                            ? t('common.itemCodex.manualDisassembleDesc', { chance: itemDef.disassembleSuccessChance * 100 })
                            : t('common.itemCodex.disassembleDesc')}
                        </div>
                        <div className="item-codex-chips">
                          {usages.disassembleMaterials.map(mat => {
                            const matDef = findItemInCatalog(items, mat.itemId)
                            const matEq = findEquipmentInCatalog(equipment, mat.itemId)
                            return (
                              <ItemTooltipTarget
                                definition={matDef}
                                disableActionMenu
                                equipmentDefinition={matEq}
                                itemId={mat.itemId}
                                key={mat.itemId}
                              >
                                <button
                                  className="item-codex-chip-btn"
                                  onClick={() => handleJumpItem(mat.itemId)}
                                  type="button"
                                >
                                  <ItemIcon itemId={mat.itemId} />
                                  <span>{mat.itemName}</span>
                                  <span className="item-codex-amount">×{formatNumber(mat.recipeAmount, { showDecimals: false })}</span>
                                </button>
                              </ItemTooltipTarget>
                            )
                          })}
                        </div>
                      </div>
                    </section>
                  )}
                </>
              )
            )}
          </main>
        </div>
      </div>
    </Modal>
  )
})
