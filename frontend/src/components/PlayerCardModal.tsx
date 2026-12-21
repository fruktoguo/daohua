import '../styles/guide.css'
import { ArenaCardActions } from '../arena/ArenaCardActions'
import { memo, useCallback, useMemo, useState } from 'react'
import { localeColon, resolveAssetName, resolveLocalizedEntityName } from '../game/entityNames'
import { calculateRealmInfo, getRootCumulativeExpForLevel, hitpointRegenLadderMultiplier } from '../game/combatConstants'
import { hasUnknownStaticTrait, resolveCatalogEquippedTraitViews } from '../game/traitCatalog'
import { useTraitCatalogValue } from '../game/useTraitCatalog'
import { resolveGenjiBonusPoints } from '../game/genjiCalculations'
import { resolveJindanDisplayTitle } from '../game/jindanCalculations'
import { sortEquippedItemsBySlot } from '../game/equipmentOrder'
import { describeAbility, formatAbilityCategory, formatNumber, formatValuation } from '../game/format'
import { resolveItemIconUrl } from '../game/itemIcons'
import { ConditionedTile } from './ConditionedTile'
import { ConfirmDialog } from './ConfirmDialog'
import { resolveAbilityAsideCards } from './EffectTooltip'
import { FloatingTooltip } from './FloatingPopover'
import { useGameStore } from '../game/gameStore'
import { findAbilityInCatalog, findEquipmentInCatalog, findItemInCatalog, resolveCatalogItemMetadata, resolveItemCategoryLabel, resolveItemSubCategory } from '../game/ids'
import { useSocialStore } from '../game/socialStore'
import { useT } from '../i18n'
import { resolveApiErrorMessage, unlockPlayerCardLoadout } from '../network/apiClient'
import type { PlayerCardAutoUseSlotDto, PlayerCardDto } from '../network/protocol'
import { getSessionGeneration } from '../network/sessionState'
import { resolvePlayerActorId } from '../game/avatarStore'
import { CharacterAvatar } from './CharacterAvatar'
import { ItemIcon, ItemTile, ItemTooltipTarget } from './ItemDisplay'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { PillStatLabel, type PillTone } from './PillLabel'
import { PresenceBadge } from './PresenceBadge'
import { RealmBadge } from './RealmBadge'
import { CombatAttributePanel } from './CombatAttributePanel'
import { TraitBarItem } from './TraitBarItem'
import { ValuationHoverTarget } from './ValuationDisplay'

/** 角色名片付费解锁配装错误码映射（与服务端 GuideEndpoints.MapFailure 对齐） */
const PLAYER_CARD_UNLOCK_CODE_MAP: Readonly<Record<string, string>> = {
  INSUFFICIENT_SPIRIT_STONES: 'social.card.errorInsufficientStones',
  PRICE_CHANGED: 'social.card.errorPriceChanged',
  GUIDE_BOT_RESTRICTED: 'social.card.errorBotRestricted',
  GUIDE_NOT_FOUND: 'social.card.errorNotFound',
  GUIDE_FORBIDDEN: 'social.card.errorForbidden',
  IDEMPOTENCY_CONFLICT: 'social.card.errorGeneric',
}

/** 战斗消耗品每组栏位数（与服务端 AutoUseBar.DefaultSlotCount 一致：药品 3 + 通用 3） */
const CONSUMABLE_GROUP_SLOTS = 3

/** 六维条目：i18n 键 id（attack 对应「力道」词条）、胶囊色调与取值字段。 */
const DIMENSION_DEFS: ReadonlyArray<{ id: string; tone: PillTone; levelKey: 'staminaLevel' | 'meridiansLevel' | 'attackLevel' | 'boneLevel' | 'agilityLevel' | 'consciousnessLevel'; expKey: 'staminaExp' | 'meridiansExp' | 'attackExp' | 'boneExp' | 'agilityExp' | 'consciousnessExp' }> = [
  { id: 'stamina', tone: 'emerald', levelKey: 'staminaLevel', expKey: 'staminaExp' },
  { id: 'meridians', tone: 'cyan', levelKey: 'meridiansLevel', expKey: 'meridiansExp' },
  { id: 'bone', tone: 'amber', levelKey: 'boneLevel', expKey: 'boneExp' },
  { id: 'strength', tone: 'crimson', levelKey: 'attackLevel', expKey: 'attackExp' },
  { id: 'consciousness', tone: 'purple', levelKey: 'consciousnessLevel', expKey: 'consciousnessExp' },
  { id: 'agility', tone: 'teal', levelKey: 'agilityLevel', expKey: 'agilityExp' },
]

/** 技艺条目：i18n 键 id 与胶囊色调 */
const TECHNIQUE_DEFS: ReadonlyArray<{ id: string; tone: PillTone }> = [
  { id: 'alchemy', tone: 'emerald' },
  { id: 'forging', tone: 'crimson' },
  { id: 'talisman', tone: 'amber' },
  { id: 'enhancement', tone: 'gold' },
  { id: 'formation', tone: 'purple' },
  { id: 'gathering', tone: 'teal' },
  { id: 'mining', tone: 'bronze' },
]

/** 六维经验进度（与内视页同一口径：当前级内经验/本级所需经验）。 */
function dimensionProgress(level: number, exp: number): { current: number; max: number; text: string } {
  const baseExp = getRootCumulativeExpForLevel(level)
  const nextExp = getRootCumulativeExpForLevel(level + 1.0)
  const required = Math.max(1, Math.floor(nextExp - baseExp))
  const current = Math.min(required, Math.max(0, Math.floor(exp - baseExp)))
  return { current, max: required, text: `${formatNumber(current)}/${formatNumber(required)}` }
}

/** 装备条目只读瓦片：复用装备面板的 tooltip + 瓦片链路，剥离穿脱交互。 */
const PlayerCardEquipmentTile = memo(function PlayerCardEquipmentTile({ itemId, enhancementLevel }: {
  itemId: string
  enhancementLevel: number
}): React.JSX.Element {
  const t = useT()
  const itemCatalog = useGameStore(state => state.items)
  const equipmentCatalog = useGameStore(state => state.equipment)
  const equipmentDef = findEquipmentInCatalog(equipmentCatalog, itemId)
  const definition = findItemInCatalog(itemCatalog, itemId)
  const metadata = resolveCatalogItemMetadata(itemId, {
    itemDefinition: definition,
    equipmentDefinition: equipmentDef,
    category: equipmentDef?.slot,
    tone: 'gold',
    t,
  })
  const displayName = enhancementLevel > 0
    ? `${metadata.label} +${Math.floor(enhancementLevel)}`
    : metadata.label
  return (
    <ItemTooltipTarget
      className="equipment-slot-anchor"
      definition={definition}
      equipmentDefinition={equipmentDef}
      enhancementLevel={enhancementLevel}
      itemId={itemId}
      metadata={metadata}
    >
      <ItemTile
        category={metadata.category}
        className="inventory-cell"
        enhancementLevel={enhancementLevel}
        itemId={itemId}
        level={metadata.level}
        name={displayName}
        rarity={metadata.rarity}
      />
    </ItemTooltipTarget>
  )
})
/** 技能条目只读瓦片：标准 ConditionedTile + ItemTile 格子。 */
const PlayerCardAbilityTile = memo(function PlayerCardAbilityTile({ abilityId, level }: {
  abilityId: string | null
  level: number
}): React.JSX.Element {
  const t = useT()
  const abilities = useGameStore(state => state.abilities)
  const itemCatalog = useGameStore(state => state.items)
  if (!abilityId) {
    return (
      <span className="item-use-slot-shell item-use-slot-shell--empty">
        <span className="item-use-slot item-use-slot--empty">
          <span>{t('social.card.slotEmpty')}</span>
        </span>
      </span>
    )
  }
  if (abilityId.startsWith('item.')) {
    const itemDef = findItemInCatalog(itemCatalog, abilityId)
    const metadata = resolveCatalogItemMetadata(abilityId, {
      itemDefinition: itemDef,
      glyph: '符',
      tone: 'gold',
      t,
    })
    const displayName = resolveAssetName(t, abilityId, itemDef?.name)
    return (
      <ItemTooltipTarget definition={itemDef} itemId={abilityId} metadata={metadata}>
        <ItemTile
          category={resolveItemCategoryLabel(resolveItemSubCategory(abilityId, itemDef), t)}
          className="inventory-cell"
          itemId={abilityId}
          level={metadata.level}
          name={displayName}
          rarity={metadata.rarity}
        />
      </ItemTooltipTarget>
    )
  }
  const ability = findAbilityInCatalog(abilities, abilityId)
  const abilityName = resolveLocalizedEntityName(t, 'ability', abilityId, ability?.name)
  const iconUrl = resolveItemIconUrl(abilityId)
  const lv = Math.max(1, Math.floor(level))
  const ribbonLabel = ability?.element && ability.element !== 'none'
    ? t(`combat.encounter.element.${ability.element}`)
    : formatAbilityCategory(ability?.category)
  const asideCards = ability ? resolveAbilityAsideCards(ability, undefined, 'qi', lv) : []

  return (
    <ConditionedTile
      asideCards={asideCards.length > 0 ? asideCards : undefined}
      className="abilities-learned-cell"
      content={ability ? describeAbility(ability, lv) : null}
      triggerClassName="item-grid-picker-tooltip"
    >
      <span
        className="item-tile combat-ability-cell"
        data-rarity={ability?.discipline === 'internal' ? 'emperor' : 'mystic'}
      >
        <span aria-hidden="true" className="item-type-ribbon"><span>{ribbonLabel}</span></span>
        <span className="item-corner item-corner--top-right">Lv. {lv}</span>
        {iconUrl
          ? <img alt={abilityName} className="item-tile-icon" decoding="async" draggable={false} src={iconUrl} />
          : <strong className="item-tile-name">{abilityName}</strong>}
        <span aria-hidden="true" className="item-tile-glow" />
      </span>
    </ConditionedTile>
  )
})

/** 战斗消耗品只读瓦片：只展示已装配的物品类型与启用状态，不展示数量。 */
const PlayerCardConsumableTile = memo(function PlayerCardConsumableTile({ slot }: {
  slot?: PlayerCardAutoUseSlotDto
}): React.JSX.Element {
  const t = useT()
  const itemCatalog = useGameStore(state => state.items)
  if (!slot?.itemId) {
    return (
      <span className="item-use-slot-shell item-use-slot-shell--empty">
        <span className="item-use-slot item-use-slot--empty">
          <span>{t('social.card.slotEmpty')}</span>
        </span>
      </span>
    )
  }
  const itemDef = findItemInCatalog(itemCatalog, slot.itemId)
  const metadata = resolveCatalogItemMetadata(slot.itemId, {
    itemDefinition: itemDef,
    tone: 'emerald',
    t,
  })

  return (
    <span className="player-card-consumable-group">
      <ItemTooltipTarget
        definition={itemDef}
        itemId={slot.itemId}
        metadata={metadata}
      >
        <span className="item-use-slot-shell" data-rarity={metadata.rarity}>
          <ItemTile
            category={metadata.category}
            className="item-use-slot-cell"
            itemId={slot.itemId}
            level={metadata.level}
            name={resolveAssetName(t, slot.itemId, itemDef?.name, undefined, metadata.label)}
            rarity={metadata.rarity}
          />
          {!slot.enabled && <span className="player-card-slot-disabled-badge">{t('social.card.slotDisabled')}</span>}
        </span>
      </ItemTooltipTarget>
    </span>
  )
})

/** 角色信息卡正文：身份头 + 修为/身家 + 六维 + 装备/功法/战斗物品分组展示。 */
const PlayerCardBody = memo(function PlayerCardBody({ card }: { card: PlayerCardDto }): React.JSX.Element {
  const t = useT()
  const equipmentCatalog = useGameStore(state => state.equipment)
  const inspectPrice = typeof card.loadoutInspectPrice === 'number' && card.loadoutInspectPrice > 0
    ? Math.floor(card.loadoutInspectPrice)
    : 0
  const needSpiritStones = Boolean(card.loadoutHidden) && inspectPrice > 0
  const mySpiritStones = useGameStore(state =>
    needSpiritStones
      ? Math.floor(state.inventory.find(entry => entry.itemId === 'currency.spirit-stone' && !entry.variant)?.amount ?? 0)
      : 0,
  )
  const requestPlayerCard = useSocialStore(state => state.requestPlayerCard)
  const [activeTab, setActiveTab] = useState<'base' | 'special' | 'loadout' | 'dimensions' | 'techniques'>('base')
  const [unlockConfirmOpen, setUnlockConfirmOpen] = useState(false)
  const [unlockingLoadout, setUnlockingLoadout] = useState(false)
  const myPlayerId = useGameStore(state => state.playerId)
  const isSelf = myPlayerId !== null && myPlayerId === card.playerId

  const handleConfirmUnlockLoadout = useCallback(async () => {
    if (unlockingLoadout || inspectPrice <= 0) return
    const targetId = card.playerId
    const sessionGen = getSessionGeneration()
    setUnlockingLoadout(true)
    try {
      await unlockPlayerCardLoadout(targetId, inspectPrice)
      if (getSessionGeneration() !== sessionGen) return
      if (useSocialStore.getState().playerCard?.playerId === targetId) {
        setUnlockConfirmOpen(false)
        useGameStore.getState().setNotice(t('social.card.unlockSuccessNotice'))
        requestPlayerCard(targetId)
      }
    } catch (err) {
      if (getSessionGeneration() !== sessionGen) return
      if (useSocialStore.getState().playerCard?.playerId === targetId) {
        setUnlockConfirmOpen(false)
        useGameStore.getState().setNotice(resolveApiErrorMessage(err, PLAYER_CARD_UNLOCK_CODE_MAP, 'social.card.errorGeneric', t))
        requestPlayerCard(targetId)
      }
    } finally {
      if (getSessionGeneration() === sessionGen) {
        setUnlockingLoadout(false)
      }
    }
  }, [card.playerId, inspectPrice, requestPlayerCard, t, unlockingLoadout])

  // 名片瓶颈由服务端按灵根乘区下发（experienceToNext），徽章进度沿用同一口径，
  // 否则入天门玩家名片会在裸瓶颈处显示圆满（总纲 §7.7.5.1）。
  const realmInfo = useMemo(
    () => calculateRealmInfo(card.experience, card.realmLevel,
      card.experienceToNext > 0 ? card.experienceToNext : undefined),
    [card.experience, card.realmLevel, card.experienceToNext, t],
  )

  const traitCatalog = useTraitCatalogValue(hasUnknownStaticTrait(card.attributes?.traits))
  const { combatEquipment, toolEquipment, traits } = useMemo(() => {
    const combat: NonNullable<PlayerCardDto['equipment']> = []
    const tools: NonNullable<PlayerCardDto['equipment']> = []
    for (const entry of card.equipment ?? []) {
      const def = findEquipmentInCatalog(equipmentCatalog, entry.itemId)
      if (def?.slot.startsWith('tool-')) tools.push(entry)
      else combat.push(entry)
    }
    // 装备按固定槽位序展示（武器→副手→头→衣→裤→饰品；技艺工具按技艺序），不再随穿戴先后漂移
    return {
      combatEquipment: sortEquippedItemsBySlot(combat, equipmentCatalog),
      toolEquipment: sortEquippedItemsBySlot(tools, equipmentCatalog),
      // 已装配特质随 attributes 面板同帧下发（总纲 §7.12），只读展示
      traits: resolveCatalogEquippedTraitViews(traitCatalog, card.attributes?.traits, card.attributes?.traitLevels),
    }
  }, [card.equipment, card.attributes, equipmentCatalog, traitCatalog])

  const potionSlots = (card.autoUseSlots ?? []).filter(slot => slot.group === 'potion')
  const generalSlots = (card.autoUseSlots ?? []).filter(slot => slot.group !== 'potion')

  return (
    <div className="player-card">
      <header className="player-card-hero">
        {isSelf && (
          <div className="player-card-self-ribbon" aria-label={t('combat.nearby.isSelf')}>
            <span>{t('combat.nearby.isSelf')}</span>
          </div>
        )}
        {/* 上部 80%：左 40% 形象，右 60% 名字与道行 */}
        <div className="player-card-hero-top">
          <div className="player-card-hero-avatar">
            <CharacterAvatar actorId={resolvePlayerActorId(card.avatar)} name={card.displayName ?? ''} role="player" />
          </div>
          <div className="player-card-hero-info">
            <div className="player-card-hero-name-row">
              <h3 className="player-card-name" id="player-card-title">{card.displayName ?? '—'}</h3>
              <PresenceBadge
                offlineIdleDeadlineUnixMilliseconds={card.offlineIdleDeadlineUnixMilliseconds}
                online={card.online}
                presenceStatus={card.presenceStatus}
              />
            </div>
            <ValuationHoverTarget breakdown={card.valuationBreakdown} valuation={card.valuation}>
              <div className="player-card-hero-valuation" style={{ cursor: 'help' }}>
                <span className="player-card-stat-label">{t('social.card.valuation')}{localeColon()}</span>
                <strong className="player-card-stat-value tone-gold">{formatValuation(card.valuation)}</strong>
              </div>
            </ValuationHoverTarget>
          </div>
        </div>
        {/* 下部 20%：三段式牌匾与金丹道果徽章 */}
        <div className="player-card-hero-bottom">
          <RealmBadge realmInfo={realmInfo} />
          {(() => {
            const activeGrade = card.jindanActivePathId
              ? (card.jindanPathGrades?.[card.jindanActivePathId] ?? card.jindanActiveGrade ?? 0)
              : (card.jindanActiveGrade ?? 0)
            const displayTitle = resolveJindanDisplayTitle(
              card.jindanActivePathId,
              activeGrade,
              card.jindanTitle,
            )
            return displayTitle ? <span className="jindan-title-badge">{displayTitle}</span> : null
          })()}
        </div>
      </header>

      <ArenaCardActions key={card.playerId} targetId={card.playerId} name={card.displayName ?? ''} self={isSelf} />
      <div className="player-card-stats">
        <div className="player-card-stat">
          <span className="player-card-stat-label">{t('social.card.cultivation')}</span>
          <strong className="player-card-stat-value">
            {formatNumber(Math.floor(card.experience))}
            {card.experienceToNext > 0 && ` / ${formatNumber(card.experienceToNext)}`}
          </strong>
        </div>
        <div className="player-card-stat">
          <span className="player-card-stat-label">{t('social.card.combatExp')}</span>
          <strong className="player-card-stat-value">{formatNumber(Math.floor(card.combatExperience))}</strong>
        </div>
        <ValuationHoverTarget breakdown={card.valuationBreakdown} valuation={card.valuation}>
          <div className="player-card-stat" style={{ cursor: 'help' }}>
            <span className="player-card-stat-label">{t('social.card.valuation')}</span>
            <strong className="player-card-stat-value tone-gold">{formatValuation(card.valuation)}</strong>
          </div>
        </ValuationHoverTarget>
      </div>

      {/* 5 大分组 Tab 切换 */}
      <div className="insight-sub-tabs" role="tablist">
        <button
          className={`insight-sub-tab-btn ${activeTab === 'base' ? 'active' : ''}`}
          onClick={() => setActiveTab('base')}
          type="button"
        >
          {t('insight.combat.groupBase')}
        </button>
        <button
          className={`insight-sub-tab-btn ${activeTab === 'special' ? 'active' : ''}`}
          onClick={() => setActiveTab('special')}
          type="button"
        >
          {t('insight.combat.groupSpecial')}
        </button>
        <button
          className={`insight-sub-tab-btn ${activeTab === 'loadout' ? 'active' : ''}`}
          onClick={() => setActiveTab('loadout')}
          type="button"
        >
          {t('insight.combat.groupLoadout')}
        </button>
        <button
          className={`insight-sub-tab-btn ${activeTab === 'dimensions' ? 'active' : ''}`}
          onClick={() => setActiveTab('dimensions')}
          type="button"
        >
          {t('social.card.sixDimensions')}
        </button>
        <button
          className={`insight-sub-tab-btn ${activeTab === 'techniques' ? 'active' : ''}`}
          onClick={() => setActiveTab('techniques')}
          type="button"
        >
          {t('social.card.techniqueLevels')}
        </button>
      </div>

      {/* 基础战斗属性与特殊博弈属性 Tab */}
      {(activeTab === 'base' || activeTab === 'special') && (
        <section className="player-card-section player-card-combat-panel-wrap">
          {card.attributes ? (
            <CombatAttributePanel
              activeGroup={activeTab}
              attributes={card.attributes}
              referenceLevel={card.realmLevel}
              hideTabs
            />
          ) : (
            <p className="nearby-empty">{t('insight.combat.attributesLoading')}</p>
          )}
        </section>
      )}

      {/* 装配 Tab：功法技能 -> 装备 -> 战斗消耗品（置于装备下方） */}
      {activeTab === 'loadout' && card.loadoutHidden && (
        <div className="player-card-tab-content">
          <section className="player-card-section player-card-privacy-notice">
            <div className="player-card-privacy-badge">
              <Icon name="lock" size={18} />
              <strong>{t('social.card.loadoutHiddenTitle')}</strong>
            </div>
            <p className="player-card-empty">
              {inspectPrice > 0 ? t('social.card.loadoutPaidDesc') : t('social.card.loadoutHiddenDesc')}
            </p>
            {inspectPrice > 0 && (
              <div className="player-card-inspect-paybox">
                <div className="guide-paywall-cost-row">
                  <span>{t('social.card.inspectCostLabel')}</span>
                  <strong className="tone-gold guide-stone-inline">
                    <ItemIcon itemId="currency.spirit-stone" />
                    <span>{formatNumber(inspectPrice)}</span>
                  </strong>
                  <span className="guide-wallet-hint">
                    ({t('social.guide.myStonesLabel', { count: formatNumber(mySpiritStones) })})
                  </span>
                </div>
                <button
                  className="primary-btn guide-unlock-btn"
                  disabled={unlockingLoadout || mySpiritStones < inspectPrice}
                  onClick={() => setUnlockConfirmOpen(true)}
                  type="button"
                >
                  <ItemIcon itemId="currency.spirit-stone" />
                  <span>
                    {mySpiritStones < inspectPrice
                      ? t('social.guide.insufficientStones')
                      : t('social.card.payInspectBtn', { price: formatNumber(inspectPrice) })}
                  </span>
                </button>
              </div>
            )}
          </section>
          <ConfirmDialog
            confirmLabel={t('social.card.confirmInspectBtn')}
            description={t('social.card.confirmInspectDesc', {
              price: formatNumber(inspectPrice),
              name: card.displayName ?? '',
            })}
            onClose={() => setUnlockConfirmOpen(false)}
            onConfirm={() => { void handleConfirmUnlockLoadout() }}
            open={unlockConfirmOpen}
            title={t('social.card.confirmInspectTitle')}
          />
        </div>
      )}

      {activeTab === 'loadout' && !card.loadoutHidden && (
        <div className="player-card-tab-content">
          {(card.loadoutUnlockedUntilUnixSeconds ?? 0) > 0 && (
            <div className="player-card-unlocked-banner">
              <Icon name="lock" size={13} />
              <span>{t('social.card.unlockedTodayBanner')}</span>
            </div>
          )}
          <section className="player-card-section">
            <h4 className="player-card-section-title">{t('social.card.abilities')}</h4>
            {(card.abilitySlots ?? []).length === 0 ? (
              <p className="player-card-empty">{t('social.card.noAbility')}</p>
            ) : (
              <div className="abilities-learned-grid">
                {(card.abilitySlots ?? []).map((slot, index) => (
                  <PlayerCardAbilityTile
                    abilityId={slot.abilityId}
                    key={slot.abilityId ?? `empty-${index}`}
                    level={slot.level}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="player-card-section">
            <h4 className="player-card-section-title">{t('social.card.combatEquipment')}</h4>
            {combatEquipment.length === 0 ? (
              <p className="player-card-empty">{t('social.card.noEquipment')}</p>
            ) : (
              <div className="abilities-learned-grid">
                {combatEquipment.map(entry => (
                  <PlayerCardEquipmentTile enhancementLevel={entry.enhancementLevel} itemId={entry.itemId} key={`${entry.itemId}:${entry.enhancementLevel}`} />
                ))}
              </div>
            )}
          </section>

          {toolEquipment.length > 0 && (
            <section className="player-card-section">
              <h4 className="player-card-section-title">{t('social.card.toolEquipment')}</h4>
              <div className="abilities-learned-grid">
                {toolEquipment.map(entry => (
                  <PlayerCardEquipmentTile enhancementLevel={entry.enhancementLevel} itemId={entry.itemId} key={`${entry.itemId}:${entry.enhancementLevel}`} />
                ))}
              </div>
            </section>
          )}

          {/* 已装配特质：与属性面板同源投影，只读展示 */}
          {traits.length > 0 && (
            <section className="player-card-section">
              <h4 className="player-card-section-title">{t('insight.combat.loadoutTraits')}</h4>
              <div className="insight-traits-bar-list">
                {traits.map(trait => (
                  <TraitBarItem
                    def={trait.def}
                    isEquipped
                    key={trait.id}
                    level={trait.level}
                    mode="codex"
                  />
                ))}
              </div>
            </section>
          )}

          {/* 战斗消耗品：置于装备下方 */}
          <section className="player-card-section">
            <h4 className="player-card-section-title">{t('social.card.consumables')}</h4>
            {([
              { id: 'potion', label: t('social.card.potionGroup'), hint: t('app.combatPanel.consumablesGroupHint'), slots: potionSlots },
              { id: 'general', label: t('social.card.generalGroup'), hint: t('app.combatPanel.generalGroupHint'), slots: generalSlots },
            ]).map(group => (
              <div className="player-card-consumable-group" key={group.id}>
                <h5 className="player-card-consumable-label">
                  <FloatingTooltip
                    placement="top"
                    size="small"
                    title={group.hint}
                    triggerClassName="enhancement-term-trigger"
                    width={260}
                  >
                    <span className="enhancement-term">{group.label}</span>
                  </FloatingTooltip>
                </h5>
                <div className="player-card-consumable-slots">
                  {Array.from({ length: CONSUMABLE_GROUP_SLOTS }, (_, index) => {
                    const slot = group.slots.find(entry => entry.slotIndex === index)
                    return <PlayerCardConsumableTile key={index} slot={slot} />
                  })}
                </div>
              </div>
            ))}
          </section>
        </div>
      )}

      {/* 六维 Tab */}
      {activeTab === 'dimensions' && (
        <section className="player-card-section">
          {(card.coreAttributes?.genjiPoints ?? 0) > 0 && (
            <div className="player-card-genji-summary">
              <span className="insight-genji-badge">
                {t('insight.genji.cardSummary', { points: Math.floor(card.coreAttributes?.genjiPoints ?? 0) })}
              </span>
            </div>
          )}
          <div className="player-card-dims">
            {DIMENSION_DEFS.map(dim => {
              const level = Math.floor(Math.max(0, card.coreAttributes?.[dim.levelKey] ?? 0))
              const genjiPoints = Math.max(0, Math.trunc(card.coreAttributes?.genjiPoints ?? 0))
              const bonus = resolveGenjiBonusPoints(level, genjiPoints)
              return (
                <PillStatLabel
                  key={dim.id}
                  label={t(`insight.root.${dim.id}.name`)}
                  progress={dimensionProgress(level, card.coreAttributes?.[dim.expKey] ?? 0)}
                  tone={dim.tone}
                  tooltip={t(`insight.root.${dim.id}.desc`, {
                    hpRegenFlat: Number((0.5 * hitpointRegenLadderMultiplier(card.realmLevel)).toFixed(1)),
                  })}
                  value={
                    bonus > 0 ? (
                      <>
                        {level + bonus}{' '}
                        <span className="insight-root-base-level">({level})</span>
                      </>
                    ) : (
                      level
                    )
                  }
                />
              )
            })}
          </div>
        </section>
      )}

      {/* 生活技艺 Tab */}
      {activeTab === 'techniques' && (
        <section className="player-card-section">
          <div className="player-card-dims player-card-grid-2">
            {TECHNIQUE_DEFS.map(tech => {
              const level = Math.floor(card.techniqueLevels?.[tech.id] ?? 0)
              return (
                <PillStatLabel
                  key={tech.id}
                  label={t(`insight.technique.${tech.id}`)}
                  tone={tech.tone}
                  tooltip={t(`insight.technique.${tech.id}Tooltip`)}
                  tooltipTone="gold"
                  value={t('insight.technique.levelLabel', { level })}
                />
              )
            })}
          </div>
        </section>
      )}
    </div>
  )
})

/**
 * 队伍成员角色信息卡 (PlayerCardModal)
 *
 * §21.14：点击同道队伍成员按需请求服务端白名单投影（PlayerCardRequest → PlayerCard 应答），
 * 覆盖昵称/形象/序号/境界/修为/战斗经验/身家/六维/战斗装备/技艺装备/技能/战斗物品配置。
 * 状态完全挂在 socialStore（playerCard + playerCardRequestId）：断线与关闭统一清理在途请求。
 */
export const PlayerCardModal = memo(function PlayerCardModal(): React.JSX.Element | null {
  const t = useT()
  const card = useSocialStore(state => state.playerCard)
  const pending = useSocialStore(state => state.playerCardRequestId !== null)
  const error = useSocialStore(state => state.playerCardError)
  const requestPlayerCard = useSocialStore(state => state.requestPlayerCard)
  const closePlayerCard = useSocialStore(state => state.closePlayerCard)

  const open = pending || card !== null || error !== null
  if (!open) return null

  const errorText = error?.code === 'forbidden'
    ? t('social.card.errorForbidden')
    : error?.code === 'not-found'
      ? t('social.card.errorNotFound')
      : error?.code === 'timeout'
        ? t('common.net.requestTimeout')
        : error ? t('social.card.errorGeneric') : null

  return (
    <Modal className="player-card-modal" labelledBy="player-card-title" onClose={closePlayerCard} open size="medium">
      {card === null && !errorText ? (
        <p className="player-card-loading">{t('social.card.loading')}</p>
      ) : errorText !== null ? (
        <div>
          <p className="player-card-error" id="player-card-title">{errorText}</p>
          {error && <button type="button" onClick={() => requestPlayerCard(error.playerId)}>{t('app.mail.retry')}</button>}
        </div>
      ) : card !== null ? (
        <PlayerCardBody card={card} />
      ) : null}
    </Modal>
  )
})
